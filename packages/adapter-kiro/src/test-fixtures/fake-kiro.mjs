#!/usr/bin/env node
// 合成的 Kiro CLI：不登录、不联网、不运行工具。形状依据官方 ACP 文档和 Kiro 的配置通知，非真实账号录音。
import { spawn } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const env = process.env;
const args = process.argv.slice(2);
const clientAuth = args.includes('--auth-method=client');
if (env.FAKE_KIRO_ARGV_LOG) {
  appendFileSync(
    env.FAKE_KIRO_ARGV_LOG,
    `${JSON.stringify({ args, autoUpdate: env.KIRO_NO_AUTO_UPDATE ?? null, mise: env.MISE_OFFLINE ?? null, apiKey: env.KIRO_API_KEY ? 'set' : null })}\n`,
  );
}
function readState() {
  try {
    return JSON.parse(readFileSync(env.FAKE_KIRO_STATE, 'utf8'));
  } catch {
    return undefined;
  }
}
function writeState(state) {
  mkdirSync(dirname(env.FAKE_KIRO_STATE), { recursive: true });
  writeFileSync(env.FAKE_KIRO_STATE, JSON.stringify(state));
}
const signedIn = () =>
  env.FAKE_KIRO_SIGNED_IN === '1' || Boolean(env.KIRO_API_KEY) || readState() !== undefined;

if (args[0] === '--version' || args[0] === '-V') {
  process.stdout.write(`kiro-cli ${env.FAKE_KIRO_VERSION ?? '2.36.0'}\n`);
  process.exit(Number(env.FAKE_KIRO_VERSION_EXIT ?? 0));
}
if (args[0] === 'whoami') {
  if (!args.includes('json')) process.exit(2);
  const state = readState();
  const account = state ?? (signedIn() ? { accountType: 'ApiKey' } : null);
  process.stdout.write(`${JSON.stringify({ account })}\n`);
  process.exit(0);
}
if (args[0] === 'chat' && args.includes('--list-models')) {
  if (!signedIn()) process.exit(3);
  process.stdout.write(
    env.FAKE_KIRO_MODEL_LIST ??
      JSON.stringify({
        default_model: 'auto',
        models: [
          { model_id: 'auto', model_name: 'Auto' },
          { model_id: 'fixture-model-a', model_name: 'Fixture A' },
          { model_id: 'fixture-model-b', model_name: 'Fixture B' },
        ],
      }),
  );
  process.exit(Number(env.FAKE_KIRO_MODEL_LIST_EXIT ?? 0));
}
if (args[0] === 'logout') {
  if (env.KIRO_API_KEY) {
    process.stderr.write('Already authenticated via KIRO_API_KEY. To logout unset KIRO_API_KEY\n');
    process.exit(1);
  }
  if (env.FAKE_KIRO_STATE) rmSync(env.FAKE_KIRO_STATE, { force: true });
  process.stdout.write('You are now logged out\nRun kiro-cli login to log back in to Kiro\n');
  process.exit(0);
}
if (args[0] === 'login') {
  if (!args.includes('--use-device-flow')) process.exit(2);
  // 与 2.36.0 的 `kiro-cli login --use-device-flow` 打印的相同（后面跟着画进度条的控制序列）。
  process.stdout.write(
    '\nConfirm the following code in the browser\nCode: FAKE-1234\n\nOpen this URL: https://view.awsapps.com/start/#/device?user_code=FAKE-1234\n\u001b[?25l\r▀▁ Logging in...',
  );
  if (env.FAKE_KIRO_AUTH_FAIL === '1') {
    setTimeout(() => {
      process.stderr.write('\nerror: Device authorization expired\n');
      process.exit(1);
    }, 50);
  } else {
    const timer = setInterval(() => {
      if (!env.FAKE_KIRO_AUTH_DONE || !existsSync(env.FAKE_KIRO_AUTH_DONE)) return;
      clearInterval(timer);
      const social = args[args.indexOf('--social') + 1];
      writeState({
        accountType: args.includes('--social') ? 'Social' : 'BuilderId',
        ...(args.includes('--social') && { provider: social }),
        email: env.FAKE_KIRO_EMAIL ?? 'me@example.com',
      });
      process.stdout.write('\nLogged in successfully\n');
      process.exit(0);
    }, 25);
  }
} else if (args[0] === 'acp') {
  if (args.includes('--agent-engine=v3') && env.FAKE_KIRO_V3_UNSUPPORTED === '1') {
    process.stderr.write('V3 is currently not supported on this system\n');
    process.exit(1);
  }
  if (clientAuth ? env.KIRO_API_KEY || !args.includes('--agent-engine=v3') : !signedIn()) {
    process.stderr.write(
      'Not logged in. Set the KIRO_API_KEY environment variable or run `kiro-cli login` first.\n',
    );
    process.exit(1);
  }
  serve();
} else {
  process.exit(2);
}

