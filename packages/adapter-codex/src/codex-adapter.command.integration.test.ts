// 压缩上下文与代码审查（0.24.0，codex-event-mapping.md §4.9）：真实 codex-app-server + 网关 + mock 模型。

import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentEvent, ProviderConfig } from '@wevir/runtime-adapter';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CodexAdapter } from './codex-adapter.js';
import {
  codexBinaryOrSkip,
  collectEvents,
  finishTurn,
  newAdapter,
  ofType,
  runTurn,
  TempDirs,
  waitForEvent,
} from './test-fixtures/harness.js';
import {
  MOCK_MODEL,
  type MockModel,
  type MockScript,
  mockProvider,
  startMockModel,
} from './test-fixtures/mock-model.js';

const binary = codexBinaryOrSkip('adapter-codex 压缩与审查');
const dirs = new TempDirs();
let mock: MockModel;
let script: MockScript = () => ({ text: ['?'] });
const adapters: CodexAdapter[] = [];

/** 压缩上下文时发给模型的说明的开头：经网关的第三方模型用 Wevir 的 prompts/compact.md（作为 thread 的 `compact_prompt`）。 */
const COMPACT_PROMPT = '你现在要为这段对话做一次上下文压缩';

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, {
    cwd,
    stdio: 'ignore',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'w',
      GIT_AUTHOR_EMAIL: 'w@example.com',
      GIT_COMMITTER_NAME: 'w',
      GIT_COMMITTER_EMAIL: 'w@example.com',
    },
  });
}

async function open(
  models?: ProviderConfig['models'],
  additionalRoots?: string[],
  binaryArgs?: string[],
) {
  const { home, workspace } = dirs.make('command');
  git(workspace, 'init', '-q', '-b', 'main');
  writeFileSync(join(workspace, 'a.txt'), 'a\n');
  git(workspace, 'add', '.');
  git(workspace, 'commit', '-q', '-m', 'init');
  const adapter = newAdapter({
    home,
    binaryArgs,
    providers: [mockProvider(mock, models === undefined ? {} : { models })],
  });
  adapters.push(adapter);
  const { engineSessionId } = await adapter.createSession({
    cwd: workspace,
    providerId: 'mock',
    modelId: MOCK_MODEL,
    ...(additionalRoots && { additionalRoots }),
  });
  return {
    adapter,
    id: engineSessionId,
    events: collectEvents(adapter, engineSessionId),
    workspace,
  };
}

const FINDINGS = JSON.stringify({
  findings: [
    {
      title: '[P1] 读了未初始化的变量',
      body: 'a.txt 的第一行。',
      confidence_score: 0.8,
      priority: 1,
      code_location: { absolute_file_path: '/tmp/a.txt', line_range: { start: 1, end: 1 } },
    },
  ],
  overall_correctness: 'patch is incorrect',
  overall_explanation: '有一个问题。',
  overall_confidence_score: 0.8,
});

