// 发消息与新建会话（U4 从 session-view.tsx 抽出）：新会话草稿页与首页的大输入框共用同一套建会话的流程。

import { goalsSupported, hostSupports, isRpcError, type WevirClient } from '@wevir/client-sdk';
import type {
  CollaborationMode,
  EnvironmentId,
  PendingDelivery,
  PermissionMode,
  ProviderProfile,
  Session,
  WorkspaceId,
} from '@wevir/protocol';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { isPickable, pickerOrder } from '@/data/sources';
import {
  useAccounts,
  useWorkbenchData,
  useWorkbenchProviders,
  useWorkbenchStore,
} from '@/data/workbench-data';
import { describe, useHostConnection } from '@/host/host-connection';
import { t } from '@/i18n';
import { createPersistedStore } from '@/lib/store';
import { rememberWorkspace } from '@/routes/last-location';
import { paths } from '@/routes/paths';
import { type ComposerDraft, draftFor, hasDraft } from './composer-drafts';
import { type ComposerAttachmentPart, messageContent } from './composer-images';
import { uploadDraft } from './composer-media';
import { expandPastes, pastePreview, withDraftPastes } from './composer-pastes';
import { fastParam } from './fast-mode';
import { parseGoalCommand } from './goal-command';
import { engineFeaturesOf } from './handoff-model';
import { type ModelChoice, modelsOf } from './model-picker';
import { setPlanMode } from './plan-mode';
import { alongside } from './start-session-model';
import { alternatives, runSetup, setupKey } from './worktree-start';

export async function sendText(
  client: WevirClient,
  sessionId: Session['id'],
  text: string,
  delivery?: PendingDelivery,
  images?: readonly ComposerAttachmentPart[],
  /** 协作模式（0.36.0）；只在 Host 与引擎有计划模式时给。 */
  collaborationMode?: CollaborationMode,
  /** 审批改道（0.144.0）：有未决审批时拒绝最早的那条，这条消息作为附言；只在 Host 有 `approval_messages` 时给。 */
  declineApproval?: boolean,
  clientMessageId: string = crypto.randomUUID(),
) {
  await client.request('session.send', {
    sessionId,
    content: messageContent(text, images),
    clientMessageId,
    ...(delivery !== undefined && { delivery }),
    ...(collaborationMode !== undefined && { collaborationMode }),
    ...(declineApproval === true && { declineApproval: true }),
  });
}

export function sendError(error: unknown): string {
  if (isRpcError(error, 'SESSION_BUSY')) return t('session.busy');
  if (isRpcError(error, 'INVALID_STATE') && error.data?.readOnly) {
    return t('session.readOnlyComposer');
  }
  return t('session.sendFailed', { error: describe(error) });
}

/** 上次新建会话用的模型（U8）：本机记住，下次首页与草稿页默认用它。 */
export const lastChoice = createPersistedStore<ModelChoice | null>(
  'wevir.model-choice.v1',
  null,
  (raw) => {
    if (raw === null) return null;
    if (typeof raw !== 'object') return undefined;
    const { providerId, modelId, reasoningEffort, fast } = raw as Record<string, unknown>;
    if (typeof providerId !== 'string' || typeof modelId !== 'string') return undefined;
    return {
      providerId,
      modelId,
      ...(typeof reasoningEffort === 'string' && { reasoningEffort }),
      ...(typeof fast === 'boolean' && { fast }),
    };
  },
);

/**
 * 记下的选择还能用就用它（Provider 还在、模型还在它的列表里，档位不在模型的档位里时去掉，模型没有快速模式时去掉 `fast`），
 * 否则用第一个（或 `preferred` 指定的）Provider 的默认模型。
 */
