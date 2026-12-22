import { createInterface } from 'node:readline';
import {
  DEFAULT_REMOTE_SETTINGS,
  DEVICE_ASSIGNABLE_PERMISSIONS,
  DeviceIdSchema,
  DeviceNameSchema,
  type PairingRequest,
  RelayUrlSchema,
  relayConfigured,
  WebClientUrlSchema,
  webClientUrl,
} from '@wevir/protocol';
import { renderUnicodeCompact } from 'uqr';
import { type Context, requireFeature, withClient } from '../context.js';
import { CliError, EXIT, UsageError } from '../errors.js';
import { formatTime, table } from '../format.js';
import { t } from '../i18n/index.js';

function address(value: string, web: boolean): string {
  const schema = web ? WebClientUrlSchema : RelayUrlSchema;
  if (schema.safeParse(value).success) {
    const url = new URL(value);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (
      (local || url.protocol === (web ? 'https:' : 'wss:')) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    ) {
      return url.href.replace(/\/+$/, '');
    }
  }
  throw new UsageError(t('hostRemote.address'));
}

export function hostRemote(
  ctx: Context,
  action: string,
  relay: string | undefined,
  web: string | undefined,
  json: boolean,
) {
  if (
    action === 'enable'
      ? !relay || json
      : !['status', 'disable'].includes(action) ||
        relay !== undefined ||
        web !== undefined ||
        (action !== 'status' && json)
  )
    throw new UsageError(t('cmd.host.remote.usage'));
  return withClient(ctx, async (client) => {
    requireFeature(client, 'remote_relay');
    const remote =
      (await client.request('settings.get')).settings.remote ?? DEFAULT_REMOTE_SETTINGS;
    if (action === 'status') {
      const status = await client.request('remote.status');
      const url = webClientUrl(remote);
      ctx.print(
        json
          ? JSON.stringify({ ...status, enabled: remote.enabled, webUrl: url }, null, 2)
          : table(
              ['', ''],
              [
                [t('hostRemote.access'), remote.enabled ? 'on' : 'off'],
                [
                  t('hostRemote.relay'),
                  status.relay ? `${status.relay.url} (${status.relay.state})` : 'off',
                ],
                ['Web', url],
                [t('hostRemote.direct'), status.listening ? String(status.port) : 'off'],
                [t('hostRemote.connections'), String(status.connections)],
                ...(status.relay?.error
                  ? [[t('hostRemote.error'), status.relay.error.reason]]
                  : []),
              ],
            )
              .split('\n')
              .slice(1)
              .join('\n'),
      );
      return EXIT.ok;
    }
    const next = { ...remote, enabled: action === 'enable' };
    if (relay !== undefined) {
      requireFeature(client, 'remote_web');
      next.relay =
        relay === 'official'
          ? { enabled: true, mode: 'official' }
          : { enabled: true, mode: 'custom', url: address(relay, false) };
      if (web !== undefined) next.web = { ...remote.web, url: address(web, true) };
    }
    await client.request('settings.update', { settings: { remote: next } });
    ctx.print(
      next.enabled
        ? t('hostRemote.enabled', { relay: relayConfigured(next) ?? '' })
        : t('hostRemote.disabled'),
    );
    return EXIT.ok;
  });
}

// 名称由对端提供，不能让控制字符伪造终端提示。
function displayName(name: string): string {
  return name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ');
}

export function hostDevices(
  ctx: Context,
  action: string,
  rawId: string | undefined,
  name: string | undefined,
  grant: string | undefined,
  remove: string | undefined,
  json: boolean,
) {
  const updating = name !== undefined || grant !== undefined || remove !== undefined;
  const id = DeviceIdSchema.safeParse(rawId);
  if (
    !['list', 'update', 'revoke'].includes(action) ||
    (action === 'list' ? rawId !== undefined : !id.success || json) ||
    (action === 'update') !== updating ||
    (name !== undefined && !DeviceNameSchema.safeParse(name.trim()).success) ||
    (grant !== undefined && grant === remove)
  )
    throw new UsageError(t('cmd.host.devices.usage'));
  for (const permission of [grant, remove]) {
    if (permission !== undefined && !DEVICE_ASSIGNABLE_PERMISSIONS.some((p) => p === permission))
      throw new UsageError(
        t('hostRemote.permission', { permissions: DEVICE_ASSIGNABLE_PERMISSIONS.join(', ') }),
      );
  }
  return withClient(ctx, async (client) => {
    requireFeature(client, 'remote_devices');
    if (action === 'revoke' && id.success) {
      await client.request('device.revoke', { id: id.data });
      ctx.print(t('hostRemote.revoked', { id: id.data }));
      return EXIT.ok;
    }
    const { devices } = await client.request('device.list');
    if (action === 'list') {
      ctx.print(
        json
          ? JSON.stringify(devices, null, 2)
          : table(
              [
                'ID',
                t('hostRemote.name'),
                t('hostRemote.platform'),
                t('hostRemote.state'),
                t('hostRemote.permissions'),
                t('hostRemote.seen'),
              ],
              devices.map((d) => [
                d.id,
                displayName(d.name),
                d.platform,
                d.status,
                d.permissions.join(', '),
                formatTime(d.lastSeenAt),
              ]),
            ),
      );
      return EXIT.ok;
    }
    const device = devices.find((d) => d.id === rawId);
    if (!device) throw new CliError(t('hostRemote.notFound'));
    const permissions = new Set(device.permissions);
    if (grant !== undefined) permissions.add(grant);
    if (remove !== undefined) permissions.delete(remove);
    const result = await client.request('device.update', {
      id: device.id,
      ...(name !== undefined && { name: name.trim() }),
      ...((grant !== undefined || remove !== undefined) && { permissions: [...permissions] }),
    });
    ctx.print(
      `${result.device.id}  ${displayName(result.device.name)}  ${result.device.permissions.join(', ')}`,
    );
    return EXIT.ok;
  });
}

