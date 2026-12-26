'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

const VIEWPORT_MARGIN = 8;
const ANCHOR_GAP = 6;

export interface AnchoredPanel<T extends HTMLElement = HTMLButtonElement> {
  isOpen: boolean;
  triggerRef: React.RefObject<T | null>;
  panelRef: React.RefObject<HTMLDivElement | null>;
  panelStyle: React.CSSProperties;
  open: () => void;
  close: () => void;
  toggle: () => void;
}

interface PanelCoords {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  maxHeight?: number;
}

function sameCoords(a: PanelCoords | null, b: PanelCoords | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.top === b.top &&
    a.bottom === b.bottom &&
    a.left === b.left &&
    a.width === b.width &&
    a.maxHeight === b.maxHeight
  );
}

/**
 * Positions a floating panel under its trigger, clamped into the viewport and
 * flipped above the trigger when it would run past the bottom edge — the same
 * rules `AccessDropdown` applies, factored out for the page icon/cover pickers
 * and the share invite suggestions.
 *
 * Hand-rolled rather than pulled from a popover library because the app already
 * positions every other floating menu this way (fixed coordinates from the
 * trigger rect), and a library would add a dependency for one behaviour.
 */
export function useAnchoredPanel<T extends HTMLElement = HTMLButtonElement>({
  width,
  align = 'left',
  minWidth,
  maxHeight,
  onDismiss,
  returnFocusRef,
}: {
  width: number | 'trigger';
  align?: 'left' | 'right';
  minWidth?: number;
  maxHeight?: number;
  onDismiss?: () => void;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
}): AnchoredPanel<T> {
  const triggerRef = useRef<T | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [coords, setCoords] = useState<PanelCoords | null>(null);

  // Fixed coordinates go stale when an overflow ancestor scrolls under the
  // panel (or the viewport resizes), leaving it floating away from its
  // trigger. Re-measure from the trigger rect so the panel tracks it.
  const measureCoords = useCallback((): PanelCoords | null => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect || typeof window === 'undefined') {
      return null;
    }

    const requestedWidth = width === 'trigger' ? Math.max(minWidth ?? 0, rect.width) : width;
    // Clamp against the effective width: with the nominal width the max left
    // collapses to the margin on phones and the CSS shrink would otherwise be
    // the only thing keeping the panel on screen.
    const effectiveWidth = Math.min(requestedWidth, window.innerWidth - VIEWPORT_MARGIN * 2);
    const preferredLeft = align === 'right' ? rect.right - effectiveWidth : rect.left;
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - effectiveWidth - VIEWPORT_MARGIN);
    const left = Math.min(Math.max(VIEWPORT_MARGIN, preferredLeft), maxLeft);

    if (maxHeight !== undefined) {
      const spaceBelow = window.innerHeight - rect.bottom - ANCHOR_GAP - VIEWPORT_MARGIN;
      const spaceAbove = rect.top - ANCHOR_GAP - VIEWPORT_MARGIN;
      const placeAbove = spaceBelow < 160 && spaceAbove > spaceBelow;
      if (placeAbove) {
        return {
          bottom: window.innerHeight - rect.top + ANCHOR_GAP,
          left,
          width: effectiveWidth,
          maxHeight: Math.max(0, Math.min(maxHeight, spaceAbove)),
        };
      }
      return {
        top: rect.bottom + ANCHOR_GAP,
        left,
        width: effectiveWidth,
        maxHeight: Math.max(0, Math.min(maxHeight, spaceBelow)),
      };
    }

    return {
      top: rect.bottom + ANCHOR_GAP,
      left,
      width: effectiveWidth,
    };
  }, [align, maxHeight, minWidth, width]);

  const close = useCallback(() => {
    setIsOpen(false);
    onDismiss?.();
  }, [onDismiss]);

  const open = useCallback(() => {
    setCoords(measureCoords());
    setIsOpen(true);
  }, [measureCoords]);

  const toggle = useCallback(() => {
    if (isOpen) {
      close();
    } else {
      open();
    }
  }, [close, isOpen, open]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) {
        return;
      }
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) {
        return;
      }
      close();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return;
      }
      // Capture the way down so an enclosing panel cannot close first.
      event.preventDefault();
      event.stopPropagation();
      close();
      (returnFocusRef?.current ?? triggerRef.current)?.focus();
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [isOpen, close, returnFocusRef]);

  // Track the trigger while open: scrolling an overflow ancestor (e.g. the
  // editor content) or resizing moves the trigger under a position:fixed
  // panel. Capture phase catches ancestor scrolls, not just the viewport's.
  //
  // Scrolls that start *inside* the panel (the icon grid, a menu list) are
  // skipped: the trigger never moves under them, and re-measuring on every
  // wheel tick mints fresh coords that re-render the whole panel mid-scroll —
  // hundreds of icon buttons reconciled per tick, starving the very loads the
  // user is scrolling toward until they jiggle the scroll again.
  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const reposition = (event?: Event) => {
      if (!triggerRef.current) {
        close();
        return;
      }
      const target = event?.target;
      if (target instanceof Node && panelRef.current?.contains(target)) {
        return;
      }
      const next = measureCoords();
      // Ancestor scrolls that leave the trigger in place (or a resize with no
      // movement) must not churn renders: identical coords keep their object.
      setCoords((prev) => (sameCoords(prev, next) ? prev : next));
    };

    window.addEventListener('scroll', reposition, { capture: true, passive: true });
    window.addEventListener('resize', reposition);

    // Triggers that grow or shrink in place (e.g. the invite field when a pill
    // is added or removed) move their bottom edge without a scroll or window
    // resize. Watch the trigger itself so a fixed panel never stays behind.
    const trigger = triggerRef.current;
    const resizeObserver =
      trigger && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => reposition())
        : null;
    if (trigger && resizeObserver) {
      resizeObserver.observe(trigger);
    }

    return () => {
      window.removeEventListener('scroll', reposition, { capture: true });
      window.removeEventListener('resize', reposition);
      resizeObserver?.disconnect();
    };
  }, [isOpen, measureCoords, close]);

  // Vertical flip/clamp, measured after the panel has rendered. Panels that
  // pass `maxHeight` already flip and clamp from the available space.
  useEffect(() => {
    if (!isOpen || maxHeight !== undefined) {
      return;
    }
    const panel = panelRef.current;
    const trigger = triggerRef.current;
    if (!panel || !trigger) {
      return;
    }

    const panelRect = panel.getBoundingClientRect();
    if (panelRect.bottom <= window.innerHeight - VIEWPORT_MARGIN) {
      return;
    }

    const triggerRect = trigger.getBoundingClientRect();
    const above = triggerRect.top - ANCHOR_GAP - panelRect.height;
    const nextTop =
      above >= VIEWPORT_MARGIN
        ? above
        : Math.max(VIEWPORT_MARGIN, window.innerHeight - panelRect.height - VIEWPORT_MARGIN);

    // Post-render measurement: the early return above guarantees this only runs
    // when an adjustment is needed, so it cannot loop. Re-runs on coords so a
    // scroll/resize reposition still flips above the trigger when needed.
    setCoords((prev) => (prev && prev.top !== nextTop ? { ...prev, top: nextTop } : prev));
  }, [isOpen, coords, maxHeight]);

  const fallbackWidth = width === 'trigger' ? (minWidth ?? 0) : width;
  const panelStyle: React.CSSProperties = coords
    ? {
        position: 'fixed',
        ...(coords.top !== undefined ? { top: coords.top } : { bottom: coords.bottom }),
        left: coords.left,
        width:
          width === 'trigger'
            ? coords.width
            : `min(${width}px, calc(100vw - ${VIEWPORT_MARGIN * 2}px))`,
        ...(coords.maxHeight !== undefined ? { maxHeight: coords.maxHeight } : {}),
      }
    : {
        position: 'fixed',
        top: 0,
        left: 0,
        width: `min(${fallbackWidth}px, calc(100vw - ${VIEWPORT_MARGIN * 2}px))`,
        visibility: 'hidden',
      };

  return { isOpen, triggerRef, panelRef, panelStyle, open, close, toggle };
}
