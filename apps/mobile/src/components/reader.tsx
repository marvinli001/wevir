import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { type ReactNode, useEffect, useState } from 'react';
import { Alert, AppState, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { t } from '../i18n';
import { useLock } from '../state/lock';
import { TEXT, useTheme } from '../theme';
import { Icon, type IconName } from './ui';

export function Reader({
  title,
  actions,
  children,
  close,
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
  close: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { enabled } = useLock();
  // 原生 Modal 在 App 锁上层，进后台时一并关闭。
  useEffect(() => {
    if (!enabled) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') close();
    });
    return () => sub.remove();
  }, [close, enabled]);
  return (
    <Modal onRequestClose={close} animationType="fade">
      <View
        style={{
          flex: 1,
          backgroundColor: theme.background,
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
        }}
      >
        <View style={[styles.head, { borderBottomColor: theme.border }]}>
          <Text numberOfLines={1} style={[styles.title, { color: theme.foreground }]}>
            {title}
          </Text>
          {actions}
          <ReaderButton
            icon={{ ios: 'xmark', android: 'close' }}
            label={t('continuity.close')}
            onPress={close}
          />
        </View>
        {children}
      </View>
    </Modal>
  );
}

export function ReaderButton({
  label,
  icon,
  onPress,
  selected,
}: {
  label: string;
  icon: IconName;
  onPress: () => void;
  selected?: boolean;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => [styles.button, { opacity: pressed ? 0.5 : 1 }]}
    >
      <Icon name={icon} color={selected ? theme.running : theme.softForeground} size={18} />
    </Pressable>
  );
}

export async function copyText(text: string) {
  try {
    if (await Clipboard.setStringAsync(text)) {
      void Haptics.selectionAsync().catch(() => {});
      return true;
    }
  } catch {
    // 系统拒绝写入剪贴板。
  }
  Alert.alert(t('reading.copyFailed'));
  return false;
}

export function CopyButton({ text, label = t('bot.copy') }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <ReaderButton
      label={copied ? t('reading.copied') : label}
      icon={
        copied
          ? { ios: 'checkmark', android: 'check' }
          : { ios: 'doc.on.doc', android: 'content_copy' }
      }
      onPress={() => void copyText(text).then(setCopied)}
    />
  );
}

const styles = StyleSheet.create({
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 16,
    paddingRight: 6,
    minHeight: 50,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { flex: 1, fontWeight: '600', fontSize: TEXT.body },
  button: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center' },
});
