import type { WevirClient } from '@wevir/client-sdk';
import { type MethodParams, type SessionId, workGroupKey } from '@wevir/protocol';
import { createContext, useContext, useEffect, useState } from 'react';
import { useTranscriptSessionId } from './fold-state';
import type { WorkEntry } from './tool-model';

type Segment = MethodParams<'session.workGroupSummaries'>['segments'][number];
type Client = Pick<WevirClient, 'request' | 'onWorkGroupSummaryUpdated'>;
type Listener = (summary: string) => void;

export const WorkGroupClient = createContext<Client | undefined>(undefined);
const stores = new WeakMap<Client, WorkGroupSummaryStore>();

export function summarySegment(entries: readonly WorkEntry[]) {
  const tools = entries.filter((entry) => entry.type === 'tool');
  const first = tools[0];
  if (
    !first ||
    tools.length > 512 ||
    tools.some(
      (tool) =>
        tool.status === 'running' ||
        tool.status === 'awaiting_approval' ||
        tool.status === 'unknown',
    )
  )
    return;
  if (
    tools.length === 1 &&
    first.display.kind === 'read' &&
    (first.display.paths?.length ?? 0) <= 1
  )
    return;
  const thinking = entries.find((entry) => entry.type === 'reasoning')?.text.slice(0, 512);
  return { toolCallIds: tools.map((tool) => tool.toolCallId), thinking };
}

export class WorkGroupSummaryStore {
  readonly #cache = new Map<string, string>();
  readonly #asked = new Map<string, number>();
  readonly #listeners = new Map<string, Set<Listener>>();
  readonly #batches = new Map<SessionId, Map<string, Segment>>();

  constructor(private readonly client: Client) {
    client.onWorkGroupSummaryUpdated(({ sessionId, segmentKey, summary }) =>
      this.#put(sessionId, segmentKey, summary),
    );
  }

  #put(sessionId: SessionId, key: string, text: string) {
    const id = `${sessionId}:${key}`;
    this.#asked.delete(id);
    this.#cache.delete(id);
    this.#cache.set(id, text);
    if (this.#cache.size > 2048) this.#cache.delete(this.#cache.keys().next().value as string);
    for (const listener of this.#listeners.get(id) ?? []) listener(text);
  }

  watch(sessionId: SessionId, segment: Segment, listener: Listener) {
    const id = `${sessionId}:${segment.segmentKey}`;
    const listeners = this.#listeners.get(id) ?? new Set<Listener>();
    this.#listeners.set(id, listeners);
    listeners.add(listener);
    const cached = this.#cache.get(id);
    if (cached) {
      this.#cache.delete(id);
      this.#cache.set(id, cached);
      listener(cached);
    } else if ((this.#asked.get(id) ?? 0) <= Date.now()) {
      let batch = this.#batches.get(sessionId);
      if (!batch) {
        batch = new Map();
        this.#batches.set(sessionId, batch);
        setTimeout(() => this.#flush(sessionId), 40);
      }
      batch.set(segment.segmentKey, segment);
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        this.#listeners.delete(id);
        this.#batches.get(sessionId)?.delete(segment.segmentKey);
        this.#asked.delete(id);
      }
    };
  }

  #flush(sessionId: SessionId) {
    const batch = this.#batches.get(sessionId);
    this.#batches.delete(sessionId);
    if (!batch) return;
    const missing = [...batch.values()].filter(
      (s) => !this.#cache.has(`${sessionId}:${s.segmentKey}`),
    );
    for (let start = 0; start < missing.length; start += 12) {
      const segments = missing.slice(start, start + 12);
      for (const segment of segments)
        this.#asked.set(`${sessionId}:${segment.segmentKey}`, Date.now() + 60000);
      void this.client
        .request('session.workGroupSummaries', { sessionId, segments, generate: true })
        .then(({ summaries }) => {
          for (const [key, text] of Object.entries(summaries)) this.#put(sessionId, key, text);
        })
        .catch(() => {
          for (const segment of segments) this.#asked.delete(`${sessionId}:${segment.segmentKey}`);
        });
    }
  }
}

export function useWorkGroupSummary(entries: readonly WorkEntry[] | undefined) {
  const client = useContext(WorkGroupClient);
  const sessionId = useTranscriptSessionId() as SessionId | undefined;
  const segment = client && entries ? summarySegment(entries) : undefined;
  const ids = segment && JSON.stringify(segment.toolCallIds);
  const thinking = segment?.thinking;
  const [hit, setHit] = useState<{
    client: Client;
    sessionId: SessionId;
    ids: string;
    text: string;
  }>();
  useEffect(() => {
    if (!client || !sessionId || !ids) return;
    const toolCallIds: string[] = JSON.parse(ids);
    let active = true;
    let stop: (() => void) | undefined;
    void workGroupKey(toolCallIds)
      .then((segmentKey) => {
        if (!active) return;
        let store = stores.get(client);
        if (!store) {
          store = new WorkGroupSummaryStore(client);
          stores.set(client, store);
        }
        stop = store.watch(sessionId, { segmentKey, toolCallIds, thinking }, (text) =>
          setHit({ client, sessionId, ids, text }),
        );
      })
      .catch(() => {
        /* 不支持 Web Crypto 时保留统计。 */
      });
    return () => {
      active = false;
      stop?.();
    };
  }, [client, sessionId, ids, thinking]);
  return hit && hit.ids === ids && hit.client === client && hit.sessionId === sessionId
    ? hit.text
    : undefined;
}
