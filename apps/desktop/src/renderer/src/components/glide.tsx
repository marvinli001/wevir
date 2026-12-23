// SPDX-License-Identifier: MIT
// 改写自 kuratlielia/uiarc registry/components/floating-button-group/floating-button-group.tsx 与
// registry/components/tabs/tabs.tsx（共享高亮与选中指示）
// 来源提交 869eddfb43d9ceb2f51a32478e909944ad494e8b
// Copyright (c) 2026 Elia Kuratli
// 由 Wevir 修改：不用 motion 的 layoutId，量出目标按钮相对容器的位置写进 CSS 变量，平移与宽高用 resize 弹簧；
// 第一次出现时跳到位、只淡入；颜色与圆角用 Wevir 的令牌，减弱动效时由全局规则瞬时完成。

import { cn } from 'cn';
import {
  type ComponentProps,
  type FocusEvent,
  type PointerEvent,
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
} from 'react';

const GROUP_SCOPE = 'data-glide-group';
const INDICATOR_SCOPE = 'data-indicator-scope';

/** 目标相对容器的位置：沿 offsetParent 往上累加，不受按压缩放（scale）影响。 */
function offsetWithin(target: HTMLElement, root: HTMLElement): { x: number; y: number } {
  let x = 0;
  let y = 0;
  let node: HTMLElement | null = target;
  while (node && node !== root) {
    x += node.offsetLeft;
    y += node.offsetTop;
    const parent = node.offsetParent as HTMLElement | null;
    // offsetParent 越过了容器（容器不是定位元素时）：退回到按两者的矩形算。
    if (parent && !root.contains(parent)) {
      const a = target.getBoundingClientRect();
      const b = root.getBoundingClientRect();
      return { x: a.left - b.left, y: a.top - b.top };
    }
    node = parent;
  }
  return { x, y };
}

/** 元素本身或容器不可见（display:none、尺寸为 0、visibility:hidden）。 */
function isVisible(element: HTMLElement | null, container?: HTMLElement): boolean {
  if (!element) return false;
  if (container && container.getClientRects().length === 0) return false;
  if (element.getClientRects().length === 0) return false;
  if (element.offsetWidth === 0 || element.offsetHeight === 0) return false;
  return getComputedStyle(element).visibility !== 'hidden';
}

/**
 * 把一块高亮移到目标上。首次定位时只过渡不透明度，下次移动时再开启位置过渡。
 */
export function placeMark(
  mark: HTMLElement,
  root: HTMLElement,
  target: HTMLElement,
  instant: boolean,
) {
  const { x, y } = offsetWithin(target, root);
  const width = target.offsetWidth;
  const height = target.offsetHeight;
  mark.toggleAttribute('data-instant', instant);
  mark.style.setProperty('--mark-x', `${x}px`);
  mark.style.setProperty('--mark-y', `${y}px`);
  mark.style.setProperty('--mark-w', `${width}px`);
  mark.style.setProperty('--mark-h', `${height}px`);
}

/**
 * 一组按钮共用一块悬停高亮（照 Arc 的 floating-button-group）：指针在按钮之间移动时，高亮从一个按钮滑到另一个，离开整组时
 * 淡出；键盘焦点（:focus-visible）同样带着它走。组里按钮自己的悬停底色关掉（theme.css 的 glide-group），按下的缩放、
 * 菜单展开时的底色照旧。停用的按钮不接高亮。
 */
export function GlideGroup({ className, children, ...props }: ComponentProps<'div'>) {
  const root = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLSpanElement>(null);
  const active = useRef<HTMLElement | null>(null);
  const shown = useRef(false);

  const place = useCallback((instant = false) => {
    const container = root.current;
    const highlight = mark.current;
    if (!container || !highlight) return;
    const target = active.current;
    if (!target || !container.contains(target) || !isVisible(target, container)) {
      shown.current = false;
      delete highlight.dataset.shown;
      return;
    }
    placeMark(highlight, container, target, instant || !shown.current);
    shown.current = true;
    highlight.dataset.shown = '';
  }, []);
  const show = (target: EventTarget | null, instant = false) => {
    const container = root.current;
    const highlight = mark.current;
    if (!container || !highlight || !(target instanceof Element)) return;
    const button = target.closest('button');
    if (
      !button ||
      button.closest(`[${GROUP_SCOPE}]`) !== container ||
      !container.contains(button) ||
      button.disabled ||
      button.getAttribute('aria-disabled') === 'true'
    )
      return;
    active.current = button;
    place(instant);
  };
  const hide = useCallback(() => {
    active.current = null;
    shown.current = false;
    delete mark.current?.dataset.shown;
  }, []);

  useLayoutEffect(() => {
    const container = root.current;
    const highlight = mark.current;
    if (!container || !highlight) return;
    container.setAttribute(GROUP_SCOPE, '');
    // Tooltip 的 portal 会沿 React 树冒泡，离开按钮组要以实际 DOM 边界为准。
    container.addEventListener('pointerleave', hide);
    const observed = new Set<Element>();
    const resize = new ResizeObserver(() => place(true));
    const observe = (element: Element | null) => {
      if (!element || observed.has(element)) return;
      observed.add(element);
      resize.observe(element);
    };
    const sync = () => {
      observe(container);
      for (const button of container.querySelectorAll('button')) {
        if (button.closest(`[${GROUP_SCOPE}]`) === container) observe(button);
      }
      place(false);
    };
    const onScroll = () => place(true);
    const mutation = new MutationObserver(sync);
    sync();
    mutation.observe(container, { childList: true, subtree: true });
    container.addEventListener('scroll', onScroll, { capture: true, passive: true });
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      resize.disconnect();
      mutation.disconnect();
      container.removeEventListener('scroll', onScroll, { capture: true });
      document.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('resize', onScroll);
      container.removeEventListener('pointerleave', hide);
      container.removeAttribute(GROUP_SCOPE);
    };
  }, [hide, place]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 指针与焦点的事件只为移动高亮，组本身不是控件。
    <div
      ref={root}
      className={cn('glide-group relative isolate', className)}
      onPointerOver={(event: PointerEvent) => {
        if (event.pointerType === 'mouse') show(event.target);
      }}
      onFocus={(event: FocusEvent) => {
        if (event.target instanceof Element && event.target.matches(':focus-visible'))
          show(event.target, true);
      }}
      onBlur={(event: FocusEvent<HTMLDivElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget)) hide();
      }}
      {...props}
    >
      <span
        ref={mark}
        aria-hidden
        className="glide-mark rounded-lg bg-muted opacity-0 data-shown:opacity-100 dark:bg-muted/50"
      />
      {children}
    </div>
  );
}

