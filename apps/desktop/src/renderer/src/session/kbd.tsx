import { cn } from 'cn';
import type { ReactNode } from 'react';

/** 按钮里的快捷键提示：一个个小方框（Claude Code）。主按钮上用它的字色。 */
export function Kbd({ primary = false, children }: { primary?: boolean; children: ReactNode }) {
  return (
    <kbd
      aria-hidden
      className={cn(
        'flex h-4.5 min-w-4.5 items-center justify-center rounded-sm border px-1 font-sans text-[0.6875rem] leading-none font-normal',
        primary
          ? 'border-primary-foreground/25 text-primary-foreground/80'
          : 'border-border-strong text-muted-foreground',
      )}
    >
      {children}
    </kbd>
  );
}
