#!/usr/bin/env node
// 假的 codex-app-server（契约测试第 1 层，codex-adapter.contract.test.ts）：说 app-server 的逐行 JSON，回放
// app-server/*.jsonl 里真实二进制录下的通知与审批请求，不需要二进制、模型或 Key。样本按提示词选（`replay:<样本名>`，其余用 `stream`），
// 样本里的 thread、回合、item 与服务端请求的 ID 换成当前的。只用 Node 内置模块。
//
//   node fake-app-server.mjs [--fixtures <目录>] [--version] [--strict-config] [--thread-read-empty <n>]
//                            [--notify-before-result] [--engine-turn <样本名>]
//
// - `--version`：打印锁定的版本（与 paths.ts 的 CODEX_VERSION 一致）后退出。
// - initialize / thread/start / thread/resume / thread/unsubscribe / turn/start / turn/steer / turn/interrupt 有回应，其余回 -32601。
// - `--thread-read-empty <n>`：也回应 thread/read，每个 thread 的前 n 次照真实二进制回 rollout 还是空的（-32603），之后
//   给出昵称 Ampere（子 agent 刚报出时 rollout 还没写下的竞争）。不带这个参数时 thread/read 回 -32601。
// - `--notify-before-result`：`turn/start` 先把整个样本的通知写完，再写结果（回合很快结束时结果晚于通知的竞争）。
// - `--engine-turn <样本名>`：每个 thread 第一个回合结束后约 100 ms，自己开一个回合回放这个样本（目标续跑那样不经 turn/start）。
// - 审批：样本里的 `{"serverRequest": …}` 发给客户端，等它回复 `{decision}`（MCP 的 elicitation 是 `{action}`），接着回放
//   `<样本名>.<决定>.jsonl`；客户端的回复逐行记在 cwd 下的 fake-replies.jsonl
//   （acceptForSession 用 accept 的分支）；审批未决时 `turn/interrupt` 回放 `<样本名>.interrupt.jsonl`（turn/completed
//   之后才是 serverRequest/resolved，与真实的顺序相同）。
// - 恢复：有过回合的 thread 记在 cwd（CODEX_HOME）下的 fake-threads.json，进程被杀、重启之后照样能 thread/resume；没
//   见过的 ID 回 errors/resume-not-found.json 的措辞，不是 UUID 的回 errors/resume-invalid-id.json 的措辞。
// - 流式中途的 `turn/interrupt` 停止回放，发 `turn/completed`（interrupted）。
// - `turn/start` 的 `model` 与 `effort`（会话中换模型，0.9.0）、`serviceTier`（快速模式，0.148.0）、审批策略、审查方与沙箱（权限模式，0.11.0）、协作模式
//   （0.36.0）逐行记在 cwd 下的 fake-turn-starts.jsonl，`initialize` 的 capabilities 记在 fake-initialize.json，测试读它们核对。
// - `account/read`（ChatGPT 进程建会话前读）：总是已登录。
// - 子 agent（R4）：样本里第一个出现的 thread 是当前 thread，别的 thread（子 thread）换成每次回放新生成的 ID，回合 ID
//   同理（`rootTurnId` 照样指向当前回合）；当前 thread 的 `turn/completed` 之后接着回放子 thread 的行。subagent-approval 用 approval-exec 替换子回合，允许单独中断。

import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const VERSION = '0.179.0';
const args = process.argv.slice(2);
const childIdIndex = args.indexOf('--child-id');
const fixedChildId = childIdIndex < 0 ? undefined : args[childIdIndex + 1];
if (args.includes('--version')) {
  process.stdout.write(`codex-app-server ${VERSION}\n`);
  process.exit(0);
}
const fixturesIndex = args.indexOf('--fixtures');
const FIXTURES =
  fixturesIndex >= 0
    ? args[fixturesIndex + 1]
    : fileURLToPath(new URL('./app-server/', import.meta.url));
