// 角色对引擎自带工具的限制（`SessionConfig.engineTools`，codex-event-mapping.md §4.11）：真实 codex-app-server + 网关 + mock 模型。
// 关掉 shell 时发给模型的工具里没有执行命令的；关掉改文件时沙箱只读，apply_patch 新建文件不成、改文件的审批不报给用户，命令也写不了
// 文件（`engineToolEnforcement.readOnlyCommands`）。二进制不在时跳过。

import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentEvent, EngineToolLimits } from '@wevir/runtime-adapter';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CODEX_TOOL_ENFORCEMENT, type CodexAdapter } from './codex-adapter.js';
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
  defaultMockScript,
  MOCK_MODEL,
  type MockModel,
  type MockRequestBody,
  mockProvider,
  startMockModel,
} from './test-fixtures/mock-model.js';

const binary = codexBinaryOrSkip('adapter-codex 角色的工具限制');
const dirs = new TempDirs();
let mock: MockModel;
const adapters: CodexAdapter[] = [];

function toolNames(tools: MockRequestBody['tools']): string[] {
  return (tools ?? []).flatMap((tool) =>
    tool.type === 'namespace'
      ? ((tool.tools ?? []) as Array<{ name?: string }>).map((t) => `${tool.name}/${t.name}`)
      : [tool.name ?? tool.type],
  );
}

async function open(engineTools?: EngineToolLimits) {
  const { home, workspace } = dirs.make('role-tools');
  const adapter = newAdapter({ home, providers: [mockProvider(mock)] });
  adapters.push(adapter);
  const { engineSessionId } = await adapter.createSession({
    cwd: workspace,
    providerId: 'mock',
    modelId: MOCK_MODEL,
    ...(engineTools !== undefined && { engineTools }),
  });
  return {
    adapter,
    id: engineSessionId,
    events: collectEvents(adapter, engineSessionId),
    workspace,
  };
}

async function run(adapter: CodexAdapter, id: string, events: AgentEvent[], text: string) {
  const from = events.length;
  const before = mock.requests.length;
  await adapter.send(id, { content: [{ type: 'text', text }] });
  return { turn: await finishTurn(events, from), request: mock.requests[before] };
}

const SHELL_TOOLS = ['exec_command', 'write_stdin', 'shell', 'local_shell'];
/** 用命令在工作区里写文件（不申请越出沙箱）：工作区可写的沙箱里成，只读沙箱里不成。 */
const COMMAND_WRITE = '用命令写个文件';
const COMMAND_FILE = 'wevir-command.txt';

