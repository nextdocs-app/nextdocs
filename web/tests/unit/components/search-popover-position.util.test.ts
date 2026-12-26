import { act, renderHook } from '@testing-library/react';
import { createRef } from 'react';
import {
  computePopoverPosition,
  useTrackedPopoverPosition,
} from '../../../components/search/search-popover-position.util';

describe('search-popover-position.util', () => {
  const originalInnerWidth = window.innerWidth;
  const originalInnerHeight = window.innerHeight;

  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: originalInnerHeight,
    });
    jest.restoreAllMocks();
  });

  function makeAnchor(rect: Partial<DOMRect>) {
    const el = document.createElement('button');
    jest.spyOn(el, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 0,
      bottom: 0,
      width: 0,
      height: 0,
      toJSON: () => ({}),
      ...rect,
    });
    return el;
  }

  it('returns undefined when anchor is null', () => {
    expect(computePopoverPosition(null, { width: 240, maxHeight: 200, flipMinSpace: 100 })).toBe(
      undefined
    );
  });

  it('places below when space permits and clamps left and width to viewport margins', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 300 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 600 });

    const anchor = makeAnchor({ left: 250, top: 80, bottom: 110 });
    const style = computePopoverPosition(anchor, {
      width: 320,
      maxHeight: 240,
      flipMinSpace: 120,
    });

    expect(style).toEqual({
      position: 'fixed',
      inset: 'auto',
      margin: 0,
      top: 116,
      left: 8,
      width: 284,
      maxHeight: 240,
      transformOrigin: 'top left',
    });
  });

  it('flips above the anchor when vertical space below is smaller than space above', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 800 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 400 });

    const anchor = makeAnchor({ left: 40, top: 340, bottom: 370 });
    const style = computePopoverPosition(anchor, {
      width: 240,
      maxHeight: 220,
      flipMinSpace: 100,
    });

    expect(style).toEqual({
      position: 'fixed',
      inset: 'auto',
      margin: 0,
      bottom: 66,
      left: 40,
      width: 240,
      maxHeight: 220,
      transformOrigin: 'bottom left',
    });
  });

  it('ignores scrolls inside the popover panel and re-measures on outside scroll or resize', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 800 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 600 });
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 1;
    });
    jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    const anchor = document.createElement('button');
    const panel = document.createElement('div');
    const innerChild = document.createElement('span');
    panel.appendChild(innerChild);

    let top = 100;
    jest.spyOn(anchor, 'getBoundingClientRect').mockImplementation(() => ({
      x: 20,
      y: top,
      left: 20,
      top,
      right: 100,
      bottom: top + 30,
      width: 80,
      height: 30,
      toJSON: () => ({}),
    }));

    const anchorRef = createRef<HTMLElement>();
    const panelRef = createRef<HTMLElement>();
    anchorRef.current = anchor;
    panelRef.current = panel;

    const { result } = renderHook(() =>
      useTrackedPopoverPosition(anchorRef, panelRef, true, {
        width: 240,
        maxHeight: 200,
        flipMinSpace: 100,
      })
    );
    expect(result.current.style?.top).toBe(136);

    // Scrolling inside the popover itself must not re-measure.
    top = 200;
    act(() => {
      innerChild.dispatchEvent(new Event('scroll', { bubbles: false }));
    });
    expect(result.current.style?.top).toBe(136);

    // Ancestor scroll updates coordinates.
    act(() => {
      window.dispatchEvent(new Event('scroll'));
    });
    expect(result.current.style?.top).toBe(236);

    // Resize updates coordinates too (no-op when unchanged keeps state stable).
    top = 260;
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(result.current.style?.top).toBe(296);

    act(() => {
      result.current.clear();
    });
    expect(result.current.style).toBeUndefined();
  });
});
