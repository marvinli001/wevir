// SPDX-License-Identifier: MIT
// 改写自 kuratlielia/uiarc registry/components/copy-button/copy-button.tsx 与 lib/use-copy-feedback.ts
// 来源提交 869eddfb43d9ceb2f51a32478e909944ad494e8b
// Copyright (c) 2026 Elia Kuratli
// 缩放只作用在外层，避免 WebKit 在 SVG 内选错变换原点。剪贴板由调用方处理。

import { cn } from 'cn';
import { Copy } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

/** 复制后显示对勾多久。 */
export const COPIED_MS = 1800;

/** 复制成功后的一小段时间里为 true；`mark` 重复调用时重新计时。 */
export function useCopied(): [copied: boolean, mark: () => void] {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const mark = useCallback(() => {
    window.clearTimeout(timer.current);
    setCopied(true);
    timer.current = window.setTimeout(() => setCopied(false), COPIED_MS);
  }, []);
  return [copied, mark];
}

export function CopyGlyph({ copied }: { copied: boolean }) {
  return (
    <span aria-hidden className="inline-grid shrink-0 place-items-center *:[grid-area:1/1]">
      <span
        className={cn(
          'grid transition-[opacity,scale]',
          copied
            ? 'scale-85 opacity-0 duration-(--arc-duration-instant) ease-smooth'
            : 'duration-(--arc-duration-press) ease-(--arc-ease-press)',
        )}
      >
        <Copy strokeWidth={1.75} />
      </span>
      <span
        className={cn(
          'grid transition-[opacity,scale]',
          copied
            ? '[transition-duration:60ms,var(--arc-duration-press)] ease-(--arc-ease-press)'
            : 'scale-80 opacity-0 duration-(--arc-duration-instant) ease-smooth',
        )}
      >
        <svg
          aria-hidden
          xmlns="http://www.w3.org/2000/svg"
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path
            d="M5.5 12.5l4 4 9-9"
            pathLength={1}
            className={cn(
              '[stroke-dasharray:1] transition-[stroke-dashoffset]',
              copied
                ? 'delay-30 duration-150 ease-(--arc-ease-enter) [stroke-dashoffset:0]'
                : 'delay-80 duration-0 [stroke-dashoffset:1]',
            )}
          />
        </svg>
      </span>
    </span>
  );
}

/**
 * 复制按钮的文字：“复制”与“已复制”叠在同一格，宽度取两者里宽的那个，切换时原位交叉淡化。读屏只读当前那句。
 */
export function CopyLabel({ copied, idle, done }: { copied: boolean; idle: string; done: string }) {
  return (
    <span className="inline-grid *:[grid-area:1/1] *:justify-self-start">
      <span
        aria-hidden={copied}
        className={cn(
          'transition-opacity duration-(--arc-duration-fast) ease-smooth',
          copied && 'opacity-0',
        )}
      >
        {idle}
      </span>
      <span
        aria-hidden={!copied}
        className={cn(
          'transition-opacity duration-(--arc-duration-fast) ease-smooth',
          !copied && 'opacity-0',
        )}
      >
        {done}
      </span>
    </span>
  );
}
