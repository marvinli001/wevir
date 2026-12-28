// 助理时间线上的一条：用户的话是右侧的气泡，助理的回答是不带气泡的正文，Host 的说明是居中的小字；卡片是实底的圆角卡：
// “开始前需要”、晨间简报、审批（原样展示将要发出的内容，批准 / 拒绝）、线程（它开出的会话与实时状态）、交给用户的文件、提议（采纳 / 忽略）。
// 别的助理说的（群里的成员、发来消息的助理）上面一行是它的小头像与名字；发给别的助理的标“发给 …”。帖子里的图片是一排缩略图；
// 开在用户项目里的线程（0.134.0）状态后写项目名。

import type { ApprovalOption } from '@wevir/protocol';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { formatBytes, t, timeAgo } from '../i18n';
import type {
  Bot,
  BotCard,
  BotPost,
  BotTimelineRow,
  Decision,
  NeedKind,
  ThreadStatus,
} from '../lib/bots';
import { botReplyCount } from '../lib/bots';
import { type DecisionFeedback, decisionFeedback } from '../lib/inbox';
import { useReducedMotion } from '../state/reduced-motion';
import { RADIUS, TEXT, type Theme, useTheme } from '../theme';
import { ApprovalOptions } from './approval-options';
import { BotAvatar } from './bot-avatar';
import { Markdown } from './markdown';
import { type LoadImage, PostImages } from './post-images';
import { Badge, Button, Chevron, Icon, type IconName } from './ui';

type Decide = (optionId: string) => Promise<void>;

