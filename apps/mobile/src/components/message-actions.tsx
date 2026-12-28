import { useState } from 'react';
import { Alert, Keyboard, Platform, Pressable, StyleSheet, Text, TextInput } from 'react-native';
import { t } from '../i18n';
import { withInsertion } from '../lib/compose-text';
import { parseMarkdown, readingText } from '../lib/markdown';
import { insertDraft } from '../state/drafts';
import { TEXT, useTheme } from '../theme';
import { CopyButton, copyText, Reader } from './reader';
import { type SheetAction, useActionSheet } from './sheets';

export function addToDraft(key: string, text: string, quote = true) {
  const error = insertDraft(key, (draft) => withInsertion(draft, text, quote));
  if (error) Alert.alert(t(error));
  return !error;
}

export function useMessageActions(draftKey: string | undefined) {
  const [sheet, show] = useActionSheet();
  const [selection, setSelection] = useState<string>();
  const menu = (
    text: string,
    extra: SheetAction[] = [],
    reuse = false,
    reactions?: SheetAction[],
  ) => {
    Keyboard.dismiss();
    const actions: SheetAction[] = [];
    if (text) {
      const plain = reuse ? text : readingText(parseMarkdown(text)) || text;
      actions.push({ label: t('bot.copy'), onPress: () => void copyText(plain) });
      if (plain !== text)
        actions.push({ label: t('reading.markdown'), onPress: () => void copyText(text) });
      actions.push({ label: t('reading.select'), onPress: () => setSelection(plain) });
      if (draftKey) {
        actions.push({ label: t('reading.quote'), onPress: () => addToDraft(draftKey, text) });
        if (reuse)
          actions.push({
            label: t('reading.reuse'),
            onPress: () => addToDraft(draftKey, text, false),
          });
      }
    }
    if (actions.length || extra.length) show([...actions, ...extra], undefined, reactions);
  };
  return {
    menu,
    element: (
      <>
        {sheet}
        {selection !== undefined && (
          <SelectText text={selection} draftKey={draftKey} close={() => setSelection(undefined)} />
        )}
      </>
    ),
  };
}

function SelectText({
  text,
  draftKey,
  close,
}: {
  text: string;
  draftKey: string | undefined;
  close: () => void;
}) {
  const theme = useTheme();
  const [range, setRange] = useState({ start: 0, end: 0 });
  const selected = text.slice(range.start, range.end);
  return (
    <Reader
      title={t('reading.select')}
      close={close}
      actions={
        <>
          <CopyButton text={selected || text} />
          {draftKey && (
            <Pressable
              accessibilityRole="button"
              disabled={!selected}
              accessibilityState={{ disabled: !selected }}
              style={styles.quote}
              onPress={() => {
                if (addToDraft(draftKey, selected)) close();
              }}
            >
              <Text
                style={{
                  color: selected ? theme.foreground : theme.mutedForeground,
                  fontWeight: '600',
                }}
              >
                {t('reading.quote')}
              </Text>
            </Pressable>
          )}
        </>
      }
    >
      {/* Android 的 editable=false 会禁用选择。受控原文不接收编辑。 */}
      <TextInput
        multiline
        value={text}
        editable={Platform.OS === 'android'}
        showSoftInputOnFocus={false}
        autoCorrect={false}
        spellCheck={false}
        textAlignVertical="top"
        accessibilityLabel={t('reading.select')}
        onSelectionChange={(e) => setRange(e.nativeEvent.selection)}
        style={[styles.text, { color: theme.foreground }]}
      />
    </Reader>
  );
}

const styles = StyleSheet.create({
  text: {
    flex: 1,
    fontSize: TEXT.body,
    lineHeight: 24,
    paddingHorizontal: 16,
    paddingVertical: 16,
  },
  quote: { paddingHorizontal: 8, minHeight: 44, justifyContent: 'center' },
});
