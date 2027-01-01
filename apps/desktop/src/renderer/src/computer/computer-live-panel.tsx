import {
  ArrowUp,
  Mic,
  MicOff,
  MonitorPlay,
  Pause,
  RefreshCw,
  SlidersHorizontal,
  Square,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ErrorNote } from '@/components/error-note';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { t } from '@/i18n';
import { floatToPcm16 } from '@/session/dictation-model';
import worklet from '@/session/pcm-worklet.ts?worker&url';
import { bootstrapTheme } from '@/theme/theme';
import type { LivePanelEvent, LivePanelMessage } from '../../../shared/desktop-api.js';

bootstrapTheme();
type EventOf<K extends LivePanelEvent['type']> = Extract<LivePanelEvent, { type: K }>;
const api = window.wevir?.computer;
const send = (msg: LivePanelMessage) => api?.live?.(msg);
function microphone(failed: () => void) {
  let stream: MediaStream | undefined,
    context: AudioContext | undefined,
    closed = false,
    acquired = false;
  let speaking = false,
    silent = 0,
    loud = 0,
    length = 0;
  const prefix: Uint8Array[] = [];
  function stop() {
    closed = true;
    if (acquired) {
      void api?.microphone?.(false);
      acquired = false;
    }
    for (const track of stream?.getTracks() ?? []) track.stop();
    void context?.close();
    context = undefined;
    prefix.length = 0;
  }
  function frame(samples: Float32Array) {
    if (closed) return;
    const pcm = new Uint8Array(floatToPcm16(samples).buffer);
    const level = Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length);
    loud = level > 0.025 ? loud + 1 : 0;
    if (!speaking) {
      prefix.push(pcm);
      if (prefix.length > 10) prefix.shift();
      if (loud < 2) return;
      window.speechSynthesis.cancel();
      void send({ type: 'speech' });
      speaking = true;
      length = 0;
      for (const part of prefix) void send({ type: 'audio', pcm: part });
      prefix.length = 0;
    } else void send({ type: 'audio', pcm });
    silent = level < 0.015 ? silent + 1 : 0;
    if (++length > 1400) {
      stop();
      failed();
      return;
    }
    if (silent > 28) {
      speaking = false;
      silent = 0;
      void send({ type: 'endSpeech' });
    }
  }
  async function start() {
    acquired = !!(await api?.microphone?.(true));
    if (!acquired) throw Error();
    if (closed) return stop();
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
    if (closed) return stop();
    for (const track of stream.getTracks())
      track.onended = () => {
        stop();
        failed();
      };
    context = new AudioContext({ sampleRate: 16000 });
    await context.audioWorklet.addModule(worklet);
    if (closed) return;
    const node = new AudioWorkletNode(context, 'wevir-pcm-capture', {
      processorOptions: { live: true },
    });
    node.port.onmessage = (e) => frame(e.data);
    context.createMediaStreamSource(stream).connect(node);
    node.connect(context.destination);
    await context.resume();
  }
  void start().catch(() => {
    if (!closed) {
      stop();
      failed();
    }
  });
  return stop;
}

type Grant = Extract<LivePanelMessage, { type: 'start' }>['grant'];
const initial: Grant = { mode: 'guide', audio: false, image: false, labels: false, calls: 5 };
const refresh = () => void send({ type: 'list' });
const picker =
  'h-7 min-w-0 truncate rounded-md bg-muted px-2 text-xs outline-none focus-visible:focus-ring';

