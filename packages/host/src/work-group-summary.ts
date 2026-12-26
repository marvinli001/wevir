import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type MethodParams,
  type MethodResult,
  type NotificationParams,
  type SessionId,
  type ToolDisplay,
  type WevirEvent,
  workGroupKey,
} from '@wevir/protocol';
import type { TitleRequest } from '@wevir/runtime-adapter';
import type { Storage } from '@wevir/storage';
import type { EventStore } from './event-store.js';
import { redactSecrets } from './secret-patterns.js';
import { defaultPromptsDir } from './title.js';

type Query = MethodParams<'session.workGroupSummaries'>;
type Update = NotificationParams<'session.workGroupSummaryUpdated'>;
type Generate = (request: TitleRequest) => Promise<string>;
type Job = {
  sessionId: SessionId;
  segmentKey: string;
  input: string;
  generate: Generate;
  abort: AbortController;
};

export function loadWorkGroupInstructions(dir = defaultPromptsDir()): string {
  const text = readFileSync(join(dir, 'work-group-summary.md'), 'utf8')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();
  if (!text || text.includes('{{')) throw new Error('invalid work-group-summary.md');
  return text;
}

function excerpt(value: string, limit = 180) {
  return redactSecrets(value).text.replace(/\s+/g, ' ').trim().slice(0, limit);
}

interface Action {
  toolName: string;
  display: ToolDisplay;
  input?: unknown;
  failed?: boolean;
}

function compactAction({ toolName, display, input, failed }: Action) {
  const params: Record<string, string> = {};
  if (input && typeof input === 'object') {
    for (const key of ['path', 'file_path', 'command', 'query', 'pattern', 'url']) {
      const value = (input as Record<string, unknown>)[key];
      if (typeof value === 'string') params[key] = excerpt(value);
    }
  }
  return {
    toolName: excerpt(toolName, 80),
    kind: display.kind,
    failed,
    target: excerpt(
      display.paths?.slice(0, 3).join(', ') ||
        display.command ||
        display.query ||
        display.url ||
        display.summary ||
        '',
    ),
    summary: display.summary && excerpt(display.summary),
    params,
  };
}

export function summaryInput(
  events: readonly WevirEvent[],
  segment: Query['segments'][number],
  title: string,
): string | undefined {
  const actions = new Map<string, Action>();
  for (const event of events) {
    if (event.type === 'tool.started') {
      const { toolCallId, toolName, display, input } = event.payload;
      actions.set(toolCallId, { toolName, display, input });
    } else if (event.type === 'tool.updated') {
      const { toolCallId, display, input } = event.payload;
      const action = actions.get(toolCallId);
      if (!action) continue;
      if (display) action.display = display;
      if (input !== undefined) action.input = input;
    } else if (event.type === 'tool.finished') {
      const action = actions.get(event.payload.toolCallId);
      if (action && event.payload.status !== 'unknown')
        action.failed = event.payload.status !== 'completed';
    }
  }
  const { toolCallIds, thinking } = segment;
  if (!actions.size || actions.size !== toolCallIds.length) return;
  const tools = [];
  for (const id of toolCallIds) {
    const action = actions.get(id);
    if (!action || action.failed === undefined) return;
    if (
      actions.size === 1 &&
      action.display.kind === 'read' &&
      (action.display.paths?.length ?? 0) <= 1
    )
      return;
    if (tools.length < 24) tools.push(compactAction(action));
  }
  const context = { title: excerpt(title, 100), thinking: thinking && excerpt(thinking, 400) };
  while (tools.length) {
    const input = JSON.stringify({ ...context, tools });
    if (Buffer.byteLength(input) <= 6000) return input;
    tools.pop();
  }
  return;
}

export function parseWorkGroupSummary(raw: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !('summary' in parsed) ||
    typeof parsed.summary !== 'string' ||
    Object.keys(parsed).length !== 1
  )
    return;
  const text = parsed.summary
    .trim()
    .replace(/[。.]+$/u, '')
    .trim();
  if (
    !text ||
    text.length > 120 ||
    /[\r\n<>"“”`*#]|\[.*\]\(|调用工具|运行工具|其他步骤|思考了|(?:ran|called|used) (?:\d+ )?tools?|other steps|thought for/i.test(
      text,
    )
  )
    return;
  if (redactSecrets(text).count) return;
  if (/\p{Script=Han}/u.test(text)) {
    const length = Array.from(text).length;
    if (length < 8 || length > 22) return;
  } else if (/^[\x20-\x7e]+$/.test(text)) {
    const words = text.split(/\s+/).length;
    if (words < 4 || words > 10) return;
  }
  return text;
}

