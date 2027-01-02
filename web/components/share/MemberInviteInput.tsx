'use client';

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react';
import { useAnchoredPanel } from '@/hooks/useAnchoredPanel.hook';
import type { Collaborator, DocumentAccessLevel } from '@/services/document.service';
import type { WorkspaceMember } from '@/types/workspace.types';
import { AccessDropdown } from './AccessDropdown';
import { InvitePillChip } from './InvitePillChip';
import { MemberSuggestionsMenu } from './MemberSuggestionsMenu';
import {
  buildCandidateRows,
  hasTokenDelimiter,
  mapCollaboratorsByUserId,
  resolveTokensToPills,
  splitAllTokens,
  splitCommittedTokens,
  type CommitTokensResult,
  type InvitePill,
} from './memberInvite';
import { INVITE_ACCESS_OPTIONS } from './shareOptions';

const MENU_MIN_WIDTH = 240;
const MENU_MAX_HEIGHT = 240;

interface MemberInviteInputProps {
  workspaceMembers: WorkspaceMember[] | null;
  isMembersLoadFailed: boolean;
  onRetryLoadMembers: () => void;
  collaborators: readonly Collaborator[];
  currentUserId?: string | null;
  pills: InvitePill[];
  onPillsChange: (next: InvitePill[]) => void;
  query: string;
  onQueryChange: (next: string) => void;
  inviteAccess: DocumentAccessLevel;
  onInviteAccessChange: (next: DocumentAccessLevel) => void;
  isSaving: boolean;
  error?: string | null;
  onClearError?: () => void;
  onSubmit: (members: WorkspaceMember[]) => void;
}