export function resolveChoice(
  providers: readonly ProviderProfile[],
  candidate: ModelChoice | null,
  preferred?: string,
): ModelChoice | undefined {
  const provider =
    providers.find((p) => p.id === (preferred ?? candidate?.providerId)) ?? providers[0];
  if (!provider) return undefined;
  const models = modelsOf(provider);
  const model =
    candidate?.providerId === provider.id
      ? models.find((m) => m.id === candidate.modelId)
      : undefined;
  if (!model || !candidate) {
    return { providerId: provider.id, modelId: provider.defaultModelId };
  }
  const effort = candidate.reasoningEffort;
  return {
    providerId: provider.id,
    modelId: model.id,
    ...(effort !== undefined &&
      model.reasoningEfforts?.includes(effort as never) && {
        reasoningEffort: effort,
      }),
    ...fastParam(provider, candidate),
  };
}

/**
 * 新会话用哪个模型（U8 起替代只选 Provider）：Provider 列表随工作区列表一起读（workbench-store.ts），设置页改了之后跟着变；
 * 还没读到时 `providers` 是 undefined。`preferred`：优先用这个 Provider（基于历史新建时沿用原会话的）。
 */
export function useModelChoice(preferred?: string) {
  const data = useWorkbenchData();
  const accounts = useAccounts();
  const stored = lastChoice.use();
  // 0.19.0：只在能选的里挑（停用的、订阅没登录的不算），订阅来源排在 API 前面（data/sources.ts）。
  const providers =
    data.status === 'ready'
      ? pickerOrder(data.providers.filter((provider) => isPickable(provider, accounts)))
      : undefined;
  const choice = providers && resolveChoice(providers, stored, preferred);
  return { providers, choice, choose: (next: ModelChoice) => lastChoice.set(next) };
}

/** Host 支持权限模式（0.11.0 的 `permission_modes`）：新会话与已有会话的输入框才显示可选的权限芯片。 */
export function usePermissionModes(): boolean {
  const { view } = useHostConnection();
  return view.status === 'connected' && hostSupports(view.hello.features, 'permission_modes');
}

