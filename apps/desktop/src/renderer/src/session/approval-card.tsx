import { Textarea } from '@/components/ui/textarea';
// SPDX-License-Identifier: MIT
// 移植自 different-ai/openwork apps/app/src/react-app/domains/session/chat/permission-approval-modal.tsx
// 来源提交 ad22cdc2217370f28f24f0f8758016c2921e3c73
// Copyright (c) 2026-present Different AI, Inc.
// 修改：改写（T5.3，OpenWork 候选 #9）。保留“内联面板、不用模态框”（会话里画在消息流末尾，照 Claude Code）“一次只显示第一个”“可折叠的
// 完整参数”。按钮不再是固定的 reject / once / always，而是按审批请求携带的选项渲染（approval-model.ts）；
// 内容取同一 toolCallId 的 rawInput（Host 放在 ApprovalRequest.detail：目标、所需权限、理由、写文件的内容
// 预览）；标出“还有 N 个待审批”；另一端先处理时按 approval.resolved 收起并提示由谁处理。R5：父会话里也显示子会话的
// 审批（父会话快照里的副本），标出来自哪个子智能体，并能跳到它的视图。U13：版式与快捷键照 Claude Code 的权限提示。

import { hostSupports, isRpcError, type Transcript, type WevirClient } from '@wevir/client-sdk';
import type {
  ApprovalId,
  ApprovalRequest,
  ApprovalRuleScope,
  ClientIdentity,
  Session,
  SubagentSummary,
} from '@wevir/protocol';
import { cn } from 'cn';
import { ChevronDown, ChevronRight, MessageSquareText } from 'lucide-react';
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link } from 'react-router';
import { Disclosure } from '@/components/disclosure';
import { ErrorNote } from '@/components/error-note';
import { Hint } from '@/components/hint';
import { Spinner } from '@/components/spinner';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useSession, useWorkbenchProviders } from '@/data/workbench-data';
import { Beam } from '@/fx/beam';
import { describe, useCan, useHostConnection } from '@/host/host-connection';
import { t } from '@/i18n';
import { IS_MAC, isComposingKey } from '@/lib/shortcuts';
import { platformApi } from '@/platform/platform';
import { OtherApprovalDecisions } from './approval-decisions';
import {
  type ApprovalScope,
  alwaysAllow,
  approvalLayout,
  approvalScope,
  decidedHere,
  elicitationLink,
  optionLabel,
  presentApproval,
  resolutionText,
} from './approval-model';
import { CopyButton } from './copy-button';
import { formatJson } from './format';
import { Kbd } from './kbd';
import { SubagentAvatar } from './subagent-avatar';
import { pendingApprovals, subagentTitle } from './subagent-model';

/** 审批收起后的提示停留多久。 */
const NOTICE_MS = 6000;

interface Notice {
  text: string;
  tone: 'neutral' | 'error';
}

/**
 * 审批区（会话里在消息流末尾，任务窗格里在底部）：一次显示一个未决审批；它被结算后，不是本窗口做的决定就提示一句（“已由本机的 CLI
 * 处理：允许一次”“审批已取消（回合被取消）”）。会话自己的与子会话的审批排在一起，按请求的先后（R5）；子会话的
 * 审批另一端处理后不提示（父会话的事件流里只有摘要，没有结算的详情）。
 */
