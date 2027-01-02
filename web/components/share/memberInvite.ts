import type { Collaborator } from '@/services/document.service';
import type { WorkspaceMember } from '@/types/workspace.types';

/** Marks the portaled suggestions menu so an enclosing panel can ignore its clicks. */
export const INVITE_MENU_SELECTOR = '[data-member-invite-menu]';

export type InvitePill =
  | { kind: 'member'; key: string; member: WorkspaceMember }
  | { kind: 'invalid'; key: string; raw: string; reason: string };

export interface CandidateRow {
  member: WorkspaceMember;
  status: 'selectable' | 'added';
  /** Subtle status hint shown alongside the name for existing collaborators. */
  hint: string | null;
}

export interface TokenizeResult {
  tokens: string[];
  remainder: string;
}

export type TokenResolution =
  | { status: 'member'; member: WorkspaceMember }
  | { status: 'duplicate'; member: WorkspaceMember }
  | { status: 'already_added'; member: WorkspaceMember }
  | { status: 'self'; member: WorkspaceMember }
  | { status: 'ambiguous'; raw: string; matches: WorkspaceMember[] }
  | { status: 'not_found'; raw: string };

export interface InviteFailure {
  member: WorkspaceMember;
  message: string;
}

export function memberDisplayName(member: { displayName?: string | null; email: string }): string {
  return member.displayName?.trim() || member.email;
}

export function formatInviteFailureMessage(
  addedCount: number,
  failures: readonly InviteFailure[]
): string {
  const details = failures
    .map(({ member, message }) => `${memberDisplayName(member)}: ${message}`)
    .join('; ');
  if (addedCount === 0) {
    return `Could not add ${details}`;
  }
  return `Added ${addedCount} ${addedCount === 1 ? 'person' : 'people'}. Could not add ${details}`;
}

export function isDirectActiveCollaborator(collab: Collaborator | undefined): boolean {
  return Boolean(collab && !collab.inherited && collab.accessLevel !== 'NO_ACCESS');
}

export function mapCollaboratorsByUserId(
  collaborators: readonly Collaborator[]
): Map<string, Collaborator> {
  const map = new Map<string, Collaborator>();
  for (const collab of collaborators) {
    map.set(collab.userId, collab);
  }
  return map;
}

/**
 * Splits tokens that have been terminated by a comma followed by at least one
 * character (e.g. comma + space, or text pasted/typed after a comma). A bare
 * trailing comma stays in `remainder` until the user adds a space, types
 * another person, or submits.
 */
export function splitCommittedTokens(raw: string): TokenizeResult {
  const lastComma = raw.lastIndexOf(',');
  if (lastComma === -1) {
    return { tokens: [], remainder: raw };
  }

  const after = raw.slice(lastComma + 1);
  if (after.length === 0) {
    return { tokens: [], remainder: raw };
  }

  const before = raw.slice(0, lastComma);
  const tokens = before
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  return {
    tokens,
    remainder: after.trimStart(),
  };
}

