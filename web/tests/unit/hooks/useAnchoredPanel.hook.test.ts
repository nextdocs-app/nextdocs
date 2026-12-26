import { act, renderHook } from '@testing-library/react';
import { useAnchoredPanel } from '../../../hooks/useAnchoredPanel.hook';

function attachTrigger(rect: { bottom: number; left: number; right: number; top: number }) {
  const button = document.createElement('button');
  document.body.appendChild(button);
  button.getBoundingClientRect = () =>
    ({ ...rect, width: 100, height: 30, x: rect.left, y: rect.top, toJSON: () => ({}) }) as DOMRect;
  return button;
}

describe('useAnchoredPanel', () => {
  it('recomputes coords on scroll and resize while open', () => {
    const { result } = renderHook(() => useAnchoredPanel({ width: 200 }));

    const button = attachTrigger({ bottom: 100, left: 50, right: 150, top: 70 });

    try {
      act(() => {
        result.current.triggerRef.current = button;
      });

      act(() => {
        result.current.open();
      });

      expect(result.current.panelStyle.top).toBe(106);

      // The trigger moved (an overflow ancestor scrolled under the panel).
      button.getBoundingClientRect = () =>
        ({ bottom: 300, left: 50, right: 150, top: 270, width: 100, height: 30 }) as DOMRect;

      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });

      expect(result.current.panelStyle.top).toBe(306);

      button.getBoundingClientRect = () =>
        ({ bottom: 120, left: 400, right: 500, top: 90, width: 100, height: 30 }) as DOMRect;

      act(() => {
        window.dispatchEvent(new Event('resize'));
      });

      expect(result.current.panelStyle).toMatchObject({ top: 126, left: 400 });
    } finally {
      button.remove();
    }
  });

  it('closes when the trigger is gone on reposition', () => {
    const { result } = renderHook(() => useAnchoredPanel({ width: 200 }));

    const button = attachTrigger({ bottom: 100, left: 50, right: 150, top: 70 });

    try {
      act(() => {
        result.current.triggerRef.current = button;
      });

      act(() => {
        result.current.open();
      });

      expect(result.current.isOpen).toBe(true);

      act(() => {
        result.current.triggerRef.current = null;
        window.dispatchEvent(new Event('scroll'));
      });

      expect(result.current.isOpen).toBe(false);
    } finally {
      button.remove();
    }
  });

  it('recomputes coords when the trigger resizes while open', () => {
    const originalResizeObserver = global.ResizeObserver;
    let resizeCallback: ResizeObserverCallback | null = null;
    const observe = jest.fn();
    const disconnect = jest.fn();

    class MockResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        resizeCallback = callback;
      }
      observe = observe;
      unobserve = jest.fn();
      disconnect = disconnect;
    }

    global.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

    const { result } = renderHook(() => useAnchoredPanel({ width: 200 }));
    const button = attachTrigger({ bottom: 100, left: 50, right: 150, top: 70 });

    try {
      act(() => {
        result.current.triggerRef.current = button;
      });
      act(() => {
        result.current.open();
      });

      expect(result.current.panelStyle.top).toBe(106);

      // Removing a pill shrinks the invite field without any scroll or window
      // resize: the panel must follow the trigger's new bottom edge.
      button.getBoundingClientRect = () =>
        ({ bottom: 60, left: 50, right: 150, top: 40, width: 100, height: 20 }) as DOMRect;

      act(() => {
        resizeCallback?.([], {} as ResizeObserver);
      });

      expect(result.current.panelStyle.top).toBe(66);
      expect(observe).toHaveBeenCalledWith(button);

      act(() => {
        result.current.close();
      });
      expect(disconnect).toHaveBeenCalled();
    } finally {
      global.ResizeObserver = originalResizeObserver;
      button.remove();
    }
  });

  it('ignores scrolls from inside the panel but still tracks ancestor scrolls', () => {
    const { result } = renderHook(() => useAnchoredPanel({ width: 200 }));

    const button = attachTrigger({ bottom: 100, left: 50, right: 150, top: 70 });
    const panel = document.createElement('div');
    const scroller = document.createElement('div');
    panel.appendChild(scroller);
    document.body.appendChild(panel);

    try {
      act(() => {
        result.current.triggerRef.current = button;
        result.current.panelRef.current = panel;
      });

      act(() => {
        result.current.open();
      });

      expect(result.current.panelStyle.top).toBe(106);

      // The icon grid scrolling under a fixed panel moves no trigger: coords
      // must stay identical so the panel does not re-render mid-scroll.
      act(() => {
        scroller.dispatchEvent(new Event('scroll'));
      });

      expect(result.current.panelStyle.top).toBe(106);

      // An overflow ancestor scrolling still moves the trigger and repositions.
      button.getBoundingClientRect = () =>
        ({ bottom: 300, left: 50, right: 150, top: 270, width: 100, height: 30 }) as DOMRect;

      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });

      expect(result.current.panelStyle.top).toBe(306);
    } finally {
      button.remove();
      panel.remove();
    }
  });

  it('sizes width from the trigger with minWidth when width is trigger', () => {
    const { result } = renderHook(() =>
      useAnchoredPanel<HTMLDivElement>({ width: 'trigger', minWidth: 240 })
    );
    const trigger = document.createElement('div');
    document.body.appendChild(trigger);
    trigger.getBoundingClientRect = () =>
      ({ bottom: 100, left: 40, right: 200, top: 60, width: 160, height: 40 }) as DOMRect;

    try {
      act(() => {
        result.current.triggerRef.current = trigger;
      });
      act(() => {
        result.current.open();
      });
      expect(result.current.panelStyle.width).toBe(240);

      trigger.getBoundingClientRect = () =>
        ({ bottom: 100, left: 40, right: 360, top: 60, width: 320, height: 40 }) as DOMRect;
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
      expect(result.current.panelStyle.width).toBe(320);
    } finally {
      trigger.remove();
    }
  });

  it('clamps maxHeight below and flips above when space below is tight', () => {
    const originalInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 500 });

    const { result } = renderHook(() => useAnchoredPanel({ width: 200, maxHeight: 240 }));
    const button = attachTrigger({ bottom: 320, left: 50, right: 150, top: 290 });

    try {
      act(() => {
        result.current.triggerRef.current = button;
      });
      act(() => {
        result.current.open();
      });

      // spaceBelow = 500 - 320 - 6 - 8 = 166 (>= 160), stays below and clamps.
      expect(result.current.panelStyle.top).toBe(326);
      expect(result.current.panelStyle.bottom).toBeUndefined();
      expect(result.current.panelStyle.maxHeight).toBe(166);

      // Move closer to bottom: spaceBelow = 500 - 440 - 6 - 8 = 46 (< 160), flips above.
      button.getBoundingClientRect = () =>
        ({ bottom: 440, left: 50, right: 150, top: 410, width: 100, height: 30 }) as DOMRect;
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });

      expect(result.current.panelStyle.top).toBeUndefined();
      expect(result.current.panelStyle.bottom).toBe(96);
      expect(result.current.panelStyle.maxHeight).toBe(240);
    } finally {
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        value: originalInnerHeight,
      });
      button.remove();
    }
  });

  it('caps maxHeight to the available space even when less than 120px', () => {
    const originalInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 180 });

    const { result } = renderHook(() => useAnchoredPanel({ width: 200, maxHeight: 240 }));
    // spaceAbove = 50 - 14 = 36, spaceBelow = 180 - 80 - 14 = 86 (>= spaceAbove, stays below)
    const button = attachTrigger({ bottom: 80, left: 50, right: 150, top: 50 });

    try {
      act(() => {
        result.current.triggerRef.current = button;
      });
      act(() => {
        result.current.open();
      });

      expect(result.current.panelStyle.top).toBe(86);
      expect(result.current.panelStyle.maxHeight).toBe(86);

      // spaceBelow = 180 - 140 - 14 = 26 (< 160), spaceAbove = 110 - 14 = 96 (> spaceBelow, flips above)
      button.getBoundingClientRect = () =>
        ({ bottom: 140, left: 50, right: 150, top: 110, width: 100, height: 30 }) as DOMRect;
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });

      expect(result.current.panelStyle.top).toBeUndefined();
      expect(result.current.panelStyle.bottom).toBe(76);
      expect(result.current.panelStyle.maxHeight).toBe(96);

      // Viewport too small: negative available space clamps to 0.
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 40 });
      button.getBoundingClientRect = () =>
        ({ bottom: 40, left: 50, right: 150, top: 10, width: 100, height: 30 }) as DOMRect;
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });

      expect(result.current.panelStyle.maxHeight).toBe(0);
    } finally {
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        value: originalInnerHeight,
      });
      button.remove();
    }
  });

  it('keeps identical coords on scroll and handles null trigger rects', () => {
    const { result } = renderHook(() => useAnchoredPanel({ width: 200 }));
    const button = document.createElement('button');
    document.body.appendChild(button);
    button.getBoundingClientRect = () => null as unknown as DOMRect;

    try {
      act(() => {
        result.current.triggerRef.current = button;
      });
      act(() => {
        result.current.open();
      });

      // No measurable rect: the panel stays hidden and a scroll with no coords
      // on either side keeps the same null coords without re-rendering.
      expect(result.current.panelStyle.visibility).toBe('hidden');
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      expect(result.current.panelStyle.visibility).toBe('hidden');

      // Trigger becomes measurable: previous coords were null, next are real.
      button.getBoundingClientRect = () =>
        ({
          bottom: 100,
          left: 50,
          right: 150,
          top: 70,
          width: 100,
          height: 30,
          x: 50,
          y: 70,
          toJSON: () => ({}),
        }) as DOMRect;
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      expect(result.current.panelStyle.top).toBe(106);
      const stableStyle = result.current.panelStyle;

      // Identical rect on scroll keeps the existing coords object and style.
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      expect(result.current.panelStyle).toBe(stableStyle);

      // Trigger becomes unmeasurable again: coords reset to null.
      button.getBoundingClientRect = () => null as unknown as DOMRect;
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      expect(result.current.panelStyle.visibility).toBe('hidden');
    } finally {
      button.remove();
    }
  });

  it('falls back to zero width when trigger width has no minWidth', () => {
    const { result } = renderHook(() => useAnchoredPanel<HTMLDivElement>({ width: 'trigger' }));
    const trigger = document.createElement('div');
    document.body.appendChild(trigger);
    trigger.getBoundingClientRect = () =>
      ({ bottom: 100, left: 40, right: 200, top: 60, width: 160, height: 40 }) as DOMRect;

    try {
      expect(result.current.panelStyle.width).toBe('min(0px, calc(100vw - 16px))');

      act(() => {
        result.current.triggerRef.current = trigger;
      });
      act(() => {
        result.current.open();
      });

      expect(result.current.panelStyle.width).toBe(160);
    } finally {
      trigger.remove();
    }
  });

  it('invokes onDismiss on close, toggle, outside mousedown, and Escape, and restores focus to returnFocusRef', () => {
    const onDismiss = jest.fn();
    const input = document.createElement('input');
    document.body.appendChild(input);
    const returnFocusRef = { current: input };

    const { result } = renderHook(() =>
      useAnchoredPanel<HTMLDivElement>({ width: 200, onDismiss, returnFocusRef })
    );
    const trigger = document.createElement('div');
    document.body.appendChild(trigger);
    trigger.getBoundingClientRect = () =>
      ({ bottom: 100, left: 40, right: 200, top: 60, width: 160, height: 40 }) as DOMRect;

    try {
      act(() => {
        result.current.triggerRef.current = trigger;
      });

      act(() => {
        result.current.open();
      });
      act(() => {
        result.current.close();
      });
      expect(result.current.isOpen).toBe(false);
      expect(onDismiss).toHaveBeenCalledTimes(1);

      act(() => {
        result.current.toggle();
      });
      act(() => {
        result.current.toggle();
      });
      expect(onDismiss).toHaveBeenCalledTimes(2);

      act(() => {
        result.current.open();
      });
      act(() => {
        document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      });
      expect(result.current.isOpen).toBe(false);
      expect(onDismiss).toHaveBeenCalledTimes(3);

      act(() => {
        result.current.open();
      });
      act(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(result.current.isOpen).toBe(false);
      expect(onDismiss).toHaveBeenCalledTimes(4);
      expect(document.activeElement).toBe(input);
    } finally {
      input.remove();
      trigger.remove();
    }
  });
});