describe.skipIf(binary === undefined)(
  'CodexAdapter 角色的工具限制（真实 codex-app-server）',
  { timeout: 90_000 },
  () => {
    beforeAll(async () => {
      mock = await startMockModel((view) =>
        view.toolOutputs.length === 0 &&
        view.lastUserText.includes(COMMAND_WRITE) &&
        !view.lastUserText.startsWith('subagent')
          ? {
              text: ['我用命令写一个文件。'],
              toolCalls: [
                ...(view.lastUserText.includes('[alias]')
                  ? [
                      {
                        kind: 'function' as const,
                        name: 'exec_command',
                        args: { cmd: 'cat alias/readable' },
                      },
                    ]
                  : []),
                {
                  kind: 'function',
                  name: 'exec_command',
                  args: {
                    cmd: view.lastUserText.includes('[alias]')
                      ? `printf x > alias/${COMMAND_FILE}`
                      : `printf x > ${COMMAND_FILE}`,
                  },
                },
              ],
              delayMs: 5,
            }
          : defaultMockScript(view),
      );
    });
    afterEach(async () => {
      await Promise.allSettled(adapters.splice(0).map((adapter) => adapter.dispose()));
    });
    afterAll(async () => {
      await mock?.close();
      dirs.cleanup();
    });

    it('关掉 shell：发给模型的工具里没有执行命令的；不限时有', async () => {
      const plain = await open();
      const control = await run(plain.adapter, plain.id, plain.events, '你好');
      expect(toolNames(control.request?.body.tools)).toContain('exec_command');

      const limited = await open({ denied: ['shell'], deniedNames: [] });
      const { request, turn } = await run(limited.adapter, limited.id, limited.events, '你好');
      expect(turn.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'completed' });
      const names = toolNames(request?.body.tools);
      expect(names.filter((name) => SHELL_TOOLS.includes(name))).toEqual([]);
      expect(names).toContain('apply_patch');
    });

    it('关掉改文件：只读沙箱，apply_patch 写不出文件，改文件的审批不报给用户', async () => {
      const plain = await open();
      await run(plain.adapter, plain.id, plain.events, '打个补丁');
      expect(existsSync(join(plain.workspace, 'wevir-mock.txt'))).toBe(true);

      const { adapter, id, events, workspace } = await open({ denied: ['edit'], deniedNames: [] });
      const { turn } = await run(adapter, id, events, '打个补丁');
      expect(turn.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'completed' });
      expect(turn.some((event) => event.type === 'approval.requested')).toBe(false);
      expect(existsSync(join(workspace, 'wevir-mock.txt'))).toBe(false);
    });

    it.skipIf(process.platform === 'win32')(
      '只读角色经软链读得到但写不了，重开、分支和子线程保持限制',
      async () => {
        const { home, workspace } = dirs.make('role-alias');
        const real = join(workspace, 'real');
        mkdirSync(real);
        writeFileSync(join(real, 'readable'), 'read-canary\n');
        symlinkSync(real, join(workspace, 'alias'), 'dir');
        const config = {
          cwd: workspace,
          providerId: 'mock',
          modelId: MOCK_MODEL,
          permissionMode: 'full_access' as const,
          engineTools: { denied: ['edit' as const], deniedNames: [] },
        };
        const create = () => {
          const adapter = newAdapter({ home, providers: [mockProvider(mock)] });
          adapters.push(adapter);
          return adapter;
        };
        const prompt = `${COMMAND_WRITE} [alias]`;
        const check = (turn: AgentEvent[]) => {
          expect(turn.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'completed' });
          const tools = turn.filter(ofType('tool.finished'));
          expect(tools).toHaveLength(2);
          expect(tools).toContainEqual(
            expect.objectContaining({
              status: 'completed',
              output: expect.stringContaining('read-canary'),
            }),
          );
          expect(tools).toContainEqual(
            expect.objectContaining({
              status: 'failed',
              output: expect.stringMatching(/sandbox|permitted|denied|read-only/i),
            }),
          );
          expect(existsSync(join(real, COMMAND_FILE))).toBe(false);
        };
        const first = create();
        const { engineSessionId: id } = await first.createSession(config);
        check(await runTurn(first, id, prompt, collectEvents(first, id)));
        await first.dispose();
        const second = create();
        await second.resumeSession(id, config);
        const events = collectEvents(second, id);
        check(await runTurn(second, id, prompt, events));
        const { engineSessionId: branch } = await second.fork(id, config, {
          kind: 'branch',
          dropTurns: 0,
        });
        check(await runTurn(second, branch, prompt, collectEvents(second, branch)));
        const parent = await runTurn(second, id, `subagent ${prompt}`, events);
        const childId = parent.find(ofType('subagent.started'))?.childEngineSessionId;
        if (!childId) throw new Error('没有子线程');
        const child = collectEvents(second, childId);
        await waitForEvent(child, ofType('turn.settled'), '子线程结束');
        check(child);
      },
    );

    it('关掉改文件：命令也写不了文件（只读沙箱）；要越出沙箱重跑时问用户，拒绝后仍没有文件', async () => {
      expect(CODEX_TOOL_ENFORCEMENT).toEqual({
        classes: ['edit', 'shell', 'web'],
        readOnlyCommands: true,
      });
      const plain = await open();
      await run(plain.adapter, plain.id, plain.events, COMMAND_WRITE);
      expect(existsSync(join(plain.workspace, COMMAND_FILE))).toBe(true);

      const { adapter, id, events, workspace } = await open({ denied: ['edit'], deniedNames: [] });
      expect(adapter.engineToolEnforcement).toBe(CODEX_TOOL_ENFORCEMENT);
      const from = events.length;
      await adapter.send(id, { content: [{ type: 'text', text: COMMAND_WRITE }] });
      // Codex 在只读沙箱里写失败后可能请求越出沙箱重跑：那是用户的决定，这里拒绝。
      const settle = finishTurn(events, from);
      const declined = (async () => {
        for (;;) {
          const approval = events.slice(from).find(ofType('approval.requested'));
          if (approval !== undefined) {
            const reject = approval.options.find((option) => option.kind.startsWith('reject'));
            if (reject !== undefined) {
              await adapter.respondToApproval(id, approval.requestId, {
                optionId: reject.optionId,
              });
            }
            return;
          }
          if (events.slice(from).some((event) => event.type === 'turn.settled')) return;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      })();
      const turn = await settle;
      await declined;
      expect(turn.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'completed' });
      expect(existsSync(join(workspace, COMMAND_FILE))).toBe(false);
    });
  },
);
