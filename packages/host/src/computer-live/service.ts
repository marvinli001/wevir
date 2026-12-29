import { randomBytes, randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { GatewayPrivacyMasker } from '@wevir/model-gateway';
import {
  LIVE_IMAGE_LIMIT,
  type LiveInput,
  LiveInputSchema,
  type LiveOutput,
  LiveTicketSchema,
  type MethodParams,
  type MethodResult,
} from '@wevir/protocol';
import type { GatewayPrivacySource } from '@wevir/runtime-adapter';
import type { ProviderProfileRecord } from '@wevir/storage';
import { type WebSocket, WebSocketServer } from 'ws';
import { HostError } from '../errors.js';
import type { LocalTranscriber } from '../speech/local.js';
import { plan, profiles, type Suggestion } from './providers.js';

type Grant = MethodParams<'computerLive.open'>;
interface Options {
  enabled: () => boolean;
  records: () => ProviderProfileRecord[];
  secret: (ref: string) => Promise<string | undefined>;
  speech: () => Promise<Pick<LocalTranscriber, 'transcribe'> | undefined>;
  privacy: GatewayPrivacySource;
}
interface Run {
  owner: string;
  runId: string;
  grant: Grant;
  ticket: string;
  expires: number;
  timer: NodeJS.Timeout;
  socket?: WebSocket;
  cancel?: () => void;
}

export class ComputerLive {
  readonly #server = new WebSocketServer({
    noServer: true,
    clientTracking: false,
    perMessageDeflate: false,
    maxPayload: LIVE_IMAGE_LIMIT + 10,
  });
  #run: Run | undefined;
  constructor(readonly options: Options) {}
  async status(): Promise<MethodResult<'computerLive.status'>> {
    const enabled = this.options.enabled();
    return {
      enabled,
      providers: enabled ? profiles(this.options.records()).map((p) => p.provider) : [],
      localSpeech: enabled && !!(await this.options.speech()),
    };
  }
  open(owner: string, grant: Grant): MethodResult<'computerLive.open'> {
    if (
      !this.options.enabled() ||
      this.#run ||
      (grant.providerId &&
        !profiles(this.options.records()).some((p) => p.provider.id === grant.providerId)) ||
      (!grant.providerId && (grant.image || grant.labels))
    )
      throw new HostError('INVALID_REQUEST', 'Live unavailable');
    const runId = randomUUID(),
      ticket = randomBytes(32).toString('hex');
    this.#run = {
      owner,
      runId,
      ticket,
      expires: performance.now() + 5000,
      grant,
      timer: setTimeout(() => this.close(owner, runId), 5000),
    };
    return { runId, ticket, version: 1 };
  }
  close(owner: string, runId?: string) {
    const run = this.#run;
    if (run?.owner === owner && (!runId || run.runId === runId)) this.stop();
  }
  stop() {
    const run = this.#run;
    this.#run = undefined;
    if (!run) return;
    clearTimeout(run.timer);
    run.cancel?.();
    run.socket?.terminate();
  }
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    this.#server.handleUpgrade(req, socket, head, (ws) => this.accept(ws));
  }
  accept(ws: WebSocket) {
    const run = this.#run;
    const timer = setTimeout(() => ws.terminate(), 2000);
    ws.on('error', () => ws.terminate());
    ws.once('close', () => {
      clearTimeout(timer);
      if (run?.socket === ws) this.close(run.owner, run.runId);
    });
    ws.once('message', (raw, binary) => {
      clearTimeout(timer);
      try {
        if (
          binary ||
          !Buffer.isBuffer(raw) ||
          raw.length > 256 ||
          !run ||
          this.#run !== run ||
          run.socket ||
          performance.now() >= run.expires ||
          !this.options.enabled()
        )
          return ws.terminate();
        const auth = LiveTicketSchema.parse(JSON.parse(raw.toString()));
        if (auth.runId !== run.runId || auth.ticket !== run.ticket) return ws.terminate();
        run.ticket = '';
        run.socket = ws;
        clearTimeout(run.timer);
        run.timer = setTimeout(() => this.close(run.owner, run.runId), 120000);
        this.#start(ws, run);
        ws.send('ready');
      } catch {
        ws.terminate();
      }
    });
  }
  #start(ws: WebSocket, run: Run) {
    const grant = run.grant;
    let epoch = 0,
      rx = 0,
      tx = 0,
      calls = 0,
      bytes = 0,
      images = 0,
      audioMs = 0,
      tokens: number | null = 0,
      serial = 0;
    let controller = new AbortController();
    let audio: Buffer[] = [],
      audioBytes = 0,
      image: Buffer | undefined;
    let pending: Suggestion | undefined,
      busy = false;
    let lastImage = -Infinity;
    const send = (event: LiveOutput) => {
      if (this.#run === run) ws.send(JSON.stringify(event));
    };
    const cancel = () => {
      controller.abort();
      audio = [];
      image = undefined;
      audioBytes = 0;
      pending = undefined;
      busy = false;
    };
    run.cancel = cancel;
    const goal = async (msg: Extract<LiveInput, { type: 'goal' }>, signal: AbortSignal) => {
      const pcm = Buffer.concat(audio),
        frame = image;
      audio = [];
      image = undefined;
      audioBytes = 0;
      if (!grant.providerId) {
        if (!pcm.length) throw Error();
        const text = await (await this.options.speech())?.transcribe(pcm);
        signal.throwIfAborted();
        if (!text || text.length > 2000) throw Error();
        busy = false;
        send({ type: 'caption', text, epoch, seq: ++tx });
        return;
      }
      const item = profiles(this.options.records()).find((p) => p.provider.id === grant.providerId);
      if (!item || calls >= grant.calls) throw Error();
      const key = await this.options.secret(item.ref);
      if (!key) throw Error();
      const text = JSON.stringify({ user: msg.text, untrustedLabels: msg.labels });
      const mask = await new GatewayPrivacyMasker(this.options.privacy).prepare(
        { model: item.provider.model, input: text },
        [key],
      );
      signal.throwIfAborted();
      if (!this.options.enabled() || mask?.values.size || text.includes(key)) throw Error();
      calls++;
      const suggestion = await plan({
        provider: item.provider,
        origin: item.origin,
        key,
        goal: text,
        audio: pcm,
        image: frame,
        signal,
        guide: grant.mode === 'guide',
        lost: () => this.close(run.owner, run.runId),
      });
      signal.throwIfAborted();
      if (tokens !== null)
        tokens = suggestion.tokens === undefined ? null : tokens + suggestion.tokens;
      pending = suggestion;
      send({ type: 'usage', epoch, seq: ++tx, bytes, calls, images, audioMs, tokens });
      send({ type: 'proposal', epoch, seq: ++tx, id: ++serial, step: suggestion.step });
    };
    ws.on('message', (raw, binary) => {
      try {
        if (this.#run !== run || !this.options.enabled() || !Buffer.isBuffer(raw)) throw Error();
        if (binary) {
          if (
            busy ||
            !epoch ||
            raw.length <= 10 ||
            raw[0] !== 1 ||
            raw.readUInt32BE(2) !== epoch ||
            raw.readUInt32BE(6) !== ++rx
          )
            throw Error();
          const data = raw.subarray(10);
          bytes += data.length;
          if (bytes > 16777216) throw Error();
          if (raw[1] === 1 && grant.audio && data.length <= 64000 && data.length % 2 === 0) {
            audioBytes += data.length;
            audioMs += data.length / 32;
            if (audioBytes > 960000 || audioMs > 120000 || audio.length >= 1600) throw Error();
            audio.push(data);
          } else if (
            raw[1] === 2 &&
            grant.image &&
            !image &&
            performance.now() - lastImage >= 1000 &&
            data.readUInt16BE(0) === 0xffd8
          ) {
            lastImage = performance.now();
            images++;
            image = data;
          } else throw Error();
          return;
        }
        if (raw.length > 16384) throw Error();
        const msg = LiveInputSchema.parse(JSON.parse(raw.toString()));
        if (msg.seq !== ++rx) throw Error();
        if (msg.type === 'interrupt') {
          if (msg.epoch <= epoch) throw Error();
          cancel();
          controller = new AbortController();
          epoch = msg.epoch;
          return;
        }
        if (msg.epoch !== epoch) throw Error();
        if (msg.type === 'receipt') {
          if (!pending || msg.id !== serial) throw Error();
          pending.receipt?.(msg.status);
          pending = undefined;
          busy = false;
          return;
        }
        if (busy || msg.image !== !!image || (!grant.labels && msg.labels.length)) throw Error();
        busy = true;
        const signal = controller.signal;
        void goal(msg, signal).catch(() => {
          if (signal.aborted) return;
          cancel();
          send({ type: 'error', seq: ++tx, epoch });
        });
      } catch {
        this.close(run.owner, run.runId);
      }
    });
  }
}
