import type { UserImagePart } from '@wevir/protocol';
import { describe, expect, it, vi } from 'vitest';
import {
  forgetAttachments,
  readAttachments,
  transferPhotos,
  updateAttachments,
  watchAttachments,
} from './attachment-store';

const photo = (key: string) => ({ key, uri: `file:///${key}.jpg`, uploading: false });

describe('draft photos', () => {
  it('keeps photos for a draft after its page stops watching', () => {
    const stop = watchAttachments('mac/ses_a', () => {});
    updateAttachments('mac/ses_a', (current) => [...current, photo('one')]);
    stop();
    expect(readAttachments('mac/ses_a').map((a) => a.key)).toEqual(['one']);
    expect(readAttachments('mac/ses_b')).toEqual([]);
    updateAttachments('mac/ses_a', () => []);
    expect(readAttachments('mac/ses_a')).toEqual([]);
  });

  it('clears only the forgotten computer and tells its watchers', () => {
    updateAttachments('old/ses_a', () => [photo('old')]);
    updateAttachments('other/ses_a', () => [photo('other')]);
    const listener = vi.fn();
    const stop = watchAttachments('old/ses_a', listener);
    forgetAttachments('old');
    stop();
    expect(listener).toHaveBeenCalledOnce();
    expect(readAttachments('old/ses_a')).toEqual([]);
    expect(readAttachments('other/ses_a').map((a) => a.key)).toEqual(['other']);
  });
});

it('uploads two at a time, skips removed entries and retains only failed data for retry', async () => {
  const key = 'mac/photos';
  const entries = ['one', 'two', 'three', 'four'].map((data) => ({
    ...photo(data),
    data,
    uploading: true,
  }));
  updateAttachments(key, () => entries);
  const first = Promise.withResolvers<UserImagePart>();
  const second = Promise.withResolvers<UserImagePart>();
  const image = { type: 'image', size: 3 } as UserImagePart;
  const upload = vi.fn(async (_mime: string, data: string) =>
    data === 'one' ? first.promise : data === 'two' ? second.promise : image,
  );
  const error = vi.fn();
  const batch = transferPhotos(key, entries, upload, error);
  expect(upload).toHaveBeenCalledTimes(2);
  updateAttachments(key, (current) => current.filter((a) => a.key !== 'one' && a.key !== 'three'));
  second.reject(Error('offline'));
  first.resolve(image);
  await batch;
  expect(upload.mock.calls.map((c) => c[1])).toEqual(['one', 'two', 'four']);
  expect(error).toHaveBeenCalledOnce();
  const [failed, ready] = readAttachments(key);
  expect(failed).toMatchObject({ key: 'two', data: 'two', failed: true, uploading: false });
  expect(ready).toEqual({ ...photo('four'), image });
  if (!failed) throw Error('missing failed photo');
  await transferPhotos(key, [failed], async () => image, error);
  expect(readAttachments(key)).toEqual([{ ...photo('two'), image }, ready]);
});