/** 首页与草稿页共用。同步接收草稿，只有仍在原页、未开始下一条时才随主模型跳转。 */
export function useStartSession(
  draftKey: string,
  /** 不给（0.39.0，Host 功能 `chat_sessions`）：建不在项目里的会话（对话）。 */
  workspaceId: WorkspaceId | undefined,
  choice: ModelChoice | undefined,
  onCreated?: (session: Session) => void,
  permissionMode?: PermissionMode,
  /** 新会话页选中的环境（U22.1，0.15.0）；它的主文件夹就是 `workspaceId`。 */
  environmentId?: EnvironmentId,
  /** 选了“新工作树”（0.18.0）：在 `workspaceId` 的仓库里新开一个 worktree。 */
  newWorktree?: boolean,
) {
  const { client, view } = useHostConnection();
  const permissions = usePermissionModes();
  const store = useWorkbenchStore();
  const navigate = useNavigate();
  const location = useLocation();
  const current = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 离开派发页面后，旧请求不再接管导航。
  useLayoutEffect(() => {
    return () => {
      current.current++;
    };
  }, [location.key, workspaceId, client]);
  const primary = workspaceId;
  const chats = view.status === 'connected' && hostSupports(view.hello.features, 'chat_sessions');
  // 选的模型能用目标（0.35.0）：`/goal 〈目标〉` 建会话后设目标，第一个回合以目标为消息。
  const providers = useWorkbenchProviders();
  const goals =
    view.status === 'connected' &&
    choice !== undefined &&
    providers !== undefined &&
    goalsSupported(
      view.hello.features,
      engineFeaturesOf(view.hello.engineFeatures, providers, choice.providerId),
    );

  // 0.129.0：选中的来源有冷启动的引擎（Antigravity 等 ACP 运行体）时先让 Host 拉起来，第一条消息只等建会话。
  const prewarm =
    view.status === 'connected' && hostSupports(view.hello.features, 'engine_prewarm');
  const providerId = choice?.providerId;
  useEffect(() => {
    if (!client || !prewarm || providerId === undefined) return;
    client.request('provider.prewarm', { providerId }).catch(() => {});
  }, [client, prewarm, providerId]);

  const start = useCallback(
    (
      input: ComposerDraft | string,
      sendNext = false,
      collaborationMode?: CollaborationMode,
      target: WorkspaceId | undefined = workspaceId,
    ): boolean => {
      if (!client || !store || !choice || (!target && !chats)) return false;
      const draft =
        typeof input === 'string' ? { text: input, pastes: [], attachments: [] } : input;
      const text = withDraftPastes(draft.pastes, draft.text.trim());
      const goal =
        goals && !draft.attachments.length ? parseGoalCommand(expandPastes(text)) : undefined;
      if (goal !== undefined && goal.type !== 'set') return false;
      const selected = alternatives.get();
      const parallel = selected && selected.id === target && target === primary && !environmentId;
      const extra = parallel
        ? selected.models.filter(
            (m) => m.providerId !== choice.providerId || m.modelId !== choice.modelId,
          )
        : [];
      const isolated = (extra.length > 0 || newWorktree) && target && target === primary;
      const setup = isolated && target ? localStorage.getItem(setupKey(target)) : undefined;
      const source = draftFor(draftKey);
      const released = typeof input === 'string' ? source.get().draft : source.release(input);
      const request = ++current.current;
      if (parallel) alternatives.set(undefined);
      rememberWorkspace(target ?? null);
      let recordedFailure = false;
      const title = pastePreview(
        draft.text || draft.pastes[0]?.text || draft.attachments[0]?.name || '',
      );
      store.starts.launch({
        models: [choice, ...extra],
        title,
        async create(model) {
          const provider = providers?.find((p) => p.id === model.providerId);
          const { session } = await client.request('session.create', {
            ...(target !== undefined && { workspaceId: target }),
            providerId: model.providerId,
            modelId: model.modelId,
            ...(model.reasoningEffort !== undefined && { reasoningEffort: model.reasoningEffort }),
            ...fastParam(provider, model),
            ...(permissions && permissionMode !== undefined && { permissionMode }),
            ...(environmentId !== undefined && target && target === primary && { environmentId }),
            ...(isolated && { worktree: 'new' as const }),
          });
          store.upsertSession(session);
          return session;
        },
        async prepare(session) {
          if (setup) await runSetup(client, session, setup);
        },
        async deliver(session, messageId) {
          await alongside(
            async () => {
              if (goal?.type === 'set') {
                await client.request('session.setGoal', {
                  sessionId: session.id,
                  objective: goal.objective,
                });
              } else {
                const images = await uploadDraft(client, draft.attachments);
                await sendText(
                  client,
                  session.id,
                  text,
                  undefined,
                  images,
                  collaborationMode,
                  false,
                  messageId,
                );
              }
            },
            target ? undefined : () => store.refresh(),
          );
        },
        completed(session, primaryModel) {
          if (source !== draftFor(draftKey)) return;
          void draftFor(session.id).history.append(draft);
          if (collaborationMode !== undefined)
            setPlanMode(session.id, collaborationMode === 'plan');
          if (
            !primaryModel ||
            request !== current.current ||
            source.get().draft !== released ||
            hasDraft(released)
          )
            return;
          onCreated?.(session);
          if (!sendNext) void navigate(paths.session(session.workspaceId, session.id));
        },
        failed(error) {
          if (!recordedFailure) {
            recordedFailure = true;
            void source.history.append(draft);
          }
          return sendError(error);
        },
      });
      return true;
    },
    [
      client,
      draftKey,
      workspaceId,
      choice,
      providers,
      store,
      navigate,
      onCreated,
      permissions,
      permissionMode,
      environmentId,
      newWorktree,
      primary,
      goals,
      chats,
    ],
  );

  return { start, goals, ready: !!client && !!store && !!choice };
}