export class WorkGroupSummaries {
  readonly #listeners = new Set<(update: Update) => void>();
  readonly #pending = new Map<string, Job>();
  readonly #queue: Job[] = [];
  readonly #cooldown = new Map<string, number>();
  #active = 0;
  #failures = 0;
  #pausedUntil = 0;
  #closed = false;

  constructor(
    private readonly storage: Storage,
    private readonly events: EventStore,
    private readonly instructions?: string,
    private readonly enabled?: () => boolean,
  ) {}

  watch(listener: (update: Update) => void) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async read(
    { sessionId, segments, generate }: Query,
    run?: Generate,
  ): Promise<MethodResult<'session.workGroupSummaries'>> {
    const keys = await Promise.all(segments.map((s) => workGroupKey(s.toolCallIds)));
    if (this.#closed) return { summaries: {}, pending: [] };
    const valid = segments.filter((s, i) => s.segmentKey === keys[i]);
    const summaries = this.storage.workGroupSummaries.getMany(
      sessionId,
      valid.map((s) => s.segmentKey),
    );
    const pending = new Set<string>();
    if (!generate || !this.instructions || !run || this.enabled?.() === false)
      return { summaries, pending: [] };
    const now = Date.now();
    for (const [id, until] of this.#cooldown) if (until <= now) this.#cooldown.delete(id);
    for (const segment of valid) {
      const { segmentKey, toolCallIds } = segment;
      const id = `${sessionId}:${segmentKey}`;
      if (summaries[segmentKey]) continue;
      if (!this.#pending.has(id)) {
        if (
          this.#pausedUntil > now ||
          this.#cooldown.has(id) ||
          this.#queue.length >= 64 ||
          new Set(toolCallIds).size !== toolCallIds.length
        )
          continue;
        const events = this.events.readToolEvents(sessionId, toolCallIds);
        const input = summaryInput(
          events,
          segment,
          this.storage.sessions.get(sessionId)?.title ?? '',
        );
        if (!input) continue;
        const job = { sessionId, segmentKey, input, generate: run, abort: new AbortController() };
        this.#pending.set(id, job);
        this.#queue.push(job);
      }
      pending.add(segmentKey);
    }
    this.#drain();
    return { summaries, pending: [...pending] };
  }

  #drain() {
    while (this.#active < 2 && this.#queue.length) {
      const job = this.#queue.shift();
      if (!job) break;
      const id = `${job.sessionId}:${job.segmentKey}`;
      if (
        this.#closed ||
        job.abort.signal.aborted ||
        this.enabled?.() === false ||
        Date.now() < this.#pausedUntil
      ) {
        this.#pending.delete(id);
        continue;
      }
      this.#active++;
      void this.#run(job, id).finally(() => {
        this.#pending.delete(id);
        this.#active--;
        this.#drain();
      });
    }
  }

  async #run({ sessionId, segmentKey, input, generate, abort }: Job, id: string) {
    if (!this.instructions) return;
    const timer = setTimeout(() => abort.abort(new Error('timeout')), 25000);
    const { signal } = abort;
    try {
      const output = await Promise.race([
        generate({
          instructions: this.instructions,
          input,
          signal,
          outputSchema: {
            type: 'object',
            properties: { summary: { type: 'string' } },
            required: ['summary'],
            additionalProperties: false,
          },
        }),
        new Promise<never>((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
        ),
      ]);
      if (signal.aborted || this.enabled?.() === false) return;
      const summary = parseWorkGroupSummary(output);
      if (!summary) throw new Error('invalid summary');
      this.storage.workGroupSummaries.put(sessionId, segmentKey, summary);
      this.#failures = 0;
      for (const listener of this.#listeners) listener({ sessionId, segmentKey, summary });
    } catch {
      if (this.#closed || signal.reason?.name === 'AbortError') return;
      this.#cooldown.set(id, Date.now() + 600000);
      if (++this.#failures >= 3) {
        this.#pausedUntil = Date.now() + 300000;
        this.#failures = 0;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  forget(sessionId: SessionId) {
    for (const job of this.#pending.values()) if (job.sessionId === sessionId) job.abort.abort();
  }

  close() {
    this.#closed = true;
    this.#listeners.clear();
    for (const job of this.#pending.values()) job.abort.abort();
  }
}
