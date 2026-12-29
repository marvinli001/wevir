import {
  COMPUTER_LIVE_PATH,
  type LiveInput,
  type LiveOutput,
  LiveOutputSchema,
  livePacket,
  type MethodParams,
  type MethodResult,
} from '@wevir/protocol';
import type { WevirClient } from './client.js';

/** One socket per grant. Never reconnect or replay a packet. */
export async function openComputerLive(
  client: WevirClient,
  url: string,
  grant: MethodParams<'computerLive.open'>,
  receive: (event: LiveOutput) => void,
  lost: () => void,
) {
  const endpoint = new URL(COMPUTER_LIVE_PATH, url);
  if (
    endpoint.protocol !== 'ws:' ||
    !['127.0.0.1', '[::1]', 'localhost'].includes(endpoint.hostname)
  )
    throw Error('Local Host required');
  const ticket: MethodResult<'computerLive.open'> = await client.request(
    'computerLive.open',
    grant,
  );
  const ws = new WebSocket(endpoint);
  let tx = 0,
    rx = 0,
    closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    ws.close();
    void client.request('computerLive.close', { runId: ticket.runId }).catch(() => {});
  };
  await new Promise<void>((resolve, reject) => {
    let ready = false;
    const timer = setTimeout(fail, 5000);
    function fail() {
      clearTimeout(timer);
      if (closed) return;
      close();
      if (ready) lost();
      else reject(Error('Live connection failed'));
    }
    ws.onopen = () => ws.send(JSON.stringify(ticket));
    ws.onerror = ws.onclose = fail;
    ws.onmessage = (event) => {
      try {
        if (!ready) {
          if (event.data !== 'ready') return fail();
          clearTimeout(timer);
          ready = true;
          resolve();
          return;
        }
        if (typeof event.data !== 'string' || event.data.length > 16384) return fail();
        const message = LiveOutputSchema.parse(JSON.parse(event.data));
        if (message.seq !== ++rx) return fail();
        receive(message);
      } catch {
        fail();
      }
    };
  });
  function send(data: string | Uint8Array<ArrayBuffer>) {
    if (closed || ws.readyState !== 1 || ws.bufferedAmount > 2097152)
      throw Error('Live channel unavailable');
    ws.send(data);
  }
  return {
    close,
    interrupt(epoch: number) {
      send(JSON.stringify({ type: 'interrupt', seq: ++tx, epoch }));
    },
    audio(epoch: number, pcm: Uint8Array) {
      send(livePacket(1, epoch, ++tx, pcm));
    },
    goal(epoch: number, text: string, labels: string[], image?: Uint8Array) {
      if (image) send(livePacket(2, epoch, ++tx, image));
      send(JSON.stringify({ type: 'goal', epoch, seq: ++tx, text, labels, image: !!image }));
    },
    receipt(epoch: number, id: number, status: Extract<LiveInput, { type: 'receipt' }>['status']) {
      send(JSON.stringify({ type: 'receipt', epoch, id, status, seq: ++tx }));
    },
  };
}
