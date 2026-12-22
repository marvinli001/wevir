// 计划、回合失败的归类与会话标题（codex-event-mapping.md §6.1、§6.7、§4.4）：真实 codex-app-server + 网关 + mock 模型。

import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import type { ProviderConfig } from '@wevir/runtime-adapter';
import { historyToolServer } from '@wevir/runtime-adapter/history-tool';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CodexAdapter } from './codex-adapter.js';
import { PLAN_TOOL_CALL_PREFIX } from './mapping.js';
import {
  codexBinaryOrSkip,
  collectEvents,
  collectingLogger,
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

const binary = codexBinaryOrSkip('adapter-codex 计划、错误与标题');
const dirs = new TempDirs();
let mock: MockModel;
let script: MockScript = () => ({ text: ['?'] });
const adapters: CodexAdapter[] = [];

async function open(
  provider: Partial<ProviderConfig> = {},
  options: Partial<Parameters<typeof newAdapter>[0]> = {},
) {
  const { home, workspace } = dirs.make('turn');
  const logger = collectingLogger();
  const adapter = newAdapter({
    home,
    providers: [{ ...mockProvider(mock), ...provider }],
    logger,
    ...options,
  });
  adapters.push(adapter);
  const { engineSessionId } = await adapter.createSession({
    cwd: workspace,
    providerId: 'mock',
    modelId: MOCK_MODEL,
  });
  return { adapter, id: engineSessionId, events: collectEvents(adapter, engineSessionId), logger };
}

const TITLE_REQUEST = {
  instructions: '你为 Wevir 的会话起标题。只输出 JSON。',
  input: '<user_prompt>\n修一下登录的 500 错误\n</user_prompt>',
  outputSchema: {
    type: 'object',
    properties: { title: { type: 'string' }, description: { type: 'string' } },
    required: ['title', 'description'],
    additionalProperties: false,
  },
};
const TITLE_JSON = '{"title": "排查登录 500 错误", "description": "登录接口返回 500"}';

/** app-server 直接起的、命令行里带 `marker` 的子进程个数（ps，Windows 上不跑）。 */
function childProcesses(parent: number | undefined, marker: string): number {
  if (parent === undefined) return 0;
  return execFileSync('ps', ['-A', '-o', 'ppid=,command='], { encoding: 'utf8' })
    .split('\n')
    .filter((line) => {
      const [ppid, ...command] = line.trim().split(/\s+/);
      return Number(ppid) === parent && command.join(' ').includes(marker);
    }).length;
}

describe.skipIf(binary === undefined)(
  'CodexAdapter 计划、错误与标题（真实 codex-app-server）',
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

    it.skipIf(process.platform === 'win32')(
      '流式文本和命令执行中重新订阅，回放补齐中间内容且工具只出现一次',
      async () => {
        const snapshots: string[] = [];
        const { adapter, id, events } = await open(
          {},
          {
            onRawNotification(method, params) {
              if (method !== 'item/started') return;
              const { item } = params as {
                item: { type: string; text?: string; aggregatedOutput?: string };
              };
              if (item.text || item.aggregatedOutput) snapshots.push(item.type);
            },
          },
        );
        script = (view) =>
          view.toolOutputs.length === 0
            ? {
                toolCalls: [
                  {
                    kind: 'function',
                    name: 'exec_command',
                    args: { cmd: 'echo one; sleep 0.3; echo two; sleep 1; echo three' },
                  },
                ],
              }
            : { text: ['甲', '乙', '丙', '丁'], delayMs: 350 };
        await adapter.send(id, { content: [{ type: 'text', text: 'resume stream' }] });
        const rejoin = async () => {
          await adapter.process.request('thread/unsubscribe', { threadId: id });
          await new Promise((resolve) => setTimeout(resolve, 550));
          await adapter.process.request('thread/resume', { threadId: id, excludeTurns: true });
        };
        await waitForEvent(events, ofType('tool.updated'), '命令输出');
        await rejoin();
        await waitForEvent(events, ofType('assistant.delta'), '文本增量');
        await rejoin();
        const turn = await finishTurn(events, 0);
        expect(snapshots).toEqual(['commandExecution', 'agentMessage']);
        expect(
          turn
            .filter(ofType('assistant.delta'))
            .map((e) => e.text)
            .join(''),
        ).toBe('甲乙丙丁');
        expect(turn.filter(ofType('assistant.message'))).toMatchObject([{ text: '甲乙丙丁' }]);
        expect(turn.filter(ofType('tool.started'))).toHaveLength(1);
        expect(turn.filter(ofType('tool.finished'))).toMatchObject([
          { output: 'one\ntwo\nthree\n' },
        ]);
      },
    );

    it('计划：update_plan → todo.updated，toolCallId 是 plan:<回合 ID>，状态换成 in_progress', async () => {
      const { adapter, id, events } = await open();
      script = (view) =>
        view.toolOutputs.length > 0
          ? { text: ['好的。'] }
          : {
              toolCalls: [
                {
                  kind: 'function',
                  name: 'update_plan',
                  args: {
                    plan: [
                      { step: '读代码', status: 'completed' },
                      { step: '改', status: 'in_progress' },
                      { step: '测', status: 'pending' },
                    ],
                  },
                },
              ],
            };
      const turn = await runTurn(adapter, id, '做个计划', events);
      const todo = turn.find(ofType('todo.updated'));
      expect(todo?.toolCallId.startsWith(PLAN_TOOL_CALL_PREFIX)).toBe(true);
      expect(todo?.items).toEqual([
        { content: '读代码', status: 'completed' },
        { content: '改', status: 'in_progress' },
        { content: '测', status: 'pending' },
      ]);
      expect(turn.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'completed' });
    });

    it('回合失败的归类：没有 Key → missing_credentials；上游 401 → provider（code 401）；上游 400 → provider', async () => {
      let { adapter, id, events } = await open({ apiKey: undefined });
      let turn = await runTurn(adapter, id, 'hi', events);
      expect(turn.at(-1)).toMatchObject({
        type: 'turn.failed',
        category: 'missing_credentials',
        code: 401,
      });

      ({ adapter, id, events } = await open());
      script = () => ({ httpError: { status: 401, message: 'bad key' } });
      turn = await runTurn(adapter, id, 'hi', events);
      expect(turn.at(-1)).toMatchObject({ type: 'turn.failed', category: 'provider', code: 401 });
      expect((turn.at(-1) as { message: string }).message).toContain('bad key');

      script = () => ({ httpError: { status: 400, message: 'bad request' } });
      turn = await runTurn(adapter, id, 'hi', events);
      expect(turn.at(-1)).toMatchObject({ type: 'turn.failed', category: 'provider' });
    });

    it('上游 HTTP 413 的状态码随失败事件交给 Host', async () => {
      const { adapter, id, events } = await open();
      script = () => ({ httpError: { status: 413, message: '<html>Proxy Error</html>' } });
      const turn = await runTurn(adapter, id, 'hi', events);
      expect(turn.at(-1)).toMatchObject({
        type: 'turn.failed',
        category: 'provider',
        code: 413,
      });
    });

    it('向用户提问（0.10.0）：request_user_input → question.requested，回答回到模型，回合接着做', async () => {
      const { adapter, id, events } = await open();
      script = (view) =>
        view.toolOutputs.length === 0
          ? {
              toolCalls: [
                {
                  kind: 'function',
                  name: 'request_user_input',
                  args: {
                    questions: [
                      {
                        id: 'scope',
                        header: 'Scope',
                        question: 'How far should this go?',
                        options: [
                          { label: 'UI only', description: 'Just the interface' },
                          { label: 'Full stack', description: 'Protocol and UI' },
                        ],
                      },
                    ],
                  },
                },
              ],
            }
          : { text: [`got ${view.toolOutputs[0]}`] };
      const from = events.length;
      await adapter.send(id, { content: [{ type: 'text', text: 'ask me' }] });
      const asked = await waitForEvent(events, ofType('question.requested'), '提问', from);
      expect(asked.questions).toEqual([
        {
          id: 'scope',
          header: 'Scope',
          question: 'How far should this go?',
          options: [
            { label: 'UI only', description: 'Just the interface' },
            { label: 'Full stack', description: 'Protocol and UI' },
          ],
          allowOther: true,
        },
      ]);
      await adapter.respondToQuestion(id, asked.requestId, { scope: ['Full stack'] });
      const turn = await finishTurn(events, from);
      expect(turn.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'completed' });
      expect(JSON.stringify(mock.requests.at(-1)?.body.input)).toContain('Full stack');
      // suppress_unstable_features_warning：开了开发中的功能也没有 warning 通知。
      expect(
        events.filter((event) => event.type === 'engine.raw' && event.method === 'warning'),
      ).toEqual([]);
    });

    it('会话中换模型与推理档位（0.9.0）：之后的请求用新模型与新档位', async () => {
      const { adapter, id, events } = await open({
        models: [
          { id: MOCK_MODEL, contextWindow: 128_000, reasoningEfforts: ['low', 'high'] },
          { id: 'mock-large', contextWindow: 256_000, reasoningEfforts: ['low', 'high'] },
        ],
      });
      script = () => ({ text: ['ok'] });
      await runTurn(adapter, id, 'one', events);
      expect(mock.requests.at(-1)?.body).toMatchObject({ model: MOCK_MODEL });
      await adapter.configureSession(id, { modelId: 'mock-large', reasoningEffort: 'high' });
      const turn = await runTurn(adapter, id, 'two', events);
      expect(turn.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'completed' });
      expect(mock.requests.at(-1)?.body).toMatchObject({
        model: 'mock-large',
        reasoning: { effort: 'high' },
      });
    });

    it('标题（经网关）：一次不带工具的请求，说明在 instructions，推理档位取最低，返回模型的文本', async () => {
      const { adapter, id } = await open({
        models: [
          { id: MOCK_MODEL, contextWindow: 128_000, reasoningEfforts: ['high', 'low', 'medium'] },
        ],
      });
      script = () => ({ text: [TITLE_JSON.slice(0, 10), TITLE_JSON.slice(10)] });
      const before = mock.requests.length;
      const output = await adapter.generateTitle(id, TITLE_REQUEST);
      expect(output).toBe(TITLE_JSON);
      expect(mock.requests).toHaveLength(before + 1);
      const body = mock.requests.at(-1)?.body;
      expect(body).toMatchObject({
        model: MOCK_MODEL,
        instructions: TITLE_REQUEST.instructions,
        reasoning: { effort: 'low' },
        stream: true,
      });
      expect(body?.tools ?? []).toEqual([]);
      expect(JSON.stringify(body?.input)).toContain('修一下登录的 500 错误');
    });

    it('释放适配器时中止在途标题请求，不把最后的用量回调当成未知会话', async () => {
      let entered!: () => void;
      const requested = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const { adapter, id, logger } = await open(
        {},
        {
          gateway: {
            fetch: async (_input, init) => {
              entered();
              return new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
                  once: true,
                });
              });
            },
          },
        },
      );
      const title = expect(adapter.generateTitle(id, TITLE_REQUEST)).rejects.toMatchObject({
        code: 'engine_unavailable',
      });
      await requested;
      await adapter.dispose();
      await title;
      expect(logger.warnings).toEqual([]);
    });

    it('标题（临时 thread）：ephemeral thread、只读、带 outputSchema，取最终的助手消息；不影响会话', async () => {
      const { adapter, id, events, logger } = await open({}, { titleVia: 'thread' });
      script = () => ({ text: [TITLE_JSON] });
      const output = await adapter.generateTitle(id, TITLE_REQUEST);
      expect(output).toBe(TITLE_JSON);
      const body = mock.requests.at(-1)?.body as Record<string, unknown>;
      expect(JSON.stringify(body.text)).toContain('"json_schema"');
      expect(JSON.stringify(body.input)).toContain('修一下登录的 500 错误');
      // 临时 thread 的通知不进会话，也不当成不认识的 thread 告警。
      expect(events).toEqual([]);
      expect(logger.warnings.filter((w) => w.includes('没有挂着的 thread'))).toEqual([]);
      script = () => ({ text: ['你好'] });
      const turn = await runTurn(adapter, id, 'hi', events);
      expect(turn.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'completed' });
    });

    it.skipIf(process.platform === 'win32')(
      '标题的临时 thread 不起 MCP 服务；空闲的 thread 没有后台进程',
      async () => {
        const { root } = dirs.make('title-mcp');
        const historyTool = historyToolServer(join(root, 'mcp'), join(root, 'history'));
        const { adapter, id } = await open({}, { titleVia: 'thread', historyTool });
        const pid = adapter.process.pid;
        await vi.waitFor(() => expect(childProcesses(pid, 'wevir-history.mjs')).toBe(1), {
          timeout: 15_000,
        });
        script = () => ({ text: [TITLE_JSON] });
        expect(await adapter.generateTitle(id, TITLE_REQUEST)).toBe(TITLE_JSON);
        await new Promise((resolve) => setTimeout(resolve, 1000));
        expect(childProcesses(pid, 'wevir-history.mjs')).toBe(1);
        expect(await adapter.holdsIdleWork(id)).toBe(false);
      },
    );

    it('生成过标题后删掉全局连接器：还没卸载的临时 thread 不让 MCP 重载失败', async () => {
      const { home, workspace } = dirs.make('title-remove-connector');
      const adapter = newAdapter({ home, providers: [mockProvider(mock)], titleVia: 'thread' });
      adapters.push(adapter);
      let connectors = [
        {
          name: 'stale-mcp',
          enabled: true,
          config: { transport: 'stdio' as const, command: process.execPath, args: ['-e', ''] },
        },
      ];
      adapter.bindPlugins({
        read: async () => ({ skillsRoot: workspace, skills: [], connectors }),
        changed: () => {},
      });
      const base = { cwd: workspace, providerId: 'mock', modelId: MOCK_MODEL };
      const { engineSessionId } = await adapter.createSession(base);
      script = () => ({ text: [TITLE_JSON] });
      expect(await adapter.generateTitle(engineSessionId, TITLE_REQUEST)).toBe(TITLE_JSON);
      connectors = [];
      await adapter.reloadPlugins();
      await adapter.createSession(base);
    });
  },
);
