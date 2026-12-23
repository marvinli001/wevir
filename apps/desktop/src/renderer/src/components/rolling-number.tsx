// SPDX-License-Identifier: MIT
// 改写自 kuratlielia/uiarc registry/components/slot-text/slot-text.tsx
// 来源提交 869eddfb43d9ceb2f51a32478e909944ad494e8b
// Copyright (c) 2026 Elia Kuratli
// 只滚动数字，保留原文的基线、复制和读屏内容。滚轮由 CSS 生成，不进入 textContent。

import { cn } from 'cn';
import { useState } from 'react';

function amount(value: string) {
  return Number(value.replace(/[^\d.-]/g, ''));
}

/** 只排出两位数字之间经过的格子，进位时 9 和 0 相邻。 */
function strip(from: string | undefined, to: string, rising: boolean) {
  if (!from || !/\d/.test(from) || from === to) return to;
  const start = Number(rising ? from : to);
  const end = Number(rising ? to : from);
  const steps = (end - start + 10) % 10;
  return Array.from({ length: steps + 1 }, (_, i) => (start + i) % 10).join('\n');
}

export function RollingNumber({ value, className }: { value: string; className?: string }) {
  const [frame, setFrame] = useState({ value, previous: value });
  if (frame.value !== value) setFrame({ value, previous: frame.value });
  const rising = amount(value) >= amount(frame.previous);
  const previous = Array.from(frame.previous);
  const chars = Array.from(value);
  const first = chars.findIndex((char) => /\d/.test(char));
  return (
    <span className={cn('relative inline-block whitespace-nowrap tabular-nums', className)}>
      <span className="text-transparent">{value}</span>
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 flex overflow-hidden whitespace-pre select-none"
      >
        {chars.map((char, index) => {
          const fromEnd = chars.length - 1 - index;
          if (!/\d/.test(char)) {
            return (
              <span
                key={`c${fromEnd}`}
                data-char={char}
                className="before:content-[attr(data-char)]"
              />
            );
          }
          const digits = strip(previous.at(-1 - fromEnd), char, rising);
          return (
            <span
              key={`d${fromEnd}-${char}`}
              className="h-full overflow-hidden [mask-image:linear-gradient(transparent,currentColor_12%,currentColor_88%,transparent)]"
            >
              <span
                className="digit-reel"
                data-strip={digits}
                data-falling={!rising || undefined}
                style={{
                  animationDuration: digits.length > 1 ? `${600 + (index - first) * 70}ms` : '0s',
                }}
              />
            </span>
          );
        })}
      </span>
    </span>
  );
}
