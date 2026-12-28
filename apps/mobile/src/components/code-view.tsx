// 只读的代码视图：diff（两列行号、增删底色、`@@` 段头）与完整文件（一列行号）共用。竖向是虚拟化的 FlatList，
// 外面套一层横向的 ScrollView，宽度按最长的一行算，可切换自动换行。

import { useRouter } from 'expo-router';
import {
  createContext,
  type ReactElement,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { t } from '../i18n';
import { type CodeSource, lineQuote } from '../lib/code';
import { type DiffRow, displayLine, widestLine } from '../lib/diff';
import { canInsertDraft } from '../state/drafts';
import { useComputer, useRegistry } from '../state/registry';
import { TEXT, type Theme } from '../theme';
import { CodeSpans, WrapButton } from './code-block';
import { addToDraft } from './message-actions';
import { CopyButton, ReaderButton } from './reader';

const FONT = Platform.select({ ios: 'Menlo', default: 'monospace' });
const FONT_SIZE = 12;
/** 等宽字体一格的宽度（Menlo / Roboto Mono 约 0.6 em），略放宽一点免得最后几个字被裁。 */
const CHAR_WIDTH = FONT_SIZE * 0.62;
const LINE_HEIGHT = 32;
const PADDING = 12;

const QuoteContext = createContext<((text: string) => void) | undefined>(undefined);

export function QuoteTarget({
  computer,
  sessionId,
  children,
}: {
  computer: string;
  sessionId: string | undefined;
  children: ReactNode;
}) {
  const snapshot = useComputer(computer);
  const registry = useRegistry();
  const router = useRouter();
  const key = snapshot && sessionId ? `${snapshot.record.routeId}/${sessionId}` : undefined;
  const quote =
    key && canInsertDraft(key) && registry.link(computer)?.sessions?.canWrite
      ? (text: string) => {
          if (addToDraft(key, text))
            router.dismissTo({
              pathname: '/session/[key]',
              params: { key: `${computer}/${sessionId}` },
            });
        }
      : undefined;
  return <QuoteContext value={quote}>{children}</QuoteContext>;
}

export interface CodeViewProps {
  source: CodeSource;
  rows: readonly DiffRow[];
  /** `diff` 两列行号与增删标记；`file` 一列行号（`newLine`）。 */
  mode: 'diff' | 'file';
  theme: Theme;
  header?: ReactElement | null;
  footer?: ReactElement | null;
  onEndReached?: () => void;
  /** 底部浮着的工具栏占的高度。 */
  bottomInset: number;
  focusLine?: number | undefined;
}

export function CodeView({
  source,
  rows,
  mode,
  theme,
  header,
  footer,
  onEndReached,
  bottomInset,
  focusLine,
}: CodeViewProps) {
  const [wrap, setWrap] = useState(false);
  const [range, setRange] = useState<{ anchor: number; end: number }>();
  const quote = useContext(QuoteContext);
  const selected = range && lineQuote(source, rows, range.anchor, range.end);
  const lang = source.path.split('.').at(-1) ?? '';
  const select = (index: number) => {
    const anchor = range?.anchor;
    if (anchor === index && range?.end === index) setRange(undefined);
    else if (anchor !== undefined && lineQuote(source, rows, anchor, index))
      setRange({ anchor, end: index });
    else setRange({ anchor: index, end: index });
  };
  const { width: screen } = useWindowDimensions();
  const lines = useMemo(() => rows.map((row) => displayLine(row.text)), [rows]);
  const digits = useMemo(() => {
    let max = 0;
    for (const row of rows) {
      if (row.kind === 'hunk' || row.kind === 'note') continue;
      max = Math.max(max, row.oldLine ?? 0, row.newLine ?? 0);
    }
    return Math.max(2, String(max).length);
  }, [rows]);
  const numberWidth = digits * CHAR_WIDTH + 10;
  const gutter = mode === 'diff' ? numberWidth * 2 + CHAR_WIDTH * 2 : numberWidth + 6;
  const width = wrap
    ? screen
    : Math.max(screen, gutter + widestLine(lines) * CHAR_WIDTH + PADDING * 2);

  const list = useRef<FlatList<DiffRow>>(null);
  const [headerHeight, setHeaderHeight] = useState(0);
  const [laidOut, setLaidOut] = useState(false);
  const focusIndex = useMemo(
    () => (focusLine ? rows.findIndex((row) => 'newLine' in row && row.newLine === focusLine) : -1),
    [rows, focusLine],
  );
  useEffect(() => {
    if (laidOut && focusIndex >= 0) {
      if (wrap)
        list.current?.scrollToIndex({ index: focusIndex, viewPosition: 0.3, animated: false });
      else
        list.current?.scrollToOffset({
          offset: Math.max(0, headerHeight + (focusIndex - 2) * LINE_HEIGHT),
          animated: false,
        });
    }
  }, [laidOut, focusIndex, headerHeight, wrap]);
  return (
    <>
      <ScrollView
        horizontal
        scrollEnabled={!wrap}
        contentInsetAdjustmentBehavior="never"
        showsHorizontalScrollIndicator={false}
        bounces={false}
      >
        <FlatList
          ref={list}
          onScrollToIndexFailed={({ index, averageItemLength }) =>
            list.current?.scrollToOffset({
              offset: headerHeight + index * averageItemLength,
              animated: false,
            })
          }
          onLayout={() => setLaidOut(true)}
          style={{ width }}
          data={rows}
          keyExtractor={(_, index) => String(index)}
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{ paddingBottom: bottomInset + (selected ? 120 : 64) }}
          scrollIndicatorInsets={{ bottom: bottomInset }}
          getItemLayout={
            wrap
              ? undefined
              : (_, index) => ({
                  length: LINE_HEIGHT,
                  offset: headerHeight + LINE_HEIGHT * index,
                  index,
                })
          }
          initialNumToRender={60}
          maxToRenderPerBatch={80}
          windowSize={11}
          onEndReached={onEndReached}
          onEndReachedThreshold={2}
          ListHeaderComponent={
            header !== undefined && header !== null ? (
              <View
                style={{ width: screen }}
                onLayout={(e) => setHeaderHeight(e.nativeEvent.layout.height)}
              >
                {header}
              </View>
            ) : undefined
          }
          ListFooterComponent={
            footer !== undefined && footer !== null ? (
              <View style={{ width: screen }}>{footer}</View>
            ) : undefined
          }
          renderItem={({ item, index }) => (
            <Line
              wrap={wrap}
              lang={lang}
              select={() => select(index)}
              selected={
                !!range &&
                index >= Math.min(range.anchor, range.end) &&
                index <= Math.max(range.anchor, range.end)
              }
              highlighted={index === focusIndex}
              row={item}
              text={lines[index] ?? ''}
              mode={mode}
              numberWidth={numberWidth}
              theme={theme}
            />
          )}
        />
      </ScrollView>
      <View
        style={{
          position: 'absolute',
          right: 12,
          bottom: bottomInset + (selected ? 68 : 10),
          borderRadius: 22,
          backgroundColor: theme.card,
          borderColor: theme.border,
          borderWidth: StyleSheet.hairlineWidth,
        }}
      >
        <WrapButton wrap={wrap} toggle={() => setWrap(!wrap)} />
      </View>
      {selected && (
        <View
          style={[
            styles.selection,
            { bottom: bottomInset, backgroundColor: theme.card, borderColor: theme.borderStrong },
          ]}
        >
          <Text
            numberOfLines={1}
            ellipsizeMode="head"
            style={{ flex: 1, color: theme.foreground, fontSize: TEXT.caption }}
          >
            {selected.label}
          </Text>
          <CopyButton text={selected.text} />
          {quote && (
            <Pressable
              accessibilityRole="button"
              style={{ padding: 10 }}
              onPress={() => quote(`${selected.label}\n${selected.text}`)}
            >
              <Text style={{ fontWeight: '600', color: theme.foreground }}>
                {t('reading.quote')}
              </Text>
            </Pressable>
          )}
          <ReaderButton
            icon={{ ios: 'xmark', android: 'close' }}
            label={t('continuity.close')}
            onPress={() => setRange(undefined)}
          />
        </View>
      )}
    </>
  );
}

