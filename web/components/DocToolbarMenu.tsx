'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { Check, ChevronRight, History, MoreHorizontal, PageWidth } from '@/icons/index';
import {
  POPUP_MENU_ICON_SLOT_CLASS_NAME,
  PopupMenuItem,
  popupMenuItemClassName,
} from '@/components/PopupMenuItem';
import { Portal } from '@/components/Portal';
import { SidebarPopup } from '@/components/sidebar/SidebarPopup';
import { useDismissableMenu } from '@/components/sidebar/useDismissableMenu';
import { useTheme } from '@/hooks/useTheme.hook';
import { DOCUMENT_WIDTH_OPTIONS } from '@/lib/document-width.util';
import {
  computeMenuPosition,
  MENU_VIEWPORT_MARGIN_PX,
  type MenuPosition,
} from '@/lib/menu-position.util';
import type { DocumentPageWidth } from '@/types/document.types';

// The toolbar is server-rendered and the menu opens on a click, so the layout
// effect only exists to measure before paint in the browser.
const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

const SUBMENU_GAP_PX = 0;
// Matches `--nd-menu-surface-padding` in `styles/app.css` so the first submenu
// option lines up horizontally with the `Page width` row.
const MENU_SURFACE_PADDING_PX = 6;
const SUBMENU_CLOSE_DELAY_MS = 120;
const MAIN_MENU_MIN_WIDTH = '14.5rem';
const SUBMENU_MIN_WIDTH = '9.5rem';

type SubmenuPosition = {
  left: number;
  top: number;
};

function computeSubmenuPosition({
  parentMenuRect,
  triggerRowRect,
  submenuSize,
  viewport,
}: {
  parentMenuRect: DOMRect;
  triggerRowRect: DOMRect;
  submenuSize: { width: number; height: number };
  viewport: { width: number; height: number };
}): SubmenuPosition {
  const leftSide = parentMenuRect.left - submenuSize.width - SUBMENU_GAP_PX;
  const rightSide = parentMenuRect.right + SUBMENU_GAP_PX;
  const fitsLeft = leftSide >= MENU_VIEWPORT_MARGIN_PX;
  const maxLeft = Math.max(
    MENU_VIEWPORT_MARGIN_PX,
    viewport.width - submenuSize.width - MENU_VIEWPORT_MARGIN_PX
  );
  const preferredLeft = fitsLeft ? leftSide : rightSide;
  const left = Math.min(Math.max(preferredLeft, MENU_VIEWPORT_MARGIN_PX), maxLeft);

  const preferredTop = triggerRowRect.top - MENU_SURFACE_PADDING_PX;
  const maxTop = Math.max(
    MENU_VIEWPORT_MARGIN_PX,
    viewport.height - submenuSize.height - MENU_VIEWPORT_MARGIN_PX
  );
  const top = Math.min(Math.max(preferredTop, MENU_VIEWPORT_MARGIN_PX), maxTop);

  return { left, top };
}

type DocToolbarMenuProps = {
  /** Current document reading width preset. */
  pageWidth?: DocumentPageWidth;
  /** Whether the viewer may change the document's saved page width. */
  canEditPageWidth?: boolean;
  onPageWidthChange?: (width: DocumentPageWidth) => void;
  /** Whether version history can be opened (online, not trashed, signed in). */
  canViewVersionHistory: boolean;
  onVersionHistoryToggle?: () => void;
};

/**
 * The document toolbar's overflow menu. It opens leftwards from the top-right
 * trigger so it never straddles into the comments rail; its `Page width` row
 * opens a matching submenu to the left of the menu.
 */
