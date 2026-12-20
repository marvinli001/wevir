import { CircleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { CopyGlyph } from '@/components/copy-glyph';
import { IconButton, type IconButtonProps } from '@/components/icon-button';
import { t } from '@/i18n';
import { platformApi } from '@/platform/platform';

/** 复制结果的停留时长。 */
const FEEDBACK_MS = 1500;

/**
 * 复制一段文字（U36，消息的“复制”）：点了之后 1.5 s 内显示对勾，复制图标与对勾之间有过渡（components/copy-glyph.tsx）；
 * 失败时同一段时间里显示警示图标，并通过 aria-live 读出结果。
 */
export function CopyButton({
  text,
  size = 'icon-xs',
  className,
}: {
  text: string;
  size?: IconButtonProps['size'];
  className?: string;
}) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const flash = (next: 'copied' | 'failed') => {
    window.clearTimeout(timer.current);
    setState(next);
    timer.current = window.setTimeout(() => setState('idle'), FEEDBACK_MS);
  };
  const copy = () => {
    platformApi()
      .copyText(text)
      .then(
        () => flash('copied'),
        () => flash('failed'),
      );
  };
  const label =
    state === 'failed'
      ? t('message.copyFailed')
      : state === 'copied'
        ? t('message.copied')
        : t('message.copy');
  return (
    <>
      <IconButton
        label={label}
        size={size}
        className={className}
        onClick={copy}
        data-action="copy-message"
        data-copy-state={state}
      >
        {state === 'failed' ? (
          <CircleAlert aria-hidden className="text-icon-danger" />
        ) : (
          <CopyGlyph copied={state === 'copied'} />
        )}
      </IconButton>
      <span aria-live="polite" className="sr-only">
        {state !== 'idle' && label}
      </span>
    </>
  );
}
