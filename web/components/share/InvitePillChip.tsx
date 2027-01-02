'use client';

import { UserAvatar } from '@/components/UserAvatar';
import { CircleAlert, Close } from '@/icons';
import { memberDisplayName, type InvitePill } from './memberInvite';

export function InvitePillChip({
  pill,
  isSaving,
  onRemove,
}: {
  pill: InvitePill;
  isSaving: boolean;
  onRemove: (key: string) => void;
}) {
  if (pill.kind === 'member') {
    const name = memberDisplayName(pill.member);
    return (
      <span
        title={pill.member.email}
        className="
          inline-flex items-center gap-1.5 max-w-full
          rounded-full border border-border/80 dark:border-white/15
          bg-background dark:bg-white/10
          pl-1 pr-1 py-0.5
          text-[13px] font-medium leading-tight text-sidebar-foreground
          shadow-[0_1px_1px_rgba(0,0,0,0.03)]
          animate-in fade-in zoom-in-95 duration-100
        "
      >
        <UserAvatar
          size="xs"
          seed={pill.member.userId}
          name={name}
          src={pill.member.avatarUrl}
          className="!h-[18px] !w-[18px] flex-shrink-0"
        />
        <span className="truncate max-w-[140px]">{name}</span>
        <button
          type="button"
          disabled={isSaving}
          onClick={(event) => {
            event.stopPropagation();
            onRemove(pill.key);
          }}
          aria-label={`Remove ${name}`}
          className="
            inline-flex h-4 w-4 flex-shrink-0 items-center justify-center rounded-full
            text-muted-foreground hover:text-sidebar-foreground hover:bg-sidebar-accent
            disabled:opacity-50 disabled:cursor-not-allowed
            transition-colors cursor-pointer
            [--nd-focus-outline-offset:1px] focus-visible:nd-focus-outline
          "
        >
          <Close size={10} strokeWidth={2.2} />
        </button>
      </span>
    );
  }

  return (
    <span
      title={pill.reason}
      className="
        inline-flex items-center gap-1 max-w-full
        rounded-full border border-destructive/35
        bg-destructive/10 dark:bg-red-500/15
        pl-1.5 pr-1 py-0.5
        text-[13px] font-medium leading-tight text-destructive dark:text-red-400
        animate-in fade-in zoom-in-95 duration-100
      "
    >
      <CircleAlert size={12} aria-hidden="true" className="flex-shrink-0" />
      <span className="truncate max-w-[150px]">{pill.raw}</span>
      <button
        type="button"
        disabled={isSaving}
        onClick={(event) => {
          event.stopPropagation();
          onRemove(pill.key);
        }}
        aria-label={`Remove ${pill.raw}`}
        className="
          inline-flex h-4 w-4 flex-shrink-0 items-center justify-center rounded-full
          text-destructive/80 hover:text-destructive hover:bg-destructive/15
          dark:text-red-400/80 dark:hover:text-red-300 dark:hover:bg-red-500/20
          disabled:opacity-50 disabled:cursor-not-allowed
          transition-colors cursor-pointer
          [--nd-focus-outline-offset:1px] focus-visible:nd-focus-outline
        "
      >
        <Close size={10} strokeWidth={2.2} />
      </button>
    </span>
  );
}