/** Splits every comma/semicolon/newline-delimited segment (used for paste and submit). */
export function splitAllTokens(raw: string): string[] {
  return raw
    .split(/[,;\r\n]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/** True when a pasted chunk should be parsed into pills immediately. */
export function hasTokenDelimiter(raw: string): boolean {
  return /[,;\r\n]/.test(raw);
}

function matchRank(member: WorkspaceMember, needle: string): number {
  if (!needle) return 0;
  const email = member.email.toLowerCase();
  const name = memberDisplayName(member).toLowerCase();
  if (email === needle || name === needle) return 0;
  if (name.startsWith(needle) || email.startsWith(needle)) return 1;
  return 2;
}

/**
 * Builds the ordered dropdown rows for workspace members matching `query`.
 * The current user and already-selected pills are omitted. Direct active
 * collaborators stay visible (non-selectable, sorted last) so searching for
 * someone who already has access explains why they cannot be added again.
 */
export function buildCandidateRows(
  members: readonly WorkspaceMember[],
  {
    currentUserId,
    collaboratorsByUserId,
    selectedUserIds,
    query,
  }: {
    currentUserId?: string | null;
    collaboratorsByUserId: ReadonlyMap<string, Collaborator>;
    selectedUserIds: ReadonlySet<string>;
    query: string;
  }
): CandidateRow[] {
  const needle = query.trim().toLowerCase();
  const rows: CandidateRow[] = [];

  for (const member of members) {
    if (currentUserId && member.userId === currentUserId) continue;
    if (selectedUserIds.has(member.userId)) continue;

    const name = memberDisplayName(member);
    if (
      needle &&
      !name.toLowerCase().includes(needle) &&
      !member.email.toLowerCase().includes(needle)
    ) {
      continue;
    }

    const collab = collaboratorsByUserId.get(member.userId);
    if (isDirectActiveCollaborator(collab)) {
      rows.push({ member, status: 'added', hint: 'Has access' });
    } else if (collab?.accessLevel === 'NO_ACCESS') {
      rows.push({ member, status: 'selectable', hint: 'No access' });
    } else if (collab?.inherited) {
      rows.push({ member, status: 'selectable', hint: 'Inherited' });
    } else {
      rows.push({ member, status: 'selectable', hint: null });
    }
  }

  rows.sort((a, b) => {
    if (a.status !== b.status) {
      return a.status === 'selectable' ? -1 : 1;
    }
    const rankDiff = matchRank(a.member, needle) - matchRank(b.member, needle);
    if (rankDiff !== 0) return rankDiff;
    return memberDisplayName(a.member).localeCompare(memberDisplayName(b.member));
  });

  return rows;
}

/**
 * Resolves a single typed or pasted token strictly against workspace members:
 * exact email first (case-insensitive), then unique exact display name.
 */
export function resolveTokenToMember(
  rawToken: string,
  {
    members,
    currentUserId,
    collaboratorsByUserId,
    selectedUserIds,
  }: {
    members: readonly WorkspaceMember[];
    currentUserId?: string | null;
    collaboratorsByUserId: ReadonlyMap<string, Collaborator>;
    selectedUserIds: ReadonlySet<string>;
  }
): TokenResolution {
  const normalized = rawToken.trim().toLowerCase();
  if (!normalized) {
    return { status: 'not_found', raw: rawToken.trim() };
  }

  const emailMatch = members.find((member) => member.email.toLowerCase() === normalized);
  let matched: WorkspaceMember | undefined = emailMatch;

  if (!matched) {
    const nameMatches = members.filter(
      (member) => memberDisplayName(member).toLowerCase() === normalized
    );
    if (nameMatches.length > 1) {
      return { status: 'ambiguous', raw: rawToken.trim(), matches: nameMatches };
    }
    matched = nameMatches[0];
  }

  if (!matched) {
    return { status: 'not_found', raw: rawToken.trim() };
  }

  if (currentUserId && matched.userId === currentUserId) {
    return { status: 'self', member: matched };
  }

  if (isDirectActiveCollaborator(collaboratorsByUserId.get(matched.userId))) {
    return { status: 'already_added', member: matched };
  }

  if (selectedUserIds.has(matched.userId)) {
    return { status: 'duplicate', member: matched };
  }

  return { status: 'member', member: matched };
}

export interface CommitTokensResult {
  nextPills: InvitePill[];
  addedMembers: WorkspaceMember[];
  blocked: boolean;
  noticeMessage: string | null;
}

function defaultInvalidPillKey(): string {
  return `invalid-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Resolves a batch of typed or pasted tokens against the workspace roster and
 * returns the updated pill list plus any user-facing status message.
 */
export function resolveTokensToPills(
  rawTokens: readonly string[],
  {
    currentPills,
    members,
    currentUserId,
    collaboratorsByUserId,
    selectedUserIds,
    keepInvalidAsPill = true,
    makeInvalidKey = defaultInvalidPillKey,
  }: {
    currentPills: readonly InvitePill[];
    members: readonly WorkspaceMember[];
    currentUserId?: string | null;
    collaboratorsByUserId: ReadonlyMap<string, Collaborator>;
    selectedUserIds: ReadonlySet<string>;
    keepInvalidAsPill?: boolean;
    makeInvalidKey?: (raw: string) => string;
  }
): CommitTokensResult {
  if (rawTokens.length === 0) {
    return {
      nextPills: [...currentPills],
      addedMembers: [],
      blocked: false,
      noticeMessage: null,
    };
  }

  const nextPills = [...currentPills];
  const workingSelectedIds = new Set(selectedUserIds);
  const addedMembers: WorkspaceMember[] = [];
  const notices: string[] = [];
  let blocked = false;

  for (const token of rawTokens) {
    const resolved = resolveTokenToMember(token, {
      members,
      currentUserId,
      collaboratorsByUserId,
      selectedUserIds: workingSelectedIds,
    });

    if (resolved.status === 'member') {
      workingSelectedIds.add(resolved.member.userId);
      addedMembers.push(resolved.member);
      nextPills.push({
        kind: 'member',
        key: `member-${resolved.member.userId}`,
        member: resolved.member,
      });
    } else if (resolved.status === 'duplicate') {
      notices.push(`${memberDisplayName(resolved.member)} is already selected.`);
    } else if (resolved.status === 'already_added') {
      blocked = true;
      notices.push(`${memberDisplayName(resolved.member)} already has access to this page.`);
    } else if (resolved.status === 'self') {
      blocked = true;
      notices.push('You already have access to this page.');
    } else if (resolved.status === 'ambiguous') {
      blocked = true;
      const reason = `Multiple members match “${resolved.raw}”. Pick one from the list.`;
      if (keepInvalidAsPill) {
        nextPills.push({
          kind: 'invalid',
          key: makeInvalidKey(resolved.raw),
          raw: resolved.raw,
          reason,
        });
      } else {
        notices.push(reason);
      }
    } else {
      blocked = true;
      const reason = `“${resolved.raw}” is not a member of this workspace.`;
      if (keepInvalidAsPill) {
        nextPills.push({
          kind: 'invalid',
          key: makeInvalidKey(resolved.raw),
          raw: resolved.raw,
          reason,
        });
      } else {
        notices.push(reason);
      }
    }
  }

  return {
    nextPills,
    addedMembers,
    blocked,
    noticeMessage: notices.length === 0 ? null : notices.join(' '),
  };
}
