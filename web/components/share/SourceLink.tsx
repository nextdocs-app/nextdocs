'use client';

import type { ReactNode } from 'react';

/** `From “Parent Wiki”`, keeping bare prefixes readable when a title is hidden. */
export function formatSourceLabel(prefix: string, title?: string | null): string {
  const trimmed = title?.trim();
  return trimmed ? `${prefix} “${trimmed}”` : prefix;
}

/**
 * A provenance note: muted text naming where an access level comes from,
 * rendered as a quiet text link when its source can be opened. The row itself
 * carries the emphasis, so a bordered badge would only add noise.
 */
export function SourceLink({
  children,
  onClick,
  title,
  className = '',
}: {
  children: ReactNode;
  onClick?: () => void;
  title?: string;
  className?: string;
}) {
  const base = `block min-w-0 max-w-full truncate text-left text-[13px] leading-4 text-muted-foreground ${className}`;

  if (onClick) {
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onClick();
        }}
        title={title}
        className={`${base} cursor-pointer rounded-sm underline-offset-2 transition-colors hover:text-sidebar-foreground hover:underline focus-visible:nd-focus-outline`}
      >
        {children}
      </button>
    );
  }

  return (
    <span title={title} className={base}>
      {children}
    </span>
  );
}
