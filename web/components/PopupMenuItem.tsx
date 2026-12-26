import type { MouseEventHandler, ReactNode } from 'react';

type PopupMenuItemProps = {
  icon: ReactNode;
  children: ReactNode;
  onClick: MouseEventHandler<HTMLButtonElement>;
  theme: 'dark' | 'light';
  className?: string;
  role?: 'menuitem';
  disabled?: boolean;
  title?: string;
};

const baseClassName =
  'w-full rounded-sm px-2 py-1.5 text-left text-[14px] transition-colors flex items-center gap-2';

export const POPUP_MENU_ICON_SLOT_CLASS_NAME =
  'inline-flex h-[18px] w-[18px] flex-shrink-0 items-center justify-center';

export function popupMenuItemClassName(
  theme: 'dark' | 'light',
  options?: { disabled?: boolean; active?: boolean; className?: string }
): string {
  const hoverClassName = theme === 'dark' ? 'hover:bg-white/10' : 'hover:bg-foreground/[0.07]';
  const activeClassName = theme === 'dark' ? 'bg-white/10' : 'bg-foreground/[0.07]';
  const stateClassName = options?.disabled
    ? 'cursor-not-allowed opacity-50'
    : `cursor-pointer ${options?.active ? activeClassName : ''} ${hoverClassName}`;

  return `${baseClassName} ${stateClassName} ${options?.className ?? ''}`;
}

export function PopupMenuItem({
  icon,
  children,
  onClick,
  theme,
  className,
  role = 'menuitem',
  disabled = false,
  title,
}: PopupMenuItemProps) {
  return (
    <button
      type="button"
      role={role}
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={popupMenuItemClassName(theme, { disabled, className })}
    >
      <span className={POPUP_MENU_ICON_SLOT_CLASS_NAME}>{icon}</span>
      {children}
    </button>
  );
}