function Line({
  wrap,
  selected,
  select,
  lang,
  highlighted,
  row,
  text,
  mode,
  numberWidth,
  theme,
}: {
  wrap: boolean;
  highlighted: boolean;
  selected: boolean;
  select: () => void;
  lang: string;
  row: DiffRow;
  text: string;
  mode: 'diff' | 'file';
  numberWidth: number;
  theme: Theme;
}) {
  if (row.kind === 'hunk') {
    return (
      <View style={[styles.line, { backgroundColor: theme.muted }]}>
        <Text
          style={[styles.code, styles.hunk, { color: theme.mutedForeground }]}
          numberOfLines={1}
        >
          {text}
        </Text>
      </View>
    );
  }
  if (row.kind === 'note') {
    return (
      <View style={styles.line}>
        <Text
          style={[styles.code, styles.hunk, { color: theme.mutedForeground }]}
          numberOfLines={1}
        >
          {text}
        </Text>
      </View>
    );
  }
  const tint =
    row.kind === 'add' ? theme.success : row.kind === 'remove' ? theme.destructive : undefined;
  const number = { width: numberWidth, color: theme.mutedForeground };
  return (
    <Pressable
      onPress={select}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      style={[
        styles.line,
        wrap && {
          height: 'auto',
          minHeight: LINE_HEIGHT,
          alignItems: 'flex-start',
          paddingVertical: 6,
        },
        selected
          ? { backgroundColor: `${theme.running}30` }
          : highlighted
            ? { backgroundColor: theme.muted }
            : tint !== undefined && { backgroundColor: `${tint}1c` },
      ]}
    >
      {mode === 'diff' && (
        <Text style={[styles.code, styles.number, number]}>{row.oldLine ?? ''}</Text>
      )}
      <Text style={[styles.code, styles.number, number]}>{row.newLine ?? ''}</Text>
      {mode === 'diff' && (
        <Text style={[styles.code, styles.sign, { color: tint ?? theme.mutedForeground }]}>
          {row.kind === 'add' ? '+' : row.kind === 'remove' ? '−' : ' '}
        </Text>
      )}
      <Text
        style={[styles.code, styles.text, { flex: 1, color: theme.foreground }]}
        numberOfLines={wrap ? undefined : 1}
      >
        <CodeSpans text={text} lang={lang} theme={theme} />
      </Text>
    </Pressable>
  );
}