function Permissions({ status }: EventOf<'permissions'>) {
  useEffect(() => {
    if (!status.supported || status.windows) return;
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [status]);
  if (!status.supported || status.windows) {
    return (
      <ErrorNote>
        {t(
          status.reason === 'helper'
            ? 'settings.computerUse.unsupported.build'
            : status.reason === 'macos'
              ? 'settings.computerUse.unsupported.macos'
              : 'settings.computerUse.unsupported.platform',
        )}
      </ErrorNote>
    );
  }
  return (
    <>
      {(['screen_recording', 'accessibility'] as const).map((kind) => {
        if (kind === 'screen_recording' ? status.screenRecording : status.accessibility)
          return null;
        return (
          <div key={kind} className="flex items-center justify-between gap-3">
            <span>
              {t(
                kind === 'screen_recording'
                  ? 'settings.computerUse.screenRecording'
                  : 'settings.computerUse.accessibility',
              )}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void send({ type: 'permission', kind })}
            >
              {t('settings.computerUse.openSettings')}
            </Button>
          </div>
        );
      })}
      {!status.screenRecording && (
        <span className="text-xs text-muted-foreground">
          {t('settings.computerUse.relaunchNote')}
        </span>
      )}
    </>
  );
}

export function LivePanel() {
  const panel = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [permissions, setPermissions] = useState<EventOf<'permissions'>>();
  const [list, setList] = useState<EventOf<'list'>>();
  const [selection, setSelection] = useState<number[]>([]);
  const [grant, setGrant] = useState<Grant>(initial);
  const [more, setMore] = useState(false);
  const [starting, setStarting] = useState(false);
  const [active, setActive] = useState(false);
  const [state, setState] = useState<EventOf<'state'>>();
  const [approval, setApproval] = useState<EventOf<'approval'>>();
  const [usage, setUsage] = useState<EventOf<'usage'>>();
  const [mic, setMic] = useState(false);
  const startVoice = useRef(false);
  const listening = useRef(false);
  listening.current = mic;
  const [text, setText] = useState('');
  const speak = useRef(false);
  const [speech, setSpeech] = useState(false);
  const provider = list?.status.providers.find((p) => p.id === grant.providerId);

  useEffect(() => {
    const element = panel.current;
    if (!element) return;
    const resize = new ResizeObserver(() => {
      void send({ type: 'resize', height: Math.ceil(element.getBoundingClientRect().height) });
    });
    resize.observe(element);
    return () => resize.disconnect();
  }, []);

  useEffect(() => {
    const off = api?.onLive?.((event) => {
      if (event.type === 'permissions' || event.type === 'list') {
        const ready = event.type === 'list' ? event : undefined;
        setPermissions(event.type === 'permissions' ? event : undefined);
        setList(ready);
        setSelection(ready?.suggested === undefined ? [] : [ready.suggested]);
        setGrant(initial);
        setState(undefined);
        setUsage(undefined);
        setActive(false);
        setMore(false);
        setStarting(false);
        setApproval(undefined);
        return;
      }
      if (event.type === 'usage') {
        setUsage(event);
        return;
      }
      if (event.type === 'approval') {
        setApproval(event);
        return;
      }
      setApproval(undefined);
      setStarting(false);
      setState(event);
      if (event.state === 'ready' && event.answer === undefined) {
        setActive(true);
        if (!startVoice.current) setText('');
        setMic(startVoice.current);
      }
      startVoice.current = false;
      if (['error', 'paused', 'unavailable'].includes(event.state)) setMic(false);
      if (speak.current && event.answer && !listening.current) {
        const voice = window.speechSynthesis
          .getVoices()
          .find(
            (v) => v.localService && v.lang.startsWith(document.documentElement.lang.slice(0, 2)),
          );
        if (voice) {
          const utterance = new SpeechSynthesisUtterance(event.answer);
          utterance.voice = voice;
          window.speechSynthesis.speak(utterance);
        }
      }
    });
    refresh();
    return () => {
      off?.();
      window.speechSynthesis.cancel();
    };
  }, []);

  useEffect(() => {
    if (list && !approval && !starting) input.current?.focus();
  }, [list, approval, starting]);

  useEffect(() => {
    if (!mic) return;
    return microphone(() => {
      setMic(false);
      void send({ type: 'pause' });
      setState({ type: 'state', state: 'error' });
    });
  }, [mic]);

  const status = state ? t(`live.${state.state}`) : '';
  const summary =
    state?.answer ??
    (state?.state === 'verified' || state?.state === 'marked'
      ? `${t('live.title')} · ${status}`
      : '');
  const error =
    state &&
    ['error', 'unavailable', 'unknown', 'rejected', 'localUnsupported', 'needsControl'].includes(
      state.state,
    );
  const targets = selection.flatMap((id) => list?.windows[id] ?? []);
  const tab = targets.some((w) => w.tab);
  const readOnly = targets.some((w) => w.readOnly);
  const audioAvailable = !tab && (provider ? provider.kind !== 'vision' : list?.status.localSpeech);
  const canStart =
    targets.length > 0 &&
    !starting &&
    Number.isInteger(grant.calls) &&
    grant.calls >= 1 &&
    grant.calls <= 30 &&
    (!tab || grant.mode === 'operate') &&
    (!readOnly || grant.mode === 'guide');
  const canType = provider?.kind !== 'qwen';

  function submit(voice: boolean) {
    if (!canStart || (!voice && (!text.trim() || !canType))) return;
    window.speechSynthesis.cancel();
    if (!active) {
      setStarting(true);
      startVoice.current = voice;
      const scope = { ...grant, audio: voice || grant.audio };
      setGrant(scope);
      void send({
        type: 'start',
        windows: targets.map((w) => w.windowId),
        grant: scope,
        ...(!voice && { text: text.trim() }),
      });
    } else if (voice) {
      if (mic) void send({ type: 'mute' });
      setMic(!mic);
    } else {
      void send({ type: 'text', text: text.trim() });
      setText('');
      input.current?.focus();
    }
  }

  function changeWindows(ids: number[]) {
    setSelection(ids);
    setState(undefined);
    if (ids.some((id) => list?.windows[id]?.tab)) setGrant({ ...initial, mode: grant.mode });
    if (ids.some((id) => list?.windows[id]?.readOnly)) setGrant({ ...grant, mode: 'guide' });
  }

  function stop() {
    window.speechSynthesis.cancel();
    setMic(false);
    setActive(false);
    setApproval(undefined);
    setState(undefined);
    setList(undefined);
    setText('');
    void send({ type: 'stop' });
  }

  return (
    <main
      ref={panel}
      className="flex max-h-[440px] flex-col gap-2 overflow-hidden bg-background p-3 text-sm text-foreground"
    >
      <header className="app-drag flex shrink-0 items-center gap-1.5">
        <MonitorPlay className="size-4 shrink-0" aria-hidden />
        <strong className="min-w-0 flex-1 truncate font-medium">
          {active ? t(`live.${grant.mode}`) : t('live.title')}
          {active && targets.length === 1 && ` · ${targets[0]?.name}`}
        </strong>
        {active && provider && (
          <span className="max-w-28 truncate text-xs text-muted-foreground" title={provider.name}>
            {provider.name}
          </span>
        )}
        <span className="truncate text-xs text-muted-foreground">
          {usage && `${usage.calls}/${grant.calls} · ${(usage.bytes / 1024).toFixed(0)} KB`}
        </span>
        {active ? (
          <>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t('live.pause')}
              title={t('live.pause')}
              onClick={() => {
                window.speechSynthesis.cancel();
                void send({ type: 'pause' });
              }}
            >
              <Pause />
            </Button>
            <Button size="sm" onClick={stop}>
              <Square className="size-3 fill-current" />
              {t('live.stop')}
            </Button>
          </>
        ) : (
          <>
            {(list || permissions || error) && (
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={starting}
                aria-label={t('live.refresh')}
                title={t('live.refresh')}
                onClick={refresh}
              >
                <RefreshCw />
              </Button>
            )}
            {list && (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t('live.options')}
                title={t('live.options')}
                aria-expanded={more}
                disabled={starting}
                onClick={() => setMore(!more)}
              >
                <SlidersHorizontal />
              </Button>
            )}
          </>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('common.close')}
          title={t('common.close')}
          onClick={() => void send({ type: 'close' })}
        >
          <X />
        </Button>
      </header>
      {permissions ? (
        <Permissions {...permissions} />
      ) : !list ? (
        !error && <span className="text-xs text-muted-foreground">{t('common.loading')}</span>
      ) : approval ? (
        <div className="flex min-h-0 flex-col gap-2">
          <div className="max-h-40 overflow-auto break-words whitespace-pre-wrap">
            {approval.window} ·{' '}
            {t(`live.${approval.step.action as 'press' | 'setValue' | 'drag' | 'scroll'}`)} ·{' '}
            {approval.step.target} {approval.step.value}
          </div>
          <div className="flex shrink-0 justify-end gap-2">
            {[false, true].map((yes) => (
              <Button
                key={String(yes)}
                size="sm"
                variant={yes ? 'default' : 'outline'}
                onClick={() => void send({ type: 'approve', id: approval.id, yes })}
              >
                {t(yes ? 'live.approve' : 'common.cancel')}
              </Button>
            ))}
          </div>
        </div>
      ) : (
        <>
          {active ? (
            targets.length > 1 && (
              <select
                key="granted"
                className={picker}
                aria-label={t('live.window')}
                onChange={(e) => void send({ type: 'select', index: Number(e.target.value) })}
              >
                {targets.map((w, i) => (
                  <option key={w.windowId} value={i}>
                    {w.name}
                  </option>
                ))}
              </select>
            )
          ) : (
            <div className="flex shrink-0 items-center gap-1.5">
              <select
                className={`${picker} flex-1`}
                data-live-window=""
                aria-label={t('live.window')}
                disabled={starting || !list.windows.length}
                value={selection[0] ?? ''}
                onChange={(e) => {
                  changeWindows([Number(e.target.value)]);
                  input.current?.focus();
                }}
              >
                <option value="" disabled>
                  {t(list.windows.length ? 'live.choose' : 'live.empty')}
                </option>
                {list.windows.map((w, i) => (
                  <option key={w.windowId} data-window-id={w.windowId} value={i}>
                    {w.name}
                    {w.readOnly ? ` · ${t('computer.tier.read')}` : ''}
                  </option>
                ))}
              </select>
              {selection.length > 1 && <span className="text-xs">+{selection.length - 1}</span>}
              <select
                className={picker}
                aria-label={t('live.mode')}
                disabled={starting || readOnly}
                value={grant.mode}
                onChange={(e) => {
                  setGrant({ ...grant, mode: e.target.value as Grant['mode'] });
                  setState(undefined);
                  input.current?.focus();
                }}
              >
                {(['guide', 'operate', 'preview'] as const).map((mode) => (
                  <option key={mode} value={mode} disabled={tab && mode === 'preview'}>
                    {t(`live.${mode}`)}
                  </option>
                ))}
              </select>
              {tab || !list.status.providers.length ? (
                <span className="px-1 text-xs text-muted-foreground">{t('live.local')}</span>
              ) : (
                <select
                  className={`${picker} ${provider ? 'max-w-44' : 'max-w-28'}`}
                  title={provider?.model}
                  aria-label={t('live.model')}
                  value={grant.providerId ?? ''}
                  disabled={starting}
                  onChange={(e) => {
                    setGrant({
                      ...initial,
                      mode: grant.mode,
                      providerId: e.target.value || undefined,
                    });
                    setState(undefined);
                    input.current?.focus();
                  }}
                >
                  <option value="">{t('live.local')}</option>
                  {list.status.providers.map((p) => (
                    <option value={p.id} key={p.id}>
                      {p.model} · {p.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
          {!active && provider && (
            <div className="flex shrink-0 flex-wrap items-center gap-3 text-xs">
              <span className="max-w-56 truncate" title={provider.name}>
                {t('live.share', { name: provider.name })}
              </span>
              {(['image', 'labels'] as const).map((k) => (
                <label className="flex items-center gap-1" key={k}>
                  <Checkbox
                    size="sm"
                    checked={grant[k]}
                    disabled={starting}
                    onCheckedChange={(checked) => setGrant({ ...grant, [k]: checked === true })}
                  />
                  {t(k === 'image' ? 'live.screen' : 'live.labels')}
                </label>
              ))}
            </div>
          )}
          {!active && more && (
            <div className="flex min-h-0 flex-col gap-2 overflow-auto rounded-lg border p-2 text-xs">
              <div className="flex flex-wrap items-center gap-3">
                {audioAvailable && (
                  <label className="flex items-center gap-1">
                    <Checkbox
                      size="sm"
                      checked={grant.audio}
                      disabled={starting}
                      onCheckedChange={(checked) => setGrant({ ...grant, audio: checked === true })}
                    />
                    {t('live.audio')}
                  </label>
                )}
                <label className="flex items-center gap-1">
                  <Checkbox
                    size="sm"
                    checked={speech}
                    disabled={starting}
                    onCheckedChange={(checked) => {
                      speak.current = checked === true;
                      setSpeech(checked === true);
                    }}
                  />
                  {t('live.speak')}
                </label>
                {provider && (
                  <label>
                    {t('live.budget')}{' '}
                    <input
                      type="number"
                      min={1}
                      max={30}
                      className="w-14 rounded border px-1"
                      disabled={starting}
                      value={grant.calls}
                      onChange={(e) => setGrant({ ...grant, calls: Number(e.target.value) })}
                    />
                  </label>
                )}
              </div>
              {list.windows.length > 1 && (
                <div className="flex max-h-28 flex-col gap-1.5 overflow-y-auto border-t pt-2">
                  {list.windows.map((w, id) => (
                    <label key={w.windowId} className="flex items-center gap-2">
                      <Checkbox
                        size="sm"
                        checked={selection.includes(id)}
                        disabled={
                          starting ||
                          (!selection.includes(id) &&
                            (selection.length >= 4 || (tab && w.readOnly) || (readOnly && w.tab)))
                        }
                        onCheckedChange={(checked) =>
                          changeWindows(
                            checked ? [...selection, id] : selection.filter((v) => v !== id),
                          )
                        }
                      />
                      <span className="truncate">{w.name}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}
          <div className="flex shrink-0 items-center gap-1 rounded-xl border bg-background p-1 focus-within:border-foreground/40">
            <input
              ref={input}
              aria-label={t('live.prompt')}
              placeholder={t(canType ? 'live.prompt' : 'live.voiceOnly')}
              className="min-w-0 flex-1 bg-transparent px-2 py-1 outline-none placeholder:text-muted-foreground"
              value={text}
              readOnly={starting || !canType}
              maxLength={2000}
              autoComplete="off"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.key === 'Enter' &&
                  !e.repeat &&
                  !e.nativeEvent.isComposing &&
                  e.keyCode !== 229
                )
                  submit(false);
              }}
            />
            {audioAvailable && (!active || grant.audio) && (
              <Button
                size="icon-sm"
                variant={mic ? 'default' : 'ghost'}
                disabled={!canStart}
                title={t('live.audio')}
                aria-label={t('live.audio')}
                aria-pressed={mic}
                onClick={() => submit(true)}
              >
                {mic ? <MicOff /> : <Mic />}
              </Button>
            )}
            {canType && (
              <Button
                aria-label={t('shortcuts.send')}
                className="rounded-full"
                size="icon-sm"
                disabled={!canStart || !text.trim()}
                onClick={() => submit(false)}
              >
                <ArrowUp />
              </Button>
            )}
          </div>
          {!active && tab && grant.mode !== 'operate' && (
            <ErrorNote>{t('live.needsControl')}</ErrorNote>
          )}
        </>
      )}
      {(state || starting) && !approval && (
        <div className="flex shrink-0 items-center justify-between gap-2">
          <div aria-live="polite" className="max-h-20 min-w-0 overflow-auto break-words text-xs">
            {starting ? (
              t('live.waiting')
            ) : error ? (
              <ErrorNote>
                {state.state === 'needsControl' && readOnly ? t('computer.tier.read') : status}
              </ErrorNote>
            ) : (
              (state?.answer ?? status)
            )}
          </div>
          {list?.handoff && summary && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => void send({ type: 'handoff', text: summary })}
            >
              {t('selection.addToChat')}
            </Button>
          )}
        </div>
      )}
    </main>
  );
}