export function ChatPost({
  row,
  bot,
  quote,
  onQuote,
  onLongPress,
  onReact,
  onReply,
  onReplies,
  onLoadImage,
  highlighted,
}: {
  row: BotTimelineRow;
  bot: Bot;
  quote?: string;
  onQuote: () => void;
  onLongPress: () => void;
  onReact: (emoji: string) => void;
  onReply?: () => void;
  onReplies: () => void;
  onLoadImage: LoadImage;
  highlighted: boolean;
}) {
  const theme = useTheme();
  const { post, first, last } = row;
  const user = post.author === 'user';
  const offset = useRef(new Animated.Value(0)).current;
  const reply = useRef(onReply);
  // 代码和表格把横向滑动留给内容本身。
  reply.current =
    post.card.kind === 'text' && /(```|~~~|\|.+\|)/.test(post.card.text) ? undefined : onReply;
  const [swipe] = useState(() => {
    const restore = () =>
      Animated.spring(offset, {
        toValue: 0,
        useNativeDriver: true,
        overshootClamping: true,
      }).start();
    return PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_, g) =>
        !!reply.current && g.numberActiveTouches === 1 && g.dx < -15 && -g.dx > 2 * Math.abs(g.dy),
      onPanResponderMove: (_, g) => offset.setValue(Math.max(-76, Math.min(0, g.dx))),
      onPanResponderRelease: (_, g) => {
        restore();
        if (g.dx <= -56) reply.current?.();
      },
      onPanResponderTerminate: restore,
    });
  });
  const ownReaction = post.reactions?.find((r) => r.by === 'user')?.emoji;
  return (
    <View
      style={[
        chatStyles.row,
        { marginTop: first ? 16 : 4 },
        user && { justifyContent: 'flex-end' },
      ]}
    >
      {!user && (
        <View style={chatStyles.avatar}>
          {last && <BotAvatar avatar={post.speaker?.avatar ?? bot.avatar} size={24} />}
        </View>
      )}
      <Animated.View
        {...swipe.panHandlers}
        style={[chatStyles.column, { transform: [{ translateX: offset }] }]}
      >
        <Pressable
          onLongPress={onLongPress}
          accessibilityActions={[{ name: 'longpress', label: t('bot.actions') }]}
          onAccessibilityAction={onLongPress}
          style={[
            chatStyles.bubble,
            {
              backgroundColor: user ? theme.muted : theme.card,
              borderColor: highlighted ? theme.running : 'transparent',
              ...(user
                ? { borderBottomRightRadius: last ? 6 : 20 }
                : { borderBottomLeftRadius: last ? 6 : 20 }),
            },
          ]}
        >
          {first && post.speaker && (
            <Text style={[styles.speakerName, { color: theme.mutedForeground }]}>
              {post.speaker.name}
            </Text>
          )}
          {quote !== undefined && (
            <Pressable
              onPress={onQuote}
              style={[chatStyles.quote, { borderLeftColor: theme.borderStrong }]}
            >
              <Text style={[chatStyles.small, { color: theme.mutedForeground }]} numberOfLines={1}>
                {quote || t('bot.image')}
              </Text>
            </Pressable>
          )}
          {post.card.kind === 'text' &&
            (user ? (
              <UserText text={post.card.text} onLongPress={onLongPress} />
            ) : (
              <Markdown text={post.card.text} onLongPress={onLongPress} />
            ))}
          {post.card.kind === 'images' && (
            <PostImages
              images={post.card.images}
              align={user ? 'end' : 'start'}
              load={onLoadImage}
            />
          )}
        </Pressable>
        {(post.reactions?.length ?? 0) > 0 && (
          <View style={[chatStyles.reactions, user && { justifyContent: 'flex-end' }]}>
            {[...new Set(post.reactions?.map((r) => r.emoji))].map((emoji) => (
              <Pressable
                key={emoji}
                onPress={() => onReact(emoji)}
                accessibilityRole="button"
                accessibilityLabel={emoji}
                accessibilityState={{ selected: ownReaction === emoji }}
                style={[
                  chatStyles.reaction,
                  {
                    backgroundColor: theme.card,
                    borderColor: ownReaction === emoji ? theme.borderStrong : theme.border,
                  },
                ]}
              >
                <Text>
                  {emoji}
                  {post.reactions?.filter((r) => r.emoji === emoji).length === 2 ? ' 2' : ''}
                </Text>
              </Pressable>
            ))}
          </View>
        )}
        {(post.replyCount ?? 0) > 0 && (
          <Pressable onPress={onReplies} accessibilityRole="button">
            <Text style={[chatStyles.small, { color: theme.mutedForeground }]}>
              {botReplyCount(post.replyCount ?? 0)}
            </Text>
          </Pressable>
        )}
      </Animated.View>
    </View>
  );
}

export function TypingBubble({ bot }: { bot: Bot }) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduced) return;
    const animation = Animated.loop(
      Animated.timing(pulse, {
        toValue: 4,
        duration: 1200,
        useNativeDriver: true,
        isInteraction: false,
      }),
    );
    animation.start();
    return () => animation.stop();
  }, [reduced, pulse]);
  return (
    <View style={chatStyles.typing} accessibilityLiveRegion="polite">
      <BotAvatar avatar={bot.avatar} size={24} />
      <View style={[chatStyles.dots, { backgroundColor: theme.card }]}>
        <View style={{ flexDirection: 'row' }}>
          {[1, 2, 3].map((i) => (
            <Animated.Text
              key={i}
              style={{
                color: theme.mutedForeground,
                opacity: reduced
                  ? 1
                  : pulse.interpolate({
                      inputRange: [i - 1, i, i + 1],
                      outputRange: [0.35, 1, 0.35],
                      extrapolate: 'clamp',
                    }),
              }}
            >
              •
            </Animated.Text>
          ))}
        </View>
      </View>
      <Text style={[chatStyles.small, { color: theme.mutedForeground }]}>
        {t(`bot.activity.${bot.activity ?? 'thinking'}`)}
      </Text>
    </View>
  );
}

const chatStyles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  avatar: { width: 24 },
  column: { maxWidth: '85%', gap: 4 },
  bubble: { borderRadius: 20, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 10, gap: 6 },
  quote: { borderLeftWidth: 2, paddingLeft: 8, paddingVertical: 2 },
  small: { fontSize: TEXT.caption },
  reactions: { flexDirection: 'row', gap: 4, marginTop: -8, paddingHorizontal: 6 },
  reaction: {
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  typing: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 16 },
  dots: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20 },
});

export function PostView({
  post,
  now,
  onDecide,
  onOpenThread,
  onRetry,
  onLoadImage,
  clientId,
  onLongPress,
  compactThread = false,
  onOpenFile,
  computer,
}: {
  post: BotPost;
  now: Date;
  onDecide: (post: BotPost, optionId: string) => Promise<void>;
  onOpenThread: (sessionId: string) => void;
  /** 读帖子里的一张图片，给本机文件的 URI；不给时不画图片（会话页借用这里的文字与审批）。 */
  onLoadImage?: LoadImage;
  clientId?: string | undefined;
  onLongPress?: () => void;
  compactThread?: boolean;
  computer?: string;
  onOpenFile?: (file: Extract<BotCard, { kind: 'file' }>) => void;
  /** 群没有协调者，不给重试。 */
  onRetry?: () => void;
}) {
  const { card } = post;
  const decide: Decide = (decision) => onDecide(post, decision);
  switch (card.kind) {
    case 'text':
      return <TextPost post={post} text={card.text} onLongPress={onLongPress} />;
    case 'brief':
      return <BriefCard card={card} at={timeAgo(post.createdAt, now)} />;
    case 'approval':
      return (
        <ApprovalCard
          card={card}
          computer={computer}
          at={timeAgo(post.createdAt, now)}
          clientId={clientId}
          onDecide={decide}
        />
      );
    case 'thread':
      return (
        <ThreadCard
          card={card}
          compact={compactThread}
          onPress={() => onOpenThread(card.sessionId)}
        />
      );
    case 'file':
      return <FileCard card={card} onOpen={onOpenFile} />;
    case 'images':
      return onLoadImage === undefined ? null : (
        <PostImages
          images={card.images}
          align={post.author === 'user' ? 'end' : 'start'}
          load={onLoadImage}
        />
      );
    case 'suggestion':
      return <SuggestionCard card={card} onDecide={decide} />;
    case 'needs':
      return <NeedsCard card={card} />;
    case 'notice':
      return <Notice card={card} {...(onRetry !== undefined && { onRetry })} />;
  }
}

function UserText({ text, onLongPress }: { text: string; onLongPress?: (() => void) | undefined }) {
  const [expanded, setExpanded] = useState(false);
  const theme = useTheme();
  const long = text.length > 600 || text.split('\n', 13).length > 12;
  return (
    <>
      <Text
        selectable={!onLongPress}
        onLongPress={onLongPress}
        numberOfLines={long && !expanded ? 8 : undefined}
        style={[styles.body, { color: theme.foreground }]}
      >
        {text}
      </Text>
      {long && (
        <Pressable accessibilityRole="button" hitSlop={6} onPress={() => setExpanded(!expanded)}>
          <Text style={{ color: theme.softForeground, fontSize: TEXT.small, paddingVertical: 6 }}>
            {t(expanded ? 'reading.collapse' : 'reading.expand')}
          </Text>
        </Pressable>
      )}
    </>
  );
}

function TextPost({
  post,
  text,
  onLongPress,
}: {
  post: BotPost;
  text: string;
  onLongPress: (() => void) | undefined;
}) {
  const theme = useTheme();
  const author = post.author;
  if (author === 'user') {
    return (
      <View style={[styles.bubble, { backgroundColor: theme.dark ? theme.muted : theme.card }]}>
        <UserText text={text} onLongPress={onLongPress} />
      </View>
    );
  }
  if (author === 'host') {
    return <Text style={[styles.host, { color: theme.mutedForeground }]}>{text}</Text>;
  }
  return (
    <View style={styles.reply}>
      {post.speaker !== undefined && (
        <View style={styles.speaker}>
          <BotAvatar avatar={post.speaker.avatar} size={18} />
          <Text style={[styles.speakerName, { color: theme.softForeground }]} numberOfLines={1}>
            {post.speaker.name}
          </Text>
        </View>
      )}
      {post.to !== undefined && (
        <Text style={[styles.to, { color: theme.mutedForeground }]} numberOfLines={1}>
          {t('bot.to', { name: post.to })}
        </Text>
      )}
      <Markdown text={text} {...(onLongPress && { onLongPress })} />
    </View>
  );
}

/**
 * Host 的说明：预算用完、恢复、出错（出错时附重试），以及按规矩做完告知、拦下交给用户、拦下的转账交易（0.132.0）。同桌面，一行里依次
 * 是群里说的哪个成员、动作的种类、说明与做了或拦下的动作（每行一个）。
 */
function Notice({
  card,
  onRetry,
}: {
  card: Extract<BotCard, { kind: 'notice' }>;
  onRetry?: () => void;
}) {
  const theme = useTheme();
  const { reason } = card;
  const label = [
    card.about,
    card.category === undefined ? undefined : t(`rules.${card.category}`),
    t(`bot.notice.${reason}`),
    card.text,
  ]
    .filter((part) => part !== undefined && part !== '')
    .join(' · ');
  return (
    <Text
      style={[
        styles.host,
        {
          color:
            reason === 'failed' || reason === 'blocked' ? theme.destructive : theme.mutedForeground,
        },
      ]}
    >
      {label}
      {reason === 'failed' && onRetry !== undefined && (
        <Text
          style={[styles.retry, { color: theme.foreground }]}
          onPress={onRetry}
          suppressHighlighting
        >
          {`  ${t('bot.retry')}`}
        </Text>
      )}
    </Text>
  );
}

/** 卡片：实底圆角，顶部一行小标题（图标、名称、时间）。 */
function Card({
  icon,
  label,
  at,
  tone,
  children,
}: {
  icon: IconName;
  label: string;
  at?: string;
  tone?: string;
  children: ReactNode;
}) {
  const theme = useTheme();
  const color = tone ?? theme.mutedForeground;
  return (
    <View
      style={[
        styles.card,
        { backgroundColor: theme.card, borderColor: theme.dark ? theme.border : 'transparent' },
        !theme.dark && styles.cardShadow,
      ]}
    >
      <View style={styles.cardHead}>
        <Icon name={icon} size={15} color={color} weight="semibold" />
        <Text style={[styles.cardLabel, { color }]} numberOfLines={1}>
          {label}
        </Text>
        {at !== undefined && (
          <Text style={[styles.cardTime, { color: theme.mutedForeground }]}>{at}</Text>
        )}
      </View>
      {children}
    </View>
  );
}

function BriefCard({ card, at }: { card: Extract<BotCard, { kind: 'brief' }>; at: string }) {
  const theme = useTheme();
  const sections = [
    { title: t('bot.brief.todo'), items: card.todo, color: theme.foreground },
    { title: t('bot.brief.done'), items: card.done, color: theme.success },
    { title: t('bot.brief.decide'), items: card.decide, color: theme.warning },
  ].filter((s) => s.items.length > 0);
  return (
    <Card icon={{ ios: 'sun.horizon', android: 'wb_twilight' }} label={t('bot.brief')} at={at}>
      {sections.map((section) => (
        <View key={section.title} style={styles.briefSection}>
          <Text style={[styles.briefTitle, { color: theme.mutedForeground }]}>{section.title}</Text>
          {section.items.map((item) => (
            <View key={item} style={styles.briefItem}>
              <View style={[styles.briefDot, { backgroundColor: section.color }]} />
              <Text style={[styles.briefText, { color: theme.foreground }]}>{item}</Text>
            </View>
          ))}
        </View>
      ))}
    </Card>
  );
}

function ApprovalCard({
  card,
  computer,
  at,
  onDecide,
  clientId,
}: {
  card: Extract<BotCard, { kind: 'approval' }>;
  computer?: string | undefined;
  at: string;
  onDecide: Decide;
  clientId?: string | undefined;
}) {
  const theme = useTheme();
  const pending = card.decision === 'pending';
  const [expanded, setExpanded] = useState(false);
  const truncated = card.fullText !== undefined && !expanded;
  return (
    <Card
      icon={{ ios: 'hand.raised', android: 'front_hand' }}
      label={card.tool !== '' ? `${t('bot.approval')} · ${card.tool}` : t('bot.approval')}
      at={at}
      tone={pending ? theme.warning : undefined}
    >
      {(card.target !== undefined || card.subject !== undefined) && (
        <View style={styles.fields}>
          {card.target !== undefined && <Field label={t('bot.approval.to')} value={card.target} />}
          {card.subject !== undefined && (
            <Field label={t('bot.approval.subject')} value={card.subject} />
          )}
        </View>
      )}
      <View style={[styles.quote, { backgroundColor: theme.muted }]}>
        <Text style={[styles.quoteText, { color: theme.foreground }]} selectable>
          {expanded ? (card.fullText ?? card.text) : card.text}
        </Text>
        {truncated && (
          <Pressable accessibilityRole="button" onPress={() => setExpanded(true)}>
            <Text style={[styles.showAll, { color: theme.foreground }]}>{t('inbox.showAll')}</Text>
          </Pressable>
        )}
      </View>
      {card.location !== undefined && (
        <Text
          style={[styles.location, { color: theme.mutedForeground }]}
          numberOfLines={1}
          ellipsizeMode="middle"
          accessibilityLabel={`${card.location.project} · ${card.location.cwd}`}
          selectable
        >
          {`${card.location.project} · ${card.location.directory}`}
        </Text>
      )}
      {card.risky === true && card.decision === 'pending' && (
        <View style={styles.risk}>
          <Badge text={t('inbox.highRisk')} color={theme.destructive} />
        </View>
      )}
      <Decisions
        decision={card.decision}
        clientId={clientId}
        computer={computer}
        options={card.options}
        allowDisabled={truncated}
        {...(card.risky === true && { verify: true })}
        accept={t('bot.approve')}
        reject={t('bot.reject')}
        accepted={t('bot.approved')}
        rejected={t('bot.rejected')}
        onDecide={onDecide}
      />
    </Card>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  const theme = useTheme();
  return (
    <View style={styles.field}>
      <Text style={[styles.fieldLabel, { color: theme.mutedForeground }]}>{label}</Text>
      <Text style={[styles.fieldValue, { color: theme.foreground }]} numberOfLines={2} selectable>
        {value}
      </Text>
    </View>
  );
}

/** 两个按钮；决定后换成一行结果。按下后到结果回来之前两个都不能再按。 */
function Decisions({
  decision,
  accept,
  reject,
  accepted,
  rejected,
  verify = false,
  options,
  computer,
  onDecide,
  clientId = '',
  allowDisabled = false,
}: {
  decision: Decision;
  accept: string;
  reject: string;
  accepted: string;
  rejected: string;
  /** 允许前要本人验证：按钮上带 Face ID / 指纹图标。 */
  verify?: boolean;
  options?: readonly ApprovalOption[];
  computer?: string | undefined;
  onDecide: Decide;
  clientId?: string | undefined;
  allowDisabled?: boolean;
}) {
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<DecisionFeedback>();
  if (decision === 'pending' && feedback?.kind === 'handled') {
    return (
      <Text style={[styles.resultText, { color: theme.mutedForeground }]}>
        {t(feedback.message)}
      </Text>
    );
  }
  if (decision !== 'pending') {
    const yes = decision === 'approved';
    return (
      <View style={styles.result}>
        <Icon
          name={
            yes
              ? { ios: 'checkmark.circle.fill', android: 'check_circle' }
              : { ios: 'xmark.circle', android: 'cancel' }
          }
          size={16}
          color={yes ? theme.success : theme.mutedForeground}
        />
        <Text style={[styles.resultText, { color: yes ? theme.success : theme.mutedForeground }]}>
          {yes ? accepted : rejected}
        </Text>
      </View>
    );
  }
  const press = (value: string) => {
    setBusy(true);
    setFeedback(undefined);
    onDecide(value)
      .catch((error: unknown) => {
        const next = decisionFeedback(error, { clientId });
        setFeedback(next);
        if (next.message === 'inbox.failed') console.warn('[wevir] decision failed', error);
      })
      .finally(() => setBusy(false));
  };
  return (
    <View style={styles.decide}>
      {options ? (
        <ApprovalOptions
          computer={computer}
          options={options}
          disabled={busy}
          risky={verify}
          allowDisabled={allowDisabled}
          onChoose={press}
        />
      ) : (
        <View style={styles.actions}>
          <View style={styles.action}>
            <Button
              kind="secondary"
              title={reject}
              disabled={busy}
              onPress={() => press('rejected')}
            />
          </View>
          <View style={styles.action}>
            <Button
              title={accept}
              {...(verify && { icon: { ios: 'faceid', android: 'fingerprint' } as const })}
              disabled={busy || allowDisabled}
              onPress={() => press('approved')}
            />
          </View>
        </View>
      )}
      {feedback !== undefined && (
        <Text style={[styles.failed, { color: theme.destructive }]}>{t(feedback.message)}</Text>
      )}
    </View>
  );
}

function threadColor(theme: Theme, status: ThreadStatus): string {
  switch (status) {
    case 'working':
    case 'replied':
      return theme.running;
    case 'waiting':
      return theme.warning;
    case 'failed':
      return theme.destructive;
    case 'idle':
    case 'resolved':
      return theme.mutedForeground;
  }
}

function ThreadCard({
  card,
  onPress,
  compact,
}: {
  card: Extract<BotCard, { kind: 'thread' }>;
  onPress: () => void;
  compact: boolean;
}) {
  const theme = useTheme();
  const color = threadColor(theme, card.status);
  if (compact)
    return (
      <Pressable onPress={onPress} accessibilityRole="button" style={compactStyles.row}>
        {card.status === 'working' ? (
          <ActivityIndicator size="small" color={color} />
        ) : (
          <Icon
            name={{
              ios: card.status === 'resolved' ? 'checkmark.circle' : 'circle',
              android: card.status === 'resolved' ? 'check_circle' : 'circle',
            }}
            size={16}
            color={color}
          />
        )}
        <Text
          numberOfLines={1}
          style={[
            compactStyles.text,
            { color: card.status === 'resolved' ? theme.mutedForeground : theme.foreground },
          ]}
        >
          {card.status === 'resolved' ? `${t('bot.completed')} · ` : ''}
          {card.title}
          {card.status !== 'resolved' && (
            <Text
              style={{ color: theme.mutedForeground }}
            >{` · ${card.line ?? t(`bot.thread.${card.status}`)}`}</Text>
          )}
        </Text>
        <Chevron color={theme.borderStrong} />
      </Pressable>
    );
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      android_ripple={{ color: theme.muted }}
      style={({ pressed }) => [
        styles.card,
        styles.threadCard,
        { backgroundColor: theme.card, borderColor: theme.dark ? theme.border : 'transparent' },
        !theme.dark && styles.cardShadow,
        pressed && { opacity: 0.7 },
      ]}
    >
      <View style={[styles.tile, { backgroundColor: theme.muted }]}>
        {card.status === 'working' ? (
          <ActivityIndicator size="small" color={color} />
        ) : (
          <Icon
            name={{ ios: 'chevron.left.forwardslash.chevron.right', android: 'code' }}
            size={16}
            color={color}
            weight="semibold"
          />
        )}
      </View>
      <View style={styles.threadText}>
        <Text style={[styles.threadTitle, { color: theme.foreground }]} numberOfLines={1}>
          {card.title}
        </Text>
        <Text style={[styles.threadMeta, { color }]} numberOfLines={1}>
          {t(`bot.thread.${card.status}`)}
          {card.project !== undefined && (
            <Text style={{ color: theme.mutedForeground }}>{` · ${card.project}`}</Text>
          )}
        </Text>
        {card.line !== undefined && (
          <Text style={[styles.threadLine, { color: theme.softForeground }]} numberOfLines={1}>
            {card.line}
          </Text>
        )}
      </View>
      <Chevron color={theme.borderStrong} />
    </Pressable>
  );
}

const compactStyles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10 },
  text: { flex: 1, fontSize: TEXT.small },
});

/** 文件按发帖者当时所在的会话或工作区读取。 */
function FileCard({
  card,
  onOpen,
}: {
  card: Extract<BotCard, { kind: 'file' }>;
  onOpen?: ((file: Extract<BotCard, { kind: 'file' }>) => void) | undefined;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={card.name}
      disabled={!onOpen || (!card.sessionId && !card.workspaceId)}
      onPress={() => onOpen?.(card)}
      style={[
        styles.card,
        styles.threadCard,
        { backgroundColor: theme.card, borderColor: theme.dark ? theme.border : 'transparent' },
        !theme.dark && styles.cardShadow,
      ]}
    >
      <View style={[styles.tile, { backgroundColor: theme.muted }]}>
        <Icon
          name={{ ios: 'doc.text', android: 'description' }}
          size={17}
          color={theme.foreground}
        />
      </View>
      <View style={styles.threadText}>
        <Text style={[styles.threadTitle, { color: theme.foreground }]} numberOfLines={1}>
          {card.name}
        </Text>
        <Text style={[styles.threadMeta, { color: theme.mutedForeground }]} numberOfLines={1}>
          {`${t('bot.file')} · ${formatBytes(card.size)}`}
        </Text>
      </View>
    </Pressable>
  );
}

function SuggestionCard({
  card,
  onDecide,
}: {
  card: Extract<BotCard, { kind: 'suggestion' }>;
  onDecide: Decide;
}) {
  const theme = useTheme();
  return (
    <Card icon={{ ios: 'lightbulb', android: 'lightbulb' }} label={t('bot.suggestion')}>
      <Text style={[styles.body, { color: theme.foreground }]}>{card.text}</Text>
      <Decisions
        decision={card.decision}
        accept={t('bot.accept')}
        reject={t('bot.dismiss')}
        accepted={t('bot.accepted')}
        rejected={t('bot.dismissed')}
        onDecide={onDecide}
      />
    </Card>
  );
}

const NEED_ICONS: Record<NeedKind, IconName> = {
  connector: { ios: 'puzzlepiece.extension', android: 'extension' },
  folder: { ios: 'folder', android: 'folder' },
  login: { ios: 'person.badge.key', android: 'key' },
  other: { ios: 'ellipsis.circle', android: 'more_horiz' },
};

/** “开始前需要”：每项一行，有了的打勾。授权要在电脑上做，手机只列出来。 */
function NeedsCard({ card }: { card: Extract<BotCard, { kind: 'needs' }> }) {
  const theme = useTheme();
  return (
    <Card icon={{ ios: 'checklist', android: 'checklist' }} label={t('bot.needs')}>
      {card.items.map((item) => (
        <View key={`${item.kind}:${item.label}`} style={styles.need}>
          <Icon name={NEED_ICONS[item.kind]} size={17} color={theme.softForeground} />
          <View style={styles.threadText}>
            <Text style={[styles.needLabel, { color: theme.foreground }]}>{item.label}</Text>
            {item.detail !== undefined && (
              <Text style={[styles.threadMeta, { color: theme.mutedForeground }]}>
                {item.detail}
              </Text>
            )}
          </View>
          <Icon
            name={
              item.ready
                ? { ios: 'checkmark.circle.fill', android: 'check_circle' }
                : { ios: 'circle', android: 'radio_button_unchecked' }
            }
            size={18}
            color={item.ready ? theme.success : theme.borderStrong}
          />
        </View>
      ))}
    </Card>
  );
}

const styles = StyleSheet.create({
  body: { fontSize: TEXT.body, lineHeight: 23 },
  reply: { paddingRight: 24 },
  speaker: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 },
  speakerName: { fontSize: TEXT.caption, fontWeight: '600' },
  to: { fontSize: TEXT.caption, marginBottom: 4 },
  bubble: {
    alignSelf: 'flex-end',
    maxWidth: '82%',
    borderRadius: 20,
    borderCurve: 'continuous',
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  host: { fontSize: TEXT.caption, textAlign: 'center', alignSelf: 'center' },
  retry: { fontWeight: '600' },
  card: {
    borderRadius: 20,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    padding: 16,
    gap: 12,
  },
  cardShadow: {
    boxShadow: '0 1px 2px rgba(26, 26, 23, 0.04), 0 4px 16px rgba(26, 26, 23, 0.04)',
  },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  cardLabel: { flex: 1, fontSize: TEXT.small, fontWeight: '600' },
  cardTime: { fontSize: TEXT.caption, fontVariant: ['tabular-nums'] },
  briefSection: { gap: 6 },
  briefTitle: { fontSize: TEXT.caption, fontWeight: '600' },
  briefItem: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  briefDot: { width: 6, height: 6, borderRadius: 3, marginTop: 8 },
  briefText: { flex: 1, fontSize: 15, lineHeight: 21 },
  fields: { gap: 4 },
  field: { flexDirection: 'row', gap: 10 },
  fieldLabel: { width: 56, fontSize: TEXT.small },
  fieldValue: { flex: 1, fontSize: TEXT.small, fontWeight: '500' },
  quote: { borderRadius: RADIUS.control, borderCurve: 'continuous', padding: 12 },
  showAll: { fontSize: TEXT.small, fontWeight: '600', marginTop: 8 },
  location: {
    fontSize: TEXT.caption,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  quoteText: { fontSize: 15, lineHeight: 21 },
  decide: { gap: 8 },
  risk: { flexDirection: 'row' },
  actions: { flexDirection: 'row', gap: 10 },
  failed: { fontSize: TEXT.small },
  action: { flex: 1 },
  result: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  resultText: { fontSize: TEXT.small, fontWeight: '600' },
  threadCard: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 14 },
  tile: {
    width: 36,
    height: 36,
    borderRadius: RADIUS.tile,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  threadText: { flex: 1, gap: 2 },
  threadTitle: { fontSize: TEXT.body, fontWeight: '600', letterSpacing: -0.2 },
  threadMeta: { fontSize: TEXT.small },
  threadLine: { fontSize: TEXT.small },
  need: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 32 },
  needLabel: { fontSize: 15 },
});