/** 增删行数：绿色的 +N、红色的 −N。 */
export function Counts({
  added,
  removed,
  theme,
}: {
  added: number | undefined;
  removed: number | undefined;
  theme: Theme;
}) {
  return (
    <>
      {added !== undefined && <Text style={{ color: theme.success }}>+{added}</Text>}
      {added !== undefined && removed !== undefined && ' '}
      {removed !== undefined && <Text style={{ color: theme.destructive }}>−{removed}</Text>}
    </>
  );
}

/** 文件状态字母的颜色：新增绿、删除红、其余（修改、重命名）琥珀。 */
export function statusColor(theme: Theme, status: string): string {
  switch (status) {
    case 'added':
    case 'untracked':
      return theme.success;
    case 'deleted':
      return theme.destructive;
    default:
      return theme.warning;
  }
}

const styles = StyleSheet.create({
  selection: {
    position: 'absolute',
    left: 12,
    right: 12,
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 14,
    minHeight: 46,
    boxShadow: '0 2px 10px rgba(0,0,0,0.10)',
  },
  line: { height: LINE_HEIGHT, flexDirection: 'row', alignItems: 'center', paddingLeft: 6 },
  code: { fontFamily: FONT, fontSize: FONT_SIZE, lineHeight: 19 },
  number: { textAlign: 'right', paddingRight: 6, fontVariant: ['tabular-nums'] },
  sign: { width: CHAR_WIDTH * 2, textAlign: 'center' },
  text: { paddingRight: PADDING },
  hunk: { paddingHorizontal: PADDING, fontSize: TEXT.caption - 1 },
});