const threadReadIndex = args.indexOf('--thread-read-empty');
const THREAD_READ_EMPTY = threadReadIndex >= 0 ? Number(args[threadReadIndex + 1]) : undefined;
const NOTIFY_BEFORE_RESULT = args.includes('--notify-before-result');
const engineTurnIndex = args.indexOf('--engine-turn');
const ENGINE_TURN = engineTurnIndex >= 0 ? args[engineTurnIndex + 1] : undefined;
/** threadId → 已经回过几次 rollout 是空的。 */
const emptyReads = new Map();
const STORE = join(process.cwd(), 'fake-threads.json');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** threadId → { id, cwd, model, modelProvider, subscribed, turn? } */
const threads = new Map();
/** 有过回合（rollout 已写下）的 thread。 */
const materialized = new Set(existsSync(STORE) ? JSON.parse(readFileSync(STORE, 'utf8')) : []);
/** 等客户端回复的服务端请求：id → resolve。 */
const waiting = new Map();
let nextRequestId = 0;

function write(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function notify(thread, message) {
  if (thread.subscribed) write(message);
}

function fixture(name) {
  const path = join(FIXTURES, `${name}.jsonl`);
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line))
    .filter((line) => !('_meta' in line));
}

function errorFixture(name) {
  return JSON.parse(readFileSync(join(FIXTURES, 'errors', `${name}.json`), 'utf8'));
}

/**
 * 样本里的 ID 换成当前的：样本的（第一个）thread → 当前 thread，别的 thread → 新 ID；样本的（第一个）回合 →
 * 当前回合，别的回合 → 新 ID；item.id 与 itemId → `<回合>:<原 ID>`（同一会话的几个回合不重复）；
 * serverRequest/resolved 的 requestId → 当前的请求。
 */
function substitute(value, turn, key) {
  if (key === 'receiverThreadIds' && Array.isArray(value)) {
    return value.map((id) => mapped(turn, 'threads', id, turn.thread.id));
  }
  if (key === 'agentsStates' && typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([id, state]) => [
        mapped(turn, 'threads', id, turn.thread.id),
        state,
      ]),
    );
  }
  if (Array.isArray(value)) return value.map((entry) => substitute(entry, turn));
  if (typeof value === 'object' && value !== null) {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = substitute(v, turn, k);
    if (typeof value.id === 'string' && typeof value.type === 'string')
      out.id = `${turn.id}:${value.id}`;
    if (key === 'turn' && typeof value.id === 'string')
      out.id = mapped(turn, 'turns', value.id, turn.id);
    return out;
  }
  if (key === 'threadId' || key === 'senderThreadId') {
    return mapped(turn, 'threads', value, turn.thread.id);
  }
  if (key === 'rootTurnId' && turn.parentId) return turn.parentId;
  if (key === 'turnId' || key === 'rootTurnId') return mapped(turn, 'turns', value, turn.id);
  if (key === 'itemId') return `${turn.id}:${value}`;
  if (key === 'requestId') return turn.requestId ?? value;
  return value;
}

/** 样本里的一个 ID（thread 或回合）→ 当前的：第一个出现的是 `current`，其余每个生成一个新的。 */
function mapped(turn, kind, recorded, current) {
  turn.ids ??= { threads: new Map(), turns: new Map() };
  const ids = turn.ids[kind];
  if (ids.size === 0) ids.set(recorded, current);
  let id = ids.get(recorded);
  if (id === undefined) {
    id = kind === 'threads' && ids.size === 1 && fixedChildId ? fixedChildId : randomUUID();
    ids.set(recorded, id);
  }
  return id;
}

