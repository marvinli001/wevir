import type { InteractionUpdate } from '@cursor/sdk';
import type { AgentEvent } from '@wevir/runtime-adapter';
import { describe, expect, it } from 'vitest';
import { CursorTurnMapper } from './mapping.js';
import { PLAIN_UPDATES, TOOL_UPDATES, TRANSPORT_FAILURE_UPDATES } from './test-fixtures/updates.js';

const SESSION = 'agent-1';

function replay(
  updates: readonly InteractionUpdate[],
  mapper = new CursorTurnMapper(SESSION, 'run-1'),
) {
  const events: AgentEvent[] = [];
  for (const update of updates) events.push(...mapper.map(update));
  return { mapper, events };
}

/** 去掉每个事件都有的 engineSessionId，断言好读一些。 */
function strip(events: AgentEvent[]) {
  return events.map(({ engineSessionId, ...rest }) => {
    expect(engineSessionId).toBe(SESSION);
    return rest;
  });
}

describe('CursorTurnMapper（回放 test-fixtures/updates.ts）', () => {
  it('思考与回答各是一段：增量之后提交成消息，替换自己的增量；节拍类更新不映射', () => {
    const { events, mapper } = replay(PLAIN_UPDATES);
    expect(strip(events)).toEqual([
      {
        type: 'assistant.delta',
        attemptId: 'run-1:reasoning:1',
        blockIndex: 0,
        kind: 'reasoning',
        text: 'The user ',
      },
      {
        type: 'assistant.delta',
        attemptId: 'run-1:reasoning:1',
        blockIndex: 0,
        kind: 'reasoning',
        text: 'says hello.',
      },
      {
        type: 'assistant.thought',
        messageId: 'run-1:reasoning:1',
        text: 'The user says hello.',
        replaces: [{ attemptId: 'run-1:reasoning:1', blockIndex: 0 }],
      },
      { type: 'assistant.stream_ended', attemptId: 'run-1:reasoning:1', outcome: 'committed' },
      {
        type: 'assistant.delta',
        attemptId: 'run-1:text:1',
        blockIndex: 0,
        kind: 'text',
        text: 'Hello',
      },
      {
        type: 'assistant.delta',
        attemptId: 'run-1:text:1',
        blockIndex: 0,
        kind: 'text',
        text: ' from Cursor.',
      },
      {
        type: 'assistant.message',
        messageId: 'run-1:text:1',
        text: 'Hello from Cursor.',
        replaces: [{ attemptId: 'run-1:text:1', blockIndex: 0 }],
      },
      { type: 'assistant.stream_ended', attemptId: 'run-1:text:1', outcome: 'committed' },
    ]);
    expect(mapper.answered).toBe(true);
    expect(mapper.reply.failure).toBeUndefined();
    // turn-ended 带的用量（0.62.0）：回合结束时每个 run 一条，按 run ID。
    expect(strip(mapper.finish('completed'))).toEqual([
      {
        type: 'usage.recorded',
        granularity: 'turn',
        requestId: 'run-1',
        inputTokens: 10,
        outputTokens: 5,
      },
    ]);
  });

  it('工具：开始、局部更新、完成；命令的流式输出；编辑带 diff；MCP 的 isError 算失败；待办；子 agent 的局部更新不看', () => {
    const { events } = replay(TOOL_UPDATES);
    const tools = strip(events).filter(
      (event) => event.type.startsWith('tool.') || event.type === 'todo.updated',
    );
    expect(tools).toEqual([
      {
        type: 'tool.started',
        toolCallId: 'call-shell',
        toolName: 'shell',
        display: { kind: 'shell', summary: 'ls -la', command: 'ls -la' },
        input: { command: 'ls -la' },
      },
      { type: 'tool.updated', toolCallId: 'call-shell', output: 'total 8\n' },
      {
        type: 'tool.finished',
        toolCallId: 'call-shell',
        status: 'completed',
        exitCode: 0,
        output: 'total 8\nREADME.md\n',
      },
      {
        type: 'tool.started',
        toolCallId: 'call-read',
        toolName: 'read',
        display: { kind: 'read', summary: 'README.md', paths: ['README.md'] },
        input: { path: 'README.md' },
      },
      { type: 'tool.finished', toolCallId: 'call-read', status: 'completed', output: '# Demo\n' },
      {
        type: 'tool.started',
        toolCallId: 'call-edit',
        toolName: 'edit',
        display: { kind: 'edit', summary: 'README.md', paths: ['README.md'] },
        input: { path: 'README.md' },
      },
      {
        type: 'tool.finished',
        toolCallId: 'call-edit',
        status: 'completed',
        output: '@@ -1 +1,2 @@\n # Demo\n+Hello\n',
      },
      // 只来了 completed 的工具也先报开始。
      {
        type: 'tool.started',
        toolCallId: 'call-grep',
        toolName: 'grep',
        display: { kind: 'search', summary: 'Hello', query: 'Hello', paths: ['src'] },
        input: { pattern: 'Hello', path: 'src' },
      },
      {
        type: 'tool.finished',
        toolCallId: 'call-grep',
        status: 'completed',
        output: JSON.stringify({ workspaceResults: {} }, null, 2),
      },
      {
        type: 'tool.started',
        toolCallId: 'call-mcp',
        toolName: 'mcp__docs__search',
        display: { kind: 'unknown', summary: 'docs/search', mcpServer: 'docs' },
        input: { args: { query: 'x' }, providerIdentifier: 'docs', toolName: 'search' },
      },
      { type: 'tool.finished', toolCallId: 'call-mcp', status: 'failed', output: 'server down' },
      {
        type: 'tool.started',
        toolCallId: 'call-todos',
        toolName: 'updateTodos',
        display: { kind: 'plan' },
        input: expect.objectContaining({ todos: expect.any(Array) }),
      },
      {
        type: 'todo.updated',
        toolCallId: 'call-todos',
        items: [
          { content: 'Read the README', status: 'completed' },
          { content: 'Add a greeting', status: 'in_progress' },
        ],
      },
      {
        type: 'todo.updated',
        toolCallId: 'call-todos',
        items: [
          { content: 'Read the README', status: 'completed' },
          { content: 'Add a greeting', status: 'completed' },
        ],
      },
      {
        type: 'tool.finished',
        toolCallId: 'call-todos',
        status: 'completed',
        output: expect.any(String),
      },
      {
        type: 'tool.started',
        toolCallId: 'call-task',
        toolName: 'task',
        display: { kind: 'sub_agent', summary: 'Check tests' },
        input: { description: 'Check tests', prompt: 'Run the tests' },
      },
      {
        type: 'tool.finished',
        toolCallId: 'call-task',
        status: 'completed',
        output: 'All tests pass.',
      },
    ]);
    // 工具调用一来，前一段回答就提交了；最后一段在回合结束时提交。
    const messages = strip(events).filter((event) => event.type === 'assistant.message');
    expect(messages.map((event) => 'text' in event && event.text)).toEqual([
      'Editing now.',
      'Done.',
    ]);
  });

  it('空路径不写入展示，单一失败原因提取文字，复合错误保留详情', () => {
    const failed = (error: unknown) =>
      replay([
        {
          type: 'tool-call-completed',
          callId: 'edit',
          modelCallId: 'm',
          toolCall: { type: 'edit', args: { path: ' ' }, result: { status: 'error', error } },
        } as InteractionUpdate,
      ]).events;
    for (const key of ['message', 'errorMessage', 'error']) {
      const events = failed({ [key]: 'File not found', path: 'x' });
      expect(events[0]).toMatchObject({ type: 'tool.started', display: { kind: 'edit' } });
      expect(events[0]).not.toHaveProperty('display.paths');
      expect(events[1]).toMatchObject({
        type: 'tool.finished',
        status: 'failed',
        output: 'File not found',
      });
    }
    expect(failed({ message: 'File not found', code: 'ENOENT' })[1]).toMatchObject({
      output: expect.stringContaining('ENOENT'),
    });
  });

  it('命令退出码非零算失败并带上退出码；MCP 结果里的图片交给 tool.finished.images', () => {
    const { events } = replay([
      {
        type: 'tool-call-completed',
        callId: 'call-exit-1',
        modelCallId: 'model-call-1',
        toolCall: {
          type: 'shell',
          args: { command: 'pnpm test' },
          result: {
            status: 'success',
            value: { exitCode: 1, signal: '', stdout: '', stderr: '1 failed', executionTime: 1 },
          },
        },
      },
      {
        type: 'tool-call-completed',
        callId: 'call-shot',
        modelCallId: 'model-call-1',
        toolCall: {
          type: 'mcp',
          args: { providerIdentifier: 'browser', toolName: 'screenshot' },
          result: {
            status: 'success',
            value: {
              content: [
                { text: { text: 'Preview complete' } },
                { image: { data: 'iVBORw0KGgo=', mimeType: 'image/png' } },
              ],
              isError: false,
            },
          },
        },
      },
    ]);
    expect(strip(events).filter((event) => event.type === 'tool.finished')).toEqual([
      {
        type: 'tool.finished',
        toolCallId: 'call-exit-1',
        status: 'failed',
        exitCode: 1,
        output: '1 failed',
      },
      {
        type: 'tool.finished',
        toolCallId: 'call-shot',
        status: 'completed',
        output: 'Preview complete',
        images: [{ data: 'iVBORw0KGgo=' }],
      },
    ]);
  });

  it('不认识的更新原样保留为 engine.raw', () => {
    const update = { type: 'brand-new-update', payload: 1 } as unknown as InteractionUpdate;
    const { events } = replay([update]);
    expect(strip(events)).toEqual([
      {
        type: 'engine.raw',
        protocol: 'cursor-sdk',
        method: 'onDelta',
        kind: 'brand-new-update',
        params: update,
      },
    ]);
  });

  it('回合在中途结束：还在流的文字提交、只有空白的放弃；取消或失败时没完成的工具按失败收尾，之后的更新都忽略', () => {
    const mapper = new CursorTurnMapper(SESSION, 'run-2');
    replay(
      [
        { type: 'text-delta', text: 'partial answer' },
        {
          type: 'tool-call-started',
          callId: 'call-1',
          modelCallId: 'model-call-1',
          toolCall: { type: 'shell', args: { command: 'sleep 100' } },
        },
        { type: 'shell-output-delta', event: { text: 'zz' } },
        { type: 'thinking-delta', text: '   ' },
      ],
      mapper,
    );
    expect(strip(mapper.finish('cancelled'))).toEqual([
      { type: 'assistant.stream_ended', attemptId: 'run-2:reasoning:1', outcome: 'abandoned' },
      { type: 'tool.finished', toolCallId: 'call-1', status: 'failed', output: 'zz' },
    ]);
    expect(mapper.map({ type: 'text-delta', text: 'late' })).toEqual([]);
    expect(mapper.finish('cancelled')).toEqual([]);
  });

  it('正常结束时没完成的工具留给 Host（记为 unknown），不在这里收尾', () => {
    const mapper = new CursorTurnMapper(SESSION, 'run-3');
    replay(
      [
        {
          type: 'tool-call-started',
          callId: 'call-1',
          modelCallId: 'model-call-1',
          toolCall: { type: 'read', args: { path: 'a.txt' } },
        },
      ],
      mapper,
    );
    expect(mapper.finish('completed')).toEqual([]);
  });

  it('没有回答增量时，run 的最终结果当作回答；有增量时不重复', () => {
    const silent = new CursorTurnMapper(SESSION, 'run-4');
    expect(strip(silent.finalResult('Final answer'))).toEqual([
      { type: 'assistant.message', messageId: 'run-4:result', text: 'Final answer', replaces: [] },
    ]);
    const { mapper } = replay(PLAIN_UPDATES);
    expect(mapper.finalResult('Hello from Cursor.')).toEqual([]);
  });

  it('回答只是一段传输诊断时 reply.failure 认出它', () => {
    const { mapper } = replay(TRANSPORT_FAILURE_UPDATES);
    expect(mapper.reply.failure).toBe('Error: ConnectError: [unavailable] upstream connect error');
  });

  it('每段回答单独判断：前面有说明文字，最后一段只是传输诊断时也认出它', () => {
    const { mapper } = replay([
      { type: 'text-delta', text: 'Checking the build first.' },
      { type: 'step-completed', stepId: 1, stepDurationMs: 1 },
      { type: 'text-delta', text: 'Error: RetriableError: WritableIterable is closed' },
    ]);
    expect(mapper.reply.failure).toBe('Error: RetriableError: WritableIterable is closed');
    const { mapper: quoted } = replay([
      { type: 'text-delta', text: 'Error: ConnectError: [unavailable] upstream connect error' },
      { type: 'step-completed', stepId: 1, stepDurationMs: 1 },
      { type: 'text-delta', text: 'Retried; the build passes now.' },
    ]);
    expect(quoted.reply.failure).toBeUndefined();
  });

  it('turnEnded：turn-ended 之后没有新的工作才算结束', () => {
    const mapper = new CursorTurnMapper(SESSION, 'run-1');
    expect(mapper.turnEnded).toBe(false);
    replay([{ type: 'text-delta', text: 'The answer.' }, { type: 'turn-ended' }], mapper);
    expect(mapper.turnEnded).toBe(true);
    replay([{ type: 'text-delta', text: 'Following up.' }], mapper);
    expect(mapper.turnEnded).toBe(false);
    replay(
      [{ type: 'turn-ended' }, { type: 'step-completed', stepId: 2, stepDurationMs: 1 }],
      mapper,
    );
    expect(mapper.turnEnded).toBe(true);
    replay([{ type: 'step-started', stepId: 3 }], mapper);
    expect(mapper.turnEnded).toBe(false);
  });
});

