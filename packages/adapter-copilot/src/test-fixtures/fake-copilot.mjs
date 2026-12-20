#!/usr/bin/env node
// 合成的 GitHub Copilot CLI：不登录、不联网、不运行工具。形状依据 1.0.103 的官方 ACP 面，非真实账号录音。
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const env = process.env;
const args = process.argv.slice(2);
if (env.FAKE_COPILOT_ARGV_LOG) {
  appendFileSync(
    env.FAKE_COPILOT_ARGV_LOG,
    `${JSON.stringify({ args, home: env.COPILOT_HOME ?? null, gh: env.GH_CONFIG_DIR ?? null, token: env.GH_TOKEN ?? null, autoUpdate: env.COPILOT_AUTO_UPDATE ?? null, mise: env.MISE_OFFLINE ?? null })}\n`,
  );
}
const configDir = env.COPILOT_HOME || join(homedir(), '.copilot');
const configFile = join(configDir, 'config.json');
function readConfig() {
  try {
    return JSON.parse(readFileSync(configFile, 'utf8').replace(/^\s*\/\/.*$/gm, ''));
  } catch {
    return {};
  }
}
function writeConfig(config) {
  mkdirSync(configDir, { recursive: true });
  writeFileSync(
    configFile,
    `// User settings belong in settings.json.\n// This file is managed automatically.\n${JSON.stringify(config, null, 2)}\n`,
  );
}
const signedIn = () =>
  env.FAKE_COPILOT_SIGNED_IN === '1' || readConfig().lastLoggedInUser !== undefined;

if (args.includes('--headless') && args.includes('--stdio')) {
  serveQuota();
} else if (args[0] === '--version' || args[0] === 'version') {
  process.stdout.write(
    `GitHub Copilot CLI ${env.FAKE_COPILOT_VERSION ?? '1.0.103'}.\nRun 'copilot update' to check for updates.\n`,
  );
  process.exit(Number(env.FAKE_COPILOT_VERSION_EXIT ?? 0));
}