function serve() {
  const v3 = args.includes('--agent-engine=v3');
  const extensions = v3 && env.FAKE_KIRO_V3_EXTENSIONS !== '0';
  if (process.platform === 'win32') {
    const launcher = process.ppid;
    setInterval(() => {
      try {
        process.kill(launcher, 0);
      } catch {
        process.exit(0);
      }
    }, 100).unref();
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const samples = readFileSync(join(here, 'acp.ndjson'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const sample = (name) => structuredClone(samples.find((entry) => entry.name === name).value);
  const send = (message) =>
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const update = (sessionId, value) =>
    send({ method: 'session/update', params: { sessionId, update: value } });
  const info = (sessionId, kind, fields = {}) =>
    update(sessionId, {
      sessionUpdate: 'session_info_update',
      _meta: { kiro: { kind, ...fields } },
    });
  const sessions = new Map();
  const pending = new Map();
  let nextRequest = 1000;

  function request(method, params) {
    const id = ++nextRequest;
    send({ id, method, params });
    return new Promise((resolve) => pending.set(id, resolve));
  }
  async function checkToken() {
    const { result } = await request('_kiro/auth/getAccessToken', {});
    return (
      result?.accessToken === `fixture-${env.FAKE_KIRO_ACCOUNT}` &&
      result.provider === env.FAKE_KIRO_PROVIDER &&
      result.profileArn &&
      Date.parse(result.expiresAt) > Date.now() &&
      Object.keys(result).length === 4
    );
  }
  function persist(id, state) {
    if (!env.FAKE_KIRO_STORE) return;
    mkdirSync(env.FAKE_KIRO_STORE, { recursive: true });
    writeFileSync(
      join(env.FAKE_KIRO_STORE, `${id}.json`),
      JSON.stringify({
        cwd: state.cwd,
        model: state.model,
        history: state.history,
        ...(v3 && { v3, mode: state.mode, effort: state.effort, turns: state.turns }),
      }),
    );
  }
  function restore(id) {
    if (!env.FAKE_KIRO_STORE) return undefined;
    const file = join(env.FAKE_KIRO_STORE, `${id}.json`);
    if (!existsSync(file)) return undefined;
    const state = JSON.parse(readFileSync(file, 'utf8'));
    if (Boolean(state.v3) !== v3) return undefined;
    return v3 ? { ...state, modelAdvertised: true, autopilot: 'on' } : state;
  }
  function models(state) {
    const value = sample('models');
    value.currentModelId = state.model;
    return value;
  }
  function options(state) {
    const select = (id, currentValue, values, category) => ({
      id,
      name: id,
      type: 'select',
      currentValue,
      ...(category && { category }),
      options: values.map((value) => ({ value, name: value })),
    });
    return [
      select('mode', state.mode, ['vibe', 'custom', 'fixture-custom', 'plan'], 'mode'),
      select('autopilot', state.autopilot, ['off', 'on']),
      ...(state.modelAdvertised
        ? [
            select(
              'model',
              state.model,
              sample('models').availableModels.map((model) => model.modelId),
              'model',
            ),
            select('effortLevel', state.effort, ['medium', 'high', 'max']),
          ]
        : []),
    ];
  }
  const sessionChoices = (state) =>
    v3 ? { configOptions: options(state) } : { models: models(state), modes: sample('modes') };
  function newSession(cwd, original) {
    const sessionId = `kiro-fake-${process.pid}-${sessions.size + 1}-${nextRequest++}`;
    const state = {
      cwd,
      model: 'auto',
      history: [...(original?.history ?? [])],
      ...(v3 && {
        mode: original?.mode ?? 'custom',
        autopilot: 'on',
        effort: 'medium',
        turns: [...(original?.turns ?? [])],
      }),
    };
    sessions.set(sessionId, state);
    persist(sessionId, state);
    if (env.FAKE_KIRO_SESSION_LOG)
      appendFileSync(env.FAKE_KIRO_SESSION_LOG, `${JSON.stringify({ new: sessionId })}\n`);
    return { sessionId, ...sessionChoices(state) };
  }
  const publishConfig = (sessionId, state) =>
    update(sessionId, { sessionUpdate: 'config_option_update', configOptions: options(state) });
  const handlers = {
    initialize: () => {
      const result = sample('initialize');
      result.agentInfo.version = env.FAKE_KIRO_VERSION ?? result.agentInfo.version;
      if (v3) result.protocolVersion = 2;
      if (extensions) {
        result.agentCapabilities.sessionCapabilities = {
          fork: { _meta: { kiro: { messageId: true } } },
        };
        result.agentCapabilities._meta = {
          kiro: { extensionMethods: ['_session/steer', '_kiro/session/compact'] },
        };
      }
      return result;
    },
    'session/new': ({ cwd }) => newSession(cwd),
    'session/resume': () => {
      throw { code: -32601, message: 'Method not found' };
    },
    'session/set_config_option': ({ sessionId, configId, value }) => {
      if (!v3) throw { code: -32601, message: 'Method not found' };
      const state = sessions.get(sessionId);
      if (!state) throw sample('notFound');
      const stale = sessionChoices(state);
      switch (configId) {
        case 'model': {
          state.model = value;
          state.effort = 'medium';
          state.modelAdvertised = false;
          const advertise = () => {
            state.modelAdvertised = true;
            publishConfig(sessionId, state);
          };
          if (env.FAKE_KIRO_V3_UPDATE_FIRST === '1') advertise();
          else setTimeout(advertise, 30);
          return stale;
        }
        case 'effortLevel':
          if (!state.modelAdvertised) throw { code: -32602, message: 'Effort unavailable' };
          state.effort = value;
          break;
        case 'mode':
          state.mode = value;
          state.model = 'auto';
          state.effort = 'medium';
          state.autopilot = 'on';
          break;
        case 'autopilot':
          state.autopilot = value;
          break;
        default:
          throw { code: -32602, message: 'Unknown configuration option' };
      }
      return sessionChoices(state);
    },
    'session/close': (params) => {
      if (env.FAKE_KIRO_SESSION_LOG)
        appendFileSync(
          env.FAKE_KIRO_SESSION_LOG,
          `${JSON.stringify({ closed: params.sessionId })}\n`,
        );
      return {};
    },
    'session/set_model': (params) => {
      if (v3) throw { code: -32601, message: 'Method not found' };
      const state = sessions.get(params.sessionId);
      if (!state) throw sample('notFound');
      if (!sample('models').availableModels.some((model) => model.modelId === params.modelId))
        throw { code: -32602, message: 'Invalid params', data: `Unknown model: ${params.modelId}` };
      state.model = params.modelId;
      persist(params.sessionId, state);
      return {};
    },
    '_session/steer': ({ sessionId, message }) => {
      if (!extensions) throw { code: -32601, message: 'Method not found' };
      const messageId = `native-steer-${++nextRequest}`;
      info(sessionId, 'steering_queued', { messageId });
      if (message === 'inject now') info(sessionId, 'steering_injected', { messageId });
      return { messageId, queued: true };
    },
    '_kiro/session/compact': ({ sessionId }) => {
      if (!extensions) throw { code: -32601, message: 'Method not found' };
      info(sessionId, 'summarization_completed', { summarization: { status: 'success' } });
      return { success: true };
    },
    'session/fork': ({ sessionId, cwd, _meta }) => {
      if (!extensions) throw { code: -32601, message: 'Method not found' };
      const state = sessions.get(sessionId);
      if (!state) throw sample('notFound');
      const boundary = _meta?.kiro?.messageId;
      const position =
        boundary === undefined ? state.turns.length : state.turns.indexOf(boundary) + 1;
      if (boundary !== undefined && position === 0)
        throw { code: -32602, message: 'Unknown fork boundary' };
      const fork = newSession(cwd, {
        ...state,
        history: state.history.slice(0, position),
        turns: state.turns.slice(0, position),
      });
      return env.FAKE_KIRO_V3_SPARSE_FORK === '1' ? { sessionId: fork.sessionId } : fork;
    },
  };

  async function load(id, params) {
    const state = sessions.get(params.sessionId) ?? restore(params.sessionId);
    if (!state) return send({ id, error: sample('notFound') });
    sessions.set(params.sessionId, state);
    for (const text of state.history) {
      update(params.sessionId, {
        sessionUpdate: 'user_message_chunk',
        content: { type: 'text', text },
      });
      update(params.sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: `echo: ${text}` },
      });
    }
    send({ id, result: sessionChoices(state) });
  }

  async function prompt(id, params) {
    const sessionId = params.sessionId;
    const state = sessions.get(sessionId);
    if (!state) return send({ id, error: sample('notFound') });
    let cancel;
    const cancelled = new Promise((resolve) => {
      cancel = () => resolve('cancelled');
    });
    state.cancel = cancel;
    state.acceptCancel = false;
    if (env.FAKE_KIRO_CLOUD_CONFIG_TOOL === '1') {
      update(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: `cloud-${id}`,
        title: 'Cloud config',
        status: 'in_progress',
        _meta: { kiro: { toolId: 'fetch_cloud_config' } },
      });
      update(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: `cloud-${id}`,
        status: 'completed',
      });
    }
    await new Promise((resolve) =>
      setTimeout(resolve, Number(env.FAKE_KIRO_PROMPT_START_DELAY_MS ?? 0)),
    );
    state.acceptCancel = true;
    const text = params.prompt?.find((part) => part.type === 'text')?.text ?? '';
    if (v3) {
      const messageId = `native-user-message-${id}`;
      state.turns.push(messageId);
      info(sessionId, 'user_message_id_assigned', { userMessageId: messageId });
      if (env.FAKE_KIRO_SESSION_LOG) {
        const { mode, model, autopilot, effort } = state;
        const entry = { prompt: { mode, model, autopilot, effort } };
        appendFileSync(env.FAKE_KIRO_SESSION_LOG, `${JSON.stringify(entry)}\n`);
      }
    }
    const emit = (name) => update(sessionId, sample(name));
    let stopReason = 'end_turn';
    try {
      if (text.startsWith('error:')) {
        const errors = {
          auth: { code: -32603, message: 'Not logged in. Run `kiro-cli login` first.' },
          provider: {
            code: -32603,
            message: 'MonthlyRequestCount: you have used all your credits',
          },
          unknown: { code: -32603, message: 'Unexpected failure' },
        };
        return send({ id, error: errors[text.slice(6)] });
      }
      if (text === 'stop-error') {
        // ACP v2 的回合失败：结果是 stopReason error 带 error，不是 JSON-RPC 错误。
        return send({
          id,
          result: {
            stopReason: 'error',
            error: {
              code: -32603,
              message:
                'Upstream failed: OPENAI_API_KEY=sk-fakefakefakefakefakefake1234 my_api_key=hunter2',
            },
          },
        });
      }
      if (text === 'crash') {
        // 留一个在同一进程组里的子进程（像工具起的浏览器），stderr 带像密钥的内容，然后退出。
        const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
          stdio: 'ignore',
        });
        if (env.FAKE_KIRO_CHILD_PID) writeFileSync(env.FAKE_KIRO_CHILD_PID, String(child.pid));
        process.stderr.write(
          'fatal: request failed\nAuthorization: Bearer short-tok\nkiro_api_key=abc123 password: "p a s s"\n',
        );
        setTimeout(() => process.exit(3), 50);
        return;
      }
      if (text === 'hang' || text === 'hang-silent' || text === 'hang-turn-start') {
        if (text === 'hang')
          update(sessionId, {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Waiting' },
          });
        if (text === 'hang-turn-start')
          update(sessionId, {
            sessionUpdate: 'session_info_update',
            _meta: { kiro: { kind: 'turn_start' } },
          });
        await cancelled;
        stopReason = 'cancelled';
      } else if (text === 'silent-finish') {
        await new Promise((resolve) => setTimeout(resolve, 20));
      } else if (
        text === 'approval' ||
        text === 'approval-read' ||
        text === 'approval-no-start' ||
        text === 'approval-id-only' ||
        text === 'approval-always-only'
      ) {
        const toolCallId = `tool-${id}`;
        const tool =
          text === 'approval-read'
            ? { title: 'fs_read', kind: 'read', rawInput: { path: 'fixture.txt' } }
            : {
                title: 'execute_bash',
                kind: 'execute',
                rawInput: { command: 'echo ok > approve.txt' },
              };
        if (text !== 'approval-no-start')
          update(sessionId, {
            sessionUpdate: 'tool_call',
            toolCallId,
            status: 'pending',
            ...tool,
          });
        const answer = await Promise.race([
          request('session/request_permission', {
            sessionId,
            // ACP 允许审批请求只用 toolCallId 指向已报过的工具调用。
            toolCall: text === 'approval-id-only' ? { toolCallId } : { toolCallId, ...tool },
            options: sample('permissionOptions').filter(
              (option) => text !== 'approval-always-only' || option.kind !== 'allow_once',
            ),
          }),
          cancelled,
        ]);
        const outcome = answer?.result?.outcome;
        if (env.FAKE_KIRO_PERMISSION_LOG)
          appendFileSync(env.FAKE_KIRO_PERMISSION_LOG, `${JSON.stringify(outcome ?? null)}\n`);
        if (answer === 'cancelled' || outcome?.outcome === 'cancelled') stopReason = 'cancelled';
        const allowed = outcome?.optionId?.startsWith('allow');
        update(sessionId, {
          sessionUpdate: 'tool_call_update',
          toolCallId,
          status: allowed ? 'completed' : 'failed',
          content: [
            {
              type: 'content',
              content: { type: 'text', text: allowed ? 'done' : 'Permission denied' },
            },
          ],
        });
        update(sessionId, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Finished' },
        });
      } else {
        if (text === 'tool') {
          emit('read');
          emit('readFinished');
        }
        if (text.startsWith('compact')) {
          // 压缩上下文：Kiro 的进度通知（字段是猜的，2.36.0 没有公开），`compact:done` 直接报完成，否则之后重算用量。
          send({
            method: '_kiro.dev/compaction/status',
            params: { sessionId, status: text === 'compact:done' ? 'completed' : 'started' },
          });
          if (text !== 'compact:done') {
            send({
              method: '_kiro.dev/metadata',
              params: { sessionId, contextUsagePercentage: 1.5 },
            });
          }
        }
        for (const chunk of ['echo: ', text])
          update(sessionId, {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: chunk },
          });
        state.history.push(text);
        persist(sessionId, state);
      }
      // Kiro 的扩展通知：适配器不认识，SDK 丢掉。
      if (!v3) send({ method: '_kiro.dev/metadata', params: { sessionId, ...sample('metadata') } });
      send({ id, result: { stopReason } });
    } catch (error) {
      send({ id, error: { code: -32603, message: error.message } });
    } finally {
      state.cancel = undefined;
    }
  }

  const rl = createInterface({ input: process.stdin });
  rl.on('line', async (line) => {
    if (!line.trim()) return;
    const message = JSON.parse(line);
    if (env.FAKE_KIRO_LOG && !(clientAuth && message.method === undefined))
      appendFileSync(env.FAKE_KIRO_LOG, `${line}\n`);
    if (message.method === undefined) {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
      return;
    }
    if (message.method === 'session/cancel') {
      const state = sessions.get(message.params?.sessionId);
      if (state?.acceptCancel) state.cancel?.();
      return;
    }
    if (message.id === undefined) return;
    if (
      clientAuth &&
      env.FAKE_KIRO_IGNORE_CLIENT !== '1' &&
      ['initialize', 'session/prompt'].includes(message.method) &&
      !(await checkToken())
    ) {
      return send({
        id: message.id,
        error: { code: -32000, message: 'Client authentication failed' },
      });
    }
    if (message.method === 'authenticate')
      return send({
        id: message.id,
        error: { code: -32602, message: 'Tests must never authenticate' },
      });
    if (message.method === 'session/prompt') return void prompt(message.id, message.params);
    if (message.method === 'session/load') return void load(message.id, message.params);
    try {
      const handler = handlers[message.method];
      if (!handler) throw { code: -32601, message: 'Method not found' };
      send({ id: message.id, result: handler(message.params ?? {}) });
    } catch (error) {
      send({ id: message.id, error });
    }
  });
  rl.on('close', () => process.exit(0));
}