describe.skipIf(binary === undefined)(
  'CodexAdapter 压缩与审查（真实 codex-app-server）',
  { timeout: 60_000 },
  () => {
    beforeAll(async () => {
      mock = await startMockModel((view) => script(view));
    });
    afterEach(async () => {
      script = () => ({ text: ['?'] });
      await Promise.allSettled(adapters.splice(0).map((adapter) => adapter.dispose()));
    });
    afterAll(async () => {
      await mock?.close();
      dirs.cleanup();
    });

    it('compact：thread/compact/start 开的回合里 contextCompaction → manual 的 compacting / compacted', async () => {
      const { adapter, id, events } = await open();
      script = (view) =>
        view.lastUserText.startsWith(COMPACT_PROMPT)
          ? { text: ['摘要：打过招呼。'] }
          : { text: ['你好'] };
      await runTurn(adapter, id, 'hello', events);
      const from = events.length;
      await adapter.compact(id);
      const turn = await finishTurn(events, from);
      const compacting = turn.find(ofType('context.compacting'));
      const compacted = turn.find(ofType('context.compacted'));
      expect(compacting).toMatchObject({ trigger: 'manual' });
      expect(compacted).toEqual({ ...compacting, type: 'context.compacted' });
      expect(turn.indexOf(compacting as never)).toBeLessThan(turn.indexOf(compacted as never));
      expect(turn.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'completed' });
      expect(turn.some((event) => event.type === 'assistant.message')).toBe(false);
      // 压缩请求是不带工具的一次摘要；之后的回合照常。
      const request = mock.requests.at(-1)?.body;
      expect(JSON.stringify(request?.input)).toContain(COMPACT_PROMPT);
      expect(request?.tools ?? []).toEqual([]);
      const next = await runTurn(adapter, id, 'again', events);
      expect(next.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'completed' });
    });

    it('上下文快满时 Codex 在回合开始前自己压缩：auto', async () => {
      // 上下文 1100：mock 每次报 1020 个 token，第二个回合开始前就过了自动压缩的线。
      const { adapter, id, events } = await open([
        { id: MOCK_MODEL, displayName: 'Wevir Mock', contextWindow: 1100 },
      ]);
      script = () => ({ text: ['好'] });
      const first = await runTurn(adapter, id, 'hello', events);
      // 用量带上下文大小与自动压缩的线（0.29.0）：1100 的 90%。
      expect(first.find(ofType('usage.updated'))).toMatchObject({
        contextUsed: 1000,
        contextSize: 1100,
        autoCompactAt: 990,
      });
      const finalUsage = first.filter(ofType('usage.updated')).at(-1);
      expect(finalUsage?.breakdown).toMatchObject({ precision: 'exact-split', measuredUsed: 1000 });
      expect(
        finalUsage?.breakdown?.categories
          .filter((row) => row.kind === 'used')
          .reduce((sum, row) => sum + row.tokens, 0),
      ).toBe(1000);
      const turn = await runTurn(adapter, id, 'hello again', events);
      const types = turn.map((event) => event.type);
      expect(turn.find(ofType('context.compacting'))).toMatchObject({ trigger: 'auto' });
      expect(turn.find(ofType('context.compacted'))).toMatchObject({ trigger: 'auto' });
      expect(types.indexOf('context.compacted')).toBeLessThan(types.indexOf('assistant.message'));
      expect(turn.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'completed' });
    });

    it.each([
      { phase: '回合开始', instant: false },
      { phase: '工具之后', instant: false },
      { phase: '工具之后', instant: true },
    ])(
      '自动压缩期间插话只投递一次（$phase，instant_interrupt=$instant）',
      async ({ phase, instant }) => {
        const { adapter, id, events } = await open(
          undefined,
          undefined,
          instant ? ['-c', 'features.instant_interrupt=true'] : undefined,
        );
        const start = mock.requests.length;
        const preTurn = phase === '回合开始';
        script = ({ index }) => {
          if (index === start)
            return {
              text: ['开始'],
              inputTokens: 120_000,
              ...(!preTurn && {
                toolCalls: [
                  { kind: 'function' as const, name: 'exec_command', args: { cmd: 'echo seed' } },
                ],
              }),
            };
          if (index === start + 1) {
            return { text: ['正在', '压缩'], delayMs: 250 };
          }
          return { text: ['完成'] };
        };
        if (preTurn) await runTurn(adapter, id, 'first', events);
        const from = events.length;
        await adapter.send(id, { content: [{ type: 'text', text: 'continue' }] });
        await vi.waitFor(() => expect(mock.requests.length).toBe(start + 2), { timeout: 10000 });
        await adapter.steer(id, 'steer-during-compact', {
          content: [{ type: 'text', text: 'STEER_CANARY_179' }],
        });
        const turn = await finishTurn(events, from);
        expect(turn.filter(ofType('turn.steered'))).toMatchObject([
          { steerId: 'steer-during-compact' },
        ]);
        expect(turn.find(ofType('context.compacted'))).toMatchObject({ trigger: 'auto' });
        const inputs = mock.requests.slice(start + 1).map((r) => JSON.stringify(r.body.input));
        expect(inputs[0]).toContain(COMPACT_PROMPT);
        expect(inputs[0]).not.toContain('STEER_CANARY_179');
        // 上游仅在工具之后、即时打断开启时把插话提前到压缩后的首个请求。
        if (instant) expect(inputs).toHaveLength(2);
        expect(inputs.at(-1)).toContain('STEER_CANARY_179');
        expect(inputs.join('').match(/STEER_CANARY_179/g)).toHaveLength(1);
        expect(turn.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'completed' });
      },
    );

    it('已有用量未到压缩线时也为下一条长输入留空间，只压缩旧历史', async () => {
      const { adapter, id, events } = await open();
      const start = mock.requests.length;
      script = ({ index }) => ({ text: ['ok'], inputTokens: index === start ? 110_000 : 1000 });
      const first = await runTurn(adapter, id, 'first turn', events);
      expect(first.find(ofType('usage.updated'))).toMatchObject({
        contextUsed: 110_000,
        autoCompactAt: 115_200,
      });
      const input = 'line of context '.repeat(3600);
      const turn = await runTurn(adapter, id, input, events);
      expect(turn.filter(ofType('context.compacted'))).toMatchObject([{ trigger: 'auto' }]);
      expect(turn.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'completed' });
      const requests = mock.requests.slice(start + 1);
      expect(requests).toHaveLength(2);
      const summary = JSON.stringify(requests[0]?.body.input);
      expect(summary).toContain(COMPACT_PROMPT);
      expect(summary).not.toContain('line of context');
      expect(JSON.stringify(requests[1]?.body.input)).toContain(input.trimEnd());
    });

    it('模型没填上下文大小：按默认的 128k 告诉 Codex，过了 90% 照样自动压缩', async () => {
      const { adapter, id, events } = await open([{ id: MOCK_MODEL, displayName: 'Wevir Mock' }]);
      // 第一个回合报 120k（过了 115.2k 的线），第二个回合开始前压缩；摘要请求与之后的回合报回 1k。
      let calls = 0;
      script = (view) => {
        calls += 1;
        if (view.lastUserText.startsWith(COMPACT_PROMPT)) return { text: ['摘要：打过招呼。'] };
        return calls === 1 ? { text: ['好'], inputTokens: 120_000 } : { text: ['好'] };
      };
      const first = await runTurn(adapter, id, 'hello', events);
      expect(first.find(ofType('usage.updated'))).toMatchObject({
        contextUsed: 120_000,
        contextSize: 128_000,
        autoCompactAt: 115_200,
      });
      const turn = await runTurn(adapter, id, 'hello again', events);
      expect(turn.find(ofType('context.compacted'))).toMatchObject({ trigger: 'auto' });
      expect(turn.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'completed' });
      expect(mock.requests.some((r) => JSON.stringify(r.body.input).includes(COMPACT_PROMPT))).toBe(
        true,
      );
    });

    it('压缩之后 base.md 与额外目录的说明仍在（§4.9）：压缩后 Codex 重建初始上下文', async () => {
      const extra = dirs.make('command-extra').workspace;
      const { adapter, id, events } = await open(undefined, [extra]);
      script = (view) =>
        view.lastUserText.startsWith(COMPACT_PROMPT)
          ? { text: ['摘要：打过招呼。'] }
          : { text: ['你好'] };
      await runTurn(adapter, id, 'hello', events);
      const from = events.length;
      await adapter.compact(id);
      await finishTurn(events, from);
      const compactAt = mock.requests.length;
      await runTurn(adapter, id, 'again', events);
      const after = mock.requests.slice(compactAt).map((record) => record.body);
      expect(after.length).toBeGreaterThan(0);
      for (const body of after) {
        const input = JSON.stringify(body.input);
        // 摘要换掉了之前的对话；base.md（Codex 放成第一条 developer 消息）与额外目录的说明
        // （developer_instructions，压缩后随初始上下文重建）都还在。
        expect(input).toContain('摘要：打过招呼。');
        expect(input).toContain('你是 Wevir 里的 Agent');
        expect(input).toContain('Besides the working directory');
        // 在 JSON 里比：Windows 路径的反斜杠转义成两个。
        expect(input).toContain(JSON.stringify(extra).slice(1, -1));
      }
    });

    it('review：review/start（inline）；审查结果是助手消息，进入与退出审查不出事件', async () => {
      const { adapter, id, events, workspace } = await open();
      writeFileSync(join(workspace, 'a.txt'), 'b\n');
      script = (view) =>
        view.lastUserText.startsWith('Review the') ? { text: [FINDINGS] } : { text: ['?'] };
      let from = events.length;
      await adapter.review(id, { target: 'uncommitted' });
      let turn = await finishTurn(events, from);
      expect(mock.requests.at(-1)?.body.input.at(-1)).toMatchObject({ role: 'user' });
      expect(JSON.stringify(mock.requests.at(-1)?.body.input)).toContain(
        'Review the current code changes',
      );
      // 0.83.0：消息只留总体说明，发现另报 review.findings。
      const answer = turn.find(ofType('assistant.message'));
      expect(answer?.text).toBe('有一个问题。');
      const findings = turn.find(ofType('review.findings'));
      expect(findings?.findings).toMatchObject([
        {
          title: '读了未初始化的变量',
          body: 'a.txt 的第一行。',
          priority: 1,
          startLine: 1,
          endLine: 1,
        },
      ]);
      expect(turn.filter((event) => event.type === 'engine.raw')).toEqual([]);
      expect(turn.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'completed' });

      git(workspace, 'checkout', '-q', '-b', 'feature');
      from = events.length;
      await adapter.review(id, { target: 'branch', baseBranch: 'main' });
      turn = await finishTurn(events, from);
      expect(JSON.stringify(mock.requests.at(-1)?.body.input)).toContain('main');
      expect(turn.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'completed' });
      const sha = execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: workspace,
        encoding: 'utf8',
      }).trim();
      for (const target of [
        { target: 'commit', sha },
        { target: 'custom', instructions: 'Review timeout handling' },
      ] as const) {
        from = events.length;
        await adapter.review(id, target);
        expect((await finishTurn(events, from)).at(-1)).toMatchObject({
          type: 'turn.settled',
          outcome: 'completed',
        });
        expect(JSON.stringify(mock.requests.at(-1)?.body.input)).toContain(
          target.target === 'commit' ? sha : target.instructions,
        );
      }
    });

    it('停止回合时结束还在跑的命令：Codex 中断之后不让它接着跑完', async () => {
      const { adapter, id, events, workspace } = await open();
      const late = join(workspace, 'late.txt');
      script = (view) =>
        view.lastUserText.includes('[slow-cmd]') && view.toolOutputs.length === 0
          ? {
              toolCalls: [
                { kind: 'function', name: 'exec_command', args: { cmd: `sleep 3; touch ${late}` } },
              ],
            }
          : { text: ['好'] };
      const from = events.length;
      await adapter.send(id, { content: [{ type: 'text', text: '[slow-cmd]' }] });
      await waitForEvent(
        events,
        (event): event is AgentEvent =>
          event.type === 'tool.started' && event.toolName === 'commandExecution',
        '命令开始',
        from,
      );
      await adapter.cancel(id);
      const turn = await finishTurn(events, from);
      expect(turn.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'cancelled' });
      await new Promise((resolve) => setTimeout(resolve, 4_500));
      expect(existsSync(late)).toBe(false);
    });

    it('compact 后马上取消：回合 ID 到了才发 turn/interrupt，回合以 cancelled 结束', async () => {
      const { adapter, id, events } = await open();
      script = (view) =>
        view.lastUserText.startsWith(COMPACT_PROMPT)
          ? { text: Array.from({ length: 40 }, () => '摘要'), delayMs: 100 }
          : { text: ['你好'] };
      await runTurn(adapter, id, 'hello', events);
      const from = events.length;
      await adapter.compact(id);
      await adapter.cancel(id);
      const turn = await finishTurn(events, from);
      expect(turn.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'cancelled' });
      expect(turn.some((event) => event.type === 'context.compacted')).toBe(false);
    });
  },
);
