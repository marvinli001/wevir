import { randomUUID } from 'node:crypto';

/** CSP 不管框架自身的导航。按 frameTreeNodeId 绑定首次加载，跨进程跳转也不能进入 /files/。 */
export class PreviewGuard {
  readonly #pages = new Map<string, { owner: number; html: string }>();
  readonly #frames = new Map<number, Map<number, string>>();

  register(owner: number, html: string, liveFrames: number[]): string {
    const frames = this.#frames.get(owner) ?? new Map<number, string>();
    for (const id of frames.keys()) {
      if (!liveFrames.includes(id)) frames.delete(id);
    }
    this.#frames.set(owner, frames);
    const url = `wevir-preview://sandbox/${randomUUID()}`;
    this.#pages.set(url, { owner, html });
    setTimeout(() => this.#pages.delete(url), 30_000).unref();
    return url;
  }

  begin(owner: number, frame: number, url: string): void {
    const frames = this.#frames.get(owner);
    if (frames && !frames.has(frame) && this.#pages.get(url)?.owner === owner)
      frames.set(frame, url);
  }

  blocks(owner: number, frame: number | undefined, url: string): boolean {
    const bound = frame === undefined ? undefined : this.#frames.get(owner)?.get(frame);
    if (bound !== undefined) return bound !== url || !this.#pages.has(url);
    return url.startsWith('wevir-preview:');
  }

  take(url: string): string | undefined {
    const page = this.#pages.get(url);
    this.#pages.delete(url);
    return page?.html;
  }

  forget(owner: number): void {
    this.#frames.delete(owner);
    for (const [url, page] of this.#pages) {
      if (page.owner === owner) this.#pages.delete(url);
    }
  }
}
