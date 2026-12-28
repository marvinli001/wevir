import { useDeferredValue, useMemo, useState } from 'react';
import { FlatList, Keyboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { t } from '../i18n';
import { type FindResult, findItems, searchable } from '../lib/find';
import type { SessionItem } from '../lib/session-items';
import { TEXT, useTheme } from '../theme';
import { ReaderButton } from './reader';

export function FindText({
  result,
  preview = false,
  onLine,
}: {
  result: FindResult;
  preview?: boolean;
  onLine?: (y: number) => void;
}) {
  const theme = useTheme();
  const { item, start, hit } = result;
  const text = searchable(item);
  const excerpt = (str: string) => (preview ? str.replace(/\s+/g, ' ') : str);
  return (
    <Text
      key={start}
      selectable={!preview}
      numberOfLines={preview ? 3 : undefined}
      style={{ flexShrink: 1, fontSize: TEXT.body, lineHeight: 23, color: theme.foreground }}
      onTextLayout={
        onLine
          ? (e) => {
              let pos = 0;
              for (const line of e.nativeEvent.lines) {
                pos += line.text.length;
                if (pos > start) {
                  onLine(line.y);
                  break;
                }
              }
            }
          : undefined
      }
    >
      {excerpt(text.slice(preview ? Math.max(0, start - 32) : 0, start))}
      <Text style={{ backgroundColor: `${theme.warning}66`, fontWeight: '600' }}>{hit}</Text>
      {excerpt(text.slice(start + hit.length, preview ? start + hit.length + 120 : undefined))}
    </Text>
  );
}

export function SessionFind({
  items,
  close,
  pick,
  current,
  top,
}: {
  items: readonly SessionItem[];
  close: () => void;
  pick: (result: FindResult | undefined) => void;
  current: FindResult | undefined;
  top: number;
}) {
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(true);
  const theme = useTheme();
  const needle = useDeferredValue(query);
  const results = useMemo(() => findItems(items, needle), [items, needle]);
  const index = current
    ? results.findIndex((r) => r.item.key === current.item.key && r.start === current.start)
    : -1;
  const select = (i: number) => {
    if (!results.length || needle !== query) return;
    Keyboard.dismiss();
    setExpanded(false);
    pick(results[(i + results.length) % results.length]);
  };
  return (
    <View
      style={{
        position: 'absolute',
        top,
        left: 0,
        right: 0,
        zIndex: 2,
        backgroundColor: theme.background,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderColor: theme.border,
      }}
    >
      <View
        style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, height: 52 }}
      >
        <TextInput
          value={query}
          maxLength={256}
          onChangeText={(value) => {
            setQuery(value);
            pick(undefined);
            setExpanded(true);
          }}
          onFocus={() => setExpanded(true)}
          onSubmitEditing={() => select(index + 1)}
          returnKeyType="search"
          autoFocus
          autoCorrect={false}
          autoCapitalize="none"
          placeholder={t('session.find')}
          accessibilityLabel={t('session.find')}
          placeholderTextColor={theme.mutedForeground}
          style={{
            flex: 1,
            color: theme.foreground,
            backgroundColor: theme.muted,
            borderRadius: 12,
            height: 38,
            paddingHorizontal: 10,
            fontSize: TEXT.body,
          }}
        />
        <Text style={{ color: theme.mutedForeground, paddingLeft: 6, fontSize: TEXT.caption }}>
          {index >= 0 ? `${index + 1}/` : ''}
          {results.length}
        </Text>
        <ReaderButton
          icon={{ ios: 'chevron.up', android: 'keyboard_arrow_up' }}
          label={t('reading.previous')}
          onPress={() => select(index < 0 ? -1 : index - 1)}
        />
        <ReaderButton
          icon={{ ios: 'chevron.down', android: 'keyboard_arrow_down' }}
          label={t('reading.next')}
          onPress={() => select(index + 1)}
        />
        <ReaderButton
          icon={{ ios: 'xmark', android: 'close' }}
          label={t('continuity.close')}
          onPress={close}
        />
      </View>
      {expanded && (
        <FlatList
          style={{ maxHeight: 210 }}
          data={results}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          keyExtractor={(r) => `${r.item.key}:${r.start}`}
          ListEmptyComponent={
            <Text style={{ textAlign: 'center', padding: 14, color: theme.mutedForeground }}>
              {t('session.noMatch')}
            </Text>
          }
          renderItem={({ item, index }) => (
            <Pressable
              accessibilityRole="button"
              onPress={() => select(index)}
              style={{
                padding: 12,
                borderTopWidth: StyleSheet.hairlineWidth,
                borderColor: theme.border,
              }}
            >
              <FindText result={item} preview />
            </Pressable>
          )}
        />
      )}
    </View>
  );
}
