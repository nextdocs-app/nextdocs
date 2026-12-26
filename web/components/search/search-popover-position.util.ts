'use client';

import { useCallback, useEffect, useState, type CSSProperties, type RefObject } from 'react';

const DEFAULT_VIEWPORT_MARGIN = 8;
const DEFAULT_ANCHOR_GAP = 6;

export const emptySubscribe = () => () => {};

export function getSupportsNativePopover(): boolean {
  return (
    typeof HTMLElement !== 'undefined' &&
    typeof HTMLElement.prototype.showPopover === 'function' &&
    typeof HTMLElement.prototype.hidePopover === 'function'
  );
}

export function getSupportsPositionArea(): boolean {
  return (
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    CSS.supports('position-area: block-end')
  );
}

export interface PopoverPositionOptions {
  width: number;
  maxHeight: number;
  flipMinSpace: number;
  margin?: number;
  gap?: number;
}

/**
 * Computes fixed viewport-clamped coordinates for a floating popover tethered
 * below (or flipped above) its trigger. Clamps `maxHeight` directly to available
 * space so short viewports scroll instead of overflowing.
 */
export function computePopoverPosition(
  anchor: HTMLElement | null,
  {
    width,
    maxHeight,
    flipMinSpace,
    margin = DEFAULT_VIEWPORT_MARGIN,
    gap = DEFAULT_ANCHOR_GAP,
  }: PopoverPositionOptions
): CSSProperties | undefined {
  if (!anchor || typeof window === 'undefined') {
    return undefined;
  }

  const rect = anchor.getBoundingClientRect();
  const effectiveWidth = Math.max(0, Math.min(width, window.innerWidth - margin * 2));
  const maxLeft = Math.max(margin, window.innerWidth - effectiveWidth - margin);
  const left = Math.min(Math.max(margin, rect.left), maxLeft);
  const spaceBelow = window.innerHeight - rect.bottom - gap - margin;
  const spaceAbove = rect.top - gap - margin;

  if (spaceBelow >= Math.min(maxHeight, flipMinSpace) || spaceBelow >= spaceAbove) {
    return {
      position: 'fixed',
      inset: 'auto',
      margin: 0,
      top: rect.bottom + gap,
      left,
      width: effectiveWidth,
      maxHeight: Math.max(0, Math.min(maxHeight, spaceBelow)),
      transformOrigin: 'top left',
    };
  }

  return {
    position: 'fixed',
    inset: 'auto',
    margin: 0,
    bottom: window.innerHeight - rect.top + gap,
    left,
    width: effectiveWidth,
    maxHeight: Math.max(0, Math.min(maxHeight, spaceAbove)),
    transformOrigin: 'bottom left',
  };
}

function sameStyle(a: CSSProperties | undefined, b: CSSProperties | undefined): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return (
    a.top === b.top &&
    a.bottom === b.bottom &&
    a.left === b.left &&
    a.width === b.width &&
    a.maxHeight === b.maxHeight
  );
}

/**
 * Tracks a popover's fixed fallback coordinates across resize, ancestor scroll,
 * and layout changes (e.g. selected pills wrapping the filter bar). Scrolls
 * inside the popover itself are ignored to avoid re-measuring mid-scroll.
 */
export function useTrackedPopoverPosition(
  anchorRef: RefObject<HTMLElement | null>,
  panelRef: RefObject<HTMLElement | null>,
  isActive: boolean,
  options: PopoverPositionOptions,
  layoutKey?: number | string
): {
  style: CSSProperties | undefined;
  measure: () => void;
  clear: () => void;
} {
  const { width, maxHeight, flipMinSpace, margin, gap } = options;
  const [style, setStyle] = useState<CSSProperties | undefined>(undefined);

  const measure = useCallback(() => {
    const next = computePopoverPosition(anchorRef.current, {
      width,
      maxHeight,
      flipMinSpace,
      margin,
      gap,
    });
    setStyle((prev) => (sameStyle(prev, next) ? prev : next));
  }, [anchorRef, width, maxHeight, flipMinSpace, margin, gap]);

  const clear = useCallback(() => {
    setStyle(undefined);
  }, []);

  useEffect(() => {
    if (!isActive) {
      return;
    }

    const handleScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && panelRef.current?.contains(target)) {
        return;
      }
      measure();
    };

    // Capture phase catches scrolling ancestors inside the dialog (e.g. wrapping filter bar).
    window.addEventListener('scroll', handleScroll, { capture: true, passive: true });
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('scroll', handleScroll, { capture: true });
      window.removeEventListener('resize', measure);
    };
  }, [isActive, panelRef, measure]);

  useEffect(() => {
    if (!isActive) {
      return;
    }
    const raf = window.requestAnimationFrame(measure);
    return () => window.cancelAnimationFrame(raf);
  }, [isActive, layoutKey, measure]);

  return { style, measure, clear };
}
