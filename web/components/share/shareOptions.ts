import type {
  CollaboratorAccessLevel,
  DocumentAccessLevel,
  DocumentGeneralAccessMode,
  DocumentWorkspaceAccessMode,
  SharingSourceKind,
} from '@/services/document.service';

export interface DropdownOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
  /** Muted non-truncating suffix rendered in brackets, e.g. "inherited". */
  suffix?: string;
  dividerBefore?: boolean;
  isDestructive?: boolean;
}

export type CollaboratorDropdownValue = CollaboratorAccessLevel | 'INHERIT' | 'LEAVE';
export type GeneralAccessModeDropdownValue =
  DocumentGeneralAccessMode | DocumentWorkspaceAccessMode | 'INHERIT';

/** Marks the option matching the inherited value with a muted `(inherited)` suffix. */
export function withInheritedSuffix<T extends string>(
  options: DropdownOption<T>[],
  inheritedValue: T | null | undefined
): DropdownOption<T>[] {
  if (!inheritedValue) return options;
  return options.map((opt) =>
    opt.value === inheritedValue ? { ...opt, suffix: 'inherited' } : opt
  );
}

const ISO_INSTANT_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2})(?::?(\d{2}))?)$/i;

function parseInstantNanos(value: string): bigint | null {
  const match = ISO_INSTANT_RE.exec(value.trim());
  if (!match) return null;
  const [, year, month, day, hour, minute, second, frac = '', tz, sign, offH, offM = '00'] = match;
  const y = Number(year);
  const mo = Number(month);
  const d = Number(day);
  const h = Number(hour);
  const mi = Number(minute);
  const s = Number(second);
  const wholeMs = Date.UTC(y, mo - 1, d, h, mi, s);
  if (Number.isNaN(wholeMs)) return null;
  const check = new Date(wholeMs);
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== mo - 1 ||
    check.getUTCDate() !== d ||
    check.getUTCHours() !== h ||
    check.getUTCMinutes() !== mi ||
    check.getUTCSeconds() !== s
  ) {
    return null;
  }
  let offsetMinutes = 0;
  if (tz.toUpperCase() !== 'Z') {
    const oh = Number(offH);
    const om = Number(offM);
    if (oh > 23 || om > 59) return null;
    offsetMinutes = (sign === '-' ? -1 : 1) * (oh * 60 + om);
  }
  const utcSeconds = BigInt(Math.floor(wholeMs / 1000)) - BigInt(offsetMinutes * 60);
  const nanos = BigInt(frac.padEnd(9, '0'));
  return utcSeconds * BigInt(1_000_000_000) + nanos;
}

/** Compares two optional ISO timestamps by instant at nanosecond precision; null matches only null. */
export function sameInstant(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return !a && !b;
  const aNanos = parseInstantNanos(a);
  const bNanos = parseInstantNanos(b);
  return aNanos !== null && bNanos !== null && aNanos === bNanos;
}

export const ACCESS_LABELS: Record<string, string> = {
  VIEW: 'Can view',
  COMMENT: 'Can comment',
  EDIT: 'Can edit',
  OWNER: 'Owner',
  NO_ACCESS: 'No access',
};

/** OWNER is the only level that may also administer sharing below the page. */
export const OWNER_DESCRIPTION = 'Can edit and manage sharing, including child pages';

/**
 * The only way out of a page for the person themselves: the API keeps self-removal on
 * `DELETE /collaborators/me`, because a self No access row would be a breakpoint only
 * an admin could undo.
 */
export const LEAVE_LABEL = 'Leave page';

export const ACCESS_ACTION_LABELS: Record<string, string> = {
  VIEW: 'view',
  COMMENT: 'comment',
  EDIT: 'edit',
  OWNER: 'manage',
  NO_ACCESS: 'no access',
};

export const INVITE_ACCESS_OPTIONS: DropdownOption<DocumentAccessLevel>[] = [
  { value: 'OWNER', label: ACCESS_LABELS.OWNER, description: OWNER_DESCRIPTION },
  { value: 'EDIT', label: ACCESS_LABELS.EDIT },
  { value: 'COMMENT', label: ACCESS_LABELS.COMMENT },
  { value: 'VIEW', label: ACCESS_LABELS.VIEW },
];

