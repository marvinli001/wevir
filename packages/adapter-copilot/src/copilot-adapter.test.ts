import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { CopilotAdapter } from './copilot-adapter.js';
import {
  EventCollector,
  fakeCopilotAdapter,
  fakeCopilotEnv,
  readLog,
  tempRoot,
  text,
} from './test-fixtures/harness.js';

const temp = tempRoot('adapter');
const adapters: CopilotAdapter[] = [];
afterAll(() => temp.remove());
afterEach(async () => {
  await Promise.all(adapters.splice(0).map((adapter) => adapter.dispose()));
});
let seq = 0;
function setup(extra: Record<string, string> = {}) {
  const dir = temp.dir(`case-${++seq}`);
  const log = join(dir, 'messages.ndjson');
  const env = fakeCopilotEnv({
    FAKE_COPILOT_LOG: log,
    FAKE_COPILOT_STORE: join(dir, 'store'),
    FAKE_COPILOT_SIGNED_IN: '1',
    COPILOT_HOME: join(dir, 'copilot-home'),
    ...extra,
  });
  const adapter = fakeCopilotAdapter(join(dir, 'home'), env);
  adapters.push(adapter);
  return {
    adapter,
    env,
    log,
    dir,
    config: { cwd: temp.dir(`ws-${seq}`), providerId: 'copilot', modelId: 'fixture-model-a' },
  };
}
const configCalls = (log: string) =>
  readLog(log)
    .filter((message) => message.method === 'session/set_config_option')
    .map((message) => [message.params.configId, message.params.value]);

describe('Copilot：添加的账号', () => {
  it('用首个账号那里下载的 copilot（设置里的下载装在 engines/copilot/runtime）', async () => {
    const dir = temp.dir(`case-${++seq}`);
    const home = join(dir, 'home');
    const runtime = join(home, 'engines', 'copilot', 'runtime');
    const executable = join(
      runtime,
      'versions',
      '1.0.105',
      process.platform === 'win32' ? 'copilot.exe' : 'copilot',
    );
    mkdirSync(join(runtime, 'versions', '1.0.105'), { recursive: true });
    writeFileSync(executable, '', { mode: 0o755 }); // 只看它有没有被找到，不运行
    writeFileSync(join(runtime, 'active.json'), JSON.stringify({ version: '1.0.105' }));
    const managed: (string | undefined)[] = [];
    const env = fakeCopilotEnv();
    const adapter = new CopilotAdapter({
      home,
      env,
      account: {
        workDir: join(dir, 'accounts', 'copilot-a', 'work'),
        copilotHome: join(dir, 'copilot-a'),
        ghConfigDir: join(dir, 'gh-a'),
      },
      accounts: {
        findExecutable: (_custom, path) => {
          managed.push(path);
          return env.WEVIR_COPILOT_BIN as string;
        },
        probeSession: async () => ({ signedIn: false }) as never,
      },
    });
    adapters.push(adapter);
    await adapter.accounts.read('copilot');
    expect(managed).toContain(executable);
  });
});