export function MemberInviteInput({
  workspaceMembers,
  isMembersLoadFailed,
  onRetryLoadMembers,
  collaborators,
  currentUserId,
  pills,
  onPillsChange,
  query,
  onQueryChange,
  inviteAccess,
  onInviteAccessChange,
  isSaving,
  error,
  onClearError,
  onSubmit,
}: MemberInviteInputProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const activeRowRef = useRef<HTMLDivElement>(null);

  const [activeIndex, setActiveIndex] = useState(-1);
  const [notice, setNotice] = useState<string | null>(null);

  const dismissMenu = useCallback(() => setActiveIndex(-1), []);
  const {
    isOpen,
    triggerRef,
    panelRef,
    panelStyle,
    open: openMenu,
    close: closeMenu,
  } = useAnchoredPanel<HTMLDivElement>({
    width: 'trigger',
    minWidth: MENU_MIN_WIDTH,
    maxHeight: MENU_MAX_HEIGHT,
    align: 'left',
    onDismiss: dismissMenu,
    returnFocusRef: inputRef,
  });

  const listboxId = useId();
  const statusId = useId();

  // `workspaceMembers` can arrive empty when a previous load failed; the flag
  // wins so guard checks never resolve tokens against a bogus empty roster.
  const isRosterUnavailable = isMembersLoadFailed || workspaceMembers === null;
  const rosterUnavailableNotice = isMembersLoadFailed
    ? 'Could not load workspace members. Try again.'
    : 'Workspace members are still loading…';

  const collaboratorsByUserId = useMemo(
    () => mapCollaboratorsByUserId(collaborators),
    [collaborators]
  );

  const selectedMembers = useMemo(
    () =>
      pills
        .filter((pill): pill is Extract<InvitePill, { kind: 'member' }> => pill.kind === 'member')
        .map((pill) => pill.member),
    [pills]
  );

  const invalidCount = useMemo(
    () => pills.filter((pill) => pill.kind === 'invalid').length,
    [pills]
  );

  const selectedUserIds = useMemo(
    () => new Set(selectedMembers.map((member) => member.userId)),
    [selectedMembers]
  );

  const candidateRows = useMemo(
    () =>
      !isRosterUnavailable && workspaceMembers
        ? buildCandidateRows(workspaceMembers, {
            currentUserId,
            collaboratorsByUserId,
            selectedUserIds,
            query,
          })
        : [],
    [
      isRosterUnavailable,
      workspaceMembers,
      currentUserId,
      collaboratorsByUserId,
      selectedUserIds,
      query,
    ]
  );

  const selectableCount = useMemo(
    () => candidateRows.filter((row) => row.status === 'selectable').length,
    [candidateRows]
  );

  const totalOtherWorkspaceMembers = useMemo(() => {
    if (!workspaceMembers) return 0;
    return workspaceMembers.filter((m) => !currentUserId || m.userId !== currentUserId).length;
  }, [workspaceMembers, currentUserId]);

  const trimmedQuery = query.trim();
  const hasOpenListbox = isOpen && !isRosterUnavailable && candidateRows.length > 0;

  // Derive the effective highlighted row without an effect so there are no
  // cascading renders. When typing a query, default to the first selectable
  // match so Enter picks immediately; when empty, stay unhighlighted so Enter
  // submits already-selected pills.
  const effectiveActiveIndex =
    !isOpen || selectableCount === 0
      ? -1
      : activeIndex >= 0 && activeIndex < selectableCount
        ? activeIndex
        : trimmedQuery.length > 0
          ? 0
          : -1;

  // Keep highlighted option visible during keyboard navigation.
  useEffect(() => {
    activeRowRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [effectiveActiveIndex]);

  const commitTokens = (rawTokens: string[]): CommitTokensResult => {
    if (rawTokens.length === 0) {
      return {
        nextPills: pills,
        addedMembers: [],
        blocked: false,
        noticeMessage: null,
      };
    }

    return resolveTokensToPills(rawTokens, {
      currentPills: pills,
      members: workspaceMembers!,
      currentUserId,
      collaboratorsByUserId,
      selectedUserIds,
    });
  };

  const selectMember = (member: WorkspaceMember) => {
    onClearError?.();
    setNotice(null);
    onPillsChange([
      ...pills,
      {
        kind: 'member',
        key: `member-${member.userId}`,
        member,
      },
    ]);
    onQueryChange('');
    setActiveIndex(-1);
    inputRef.current?.focus();
  };

  const removePill = (key: string) => {
    onClearError?.();
    setNotice(null);
    onPillsChange(pills.filter((pill) => pill.key !== key));
    inputRef.current?.focus();
  };

  const handleInputChange = (raw: string) => {
    onClearError?.();
    setNotice(null);
    if (!isOpen) openMenu();

    const { tokens, remainder } = splitCommittedTokens(raw);
    if (tokens.length === 0) {
      onQueryChange(remainder);
      setActiveIndex(-1);
      return;
    }

    if (isRosterUnavailable) {
      setNotice(rosterUnavailableNotice);
      onQueryChange(raw);
      return;
    }

    const result = commitTokens(tokens);
    onPillsChange(result.nextPills);
    onQueryChange(remainder);
    if (result.noticeMessage) {
      setNotice(result.noticeMessage);
    }
    setActiveIndex(-1);
  };

  const handlePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData?.getData('text') ?? '';
    if (!pasted || !hasTokenDelimiter(pasted)) {
      return;
    }
    event.preventDefault();
    onClearError?.();
    setNotice(null);

    const input = event.currentTarget;
    const start = input.selectionStart ?? query.length;
    const end = input.selectionEnd ?? query.length;
    const combined = `${query.slice(0, start)}${pasted}${query.slice(end)}`;
    const tokens = splitAllTokens(combined);

    if (isRosterUnavailable) {
      setNotice(rosterUnavailableNotice);
      onQueryChange(combined);
      openMenu();
      return;
    }

    const result = commitTokens(tokens);
    onPillsChange(result.nextPills);
    onQueryChange('');
    if (result.noticeMessage) {
      setNotice(result.noticeMessage);
    }
    closeMenu();
  };

  const triggerSubmit = () => {
    if (isSaving) return;
    onClearError?.();

    const pendingTokens = splitAllTokens(query);
    if (pendingTokens.length > 0) {
      if (isRosterUnavailable) {
        setNotice(rosterUnavailableNotice);
        return;
      }

      const result = commitTokens(pendingTokens);
      const hasInvalidAfterCommit = result.nextPills.some((pill) => pill.kind === 'invalid');

      onPillsChange(result.nextPills);
      onQueryChange('');
      setNotice(result.noticeMessage);

      if (result.blocked || hasInvalidAfterCommit) {
        return;
      }

      const membersToAdd = result.nextPills
        .filter((pill): pill is Extract<InvitePill, { kind: 'member' }> => pill.kind === 'member')
        .map((pill) => pill.member);

      closeMenu();
      onSubmit(membersToAdd);
      return;
    }

    if (invalidCount > 0 || selectedMembers.length === 0) {
      return;
    }

    setNotice(null);
    closeMenu();
    onSubmit(selectedMembers);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) {
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!isOpen) {
        openMenu();
        if (selectableCount > 0) setActiveIndex(0);
        return;
      }
      if (selectableCount > 0) {
        setActiveIndex((effectiveActiveIndex + 1) % selectableCount);
      }
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!isOpen) {
        openMenu();
        if (selectableCount > 0) setActiveIndex(selectableCount - 1);
        return;
      }
      if (selectableCount > 0) {
        setActiveIndex(effectiveActiveIndex <= 0 ? selectableCount - 1 : effectiveActiveIndex - 1);
      }
      return;
    }

    if (event.key === 'Home' && isOpen && selectableCount > 0) {
      event.preventDefault();
      setActiveIndex(0);
      return;
    }

    if (event.key === 'End' && isOpen && selectableCount > 0) {
      event.preventDefault();
      setActiveIndex(selectableCount - 1);
      return;
    }

    if (event.key === 'Tab') {
      closeMenu();
      return;
    }

    if (event.key === 'Backspace' && query.length === 0 && pills.length > 0) {
      const caret = event.currentTarget.selectionStart ?? 0;
      if (caret === 0) {
        event.preventDefault();
        onClearError?.();
        setNotice(null);
        onPillsChange(pills.slice(0, -1));
      }
      return;
    }

    if (event.key === 'Enter') {
      event.preventDefault();
      if (event.metaKey || event.ctrlKey) {
        triggerSubmit();
        return;
      }

      const hasDeliberateSelection = isOpen && activeIndex >= 0 && activeIndex < selectableCount;
      const hasExactEmailMatch =
        !hasDeliberateSelection &&
        trimmedQuery.length > 0 &&
        !isRosterUnavailable &&
        workspaceMembers.some(
          (member) => member.email.toLowerCase() === trimmedQuery.toLowerCase()
        );

      if (hasExactEmailMatch) {
        const result = commitTokens(splitAllTokens(query));
        onPillsChange(result.nextPills);
        onQueryChange('');
        setNotice(result.noticeMessage);
        setActiveIndex(-1);
        return;
      }

      if (isOpen && effectiveActiveIndex >= 0 && effectiveActiveIndex < selectableCount) {
        const activeRow = candidateRows[effectiveActiveIndex];
        if (activeRow?.status === 'selectable') {
          selectMember(activeRow.member);
        }
        return;
      }

      if (trimmedQuery.length > 0) {
        if (isRosterUnavailable) {
          setNotice(rosterUnavailableNotice);
          return;
        }
        const tokens = splitAllTokens(query);
        const result = commitTokens(tokens);
        onPillsChange(result.nextPills);
        onQueryChange('');
        setNotice(result.noticeMessage);
        setActiveIndex(-1);
        return;
      }

      if (selectedMembers.length > 0 && invalidCount === 0) {
        triggerSubmit();
      }
    }
  };

  const showAccessDropdown = pills.length > 0 || trimmedQuery.length > 0;
  const canSubmit =
    !isSaving && invalidCount === 0 && (selectedMembers.length > 0 || trimmedQuery.length > 0);
  const addLabel = selectedMembers.length > 1 ? `Add (${selectedMembers.length}) people` : 'Add';
  const addButtonText = isSaving
    ? '…'
    : selectedMembers.length > 1
      ? `Add (${selectedMembers.length})`
      : 'Add';

  const activeOptionId =
    isOpen && effectiveActiveIndex >= 0 && effectiveActiveIndex < selectableCount
      ? `${listboxId}-opt-${effectiveActiveIndex}`
      : undefined;

  const invalidMessage =
    invalidCount > 0
      ? invalidCount === 1
        ? '1 entry isn’t available in this workspace. Remove it to continue.'
        : `${invalidCount} entries aren’t available in this workspace. Remove them to continue.`
      : null;

  const displayError = error || invalidMessage;

  return (
    <div className="flex flex-col">
      <div className="flex items-start gap-2">
        <div className="flex-1 min-w-0">
          <div
            ref={triggerRef}
            onClick={() => {
              if (!isSaving) {
                inputRef.current?.focus();
                openMenu();
              }
            }}
            className={`
              w-full min-h-9 max-h-[112px] overflow-y-auto
              flex flex-wrap items-center gap-1.5
              rounded-lg border px-2.5 py-1
              bg-muted/40 dark:bg-muted/20
              transition-colors cursor-text
              focus-within:nd-focus-outline
              ${
                invalidCount > 0
                  ? 'border-destructive/60 focus-within:border-destructive focus-within:bg-background'
                  : 'border-border dark:border-white/10 focus-within:border-foreground/30 focus-within:bg-background'
              }
            `}
          >
            {pills.map((pill) => (
              <InvitePillChip
                key={pill.key}
                pill={pill}
                isSaving={isSaving}
                onRemove={removePill}
              />
            ))}

            <input
              ref={inputRef}
              type="text"
              role="combobox"
              aria-label="Add people from workspace"
              aria-autocomplete="list"
              aria-expanded={isOpen && !isMembersLoadFailed}
              aria-controls={hasOpenListbox ? listboxId : undefined}
              aria-activedescendant={activeOptionId}
              aria-invalid={invalidCount > 0 || undefined}
              aria-describedby={
                displayError || notice || isMembersLoadFailed ? statusId : undefined
              }
              value={query}
              disabled={isSaving}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              onFocus={() => openMenu()}
              onChange={(event) => handleInputChange(event.target.value)}
              onPaste={handlePaste}
              onKeyDown={handleKeyDown}
              placeholder={pills.length === 0 ? 'Add people from workspace' : 'Add more…'}
              className="
                flex-1 min-w-[110px] bg-transparent py-0 px-0.5
                text-[14px] leading-5 text-sidebar-foreground
                placeholder:text-muted-foreground
                outline-none disabled:cursor-not-allowed
              "
            />
          </div>
        </div>

        <div className="flex h-9 items-center gap-1.5 flex-shrink-0">
          {showAccessDropdown && (
            <AccessDropdown
              value={inviteAccess}
              options={INVITE_ACCESS_OPTIONS}
              onChange={onInviteAccessChange}
              disabled={isSaving}
              align="right"
              size="md"
              ariaLabel="Access level for new collaborators"
            />
          )}

          <button
            type="button"
            onClick={triggerSubmit}
            disabled={!canSubmit}
            aria-label={addLabel}
            className="
              flex-shrink-0 rounded-lg h-9
              bg-[var(--nd-brand)] hover:bg-[var(--nd-brand-hover)] active:bg-[var(--nd-brand-active)]
              text-[var(--nd-brand-foreground)] font-medium
              px-3.5
              text-[14px] leading-5 transition-all cursor-pointer shadow-xs
              [--nd-focus-outline-offset:2px] focus-visible:nd-focus-outline
              disabled:opacity-50 disabled:cursor-not-allowed
              active:scale-95
            "
          >
            {addButtonText}
          </button>
        </div>
      </div>

      {/* Inline error / helper notice (keeps retry visible and tabbable when the roster fails) */}
      {isMembersLoadFailed ? (
        <div className="mt-2 flex items-center justify-between gap-2">
          {displayError ? (
            <p id={statusId} role="alert" className="text-[13px] leading-snug text-destructive">
              {displayError}
            </p>
          ) : notice ? (
            <p
              id={statusId}
              role="status"
              className="text-[13px] leading-snug text-muted-foreground"
            >
              {notice}
            </p>
          ) : (
            <p
              id={statusId}
              role="alert"
              className="text-[13px] leading-snug text-muted-foreground"
            >
              Could not load workspace members.
            </p>
          )}
          <button
            type="button"
            onClick={onRetryLoadMembers}
            className="flex-shrink-0 rounded-md px-2 py-0.5 text-[13px] font-medium text-sidebar-foreground hover:bg-sidebar-accent transition-colors focus-visible:nd-focus-outline cursor-pointer"
          >
            Try again
          </button>
        </div>
      ) : displayError ? (
        <p id={statusId} role="alert" className="mt-2 text-[13px] leading-snug text-destructive">
          {displayError}
        </p>
      ) : notice ? (
        <p
          id={statusId}
          role="status"
          className="mt-2 text-[13px] leading-snug text-muted-foreground"
        >
          {notice}
        </p>
      ) : null}

      {isOpen && !isMembersLoadFailed && (
        <MemberSuggestionsMenu
          menuRef={panelRef}
          style={panelStyle}
          listboxId={listboxId}
          workspaceMembers={workspaceMembers}
          isMembersLoadFailed={false}
          onRetryLoadMembers={onRetryLoadMembers}
          candidateRows={candidateRows}
          selectedMembers={selectedMembers}
          totalOtherWorkspaceMembers={totalOtherWorkspaceMembers}
          trimmedQuery={trimmedQuery}
          effectiveActiveIndex={effectiveActiveIndex}
          activeRowRef={activeRowRef}
          onSelectMember={selectMember}
          onHighlight={setActiveIndex}
        />
      )}
    </div>
  );
}
