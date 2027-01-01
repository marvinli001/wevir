import type { Session } from '@wevir/protocol';
import { describe, expect, it, vi } from 'vitest';
import { alongside, SessionStarts } from './start-session-model';

describe('alongside', () => {
  it('side 先开始、与 main 同时进行，main 成功后等 side 做完', async () => {
    const log: string[] = [];
    let finishSide: () => void = () => {};
    const side = () =>
      new Promise<void>((resolve) => {
        log.push('side started');
        finishSide = () => {
          log.push('side done');
          resolve();
        };
      });
    const main = async () => {
      log.push('main');
      finishSide();
    };
    await alongside(main, side);
    expect(log).toEqual(['side started', 'main', 'side done']);
  });

  it('main 失败时直接抛出，不等 side', async () => {
    const side = () => new Promise<void>(() => {});
    await expect(
      alongside(async () => {
        throw new Error('send failed');
      }, side),
    ).rejects.toThrow('send failed');
    await expect(alongside(async () => {}, undefined)).resolves.toBeUndefined();
  });
});

describe('后台派发', () => {
  const models = ['a', 'b', 'c'].map((modelId) => ({ providerId: 'source', modelId }));
  const session = (id: string) => ({ id }) as Session;

  it('三个模型独立开始、独立完成，创建失败只重试该模型，连续点击不重入', async () => {
    const starts = new SessionStarts();
    const slow = Promise.withResolvers<Session>();
    const completed = vi.fn();
    const create = vi.fn(async ({ modelId }: { modelId: string }) => {
      if (modelId === 'b') return slow.promise;
      return session(modelId);
    });
    starts.launch({
      models,
      title: 'first',
      create,
      completed,
      failed: String,
      prepare: async () => {},
      deliver: async () => {},
    });
    expect(create.mock.calls.map(([m]) => m.modelId)).toEqual(['a', 'b', 'c']);
    expect(starts.jobs.get()).toHaveLength(3);
    await vi.waitFor(() => expect(completed).toHaveBeenCalledTimes(2));
    expect(completed).toHaveBeenCalledWith(session('a'), true);
    slow.reject('busy');
    await vi.waitFor(() => expect(starts.jobs.get()[0]?.failure?.reason).toBe('busy'));
    const [job] = starts.jobs.get();
    expect(job?.model).toEqual(models[1]);
    create.mockResolvedValueOnce(session('b'));
    job?.failure?.retry();
    job?.failure?.retry();
    await vi.waitFor(() => expect(starts.jobs.get()).toHaveLength(0));
    expect(create.mock.calls.map(([m]) => m.modelId)).toEqual(['a', 'b', 'c', 'b']);
    expect(completed).toHaveBeenCalledWith(session('b'), false);
  });

  it('准备失败不重建工作树，发送失败不重跑准备命令，重用同一条消息的 ID', async () => {
    const starts = new SessionStarts();
    const create = vi.fn(async () => session('a'));
    const prepare = vi.fn(async () => {}).mockRejectedValueOnce('setup');
    const deliver = vi.fn(async () => {}).mockRejectedValueOnce('send');
    starts.launch({
      models: models.slice(0, 1),
      title: '',
      create,
      prepare,
      deliver,
      completed: vi.fn(),
      failed: String,
    });
    for (const failure of ['setup', 'send']) {
      await vi.waitFor(() => expect(starts.jobs.get()[0]?.failure?.reason).toBe(failure));
      starts.jobs.get()[0]?.failure?.retry();
    }
    await vi.waitFor(() => expect(starts.jobs.get()).toHaveLength(0));
    expect(create).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(deliver.mock.calls[0]).toEqual(deliver.mock.calls[1]);
  });
});