describe('Copilot ACP', () => {
  it('构造不启动；`copilot --acp` 的文本、思考、工具复用通用映射；模型按类别找到选项再设', async () => {
    const { adapter, config, log } = setup();
    expect(adapter.process.state).toBe('stopped');
    const session = await adapter.createSession(config);
    expect(session).toMatchObject({ engineVersion: '1.0.103', modelId: 'fixture-model-a' });
    expect(configCalls(log)).toEqual([['fixture-model-option', 'fixture-model-a']]);
    const initialize = readLog(log).find(
      (message) => message.method === 'initialize' && message.params.clientInfo?.name === 'wevir',
    );
    expect(initialize?.params.clientCapabilities).toEqual({
      session: { compaction: {}, tokenUsage: {} },
      elicitation: { form: {}, url: {} },
      _meta: {
        'github.com/copilot': {
          events: [
            'assistant.usage',
            'session.compaction_start',
            'session.compaction_complete',
            'session.truncation',
            'assistant.turn_start',
            'assistant.idle',
            'tool.execution_start',
          ],
        },
      },
    });
    const events = new EventCollector(adapter.subscribe(session.engineSessionId));
    await adapter.send(session.engineSessionId, text('tool'));
    const turn = await events.turn();
    expect(turn.find((event) => event.type === 'assistant.thought')).toMatchObject({
      text: 'Thinking about the fixture.',
    });
    expect(turn.find((event) => event.type === 'assistant.message')).toMatchObject({
      text: 'echo: tool',
    });
    expect(turn.find((event) => event.type === 'tool.started')).toMatchObject({
      display: { kind: 'read', paths: ['fixture.txt'] },
    });
    expect(turn.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'completed' });
    expect(readLog(log).some((message) => message.method === 'authenticate')).toBe(false);
  });

  it('后台 shell 挂着 session/prompt：本回合 turn_start 之后的 assistant.idle 结束回合；迟到的失败结果不碰下一个回合', async () => {
    const { adapter, config } = setup();
    const { engineSessionId: id } = await adapter.createSession(config);
    const events = new EventCollector(adapter.subscribe(id));
    await adapter.send(id, text('async-shell'));
    const first = await events.turn();
    expect(first.find((event) => event.type === 'assistant.message')).toMatchObject({
      text: 'echo: async-shell',
    });
    expect(first.at(-1)).toMatchObject({
      type: 'turn.settled',
      outcome: 'completed',
      stopReason: 'end_turn',
    });
    const from = events.events.length;
    await adapter.send(id, text('second'));
    const second = await events.turn(from);
    expect(second.find((event) => event.type === 'assistant.message')).toMatchObject({
      text: 'echo: second',
    });
    expect(second.filter((event) => event.type.startsWith('turn.'))).toEqual([
      expect.objectContaining({ type: 'turn.settled', outcome: 'completed' }),
    ]);
    expect(events.events.filter((event) => event.type === 'turn.failed')).toEqual([]);
  });

  it('压缩上下文：原始会话事件的 compaction_start / 成功的 compaction_complete 报成 compacting / compacted；失败不报完成；截掉旧消息当作压缩', async () => {
    const { adapter, config } = setup();
    const { engineSessionId: id } = await adapter.createSession(config);
    const events = new EventCollector(adapter.subscribe(id));
    const compaction = async (prompt: string) => {
      const from = events.events.length;
      await adapter.send(id, text(prompt));
      return (await events.turn(from))
        .filter((event) => event.type.startsWith('context.'))
        .map((event) => event.type);
    };
    expect(await compaction('compact')).toEqual(['context.compacting', 'context.compacted']);
    expect(await compaction('compact:failed')).toEqual(['context.compacting']);
    expect(await compaction('compact:truncate')).toEqual([
      'context.compacting',
      'context.compacted',
    ]);
    expect(await compaction('plain')).toEqual([]);
  });

  it('session/new 报的当前模型已是选定的也照写一次（它报的是内置默认值）', async () => {
    const { adapter, config, log } = setup({ FAKE_COPILOT_NEW_MODEL: 'fixture-model-a' });
    await adapter.createSession(config);
    expect(configCalls(log)).toEqual([['fixture-model-option', 'fixture-model-a']]);
  });

  it('默认模型不发给 CLI，沿用 Copilot 当前的', async () => {
    const { adapter, config, log } = setup();
    await adapter.createSession({ ...config, modelId: 'copilot-default' });
    expect(configCalls(log)).toEqual([]);
  });

  it('MCP 服务的表单（elicitation/create）是提问，回答交回引擎', async () => {
    const { adapter, config } = setup();
    const { engineSessionId: id } = await adapter.createSession(config);
    const events = new EventCollector(adapter.subscribe(id));
    await adapter.send(id, text('elicitation-form'));
    const { event } = await events.waitFor((event) => event.type === 'question.requested');
    if (event.type !== 'question.requested') throw new Error('missing question');
    expect(event.questions).toMatchObject([{ id: 'title', header: 'Title' }]);
    await adapter.respondToQuestion(id, event.requestId, { title: ['Broken login'] });
    expect((await events.turn()).find((event) => event.type === 'assistant.message')).toMatchObject(
      { text: JSON.stringify({ action: 'accept', content: { title: 'Broken login' } }) },
    );
  });

  it('MCP 调用与 glob 搜索按 tool.execution_start 的真实身份展示，不当成读文件', async () => {
    const { adapter, config } = setup();
    const { engineSessionId: id } = await adapter.createSession(config);
    const events = new EventCollector(adapter.subscribe(id));
    await adapter.send(id, text('tool-identity'));
    const turn = await events.turn();
    const started = turn.filter((event) => event.type === 'tool.started');
    expect(started.find((event) => event.toolCallId === 'mcp-call')).toMatchObject({
      display: { kind: 'unknown', mcpServer: 'demo-library', summary: 'demo-library/search_books' },
    });
    expect(started.find((event) => event.toolCallId === 'glob-call')).toMatchObject({
      display: { kind: 'search', query: '*.ts', summary: '*.ts' },
    });
    expect(turn.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'completed' });
  });

  it('请求批准：选项原样交出，拒绝和取消不会变成批准', async () => {
    const { adapter, config } = setup();
    const { engineSessionId: id } = await adapter.createSession(config);
    const events = new EventCollector(adapter.subscribe(id));
    await adapter.send(id, text('approval'));
    const { event } = await events.waitFor((event) => event.type === 'approval.requested');
    if (event.type !== 'approval.requested') throw new Error('missing approval');
    expect(event.options.map((option) => option.optionId)).toEqual([
      'allow_once',
      'allow_always',
      'reject_once',
    ]);
    // ACP 的 `selected` 回复只有 optionId：不标 acceptsMessage，Host 把拒绝附言改作待发消息（0.144.0）。
    expect(event.options.some((option) => option.acceptsMessage === true)).toBe(false);
    await adapter.respondToApproval(id, event.requestId, { optionId: 'reject_once' });
    expect((await events.turn()).find((event) => event.type === 'tool.finished')).toMatchObject({
      status: 'failed',
      output: 'Permission denied',
    });
    const from = events.events.length;
    await adapter.send(id, text('approval'));
    await events.waitFor((event) => event.type === 'approval.requested', from);
    await adapter.cancel(id);
    expect((await events.turn(from)).at(-1)).toMatchObject({
      type: 'turn.settled',
      outcome: 'cancelled',
    });
  });

  it('完全访问：Wevir 替用户选“允许一次”，不发审批；换回请求批准从下一条消息起生效', async () => {
    const permissions = join(temp.dir(`perm-${seq + 1}`), 'permissions.ndjson');
    const { adapter, config, log } = setup({ FAKE_COPILOT_PERMISSION_LOG: permissions });
    const { engineSessionId: id } = await adapter.createSession({
      ...config,
      permissionMode: 'full_access',
    });
    const events = new EventCollector(adapter.subscribe(id));
    await adapter.send(id, text('approval'));
    const turn = await events.turn();
    expect(turn.some((event) => event.type === 'approval.requested')).toBe(false);
    expect(turn.find((event) => event.type === 'tool.finished')).toMatchObject({
      status: 'completed',
    });
    expect(readFileSync(permissions, 'utf8').trim()).toBe(
      JSON.stringify({ outcome: 'selected', optionId: 'allow_once' }),
    );

    await adapter.configureSession(id, {
      modelId: 'fixture-model-b',
      reasoningEffort: 'high',
      permissionMode: 'on_request',
    });
    const from = events.events.length;
    await adapter.send(id, text('approval'));
    const { event } = await events.waitFor((event) => event.type === 'approval.requested', from);
    if (event.type !== 'approval.requested') throw new Error('missing approval');
    await adapter.respondToApproval(id, event.requestId, { optionId: 'allow_once' });
    await events.turn(from);
    // 推理档位不交给 ACP。
    expect(configCalls(log)).toEqual([
      ['fixture-model-option', 'fixture-model-a'],
      ['fixture-model-option', 'fixture-model-b'],
    ]);
  });

  it('恢复用 session/load，丢掉它回放的历史；引擎里没有这个会话时报 session_lost', async () => {
    const { adapter, config, log, env, dir } = setup();
    const { engineSessionId: id } = await adapter.createSession(config);
    const first = new EventCollector(adapter.subscribe(id));
    await adapter.send(id, text('remember me'));
    await first.turn();
    await adapter.dispose();

    const next = fakeCopilotAdapter(join(dir, 'home'), env);
    adapters.push(next);
    const resumed = await next.resumeSession(id, config);
    expect(resumed.engineSessionId).toBe(id);
    const events = new EventCollector(next.subscribe(id));
    await next.send(id, text('again'));
    const turn = await events.turn();
    expect(turn.filter((event) => event.type === 'engine.raw')).toEqual([]);
    expect(
      turn.filter((event) => event.type === 'assistant.message').map((event) => event.text),
    ).toEqual(['echo: again']);
    const methods = readLog(log).map((message) => message.method);
    expect(methods).toContain('session/load');
    expect(methods).not.toContain('session/resume');

    await expect(next.resumeSession('missing-session', config)).rejects.toMatchObject({
      code: 'session_lost',
    });
  });

  it('回合中发现没登录：回合失败归 missing_credentials，账号改成未登录，不自己 authenticate', async () => {
    const home = join(temp.dir(`auth-${seq + 1}`), 'copilot-home');
    mkdirSync(home, { recursive: true });
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({ lastLoggedInUser: { host: 'https://github.com', login: 'octocat' } }),
    );
    const { adapter, config, log } = setup({ FAKE_COPILOT_SIGNED_IN: '0', COPILOT_HOME: home });
    const { engineSessionId: id } = await adapter.createSession(config);
    expect((await adapter.accounts.read('copilot')).email).toBe('octocat');
    // 建会话后在别处登出（假 CLI 的登录状态在 config.json）。
    writeFileSync(join(home, 'config.json'), '{}');
    const events = new EventCollector(adapter.subscribe(id));
    await adapter.send(id, text('hello'));
    expect((await events.turn()).at(-1)).toMatchObject({
      type: 'turn.failed',
      category: 'missing_credentials',
    });
    expect((await adapter.accounts.read('copilot')).status).toBe('signed_out');
    expect(readLog(log).some((message) => message.method === 'authenticate')).toBe(false);
    await expect(adapter.createSession(config)).rejects.toMatchObject({
      code: 'missing_credentials',
    });
  });

  it('额度用完归 provider，其余 unknown', async () => {
    const { adapter, config } = setup();
    const { engineSessionId: id } = await adapter.createSession(config);
    const events = new EventCollector(adapter.subscribe(id));
    await adapter.send(id, text('error:provider'));
    expect((await events.turn()).at(-1)).toMatchObject({
      type: 'turn.failed',
      category: 'provider',
      message: 'You have exceeded your premium request allowance',
      usageLimit: {},
    });
    const from = events.events.length;
    await adapter.send(id, text('error:unknown'));
    expect((await events.turn(from)).at(-1)).toMatchObject({
      type: 'turn.failed',
      category: 'unknown',
    });
  });

  it.each(['success', 'error'])('额度失败前重读一次配额：%s', async (quota) => {
    const { adapter, config, log } = setup({ FAKE_COPILOT_QUOTA: quota });
    const { engineSessionId: id } = await adapter.createSession(config);
    adapter.accounts.setRateLimits({ primary: { usedPercent: 20 } });
    const order: string[] = [];
    adapter.accounts.onChange((state) => {
      if (state.rateLimits?.primary?.usedPercent === 100) order.push('quota');
    });
    const original = adapter.subscribe(id);
    const events = new EventCollector(
      (async function* () {
        for await (const event of original) {
          if (event.type === 'turn.failed') order.push('failed');
          yield event;
        }
      })(),
    );
    await adapter.send(id, text('error:provider'));
    expect((await events.turn()).at(-1)).toMatchObject({ type: 'turn.failed', usageLimit: {} });
    expect(readLog(log).filter((entry) => entry.method === 'account.getQuota')).toHaveLength(1);
    expect(order).toEqual(quota === 'success' ? ['quota', 'failed'] : ['failed']);
    expect((await adapter.accounts.read('copilot')).rateLimits?.primary).toMatchObject(
      quota === 'success'
        ? { usedPercent: 100, resetsAt: '2030-01-01T00:00:00.000Z' }
        : { usedPercent: 20 },
    );
  });

  it('普通失败不刷新；释放会终止卡住的配额读取', async () => {
    const { adapter, config, log } = setup({ FAKE_COPILOT_QUOTA: 'hang' });
    const { engineSessionId: id } = await adapter.createSession(config);
    const refresh = vi.spyOn(adapter.accounts, 'refreshQuota');
    const events = new EventCollector(adapter.subscribe(id));
    await adapter.send(id, text('error:unknown'));
    await events.turn();
    expect(refresh).not.toHaveBeenCalled();
    const reading = adapter.accounts.refreshQuota();
    await expect
      .poll(() => readLog(log).some((entry) => entry.method === 'account.getQuota'))
      .toBe(true);
    await adapter.dispose();
    await reading;
  });

  it('会话丢了或锁住了：回合照常失败，等别的会话的回合结算后重启进程，恢复到新进程上再发消息就好', async () => {
    const { adapter, config } = setup();
    const { engineSessionId: a } = await adapter.createSession(config);
    const { engineSessionId: b } = await adapter.createSession(config);
    const eventsA = new EventCollector(adapter.subscribe(a));
    const eventsB = new EventCollector(adapter.subscribe(b));
    // 账号检测另起的 copilot 也写同一份日志：数适配器自己的进程就绪了几次。
    let started = 1;
    adapter.process.on('ready', () => {
      started += 1;
    });
    const initializes = () => started;

    // 普通的失败不换进程。
    await adapter.send(a, text('error:unknown'));
    await eventsA.turn();
    await adapter.send(b, text('hang'));
    await eventsB.waitFor((event) => event.type === 'assistant.delta');
    await adapter.send(a, text('error:lost'));
    const from = eventsA.events.length;
    expect((await eventsA.turn(from)).at(-1)).toMatchObject({ type: 'turn.failed' });
    // B 的回合还在：不重启。
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(eventsA.ended).toBe(false);
    expect(initializes()).toBe(1);

    await adapter.cancel(b);
    await eventsA.waitFor((event) => event.type === 'engine.exited', from);
    await eventsB.waitFor((event) => event.type === 'engine.exited');
    expect(eventsB.events.findLast((event) => event.type === 'turn.settled')).toMatchObject({
      outcome: 'cancelled',
    });

    await adapter.resumeSession(a, config);
    const resumed = new EventCollector(adapter.subscribe(a));
    await adapter.send(a, text('again'));
    expect((await resumed.turn()).at(-1)).toMatchObject({ type: 'turn.settled' });
    expect(initializes()).toBe(2);

    // 1.0.105 把锁住的原因放在 message 里：同样换进程。
    await adapter.send(a, text('error:locked'));
    await resumed.waitFor((event) => event.type === 'engine.exited');
    await adapter.resumeSession(a, config);
    expect(initializes()).toBe(3);
  });

  it('引擎声明了 mcpCapabilities.http 时应用级工具直接给 HTTP 形式，没声明时经 stdio 桥', async () => {
    const appTools = { url: 'http://127.0.0.1:4100/mcp', token: 'session-token' };
    const mcpServers = async (extra: Record<string, string>) => {
      const dir = temp.dir(`case-${++seq}`);
      const log = join(dir, 'messages.ndjson');
      const bridge = { script: join(dir, 'mcp', 'wevir-app-tools.mjs'), node: '/usr/bin/node' };
      const adapter = fakeCopilotAdapter(
        join(dir, 'home'),
        fakeCopilotEnv({ FAKE_COPILOT_LOG: log, FAKE_COPILOT_SIGNED_IN: '1', ...extra }),
        [],
        { appToolsBridge: bridge },
      );
      adapters.push(adapter);
      const cwd = temp.dir(`ws-${seq}`);
      await adapter.createSession({
        cwd,
        providerId: 'copilot',
        modelId: 'fixture-model-a',
        appTools,
      });
      return readLog(log).find(
        (message) => message.method === 'session/new' && message.params.cwd === cwd,
      )?.params.mcpServers;
    };
    expect(await mcpServers({})).toEqual([
      {
        type: 'http',
        name: 'wevir',
        url: appTools.url,
        headers: [{ name: 'Authorization', value: 'Bearer session-token' }],
      },
    ]);
    expect(await mcpServers({ FAKE_COPILOT_NO_HTTP_MCP: '1' })).toEqual([
      expect.objectContaining({ name: 'wevir', command: '/usr/bin/node' }),
    ]);
  });

  it('回合里的 assistant.usage 带来每月的高级请求额度，无限的不列', async () => {
    const { adapter, config } = setup({ FAKE_COPILOT_USAGE: '1' });
    const { engineSessionId: id } = await adapter.createSession(config);
    const seen: unknown[] = [];
    adapter.accounts.onChange((state) => seen.push(state.rateLimits));
    const events = new EventCollector(adapter.subscribe(id));
    await adapter.send(id, text('hello'));
    await events.turn();
    const window = {
      usedPercent: 15,
      period: 'monthly',
      scope: 'Premium requests',
      resetsAt: '2026-11-01T00:00:00.000Z',
    };
    expect(seen.at(-1)).toEqual({ primary: window, windows: [window] });
    expect((await adapter.accounts.read('copilot')).rateLimits?.windows).toEqual([window]);
  });
});
