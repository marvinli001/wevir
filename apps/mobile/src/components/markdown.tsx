// 回答的 Markdown（解析在 lib/markdown.ts）：段落与列表用正文字号，标题加粗放大，行内代码与代码块用等宽字，表格可横向滚动，
// 链接点开系统浏览器（只开 http、https 与 mailto）。默认可选中复制，助理气泡的长按交给帖子菜单。
//
// 还在写的回答（`streaming`）逐字放出（lib/reveal.ts，同桌面端的节奏），末尾没写完的语法先不露出来；每一帧只重画变了的块
// （按块的内容比较），长回答不卡。

import {
  createContext,
  Fragment,
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { FlatList, Linking, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { t } from '../i18n';
import {
  type Block,
  type Inline,
  parseMarkdown,
  tableColumnWidths,
  tableTSV,
} from '../lib/markdown';
import { REVEAL_FRAME_MS, revealStep, streamSafe } from '../lib/reveal';
import { useReducedMotion } from '../state/reduced-motion';
import { RADIUS, TEXT, type Theme, useTheme } from '../theme';
import { CodeBlock } from './code-block';
import { CopyButton, Reader, ReaderButton } from './reader';

const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' });
const HEADING_SIZES = [22, 19, 17, 16, 16, 16];
// 表格格子：14 号字一个半角字约 7.6 点（表头加粗按这个也够），左右留白共 20；列宽夹在 56 与 240 之间，超出的换行。
const CELL_METRICS = { charWidth: 7.6, padding: 20, min: 56, max: 240 };

const LongPressContext = createContext<(() => void) | undefined>(undefined);

export function Markdown({
  text,
  streaming = false,
  onLongPress,
}: {
  text: string;
  streaming?: boolean;
  onLongPress?: () => void;
}) {
  const theme = useTheme();
  // 流式更新时回调随正文变化，保持 Context 值稳定以复用已经渲染的块。
  const latest = useRef(onLongPress);
  latest.current = onLongPress;
  const showMenu = useCallback(() => latest.current?.(), []);
  const shown = useStreamingReveal(text, streaming);
  const blocks = useMemo(
    () => parseMarkdown(shown === text && !streaming ? text : streamSafe(shown)),
    [shown, text, streaming],
  );
  // 块的内容作身份：前面写完的块每一帧都一样，不重画。
  const keys = useMemo(() => blocks.map((block) => JSON.stringify(block)), [blocks]);
  return (
    <LongPressContext.Provider value={onLongPress ? showMenu : undefined}>
      <View style={styles.blocks}>
        {blocks.map((block, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 块没有别的标识，顺序就是身份
          <StableBlock key={index} block={block} signature={keys[index] ?? ''} theme={theme} />
        ))}
      </View>
    </LongPressContext.Provider>
  );
}

/**
 * 显示到哪里：挂上时整段显示（打开会话时已有的字不重放）；还在写或写完了还没放完时按帧放字，追上并写完以后就是全文。
 * 减弱动态效果时不放字。
 */
function useStreamingReveal(text: string, streaming: boolean): string {
  const reduced = useReducedMotion();
  // 没流出过的文字（卡片、发来的消息）变了也整段换，不放字。
  const [streamed, setStreamed] = useState(streaming);
  if (streaming && !streamed) setStreamed(true);
  const [length, setLength] = useState(text.length);
  const textRef = useRef(text);
  textRef.current = text;
  const streamingRef = useRef(streaming);
  streamingRef.current = streaming;
  const shownLength = Math.min(length, text.length);
  const running = !reduced && streamed && (streaming || shownLength < text.length);
  useEffect(() => {
    if (!running) return;
    let last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      const elapsed = now - last;
      last = now;
      const target = textRef.current;
      setLength((shown) =>
        revealStep(Math.min(shown, target.length), target, elapsed, !streamingRef.current),
      );
    }, REVEAL_FRAME_MS);
    return () => clearInterval(timer);
  }, [running]);
  if (reduced || !streamed) return text;
  return shownLength >= text.length ? text : text.slice(0, shownLength);
}

