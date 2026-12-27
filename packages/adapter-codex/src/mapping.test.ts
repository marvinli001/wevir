import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentEvent } from '@wevir/runtime-adapter';
import { checkDeltaReplacement, checkTurnEvents } from '@wevir/runtime-adapter/contract';
import { describe, expect, it } from 'vitest';
import { CodexEventMapper, ENGINE_RAW_PROTOCOL, PLAN_TOOL_CALL_PREFIX } from './mapping.js';
import type { ApprovalRequestMethod, CommandExecutionItem } from './protocol.js';

// 回放真实 codex-app-server（rust-v0.180.0）录下的通知序列（src/test-fixtures/app-server/，录制方法见
// record-app-server.test.ts），检查映射成的 AgentEvent（docs/architecture/codex-event-mapping.md §6）。

interface Notification {
  method: string;
  params: Record<string, unknown>;
}

function fixture(name: string): { threadId: string; notifications: Notification[] } {
  const lines = readFileSync(
    join(import.meta.dirname, 'test-fixtures', 'app-server', `${name}.jsonl`),
    'utf8',
  )
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Notification & { _meta?: unknown });
  const notifications = lines.filter((line) => line._meta === undefined);
  const threadId = notifications[0]?.params.threadId;
  if (typeof threadId !== 'string') throw new Error(`${name}.jsonl 第一条通知没有 threadId`);
  return { threadId, notifications };
}

/** 回放一个样本里属于会话本身（父 thread）的通知。 */
function replay(
  name: string,
  { contextSize }: { contextSize?: number } = { contextSize: 128_000 },
) {
  const { threadId, notifications } = fixture(name);
  const mapper = new CodexEventMapper(threadId, { contextSize: () => contextSize });
  const events = notifications
    .filter((n) => n.params.threadId === threadId)
    .flatMap((n) => mapper.map(n.method, n.params));
  return { threadId, events };
}

interface ConversationLine {
  method?: string;
  params?: Record<string, unknown>;
  serverRequest?: { id: string; method: ApprovalRequestMethod; params: Record<string, unknown> };
}

/**
 * 回放审批对话：前缀（到审批请求为止）接上一个分支。审批请求按适配器的做法先取 `approvalPrelude`，再记一个占位的
 * `approval.requested`（请求本身由适配器上报，这里只为看清顺序）；`serverRequest/resolved` 由适配器处理，跳过。
 */
function replayConversation(name: string, branch: string) {
  const read = (file: string) =>
    readFileSync(join(import.meta.dirname, 'test-fixtures', 'app-server', `${file}.jsonl`), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as ConversationLine & { _meta?: unknown })
      .filter((line) => line._meta === undefined);
  const lines = [...read(name), ...read(`${name}.${branch}`)];
  const mapper = new CodexEventMapper('<thread>', { contextSize: () => 128_000 });
  const events: AgentEvent[] = [];
  for (const line of lines) {
    if (line.serverRequest !== undefined) {
      const { method, params } = line.serverRequest;
      events.push(...mapper.approvalPrelude(method, params as never));
      events.push({
        type: 'approval.requested',
        engineSessionId: '<thread>',
        requestId: 'r1',
        toolCallId: String(params.itemId),
        options: [],
      });
    } else if (line.method !== undefined && line.method !== 'serverRequest/resolved') {
      events.push(...mapper.map(line.method, line.params));
    }
  }
  return events;
}

const types = (events: readonly AgentEvent[]) => events.map((event) => event.type);
const nonRaw = (events: readonly AgentEvent[]) => events.filter((e) => e.type !== 'engine.raw');

function of<K extends AgentEvent['type']>(events: readonly AgentEvent[], type: K) {
  return events.filter((event): event is Extract<AgentEvent, { type: K }> => event.type === type);
}

