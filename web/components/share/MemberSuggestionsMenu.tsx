'use client';

import { Portal } from '@/components/Portal';
import { UserAvatar } from '@/components/UserAvatar';
import type { WorkspaceMember } from '@/types/workspace.types';
import { memberDisplayName, type CandidateRow } from './memberInvite';

/**
 * The portaled suggestions popover. It lives in `document.body` so the fixed
 * coordinates survive SharePanel's enter animation (a transform creates a
 * containing block for fixed descendants) and its overflow-hidden shell.
 */
export function MemberSuggestionsMenu({
  menuRef,
  style,
  listboxId,
  workspaceMembers,
  isMembersLoadFailed,
  onRetryLoadMembers,
  candidateRows,
  selectedMembers,
  totalOtherWorkspaceMembers,
  trimmedQuery,
  effectiveActiveIndex,
  activeRowRef,
  onSelectMember,
  onHighlight,
}: {
  menuRef: React.RefObject<HTMLDivElement | null>;
  style: React.CSSProperties;
  listboxId: string;
  workspaceMembers: WorkspaceMember[] | null;
  isMembersLoadFailed: boolean;
  onRetryLoadMembers: () => void;
  candidateRows: CandidateRow[];
  selectedMembers: WorkspaceMember[];
  totalOtherWorkspaceMembers: number;
  trimmedQuery: string;
  effectiveActiveIndex: number;
  activeRowRef: React.RefObject<HTMLDivElement | null>;
  onSelectMember: (member: WorkspaceMember) => void;
  onHighlight: (index: number) => void;
}) {
  const headingId = `${listboxId}-label`;

  return (
    <Portal>
      <div
        ref={menuRef}
        data-member-invite-menu=""
        style={style}
        className="
          z-[9999] overflow-y-auto overflow-x-hidden
          rounded-xl border border-border dark:border-white/10
          bg-card text-sidebar-foreground
          shadow-[0_8px_24px_-4px_rgba(0,0,0,0.12),0_2px_6px_-2px_rgba(0,0,0,0.08)]
          dark:shadow-[0_8px_24px_-4px_rgba(0,0,0,0.55)]
          p-1.5
          animate-in fade-in duration-100
        "
      >
        {isMembersLoadFailed ? (
          <div className="flex items-center justify-between gap-2 px-2.5 py-2.5">
            <p role="alert" className="text-[13px] text-muted-foreground">
              Could not load workspace members.
            </p>
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={onRetryLoadMembers}
              className="flex-shrink-0 rounded-md px-2 py-1 text-[13px] font-medium text-sidebar-foreground hover:bg-sidebar-accent transition-colors focus-visible:nd-focus-outline cursor-pointer"
            >
              Try again
            </button>
          </div>
        ) : workspaceMembers === null ? (
          <p role="status" className="px-2.5 py-3 text-[13px] text-muted-foreground">
            Loading workspace members…
          </p>
        ) : candidateRows.length === 0 ? (
          trimmedQuery.length > 0 ? (
            <div role="status" className="px-2.5 py-2.5">
              <p className="text-[13px] text-sidebar-foreground">
                No workspace member matches “{trimmedQuery}”.
              </p>
              <p className="mt-0.5 text-[13px] text-muted-foreground">
                Only members of this workspace can be added.
              </p>
            </div>
          ) : totalOtherWorkspaceMembers === 0 ? (
            <p role="status" className="px-2.5 py-2.5 text-[13px] text-muted-foreground">
              No other members in this workspace yet.
            </p>
          ) : selectedMembers.length > 0 ? (
            <p role="status" className="px-2.5 py-2.5 text-[13px] text-muted-foreground">
              All available workspace members are selected.
            </p>
          ) : (
            <p role="status" className="px-2.5 py-2.5 text-[13px] text-muted-foreground">
              Everyone in this workspace already has access.
            </p>
          )
        ) : (
          <>
            <p
              id={headingId}
              className="px-2.5 pb-1 pt-1 text-[13.5px] font-medium text-muted-foreground select-none"
            >
              Workspace members
            </p>
            <div
              id={listboxId}
              role="listbox"
              aria-labelledby={headingId}
              className="flex flex-col gap-0.5"
            >
              {candidateRows.map((row, index) => {
                const name = memberDisplayName(row.member);
                const isAdded = row.status === 'added';
                const isHighlighted = !isAdded && index === effectiveActiveIndex;

                return (
                  <div
                    key={row.member.userId}
                    ref={isHighlighted ? activeRowRef : undefined}
                    id={`${listboxId}-opt-${index}`}
                    role="option"
                    aria-selected={isHighlighted}
                    aria-disabled={isAdded || undefined}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => {
                      if (!isAdded) onHighlight(index);
                    }}
                    onClick={() => {
                      if (!isAdded) onSelectMember(row.member);
                    }}
                    className={`
                      flex items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors select-none
                      ${
                        isAdded
                          ? 'opacity-60 cursor-default'
                          : isHighlighted
                            ? 'bg-sidebar-accent/70 dark:bg-white/10 cursor-pointer'
                            : 'hover:bg-sidebar-accent/50 dark:hover:bg-white/5 cursor-pointer'
                      }
                    `}
                  >
                    <UserAvatar
                      size="md"
                      seed={row.member.userId}
                      name={name}
                      src={row.member.avatarUrl}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="truncate text-[14px] font-medium leading-snug text-sidebar-foreground">
                          {name}
                        </span>
                        {row.hint && (
                          <span className="flex-shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10.5px] font-medium leading-none text-muted-foreground">
                            {row.hint}
                          </span>
                        )}
                      </div>
                      <p className="truncate text-[13px] leading-4 text-muted-foreground">
                        {row.member.email}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </Portal>
  );
}