export const GENERAL_ACCESS_LEVEL_OPTIONS: DropdownOption<DocumentAccessLevel>[] = [
  { value: 'VIEW', label: ACCESS_LABELS.VIEW },
  { value: 'COMMENT', label: ACCESS_LABELS.COMMENT },
  { value: 'EDIT', label: ACCESS_LABELS.EDIT },
];

export function normalizeTitle(value?: string | null, fallback = 'parent'): string {
  return (value || fallback).trim().replace(/\s+/g, ' ');
}

/** Subset of SharingSettings the general-access view model reads. */
export interface GeneralAccessSettings {
  generalAccessMode: DocumentGeneralAccessMode;
  linkAccessLevel: DocumentAccessLevel;
  hasActiveLink?: boolean | null;
  inherited?: boolean | null;
  inheritedFromId?: string | null;
  inheritedFromTitle?: string | null;
  linkInheritBlocked?: boolean | null;
  linkExpiresAt?: string | null;
  inheritedLinkAccessLevel?: DocumentAccessLevel | null;
  inheritedLinkExpiresAt?: string | null;
}

export type GeneralAccessState = 'own' | 'inherited' | 'blocked' | 'expired' | 'private';

export interface GeneralAccessViewModel {
  /** Own link, inherited link, blocked inheritance, expired link, or fully private. */
  state: GeneralAccessState;
  hasOwnPublicLink: boolean;
  isInheritedPublicLink: boolean;
  hasEffectivePublicLink: boolean;
  showInheritOption: boolean;
  /** Level the page inherits from the nearest ancestor, when one is available. */
  inheritedLevel: DocumentAccessLevel | null;
  /** Mode option that resolves back to inheritance when a live inherited grant is blocked. */
  inheritedMode: DocumentGeneralAccessMode | null;
  showProvenanceBadge: boolean;
  provenanceBadgePrefix: 'Overrides' | 'Blocked from';
  provenanceBadgeTooltip: string;
  inheritedFromTitle: string;
  displayMode: DocumentGeneralAccessMode;
}

/**
 * Single source of truth for the General access control, so the dropdown, the
 * badges and the save handlers cannot drift apart: an own link masks the
 * ancestor grant, a block shadows it entirely, and only own/effective links
 * display as "Anyone with the link".
 *
 * Server contract: the API clears `inherited` when an own link exists, and
 * never reports `hasActiveLink:true` with `RESTRICTED` and no inheritance.
 * `displayMode` is derived from the effective link so the dropdown cannot
 * contradict the helper sentence.
 */
export function getGeneralAccessViewModel(
  settings: GeneralAccessSettings | null | undefined
): GeneralAccessViewModel {
  const hasOwnPublicLink = settings?.generalAccessMode === 'ANYONE_WITH_LINK';
  const isInheritedPublicLink = Boolean(settings?.inherited);
  const isLinkBlocked = Boolean(settings?.linkInheritBlocked);
  const isOverridingPublicLink = hasOwnPublicLink && Boolean(settings?.inheritedFromId);
  const isBlockedWithAncestor = isLinkBlocked && Boolean(settings?.inheritedFromId);
  const isOwnLinkExpired =
    hasOwnPublicLink &&
    (settings?.hasActiveLink === false ||
      (Boolean(settings?.linkExpiresAt) &&
        new Date(settings!.linkExpiresAt!).getTime() <= Date.now()));
  const hasEffectivePublicLink =
    !isLinkBlocked &&
    (isInheritedPublicLink ||
      (!isOwnLinkExpired && (Boolean(settings?.hasActiveLink) || hasOwnPublicLink)));
  const inheritedFromTitle = normalizeTitle(settings?.inheritedFromTitle);

  const state: GeneralAccessState = isLinkBlocked
    ? 'blocked'
    : isInheritedPublicLink
      ? 'inherited'
      : isOwnLinkExpired
        ? 'expired'
        : hasOwnPublicLink
          ? 'own'
          : 'private';

  const inheritedLevel: DocumentAccessLevel | null =
    state === 'inherited'
      ? settings?.linkExpiresAt && settings.inheritedLinkExpiresAt
        ? null
        : (settings?.inheritedLinkAccessLevel ?? settings?.linkAccessLevel ?? null)
      : state === 'own' &&
          settings?.inheritedLinkAccessLevel &&
          sameInstant(settings.linkExpiresAt, settings.inheritedLinkExpiresAt)
        ? settings.inheritedLinkAccessLevel
        : null;

  return {
    state,
    hasOwnPublicLink,
    isInheritedPublicLink,
    hasEffectivePublicLink,
    // An override or a block can be undone back to parent inheritance, like a
    // collaborator row's Inherit option. A block offers it even when the parent
    // source is redacted; the generic label needs no title.
    showInheritOption: isOverridingPublicLink || isLinkBlocked,
    inheritedLevel,
    inheritedMode:
      state === 'blocked' && settings?.inheritedLinkAccessLevel ? 'ANYONE_WITH_LINK' : null,
    showProvenanceBadge: isOverridingPublicLink || isBlockedWithAncestor,
    provenanceBadgePrefix: isBlockedWithAncestor ? 'Blocked from' : 'Overrides',
    provenanceBadgeTooltip: isBlockedWithAncestor
      ? `Blocks inheritance from ${inheritedFromTitle}`
      : `Overrides ${inheritedFromTitle}`,
    inheritedFromTitle,
    // Effective or expired links show Anyone with the link; private and blocked show Restricted.
    displayMode: hasEffectivePublicLink || state === 'expired' ? 'ANYONE_WITH_LINK' : 'RESTRICTED',
  };
}

