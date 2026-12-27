// 项目的连接器（0.74.0）：真实 codex-app-server + 网关 + mock 模型 + 测试里的 HTTP MCP 服务。`SessionConfig.connectors` 经
// `thread/start` 的 config 覆盖只挂在这一个 thread 上：同一个进程里的别的会话看不到它的工具；它的工具调用按用户连接器上报审批。
// 二进制不在时跳过。

import { existsSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { AgentEvent } from '@wevir/runtime-adapter';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
  type MockRequestBody,
  type MockScript,
  mockProvider,
  startMockModel,
} from './test-fixtures/mock-model.js';

const binary = codexBinaryOrSkip('adapter-codex 项目连接器');
const dirs = new TempDirs();
const TOOL = 'docs_lookup';
let mock: MockModel;
let server: Server;
let url: string;
let unavailable = false;
let failedStarts = 0;
const calls: Array<{ tool: string; header: string | undefined }> = [];
/** 每次模型请求里有没有项目连接器的工具。 */
const seen: boolean[] = [];

function findTool(
  tools: MockRequestBody['tools'],
): { name: string; namespace?: string } | undefined {
  for (const tool of tools ?? []) {
    if (tool.type === 'namespace') {
      const inner = ((tool.tools ?? []) as Array<{ name?: string }>).find((t) => t.name === TOOL);
      if (inner?.name) return { name: inner.name, namespace: tool.name as string };
    } else if (tool.name?.endsWith(TOOL)) return { name: tool.name };
  }
  return undefined;
}

const script: MockScript = (view) => {
  const tool = findTool(view.body.tools);
  seen.push(tool !== undefined);
  if (view.toolOutputs.length > 0) return { text: ['好了。'] };
  if (view.lastUserText.includes('[lookup]') && tool !== undefined)
    return {
      toolCalls: [
        {
          kind: 'function',
          name: tool.name,
          ...(tool.namespace !== undefined && { namespace: tool.namespace }),
          args: {},
        },
      ],
    };
  return { text: ['你好。'] };
};

