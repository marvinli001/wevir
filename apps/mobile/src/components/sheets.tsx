// 两种小弹层：Android 的操作列表（底部的 Material 列表，Android 的 Alert 至多三个按钮）与改名框（两边都是同一个 Modal，Android 没有
// `Alert.prompt`）。按钮上的菜单用 menu.tsx 的 MenuTrigger 与 header-button.tsx 的 HeaderMenu：iOS 是贴着按钮的系统菜单，Android 是
// 这里的列表。

import { useCallback, useEffect, useState } from 'react';
import {
  ActionSheetIOS,
  AppState,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { t } from '../i18n';
import { useLock } from '../state/lock';
import { RADIUS, SPACE, TEXT, useTheme } from '../theme';
import { Button, Icon } from './ui';

export interface SheetAction {
  label: string;
  /** 名称可能重复时给。 */
  id?: string;
  destructive?: boolean;
  /** 单选列表里选中的一项（Android 的列表在行尾打勾）。 */
  checked?: boolean;
  /** 名称下面的一行小字。 */
  subtitle?: string;
  onPress: () => void;
}

/** iOS 用系统操作表，Android 用底部列表。 */
export function useActionSheet(): [
  element: React.ReactNode,
  show: (
    actions: readonly SheetAction[],
    title?: string,
    reactions?: readonly SheetAction[],
  ) => void,
] {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState<{
    actions: readonly SheetAction[];
    title?: string;
    reactions?: readonly SheetAction[];
  }>();
  const { enabled } = useLock();
  useEffect(() => {
    if (!enabled || !open) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') setOpen(undefined);
    });
    return () => sub.remove();
  }, [enabled, open]);
  const show = useCallback(
    (actions: readonly SheetAction[], title?: string, reactions?: readonly SheetAction[]) => {
      if (Platform.OS === 'ios' && !reactions?.length) {
        ActionSheetIOS.showActionSheetWithOptions(
          {
            title,
            options: [...actions.map((action) => action.label), t('add.cancel')],
            cancelButtonIndex: actions.length,
            destructiveButtonIndex: actions.flatMap((a, i) => (a.destructive ? [i] : [])),
            userInterfaceStyle: theme.dark ? 'dark' : 'light',
          },
          (index) => actions[index]?.onPress(),
        );
      } else
        setOpen({
          actions,
          ...(reactions && { reactions }),
          ...(title !== undefined && { title }),
        });
    },
    [theme.dark],
  );
  const element =
    open === undefined ? null : (
      <Modal visible transparent animationType="fade" onRequestClose={() => setOpen(undefined)}>
        <Pressable style={styles.backdrop} onPress={() => setOpen(undefined)}>
          <View
            style={[
              styles.sheet,
              { backgroundColor: theme.card, paddingBottom: Math.max(insets.bottom, 12) },
            ]}
          >
            {open.reactions && (
              <View
                style={{
                  flexDirection: 'row',
                  paddingHorizontal: 14,
                  justifyContent: 'space-evenly',
                }}
              >
                {open.reactions.map((action) => (
                  <Pressable
                    key={action.label}
                    accessibilityRole="button"
                    onPress={() => {
                      setOpen(undefined);
                      action.onPress();
                    }}
                    style={{
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 44,
                      height: 48,
                    }}
                  >
                    <Text style={{ fontSize: 24 }}>{action.label}</Text>
                  </Pressable>
                ))}
              </View>
            )}
            {open?.title !== undefined && (
              <Text style={[styles.sheetTitle, { color: theme.mutedForeground }]}>
                {open.title}
              </Text>
            )}
            <ScrollView keyboardShouldPersistTaps="handled">
              {open?.actions.map((action) => (
                <Pressable
                  key={action.id ?? action.label}
                  accessibilityRole="button"
                  android_ripple={{ color: theme.muted }}
                  onPress={() => {
                    setOpen(undefined);
                    action.onPress();
                  }}
                  style={styles.sheetRow}
                >
                  <View style={styles.sheetLabel}>
                    <Text
                      style={[
                        styles.sheetText,
                        { color: action.destructive ? theme.destructive : theme.foreground },
                      ]}
                    >
                      {action.label}
                    </Text>
                    {action.subtitle !== undefined && (
                      <Text style={[styles.sheetSubtitle, { color: theme.mutedForeground }]}>
                        {action.subtitle}
                      </Text>
                    )}
                  </View>
                  {action.checked === true && (
                    <Icon name={{ android: 'check' }} size={22} color={theme.foreground} />
                  )}
                </Pressable>
              ))}
            </ScrollView>
          </View>
        </Pressable>
      </Modal>
    );
  return [element, show];
}

/** 改名框：一行输入、取消与保存。 */
export function RenameDialog({
  visible,
  initial,
  maxLength,
  onCancel,
  onSave,
}: {
  visible: boolean;
  initial: string;
  maxLength: number;
  onCancel: () => void;
  onSave: (title: string) => Promise<void>;
}) {
  const theme = useTheme();
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const ready = value.trim() !== '' && !busy;
  const save = () => {
    if (!ready) return;
    setBusy(true);
    setFailed(false);
    onSave(value.trim())
      .catch(() => setFailed(true))
      .finally(() => setBusy(false));
  };
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onShow={() => {
        setValue(initial);
        setFailed(false);
      }}
      onRequestClose={onCancel}
    >
      <KeyboardAvoidingView
        style={styles.center}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Pressable style={StyleSheet.absoluteFill} onPress={onCancel} />
        <View style={[styles.dialog, { backgroundColor: theme.card }]}>
          <Text style={[styles.dialogTitle, { color: theme.foreground }]}>
            {t('session.rename')}
          </Text>
          <TextInput
            value={value}
            onChangeText={setValue}
            maxLength={maxLength}
            autoFocus
            selectTextOnFocus
            returnKeyType="done"
            onSubmitEditing={save}
            selectionColor={theme.foreground}
            style={[styles.input, { color: theme.foreground, backgroundColor: theme.muted }]}
            testID="rename-input"
          />
          {failed && (
            <Text style={[styles.error, { color: theme.destructive }]}>
              {t('session.renameFailed')}
            </Text>
          )}
          <View style={styles.buttons}>
            <View style={styles.button}>
              <Button kind="secondary" title={t('add.cancel')} onPress={onCancel} />
            </View>
            <View style={styles.button}>
              <Button title={t('session.save')} disabled={!ready} onPress={save} />
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0, 0, 0, 0.32)' },
  sheet: { maxHeight: '88%', borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingTop: 12 },
  sheetTitle: { fontSize: TEXT.small, paddingHorizontal: 24, paddingVertical: 8 },
  sheetRow: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 24,
  },
  sheetLabel: { flex: 1, paddingVertical: 8, gap: 2 },
  sheetText: { fontSize: TEXT.body },
  sheetSubtitle: { fontSize: TEXT.small },
  center: {
    flex: 1,
    justifyContent: 'center',
    padding: SPACE.page * 2,
    backgroundColor: 'rgba(0, 0, 0, 0.32)',
  },
  dialog: { borderRadius: RADIUS.card, borderCurve: 'continuous', padding: 20, gap: 14 },
  dialogTitle: { fontSize: TEXT.title, fontWeight: '600' },
  input: {
    fontSize: TEXT.body,
    borderRadius: RADIUS.control,
    borderCurve: 'continuous',
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  error: { fontSize: TEXT.small },
  buttons: { flexDirection: 'row', gap: 10 },
  button: { flex: 1 },
});