export function hostPair(ctx: Context, web: boolean, qr: boolean) {
  if (!web) throw new UsageError(t('cmd.host.pair.usage'));
  if (!ctx.io.stdin.isTTY || !ctx.io.stdout.isTTY) throw new CliError(t('hostRemote.tty'));
  return withClient(ctx, async (client) => {
    requireFeature(client, 'remote_web');
    const status = await client.request('remote.status');
    if (status.relay?.state !== 'connected') throw new CliError(t('hostRemote.offline'));
    const offer = await client.request('pairing.start', { web: true }, { queue: false });
    let pending: PairingRequest | undefined;
    let ended = false;
    let responding = false;
    let resolve!: (code: number) => void;
    let reject!: (error: unknown) => void;
    const result = new Promise<number>((accept, fail) => {
      resolve = accept;
      reject = fail;
    });
    const input = createInterface({ input: ctx.io.stdin, output: ctx.io.stdout, terminal: true });
    const cancel = () => reject(new CliError(t('prompt.cancelled'), undefined, EXIT.interrupted));
    input.on('SIGINT', cancel);
    input.on('close', cancel);
    const interrupt = ctx.io.onInterrupt(cancel);
    const unwatch = client.onRemoteDevicesChanged((event) => {
      if (event?.kind === 'pairing_request' && event.request.pairingId === offer.pairingId) {
        pending = event.request;
        if (pending.platform !== 'web') {
          reject(new CliError(t('hostRemote.notWeb')));
          return;
        }
        if (input.line) input.write(null, { ctrl: true, name: 'u' });
        ctx.print(
          t('hostRemote.approve', { name: displayName(pending.name), platform: pending.platform }),
        );
      }
      if (event?.kind === 'pairing_ended' && event.ended.pairingId === offer.pairingId) {
        ended = true;
        // Host 先发 ended 再回 respond。自己作答时等结果，才能拿到设备 ID。
        if (responding && ['paired', 'denied'].includes(event.ended.reason)) return;
        reject(new CliError(t('hostRemote.ended', { reason: event.ended.reason })));
      }
    });
    const disconnect = client.onStateChange((state) => {
      if (state.status !== 'connected') reject(new CliError(t('hostRemote.disconnected')));
    });
    input.on('line', (line) => {
      if (!pending || ended || responding) return;
      responding = true;
      const allow = /^(y|yes)$/i.test(line.trim());
      client
        .request('pairing.respond', { requestId: pending.requestId, allow }, { queue: false })
        .then(({ device }) => {
          if (device) ctx.print(t('hostRemote.paired', { id: device.id }));
          else ctx.print(t('hostRemote.denied'));
          resolve(device ? EXIT.ok : EXIT.failure);
        }, reject);
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      ctx.print(offer.uri);
      if (qr) ctx.print(renderUnicodeCompact(offer.uri, { border: 4, invert: true }));
      ctx.print(t('hostRemote.waiting', { time: formatTime(offer.expiresAt) }));
      timer = setTimeout(
        () => reject(new CliError(t('hostRemote.ended', { reason: 'expired' }))),
        Math.max(0, Date.parse(offer.expiresAt) - Date.now()),
      );
      return await result;
    } finally {
      clearTimeout(timer);
      disconnect();
      unwatch();
      interrupt();
      input.off('close', cancel);
      input.close();
      if (!ended && client.state.status === 'connected')
        await client.request(
          'pairing.cancel',
          { pairingId: offer.pairingId },
          { queue: false, timeoutMs: 2000 },
        );
    }
  });
}