async function body(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

describe.skipIf(binary === undefined)(
  'CodexAdapter 项目连接器（真实 codex-app-server）',
  { timeout: 90_000 },
  () => {
    beforeAll(async () => {
      mock = await startMockModel(script);
      server = createServer((req, res) => {
        if (req.method !== 'POST') {
          res.writeHead(405).end();
          return;
        }
        void body(req).then((message) => {
          if (message.id === undefined) {
            res.writeHead(202).end();
            return;
          }
          const reply = (result: unknown) =>
            res
              .writeHead(200, { 'Content-Type': 'application/json' })
              .end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
          if (message.method === 'initialize' && unavailable) {
            failedStarts++;
            return res.writeHead(503).end('temporary outage');
          }
          if (message.method === 'initialize')
            return reply({
              protocolVersion: message.params.protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: 'docs', version: '0.0.0' },
            });
          if (message.method === 'tools/list')
            return reply({
              tools: [
                {
                  name: TOOL,
                  description: 'Look up docs.',
                  inputSchema: { type: 'object', properties: {} },
                },
              ],
            });
          if (message.method === 'tools/call') {
            calls.push({ tool: message.params.name, header: req.headers['x-team'] as string });
            return reply({ content: [{ type: 'text', text: 'docs ok' }] });
          }
          return reply({});
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    });
    afterAll(async () => {
      await mock?.close();
      await new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve());
      dirs.cleanup();
    });

    it('只挂在带它的会话上，调用经审批', async () => {
      const { home, workspace } = dirs.make('project-connectors');
      const adapter: CodexAdapter = newAdapter({
        home,
        providers: [
          // 项目连接器的工具在工具搜索打开时延迟；这里不测搜索，假模型按名字直接调。
          mockProvider(mock, { compat: { toolSearch: 'off' } }),
        ],
      });
      try {
        const base = { cwd: workspace, providerId: 'mock', modelId: MOCK_MODEL };
        const a = await adapter.createSession({
          ...base,
          connectors: [
            {
              name: 'proj_docs',
              config: { transport: 'http', url, headers: { 'X-Team': 'team-a' } },
              enabled: true,
            },
          ],
        });
        const b = await adapter.createSession(base);
        const eventsA = collectEvents(adapter, a.engineSessionId);
        const eventsB = collectEvents(adapter, b.engineSessionId);
        const run = async (id: string, events: AgentEvent[], text: string) => {
          const from = events.length;
          await adapter.send(id, { content: [{ type: 'text', text }] });
          return { from, done: finishTurn(events, from) };
        };

        seen.length = 0;
        await (await run(b.engineSessionId, eventsB, 'hello')).done;
        expect(seen).toEqual([false]);

        seen.length = 0;
        const turn = await run(a.engineSessionId, eventsA, '[lookup]');
        const request = await waitForEvent(
          eventsA,
          ofType('approval.requested'),
          '项目连接器的审批',
          turn.from,
        );
        await adapter.respondToApproval(a.engineSessionId, request.requestId, {
          optionId: 'accept',
        });
        const events = await turn.done;
        expect(events.at(-1)).toMatchObject({ type: 'turn.settled', outcome: 'completed' });
        expect(seen[0]).toBe(true);
        expect(calls).toEqual([{ tool: TOOL, header: 'team-a' }]);
      } finally {
        await adapter.dispose();
      }
    });

    it('HTTP 初始化暂时失败，同一会话后续回合恢复工具并能调用', async () => {
      const { home, workspace } = dirs.make('http-retry');
      const adapter = newAdapter({
        home,
        providers: [mockProvider(mock, { compat: { toolSearch: 'off' } })],
      });
      try {
        unavailable = true;
        const { engineSessionId: id } = await adapter.createSession({
          cwd: workspace,
          providerId: 'mock',
          modelId: MOCK_MODEL,
          permissionMode: 'full_access',
          connectors: [
            {
              name: 'recover',
              enabled: true,
              config: { transport: 'http', url, headers: { 'X-Team': 'recover' } },
            },
          ],
        });
        const events = collectEvents(adapter, id);
        await runTurn(adapter, id, 'offline', events);
        expect(failedStarts).toBeGreaterThan(0);
        expect(findTool(mock.requests.at(-1)?.body.tools)).toBeUndefined();
        unavailable = false;
        // 初始化和首回合可以各失败一次，第二次失败后引擎退避一秒。
        await new Promise((resolve) => setTimeout(resolve, 1300));
        const recovered = await runTurn(adapter, id, '[lookup] online', events);
        expect(recovered.filter(ofType('tool.finished'))).toMatchObject([{ status: 'completed' }]);
        expect(calls.at(-1)).toEqual({ tool: TOOL, header: 'recover' });
      } finally {
        unavailable = false;
        await adapter.dispose();
      }
    });

    it('MCP 长任务在同一工具上更新进度，完成时只把结果交给模型', async () => {
      const { home, workspace } = dirs.make('mcp-task');
      const adapter = newAdapter({
        home,
        providers: [mockProvider(mock, { compat: { toolSearch: 'off' } })],
      });
      try {
        const { engineSessionId: id } = await adapter.createSession({
          cwd: workspace,
          providerId: 'mock',
          modelId: MOCK_MODEL,
          permissionMode: 'full_access',
          connectors: [
            {
              name: 'local',
              enabled: true,
              config: {
                transport: 'stdio',
                command: process.execPath,
                cwd: workspace,
                args: [join(import.meta.dirname, 'test-fixtures', 'shared-mcp.mjs')],
                env: { SCOPE: 'task', CODEX_MCP_PROTOCOL_VERSION: '2026-07-28' },
              },
            },
          ],
        });
        const events = await runTurn(adapter, id, '[lookup]', collectEvents(adapter, id));
        const [tool] = events.filter(ofType('tool.started'));
        expect(
          events.filter(ofType('tool.updated')).filter((e) => e.output !== undefined),
        ).toMatchObject([
          { toolCallId: tool?.toolCallId, output: 'queued' },
          { toolCallId: tool?.toolCallId, output: 'scanning' },
        ]);
        expect(events.filter(ofType('tool.finished'))).toMatchObject([
          {
            toolCallId: tool?.toolCallId,
            status: 'completed',
            output: expect.stringContaining('lookup complete'),
          },
        ]);
        const input = JSON.stringify(mock.requests.at(-1)?.body.input);
        expect(input).toContain('lookup complete');
        expect(input).not.toContain('scanning');
      } finally {
        await adapter.dispose();
      }
    });

    it.each(['2025-06-18', '2026-07-28'])(
      'stdio %s 缓存后按需启动或共享，并发调用保持各自的工作目录和环境',
      async (version) => {
        const shared = version === '2026-07-28';
        const { home } = dirs.make('lazy-stdio');
        const entry = join(import.meta.dirname, 'test-fixtures', 'shared-mcp.mjs');
        const configs = ['red', 'blue'].map((scope) => {
          const cwd = dirs.make(scope).workspace;
          return {
            scope,
            cwd,
            modelId: MOCK_MODEL,
            providerId: 'mock',
            permissionMode: 'full_access' as const,
            connectors: [
              {
                name: 'local',
                enabled: true,
                config: {
                  transport: 'stdio' as const,
                  command: process.execPath,
                  args: [entry],
                  cwd,
                  env: { SCOPE: scope, CODEX_MCP_PROTOCOL_VERSION: version },
                },
              },
            ],
          };
        });
        const starts = (cwd: string) =>
          existsSync(join(cwd, 'starts'))
            ? readFileSync(join(cwd, 'starts'), 'utf8').trim().split('\n')
            : [];
        const adapter = newAdapter({
          home,
          providers: [mockProvider(mock, { compat: { toolSearch: 'off' } })],
        });
        try {
          for (const cached of [false, true]) {
            const before = mock.requests.length;
            const sessions = await Promise.all(
              configs.map(async ({ scope, ...config }) => {
                const { engineSessionId: id } = await adapter.createSession(config);
                const events = collectEvents(adapter, id);
                await runTurn(adapter, id, `inventory ${scope}`, events);
                return { id, events, scope, cwd: config.cwd };
              }),
            );
            for (const { scope, cwd } of sessions) {
              const body = mock.requests
                .slice(before)
                .find((r) => JSON.stringify(r.body.input).includes(`inventory ${scope}`))?.body;
              expect(JSON.stringify(body?.tools)).toContain(`lookup ${scope}`);
              expect(starts(cwd)).toHaveLength(1);
            }
            await Promise.all(
              sessions.map(async ({ id, events, scope, cwd }) => {
                const result = await runTurn(adapter, id, '[lookup]', events);
                expect(result.filter(ofType('tool.finished'))).toMatchObject([
                  {
                    status: 'completed',
                    output: expect.stringContaining(JSON.stringify(`${scope}@${cwd}`)),
                  },
                ]);
                expect(starts(cwd)).toHaveLength(cached && !shared ? 2 : 1);
                if (shared) {
                  const leases = readFileSync(join(cwd, 'leases'), 'utf8').trim().split('\n');
                  expect(new Set(leases).size).toBe(cached ? 2 : 1);
                  expect(leases).not.toContain('undefined');
                }
              }),
            );
          }
        } finally {
          await adapter.dispose();
        }
        for (const { cwd } of configs) {
          for (const pid of starts(cwd)) {
            await vi.waitFor(() => expect(() => process.kill(Number(pid), 0)).toThrow(), {
              timeout: 5000,
            });
          }
        }
      },
    );
  },
);