describe('回放 codex-app-server 的通知', () => {
  it('stream：推理与文本的增量被已提交的 thought / message 替换，随后是用量与回合完成', () => {
    const { threadId, events } = replay('stream');
    expect(checkTurnEvents(events, threadId)).toEqual([]);
    expect(checkDeltaReplacement(events)).toEqual([]);
    expect(types(events)).toEqual([
      'assistant.delta',
      'assistant.delta',
      'assistant.thought',
      'assistant.stream_ended',
      'assistant.delta',
      'assistant.delta',
      'assistant.delta',
      'assistant.message',
      'assistant.stream_ended',
      'usage.recorded',
      'usage.updated',
      'turn.settled',
    ]);
    // 每次请求的用量（0.62.0）：没有 `reset` 就没有开始时刻，不报时长。
    expect(of(events, 'usage.recorded')).toEqual([
      {
        type: 'usage.recorded',
        engineSessionId: threadId,
        requestId: `${(fixture('stream').notifications.find((entry) => entry.method === 'turn/started')?.params.turn as { id: string } | undefined)?.id}:1020`,
        inputTokens: 1000,
        outputTokens: 20,
        reasoningTokens: 2,
      },
    ]);
    const [thought] = of(events, 'assistant.thought');
    const [message] = of(events, 'assistant.message');
    expect(thought).toMatchObject({ text: 'The user greets me.' });
    expect(thought?.replaces).toEqual([{ attemptId: thought?.messageId, blockIndex: 0 }]);
    expect(message).toMatchObject({ text: 'Hello from the mock.' });
    expect(message?.replaces).toEqual([{ attemptId: message?.messageId, blockIndex: 0 }]);
    expect(of(events, 'assistant.delta').map((d) => [d.kind, d.text])).toEqual([
      ['reasoning', 'The user '],
      ['reasoning', 'greets me.'],
      ['text', 'Hello'],
      ['text', ' from'],
      ['text', ' the mock.'],
    ]);
    expect(of(events, 'assistant.stream_ended').map((e) => e.outcome)).toEqual([
      'committed',
      'committed',
    ]);
    // 已用量是最近一次请求的 last.inputTokens，上下文大小取模型目录（不是 Codex 报的 95% 有效窗口）；累计用量是
    // total.totalTokens（0.14.0）。
    expect(of(events, 'usage.updated')).toEqual([
      {
        type: 'usage.updated',
        engineSessionId: threadId,
        contextUsed: 1000,
        contextSize: 128_000,
        totalTokens: 1020,
      },
    ]);
    expect(events.at(-1)).toEqual({
      type: 'turn.settled',
      engineSessionId: threadId,
      outcome: 'completed',
      stopReason: 'completed',
    });
  });

  it('上下文大小不知道时用 Codex 报的 modelContextWindow', () => {
    const { events } = replay('stream', {});
    expect(of(events, 'usage.updated')[0]).toMatchObject({ contextSize: 121_600 });
  });

  it('给了自动压缩阈值就带上（0.29.0），没给不带', () => {
    const { threadId, notifications } = fixture('stream');
    const mapper = new CodexEventMapper(threadId, {
      contextSize: () => 128_000,
      autoCompactAt: () => 115_200,
    });
    const events = notifications
      .filter((n) => n.params.threadId === threadId)
      .flatMap((n) => mapper.map(n.method, n.params));
    expect(of(events, 'usage.updated')[0]).toMatchObject({
      contextSize: 128_000,
      autoCompactAt: 115_200,
    });
    expect(of(replay('stream').events, 'usage.updated')[0]).not.toHaveProperty('autoCompactAt');
  });

  it('tool-read：只读命令显示为 read，带路径与原始命令', () => {
    const { threadId, events } = replay('tool-read');
    expect(checkTurnEvents(events, threadId)).toEqual([]);
    const [started] = of(events, 'tool.started');
    expect(started).toMatchObject({
      toolName: 'commandExecution',
      display: {
        kind: 'read',
        paths: ['<workspace>/README.md'],
        command: 'cat README.md',
      },
      // input 是原样的 item，命令带 shell 外壳；display 里是去掉外壳的。
      input: { type: 'commandExecution', command: expect.stringContaining('cat README.md') },
    });
    expect(of(events, 'tool.finished')).toEqual([
      {
        type: 'tool.finished',
        engineSessionId: threadId,
        toolCallId: started?.toolCallId,
        status: 'completed',
        exitCode: 0,
        output: 'hello readme\n',
      },
    ]);
    expect(types(nonRaw(events)).slice(0, 2)).toEqual(['tool.started', 'tool.finished']);
  });

  it('tool-search：搜索与列目录都显示为 search，搜索词进 query', () => {
    const { events } = replay('tool-search');
    const started = of(events, 'tool.started');
    expect(started).toHaveLength(2);
    expect(started.map((e) => e.display)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'search',
          query: 'hello',
          paths: ['.'],
          command: 'grep -rn hello .',
        }),
        expect.objectContaining({ kind: 'search', summary: 'ls', command: 'ls' }),
      ]),
    );
    // 两个命令并行执行，开始与结束的先后均不固定。
    expect(
      of(events, 'tool.finished')
        .map((e) => `${e.status} ${e.output}`)
        .sort(),
    ).toEqual(['completed ./notes.txt:1:say hello\n', 'completed notes.txt\n']);
  });

  it('tool-shell：普通命令显示为 shell，输出增量累积成 tool.updated', () => {
    const { events } = replay('tool-shell');
    const [started] = of(events, 'tool.started');
    expect(started?.display).toEqual({
      kind: 'shell',
      cwd: '<workspace>',
      summary: 'for i in 1 2 3; do echo line $i; sleep 0.2; done',
      command: 'for i in 1 2 3; do echo line $i; sleep 0.2; done',
    });
    const updates = of(events, 'tool.updated');
    expect(updates.length).toBeGreaterThan(0);
    // 每条是到目前为止的输出，逐条变长。
    for (const [i, update] of updates.entries()) {
      expect(update.toolCallId).toBe(started?.toolCallId);
      if (i > 0) expect(update.output?.startsWith(updates[i - 1]?.output ?? '')).toBe(true);
    }
    expect(of(events, 'tool.finished')[0]).toMatchObject({
      status: 'completed',
      output: 'line 1\nline 2\nline 3\n',
    });
  });

  it('重连补上未完成消息和命令的已有输出，重复回放不重复工具或文字', () => {
    const mapper = new CodexEventMapper('thread');
    const message = { type: 'agentMessage', id: 'm', text: '甲乙' };
    const command = {
      type: 'commandExecution',
      id: 'c',
      command: 'echo ok',
      cwd: '/tmp',
      commandActions: [],
      status: 'inProgress',
      aggregatedOutput: 'one\n',
      exitCode: null,
      durationMs: null,
    };
    const events = [
      ...mapper.map('item/agentMessage/delta', { itemId: 'm', delta: '甲' }),
      ...[message, command, message, command].flatMap((item) =>
        mapper.map('item/started', { item }),
      ),
      ...mapper.map('item/agentMessage/delta', { itemId: 'm', delta: '丙' }),
      ...mapper.map('item/commandExecution/outputDelta', { itemId: 'c', delta: 'two\n' }),
      ...mapper.map('item/completed', { item: { ...message, text: '甲乙丙' } }),
      ...mapper.map('item/completed', {
        item: { ...command, status: 'completed', aggregatedOutput: null, exitCode: 0 },
      }),
    ];
    expect(
      of(events, 'assistant.delta')
        .map((e) => e.text)
        .join(''),
    ).toBe('甲乙丙');
    expect(of(events, 'assistant.message')).toMatchObject([{ text: '甲乙丙' }]);
    expect(of(events, 'tool.started')).toHaveLength(1);
    expect(of(events, 'tool.finished')).toMatchObject([{ output: 'one\ntwo\n' }]);
  });

  it.each([true, false])('大命令输出有界，最终全文存在：%s', (hasFinal) => {
    const mapper = new CodexEventMapper('thread');
    const item: CommandExecutionItem = {
      type: 'commandExecution',
      id: 'large',
      command: 'synthetic',
      cwd: '/tmp',
      commandActions: [],
      status: 'inProgress',
      aggregatedOutput: null,
      exitCode: null,
      durationMs: null,
    };
    const full = `head${'x'.repeat(2 * 1024 * 1024)}tail`;
    mapper.map('item/started', { threadId: 'thread', turnId: 'turn', item });
    const [update] = of(
      mapper.map('item/commandExecution/outputDelta', {
        threadId: 'thread',
        turnId: 'turn',
        itemId: item.id,
        delta: full,
      }),
      'tool.updated',
    );
    const [finished] = of(
      mapper.map('item/completed', {
        threadId: 'thread',
        turnId: 'turn',
        item: { ...item, status: 'completed', aggregatedOutput: hasFinal ? full : null },
      }),
      'tool.finished',
    );
    for (const event of [update, finished]) {
      expect(Buffer.byteLength(event?.output ?? '')).toBe(2 * 1024 * 1024);
      expect(event?.output?.startsWith('head')).toBe(true);
      expect(event?.output?.endsWith('tail')).toBe(true);
      expect(event?.outputMeta).toEqual({
        truncated: true,
        originalLength: full.length,
        totalBytes: Buffer.byteLength(full),
      });
    }
  });

  it.each([0, 2, null])('命令保留最终退出码 %s，状态与输出分别映射', (exitCode) => {
    const mapper = new CodexEventMapper('thread');
    const item: CommandExecutionItem = {
      type: 'commandExecution',
      id: 'exec-1',
      command: 'rg match present missing',
      cwd: '/tmp',
      commandActions: [],
      status: 'inProgress',
      aggregatedOutput: null,
      exitCode: null,
      durationMs: null,
    };
    mapper.map('item/started', { threadId: 'thread', turnId: 'turn', item });
    const status = exitCode === 0 ? 'completed' : 'failed';
    const output = 'present:1:match\nrg: missing: No such file or directory (os error 2)\n';
    const events = mapper.map('item/completed', {
      threadId: 'thread',
      turnId: 'turn',
      item: { ...item, status, exitCode, aggregatedOutput: output, durationMs: 10 },
    });
    const [finished] = of(events, 'tool.finished');
    expect(finished).toMatchObject({ status, output });
    if (exitCode === null) expect(finished).not.toHaveProperty('exitCode');
    else expect(finished).toHaveProperty('exitCode', exitCode);
  });

  it('apply-patch：新建文件显示为 write，输出是 diff；turn/diff/updated 保留为 engine.raw', () => {
    const { threadId, events } = replay('apply-patch');
    expect(checkTurnEvents(events, threadId)).toEqual([]);
    expect(of(events, 'tool.started')[0]).toMatchObject({
      toolName: 'fileChange',
      display: {
        kind: 'write',
        summary: '<workspace>/wevir-mock.txt',
        paths: ['<workspace>/wevir-mock.txt'],
      },
    });
    expect(of(events, 'tool.finished')[0]).toMatchObject({
      status: 'completed',
      output: 'hello from the Wevir mock model\n',
    });
    const raw = of(events, 'engine.raw');
    expect(raw.length).toBeGreaterThan(0);
    expect(new Set(raw.map((e) => e.method))).toEqual(new Set(['turn/diff/updated']));
    expect(raw[0]).toMatchObject({ protocol: ENGINE_RAW_PROTOCOL });
  });

  it('upstream-error：error（willRetry false）保留为 engine.raw，回合以 turn.failed 结束', () => {
    const { threadId, events } = replay('upstream-error');
    expect(checkTurnEvents(events, threadId)).toEqual([]);
    expect(types(events)).toEqual(['engine.raw', 'turn.failed']);
    expect(events[0]).toMatchObject({ method: 'error', params: { willRetry: false } });
    // codexErrorInfo 是 other，原文是上游的错误体（turn-error.ts）。
    expect(events[1]).toMatchObject({ type: 'turn.failed', category: 'provider' });
    expect((events[1] as { message: string }).message).toContain(
      'mock upstream rejected the request',
    );
  });

  it('plan：turn/plan/updated → todo.updated，toolCallId 是 plan:<回合 ID>，inProgress 换成 in_progress', () => {
    const { threadId, events } = replay('plan');
    expect(checkTurnEvents(events, threadId)).toEqual([]);
    const [todo] = of(events, 'todo.updated');
    const { notifications } = fixture('plan');
    const turnId = notifications.find((n) => n.method === 'turn/plan/updated')?.params.turnId;
    expect(todo).toEqual({
      type: 'todo.updated',
      engineSessionId: threadId,
      toolCallId: `${PLAN_TOOL_CALL_PREFIX}${turnId}`,
      items: [
        { content: 'Read the code', status: 'completed' },
        { content: 'Write the fix', status: 'in_progress' },
        { content: 'Run the tests', status: 'pending' },
      ],
    });
    // update_plan 不产生工具调用。
    expect(of(events, 'tool.started')).toEqual([]);
  });

  it('approval-exec：item/started 在请求之前，请求前补一条带理由的 tool.updated；同意后工具完成', () => {
    const events = replayConversation('approval-exec', 'accept');
    expect(of(events, 'tool.started')[0]?.display.cwd).toBe('<workspace>');
    expect(
      checkTurnEvents(
        events.filter((e) => e.type !== 'approval.requested'),
        '<thread>',
      ),
    ).toEqual([]);
    const requested = events.findIndex((e) => e.type === 'approval.requested');
    const before = types(events.slice(0, requested)).filter((t) => t !== 'engine.raw');
    expect(before.slice(-2)).toEqual(['tool.started', 'tool.updated']);
    expect(events[requested - 1]).toMatchObject({
      type: 'tool.updated',
      input: {
        type: 'commandExecution',
        command: expect.stringContaining('touch <outside>/approval.txt'),
        cwd: '<workspace>',
        justification: '需要在工作区之外写文件',
      },
    });
    expect(of(events, 'tool.finished')).toMatchObject([{ status: 'completed' }]);
    expect(events.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'completed' });
  });

  it('没有先收到命令 item 时，从审批请求补上实际运行目录', () => {
    const mapper = new CodexEventMapper('<thread>');
    expect(
      mapper.approvalPrelude('item/commandExecution/requestApproval', {
        threadId: '<thread>',
        turnId: '<turn>',
        itemId: 'command-1',
        command: 'pwd',
        cwd: '/home/me/project/subdir',
      }),
    ).toMatchObject([
      {
        type: 'tool.started',
        display: { kind: 'shell', command: 'pwd', cwd: '/home/me/project/subdir' },
      },
    ]);
  });

  it('approval-exec：允许前缀后完成；cancel → 工具 failed、回合以 cancelled 结算', () => {
    const allowed = replayConversation('approval-exec', 'codex-policy-1');
    expect(of(allowed, 'tool.finished')).toMatchObject([{ status: 'completed' }]);
    expect(allowed.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'completed' });
    const cancelled = replayConversation('approval-exec', 'cancel');
    expect(of(cancelled, 'tool.finished')).toMatchObject([{ status: 'failed' }]);
    expect(cancelled.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'cancelled' });
  });

  it('approval-exec：审批挂起时中断，命令在回合结算前仅按失败收尾一次', () => {
    const events = replayConversation('approval-exec', 'interrupt');
    const finished = events.findIndex((e) => e.type === 'tool.finished');
    expect(events[finished]).toMatchObject({ status: 'failed' });
    expect(events.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'cancelled' });
    expect(of(events, 'tool.finished')).toHaveLength(1);
    expect(finished).toBeLessThan(events.length - 1);
  });

  it('approval-patch：补丁的 changes 在 tool.started 里，请求没有理由就不补；“告诉它换个做法”时按失败收尾', () => {
    const accepted = replayConversation('approval-patch', 'accept');
    const requested = accepted.findIndex((e) => e.type === 'approval.requested');
    const started = of(accepted, 'tool.started')[0];
    expect(started).toMatchObject({
      toolName: 'fileChange',
      display: { kind: 'write', paths: ['<outside>/approval.txt'] },
      input: { changes: [expect.objectContaining({ diff: expect.stringContaining('outside') })] },
    });
    expect(accepted[requested - 1]?.type).not.toBe('tool.updated');
    expect(of(accepted, 'tool.finished')).toMatchObject([{ status: 'completed' }]);
    const cancelled = replayConversation('approval-patch', 'cancel');
    expect(of(cancelled, 'tool.finished')).toMatchObject([{ status: 'failed' }]);
    expect(cancelled.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'cancelled' });
  });

  it('cancel：中断时没提交的增量按已提交消息补发，回合以 cancelled 结算', () => {
    const { threadId, events } = replay('cancel');
    expect(checkTurnEvents(events, threadId)).toEqual([]);
    expect(checkDeltaReplacement(events)).toEqual([]);
    expect(types(events)).toEqual([
      'assistant.delta',
      'assistant.message',
      'assistant.stream_ended',
      'turn.settled',
    ]);
    expect(events[1]).toMatchObject({ text: 'chunk 0 ' });
    expect(events[2]).toMatchObject({ outcome: 'committed' });
    expect(events[3]).toMatchObject({ outcome: 'cancelled', stopReason: 'interrupted' });
  });

  it('subagent：父 thread 上的 spawn_agent 是 sub_agent 工具调用', () => {
    const { threadId, events } = replay('subagent');
    // 子 agent 在父回合结束后才跑完，适配器叫醒父会话（subagentFinishedNote），样本里父 thread 有两个回合。
    const end = events.findIndex((e) => e.type === 'turn.settled') + 1;
    expect(checkTurnEvents(events.slice(0, end), threadId)).toEqual([]);
    expect(checkTurnEvents(events.slice(end), threadId)).toEqual([]);
    expect(of(events, 'tool.started')[0]).toMatchObject({
      toolName: 'collabAgentToolCall.spawnAgent',
      display: { kind: 'sub_agent', summary: 'Helper task' },
    });
    expect(of(events, 'tool.finished')[0]).toMatchObject({ status: 'completed' });
  });

  it('每个样本里的通知都有去处：映射、按设计忽略，或 engine.raw', () => {
    for (const name of [
      'stream',
      'tool-read',
      'tool-search',
      'tool-shell',
      'apply-patch',
      'cancel',
      'plan',
    ]) {
      const { events } = replay(name);
      // 没有未预期的 engine.raw：只有 turn/diff/updated。
      expect(
        of(events, 'engine.raw')
          .map((e) => e.method)
          .filter((method) => method !== 'turn/diff/updated'),
      ).toEqual([]);
    }
  });
});