const StableBlock = memo(
  function StableBlock({ block, theme }: { block: Block; signature: string; theme: Theme }) {
    return <BlockView block={block} theme={theme} />;
  },
  (before, after) => before.signature === after.signature && before.theme === after.theme,
);

function BlockList({ blocks, theme }: { blocks: readonly Block[]; theme: Theme }) {
  return (
    <View style={styles.blocks}>
      {blocks.map((block, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: 块没有别的标识，顺序就是身份
        <BlockView key={index} block={block} theme={theme} />
      ))}
    </View>
  );
}

function BlockView({ block, theme }: { block: Block; theme: Theme }): ReactNode {
  const onLongPress = useContext(LongPressContext);
  switch (block.kind) {
    case 'heading':
      return (
        <Text
          style={[
            styles.heading,
            { color: theme.foreground, fontSize: HEADING_SIZES[block.level - 1] ?? TEXT.body },
          ]}
          selectable={onLongPress === undefined}
          onLongPress={onLongPress}
          accessibilityRole="header"
        >
          <Spans inline={block.inline} theme={theme} />
        </Text>
      );
    case 'paragraph':
      return (
        <Text
          style={[styles.body, { color: theme.foreground }]}
          selectable={onLongPress === undefined}
          onLongPress={onLongPress}
        >
          <Spans inline={block.inline} theme={theme} />
        </Text>
      );
    case 'list':
      return (
        <View style={styles.list}>
          {block.items.map((item, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: 列表项没有别的标识
            <View key={index} style={styles.item}>
              <Text style={[styles.body, styles.marker, { color: theme.mutedForeground }]}>
                {item.checked !== undefined
                  ? item.checked
                    ? '☑'
                    : '☐'
                  : block.ordered
                    ? `${block.start + index}.`
                    : '•'}
              </Text>
              <View style={styles.itemBody}>
                <Text
                  style={[styles.body, { color: theme.foreground }]}
                  selectable={onLongPress === undefined}
                  onLongPress={onLongPress}
                >
                  <Spans inline={item.inline} theme={theme} />
                </Text>
                {item.children.length > 0 && <BlockList blocks={item.children} theme={theme} />}
              </View>
            </View>
          ))}
        </View>
      );
    case 'quote':
      return (
        <View style={[styles.quote, { borderLeftColor: theme.borderStrong }]}>
          <BlockList blocks={block.blocks} theme={theme} />
        </View>
      );
    case 'code':
      return (
        <CodeBlock text={block.text} lang={block.lang} theme={theme} onLongPress={onLongPress} />
      );
    case 'table':
      return <Table block={block} theme={theme} />;
    case 'rule':
      return <View style={[styles.rule, { backgroundColor: theme.border }]} />;
  }
}