/** 这一行属于样本里的子 thread（不是第一个出现的 thread）。 */
function childLine(turn, line) {
  const threadId = line.params?.threadId ?? line.serverRequest?.params?.threadId;
  const first = turn.ids?.threads.keys().next().value;
  return typeof threadId === 'string' && first !== undefined && threadId !== first;
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

async function replay(turn, name) {
  const childApproval = name === 'subagent-approval';
  for (const line of fixture(childApproval ? 'subagent-wait' : name)) {
    if (turn.ended && !(turn.completed && childLine(turn, line))) return;
    await tick();
    if (turn.ended && !(turn.completed && childLine(turn, line))) return;
    if (childApproval && childLine(turn, line)) {
      if (line.method === 'turn/started') {
        const { threadId, turn: recorded } = substitute(line.params, turn);
        const child = { id: threadId, subscribed: true };
        threads.set(threadId, child);
        child.turn = { id: recorded.id, thread: child, parentId: turn.id, ended: false };
        await replay(child.turn, 'approval-exec');
        if (turn.ended) return;
      }
      continue;
    }
    if (name === 'steer' && line.params?.item?.clientId === 'recorded-steer') {
      const steer = await turn.steer;
      line.params.item.clientId = steer.clientUserMessageId;
      line.params.item.content = steer.input;
    }
    if ('serverRequest' in line) {
      const id = nextRequestId++;
      turn.requestId = id;
      const reply = new Promise((resolve) => waiting.set(id, resolve));
      turn.pending = { id, base: name };
      write({
        id,
        method: line.serverRequest.method,
        params: substitute(line.serverRequest.params, turn),
      });
      const answer = await reply;
      waiting.delete(id);
      if (turn.ended || answer === 'interrupt') return;
      turn.pending = undefined;
      // MCP 的 elicitation 回 `{action}`（0.163.0 的 McpServerElicitationRequestResponse），按它选分支。
      const decision = answer?.result?.decision ?? answer?.result?.action;
      appendFileSync(
        join(process.cwd(), 'fake-replies.jsonl'),
        `${JSON.stringify({ method: line.serverRequest.method, result: answer?.result })}\n`,
      );
      const branch = decision?.acceptWithExecpolicyAmendment
        ? 'codex-policy-1'
        : decision === 'acceptForSession'
          ? 'accept'
          : decision;
      await replay(turn, `${name}.${branch}`);
      return;
    }
    emit(turn, line);
  }
}

function emit(turn, line) {
  const message = substitute(line, turn);
  notify(turn.thread, message);
  if (message.method === 'turn/completed' && message.params.threadId === turn.thread.id) {
    endTurn(turn);
    turn.completed = true;
    if (ENGINE_TURN !== undefined && !turn.thread.engineTurned) {
      turn.thread.engineTurned = true;
      setTimeout(() => {
        const next = { id: randomUUID(), thread: turn.thread, ended: false };
        turn.thread.turn = next;
        void replay(next, ENGINE_TURN).catch((error) => process.stderr.write(`${error}\n`));
      }, 100);
    }
  }
}

function endTurn(turn) {
  turn.ended = true;
  if (turn.thread.turn === turn) turn.thread.turn = undefined;
}

function threadResult(thread) {
  return {
    thread: { id: thread.id },
    model: thread.model ?? 'wevir-mock',
    modelProvider: thread.modelProvider ?? 'wevir_mock',
    cwd: thread.cwd,
    reasoningEffort: null,
  };
}

const handlers = {
  initialize: (params) => {
    writeFileSync(
      join(process.cwd(), 'fake-initialize.json'),
      JSON.stringify({ capabilities: params?.capabilities ?? null }),
    );
    return {
      userAgent: `wevir/${VERSION} (fake-app-server)`,
      codexHome: process.cwd(),
      platformFamily: 'unix',
      platformOs: process.platform,
    };
  },
  'account/read': () => ({
    account: { type: 'chatgpt', email: 'me@example.com', planType: 'plus' },
    requiresOpenaiAuth: true,
  }),
  'thread/start': (params) => {
    appendFileSync(
      join(process.cwd(), 'fake-thread-settings.jsonl'),
      `${JSON.stringify({ method: 'thread/start', params })}\n`,
    );
    const thread = {
      id: randomUUID(),
      cwd: params.cwd,
      model: params.model,
      modelProvider: params.modelProvider,
      subscribed: true,
    };
    threads.set(thread.id, thread);
    return threadResult(thread);
  },
  'thread/resume': (params) => {
    appendFileSync(
      join(process.cwd(), 'fake-thread-settings.jsonl'),
      `${JSON.stringify({ method: 'thread/resume', params })}\n`,
    );
    const { threadId } = params;
    if (!UUID.test(threadId)) throw rpcError(errorFixture('resume-invalid-id'));
    let thread = threads.get(threadId);
    if (thread === undefined) {
      if (!materialized.has(threadId)) {
        const { code, message } = errorFixture('resume-not-found');
        throw { code, message: message.replace(/[0-9a-f-]{36}$/i, threadId) };
      }
      thread = {
        id: threadId,
        cwd: params.cwd,
        model: params.model,
        modelProvider: params.modelProvider,
      };
      threads.set(threadId, thread);
    }
    thread.subscribed = true;
    return threadResult(thread);
  },
  'thread/read': (params) => {
    if (THREAD_READ_EMPTY === undefined) {
      throw { code: -32601, message: 'fake-app-server 不支持 thread/read' };
    }
    const { threadId } = params;
    const seen = emptyReads.get(threadId) ?? 0;
    if (seen < THREAD_READ_EMPTY) {
      emptyReads.set(threadId, seen + 1);
      throw {
        code: -32603,
        message: `failed to read thread: thread-store internal error: failed to read session metadata rollout-${threadId}.jsonl: rollout at rollout-${threadId}.jsonl is empty`,
      };
    }
    return { thread: { id: threadId, agentNickname: 'Ampere', agentRole: null, name: null } };
  },
  'thread/unsubscribe': (params) => {
    const thread = threads.get(params.threadId);
    if (thread === undefined) return { status: 'notLoaded' };
    thread.subscribed = false;
    return { status: 'unsubscribed' };
  },
  'turn/start': (params) => {
    const thread = threads.get(params.threadId);
    if (thread === undefined)
      throw { code: -32600, message: `thread not found: ${params.threadId}` };
    appendFileSync(
      join(process.cwd(), 'fake-turn-starts.jsonl'),
      `${JSON.stringify({
        threadId: params.threadId,
        model: params.model,
        effort: params.effort,
        serviceTier: params.serviceTier,
        approvalPolicy: params.approvalPolicy,
        approvalsReviewer: params.approvalsReviewer,
        sandboxPolicy: params.sandboxPolicy,
        collaborationMode: params.collaborationMode,
      })}\n`,
    );
    const text = params.input?.[0]?.text ?? '';
    const name = text.startsWith('replay:') ? text.slice('replay:'.length).trim() : 'stream';
    const turn = { id: randomUUID(), thread, ended: false };
    if (name === 'steer')
      turn.steer = new Promise((resolve) => {
        turn.acceptSteer = resolve;
      });
    thread.turn = turn;
    if (!materialized.has(thread.id)) {
      materialized.add(thread.id);
      writeFileSync(STORE, JSON.stringify([...materialized]));
    }
    if (NOTIFY_BEFORE_RESULT) {
      // 样本的通知全部先于 turn/start 的结果写出（客户端处理完通知才拿到结果的竞争）；不支持审批与子 thread。
      for (const line of fixture(name)) {
        if (turn.ended || 'serverRequest' in line) break;
        emit(turn, line);
      }
    } else {
      setImmediate(
        () => void replay(turn, name).catch((error) => process.stderr.write(`${error}\n`)),
      );
    }
    return { turn: { id: turn.id, status: 'inProgress', error: null, items: [] } };
  },
  'turn/steer': (params) => {
    const turn = threads.get(params.threadId)?.turn;
    if (!turn?.acceptSteer || turn.id !== params.expectedTurnId)
      throw { code: -32600, message: 'no active turn to steer' };
    turn.acceptSteer(params);
    turn.acceptSteer = undefined;
    return { turnId: turn.id };
  },
  'turn/interrupt': (params) => {
    const thread = threads.get(params.threadId);
    const turn = thread?.turn;
    if (turn === undefined || turn.id !== params.turnId) return {};
    // 先回应，再发回合结束（与真实的一样，turn/completed 很快就到）。
    setImmediate(() => interrupt(turn));
    return {};
  },
};

function interrupt(turn) {
  if (turn.ended) return;
  const pending = turn.pending;
  if (pending !== undefined) {
    turn.pending = undefined;
    waiting.get(pending.id)?.('interrupt');
    for (const line of fixture(`${pending.base}.interrupt`)) emit({ ...turn, ended: false }, line);
    endTurn(turn);
    return;
  }
  emit(turn, {
    method: 'turn/completed',
    params: {
      threadId: turn.thread.id,
      turn: { id: turn.id, items: [], status: 'interrupted', error: null },
    },
  });
}

function rpcError({ code, message }) {
  return { code, message };
}

const rl = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
rl.on('line', (line) => {
  if (line.trim() === '') return;
  const message = JSON.parse(line);
  if (typeof message.method !== 'string') {
    // 客户端对服务端请求的回复。
    waiting.get(message.id)?.(message);
    return;
  }
  if (message.id === undefined) return; // initialized 等通知
  const handler = handlers[message.method];
  if (handler === undefined) {
    write({
      id: message.id,
      error: { code: -32601, message: `fake-app-server 不支持 ${message.method}` },
    });
    return;
  }
  try {
    write({ id: message.id, result: handler(message.params ?? {}) });
  } catch (error) {
    write({
      id: message.id,
      error: { code: error.code ?? -32603, message: String(error.message ?? error) },
    });
  }
});
rl.on('close', () => process.exit(0));