describe('回合的用量（0.62.0）', () => {
  it('一个 run 的各个 turn-ended 相加，回合结束时报一条；输入减去 Cursor 算在里面的缓存读写；推理原样带上；没有用量时不报', () => {
    const usage = {
      inputTokens: 12_840,
      outputTokens: 300,
      cacheReadTokens: 12_000,
      cacheWriteTokens: 800,
      reasoningTokens: 120,
    };
    const { events, mapper } = replay([
      { type: 'turn-ended', usage },
      { type: 'step-started', stepId: 2 },
      {
        type: 'turn-ended',
        usage: {
          inputTokens: 31_961,
          outputTokens: 181,
          cacheReadTokens: 0,
          cacheWriteTokens: 31_955,
        },
      },
    ]);
    expect(events).toEqual([]);
    expect(strip(mapper.finish('cancelled'))).toEqual([
      {
        type: 'usage.recorded',
        granularity: 'turn',
        requestId: 'run-1',
        inputTokens: 46,
        outputTokens: 481,
        cacheReadTokens: 12_000,
        cacheWriteTokens: 32_755,
        reasoningTokens: 120,
      },
    ]);
    expect(mapper.finish('cancelled')).toEqual([]);
    expect(replay([{ type: 'turn-ended' }]).mapper.finish('completed')).toEqual([]);
  });
});
