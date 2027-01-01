// 新建会话的流程里不依赖界面的部分（start-session.ts）。

import type { Session } from '@wevir/protocol';
import { createStore } from '@/lib/store';
import type { ModelChoice } from './model-picker';

interface StartJob {
  id: string;
  model: ModelChoice;
  title: string;
  failure?: { reason: string; retry(): void; dismiss(): void };
}

interface StartBatch {
  models: ModelChoice[];
  title: string;
  create(model: ModelChoice): Promise<Session>;
  prepare(session: Session): Promise<void>;
  deliver(session: Session, messageId: string): Promise<void>;
  completed(session: Session, primary: boolean): void;
  failed(error: unknown): string;
}

/** 与工作台同寿命。每个模型独立推进，只有失败的步骤可以重试。 */
export class SessionStarts {
  readonly jobs = createStore<readonly StartJob[]>([]);

  launch(batch: StartBatch) {
    batch.models.forEach((model, index) => {
      const job = { id: crypto.randomUUID(), model, title: batch.title };
      let session: Session | undefined;
      let prepared = false;
      const remove = () => this.jobs.set((jobs) => jobs.filter((item) => item.id !== job.id));
      const run = async () => {
        try {
          session ??= await batch.create(model);
          if (!prepared) {
            await batch.prepare(session);
            prepared = true;
          }
          await batch.deliver(session, job.id);
        } catch (error) {
          const failed = {
            ...job,
            failure: {
              reason: batch.failed(error),
              retry: () => {
                if (!this.jobs.get().includes(failed)) return;
                this.jobs.set((jobs) => jobs.map((item) => (item === failed ? job : item)));
                void run();
              },
              dismiss: remove,
            },
          };
          this.jobs.set((jobs) => jobs.map((item) => (item === job ? failed : item)));
          return;
        }
        remove();
        batch.completed(session, index === 0);
      };
      this.jobs.set((jobs) => [...jobs, job]);
      void run();
    });
  }
}

/** 先开始 `side`（不会失败的，如重读列表）再做 `main`；`main` 成功后等 `side` 做完，失败时直接抛出、不等。 */
export async function alongside(
  main: () => Promise<void>,
  side: (() => Promise<void>) | undefined,
): Promise<void> {
  const done = side?.();
  await main();
  await done;
}
