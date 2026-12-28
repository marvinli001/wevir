import { memo, useState } from 'react';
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
import { codePreview, codeRows, highlight } from '../lib/code';
import { widestLine } from '../lib/diff';
import { RADIUS, TEXT, type Theme } from '../theme';
import { CopyButton, Reader, ReaderButton } from './reader';
import { Icon } from './ui';

export const CodeSpans = memo(function CodeSpans({
  text,
  lang,
  theme,
}: {
  text: string;
  lang: string;
  theme: Theme;
}) {
  return highlight(text, lang).map((token) =>
    token.color ? (
      <Text key={token.start} style={{ color: theme[token.color] }}>
        {token.text}
      </Text>
    ) : (
      token.text
    ),
  );
});

export function WrapButton({ wrap, toggle }: { wrap: boolean; toggle: () => void }) {
  return (
    <ReaderButton
      icon={{ ios: 'return', android: 'wrap_text' }}
      label={t('reading.wrap')}
      selected={wrap}
      onPress={toggle}
    />
  );
}

export function CodeBlock({
  text,
  lang,
  theme,
  onLongPress,
}: {
  text: string;
  lang: string;
  theme: Theme;
  onLongPress: (() => void) | undefined;
}) {
  const [wrap, setWrap] = useState(false);
  const { width } = useWindowDimensions();
  const [full, setFull] = useState(false);
  const { preview, folded, count } = codePreview(text);
  const rows = full ? codeRows(text) : [];
  const title = lang || t('reading.code');
  const content = (
    <Text
      style={[styles.code, { color: theme.foreground }]}
      selectable={!onLongPress}
      onLongPress={onLongPress}
    >
      <CodeSpans text={preview} lang={lang} theme={theme} />
    </Text>
  );
  return (
    <View style={[styles.box, { backgroundColor: theme.muted, borderColor: theme.border }]}>
      <View style={[styles.head, { borderBottomColor: theme.borderStrong }]}>
        <Text
          numberOfLines={1}
          onLongPress={onLongPress}
          style={[styles.label, { color: theme.softForeground }]}
        >
          {title}
        </Text>
        <WrapButton wrap={wrap} toggle={() => setWrap(!wrap)} />
        <CopyButton text={text} />
      </View>
      {wrap ? (
        content
      ) : (
        <ScrollView horizontal keyboardShouldPersistTaps="handled" style={{ flexGrow: 0 }}>
          {content}
        </ScrollView>
      )}
      {folded && (
        <Pressable
          accessibilityRole="button"
          style={[styles.footer, { borderTopColor: theme.borderStrong }]}
          onPress={() => setFull(true)}
        >
          <Icon
            name={{ ios: 'arrow.up.left.and.arrow.down.right', android: 'fullscreen' }}
            color={theme.softForeground}
            size={14}
          />
          <Text style={{ fontSize: TEXT.small, color: theme.foreground }}>
            {count === 1 ? t('reading.fullscreen') : t('reading.allLines', { n: count })}
          </Text>
        </Pressable>
      )}
      {full && (
        <Reader
          title={title}
          actions={
            <>
              <WrapButton wrap={wrap} toggle={() => setWrap(!wrap)} />
              <CopyButton text={text} />
            </>
          }
          close={() => setFull(false)}
        >
          <ScrollView horizontal scrollEnabled={!wrap} bounces={false}>
            <FlatList
              style={{
                width: wrap
                  ? width
                  : Math.max(
                      width,
                      90 +
                        widestLine(rows.map((row) => row.text.replaceAll('\t', '        '))) * 8.5,
                    ),
              }}
              data={rows}
              keyExtractor={(_, index) => String(index)}
              contentContainerStyle={{ paddingVertical: 12 }}
              windowSize={7}
              renderItem={({ item }) => (
                <View style={styles.line}>
                  <Text style={[styles.number, { color: theme.mutedForeground }]}>
                    {item.number}
                  </Text>
                  <Text selectable style={[styles.source, { color: theme.foreground }]}>
                    <CodeSpans text={item.text} lang={lang} theme={theme} />
                  </Text>
                </View>
              )}
            />
          </ScrollView>
        </Reader>
      )}
    </View>
  );
}

const font = {
  fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
  fontSize: 13,
  lineHeight: 19,
};
const styles = StyleSheet.create({
  box: { borderRadius: RADIUS.control, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  label: { flex: 1, fontSize: TEXT.caption, fontWeight: '600' },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 42,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  code: { ...font, padding: 12 },
  line: { flexDirection: 'row', gap: 10, paddingRight: 12 },
  number: { ...font, textAlign: 'right', width: 52, fontSize: 11 },
  source: { ...font, flex: 1 },
});
