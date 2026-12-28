// 对话底部的输入栏：iOS 26 是浮在内容上的玻璃胶囊，Android 与旧 iOS 是同形状的实底。空着时尾部是听写，有字时换成墨色的发送按钮
// （听写挪到它左边）。会话页、助理页与新建会话另外用到：前面一枚加照片的按钮（点开相册 / 拍照的菜单）、上面一排待发的照片、回合进行中
// 写着“插话 / 排队”的切换（点一下换成另一种，同桌面窄输入框），以及空着时的停止按钮。
// 听写（Host 有 `speech` 时，state/dictation.ts）：点麦克风开始录音，输入框换成录音条（红点与计时），前面 ✕ 丢掉、尾部 ✓ 结束并
// 转写，文字放到光标处，不自动发送。不能听写时麦克风灰着。
// 给了 `draftKey` 时没发出的字记在 state/drafts.ts，离开页面再回来还在。
// 给了 `model`（新建会话与会话页的模型按钮，components/model-picker.tsx）时照 Codex App 排成两行：上面是输入框，下面一排是加照片、
// 插话 / 排队、模型按钮、听写与发送。

import { sendOutcomeUnknown } from '@wevir/client-sdk';
import { MESSAGE_TEXT_MAX_LENGTH, type PendingDelivery } from '@wevir/protocol';
import { getRandomBytes } from 'expo-crypto';
import { GlassView } from 'expo-glass-effect';
import * as Haptics from 'expo-haptics';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  type GestureResponderEvent,
  type HostInstance,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  type TextInputInstance,
  View,
} from 'react-native';
import { type MessageKey, t } from '../i18n';
import { recalled, withInsertion } from '../lib/compose-text';
import { insertDictation, type SpeechClient } from '../lib/dictation';
import { clientMessageId } from '../lib/session-actions';
import { type Dictation, useDictation } from '../state/dictation';
import {
  beginDraft,
  loadDraft,
  readDraft,
  readDraftState,
  settleDraft,
  watchDraft,
  writeDraft,
} from '../state/drafts';
import { TEXT, useTheme } from '../theme';
import { type MenuSection, MenuTrigger } from './menu';
import { ModelAnchorContext } from './model-picker';
import { Reader } from './reader';
import { GLASS, Icon } from './ui';

export interface ComposerAttachment {
  key: string;
  uri: string;
  /** 还在上传。 */
  uploading: boolean;
  failed?: boolean;
}

