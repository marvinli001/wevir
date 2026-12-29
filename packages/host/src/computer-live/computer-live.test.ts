import { once } from 'node:events';
import { LiveInputSchema, livePacket } from '@wevir/protocol';
import { describe, expect, it, vi } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { isLocalOnlyMethod, missingMethodPermission } from '../permissions.js';
import { completeCall, profiles, resample24k } from './providers.js';
import { ComputerLive } from './service.js';

const grant = { mode: 'guide', audio: true, labels: false, image: false, calls: 1 } as const;
const data = { action: 'mark', target: 'test' };
const call = {
  type: 'function_call',
  name: 'propose',
  arguments: JSON.stringify(data),
  call_id: 'one',
};
describe('computer-live proposals', () => {
  for (const kind of ['openai', 'qwen', 'vision'] as const) {
    it(`${kind} ignores incomplete, cancelled and parallel tool calls`, () => {
      const response = { status: 'completed', output: [call] };
      expect(completeCall(kind, { type: 'response.done', response }).step).toEqual(data);
      for (const value of [
        { type: 'response.function_call_arguments.delta', response },
        { type: 'response.done', response: { ...response, status: 'cancelled' } },
        { type: 'response.done', response: { ...response, output: [call, call] } },
        { type: 'response.done', response: { ...response, output: [{ ...call, arguments: '{' }] } },
      ])
        expect(() => completeCall(kind, value)).toThrow();
    });
  }
  it('Gemini requires one completed and identified call', () => {
    const tool = { name: 'propose', id: 'one', args: data };
    expect(completeCall('gemini', { toolCall: { functionCalls: [tool] } }).step).toEqual(data);
    for (const calls of [[], [tool, tool], [{ ...tool, args: { ...data, approved: true } }]])
      expect(() => completeCall('gemini', { toolCall: { functionCalls: calls } })).toThrow();
  });
  it('resamples 20 ms and restricts endpoints and credentials', () => {
    expect(resample24k(Buffer.alloc(640))).toHaveLength(960);
    const record = {
      id: 'p',
      displayName: 'test',
      defaultModelId: 'm',
      models: [{ id: 'gpt-realtime-2.1' }],
      secretRef: 'ref',
      baseURL: 'https://api.openai.com/v1',
      createdAt: '',
      updatedAt: '',
      kind: 'openai-compatible',
    };
    expect(
      profiles([
        record,
        { ...record, kind: 'chatgpt' },
        { ...record, enabled: false },
        { ...record, baseURL: 'https://api.openai.com.invalid/v1' },
      ]),
    ).toHaveLength(1);
  });
});

it('only grants local host managers a stream and rejects old or cross-owner tickets', async () => {
  for (const name of ['computerLive.open', 'computerLive.close', 'computerLive.status'] as const) {
    expect(isLocalOnlyMethod(name)).toBe(true);
    expect(missingMethodPermission(name, new Set())).toEqual(['host.manage']);
  }
  const transcribe = vi.fn(async () => 'stop');
  const service = new ComputerLive({
    enabled: () => true,
    records: () => [],
    secret: async () => undefined,
    speech: async () => ({ transcribe }),
    privacy: { settings: () => undefined, secrets: () => [] },
  });
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  server.on('connection', (socket) => service.accept(socket));
  await once(server, 'listening');
  const address = server.address();
  if (typeof address !== 'object' || !address) throw Error();
  const connect = async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${address.port}`);
    await once(ws, 'open');
    return ws;
  };
  try {
    for (let i = 0; i < 20; i++) {
      const ticket = service.open('owner', grant);
      service.close('other', ticket.runId);
      expect(() => service.open('other', grant)).toThrow();
      const ws = await connect();
      ws.send(JSON.stringify(ticket));
      expect(String((await once(ws, 'message'))[0])).toBe('ready');
      const replay = await connect();
      replay.send(JSON.stringify(ticket));
      await once(replay, 'close');
      ws.send(JSON.stringify({ type: 'interrupt', seq: 1, epoch: 1 }));
      ws.send(livePacket(1, 1, 2, new Uint8Array(640)));
      ws.send(
        JSON.stringify({ type: 'goal', seq: 3, epoch: 1, text: '', image: false, labels: [] }),
      );
      expect(JSON.parse(String((await once(ws, 'message'))[0]))).toMatchObject({
        type: 'caption',
        epoch: 1,
        text: 'stop',
      });
      ws.send(livePacket(1, 1, 2, new Uint8Array(640)));
      await once(ws, 'close');
    }
    expect(transcribe).toHaveBeenCalledTimes(20);
    expect(LiveInputSchema.safeParse({ type: 'approve', seq: 1, epoch: 1 }).success).toBe(false);
  } finally {
    service.stop();
    server.close();
  }
});
