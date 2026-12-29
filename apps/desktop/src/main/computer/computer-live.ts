import { randomUUID } from 'node:crypto';
import {
  type ComputerAccessTier,
  type LiveStep,
  LiveStepSchema,
  type MethodParams,
} from '@wevir/protocol';
import type { ComputerHelper, HelperResult } from './helper.js';
import type { ComputerService } from './service.js';

export type LiveWindow = {
  pid: number;
  windowId: number;
  bundleId: string;
  tier: ComputerAccessTier;
  name: string;
};
export type LiveGrant = MethodParams<'computerLive.open'>;
export type Outcome = 'verified' | 'marked' | 'rejected' | 'unknown' | 'cancelled' | 'preview';
export type Approval = (step: LiveStep, window: LiveWindow) => Promise<boolean>;
const blocked =
  /password|passcode|credential|keychain|account recovery|authenticat|payment|purchase|checkout|transfer|wallet|bank|order|sign in|log in|验证码|密码|口令|凭据|身份验证|金融|银行|下单|转账|付款|支付|交易|购买|登录|授权|钥匙串|钱包|https?:|api[ _-]?key/i;
const confirm =
  /send|submit|post|share|publish|remove|delete|trash|install|upload|save|confirm|apply|accept|allow|subscribe|rename|move|create|run|like|cancel|agree|发送|发布|删除|清空|分享|共享|提交|回复|安装|设置|移除|上传|保存|确认|同意|允许|订阅|点赞|取消|重命名|移动|创建|运行|确定|继续|执行/i;

export function localStep(text: string, previous?: LiveStep): LiveStep | undefined {
  const input = text.trim().replace(/[。！]$/u, '');
  if (/^(只圈出来|只标记|mark only)$/i.test(input) && previous?.action === 'press')
    return {
      action: 'mark',
      target: previous.target,
      ...(previous.after && { after: previous.after }),
    };
  if (/^(向[上下]滚动|scroll (up|down))$/i.test(input))
    return { action: 'scroll', target: 'scroll', value: /上|up$/i.test(input) ? 'up' : 'down' };
  if (
    /不要|别|不许|禁止|不能|如果|或者|然后|再点|[“”"'‘’\n]|(?:don't|not|if|or|then)\b/i.test(input)
  )
    return;
  const match =
    /^(?:等([\p{L}\p{N} ]{1,40}?)后[，, ]*)?(点击|点|圈出|标记|等待|click |mark |wait for )([\p{L}\p{N} _-]{1,60})$/iu.exec(
      input,
    );
  if (!match?.[3]?.trim()) return;
  return {
    action: /^(圈|标|mark)/i.test(match[2] ?? '')
      ? 'mark'
      : /^(等待|wait)/i.test(match[2] ?? '')
        ? 'wait'
        : 'press',
    target: match[3].trim(),
    ...(match[1] && { after: match[1] }),
  };
}

export function policy(step: LiveStep, grant: LiveGrant, window: LiveWindow, local: boolean) {
  if (
    blocked.test(
      [window.bundleId, window.name, step.target, step.value, step.after, step.expect].join(' '),
    )
  )
    return 'deny';
  if (step.action === 'wait' || step.action === 'mark') return 'allow';
  if (
    grant.mode === 'guide' ||
    window.tier === 'read' ||
    (window.tier === 'click' && !['press', 'scroll'].includes(step.action))
  )
    return 'deny';
  if (step.action === 'scroll') return 'allow';
  if (!local || step.action !== 'press' || confirm.test(step.target)) return 'confirm';
  return 'allow';
}

export class LiveExecutor {
  readonly scope = randomUUID();
  #token = '';
  #release: (() => void) | undefined;
  #busy = false;
  #off: () => void;
  #issued = 0;
  #until = 0;
  constructor(
    readonly service: ComputerService,
    readonly helper: ComputerHelper,
    readonly lost: (stop: boolean) => void,
  ) {
    this.#off = helper.onEvent((event) => {
      if (
        event.event === 'escape' ||
        event.event === 'exit' ||
        (event.event === 'live_lost' && event.token === this.#token)
      )
        lost(true);
      if (event.event === 'live_takeover' && event.token === this.#token) lost(false);
    });
  }
  async open() {
    this.#release = this.service.reserveLive();
    const status = await this.helper.request('status');
    if (!this.#release || status.live !== 1 || !status.screenRecording || !status.accessibility)
      throw Error('Unavailable');
    const watch = await this.helper.request('watch_escape', { scope: this.scope, on: true });
    if (!this.#release || !watch.active) throw Error('Unavailable');
  }
  cancel() {
    this.#token = '';
    if (this.#release) void this.helper.request('live_cancel').catch(() => this.lost(true));
  }
  close() {
    this.#off();
    if (!this.#release) return;
    this.cancel();
    const release = this.#release;
    this.#release = undefined;
    void this.helper
      .request('watch_escape', { scope: this.scope, on: false })
      .then(release, release);
  }
  async begin(window: LiveWindow, grant: LiveGrant) {
    if (!this.#release) throw Error('Closed');
    this.#issued = 0;
    this.#until = performance.now() + 120000;
    const token = randomUUID();
    this.#token = token;
    await this.helper.request('live_begin', {
      scope: this.scope,
      token,
      pid: window.pid,
      windowId: window.windowId,
      allow: { [window.bundleId]: window.tier },
      mode: grant.mode === 'preview' ? 'operate' : grant.mode,
    });
    this.check(token);
    return token;
  }
  check(token: string) {
    if (!token || this.#token !== token || performance.now() >= this.#until) throw Error('Expired');
  }
  async context(token: string, grant: LiveGrant) {
    this.check(token);
    const params = { token, labels: grant.labels, inspect: true };
    const { result, image } = grant.image
      ? await this.helper.frame(params)
      : { result: await this.helper.request('live_frame', params), image: undefined };
    this.check(token);
    return { labels: (result.labels ?? []) as string[], image, fingerprint: result.fingerprint };
  }
  async execute(
    token: string,
    window: LiveWindow,
    grant: LiveGrant,
    raw: LiveStep,
    local: boolean,
    approve: Approval,
    basis?: unknown,
  ): Promise<Outcome> {
    const step = LiveStepSchema.parse(raw);
    this.check(token);
    const decision = policy(step, grant, window, local);
    if (decision === 'deny' || this.#busy || this.#issued >= 30) return 'rejected';
    this.#busy = true;
    let dispatched = false;
    try {
      const start = performance.now();
      for (let i = 0; performance.now() - start < 30000; i++) {
        this.check(token);
        const args = { token, scope: this.scope, ...step, poll: i % 4 !== 0, ocr: i % 8 === 0 };
        const obs: HelperResult = await this.helper.request('live_observe', args);
        this.check(token);
        if (obs.state === 'waiting') continue;
        if (obs.state === 'marked' || obs.state === 'verified') return obs.state;
        if (
          obs.state !== 'ready' ||
          !obs.id ||
          (!step.after && basis !== undefined && obs.fingerprint !== basis)
        )
          return 'rejected';
        if (decision === 'confirm' && grant.mode === 'operate') {
          if (!(await approve(step, window))) return 'cancelled';
          this.check(token);
        }
        this.#issued++;
        dispatched = true;
        const result = await this.helper.request('live_commit', {
          token,
          id: obs.id,
          dry: grant.mode === 'preview',
        });
        this.check(token);
        return result.state === 'verified' || result.state === 'preview' ? result.state : 'unknown';
      }
      return 'rejected';
    } catch {
      return dispatched ? 'unknown' : 'cancelled';
    } finally {
      this.#busy = false;
    }
  }
}