export function Composer({
  onSend,
  disabled = false,
  placeholder,
  attachMenu,
  attachments = [],
  onRemoveAttachment,
  onRetryAttachment,
  busy = false,
  onStop,
  delivery,
  onDeliveryChange,
  speech,
  sessionId,
  onDictationError,
  canSend = true,
  autoFocus = false,
  history,
  draftKey,
  model,
}: {
  onSend: (text: string, clientMessageId: string) => Promise<void>;
  disabled?: boolean;
  placeholder?: string;
  /** 给了就在前面放一枚加照片的按钮，点开这个菜单。 */
  attachMenu?: readonly MenuSection[];
  attachments?: readonly ComposerAttachment[];
  onRetryAttachment?: (key: string) => void;
  onRemoveAttachment?: (key: string) => void;
  /** 回合在跑：空着时尾部是停止，发出的消息按 `delivery` 送达。 */
  busy?: boolean;
  onStop?: () => Promise<void>;
  delivery?: PendingDelivery;
  onDeliveryChange?: (delivery: PendingDelivery) => void;
  /** 给了就能听写（Host 支持 `speech`）。 */
  speech?: SpeechClient;
  /** 会话页：Host 开着润色时用这个会话的模型。 */
  sessionId?: string;
  /** 听写失败（`undefined`：清掉上一条）。 */
  onDictationError?: (key: MessageKey | undefined) => void;
  /** `false`：能写，发送按钮灰着（新建会话还在读选项）。 */
  canSend?: boolean;
  autoFocus?: boolean;
  /** 会话页的输入历史，最新在前，同时启用快捷短语。 */
  history?: readonly string[];
  /** 草稿的键（会话、助理各一个）。 */
  draftKey?: string;
  /** 模型按钮：给了就排成两行，按钮在下面一排、听写左边。 */
  model?: ReactNode;
}) {
  const theme = useTheme();
  const [text, setText] = useState(() => (draftKey !== undefined ? readDraft(draftKey) : ''));
  const [draftReady, setDraftReady] = useState(draftKey === undefined);
  const [loadedDraftKey, setLoadedDraftKey] = useState<string>();
  const [sendUncertain, setSendUncertain] = useState(() =>
    draftKey ? readDraftState(draftKey).uncertain : false,
  );
  useEffect(
    () =>
      draftKey
        ? watchDraft(
            draftKey,
            (value, previous) => {
              setSendUncertain(value.uncertain);
              setText((current) =>
                current === previous?.text || current === previous?.submittedText
                  ? value.text
                  : current,
              );
            },
            canSend,
          )
        : undefined,
    [draftKey, canSend],
  );
  const [draftError, setDraftError] = useState(false);
  const edited = useRef(false);
  const scope = useRef(draftKey);
  scope.current = draftKey;
  useEffect(() => {
    setDraftError(false);
    setLoadedDraftKey(undefined);
    edited.current = false;
    setDraftReady(draftKey === undefined);
    if (draftKey === undefined) {
      setText('');
      setSendUncertain(false);
      return;
    }
    setText(readDraft(draftKey));
    setSendUncertain(readDraftState(draftKey).uncertain);
    let active = true;
    void loadDraft(draftKey).then(
      (value) => {
        if (active) {
          if (!edited.current) setText(value.text);
          setSendUncertain(value.uncertain);
          setDraftReady(true);
          setLoadedDraftKey(draftKey);
        }
      },
      () => {
        if (active) {
          setDraftError(true);
          setLoadedDraftKey(draftKey);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [draftKey]);
  useEffect(() => {
    if (draftKey !== undefined && loadedDraftKey === draftKey && (draftReady || edited.current))
      void writeDraft(draftKey, text, sendUncertain).then(
        () => {
          if (scope.current === draftKey) setDraftError(false);
        },
        () => {
          if (scope.current === draftKey) setDraftError(true);
        },
      );
  }, [draftKey, draftReady, loadedDraftKey, text, sendUncertain]);
  const cursor = useRef(0);
  const column = useRef<HostInstance>(null);
  const dictation = useDictation({
    client: speech,
    ...(sessionId !== undefined && { sessionId }),
    onText: (transcript) =>
      setText((current) => {
        const next = insertDictation(current, Math.min(cursor.current, current.length), transcript);
        cursor.current = next.cursor;
        return next.text;
      }),
    onError: (key) => onDictationError?.(key),
  });
  const dictating = dictation.phase !== 'idle';
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const uploading = attachments.some((a) => a.uploading || a.failed);
  const empty = text.trim() === '' && attachments.length === 0;

  const [picker, setPicker] = useState<'history' | 'phrases'>();
  const input = useRef<TextInputInstance>(null);
  const recall = useRef<string>(undefined);
  const singleLine = useRef(true);
  const swipe = useRef<{ x: number; y: number }>(undefined);
  const phrases = PHRASES.map((key) => t(key));
  const allowed =
    history !== undefined &&
    draftReady &&
    !disabled &&
    !sending &&
    !sendUncertain &&
    canSend &&
    !dictating;
  const fill = (value: string, fromHistory = false) => {
    if (!allowed) return;
    const next = fromHistory ? value : withInsertion(text, value, false);
    if (next === undefined) {
      Alert.alert(t('reading.limit'));
      return;
    }
    recall.current = fromHistory ? next : undefined;
    edited.current = true;
    setText(next);
    setPicker(undefined);
    cursor.current = next.length;
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelection(next.length, next.length);
    });
  };
  const inputGestures =
    allowed && history?.length
      ? {
          onTouchStart: ({ nativeEvent: e }: GestureResponderEvent) => {
            swipe.current = { x: e.pageX, y: e.pageY };
          },
          onTouchEnd: ({ nativeEvent: e }: GestureResponderEvent) => {
            const start = swipe.current;
            swipe.current = undefined;
            if (!start || (text && (!singleLine.current || text.includes('\n')))) return;
            const dy = e.pageY - start.y;
            if (Math.abs(dy) < 34 || Math.abs(dy) < Math.abs(e.pageX - start.x) * 2) return;
            const next = recalled(history, text, recall.current, dy < 0);
            if (next !== undefined) {
              void Haptics.selectionAsync().catch(() => {});
              fill(next, true);
            }
          },
        }
      : {};
  const sections: readonly MenuSection[] | undefined =
    allowed && attachMenu
      ? [
          ...attachMenu,
          {
            items: [
              {
                label: t('composer.phrases'),
                icon: 'text.bubble',
                onPress: () => setPicker('phrases'),
              },
              ...(history.length
                ? [
                    {
                      label: t('composer.history'),
                      icon: 'clock' as const,
                      onPress: () => setPicker('history'),
                    },
                  ]
                : []),
            ],
          },
        ]
      : attachMenu;
  const [fan, setFan] = useState<number>();
  const bounds = useRef<{ top: number; bottom: number }[]>([]);
  const bubbles = useRef<(HostInstance | null)[]>([]);
  const held = useRef(false);
  const phraseIndex = (y: number) =>
    bounds.current.findIndex((box) => box && y >= box.top && y <= box.bottom);
  const quick = allowed
    ? {
        delayLongPress: 320,
        // 滑出按钮再滑回会再次触发 onPressIn，只有新触摸才能解除长按时的发送保护。
        // Pressability 在按钮外仍派发 onPressMove；扩大点击区会误发短滑。
        onTouchStart: () => {
          bounds.current = [];
          held.current = false;
          setFan(undefined);
        },
        onLongPress: () => {
          held.current = true;
          void Haptics.selectionAsync().catch(() => {});
          setFan(-1);
        },
        onPressMove: ({ nativeEvent: e }: GestureResponderEvent) => {
          if (!held.current) return;
          const index = phraseIndex(e.pageY);
          const next = index >= 0 && index < phrases.length ? index : -1;
          if (next !== fan) {
            setFan(next);
            if (next >= 0) void Haptics.selectionAsync().catch(() => {});
          }
        },
        onTouchCancel: () => {
          setFan(undefined);
        },
        onTouchEnd: ({ nativeEvent: e }: GestureResponderEvent) => {
          if (!held.current) return;
          const value = phrases[phraseIndex(e.pageY)];
          setFan(undefined);
          if (value) fill(value);
        },
      }
    : {};

  const send = () => {
    if (empty || sending || uploading || dictating || !canSend) return;
    const value = text;
    let id = clientMessageId(getRandomBytes);
    setSending(true);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    void (async () => {
      const attempt = draftKey ? await beginDraft(draftKey, value, id) : undefined;
      id = attempt?.clientMessageId ?? id;
      const sentText = attempt?.submittedText ?? value;
      if (scope.current === draftKey) setSendUncertain(true);
      await onSend(sentText, id);
      if (draftKey) await settleDraft(draftKey, sentText, id);
      if (scope.current === draftKey) {
        setSendUncertain(false);
        setText((current) => (current === sentText ? '' : current));
      }
    })()
      .catch(async (error: unknown) => {
        const uncertain = sendOutcomeUnknown(error);
        if (!uncertain && draftKey)
          await settleDraft(draftKey, undefined, id).catch(() => setDraftError(true));
        if (scope.current === draftKey) setSendUncertain(uncertain);
        console.warn('[wevir] could not send', error);
      })
      .finally(() => setSending(false));
  };

  const stop = () => {
    if (onStop === undefined || stopping) return;
    setStopping(true);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    onStop()
      .catch((error: unknown) => console.warn('[wevir] could not stop', error))
      .finally(() => setStopping(false));
  };

  const mic = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('dictation.start')}
      accessibilityState={{ disabled: !dictation.available || disabled }}
      {...(empty && !busy ? quick : {})}
      onPress={() => {
        if (allowed && empty && !busy && held.current) return;
        dictation.start();
      }}
      disabled={!dictation.available || disabled}
      hitSlop={6}
      style={({ pressed }) => [
        styles.action,
        { opacity: !dictation.available || disabled ? 0.4 : pressed ? 0.5 : 1 },
      ]}
      testID="composer-mic"
    >
      <Icon name={{ ios: 'mic', android: 'mic' }} size={20} color={theme.foreground} />
    </Pressable>
  );

  const action = dictating ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        dictation.phase === 'transcribing' ? t('dictation.transcribing') : t('dictation.stop')
      }
      onPress={dictation.stop}
      disabled={dictation.phase !== 'recording'}
      hitSlop={6}
      style={({ pressed }) => [
        styles.action,
        styles.send,
        { backgroundColor: theme.primary, opacity: pressed ? 0.6 : 1 },
      ]}
      testID="composer-dictation-stop"
    >
      {dictation.phase === 'recording' ? (
        <Icon
          name={{ ios: 'checkmark', android: 'check' }}
          size={16}
          weight="bold"
          color={theme.primaryForeground}
        />
      ) : (
        <ActivityIndicator size="small" color={theme.primaryForeground} />
      )}
    </Pressable>
  ) : !empty ? (
    <Pressable
      accessibilityRole="button"
      key="send"
      accessibilityLabel={t('bot.send')}
      {...quick}
      onPress={() => {
        if (!allowed || !held.current) send();
      }}
      disabled={sending || uploading || disabled || !canSend}
      hitSlop={6}
      style={({ pressed }) => [
        styles.action,
        styles.send,
        {
          backgroundColor: theme.primary,
          opacity: pressed || sending || uploading ? 0.6 : canSend ? 1 : 0.35,
        },
      ]}
      testID="composer-send"
    >
      <Icon
        name={{ ios: 'arrow.up', android: 'arrow_upward' }}
        size={17}
        weight="bold"
        color={theme.primaryForeground}
      />
    </Pressable>
  ) : busy && onStop !== undefined ? (
    <Pressable
      accessibilityRole="button"
      key="stop"
      accessibilityLabel={t('session.stop')}
      {...quick}
      onPress={() => {
        if (!allowed || !held.current) stop();
      }}
      disabled={stopping || disabled}
      hitSlop={6}
      style={({ pressed }) => [
        styles.action,
        styles.send,
        { backgroundColor: theme.primary, opacity: pressed || stopping ? 0.6 : 1 },
      ]}
      testID="composer-stop"
    >
      <Icon
        name={{ ios: 'stop.fill', android: 'stop' }}
        size={14}
        color={theme.primaryForeground}
      />
    </Pressable>
  ) : allowed && !dictation.available ? (
    <Pressable
      accessibilityRole="button"
      key="phrases"
      accessibilityLabel={t('composer.phrases')}
      {...quick}
      onPress={() => {
        if (!held.current) setPicker('phrases');
      }}
      style={styles.action}
      testID="composer-phrases"
    >
      <Icon
        name={{ ios: 'text.bubble', android: 'quickreply' }}
        size={20}
        color={theme.foreground}
      />
    </Pressable>
  ) : (
    mic
  );
  // 有字或回合在跑时尾部是发送 / 停止，听写挪到它左边；不能听写时不占位置。
  const micBeside = !dictating && (!empty || (busy && onStop !== undefined)) && dictation.available;

  const inputStyle = [
    styles.input,
    model !== undefined ? styles.inputStacked : sections !== undefined && styles.inputAfterAttach,
  ];
  const field = (
    <View style={[styles.field, model === undefined && styles.spacer, dictating && styles.hidden]}>
      {/* iOS 由 JS 填入的草稿不一定触发 contentSizeChange，用同宽的前六行撑开输入框。 */}
      <Text
        accessible={false}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        pointerEvents="none"
        numberOfLines={6}
        onTextLayout={(e) => {
          singleLine.current = e.nativeEvent.lines.length <= 1;
        }}
        style={[inputStyle, { opacity: 0 }]}
      >
        {text.slice(0, 1024)}
        {'\u200b'}
      </Text>
      <TextInput
        ref={input}
        {...inputGestures}
        maxLength={MESSAGE_TEXT_MAX_LENGTH}
        value={text}
        onChangeText={(value) => {
          recall.current = undefined;
          edited.current = true;
          setText(value);
        }}
        onSelectionChange={(e) => {
          cursor.current = e.nativeEvent.selection.end;
        }}
        placeholder={placeholder ?? t('bot.message')}
        placeholderTextColor={theme.mutedForeground}
        editable={!disabled}
        autoFocus={autoFocus}
        multiline
        style={[inputStyle, StyleSheet.absoluteFill, { color: theme.foreground }]}
        selectionColor={theme.foreground}
        submitBehavior="newline"
        testID="composer-input"
      />
    </View>
  );
  const content = (
    <View ref={column} style={styles.column}>
      {draftError && (
        <Text accessibilityRole="alert" style={{ color: theme.destructive }}>
          {t('draft.failed')}
        </Text>
      )}
      {sendUncertain && (
        <Text accessibilityRole="alert" style={{ color: theme.destructive }}>
          {t('draft.sendUnknown')}
        </Text>
      )}
      {!canSend && text !== '' && !sendUncertain && (
        <Text style={{ color: theme.mutedForeground }}>{t('draft.notExecuted')}</Text>
      )}
      {attachments.length > 0 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.attachments}
          keyboardShouldPersistTaps="handled"
        >
          {attachments.map((attachment) => (
            <View key={attachment.key} style={styles.thumbWrap}>
              <Image
                source={{ uri: attachment.uri }}
                style={[styles.thumb, { backgroundColor: theme.muted }]}
              />
              {attachment.uploading ? (
                <View style={styles.thumbOverlay}>
                  <ActivityIndicator size="small" color="#ffffff" />
                </View>
              ) : (
                attachment.failed && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('computer.retry')}
                    onPress={() => onRetryAttachment?.(attachment.key)}
                    style={styles.thumbOverlay}
                  >
                    <Icon
                      name={{ ios: 'arrow.clockwise', android: 'refresh' }}
                      size={22}
                      color="#ffffff"
                    />
                  </Pressable>
                )
              )}
              {onRemoveAttachment !== undefined && !sending && !sendUncertain && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('composer.removePhoto')}
                  hitSlop={8}
                  onPress={() => onRemoveAttachment(attachment.key)}
                  style={[styles.remove, { backgroundColor: theme.foreground }]}
                >
                  <Icon
                    name={{ ios: 'xmark', android: 'close' }}
                    size={10}
                    weight="bold"
                    color={theme.background}
                  />
                </Pressable>
              )}
            </View>
          ))}
        </ScrollView>
      )}
      {model !== undefined ? (
        <>
          {field}
          <View style={[styles.row, styles.toolbar]}>
            {dictating ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('dictation.cancel')}
                onPress={dictation.cancel}
                hitSlop={6}
                style={({ pressed }) => [styles.action, { opacity: pressed ? 0.5 : 1 }]}
                testID="composer-dictation-cancel"
              >
                <Icon
                  name={{ ios: 'xmark', android: 'close' }}
                  size={17}
                  color={theme.foreground}
                />
              </Pressable>
            ) : (
              sections !== undefined && (
                <MenuTrigger
                  sections={sections}
                  label={t(allowed ? 'composer.more' : 'composer.addPhoto')}
                  disabled={disabled}
                  style={{ ...styles.action, opacity: disabled ? 0.5 : 1 }}
                  testID="composer-attach"
                >
                  <Icon name={{ ios: 'plus', android: 'add' }} size={20} color={theme.foreground} />
                </MenuTrigger>
              )
            )}
            {dictating ? (
              <RecordingBar dictation={dictation} />
            ) : (
              <>
                {busy && !dictating && delivery !== undefined && onDeliveryChange !== undefined && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t(`composer.delivery.${delivery}`)}
                    onPress={() => {
                      void Haptics.selectionAsync().catch(() => {});
                      onDeliveryChange(delivery === 'steer' ? 'queue' : 'steer');
                    }}
                    hitSlop={4}
                    style={({ pressed }) => [
                      styles.delivery,
                      styles.deliveryStacked,
                      { backgroundColor: theme.muted, opacity: pressed ? 0.6 : 1 },
                    ]}
                    testID="composer-delivery"
                  >
                    <Icon
                      name={{ ios: 'arrow.left.arrow.right', android: 'swap_horiz' }}
                      size={11}
                      weight="semibold"
                      color={theme.softForeground}
                    />
                    <Text style={[styles.deliveryText, { color: theme.foreground }]}>
                      {t(`composer.delivery.${delivery}`)}
                    </Text>
                  </Pressable>
                )}
                <View style={styles.spacer} />
                <ModelAnchorContext value={column}>{model}</ModelAnchorContext>
              </>
            )}
            {micBeside && mic}
            {action}
          </View>
        </>
      ) : (
        <View style={styles.row}>
          {dictating ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('dictation.cancel')}
              onPress={dictation.cancel}
              hitSlop={6}
              style={({ pressed }) => [styles.action, { opacity: pressed ? 0.5 : 1 }]}
              testID="composer-dictation-cancel"
            >
              <Icon name={{ ios: 'xmark', android: 'close' }} size={17} color={theme.foreground} />
            </Pressable>
          ) : (
            sections !== undefined && (
              <MenuTrigger
                sections={sections}
                label={t(allowed ? 'composer.more' : 'composer.addPhoto')}
                disabled={disabled}
                style={{ ...styles.action, opacity: disabled ? 0.5 : 1 }}
                testID="composer-attach"
              >
                <Icon name={{ ios: 'plus', android: 'add' }} size={20} color={theme.foreground} />
              </MenuTrigger>
            )
          )}
          {dictating && <RecordingBar dictation={dictation} />}
          {field}
          {busy && !dictating && delivery !== undefined && onDeliveryChange !== undefined && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t(`composer.delivery.${delivery}`)}
              onPress={() => {
                void Haptics.selectionAsync().catch(() => {});
                onDeliveryChange(delivery === 'steer' ? 'queue' : 'steer');
              }}
              hitSlop={4}
              style={({ pressed }) => [
                styles.delivery,
                { backgroundColor: theme.muted, opacity: pressed ? 0.6 : 1 },
              ]}
              testID="composer-delivery"
            >
              <Icon
                name={{ ios: 'arrow.left.arrow.right', android: 'swap_horiz' }}
                size={11}
                weight="semibold"
                color={theme.softForeground}
              />
              <Text style={[styles.deliveryText, { color: theme.foreground }]}>
                {t(`composer.delivery.${delivery}`)}
              </Text>
            </Pressable>
          )}
          {micBeside && mic}
          {action}
        </View>
      )}
    </View>
  );

  return (
    <>
      {picker && allowed && (
        <Reader
          title={t(picker === 'history' ? 'composer.history' : 'composer.phrases')}
          close={() => setPicker(undefined)}
        >
          <FlatList
            data={picker === 'history' ? history : phrases}
            keyExtractor={(_, index) => String(index)}
            keyboardShouldPersistTaps="handled"
            renderItem={({ item }) => (
              <Pressable
                accessibilityRole="button"
                onPress={() => fill(item, picker === 'history')}
                style={({ pressed }) => [
                  styles.option,
                  { borderBottomColor: theme.border, opacity: pressed ? 0.5 : 1 },
                ]}
              >
                <Text
                  numberOfLines={4}
                  style={{ fontSize: TEXT.body, lineHeight: 23, color: theme.foreground }}
                >
                  {item}
                </Text>
              </Pressable>
            )}
          />
        </Reader>
      )}
      {fan !== undefined && allowed && (
        <View style={styles.fan} pointerEvents="none">
          {phrases.map((phrase, index) => (
            <View
              key={phrase}
              collapsable={false}
              ref={(node) => {
                bubbles.current[index] = node;
              }}
              onLayout={() => {
                const boxes = bounds.current;
                bubbles.current[index]?.measure((_, _y, _w, h, _x, y) => {
                  boxes[index] = { top: y - PHRASE_GAP / 2, bottom: y + h + PHRASE_GAP / 2 };
                });
              }}
              style={[
                styles.phrase,
                {
                  backgroundColor: index === fan ? theme.primary : theme.card,
                  marginRight: Math.round(
                    46 * Math.sin(((index + 0.5) * Math.PI) / phrases.length),
                  ),
                  borderColor: theme.border,
                },
              ]}
            >
              <Text
                numberOfLines={1}
                style={{
                  color: index === fan ? theme.primaryForeground : theme.foreground,
                  fontSize: TEXT.small,
                  fontWeight: '500',
                }}
              >
                {phrase}
              </Text>
            </View>
          ))}
        </View>
      )}
      {GLASS ? (
        <GlassView glassEffectStyle="regular" isInteractive style={styles.bar}>
          {content}
        </GlassView>
      ) : (
        <View
          style={[
            styles.bar,
            {
              backgroundColor: theme.card,
              borderColor: theme.border,
              borderWidth: StyleSheet.hairlineWidth,
            },
            !theme.dark && styles.shadow,
          ]}
        >
          {content}
        </View>
      )}
    </>
  );
}
const PHRASE_GAP = 5;
const PHRASES = [
  'composer.continue',
  'composer.test',
  'composer.review',
  'composer.explain',
  'composer.summarize',
  'composer.fix',
] as const;