describe('映射的边界情况', () => {
  const id = 'thread-1';
  const turnId = 'turn-1';

  it('error 带 willRetry: true：不算回合失败，已流出的增量以 abandoned 结束', () => {
    const mapper = new CodexEventMapper(id);
    mapper.map('item/started', {
      threadId: id,
      turnId,
      item: { type: 'agentMessage', id: 'm1', text: '' },
    });
    mapper.map('item/agentMessage/delta', { threadId: id, turnId, itemId: 'm1', delta: 'part' });
    const events = mapper.map('error', {
      threadId: id,
      turnId,
      willRetry: true,
      error: { message: 'stream disconnected', codexErrorInfo: 'other', additionalDetails: null },
    });
    expect(types(events)).toEqual(['engine.raw', 'assistant.stream_ended', 'turn.retrying']);
    expect(events[1]).toMatchObject({ attemptId: 'm1', outcome: 'abandoned' });
    expect(events[2]).toEqual({
      type: 'turn.retrying',
      engineSessionId: id,
      reason: 'stream disconnected',
    });
    // 之后同一 item 的增量与提交都不再发事件；回合正常结束时没有补发。
    expect(
      mapper.map('item/agentMessage/delta', { threadId: id, turnId, itemId: 'm1', delta: 'x' }),
    ).toEqual([]);
    expect(
      types(
        mapper.map('turn/completed', {
          threadId: id,
          turn: { id: turnId, status: 'completed', error: null },
        }),
      ),
    ).toEqual(['turn.settled']);
  });

  it('重试的进度：Reconnecting... 2/5 认出次数，原因取 additionalDetails；等网络时不计次数', () => {
    const mapper = new CodexEventMapper(id);
    const retry = (message: string, additionalDetails: string | null) =>
      mapper
        .map('error', {
          threadId: id,
          turnId,
          willRetry: true,
          error: {
            message,
            codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } },
            additionalDetails,
          },
        })
        .filter((event) => event.type === 'turn.retrying');
    expect(
      retry(
        'Reconnecting... 2/5',
        'stream disconnected before completion: websocket closed by server before response.completed',
      ),
    ).toEqual([
      {
        type: 'turn.retrying',
        engineSessionId: id,
        attempt: 2,
        maxAttempts: 5,
        reason:
          'stream disconnected before completion: websocket closed by server before response.completed',
      },
    ]);
    expect(retry('Reconnecting... waiting for network', null)).toEqual([
      { type: 'turn.retrying', engineSessionId: id },
    ]);
  });

  it('用量上限（usageLimitExceeded）：保留错误中的兜底重置时间', () => {
    const fail = (codexErrorInfo: unknown) =>
      new CodexEventMapper(id, {
        now: () => Date.parse('2026-11-21T12:00:00Z'),
        timeZone: 'UTC',
      }).map('turn/completed', {
        threadId: id,
        turn: {
          id: turnId,
          status: 'failed',
          error: {
            message: "You've hit your usage limit. Try again at 3:45 PM.",
            codexErrorInfo,
            additionalDetails: null,
          },
        },
      });
    expect(fail('usageLimitExceeded')).toEqual([
      {
        type: 'turn.failed',
        engineSessionId: id,
        category: 'provider',
        message: "You've hit your usage limit. Try again at 3:45 PM.",
        usageLimit: { fallbackResetsAt: '2026-11-21T15:46:00.000Z' },
      },
    ]);
    expect(fail('rateLimitExceeded')[0]).not.toHaveProperty('usageLimit');
  });

  it('ChatGPT 进程：rateLimitExceeded 与 429 重试用完也是用量上限；经网关的进程不是', () => {
    const fail = (codexErrorInfo: unknown, subscription: boolean) =>
      new CodexEventMapper(id, { subscription }).map('turn/completed', {
        threadId: id,
        turn: {
          id: turnId,
          status: 'failed',
          error: { message: 'exceeded retry limit', codexErrorInfo, additionalDetails: null },
        },
      })[0];
    const exhausted = (httpStatusCode: number | null) => ({
      responseTooManyFailedAttempts: { httpStatusCode },
    });
    expect(fail('rateLimitExceeded', true)).toMatchObject({ usageLimit: {} });
    expect(fail(exhausted(429), true)).toMatchObject({
      category: 'provider',
      code: 429,
      usageLimit: {},
    });
    expect(fail('usageLimitExceeded', true)).toMatchObject({ usageLimit: {} });
    expect(fail(exhausted(500), true)).not.toHaveProperty('usageLimit');
    expect(fail(exhausted(null), true)).not.toHaveProperty('usageLimit');
    expect(fail('serverOverloaded', true)).not.toHaveProperty('usageLimit');
    expect(fail('rateLimitExceeded', false)).not.toHaveProperty('usageLimit');
    expect(fail(exhausted(429), false)).not.toHaveProperty('usageLimit');
  });

  it('长任务没有完成通知就被中断时清除 MCP 进度，忽略迟到的状态', () => {
    const mapper = new CodexEventMapper(id);
    const item = {
      id: 'task',
      type: 'mcpToolCall',
      server: 'docs',
      tool: 'lookup',
      status: 'inProgress',
      arguments: {},
      error: null,
      result: null,
    };
    mapper.map('item/started', { threadId: id, turnId, item });
    const status = { threadId: id, turnId, itemId: item.id, message: 'scanning' };
    expect(mapper.map('item/mcpToolCall/progress', status)).toMatchObject([{ output: 'scanning' }]);
    const events = mapper.map('turn/completed', {
      threadId: id,
      turn: { id: turnId, status: 'interrupted', error: null },
    });
    expect(of(events, 'tool.finished')).toMatchObject([{ toolCallId: item.id, output: '' }]);
    expect(mapper.map('item/mcpToolCall/progress', status)).toEqual([]);
  });

  it('中断时只有空白的增量以 abandoned 结束，不补发消息', () => {
    const mapper = new CodexEventMapper(id);
    mapper.map('item/agentMessage/delta', { threadId: id, turnId, itemId: 'm1', delta: '  \n' });
    const events = mapper.map('turn/completed', {
      threadId: id,
      turn: { id: turnId, status: 'interrupted', error: null },
    });
    expect(events.map((e) => [e.type, (e as { outcome?: string }).outcome])).toEqual([
      ['assistant.stream_ended', 'abandoned'],
      ['turn.settled', 'cancelled'],
    ]);
  });

  it('中断时补发的推理摘要各段之间空一行，与 item/completed 一致', () => {
    const mapper = new CodexEventMapper(id);
    for (const [summaryIndex, delta] of [
      [0, '**A** one.'],
      [1, '**B** two.'],
    ] as const) {
      mapper.map('item/reasoning/summaryTextDelta', {
        threadId: id,
        turnId,
        itemId: 'r1',
        delta,
        summaryIndex,
      });
    }
    const events = mapper.map('turn/completed', {
      threadId: id,
      turn: { id: turnId, status: 'interrupted', error: null },
    });
    expect(of(events, 'assistant.thought')).toMatchObject([{ text: '**A** one.\n\n**B** two.' }]);
  });

  it('推理摘要与原始推理分开计块，thought 优先用原始推理', () => {
    const mapper = new CodexEventMapper(id);
    mapper.map('item/reasoning/summaryTextDelta', {
      threadId: id,
      turnId,
      itemId: 'r1',
      delta: 'sum',
      summaryIndex: 0,
    });
    mapper.map('item/reasoning/textDelta', {
      threadId: id,
      turnId,
      itemId: 'r1',
      delta: 'raw',
      contentIndex: 0,
    });
    const events = mapper.map('item/completed', {
      threadId: id,
      turnId,
      item: { type: 'reasoning', id: 'r1', summary: ['sum'], content: ['raw'] },
    });
    expect(events[0]).toMatchObject({
      type: 'assistant.thought',
      text: 'raw',
      replaces: [
        { attemptId: 'r1/summary', blockIndex: 0 },
        { attemptId: 'r1', blockIndex: 0 },
      ],
    });
    expect(
      of(events, 'assistant.stream_ended')
        .map((e) => e.attemptId)
        .sort(),
    ).toEqual(['r1', 'r1/summary']);
  });

  it('没有原始推理也没有增量的空 reasoning 不发事件', () => {
    const mapper = new CodexEventMapper(id);
    expect(
      mapper.map('item/completed', {
        threadId: id,
        turnId,
        item: { type: 'reasoning', id: 'r', summary: [], content: [] },
      }),
    ).toEqual([]);
  });

  it('被拒绝（declined）的命令记为 failed', () => {
    const mapper = new CodexEventMapper(id);
    const item = {
      type: 'commandExecution',
      id: 'c1',
      command: 'touch /outside',
      cwd: '/w',
      status: 'declined',
      commandActions: [{ type: 'unknown', command: 'touch /outside' }],
      aggregatedOutput: null,
      exitCode: null,
      durationMs: null,
    };
    // 没有 item/started 也补发 tool.started。
    const events = mapper.map('item/completed', { threadId: id, turnId, item });
    expect(types(events)).toEqual(['tool.started', 'tool.finished']);
    expect(events[1]).toMatchObject({ status: 'failed' });
    expect(events[1]).not.toHaveProperty('output');
  });

  it('imageGeneration（0.118.0）：展示类型 image，输入里不带图片数据，完成时图片放进 tool.finished.images', () => {
    const mapper = new CodexEventMapper(id);
    const started = mapper.map('item/started', {
      threadId: id,
      turnId,
      item: {
        type: 'imageGeneration',
        id: 'ig1',
        status: 'in_progress',
        revisedPrompt: null,
        result: '',
        failure: null,
      },
    });
    expect(started).toEqual([
      {
        type: 'tool.started',
        engineSessionId: id,
        toolCallId: 'ig1',
        toolName: 'imageGeneration',
        display: { kind: 'image' },
        input: {
          type: 'imageGeneration',
          id: 'ig1',
          status: 'in_progress',
          revisedPrompt: null,
          failure: null,
        },
      },
    ]);
    const completed = mapper.map('item/completed', {
      threadId: id,
      turnId,
      item: {
        type: 'imageGeneration',
        id: 'ig1',
        status: 'completed',
        revisedPrompt: ' A red fox in snow ',
        result: 'iVBORw0KGgo=',
        failure: null,
        savedPath: '/codex/generated_images/t/ig1.png',
      },
    });
    expect(completed).toEqual([
      {
        type: 'tool.updated',
        engineSessionId: id,
        toolCallId: 'ig1',
        display: { kind: 'image', summary: 'A red fox in snow' },
      },
      {
        type: 'tool.finished',
        engineSessionId: id,
        toolCallId: 'ig1',
        status: 'completed',
        images: [{ data: 'iVBORw0KGgo=' }],
      },
    ]);
  });

  it('imageGeneration（rust-v0.164.0 起）：只给 fileId、不带 result 时读 savedPath 的文件；两样都没有就不出图', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wevir-codex-image-'));
    try {
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
      const savedPath = join(dir, 'ig4.png');
      writeFileSync(savedPath, png);
      const item = {
        type: 'imageGeneration',
        id: 'ig4',
        status: 'completed',
        revisedPrompt: 'a fox',
        failure: null,
        generationId: 'gen_1',
        fileId: 'file_abc',
        savedPath,
      };
      const events = new CodexEventMapper(id).map('item/completed', { threadId: id, turnId, item });
      expect(types(events)).toEqual(['tool.started', 'tool.finished']);
      expect(events[0]).toMatchObject({ input: { fileId: 'file_abc', savedPath } });
      expect(events[1]).toMatchObject({
        status: 'completed',
        images: [{ data: png.toString('base64') }],
      });

      // 有 result 时用 result，不读文件。
      const inline = new CodexEventMapper(id).map('item/completed', {
        threadId: id,
        turnId,
        item: { ...item, fileId: undefined, result: 'iVBORw0KGgo=' },
      });
      expect(inline[1]).toMatchObject({ images: [{ data: 'iVBORw0KGgo=' }] });

      for (const missing of [{ savedPath: undefined }, { savedPath: join(dir, 'gone.png') }]) {
        const none = new CodexEventMapper(id).map('item/completed', {
          threadId: id,
          turnId,
          item: { ...item, ...missing },
        });
        expect(types(none)).toEqual(['tool.started', 'tool.finished']);
        expect(none[1]).toMatchObject({ status: 'completed' });
        expect(none[1]).not.toHaveProperty('images');
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('imageView：读它看的文件作为工具的图片；读不到就不出图', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wevir-codex-view-'));
    try {
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 4, 5, 6]);
      const path = join(dir, 'shot.png');
      writeFileSync(path, png);
      const events = new CodexEventMapper(id).map('item/completed', {
        threadId: id,
        turnId,
        item: { type: 'imageView', id: 'iv1', path },
      });
      expect(types(events)).toEqual(['tool.started', 'tool.finished']);
      expect(events[0]).toMatchObject({ display: { kind: 'read', paths: [path] } });
      expect(events[1]).toMatchObject({
        status: 'completed',
        images: [{ data: png.toString('base64') }],
      });
      const gone = new CodexEventMapper(id).map('item/completed', {
        threadId: id,
        turnId,
        item: { type: 'imageView', id: 'iv2', path: join(dir, 'gone.png') },
      });
      expect(gone[1]).toMatchObject({ status: 'completed' });
      expect(gone[1]).not.toHaveProperty('images');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('imageGeneration 失败：没有图片；额度用完时输出写明何时恢复', () => {
    const mapper = new CodexEventMapper(id);
    const item = {
      type: 'imageGeneration',
      id: 'ig2',
      status: 'failed',
      revisedPrompt: 'a fox',
      result: '',
      failure: { type: 'usageLimitExceeded', limitId: 'image_gen', resetsAt: 1_800_000_000 },
    };
    const events = mapper.map('item/completed', { threadId: id, turnId, item });
    expect(types(events)).toEqual(['tool.started', 'tool.finished']);
    expect(events[0]).not.toHaveProperty('input.result');
    expect(events[1]).toEqual({
      type: 'tool.finished',
      engineSessionId: id,
      toolCallId: 'ig2',
      status: 'failed',
      output: 'Image generation usage limit reached, resets at 2027-01-15T08:00:00.000Z',
    });
    const plain = new CodexEventMapper(id).map('item/completed', {
      threadId: id,
      turnId,
      item: { ...item, id: 'ig3', failure: null },
    });
    expect(plain[1]).not.toHaveProperty('output');
    expect(plain[1]).not.toHaveProperty('images');
  });

  it('字段不合预期的通知整条保留为 engine.raw', () => {
    const mapper = new CodexEventMapper(id);
    const bad = { threadId: id, turnId, item: { type: 'fileChange', id: 'f', changes: 'oops' } };
    expect(mapper.map('item/started', bad)).toEqual([
      {
        type: 'engine.raw',
        engineSessionId: id,
        protocol: ENGINE_RAW_PROTOCOL,
        method: 'item/started',
        kind: 'fileChange',
        params: bad,
      },
    ]);
    expect(mapper.map('item/agentMessage/delta', { threadId: id })).toMatchObject([
      { type: 'engine.raw' },
    ]);
    expect(
      mapper.map('turn/completed', { threadId: id, turn: { id: turnId, status: 'inProgress' } }),
    ).toMatchObject([{ type: 'engine.raw', method: 'turn/completed' }]);
    expect(mapper.map('thread/name/updated', { threadId: id, name: 'x' })).toMatchObject([
      { type: 'engine.raw', method: 'thread/name/updated' },
    ]);
  });

  it('按设计忽略回合开始、thread 状态与用户消息', () => {
    const mapper = new CodexEventMapper(id);
    expect(mapper.map('turn/started', { threadId: id, turn: { id: turnId } })).toEqual([]);
    expect(mapper.map('thread/status/changed', { threadId: id, status: { type: 'idle' } })).toEqual(
      [],
    );
    expect(
      mapper.map('item/started', {
        threadId: id,
        turnId,
        item: { type: 'userMessage', id: 'u', content: [] },
      }),
    ).toEqual([]);
  });

  it('网络审批在工具卡上显示请求的协议和主机', () => {
    const mapper = new CodexEventMapper(id);
    const params = {
      threadId: id,
      turnId,
      itemId: 'net',
      networkApprovalContext: { protocol: 'https', host: 'docs.example.org' },
    };
    expect(mapper.approvalPrelude('item/commandExecution/requestApproval', params)).toMatchObject([
      { type: 'tool.started', display: { kind: 'fetch', summary: 'https://docs.example.org' } },
    ]);
    expect(mapper.approvalPrelude('item/commandExecution/requestApproval', params)).toMatchObject([
      { type: 'tool.updated', display: { url: 'https://docs.example.org' } },
    ]);
    expect(mapper.map('warning', { threadId: id, message: 'api_key=dummy-value' })).toMatchObject([
      {
        type: 'engine.notice',
        detail: { kind: 'warning', message: expect.not.stringContaining('dummy-value') },
      },
    ]);
    expect(
      mapper.map('model/safetyBuffering/updated', {
        threadId: id,
        turnId,
        model: 'gpt',
        showBufferingUi: false,
      }),
    ).toMatchObject([
      { type: 'engine.notice', detail: { kind: 'output_buffering', model: 'gpt', active: false } },
    ]);
  });

  it('MCP 启动失败在回合内外都可见，空闲会话忽略启动进度', () => {
    const mapper = new CodexEventMapper(id);
    expect(
      mapper.map(
        'mcpServer/startupStatus/updated',
        { name: 'playwright', status: 'starting' },
        { stale: true },
      ),
    ).toEqual([]);
    for (const stale of [true, false]) {
      expect(
        mapper.map(
          'mcpServer/startupStatus/updated',
          { name: 'playwright', status: 'failed', error: 'ENOENT' },
          { stale },
        ),
      ).toMatchObject([
        {
          type: 'engine.notice',
          detail: { kind: 'mcp_failed', server: 'playwright', message: 'ENOENT' },
        },
      ]);
    }
  });

  it('contextCompaction（0.24.0）：开始与完成各一个事件，compact 开的回合是 manual，其余是 auto', () => {
    const mapper = new CodexEventMapper(id);
    const item = { type: 'contextCompaction', id: 'c1' };
    const compacting = { type: 'context.compacting', engineSessionId: id, compactionId: 'c1' };
    const compacted = { ...compacting, type: 'context.compacted' };
    mapper.reset('manual');
    expect(mapper.map('item/started', { threadId: id, turnId, item })).toEqual([
      { ...compacting, trigger: 'manual' },
    ]);
    expect(mapper.map('item/completed', { threadId: id, turnId, item })).toEqual([
      { ...compacted, trigger: 'manual' },
    ]);
    expect(mapper.map('item/completed', { threadId: id, turnId, item })).toEqual([]);
    mapper.reset();
    expect(mapper.map('item/completed', { threadId: id, turnId, item })).toEqual([
      { ...compacted, trigger: 'auto' },
    ]);
    // 弃用的压缩通知由 item 取代。
    expect(mapper.map('thread/compacted', { threadId: id, turnId })).toEqual([]);
  });

  it('计划模式（0.36.0）：增量 → plan.delta（0.37.0），完成时 → plan.proposed（去掉首尾空白）；空的计划留 engine.raw', () => {
    const mapper = new CodexEventMapper(id);
    const started = { type: 'plan', id: `${turnId}-plan`, text: '' };
    const delta = (text: string) =>
      mapper.map('item/plan/delta', { threadId: id, turnId, itemId: started.id, delta: text });
    expect(mapper.map('item/started', { threadId: id, turnId, item: started })).toEqual([]);
    expect(delta('\n# 计')).toEqual([
      { type: 'plan.delta', engineSessionId: id, planId: started.id, text: '\n# 计' },
    ]);
    expect(delta('')).toEqual([]);
    expect(delta('划\n')).toEqual([
      { type: 'plan.delta', engineSessionId: id, planId: started.id, text: '划\n' },
    ]);
    const item = { ...started, text: '\n# 计划\n\n- 改 A\n' };
    expect(mapper.map('item/completed', { threadId: id, turnId, item })).toEqual([
      { type: 'plan.proposed', engineSessionId: id, planId: started.id, text: '# 计划\n\n- 改 A' },
    ]);
    // 完成之后到的增量不再报。
    expect(delta('迟到的')).toEqual([]);
    expect(mapper.map('item/completed', { threadId: id, turnId, item: started })).toMatchObject([
      { type: 'engine.raw', method: 'item/completed', kind: 'plan' },
    ]);
    // 增量不是 engine.raw，也不再被忽略。
    expect(
      mapper.map('item/plan/delta', { threadId: id, turnId, itemId: started.id }),
    ).toMatchObject([{ type: 'engine.raw', method: 'item/plan/delta' }]);
  });

  it('计划从头重写（0.37.0）：同一个 plan item 再开始时，下一段增量带 restart；新回合不带', () => {
    const mapper = new CodexEventMapper(id);
    const started = { type: 'plan', id: `${turnId}-plan`, text: '' };
    const delta = (text: string) =>
      mapper.map('item/plan/delta', { threadId: id, turnId, itemId: started.id, delta: text });
    mapper.map('item/started', { threadId: id, turnId, item: started });
    delta('# 第一');
    // Codex 重试请求（error willRetry）：同一个 item 又从空开始。
    mapper.map('error', {
      threadId: id,
      turnId,
      willRetry: true,
      error: { message: 'stream disconnected', codexErrorInfo: 'other', additionalDetails: null },
    });
    expect(mapper.map('item/started', { threadId: id, turnId, item: started })).toEqual([]);
    expect(delta('# 第二')).toEqual([
      {
        type: 'plan.delta',
        engineSessionId: id,
        planId: started.id,
        text: '# 第二',
        restart: true,
      },
    ]);
    expect(delta('版')).toEqual([
      { type: 'plan.delta', engineSessionId: id, planId: started.id, text: '版' },
    ]);
    // 完成之后同一回合又写一次：照样从头来。
    mapper.map('item/completed', { threadId: id, turnId, item: { ...started, text: '# 第二版' } });
    mapper.map('item/started', { threadId: id, turnId, item: started });
    expect(delta('# 第三')).toMatchObject([{ type: 'plan.delta', restart: true }]);
    // 新回合（reset）的计划是新的。
    mapper.reset();
    mapper.map('item/started', { threadId: id, turnId, item: started });
    expect(delta('# 新')).toEqual([
      { type: 'plan.delta', engineSessionId: id, planId: started.id, text: '# 新' },
    ]);
  });

  it('开了实验面之后多出来的通知（0.36.0）按设计忽略', () => {
    const mapper = new CodexEventMapper(id);
    for (const method of [
      'thread/settings/updated',
      'thread/queue/changed',
      'turn/moderationMetadata',
    ]) {
      expect(mapper.map(method, { threadId: id, turnId }), method).toEqual([]);
    }
  });

  it('审查的进入与退出（0.24.0）不出事件', () => {
    const mapper = new CodexEventMapper(id);
    for (const type of ['enteredReviewMode', 'exitedReviewMode']) {
      const item = { type, id: `r-${type}`, review: 'current changes' };
      expect(mapper.map('item/started', { threadId: id, turnId, item })).toEqual([]);
      expect(mapper.map('item/completed', { threadId: id, turnId, item })).toEqual([]);
    }
  });

  it('审查结果（0.83.0）拆得出发现时：消息只留总体说明，随后报 review.findings；拆不出照原样', () => {
    const review = [
      'One bug in the converter.',
      '',
      'Full review comments:',
      '',
      '- [P1] Round negative temperatures correctly — /repo/src/convert.ts:12-14',
      '  `Math.round` rounds -0.5 up.',
      '  ',
      '  Use `Math.floor`.',
    ].join('\n');
    const mapper = new CodexEventMapper(id);
    const exited = { type: 'exitedReviewMode', id: 'r-exit', review };
    expect(mapper.map('item/completed', { threadId: id, turnId, item: exited })).toEqual([]);
    const message = { type: 'agentMessage', id: 'm-1', text: review };
    expect(mapper.map('item/started', { threadId: id, turnId, item: message })).toEqual([]);
    expect(mapper.map('item/completed', { threadId: id, turnId, item: message })).toEqual([
      {
        type: 'assistant.message',
        engineSessionId: id,
        messageId: 'm-1',
        text: 'One bug in the converter.',
        replaces: [],
      },
      {
        type: 'review.findings',
        engineSessionId: id,
        findings: [
          {
            title: 'Round negative temperatures correctly',
            body: '`Math.round` rounds -0.5 up.\n\nUse `Math.floor`.',
            priority: 1,
            path: '/repo/src/convert.ts',
            startLine: 12,
            endLine: 14,
          },
        ],
      },
    ]);

    // 没有那条消息就结束了：发现连同总体说明在终结事件之前报出。
    mapper.map('item/completed', { threadId: id, turnId, item: exited });
    const ended = mapper.map('turn/completed', {
      threadId: id,
      turn: { id: turnId, status: 'completed' },
    });
    expect(types(ended)).toEqual(['review.findings', 'turn.settled']);
    expect(of(ended, 'review.findings')[0]?.summary).toBe('One bug in the converter.');

    const plain = { type: 'exitedReviewMode', id: 'r-2', review: 'Looks good to me.' };
    expect(mapper.map('item/completed', { threadId: id, turnId, item: plain })).toEqual([]);
    const text = { type: 'agentMessage', id: 'm-2', text: 'Looks good to me.' };
    expect(types(mapper.map('item/completed', { threadId: id, turnId, item: text }))).toEqual([
      'assistant.message',
    ]);
  });

  it('webSearch、imageView 没有 status 字段：完成记为 completed，开始时的空查询补上后更新展示', () => {
    const mapper = new CodexEventMapper(id);
    // 真实会话的形状：item/started 的 query 为空、action 与 results 为 null，item/completed 才带搜索词或网址。
    const started = { type: 'webSearch', id: 'exec-1', query: '', action: null, results: null };
    const opened = {
      type: 'webSearch',
      id: 'exec-1',
      query: 'https://docs.sendflare.com/',
      action: { type: 'openPage', url: 'https://docs.sendflare.com/' },
      results: null,
    };
    const startedEvents = mapper.map('item/started', { threadId: id, turnId, item: started });
    expect(types(startedEvents)).toEqual(['tool.started']);
    const done = mapper.map('item/completed', { threadId: id, turnId, item: opened });
    expect(types(done)).toEqual(['tool.updated', 'tool.finished']);
    expect(of(done, 'tool.updated')[0]?.display).toMatchObject({
      kind: 'search',
      summary: 'https://docs.sendflare.com/',
    });
    expect(of(done, 'tool.updated')[0]?.input).toEqual({
      type: 'webSearch',
      id: 'exec-1',
      query: 'https://docs.sendflare.com/',
      action: { type: 'openPage', url: 'https://docs.sendflare.com/' },
    });
    expect(of(done, 'tool.finished')[0]).toMatchObject({ status: 'completed' });
    expect(of(done, 'tool.finished')[0]).not.toHaveProperty('output');

    // query 为空时从动作取搜索词；独立网页搜索带回的 results 放进结果。
    mapper.map('item/started', { threadId: id, turnId, item: { ...started, id: 'exec-3' } });
    const searched = mapper.map('item/completed', {
      threadId: id,
      turnId,
      item: {
        type: 'webSearch',
        id: 'exec-3',
        query: '',
        action: { type: 'search', query: null, queries: ['uiarc tabs', 'uiarc dock'] },
        results: [{ title: 'Tabs', url: 'https://uiarc.dev/tabs' }, { other: 1 }],
      },
    });
    expect(of(searched, 'tool.updated')[0]?.display).toEqual({
      kind: 'search',
      summary: 'uiarc tabs ...',
      query: 'uiarc tabs ...',
    });
    expect(of(searched, 'tool.updated')[0]?.input).not.toHaveProperty('results');
    expect(of(searched, 'tool.finished')[0]?.output).toBe(
      'Tabs\nhttps://uiarc.dev/tabs\n\n{"other":1}',
    );

    const image = { type: 'imageView', id: 'img-1', path: '/tmp/a.png' };
    mapper.map('item/started', { threadId: id, turnId, item: image });
    expect(
      of(mapper.map('item/completed', { threadId: id, turnId, item: image }), 'tool.finished'),
    ).toMatchObject([{ status: 'completed' }]);

    // 回合被打断时仍在跑的搜索照旧记为失败。
    const running = { type: 'webSearch', id: 'exec-2', query: '', action: null, results: null };
    mapper.map('item/started', { threadId: id, turnId, item: running });
    const interrupted = mapper.map('turn/completed', {
      threadId: id,
      turn: { id: turnId, status: 'interrupted' },
    });
    expect(of(interrupted, 'tool.finished')).toMatchObject([
      { toolCallId: 'exec-2', status: 'failed' },
    ]);
  });

  it('turn.failed 的说明带上 additionalDetails', () => {
    const mapper = new CodexEventMapper(id);
    const [event] = mapper.map('turn/completed', {
      threadId: id,
      turn: {
        id: turnId,
        status: 'failed',
        error: { message: 'boom', codexErrorInfo: 'other', additionalDetails: 'more' },
      },
    });
    expect(event).toEqual({
      type: 'turn.failed',
      engineSessionId: id,
      category: 'unknown',
      message: 'boom\nmore',
    });
  });
});

describe('护栏的 hook 结果（0.86.0）', () => {
  const id = 'thread-1';
  const marker = (fields: Record<string, unknown>) => `wevir-guardrail: ${JSON.stringify(fields)}`;
  const completed = (entries: Array<{ kind: string; text: string }>) => ({
    threadId: id,
    turnId: 'turn-1',
    run: { id: 'pre-tool-use:0:/<session-flags>/config.toml', eventName: 'preToolUse', entries },
  });

  it('标记 → guardrail.blocked，一个标记一条', () => {
    const mapper = new CodexEventMapper(id);
    const events = mapper.map(
      'hook/completed',
      completed([
        {
          kind: 'feedback',
          text: `Blocked.\n${marker({ guardrailId: 'grd_a', kind: 'forbidden_command', action: 'denied', tool: 'Bash', command: 'rm -rf x', reason: 'Blocked.' })}`,
        },
        {
          kind: 'warning',
          text: `${marker({ guardrailId: 'grd_b', kind: 'stop_check', action: 'allowed', reason: 'r', attempt: 3, maxAttempts: 3 })}`,
        },
      ]),
    );
    expect(events).toEqual([
      {
        type: 'guardrail.blocked',
        engineSessionId: id,
        guardrailId: 'grd_a',
        kind: 'forbidden_command',
        action: 'denied',
        tool: 'Bash',
        command: 'rm -rf x',
        reason: 'Blocked.',
      },
      {
        type: 'guardrail.blocked',
        engineSessionId: id,
        guardrailId: 'grd_b',
        kind: 'stop_check',
        action: 'allowed',
        reason: 'r',
        attempt: 3,
        maxAttempts: 3,
      },
    ]);
  });

  it('没有标记或标记不完整时照常留 engine.raw；hook/started 不发事件', () => {
    const mapper = new CodexEventMapper(id);
    const plain = mapper.map('hook/completed', completed([{ kind: 'feedback', text: 'nope' }]));
    expect(types(plain)).toEqual(['engine.raw']);
    const broken = mapper.map(
      'hook/completed',
      completed([{ kind: 'feedback', text: marker({ guardrailId: 'grd_a', kind: 'x' }) }]),
    );
    expect(types(broken)).toEqual(['engine.raw']);
    expect(mapper.map('hook/started', completed([]))).toEqual([]);
  });
});

describe('每次请求的用量（0.62.0）', () => {
  const breakdown = (
    input: number,
    cached: number,
    write: number,
    output: number,
    reasoning = 0,
  ) => ({
    totalTokens: input + output,
    inputTokens: input,
    cachedInputTokens: cached,
    cacheWriteInputTokens: write,
    outputTokens: output,
    reasoningOutputTokens: reasoning,
  });
  const usage = (
    turnId: string,
    total: ReturnType<typeof breakdown>,
    last: ReturnType<typeof breakdown>,
  ) => ({ threadId: 't', turnId, tokenUsage: { total, last, modelContextWindow: null } });

  function mapper() {
    let now = 1_000;
    const clock = { advance: (ms: number) => (now += ms) };
    const mapped = new CodexEventMapper('t', {
      contextSize: () => 128_000,
      model: () => 'deepseek-v4',
      now: () => now,
    });
    return { mapped, clock };
  }

  it('输入减去缓存的命中与写入；时长从回合开始量到最后一段输出，首个 token 是第一段增量', () => {
    const { mapped, clock } = mapper();
    mapped.reset();
    clock.advance(400);
    mapped.map('item/agentMessage/delta', { itemId: 'm1', delta: 'Hi' });
    clock.advance(600);
    mapped.map('item/completed', { item: { type: 'agentMessage', id: 'm1', text: 'Hi' } });
    clock.advance(50);
    const first = mapped.map(
      'thread/tokenUsage/updated',
      usage('turn-1', breakdown(1000, 600, 100, 50, 10), breakdown(1000, 600, 100, 50, 10)),
    );
    expect(first.filter((event) => event.type === 'usage.recorded')).toEqual([
      {
        type: 'usage.recorded',
        engineSessionId: 't',
        requestId: 'turn-1:1050',
        model: 'deepseek-v4',
        inputTokens: 300,
        outputTokens: 50,
        cacheReadTokens: 600,
        cacheWriteTokens: 100,
        reasoningTokens: 10,
        durationMs: 1000,
        firstTokenMs: 400,
      },
    ]);

    // 第二个请求只调工具：从上一个用量到达算起，没有增量就不报首个 token。
    clock.advance(300);
    mapped.map('item/started', {
      item: { type: 'commandExecution', id: 'c1', command: 'ls', cwd: '/', commandActions: [] },
    });
    clock.advance(5_000);
    const second = mapped.map(
      'thread/tokenUsage/updated',
      usage('turn-1', breakdown(2200, 1600, 100, 80, 10), breakdown(1200, 1000, 0, 30)),
    );
    expect(second.find((event) => event.type === 'usage.recorded')).toEqual({
      type: 'usage.recorded',
      engineSessionId: 't',
      requestId: 'turn-1:2280',
      model: 'deepseek-v4',
      inputTokens: 200,
      outputTokens: 30,
      cacheReadTokens: 1000,
      durationMs: 300,
    });
  });

  it('累计没变的重复通知（限额更新、压缩后重估）与不属于回合的（resume 重放）不记', () => {
    const { mapped } = mapper();
    const total = breakdown(5000, 0, 0, 200);
    // resume 后的重放：只更新累计。
    const replayed = mapped.map(
      'thread/tokenUsage/updated',
      usage('turn-0', total, breakdown(2000, 0, 0, 100)),
      { stale: true },
    );
    expect(replayed.some((event) => event.type === 'usage.recorded')).toBe(false);
    mapped.reset();
    const again = mapped.map(
      'thread/tokenUsage/updated',
      usage('turn-1', total, breakdown(0, 0, 0, 0)),
    );
    expect(again.some((event) => event.type === 'usage.recorded')).toBe(false);
    const next = mapped.map(
      'thread/tokenUsage/updated',
      usage('turn-1', breakdown(6000, 0, 0, 300), breakdown(1000, 0, 0, 100)),
    );
    expect(next.filter((event) => event.type === 'usage.recorded')).toMatchObject([
      { requestId: 'turn-1:6300', inputTokens: 1000, outputTokens: 100 },
    ]);
    const duplicate = mapped.map(
      'thread/tokenUsage/updated',
      usage('turn-1', breakdown(6000, 0, 0, 300), breakdown(1000, 0, 0, 100)),
    );
    expect(duplicate.some((event) => event.type === 'usage.recorded')).toBe(false);
  });
});
