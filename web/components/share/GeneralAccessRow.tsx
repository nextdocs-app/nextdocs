'use client';

import type { ReactNode } from 'react';

/**
 * One General Access row: an icon tile, the audience mode control, an optional level
 * control, and a provenance line. Both audiences render through it so their layout
 * cannot drift apart.
 */
export function GeneralAccessRow({
  active,
  icon,
  modeControl,
  levelControl,
  footer,
  modeTriggerRef,
  rowRef,
  interactive = modeTriggerRef !== undefined,
}: {
  active: boolean;
  icon: ReactNode;
  modeControl: ReactNode;
  levelControl?: ReactNode;
  footer: ReactNode;
  /** Clicking the row outside the level column and source notes toggles this mode dropdown. */
  modeTriggerRef?: React.RefObject<HTMLButtonElement | null>;
  rowRef?: React.RefObject<HTMLDivElement | null>;
  /** Enables row-wide click and hover feedback when the mode dropdown can be toggled. */
  interactive?: boolean;
}) {
  return (
    <div
      ref={rowRef}
      onClick={interactive ? () => modeTriggerRef?.current?.click() : undefined}
      className={`flex items-center gap-2.5 rounded-lg px-2 py-1 transition-colors ${
        interactive ? 'hover:bg-sidebar-accent/40 cursor-pointer' : ''
      }`}
    >
      <span
        className={`
          inline-flex h-8 w-8 rounded-md flex-shrink-0 items-center justify-center select-none transition-colors
          ${
            active
              ? 'bg-emerald-500/10 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-400'
              : 'bg-sidebar-accent text-muted-foreground'
          }
        `}
      >
        {icon}
      </span>

      <div className="min-w-0 flex-1">
        <div className="-ml-1.5 min-w-0 leading-5">{modeControl}</div>
        <div>{footer}</div>
      </div>
      {levelControl && (
        <div className="flex flex-shrink-0 items-center" onClick={(e) => e.stopPropagation()}>
          {levelControl}
        </div>
      )}
    </div>
  );
}