export function ApprovalDock({
  transcript,
  session,
  client,
  self,
  subagentHref,
  recap,
}: {
  transcript: Transcript;
  /** 审批所在的会话（标题按它的目录与引擎写）；不给时在会话列表里找这个会话或它的父会话。 */
  session?: Session;
  client: WevirClient | undefined;
  self: ClientIdentity | undefined;
  /** 子会话的视图地址；给了才显示“查看子智能体”。 */
  subagentHref?: (subagent: SubagentSummary) => string;
  /** 卡片最上面的“这一轮”回顾（U20，todo-card.tsx 的 TurnRecap）。 */
  recap?: ReactNode;
}) {
  const items = pendingApprovals(transcript);
  const current = items[0]?.approval;
  const origin = items[0]?.subagent;
  const remaining = items.length - 1;
  const [submitting, setSubmitting] = useState<ApprovalId>();
  const [notice, setNotice] = useState<Notice>();
  const shown = useRef<ApprovalId | undefined>(undefined);
  const { scope, cwd } = useApprovalScope(transcript, session);
  // 拒绝附言（0.144.0）：Host 有 `approval_messages` 时拒绝能附一段话。
  const { view } = useHostConnection();
  const feedback =
    view.status === 'connected' && hostSupports(view.hello.features, 'approval_messages');

  // 正在显示的审批不再未决：按结算结果提示（本窗口做的决定不提示）。
  useEffect(() => {
    const previous = shown.current;
    shown.current = current?.id;
    if (!previous || previous === current?.id) return;
    const resolved = transcript.approvals.get(previous);
    if (!resolved?.resolution || decidedHere(resolved.resolution, self)) return;
    setNotice({ text: resolutionText(resolved, resolved.resolution, self), tone: 'neutral' });
  }, [current?.id, transcript.approvals, self]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(undefined), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const respond = async (
    approval: ApprovalRequest,
    optionId: string,
    remember?: ApprovalRuleScope,
    message?: string,
  ) => {
    if (!client) return;
    setSubmitting(approval.id);
    setNotice(undefined);
    try {
      await client.request('approval.respond', {
        approvalId: approval.id,
        optionId,
        ...(remember !== undefined && { remember }),
        ...(message !== undefined && { message }),
      });
      // 连接器要打开的链接：用户允许了才打开。
      const link = elicitationLink(approval);
      const option = approval.options.find((candidate) => candidate.optionId === optionId);
      if (link !== undefined && option?.category === 'allow') void platformApi().openExternal(link);
    } catch (error) {
      if (isRpcError(error, 'ALREADY_DECIDED') && error.data) {
        // 另一端抢先一步：提示它的决定。
        setNotice({
          text: resolutionText(approval, error.data.resolution, self),
          tone: 'neutral',
        });
      } else if (isRpcError(error, 'APPROVAL_EXPIRED')) {
        setNotice({ text: t('approval.ended.timeout'), tone: 'neutral' });
      } else {
        setNotice({ text: t('approval.respondFailed', { error: describe(error) }), tone: 'error' });
      }
    } finally {
      setSubmitting(undefined);
    }
  };

  return (
    <>
      {notice &&
        (notice.tone === 'error' ? (
          !current && <ErrorNote className="mb-2 text-sm">{notice.text}</ErrorNote>
        ) : (
          <p
            role="status"
            className="mb-2 rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground"
          >
            {notice.text}
          </p>
        ))}
      {current && (
        // 金色的内侧呼吸光（U3，border-beam 的 pulse-inner）：等待审批时注意力在这里。
        <Beam preset="approval" className="mb-2 block">
          <ApprovalCard
            key={current.id}
            approval={current}
            scope={scope}
            cwd={cwd}
            origin={origin && { subagent: origin, href: subagentHref?.(origin) }}
            remaining={remaining}
            recap={recap}
            busy={submitting === current.id}
            feedback={feedback}
            error={notice?.tone === 'error' ? notice.text : undefined}
            onRespond={(optionId, remember, message) =>
              void respond(current, optionId, remember, message)
            }
          />
        </Beam>
      )}
    </>
  );
}

/** 会话的边界：子会话的审批（R5）用父会话的目录与 Provider。 */
function useApprovalScope(
  transcript: Transcript,
  session: Session | undefined,
): { scope: ApprovalScope | undefined; cwd: string | undefined } {
  const ownerId = transcript.parent?.sessionId ?? transcript.sessionId;
  const listed = useSession(session === undefined ? ownerId : undefined);
  const providers = useWorkbenchProviders();
  const owner = session ?? listed;
  return useMemo(
    () => ({
      scope: owner && providers ? approvalScope(owner, providers) : undefined,
      cwd: owner?.cwd,
    }),
    [owner, providers],
  );
}

/**
 * 一个审批（U13 起照 Claude Code 的权限提示）：一句问话做标题，下面是 Agent 给的理由、所需权限（警示色）与放在代码块里的
 * 目标（命令全文或路径），写文件再附内容预览。单次拒绝与允许可用快捷键，其他引擎选项在菜单中。
 * 快捷键在焦点在卡片里、或不在任何输入框里时生效；卡片出现时把焦点
 * 拿过来，除非用户正在输入框里打字。拒绝旁的“附言”（0.144.0，Tab）在卡片里展开一行输入框：写了字再拒绝（回车或按钮）就把
 * 这段话随拒绝交给 Agent，Esc 收起。
 */
function ApprovalCard({
  approval,
  scope,
  cwd,
  origin,
  remaining,
  recap,
  busy,
  feedback,
  error,
  onRespond,
}: {
  approval: ApprovalRequest;
  scope: ApprovalScope | undefined;
  cwd: string | undefined;
  /** 来自子会话的审批：哪个子智能体，以及它的视图地址。 */
  origin: { subagent: SubagentSummary; href: string | undefined } | undefined;
  remaining: number;
  recap: ReactNode;
  busy: boolean;
  /** 拒绝能附一段话（Host 有 `approval_messages`）。 */
  feedback: boolean;
  error: string | undefined;
  onRespond: (optionId: string, remember?: ApprovalRuleScope, message?: string) => void;
}) {
  const presentation = presentApproval(approval, scope, cwd);
  const layout = useMemo(() => approvalLayout(approval.options), [approval.options]);
  // “总是允许”加的是审批规则，要 `policy.write`（0.98.0）：远程设备没有时不显示。
  const policyWrite = useCan('policy.write');
  const always = useMemo(
    () => (policyWrite ? alwaysAllow(approval) : undefined),
    [approval, policyWrite],
  );
  const titleId = `approval-${approval.id}`;
  const cardRef = useRef<HTMLElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const [shownAt] = useState(() => performance.now());
  const [selected, setSelected] = useState(0);
  const count = layout.numbered.length + Number(!!always);
  const rememberIndex = layout.numbered.length;
  const canNote = feedback && layout.reject !== undefined;
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState('');
  const openNote = () => {
    setNoting(true);
    window.setTimeout(() => noteRef.current?.focus(), 0);
  };
  const closeNote = () => {
    setNoting(false);
    cardRef.current?.focus({ preventScroll: true });
  };
  const reject = () => {
    if (!layout.reject) return;
    setSelected(layout.numbered.indexOf(layout.reject));
    const message = note.trim();
    onRespond(layout.reject.optionId, undefined, noting && message !== '' ? message : undefined);
  };

  useEffect(() => {
    const active = document.activeElement;
    const typing =
      active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
        ? active.value.trim() !== ''
        : isEditable(active);
    if (typing) return;
    cardRef.current?.focus({ preventScroll: true });
  }, []);

  const choose = (index: number, scope: ApprovalRuleScope = 'project') => {
    if (busy) return;
    setSelected(index);
    if (index === rememberIndex && always) onRespond(always.option.optionId, scope);
    else {
      const option = layout.numbered[index];
      if (option === layout.reject) reject();
      else if (option) onRespond(option.optionId);
    }
  };
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (busy || event.defaultPrevented || isComposingKey(event) || noting) return;
    const target = event.target instanceof Element ? event.target : null;
    const card = cardRef.current;
    const scope = target?.closest('[data-keyboard-scope]');
    if (scope && scope !== card) return;
    // 附言输入框里打字不触发快捷键（它自己处理回车与 Esc）。
    if (isEditable(target)) return;
    if (target?.closest('[role="menu"]') || document.querySelector('[role="dialog"]')) return;
    // Tab 只在焦点在卡片本身时展开附言，焦点在卡片里的按钮上时照常移动焦点。
    if (canNote && target === card && event.key === 'Tab' && !hasModifier(event)) {
      event.preventDefault();
      setNoting(true);
      window.setTimeout(() => noteRef.current?.focus(), 0);
      return;
    }
    const plain = !hasModifier(event);
    const key = event.key;
    if (plain && count && (key === 'ArrowUp' || key === 'ArrowDown') && !target?.closest('pre')) {
      event.preventDefault();
      const index = (selected + (key === 'ArrowUp' ? -1 : 1) + count) % count;
      setSelected(index);
      card?.querySelector<HTMLButtonElement>(`[data-decision="${index}"]`)?.focus();
      return;
    }
    if (
      plain &&
      key === 'Enter' &&
      target?.closest('button,a,summary') &&
      !target.closest('[data-decision]')
    )
      return;
    let index = -1;
    if (
      key === 'Enter' &&
      (IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
      !event.shiftKey &&
      !event.altKey &&
      layout.allow
    )
      index = layout.numbered.indexOf(layout.allow);
    else if (plain && key === 'Escape' && layout.reject)
      index = layout.numbered.indexOf(layout.reject);
    else if (
      plain &&
      key === 'Enter' &&
      (target === card || target?.closest('[data-decision]') || target === document.body || !target)
    )
      index = selected;
    else if (plain && /^[123]$/.test(key)) index = Number(key) - 1;
    if (index < 0 || index >= count) return;
    event.preventDefault();
    if (event.repeat || (plain && performance.now() - shownAt < 300)) return;
    choose(index);
  });
  useEffect(() => {
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);
  const row = (index: number, label: ReactNode, kind?: string) => (
    <button
      type="button"
      data-decision={index}
      data-option-kind={kind}
      disabled={busy}
      onFocus={() => setSelected(index)}
      onClick={() => choose(index)}
      className={cn(
        'flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-lg px-3 py-1.5 text-left text-sm outline-none focus-visible:focus-ring',
        selected === index
          ? 'bg-selected ring-1 ring-selected-border ring-inset'
          : 'bg-muted/50 hover:bg-muted',
      )}
    >
      <Kbd>{index + 1}</Kbd>
      <span className="min-w-0 flex-1 break-words">{label}</span>
      {busy && selected === index && <Spinner className="size-3.5 shrink-0" />}
    </button>
  );

  return (
    <section
      ref={cardRef}
      tabIndex={-1}
      data-keyboard-scope
      aria-labelledby={titleId}
      data-testid="approval-card"
      className="rounded-xl border border-border bg-card shadow-xs outline-none animate-in fade-in slide-in-from-bottom-2 duration-300 ease-smooth"
    >
      {recap}
      {origin && <ApprovalOrigin {...origin} />}
      <div className="px-4 pt-3.5">
        <div className="flex items-start gap-3">
          <h3 id={titleId} className="min-w-0 flex-1 text-base leading-snug font-semibold">
            {presentation.title}
          </h3>
          {remaining > 0 && (
            <span className="shrink-0 rounded-md bg-muted px-1.5 text-xs leading-5 font-medium text-muted-foreground">
              {t('approval.more', { count: remaining })}
            </span>
          )}
        </div>
        {presentation.confirmation && (
          <ErrorNote tone="warning" className="mt-1.5 text-sm">
            {presentation.confirmation}
          </ErrorNote>
        )}
        {presentation.reason && (
          <p className="mt-1.5 whitespace-pre-wrap text-soft-foreground">{presentation.reason}</p>
        )}
        {presentation.justification && (
          <p className="mt-1.5 font-medium break-words">{presentation.justification}</p>
        )}
        {presentation.permission && (
          <ErrorNote tone="warning" className="mt-1.5 text-sm">
            {t('approval.permission', { permission: presentation.permission })}
          </ErrorNote>
        )}
        {presentation.target && <ApprovalTarget text={presentation.target} />}
        {presentation.directory && (
          <Hint label={presentation.directory.path}>
            <p
              // biome-ignore lint/a11y/noNoninteractiveTabindex: 键盘也能查看完整目录。
              tabIndex={0}
              className="mt-1.5 truncate rounded-sm font-mono text-xs text-muted-foreground outline-none focus-visible:focus-ring"
            >
              {presentation.directory.text}
            </p>
          </Hint>
        )}
        {presentation.preview && (
          <div className="mt-2">
            <p className="mb-1 text-xs text-muted-foreground">{t('approval.preview')}</p>
            <pre
              // biome-ignore lint/a11y/noNoninteractiveTabindex: 可滚动的正文要能用键盘滚动。
              tabIndex={0}
              className="max-h-32 overflow-auto rounded-lg bg-muted px-3 py-2 font-mono text-xs whitespace-pre-wrap text-soft-foreground outline-none focus-visible:focus-field"
            >
              {presentation.preview.text}
              {presentation.preview.more && `\n${t('approval.previewMore')}`}
            </pre>
          </div>
        )}
        {approval.detail?.input !== undefined && (
          <Disclosure
            className="mt-2 -ml-1"
            summaryClassName="text-xs text-muted-foreground hover:text-foreground"
            summary={t('approval.details', { tool: approval.detail.toolName })}
          >
            <pre
              // biome-ignore lint/a11y/noNoninteractiveTabindex: 可滚动的正文要能用键盘滚动。
              tabIndex={0}
              className="mt-1 max-h-40 overflow-auto rounded-lg border border-border px-3 py-2 font-mono text-xs whitespace-pre-wrap break-words outline-none focus-visible:focus-field"
            >
              {formatJson(approval.detail.input).text}
            </pre>
          </Disclosure>
        )}
        {error && <ErrorNote className="mt-2 text-sm">{error}</ErrorNote>}
        {noting && (
          <Textarea
            ref={noteRef}
            rows={1}
            value={note}
            disabled={busy}
            aria-label={t('approval.feedbackLabel')}
            placeholder={t('approval.feedbackLabel')}
            data-testid="approval-feedback"
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={(event) => {
              if (isComposingKey(event.nativeEvent)) return;
              if (event.key === 'Escape') {
                event.preventDefault();
                closeNote();
              } else if (event.key === 'Enter' && !event.shiftKey && note.trim() !== '') {
                event.preventDefault();
                reject();
              }
            }}
            className="mt-3 max-h-32 min-h-9 resize-none"
          />
        )}
      </div>
      <footer className="mt-3 flex flex-col gap-1 px-3 pb-3">
        {layout.numbered.map((option, index) => (
          <div key={option.optionId} className="flex">
            {row(index, optionLabel(option), option.kind)}
          </div>
        ))}
        {always && (
          <div className="flex items-center gap-1">
            {row(
              rememberIndex,
              <>
                {t('approval.alwaysAllow')}{' '}
                <code className="font-mono text-xs break-all">{always.prefix}</code>
              </>,
            )}
            <DropdownMenu>
              <DropdownMenuTrigger
                disabled={busy}
                data-testid="approval-always"
                className={buttonVariants({ size: 'sm', variant: 'ghost' })}
              >
                {t('approval.scope.project')} <ChevronDown aria-hidden className="size-3.5" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem closeOnClick onClick={() => choose(rememberIndex, 'project')}>
                  {t('approval.scope.project')}
                </DropdownMenuItem>
                <DropdownMenuItem closeOnClick onClick={() => choose(rememberIndex, 'global')}>
                  {t('approval.scope.global')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1 text-xs">
          {!!count && (
            <>
              <Kbd>↑↓</Kbd>
              <Kbd>↵</Kbd>
            </>
          )}
          {layout.allow && <Kbd>{IS_MAC ? '⌘↵' : 'Ctrl ↵'}</Kbd>}
          {layout.reject && <Kbd>Esc</Kbd>}
          {canNote && !noting && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              data-testid="approval-feedback-open"
              onClick={openNote}
              className="h-8 gap-1.5 pr-1.5 pl-2.5 text-muted-foreground"
            >
              <MessageSquareText aria-hidden className="size-3.5" />
              {t('approval.feedback')}
              <Kbd>Tab</Kbd>
            </Button>
          )}
          <span className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
            <OtherApprovalDecisions
              layout={layout}
              busy={busy}
              onChoose={(option) =>
                onRespond(
                  option.optionId,
                  undefined,
                  option.category === 'reject' && noting ? note.trim() || undefined : undefined,
                )
              }
            />
          </span>
        </div>
      </footer>
    </section>
  );
}

function hasModifier(event: KeyboardEvent): boolean {
  return event.metaKey || event.ctrlKey || event.altKey || event.shiftKey;
}

function ApprovalTarget({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const [lines, setLines] = useState(() => text.split('\n').length);
  const content = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    const node = content.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const height = Number.parseFloat(getComputedStyle(node).lineHeight);
      if (height > 0) setLines(Math.round(node.scrollHeight / height));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="group/target relative mt-3 rounded-lg bg-muted px-3 py-2.5">
      <div
        className={cn(
          'font-mono text-xs leading-relaxed',
          expanded ? 'max-h-[45vh] overflow-auto' : 'max-h-[12lh] overflow-clip',
        )}
      >
        <pre
          ref={content}
          data-approval-target
          className="pr-6 whitespace-pre-wrap break-all text-soft-foreground"
        >
          {text}
        </pre>
      </div>
      <CopyButton
        text={text}
        className="absolute top-1.5 right-1.5 opacity-0 group-hover/target:opacity-100 focus-visible:opacity-100"
      />
      {lines > 12 && (
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? t('message.collapse') : t('approval.allLines', { count: lines })}
        </Button>
      )}
    </div>
  );
}

function isEditable(element: Element | null | undefined): boolean {
  return (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLElement && element.isContentEditable)
  );
}

/** 审批卡片顶上一行：来自哪个子智能体（Codex 终端界面的“Thread: 〈名字〉”），能跳到它的视图。 */
function ApprovalOrigin({
  subagent,
  href,
}: {
  subagent: SubagentSummary;
  href: string | undefined;
}) {
  const title = subagentTitle(subagent);
  return (
    <div
      data-testid="approval-origin"
      className="flex items-center gap-2 border-b border-border px-3.5 py-1.5 text-xs text-muted-foreground"
    >
      <SubagentAvatar
        sessionId={subagent.sessionId}
        status={subagent.status}
        size={16}
        className="shrink-0"
      />
      <span className="min-w-0 flex-1 truncate">{t('approval.fromSubagent', { title })}</span>
      {href && (
        <Link
          to={href}
          className="flex shrink-0 items-center gap-0.5 rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring"
        >
          {t('approval.viewSubagent')}
          <ChevronRight aria-hidden className="size-3.5" />
        </Link>
      )}
    </div>
  );
}