/** Subset of SharingSettings the workspace-access view model reads. */
export interface WorkspaceAccessSettings {
  workspaceAccessMode?: DocumentWorkspaceAccessMode;
  workspaceAccessLevel?: DocumentAccessLevel;
  workspaceInherited?: boolean | null;
  /** PAGE when an ancestor page supplies the setting, SPACE when the anchoring space does. */
  workspaceInheritedFromKind?: SharingSourceKind | null;
  workspaceInheritedFromId?: string | null;
  workspaceInheritedFromTitle?: string | null;
  workspaceInheritBlocked?: boolean | null;
  workspaceInheritedAccessLevel?: DocumentAccessLevel | null;
}

export type WorkspaceAccessState = 'own' | 'inherited' | 'blocked' | 'private';

export interface WorkspaceAccessViewModel {
  state: WorkspaceAccessState;
  displayMode: DocumentWorkspaceAccessMode;
  /** The level this channel grants: the page's own setting, or the inherited one. */
  level: DocumentAccessLevel;
  hasEffectiveWorkspaceAccess: boolean;
  hasOwnWorkspaceAccess: boolean;
  isInheritedWorkspaceAccess: boolean;
  isWorkspaceBlocked: boolean;
  showInheritOption: boolean;
  inheritFromTitle: string;
  /** Level the page inherits from the nearest ancestor or space, when one is available. */
  inheritedLevel: DocumentAccessLevel | null;
  /** Mode option that resolves back to inheritance when a live inherited grant is blocked. */
  inheritedMode: DocumentWorkspaceAccessMode | null;
  sourceTitle: string | null;
  sourceId: string | null;
  sourceKind: SharingSourceKind | null;
  showSourceBadge: boolean;
  sourceBadgePrefix: 'From' | 'Overrides' | 'Blocked from';
  sourceBadgeTooltip: string;
}

/**
 * The General access row for "Anyone in this workspace".
 *
 * The API resolves the audience as one channel: a page's own setting, an ancestor page's,
 * or the anchoring space's everyone level, nearest first and stopped by a block. So this
 * view model never ranks those sources against each other — it renders the resolved state
 * and names whichever source the API reported. A space is not a separate behaviour here:
 * it is a container that supplies a grant, and a page inside it overrides or blocks the
 * setting exactly like a page under a shared ancestor.
 */
