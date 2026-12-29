import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { type PlanInput, plan } from './providers.js';

let peer: Peer;
class Peer extends EventEmitter {
  readyState = 1;
  writes: string[] = [];
  constructor() {
    super();
    peer = this;
  }
  send(data: string) {
    this.writes.push(data);
  }
  terminate() {
    this.readyState = 3;
  }
  close() {
    this.terminate();
  }
  event(data: object) {
    this.emit('message', Buffer.from(JSON.stringify(data)));
  }
}
vi.mock('ws', () => ({
  get WebSocket() {
    return Peer;
  },
}));

for (const kind of ['openai', 'gemini', 'qwen'] as const)
  describe(kind, () => {
    function start() {
      const controller = new AbortController();
      const input: PlanInput = {
        provider: { id: 'configured', kind, model: 'synthetic', name: 'test' },
        origin: 'https://fixture.invalid',
        key: 'fixture',
        goal: 'test',
        audio: Buffer.alloc(640),
        image: Buffer.from([255, 216, 255, 217]),
        signal: controller.signal,
        guide: false,
        lost: vi.fn(),
      };
      const task = plan(input);
      peer.emit('open');
      return { controller, task, input };
    }
    const ready = kind === 'gemini' ? { setupComplete: {} } : { type: 'session.updated' };
    const step = { action: 'mark', target: 'label' };
    const done =
      kind === 'gemini'
        ? { toolCall: { functionCalls: [{ name: 'propose', args: step, id: 'token' }] } }
        : {
            type: 'response.done',
            response: {
              status: 'completed',
              output: [
                {
                  type: 'function_call',
                  name: 'propose',
                  call_id: 'token',
                  arguments: JSON.stringify(step),
                },
              ],
            },
          };
    it('binds an image, audio and receipt to one completed proposal', async () => {
      const { task } = start();
      expect(peer.writes).toHaveLength(1);
      peer.event(ready);
      expect(peer.writes.join('')).toContain('/9j/2Q==');
      if (kind !== 'gemini')
        peer.event({ type: 'response.function_call_arguments.delta', delta: '{' });
      peer.event(done);
      const result = await task;
      expect(result.step).toEqual(step);
      result.receipt?.('verified');
      expect(peer.writes.at(-1)).toContain('verified');
      expect(peer.writes.at(-1)).toContain('token');
    });
    it('stops on handshake failure, disconnect, unsolicited tool or cancellation', async () => {
      for (const fail of [
        () => peer.event({ error: {} }),
        () => peer.emit('close'),
        () => peer.event(done),
      ]) {
        const { task } = start();
        fail();
        await expect(task).rejects.toThrow();
      }
      const { controller, task } = start();
      peer.event(ready);
      controller.abort();
      peer.event(done);
      await expect(task).rejects.toThrow();
    });
    it('withdraws an outstanding proposal when a socket closes', async () => {
      const { task, input } = start();
      peer.event(ready);
      peer.event(done);
      await task;
      peer.emit('close');
      expect(input.lost).toHaveBeenCalledOnce();
    });
  });