/**
 * 选中指示（照 Arc 的 tabs）：`root` 里选中的那一项（`[aria-selected="true"]` 的 `[data-indicator-target]` 祖先）
 * 换了时，指示块滑过去；第一次与目标不在时跳到位或隐藏。选中项的尺寸变了（标题改了、窗口缩放）、容器滚动或其他项
 * 改变尺寸时也跟着；只找当前组里的项，目标不可见时隐藏标记。
 * 返回的 ref 接在指示块上，指示块用 `glide-mark` 加自己的外观，`data-shown` 时显示。
 */
export function useSelectionIndicator(
  root: RefObject<HTMLElement | null>,
  selectedKey: string | undefined,
): RefObject<HTMLSpanElement | null> {
  const mark = useRef<HTMLSpanElement>(null);
  const placed = useRef(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: selectedKey 变了（换了选中项、标签增减）要重新量。
  useLayoutEffect(() => {
    const container = root.current;
    const highlight = mark.current;
    if (!container || !highlight) return;
    container.setAttribute(INDICATOR_SCOPE, '');
    let visible = true;
    const inGroup = (element: Element | null) =>
      element !== null && element.closest(`[${INDICATOR_SCOPE}]`) === container;
    const target = () => {
      const selected = Array.from(
        container.querySelectorAll<HTMLElement>('[aria-selected="true"], [aria-pressed="true"]'),
      ).find((element) => inGroup(element));
      let item = selected?.closest<HTMLElement>('[data-indicator-target]') ?? null;
      if (!inGroup(item)) return null;
      // 标签自身与包着关闭按钮的外层都标了目标时，取容器里最外层的那一个，指示块才盖住整项。
      while (item) {
        const outer = item.parentElement?.closest<HTMLElement>('[data-indicator-target]');
        if (!outer || !inGroup(outer)) break;
        item = outer;
      }
      return item;
    };
    const place = (instant = false) => {
      const item = target();
      if (!item || !visible || !isVisible(item, container)) {
        placed.current = false;
        delete highlight.dataset.shown;
        return;
      }
      const keyboard =
        item.matches(':focus-visible, :has(:focus-visible)') ||
        (item.matches('[role="option"]') && !item.matches(':hover'));
      placeMark(highlight, container, item, instant || keyboard || !placed.current);
      placed.current = true;
      highlight.dataset.shown = '';
    };
    const observed = new Set<Element>();
    const resize = new ResizeObserver(() => place(true));
    const observe = (element: Element | null) => {
      if (!element || observed.has(element)) return;
      observed.add(element);
      resize.observe(element);
    };
    let current: HTMLElement | null = null;
    const intersection = new IntersectionObserver(
      (entries) => {
        visible = entries.some((entry) => entry.isIntersecting);
        place(true);
      },
      { root: container, threshold: 0 },
    );
    const sync = () => {
      observe(container);
      for (const element of container.querySelectorAll('[data-indicator-target]')) {
        if (inGroup(element)) observe(element);
      }
      const item = target();
      if (item !== current) {
        if (current) intersection.unobserve(current);
        visible = true;
        if (item) intersection.observe(item);
        current = item;
      }
      observe(item);
      for (let node = item?.parentElement; node && node !== container; node = node.parentElement) {
        observe(node);
      }
      place(false);
    };
    const onScroll = () => place(true);
    sync();
    const mutation = new MutationObserver(sync);
    mutation.observe(container, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['aria-selected', 'aria-pressed', 'data-indicator-target'],
      characterData: true,
    });
    container.addEventListener('scroll', onScroll, { capture: true, passive: true });
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      resize.disconnect();
      mutation.disconnect();
      intersection.disconnect();
      container.removeEventListener('scroll', onScroll, { capture: true });
      document.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('resize', onScroll);
      container.removeAttribute(INDICATOR_SCOPE);
    };
  }, [root, selectedKey]);

  return mark;
}