/** 录音条：红点与计时；转写时是“正在转写…”。 */
function RecordingBar({ dictation }: { dictation: Dictation }) {
  const theme = useTheme();
  const [now, setNow] = useState(Date.now());
  const recording = dictation.phase === 'recording';
  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [recording]);
  const seconds = Math.max(0, Math.floor((now - (dictation.startedAt ?? now)) / 1000));
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  return (
    <View style={styles.recording} testID="composer-recording">
      {recording && <View style={[styles.dot, { backgroundColor: theme.destructive }]} />}
      <Text
        style={[
          styles.recordingText,
          { color: recording ? theme.foreground : theme.mutedForeground },
        ]}
      >
        {dictation.phase === 'transcribing' ? t('dictation.transcribing') : recording ? clock : ''}
      </Text>
    </View>
  );
}

const INPUT_MIN = 38;
const INPUT_MAX = 132;

const styles = StyleSheet.create({
  option: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 16,
    marginHorizontal: 18,
  },
  fan: {
    position: 'absolute',
    bottom: '100%',
    right: 0,
    maxWidth: '94%',
    flexDirection: 'column-reverse',
    gap: PHRASE_GAP,
    alignItems: 'flex-end',
    paddingBottom: 10,
  },
  phrase: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 20,
    paddingHorizontal: 14,
    minHeight: 34,
    justifyContent: 'center',
    maxWidth: '80%',
    boxShadow: '0 2px 8px rgba(0,0,0,0.12)',
  },
  bar: {
    minHeight: 50,
    borderRadius: 25,
    borderCurve: 'continuous',
    paddingLeft: 6,
    paddingRight: 6,
    paddingVertical: 6,
  },
  column: { gap: 6 },
  row: { flexDirection: 'row', alignItems: 'flex-end' },
  shadow: { boxShadow: '0 2px 12px rgba(26, 26, 23, 0.08)' },
  field: { minHeight: INPUT_MIN, maxHeight: INPUT_MAX, overflow: 'hidden' },
  input: {
    fontSize: TEXT.body,
    lineHeight: 21,
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 8,
  },
  inputAfterAttach: { paddingLeft: 2 },
  inputStacked: { paddingHorizontal: 10, paddingTop: 6, paddingBottom: 2 },
  toolbar: { alignItems: 'center' },
  spacer: { flex: 1 },
  // 录音时输入框留着（字与光标不丢），只是不显示。
  hidden: { position: 'absolute', opacity: 0, width: 0, height: 0 },
  recording: {
    flex: 1,
    height: 38,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 8,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  recordingText: { fontSize: TEXT.body, fontVariant: ['tabular-nums'] },
  action: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center' },
  send: { borderRadius: 19 },
  delivery: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 28,
    paddingHorizontal: 10,
    borderRadius: 14,
    marginBottom: 5,
    marginRight: 6,
  },
  deliveryStacked: { marginBottom: 0, marginLeft: 2 },
  deliveryText: { fontSize: TEXT.caption, fontWeight: '600' },
  attachments: { gap: 8, paddingHorizontal: 6, paddingTop: 4 },
  thumbWrap: { width: 56, height: 56 },
  thumb: { width: 56, height: 56, borderRadius: 12, borderCurve: 'continuous' },
  thumbOverlay: {
    ...StyleSheet.absoluteFill,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.35)',
  },
  remove: {
    position: 'absolute',
    top: -4,
    right: -4,
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
