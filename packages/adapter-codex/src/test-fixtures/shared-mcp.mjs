// 对照 openai/codex codex-rs/rmcp-client/src/bin/{test_mcp_2026_stdio_server,test_stdio_server}.rs
// 与 codex-rs/app-server/tests/suite/v2/mcp_tool/task_progress.rs，改写为本地 stdio 测试。
// cc8ab2ea5654c15673ca3095fee461c88429a0c3，Apache-2.0，Copyright 2025 OpenAI。
// 测试用 stdio 服务，只记录进程与每次调用的租约，向本地 mock 返回启动目录和测试标记。
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

appendFileSync('starts', `${process.pid}\n`);
const tasks = process.env.SCOPE === 'task';
let polls = 0;
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  const result = { resultType: 'complete' };
  if (method === 'initialize') {
    result.protocolVersion = params.protocolVersion;
    result.capabilities = { tools: {} };
    result.serverInfo = { name: 'local', version: '1' };
  } else if (method === 'server/discover') {
    result.supportedVersions = ['2026-07-28'];
    result.capabilities = { tools: {}, extensions: { 'codex/connection-lease': {} } };
    if (tasks) result.capabilities.extensions['io.modelcontextprotocol/tasks'] = {};
    result._meta = { 'io.modelcontextprotocol/serverInfo': { name: 'local', version: '1' } };
    result.ttlMs = 0;
    result.cacheScope = 'private';
  } else if (method === 'tools/list') {
    result.tools = [
      {
        name: 'docs_lookup',
        description: `lookup ${process.env.SCOPE}`,
        inputSchema: { type: 'object', properties: {} },
      },
    ];
  } else if (tasks && (method === 'tools/call' || method === 'tasks/get')) {
    const start = method === 'tools/call';
    if (!start && params.taskId !== 'lookup') throw new Error('unknown task');
    const done = !start && ++polls >= 3;
    Object.assign(result, {
      resultType: start ? 'task' : 'complete',
      taskId: 'lookup',
      status: done ? 'completed' : 'working',
      createdAt: '2026-12-23T00:00:00Z',
      lastUpdatedAt: '2026-12-23T00:00:01Z',
      ttlMs: null,
      pollIntervalMs: 10,
    });
    if (done) result.result = { content: [{ type: 'text', text: 'lookup complete' }] };
    else result.statusMessage = start ? 'queued' : 'scanning';
  } else if (method === 'tools/call') {
    appendFileSync('leases', `${params._meta?.['codex/connectionLease']}\n`);
    result.content = [{ type: 'text', text: `${process.env.SCOPE}@${process.cwd()}` }];
  }
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
}
