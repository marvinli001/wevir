import { ArrowUp, Mic, MicOff, Pause, Square } from 'lucide-react';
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

export function LivePanel() {
  const [list, setList] = useState<EventOf<'list'>>();
  const [selection, setSelection] = useState<number[]>([]);
  const [grant, setGrant] = useState<Extract<LivePanelMessage, { type: 'start' }>['grant']>({
    mode: 'guide',
    audio: false,
    image: false,
    labels: false,
    calls: 5,
  });
  const [active, setActive] = useState(false);
  const [state, setState] = useState<EventOf<'state'>>({ type: 'state', state: 'waiting' });
  const [approval, setApproval] = useState<EventOf<'approval'>>();
  const [summary, setSummary] = useState('');
  const [usage, setUsage] = useState('');
  const [mic, setMic] = useState(false);
  const listening = useRef(false);
  listening.current = mic;
  const [text, setText] = useState('');
  const speak = useRef(false);
  const [speech, setSpeech] = useState(false);
  const provider = list?.status.providers.find((p) => p.id === grant.providerId);
  useEffect(() => {
    const off = api?.onLive?.((event) => {
      if (event.type === 'list') {
        setList(event);
        return;
      }
      if (event.type === 'usage') {
        setUsage(`${event.calls} · ${(event.bytes / 1024).toFixed(0)} KB`);
        return;
      }
      if (event.type === 'approval') {
        setApproval(event);
        return;
      }
      setApproval(undefined);
      setState(event);
      setSummary(
        event.state === 'verified' || event.state === 'marked' || event.answer
          ? (
              event.answer ?? `${t('live.title')} · ${t(`live.${event.state}` as 'live.verified')}`
            ).slice(0, 500)
          : '',
      );
      if (event.state === 'ready') setActive(true);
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
    void send({ type: 'list' });
    return () => {
      off?.();
      window.speechSynthesis.cancel();
    };
  }, []);
  useEffect(() => {
    if (!mic) return;
    return microphone(() => {
      setMic(false);
      void send({ type: 'pause' });
      setState({ type: 'state', state: 'error' });
    });
  }, [mic]);
  const status = t(`live.${state.state}`);
  const error = ['error', 'unavailable', 'unknown', 'rejected'].includes(state.state);
  const audioAvailable = provider ? provider.kind !== 'vision' : list?.status.localSpeech;
  function submit() {
    if (!text.trim()) return;
    void send({ type: 'text', text });
    setText('');
  }
  return (
    <main className="flex h-screen flex-col gap-2 overflow-hidden bg-background p-3 text-sm text-foreground">
      <div className="flex shrink-0 items-center gap-2">
        <strong className="min-w-0 flex-1 truncate">
          {active ? t(`live.${grant.mode}`) : t('live.title')}
        </strong>
        {list?.handoff && summary && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => void send({ type: 'handoff', text: summary })}
          >
            {t('selection.addToChat')}
          </Button>
        )}
        <span className="truncate text-xs">{usage}</span>
        {active && (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t('live.pause')}
            onClick={() => {
              window.speechSynthesis.cancel();
              void send({ type: 'pause' });
            }}
          >
            <Pause />
          </Button>
        )}
        <Button size="sm" onClick={() => void send({ type: 'stop' })}>
          <Square />
          {t('live.stop')}
        </Button>
      </div>
      {!active && list ? (
        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto">
          <select
            multiple
            size={3}
            className="min-h-16 w-full rounded border p-1"
            aria-label={t('live.window')}
            value={selection.map(String)}
            onChange={(e) =>
              setSelection(Array.from(e.target.selectedOptions, (o) => Number(o.value)).slice(0, 4))
            }
          >
            {list.windows.map((label, index) => (
              <option key={label} value={index}>
                {label}
              </option>
            ))}
          </select>
          <div className="flex items-center gap-2">
            <select
              aria-label={t('live.title')}
              value={grant.mode}
              onChange={(e) => setGrant({ ...grant, mode: e.target.value as typeof grant.mode })}
            >
              {(['guide', 'operate', 'preview'] as const).map((m) => (
                <option key={m} value={m}>
                  {t(`live.${m}`)}
                </option>
              ))}
            </select>
            <select
              className="min-w-0 flex-1"
              aria-label={t('live.model')}
              value={grant.providerId ?? ''}
              onChange={(e) =>
                setGrant({
                  mode: grant.mode,
                  providerId: e.target.value || undefined,
                  audio: false,
                  image: false,
                  labels: false,
                  calls: 5,
                })
              }
            >
              <option value="">{t('live.local')}</option>
              {list.status.providers.map((p) => (
                <option value={p.id} key={p.id}>
                  {p.name} · {p.model}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {(['audio', 'image', 'labels'] as const).map(
              (k) =>
                (k === 'audio' ? audioAvailable : provider) && (
                  <label className="flex items-center gap-1" key={k}>
                    <Checkbox
                      checked={grant[k]}
                      onCheckedChange={(checked) => setGrant({ ...grant, [k]: checked === true })}
                    />
                    {t(
                      k === 'image' ? 'live.screen' : k === 'labels' ? 'live.labels' : 'live.audio',
                    )}
                  </label>
                ),
            )}
            <label>
              <Checkbox
                checked={speech}
                onCheckedChange={(checked) => {
                  speak.current = checked === true;
                  setSpeech(checked === true);
                }}
              />{' '}
              {t('live.speak')}
            </label>
          </div>
          <div className="flex items-center justify-between gap-2">
            {provider && (
              <label>
                {t('live.budget')}{' '}
                <input
                  type="number"
                  min={1}
                  max={30}
                  className="w-14"
                  value={grant.calls}
                  onChange={(e) => setGrant({ ...grant, calls: Number(e.target.value) })}
                />
              </label>
            )}
            <Button
              size="sm"
              disabled={
                !selection.length ||
                grant.calls < 1 ||
                grant.calls > 30 ||
                (provider?.kind === 'qwen' && !grant.audio)
              }
              onClick={() => void send({ type: 'start', windows: selection, grant })}
            >
              {t('live.start')}
            </Button>
          </div>
          {error && <ErrorNote>{status}</ErrorNote>}
        </div>
      ) : approval ? (
        <div className="flex min-h-0 flex-1 flex-col gap-1">
          <div className="overflow-auto break-words whitespace-pre-wrap">
            {approval.window} ·{' '}
            {t(`live.${approval.step.action as 'press' | 'setValue' | 'drag' | 'scroll'}`)} ·{' '}
            {approval.step.target} {approval.step.value}
          </div>
          <div className="flex shrink-0 gap-2">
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
          {list?.handoff && summary && (
            <input
              aria-label={t('selection.addToChat')}
              className="min-w-0 rounded border px-2 py-1"
              value={summary}
              maxLength={500}
              onChange={(e) => setSummary(e.target.value)}
            />
          )}
          {active && (
            <div className="flex items-center gap-1">
              {grant.audio && (
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t('live.audio')}
                  aria-pressed={mic}
                  onClick={() => {
                    window.speechSynthesis.cancel();
                    if (mic) void send({ type: 'mute' });
                    setMic(!mic);
                  }}
                >
                  {mic ? <Mic /> : <MicOff />}
                </Button>
              )}
              <input
                aria-label={t('live.title')}
                className="min-w-0 flex-1 rounded border px-2 py-1"
                value={text}
                maxLength={2000}
                autoComplete="off"
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229)
                    submit();
                }}
              />
              <Button aria-label={t('live.start')} size="icon-sm" onClick={submit}>
                <ArrowUp />
              </Button>
            </div>
          )}
          <div className="flex min-h-0 items-start gap-2">
            {active && (
              <select
                className="max-w-44 truncate"
                aria-label={t('live.window')}
                disabled={selection.length === 1}
                onChange={(e) => void send({ type: 'select', index: Number(e.target.value) })}
              >
                {selection.map((id, i) => (
                  <option value={i} key={id}>
                    {list?.windows[id]}
                  </option>
                ))}
              </select>
            )}
            <div aria-live="polite" className="max-h-14 min-w-0 overflow-auto break-words">
              {error ? <ErrorNote>{status}</ErrorNote> : (state.answer ?? status)}
            </div>
          </div>
        </>
      )}
    </main>
  );
}