export function getWorkspaceAccessViewModel(
  settings: WorkspaceAccessSettings | null | undefined
): WorkspaceAccessViewModel {
  const hasOwn = settings?.workspaceAccessMode === 'WORKSPACE_MEMBERS';
  const isBlocked = Boolean(settings?.workspaceInheritBlocked);
  const isInherited = Boolean(settings?.workspaceInherited) && !isBlocked;
  const sourceKind = settings?.workspaceInheritedFromKind ?? null;
  const sourceId = settings?.workspaceInheritedFromId ?? null;
  const sourceTitle = settings?.workspaceInheritedFromTitle
    ? normalizeTitle(settings.workspaceInheritedFromTitle, '')
    : null;
  const hasSource = Boolean(sourceId || sourceTitle);
  const level: DocumentAccessLevel = settings?.workspaceAccessLevel ?? 'VIEW';
  const hasEffectiveWorkspaceAccess = !isBlocked && (hasOwn || isInherited);

  const state: WorkspaceAccessState = isBlocked
    ? 'blocked'
    : hasOwn
      ? 'own'
      : isInherited
        ? 'inherited'
        : 'private';

  // A block or an override still names the source it shadows or replaces.
  const showSourceBadge = hasSource && (hasOwn || isBlocked || isInherited);
  const sourceBadgePrefix: WorkspaceAccessViewModel['sourceBadgePrefix'] = isBlocked
    ? 'Blocked from'
    : hasOwn
      ? 'Overrides'
      : 'From';
  const sourceBadgeTooltip = !showSourceBadge
    ? ''
    : !sourceTitle
      ? sourceBadgePrefix
      : isBlocked
        ? `Blocks inheritance from ${sourceTitle}`
        : hasOwn
          ? `Overrides ${sourceTitle}`
          : `From “${sourceTitle}”`;

  const inheritedLevel: DocumentAccessLevel | null =
    state === 'inherited' || state === 'own'
      ? (settings?.workspaceInheritedAccessLevel ??
        (isInherited ? (settings?.workspaceAccessLevel ?? null) : null))
      : null;

  return {
    state,
    displayMode: hasEffectiveWorkspaceAccess ? 'WORKSPACE_MEMBERS' : 'RESTRICTED',
    level,
    hasEffectiveWorkspaceAccess,
    hasOwnWorkspaceAccess: hasOwn,
    isInheritedWorkspaceAccess: isInherited,
    isWorkspaceBlocked: isBlocked,
    // Undoing a block returns the page to the resolved source even when redaction
    // hides which source that is; undoing an override needs a source to name.
    showInheritOption: isBlocked || (hasOwn && hasSource),
    inheritFromTitle: showSourceBadge ? (sourceTitle ?? '') : '',
    inheritedLevel,
    inheritedMode:
      isBlocked && settings?.workspaceInheritedAccessLevel ? 'WORKSPACE_MEMBERS' : null,
    sourceTitle: showSourceBadge ? sourceTitle : null,
    sourceId: showSourceBadge ? sourceId : null,
    sourceKind: showSourceBadge ? sourceKind : null,
    showSourceBadge,
    sourceBadgePrefix,
    sourceBadgeTooltip,
  };
}

/** Options for a General access row, including the other audience when it can be added. */
export function getGeneralAccessModeOptions({
  current,
  canRestrict,
  canAddWorkspace,
  canAddLink,
  showInheritOption,
  inheritFromTitle,
  inheritedMode,
}: {
  current: DocumentGeneralAccessMode | DocumentWorkspaceAccessMode;
  canRestrict: boolean;
  canAddWorkspace: boolean;
  canAddLink: boolean;
  showInheritOption?: boolean;
  inheritFromTitle?: string | null;
  inheritedMode?: DocumentGeneralAccessMode | DocumentWorkspaceAccessMode | null;
}): DropdownOption<GeneralAccessModeDropdownValue>[] {
  const options: DropdownOption<GeneralAccessModeDropdownValue>[] = [];
  if (canRestrict || current === 'RESTRICTED') {
    options.push({
      value: 'RESTRICTED',
      label: 'Restricted',
      description: 'Only people with access can open',
    });
  }
  if (canAddWorkspace || current === 'WORKSPACE_MEMBERS') {
    options.push({
      value: 'WORKSPACE_MEMBERS',
      label: 'Anyone in this workspace',
      description: 'Everyone in the workspace can access',
    });
  }
  if (canAddLink || current === 'ANYONE_WITH_LINK') {
    options.push({
      value: 'ANYONE_WITH_LINK',
      label: 'Anyone with the link',
      description: 'Anyone with the link can access',
    });
  }
  const result = withInheritedSuffix(options, inheritedMode ?? null);
  if (showInheritOption) {
    const parentTitle = normalizeTitle(inheritFromTitle, '');
    result.push({
      value: 'INHERIT',
      label: parentTitle ? `Inherit from ${parentTitle}` : 'Resume inheriting',
    });
  }
  return result;
}
