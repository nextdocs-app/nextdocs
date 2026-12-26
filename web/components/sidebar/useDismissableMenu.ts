'use client';

import { useEffect, useRef, type RefObject } from 'react';

type DismissableMenu = {
  isOpen: boolean;
  triggerRef: RefObject<HTMLElement | null>;
  popupRef: RefObject<HTMLElement | null>;
  /** Additional portalled regions (such as submenus) that count as inside. */
  additionalRefs?: ReadonlyArray<RefObject<HTMLElement | null>>;
  /** Overrides Escape handling (e.g. close a nested submenu before the parent). */
  onEscape?: () => void;
  onDismiss: () => void;
};

/**
 * Closes a rail menu on an outside press or Escape.
 *
 * The menu renders at the rail root rather than beside its trigger, so it
 * cannot rely on focus leaving a wrapper; dismissal listens on the document
 * instead of being re-implemented per menu.
 */
export function useDismissableMenu({
  isOpen,
  triggerRef,
  popupRef,
  additionalRefs,
  onEscape,
  onDismiss,
}: DismissableMenu) {
  const onDismissRef = useRef(onDismiss);
  const onEscapeRef = useRef(onEscape);
  const additionalRefsRef = useRef(additionalRefs);

  useEffect(() => {
    onDismissRef.current = onDismiss;
  }, [onDismiss]);

  useEffect(() => {
    onEscapeRef.current = onEscape;
  }, [onEscape]);

  useEffect(() => {
    additionalRefsRef.current = additionalRefs;
  }, [additionalRefs]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handleOutsidePress = (event: MouseEvent) => {
      const target = event.target as Node;
      // The press that toggles the trigger must reach the trigger's own click
      // handler; closing here would immediately reopen the menu.
      if (triggerRef.current?.contains(target) || popupRef.current?.contains(target)) {
        return;
      }
      if (additionalRefsRef.current?.some((ref) => ref.current?.contains(target))) {
        return;
      }
      onDismissRef.current();
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (onEscapeRef.current) {
          onEscapeRef.current();
          return;
        }
        onDismissRef.current();
      }
    };

    document.addEventListener('mousedown', handleOutsidePress);
    document.addEventListener('keydown', handleEscape);

    return () => {
      document.removeEventListener('mousedown', handleOutsidePress);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isOpen, triggerRef, popupRef]);
}