export function DocToolbarMenu({
  pageWidth = 'DEFAULT',
  canEditPageWidth = false,
  onPageWidthChange,
  canViewVersionHistory,
  onVersionHistoryToggle,
}: DocToolbarMenuProps) {
  const { resolvedTheme } = useTheme();
  const [isOpen, setIsOpen] = useState(false);
  const [isWidthMenuOpen, setIsWidthMenuOpen] = useState(false);
  const [position, setPosition] = useState<MenuPosition | null>(null);
  const [widthMenuPosition, setWidthMenuPosition] = useState<SubmenuPosition | null>(null);

  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const widthRowRef = useRef<HTMLButtonElement>(null);
  const widthMenuRef = useRef<HTMLDivElement>(null);
  const widthCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Bumped by keyboard activation so an already-visible submenu still focuses
  // its checked option once its position (and therefore visibility) is applied.
  const [focusSelectedWidthRequest, setFocusSelectedWidthRequest] = useState(0);
  // Desktop clicks fire mouseenter before click: without this guard the click
  // immediately toggles closed the submenu that hover just opened.
  const openedByHoverRef = useRef(false);

  const clearWidthCloseTimer = useCallback(() => {
    if (widthCloseTimerRef.current !== null) {
      clearTimeout(widthCloseTimerRef.current);
      widthCloseTimerRef.current = null;
    }
  }, []);

  const closeAllMenus = useCallback(() => {
    clearWidthCloseTimer();
    openedByHoverRef.current = false;
    setFocusSelectedWidthRequest(0);
    setWidthMenuPosition(null);
    setIsWidthMenuOpen(false);
    setIsOpen(false);
  }, [clearWidthCloseTimer]);

  const closeWidthMenu = useCallback(() => {
    clearWidthCloseTimer();
    openedByHoverRef.current = false;
    setFocusSelectedWidthRequest(0);
    setWidthMenuPosition(null);
    setIsWidthMenuOpen(false);
  }, [clearWidthCloseTimer]);

  const openWidthMenu = useCallback(
    (source: 'hover' | 'explicit' = 'explicit') => {
      clearWidthCloseTimer();
      openedByHoverRef.current = source === 'hover';
      setIsWidthMenuOpen(true);
    },
    [clearWidthCloseTimer]
  );

  const scheduleCloseWidthMenu = useCallback(() => {
    clearWidthCloseTimer();
    widthCloseTimerRef.current = setTimeout(() => {
      const hadSubmenuFocus = widthMenuRef.current?.contains(document.activeElement) ?? false;
      openedByHoverRef.current = false;
      setFocusSelectedWidthRequest(0);
      setWidthMenuPosition(null);
      setIsWidthMenuOpen(false);
      widthCloseTimerRef.current = null;
      if (hadSubmenuFocus) {
        widthRowRef.current?.focus();
      }
    }, SUBMENU_CLOSE_DELAY_MS);
  }, [clearWidthCloseTimer]);

  useEffect(() => {
    return () => clearWidthCloseTimer();
  }, [clearWidthCloseTimer]);

  useEffect(() => {
    if (
      !isWidthMenuOpen ||
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    ) {
      return;
    }
    const desktopQuery = window.matchMedia('(min-width: 64rem)');
    const handleViewportChange = (event: MediaQueryListEvent) => {
      if (event.matches) {
        return;
      }
      const hadSubmenuFocus = widthMenuRef.current?.contains(document.activeElement) ?? false;
      closeWidthMenu();
      if (hadSubmenuFocus) {
        buttonRef.current?.focus();
      }
    };
    desktopQuery.addEventListener('change', handleViewportChange);
    return () => {
      desktopQuery.removeEventListener('change', handleViewportChange);
    };
  }, [isWidthMenuOpen, closeWidthMenu]);

  const additionalRefs = useMemo(() => [widthMenuRef], []);

  const handleEscape = useCallback(() => {
    if (isWidthMenuOpen) {
      closeWidthMenu();
      widthRowRef.current?.focus();
      return;
    }
    closeAllMenus();
    buttonRef.current?.focus();
  }, [isWidthMenuOpen, closeWidthMenu, closeAllMenus]);

  useDismissableMenu({
    isOpen,
    triggerRef: buttonRef,
    popupRef: menuRef,
    additionalRefs,
    onEscape: handleEscape,
    onDismiss: closeAllMenus,
  });

  useIsomorphicLayoutEffect(() => {
    if (!isOpen) {
      return;
    }

    const updatePosition = () => {
      const trigger = buttonRef.current;
      const menu = menuRef.current;
      if (!trigger || !menu) {
        return;
      }

      const triggerRect = trigger.getBoundingClientRect();
      const { width, height } = menu.getBoundingClientRect();
      setPosition(
        computeMenuPosition({
          trigger: triggerRect,
          menu: { width, height },
          viewport: { width: window.innerWidth, height: window.innerHeight },
          anchorEdgeX: triggerRect.right,
          alignment: 'before-edge',
        })
      );
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    return () => {
      window.removeEventListener('resize', updatePosition);
    };
  }, [isOpen]);

  useIsomorphicLayoutEffect(() => {
    if (!isOpen || !isWidthMenuOpen) {
      return;
    }

    const updateSubmenuPosition = () => {
      const parentMenu = menuRef.current;
      const triggerRow = widthRowRef.current;
      const submenu = widthMenuRef.current;
      if (!parentMenu || !triggerRow || !submenu) {
        return;
      }

      const { width, height } = submenu.getBoundingClientRect();
      setWidthMenuPosition(
        computeSubmenuPosition({
          parentMenuRect: parentMenu.getBoundingClientRect(),
          triggerRowRect: triggerRow.getBoundingClientRect(),
          submenuSize: { width, height },
          viewport: { width: window.innerWidth, height: window.innerHeight },
        })
      );
    };

    updateSubmenuPosition();

    window.addEventListener('resize', updateSubmenuPosition);
    return () => {
      window.removeEventListener('resize', updateSubmenuPosition);
    };
  }, [isOpen, isWidthMenuOpen, position]);

  useIsomorphicLayoutEffect(() => {
    if (
      !isOpen ||
      !isWidthMenuOpen ||
      widthMenuPosition === null ||
      focusSelectedWidthRequest === 0
    ) {
      return;
    }

    const activeOption =
      widthMenuRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ??
      widthMenuRef.current?.querySelector<HTMLButtonElement>('[role="menuitemradio"]');
    if (!activeOption) {
      return;
    }
    activeOption.focus();
    setFocusSelectedWidthRequest(0);
  }, [isOpen, isWidthMenuOpen, widthMenuPosition, focusSelectedWidthRequest]);

  const handleWidthTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowLeft' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      setFocusSelectedWidthRequest((request) => request + 1);
      openWidthMenu();
    }
  };

  const handleSubmenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      closeWidthMenu();
      widthRowRef.current?.focus();
      return;
    }

    if (
      event.key !== 'ArrowDown' &&
      event.key !== 'ArrowUp' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return;
    }

    const options = Array.from(
      widthMenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? []
    );
    if (options.length === 0) {
      return;
    }
    event.preventDefault();
    if (event.key === 'Home') {
      options[0]?.focus();
      return;
    }
    if (event.key === 'End') {
      options[options.length - 1]?.focus();
      return;
    }
    const currentIndex = options.indexOf(document.activeElement as HTMLButtonElement);
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    const nextIndex = (currentIndex + delta + options.length) % options.length;
    options[nextIndex]?.focus();
  };

  const showPageWidthControl = canEditPageWidth && !!onPageWidthChange;
  const currentWidthLabel =
    DOCUMENT_WIDTH_OPTIONS.find((option) => option.value === pageWidth)?.label ?? 'Default';

  return (
    <div className="relative flex items-center">
      <button
        ref={buttonRef}
        id="doc-more-btn"
        type="button"
        onClick={() => {
          if (isOpen) {
            closeAllMenus();
          } else {
            setIsOpen(true);
          }
        }}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-label="More document actions"
        title="More document actions"
        className={[
          'inline-flex items-center justify-center rounded-sm transition-colors duration-150',
          'h-9 w-8 md:h-[30px] md:w-[30px]',
          isOpen
            ? 'text-primary bg-[var(--nd-toolbar-hover-bg)]'
            : 'text-foreground hover:text-primary hover:bg-[var(--nd-toolbar-hover-bg)]',
          'cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
        ].join(' ')}
      >
        {/* Same icon size as the comments toggle, so the two glyphs are inked
            to the same width inside identical 30px boxes. */}
        <MoreHorizontal size={19} wide />
      </button>

      {isOpen && (
        <Portal>
          <SidebarPopup
            theme={resolvedTheme}
            label="Document actions"
            style={{
              ...(position ?? { visibility: 'hidden' }),
              minWidth: MAIN_MENU_MIN_WIDTH,
            }}
            popupRef={menuRef}
          >
            {showPageWidthControl && (
              <div
                role="none"
                className="hidden lg:block"
                onMouseEnter={() => {
                  if (!isWidthMenuOpen) {
                    openWidthMenu('hover');
                  } else {
                    clearWidthCloseTimer();
                  }
                }}
                onMouseLeave={scheduleCloseWidthMenu}
              >
                <button
                  ref={widthRowRef}
                  type="button"
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={isWidthMenuOpen}
                  onClick={() => {
                    if (isWidthMenuOpen && !openedByHoverRef.current) {
                      closeWidthMenu();
                    } else {
                      openWidthMenu('explicit');
                    }
                  }}
                  onKeyDown={handleWidthTriggerKeyDown}
                  className={popupMenuItemClassName(resolvedTheme, { active: isWidthMenuOpen })}
                >
                  <span className={POPUP_MENU_ICON_SLOT_CLASS_NAME}>
                    <PageWidth size={16} className="opacity-90" />
                  </span>
                  <span className="flex-1 truncate">Page width</span>
                  <span
                    aria-hidden="true"
                    className="flex-shrink-0 text-[12.5px] font-normal opacity-55"
                  >
                    {currentWidthLabel}
                  </span>
                  <ChevronRight size={13} strokeWidth={2} className="flex-shrink-0 opacity-55" />
                </button>
              </div>
            )}
            <div role="none" onMouseEnter={scheduleCloseWidthMenu}>
              <PopupMenuItem
                theme={resolvedTheme}
                disabled={!canViewVersionHistory}
                title={
                  canViewVersionHistory
                    ? 'View and restore earlier versions'
                    : 'Version history is available while this document is online and not in the trash'
                }
                icon={<History size={16} className="opacity-90" />}
                onClick={() => {
                  if (!canViewVersionHistory) return;
                  closeAllMenus();
                  onVersionHistoryToggle?.();
                }}
              >
                Version history
              </PopupMenuItem>
            </div>
          </SidebarPopup>

          {showPageWidthControl && isWidthMenuOpen && (
            <div
              className="hidden lg:block"
              onMouseEnter={clearWidthCloseTimer}
              onMouseLeave={scheduleCloseWidthMenu}
              onKeyDown={handleSubmenuKeyDown}
            >
              <SidebarPopup
                theme={resolvedTheme}
                label="Page width"
                style={{
                  ...(widthMenuPosition ?? { visibility: 'hidden' }),
                  minWidth: SUBMENU_MIN_WIDTH,
                }}
                popupRef={widthMenuRef}
              >
                {DOCUMENT_WIDTH_OPTIONS.map((option) => {
                  const isSelected = pageWidth === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isSelected}
                      onClick={() => onPageWidthChange(option.value)}
                      className={popupMenuItemClassName(resolvedTheme, {
                        className: 'justify-between',
                      })}
                    >
                      <span className={isSelected ? 'font-medium' : undefined}>{option.label}</span>
                      {isSelected && (
                        <Check size={14} strokeWidth={2.2} className="flex-shrink-0 opacity-90" />
                      )}
                    </button>
                  );
                })}
              </SidebarPopup>
            </div>
          )}
        </Portal>
      )}
    </div>
  );
}
