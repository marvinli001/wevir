import { describe, expect, it, vi } from 'vitest';

const cache = vi.hoisted(() => ({
  loadDraft: vi.fn(),
  saveDraft: vi.fn(async () => {}),
  forgetDrafts: vi.fn(async () => {}),
}));
vi.mock('../lib/cache-store', () => ({ openComputerCache: async () => cache }));

import {
  forgetDrafts,
  insertDraft,
  loadDraft,
  readDraftState,
  watchDraft,
  writeDraft,
} from './drafts';

describe('draft scope removal', () => {
  it('discards a late read from a forgotten computer without clearing another scope', async () => {
    cache.loadDraft.mockResolvedValueOnce(
      JSON.stringify({ v: 1, text: 'Independent draft', uncertain: false }),
    );
    await loadDraft('independent/session');
    let release = (_value: string) => {};
    cache.loadDraft.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );
    const loading = loadDraft('forgotten/session');
    await vi.waitFor(() => expect(cache.loadDraft).toHaveBeenCalledTimes(2));
    await forgetDrafts('forgotten');
    release(JSON.stringify({ v: 1, text: 'Old private draft', uncertain: false }));
    expect(await loading).toEqual({ text: '', uncertain: false });
    expect(readDraftState('forgotten/session')).toEqual({ text: '', uncertain: false });
    expect(readDraftState('independent/session').text).toBe('Independent draft');
  });
});

it('only inserts into the mounted writable draft, preserving uncertain submissions', async () => {
  const key = 'computer-a/session';
  const result = vi.fn();
  const off = watchDraft(key, result, true);
  await writeDraft(key, 'note');
  expect(insertDraft('computer-b/session', () => 'other')).toBe('draft.failed');
  expect(insertDraft(key, (text) => `${text} quote`)).toBeUndefined();
  expect(result.mock.calls[0]?.[0].text).toBe('note quote');
  expect(insertDraft(key, () => undefined)).toBe('reading.limit');
  await writeDraft(key, 'sending', true);
  expect(insertDraft(key, () => 'replacement')).toBe('draft.sendUnknown');
  expect(readDraftState(key).text).toBe('sending');
  off();
  expect(insertDraft(key, () => 'after')).toBe('draft.failed');
});