function serveQuota() {
  let input = Buffer.alloc(0);
  process.stdin.on('data', (chunk) => {
    input = Buffer.concat([input, chunk]);
    const headerEnd = input.indexOf('\r\n\r\n');
    if (headerEnd === -1) return;
    const length = Number(/Content-Length:\s*(\d+)/i.exec(input.toString())?.[1]);
    if (input.length < headerEnd + 4 + length) return;
    const request = JSON.parse(input.subarray(headerEnd + 4).toString());
    if (env.FAKE_COPILOT_LOG) appendFileSync(env.FAKE_COPILOT_LOG, `${JSON.stringify(request)}\n`);
    if (env.FAKE_COPILOT_QUOTA === 'hang') return;
    const response =
      env.FAKE_COPILOT_QUOTA === 'error'
        ? { jsonrpc: '2.0', id: request.id, error: { code: -32603, message: 'Quota unavailable' } }
        : {
            jsonrpc: '2.0',
            id: request.id,
            result: {
              quotaSnapshots: {
                premium_interactions: {
                  entitlementRequests: 300,
                  usedRequests: 300,
                  remainingPercentage: 0,
                  resetDate: '2030-01-01T00:00:00Z',
                },
              },
            },
          };
    const body = JSON.stringify(response);
    const frame = `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
    // 分块跨过帧头与 JSON 边界，检验真实传输的组帧。
    process.stdout.write(frame.slice(0, 13));
    setTimeout(() => process.stdout.write(frame.slice(13)), 5);
  });
}
if (args[0] === 'login') {
  if (!args.includes('--device-code')) process.exit(2);
  // 与 1.0.103 的 `copilot login --device-code` 打印的相同。
  process.stdout.write(
    'To authenticate, visit https://github.com/login/device and enter code FAKE-1234\n',
  );
  process.stdout.write('Waiting for authorization...\n');
  if (env.FAKE_COPILOT_AUTH_FAIL === '1') {
    setTimeout(() => {
      process.stderr.write('Login failed: Error: the device code expired\n');
      process.exit(1);
    }, 50);
  } else {
    const timer = setInterval(() => {
      if (!env.FAKE_COPILOT_AUTH_DONE || !existsSync(env.FAKE_COPILOT_AUTH_DONE)) return;
      clearInterval(timer);
      writeConfig({
        ...readConfig(),
        lastLoggedInUser: {
          host: 'https://github.com',
          login: env.FAKE_COPILOT_LOGIN ?? 'octocat',
        },
      });
      process.stdout.write('Signed in successfully as octocat.\n');
      process.exit(0);
    }, 25);
  }
} else if (!args.includes('--headless')) {
  if (!(args.includes('--acp') && args.includes('--stdio'))) process.exit(2);
  serve();
}

function serve() {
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
  const sessions = new Map();
  const pending = new Map();
  let nextRequest = 1000;

  function request(method, params) {
    const id = ++nextRequest;
    send({ id, method, params });
    return new Promise((resolve) => pending.set(id, resolve));
  }
  function persist(id, state) {
    if (!env.FAKE_COPILOT_STORE) return;
    mkdirSync(env.FAKE_COPILOT_STORE, { recursive: true });
    writeFileSync(
      join(env.FAKE_COPILOT_STORE, `${id}.json`),
      JSON.stringify({ cwd: state.cwd, model: state.model, history: state.history }),
    );
  }
  function restore(id) {
    if (!env.FAKE_COPILOT_STORE) return undefined;
    const file = join(env.FAKE_COPILOT_STORE, `${id}.json`);
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
  }
  function configs(state) {
    const model = sample('modelOption');
    model.currentValue = state.model;
    return [sample('modeOption'), model];
  }
  const handlers = {
    initialize: () => {
      const result = sample('initialize');
      if (env.FAKE_COPILOT_NO_HTTP_MCP === '1') delete result.agentCapabilities.mcpCapabilities;
      return result;
    },
    'session/new': (params) => {
      if (!signedIn()) throw sample('authError');
      const sessionId = `copilot-fake-${process.pid}-${sessions.size + 1}-${nextRequest++}`;
      const state = { cwd: params.cwd, model: env.FAKE_COPILOT_NEW_MODEL ?? 'auto', history: [] };
      sessions.set(sessionId, state);
      persist(sessionId, state);
      if (env.FAKE_COPILOT_SESSION_LOG)
        appendFileSync(env.FAKE_COPILOT_SESSION_LOG, `${JSON.stringify({ new: sessionId })}\n`);
      return { sessionId, configOptions: configs(state) };
    },
    'session/resume': () => {
      throw { code: -32601, message: 'Method not found' };
    },
    'session/close': (params) => {
      if (env.FAKE_COPILOT_SESSION_LOG)
        appendFileSync(
          env.FAKE_COPILOT_SESSION_LOG,
          `${JSON.stringify({ closed: params.sessionId })}\n`,
        );
      return {};
    },
    'session/set_config_option': (params) => {
      const state = sessions.get(params.sessionId);
      if (!state) throw sample('notFound');
      const option = configs(state).find((option) => option.id === params.configId);
      if (!option?.options.some((entry) => entry.value === params.value))
        throw {
          code: -32602,
          message: 'Invalid params',
          data: `Invalid value '${params.value}' for config option '${params.configId}'`,
        };
      if (option.category === 'model') state.model = params.value;
      persist(params.sessionId, state);
      const configOptions = configs(state);
      update(params.sessionId, { sessionUpdate: 'config_option_update', configOptions });
      return { configOptions };
    },
    logout: () => {
      if (env.FAKE_COPILOT_SIGNED_IN === '1')
        throw {
          code: -32603,
          message:
            'The active authentication source is not managed by Copilot and cannot be logged out',
        };
      const { lastLoggedInUser: _user, ...rest } = readConfig();
      writeConfig(rest);
      return {};
    },
  };

  async function load(id, params) {
    if (!signedIn()) return send({ id, error: sample('authError') });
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
    send({ id, result: { configOptions: configs(state) } });
  }

  async function prompt(id, params) {
    const sessionId = params.sessionId;
    const state = sessions.get(sessionId);
    if (!state) return send({ id, error: sample('notFound') });
    if (!signedIn()) return send({ id, error: sample('authError') });
    // `async-shell` 挂着的 session/prompt：下一条消息到达时才（失败地）回复，像后台 shell 退出得很晚。
    if (state.held !== undefined) {
      send({ id: state.held, error: { code: -32603, message: 'async shell exited late' } });
      state.held = undefined;
    }
    let cancel;
    const cancelled = new Promise((resolve) => {
      cancel = () => resolve('cancelled');
    });
    state.cancel = cancel;
    const text = params.prompt?.find((part) => part.type === 'text')?.text ?? '';
    const emit = (name) => update(sessionId, sample(name));
    let stopReason = 'end_turn';
    try {
      if (text.startsWith('error:')) {
        const errors = {
          provider: { code: -32603, message: 'You have exceeded your premium request allowance' },
          unknown: { code: -32603, message: 'Unexpected failure' },
          // 会话丢了（老版本把原因放在 data.details）与锁住了（1.0.105 放在 message 里），原因的原文取自 T3 Code 28bfae0 认的标记。
          lost: {
            code: -32603,
            message: 'Internal error',
            data: {
              details: `session event delivery failed: session not found: ${sessionId}`,
            },
          },
          locked: {
            code: -32603,
            message:
              'session lock unavailable during is_session_generation_current: acquisition timed out',
          },
        };
        return send({ id, error: errors[text.slice(6)] });
      }
      if (text === 'async-shell') {
        // 后台 shell 不退出时 Copilot 一直挂着 session/prompt（github/copilot-cli#5293），前台做完报 assistant.idle。
        // 上一个回合的 idle 可能先到。事件的形状取自 T3 Code 7903b487 的测试。
        const event = (type, extra = {}) =>
          send({
            method: 'github.com/copilot/sessionEvent',
            params: { sessionId, type, data: {}, ...extra },
          });
        event('assistant.idle');
        event('assistant.turn_start');
        update(sessionId, {
          sessionUpdate: 'tool_call',
          toolCallId: `shell-${id}`,
          title: 'sleep 120',
          kind: 'execute',
          status: 'completed',
          rawInput: { command: 'sleep 120', mode: 'async', detach: false },
        });
        update(sessionId, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'echo: async-shell' },
        });
        // 子 agent 的 idle 不结束回合。
        event('assistant.idle', { agentId: 'sub-1' });
        event('assistant.idle');
        state.held = id;
        return;
      }
      if (text === 'hang') {
        update(sessionId, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Waiting' },
        });
        await cancelled;
        stopReason = 'cancelled';
      } else if (text === 'elicitation-form') {
        // ACP `elicitation/create`（引擎的 MCP 服务要用户输入）：回答原样作为助手的文字交回去。
        const answer = await Promise.race([
          request('elicitation/create', {
            sessionId,
            mode: 'form',
            message: 'New ticket',
            requestedSchema: {
              type: 'object',
              properties: { title: { type: 'string', title: 'Title' } },
              required: ['title'],
            },
          }),
          cancelled,
        ]);
        if (answer === 'cancelled') stopReason = 'cancelled';
        update(sessionId, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: JSON.stringify(answer?.result ?? {}) },
        });
      } else if (text === 'approval') {
        const toolCallId = `tool-${id}`;
        const rawInput = { command: 'echo ok > approve.txt' };
        update(sessionId, {
          sessionUpdate: 'tool_call',
          toolCallId,
          title: 'Execute shell command',
          kind: 'execute',
          status: 'pending',
          rawInput,
        });
        const answer = await Promise.race([
          request('session/request_permission', {
            sessionId,
            toolCall: { toolCallId, title: 'Execute shell command', kind: 'execute', rawInput },
            options: sample('permissionOptions'),
          }),
          cancelled,
        ]);
        const outcome = answer?.result?.outcome;
        if (env.FAKE_COPILOT_PERMISSION_LOG)
          appendFileSync(env.FAKE_COPILOT_PERMISSION_LOG, `${JSON.stringify(outcome ?? null)}\n`);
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
        if (text === 'tool-identity') {
          const event = (type, data) =>
            send({ method: 'github.com/copilot/sessionEvent', params: { sessionId, type, data } });
          event('tool.execution_start', {
            toolCallId: 'mcp-call',
            mcpServerName: 'demo-library',
            mcpToolName: 'search_books',
          });
          update(sessionId, {
            sessionUpdate: 'tool_call',
            toolCallId: 'mcp-call',
            title: 'demo-library-search_books',
            kind: 'read',
            status: 'pending',
            rawInput: { arguments: { query: 'paper airplanes' }, limit: 2 },
          });
          update(sessionId, {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'mcp-call',
            status: 'completed',
          });
          event('tool.execution_start', {
            toolCallId: 'glob-call',
            toolName: 'glob',
            arguments: { pattern: '*.ts' },
          });
          update(sessionId, {
            sessionUpdate: 'tool_call',
            toolCallId: 'glob-call',
            title: 'Finding files matching *.ts',
            kind: 'read',
            status: 'pending',
            rawInput: { pattern: '*.ts' },
          });
          update(sessionId, {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'glob-call',
            status: 'completed',
          });
        }
        if (text.startsWith('compact')) {
          // 原始会话事件里的压缩（形状取自 1.0.105 随包的 copilot-sdk session-events.d.ts）：`compact` 成功一次，
          // `compact:failed` 失败，`compact:truncate` 只截掉旧消息。
          const event = (type, data) =>
            send({ method: 'github.com/copilot/sessionEvent', params: { sessionId, type, data } });
          if (text === 'compact:truncate') {
            event('session.truncation', {
              messagesRemovedDuringTruncation: 4,
              tokensRemovedDuringTruncation: 9000,
              performedBy: 'BasicTruncator',
            });
          } else {
            event('session.compaction_start', {
              compactionAttemptId: `attempt-${text}`,
              trigger: 'auto',
            });
            event('session.compaction_complete', {
              compactionAttemptId: `attempt-${text}`,
              success: text !== 'compact:failed',
            });
          }
        }
        emit('thought');
        for (const chunk of ['echo: ', text])
          update(sessionId, {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: chunk },
          });
        state.history.push(text);
        persist(sessionId, state);
      }
      if (env.FAKE_COPILOT_USAGE === '1') {
        send({
          method: 'github.com/copilot/sessionEvent',
          params: { ...sample('usageEvent'), sessionId },
        });
      }
      send({ id, result: { stopReason } });
    } catch (error) {
      send({ id, error: { code: -32603, message: error.message } });
    } finally {
      state.cancel = undefined;
    }
  }

  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    const message = JSON.parse(line);
    if (env.FAKE_COPILOT_LOG) appendFileSync(env.FAKE_COPILOT_LOG, `${line}\n`);
    if (message.method === undefined) {
      pending.get(message.id)?.(message);
      pending.delete(message.id);
      return;
    }
    if (message.method === 'session/cancel') {
      sessions.get(message.params?.sessionId)?.cancel?.();
      return;
    }
    if (message.id === undefined) return;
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
