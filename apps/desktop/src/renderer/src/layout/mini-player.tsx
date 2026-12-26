import { GripHorizontal, X } from 'lucide-react';
import { type PointerEvent, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { t } from '@/i18n';
import { createStore } from '@/lib/store';
import { PaneContent, type PaneContext, paneTitle } from './pane-registry';
import type { PaneTab } from './pane-state';

export const player = createStore<{ tab: PaneTab; context: PaneContext } | undefined>(undefined);
export function MiniPlayer() {
  const item = player.use();
  const [rect, setRect] = useState(() => ({
    left: Math.max(0, window.innerWidth - 406),
    top: Math.max(0, window.innerHeight - 478),
    width: 390,
    height: 460,
  }));
  useEffect(() => {
    const fit = () =>
      setRect((r) => ({
        ...r,
        left: Math.max(0, Math.min(r.left, innerWidth - r.width)),
        top: Math.max(0, Math.min(r.top, innerHeight - r.height)),
      }));
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);
  if (!item) return null;
  function drag(e: PointerEvent, edge = '') {
    const { clientX, clientY } = e;
    e.currentTarget.setPointerCapture(e.pointerId);
    const move = (ev: globalThis.PointerEvent) => {
      const dx = ev.clientX - clientX,
        dy = ev.clientY - clientY;
      const width = Math.min(
        innerWidth,
        Math.max(300, rect.width + (edge.includes('e') ? dx : edge.includes('w') ? -dx : 0)),
      );
      const height = Math.min(
        innerHeight,
        Math.max(230, rect.height + (edge.includes('s') ? dy : edge.includes('n') ? -dy : 0)),
      );
      const x = rect.left + (!edge ? dx : edge.includes('w') ? rect.width - width : 0);
      const y = rect.top + (!edge ? dy : edge.includes('n') ? rect.height - height : 0);
      setRect({
        width,
        height,
        left: Math.max(0, Math.min(innerWidth - width, x)),
        top: Math.max(0, Math.min(innerHeight - height, y)),
      });
    };
    window.addEventListener('pointermove', move);
    e.currentTarget.addEventListener(
      'lostpointercapture',
      () => window.removeEventListener('pointermove', move),
      { once: true },
    );
  }
  return createPortal(
    <aside
      className="fixed z-(--layer-floating) flex max-h-screen max-w-full flex-col rounded-xl border bg-popover p-1 shadow-2xl"
      style={rect}
    >
      <div className="flex items-center">
        <button
          type="button"
          className="flex flex-1 cursor-move touch-none items-center gap-2 p-1 text-xs"
          onPointerDown={(e) => drag(e)}
        >
          <GripHorizontal className="size-3" />
          {paneTitle(item.tab)}
        </button>
        <button type="button" aria-label={t('common.close')} onClick={() => player.set(undefined)}>
          <X className="size-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        <PaneContent key={item.tab.id} {...item} />
      </div>
      {['n', 'w', 'e', 's', 'ne', 'nw', 'se', 'sw'].map((edge) => (
        <button
          type="button"
          key={edge}
          aria-label={edge}
          className="absolute touch-none"
          style={{
            cursor: `${edge}-resize`,
            top: edge.includes('s') ? undefined : -3,
            bottom: edge.includes('n') ? undefined : -3,
            left: edge.includes('e') ? undefined : -3,
            right: edge.includes('w') ? undefined : -3,
            width: /[we]/.test(edge) ? 8 : undefined,
            height: /[ns]/.test(edge) ? 8 : undefined,
          }}
          onPointerDown={(e) => drag(e, edge)}
        />
      ))}
    </aside>,
    document.body,
  );
}