function Table({ block, theme }: { block: Extract<Block, { kind: 'table' }>; theme: Theme }) {
  const [full, setFull] = useState(false);
  const onLongPress = useContext(LongPressContext);
  const widths = tableColumnWidths(block, CELL_METRICS);
  const width = widths.reduce((sum, value) => sum + value, 0);
  const size = `${block.rows.length} × ${block.header.length}`;
  const row = (cells: Inline[][], header = false, expanded = false) => (
    <View
      style={[
        styles.row,
        header
          ? { backgroundColor: theme.muted }
          : { borderTopColor: theme.border, borderTopWidth: StyleSheet.hairlineWidth },
      ]}
    >
      {cells.map((cell, column) => (
        <Text
          // biome-ignore lint/suspicious/noArrayIndexKey: 列的位置固定
          key={column}
          style={[
            styles.cell,
            { color: theme.foreground, width: widths[column], textAlign: block.align[column] },
            header && styles.headerCell,
          ]}
          selectable={expanded || !onLongPress}
          onLongPress={expanded ? undefined : onLongPress}
        >
          <Spans inline={cell} theme={theme} />
        </Text>
      ))}
    </View>
  );
  return (
    <View style={[styles.table, { borderColor: theme.border }]}>
      <ScrollView horizontal style={{ flexGrow: 0 }} showsHorizontalScrollIndicator={false}>
        <View>
          {row(block.header, true)}
          {block.rows.slice(0, 12).map((cells, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: 表格行没有别的标识
            <Fragment key={index}>{row(cells)}</Fragment>
          ))}
        </View>
      </ScrollView>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          paddingLeft: 10,
          backgroundColor: theme.muted,
        }}
      >
        <Text style={{ flex: 1, fontSize: TEXT.caption, color: theme.mutedForeground }}>
          {block.rows.length > 12 ? '…  ' : ''}
          {size}
        </Text>
        <ReaderButton
          label={t('reading.fullscreen')}
          icon={{ ios: 'arrow.up.left.and.arrow.down.right', android: 'fullscreen' }}
          onPress={() => setFull(true)}
        />
      </View>
      {full && (
        <Reader
          title={size}
          actions={<CopyButton text={tableTSV(block)} label={t('reading.copyTable')} />}
          close={() => setFull(false)}
        >
          <ScrollView horizontal>
            <View style={{ width }}>
              {row(block.header, true, true)}
              <FlatList
                data={block.rows}
                keyExtractor={(_, index) => String(index)}
                renderItem={({ item }) => row(item, false, true)}
              />
            </View>
          </ScrollView>
        </Reader>
      )}
    </View>
  );
}

function Spans({ inline, theme }: { inline: readonly Inline[]; theme: Theme }) {
  return (
    <>
      {inline.map((span, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: 行内片段没有别的标识
        <Fragment key={index}>{spanView(span, theme)}</Fragment>
      ))}
    </>
  );
}

function spanView(span: Inline, theme: Theme): ReactNode {
  switch (span.kind) {
    case 'text':
      return span.text;
    case 'code':
      return <Text style={[styles.code, { backgroundColor: theme.muted }]}>{span.text}</Text>;
    case 'strong':
      return (
        <Text style={styles.strong}>
          <Spans inline={span.children} theme={theme} />
        </Text>
      );
    case 'em':
      return (
        <Text style={styles.em}>
          <Spans inline={span.children} theme={theme} />
        </Text>
      );
    case 'del':
      return (
        <Text style={styles.del}>
          <Spans inline={span.children} theme={theme} />
        </Text>
      );
    case 'link':
      return (
        <Text
          style={[styles.link, { color: theme.running }]}
          onPress={
            /^(https?:|mailto:)/i.test(span.url) ? () => void Linking.openURL(span.url) : undefined
          }
          accessibilityRole="link"
        >
          <Spans inline={span.children} theme={theme} />
        </Text>
      );
  }
}

const styles = StyleSheet.create({
  blocks: { gap: 10 },
  body: { fontSize: TEXT.body, lineHeight: 23 },
  heading: { fontWeight: '600', lineHeight: 28 },
  list: { gap: 4 },
  item: { flexDirection: 'row', gap: 8 },
  marker: { minWidth: 16, textAlign: 'right', fontVariant: ['tabular-nums'] },
  itemBody: { flex: 1, gap: 4 },
  quote: { borderLeftWidth: 3, paddingLeft: 12 },
  // 表格框贴着内容的宽度，宽过屏幕时横向滚动。
  table: {
    borderWidth: 1,
    borderRadius: RADIUS.tile,
    overflow: 'hidden',
    minWidth: 126,
    alignSelf: 'flex-start',
    maxWidth: '100%',
  },
  row: { flexDirection: 'row' },
  cell: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: TEXT.small,
  },
  headerCell: { fontWeight: '600' },
  code: { fontFamily: MONO, fontSize: 14 },
  strong: { fontWeight: '600' },
  em: { fontStyle: 'italic' },
  del: { textDecorationLine: 'line-through' },
  link: { textDecorationLine: 'underline' },
  rule: { height: StyleSheet.hairlineWidth },
});
