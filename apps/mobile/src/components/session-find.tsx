import { useDeferredValue, useMemo, useState } from 'react';
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { t } from '../i18n';
import { findItems } from '../lib/find';
import type { SessionItem } from '../lib/session-items';
import { TEXT, useTheme } from '../theme';
import { Reader } from './reader';
import { Icon } from './ui';

export function SessionFind({
  items,
  close,
  pick,
}: {
  items: readonly SessionItem[];
  close: () => void;
  pick: (item: SessionItem) => void;
}) {
  const [query, setQuery] = useState('');
  const theme = useTheme();
  const needle = useDeferredValue(query);
  const results = useMemo(() => findItems(items, needle), [items, needle]);
  return (
    <Reader title={t('session.find')} close={close}>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={[styles.search, { backgroundColor: theme.muted }]}>
          <Icon
            name={{ ios: 'magnifyingglass', android: 'search' }}
            size={16}
            color={theme.mutedForeground}
          />
          <TextInput
            maxLength={256}
            value={query}
            onChangeText={setQuery}
            placeholder={t('session.find')}
            accessibilityLabel={t('session.find')}
            placeholderTextColor={theme.mutedForeground}
            autoFocus
            autoCorrect={false}
            autoCapitalize="none"
            clearButtonMode="while-editing"
            style={{ flex: 1, color: theme.foreground, fontSize: TEXT.body }}
          />
          <Text style={{ color: theme.mutedForeground }}>{results.length}</Text>
        </View>
        <FlatList
          data={results}
          keyExtractor={(result) => result.item.key}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          ListEmptyComponent={
            <Text style={{ textAlign: 'center', marginTop: 20, color: theme.mutedForeground }}>
              {t('session.noMatch')}
            </Text>
          }
          renderItem={({ item: { item, before, hit, after } }) => (
            <Pressable
              accessibilityRole="button"
              onPress={() => pick(item)}
              style={({ pressed }) => [
                styles.result,
                { opacity: pressed ? 0.6 : 1, borderColor: theme.border },
              ]}
            >
              <Icon
                color={theme.mutedForeground}
                size={15}
                name={
                  item.kind === 'user'
                    ? { ios: 'person', android: 'person' }
                    : item.kind === 'tool'
                      ? { ios: 'wrench', android: 'build' }
                      : { ios: 'text.alignleft', android: 'notes' }
                }
              />
              <Text numberOfLines={3} style={[styles.resultText, { color: theme.foreground }]}>
                {before.replace(/\s+/g, ' ')}
                <Text style={{ backgroundColor: `${theme.warning}36`, fontWeight: '600' }}>
                  {hit}
                </Text>
                {after.replace(/\s+/g, ' ')}
              </Text>
            </Pressable>
          )}
        />
      </KeyboardAvoidingView>
    </Reader>
  );
}
const styles = StyleSheet.create({
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    margin: 12,
    paddingHorizontal: 14,
    minHeight: 46,
    gap: 10,
    borderRadius: 18,
  },
  result: {
    marginHorizontal: 16,
    flexDirection: 'row',
    gap: 12,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
  },
  resultText: { flex: 1, fontSize: TEXT.body, lineHeight: 23 },
});
