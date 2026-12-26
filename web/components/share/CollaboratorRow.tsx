'use client';

import { Badge } from '@/components/Badge';
import { UserAvatar } from '@/components/UserAvatar';
import type { Collaborator } from '@/services/document.service';
import { AccessDropdown } from './AccessDropdown';
import {
  ACCESS_LABELS,
  LEAVE_LABEL,
  normalizeTitle,
  INVITE_ACCESS_OPTIONS,
  withInheritedSuffix,
  type CollaboratorDropdownValue,
  type DropdownOption,
} from './shareOptions';

/**
 * The row's menu. Exactly one revoke entry per row:
 *
 * - `NO_ACCESS` is the API's single revoke verb for other people. It writes a DENY
 *   breakpoint when an inherited channel exists to shadow (space membership, an
 *   ancestor grant, a workspace audience the roster does not render) and deletes the
 *   direct grant when nothing does, so a second "Remove" entry would only ever repeat
 *   that one write under another name.
 * - `LEAVE` is the self path (`DELETE /collaborators/me`): a self No access row is
 *   refused, and it would be a breakpoint only an admin could undo.
 *
 * - `INHERIT` undoes an override by deleting the direct row, which is the same DELETE
 *   as a remove but a different promise, so it is labelled for its outcome.
 *
 * The option matching the inherited level also carries a muted `(inherited)` suffix,
 * while picking it still writes an explicit override row unless `INHERIT` is chosen.
 *
 * A row with no options is not editable at all: the caller does not administer
 * sharing and this is not their own removable membership. A single option means
 * "no action to offer", so the caller renders a plain label instead of a dead
 * dropdown — the same rule `spaceMemberOptions` follows.
 *
 * The creator is an ordinary OWNER row: their level is editable and removable like
 * any other owner's, and the API guards the page's last owner for all of them.
 */
export function getCollaboratorRowOptions(
  collab: Collaborator,
  {
    isSelf = false,
    canManageSharing = true,
    spaceArchived = false,
  }: {
    isSelf?: boolean;
    canManageSharing?: boolean;
    spaceArchived?: boolean;
  } = {}
): DropdownOption<CollaboratorDropdownValue>[] {
  const options: DropdownOption<CollaboratorDropdownValue>[] = [];

  if (canManageSharing) {
    const inheritedLevel = collab.inherited
      ? collab.accessLevel
      : (collab.inheritedAccessLevel ?? null);
    options.push(
      ...withInheritedSuffix(
        INVITE_ACCESS_OPTIONS,
        inheritedLevel && inheritedLevel !== 'NO_ACCESS' ? inheritedLevel : null
      )
    );
  } else if (isSelf) {
    // A non-admin may not write a level, so their own row shows the configured grant
    // as a read-only entry. The viewer-level summary explains what actually resolves.
    options.push({
      value: collab.accessLevel,
      label: ACCESS_LABELS[collab.accessLevel] ?? collab.accessLevel,
    });
  }

  if (isSelf) {
    // Leave needs a direct ALLOW row (an inherited membership cannot be left; the API
    // answers 404).
    const canLeave = !spaceArchived && collab.accessLevel !== 'NO_ACCESS' && !collab.inherited;
    if (canLeave) {
      options.push({
        value: 'LEAVE',
        label: LEAVE_LABEL,
        dividerBefore: true,
        isDestructive: true,
      });
    }
    // An inherited owner's leave stays hidden: the API refuses it, and the level
    // arrives from a scope this row does not administer.
    return options;
  }

  if (!canManageSharing) {
    return options;
  }

  // An override (own level over an ancestor grant) offers its way back via an
  // explicit Inherit option. We append it rather than mutating the matching
  // access level option in place, which would break the selected state when the
  // override matches that level.
  const hasInheritOption = !collab.inherited && Boolean(collab.inheritedFromId);
  if (hasInheritOption) {
    const parentTitle = normalizeTitle(collab.inheritedFromTitle, '') || 'parent page';
    const inheritableLabel = collab.inheritedAccessLevel
      ? ACCESS_LABELS[collab.inheritedAccessLevel]
      : undefined;
    options.push({
      value: 'INHERIT',
      label: inheritableLabel
        ? `Inherit from ${parentTitle} (${inheritableLabel.toLowerCase()})`
        : `Inherit from ${parentTitle}`,
      dividerBefore: false,
    });
  }

  options.push({
    value: 'NO_ACCESS',
    label: 'No access',
    dividerBefore: true,
    isDestructive: true,
  });

  return options;
}

export function CollaboratorRow({
  collab,
  isSelf,
  canManageSharing,
  spaceArchived = false,
  detail = null,
  onDetailClick,
  hasEffectivePublicLink,
  effectiveLinkAction,
  onAccessSelect,
}: {
  collab: Collaborator;
  isSelf: boolean;
  canManageSharing: boolean;
  spaceArchived?: boolean;
  detail?: string | null;
  onDetailClick?: () => void;
  hasEffectivePublicLink: boolean;
  effectiveLinkAction: string;
  onAccessSelect: (value: CollaboratorDropdownValue) => void;
}) {
  const options = getCollaboratorRowOptions(collab, {
    isSelf,
    canManageSharing,
    spaceArchived,
  });
  // Rows describe configured grants. The viewer-level summary is the only place that
  // combines independent sources; an admin cannot infer a person's effective level from
  // one row, and a lower direct grant no longer demotes a higher independent source.
  const displayLevel = collab.accessLevel;
  const selectedLevel = collab.accessLevel;
  // "comment this document" is ungrammatical; every other action reads fine.
  const linkActionPhrase = effectiveLinkAction === 'comment' ? 'comment on' : effectiveLinkAction;

  return (
    <li className="flex flex-col rounded-lg px-2 py-1 transition-colors hover:bg-sidebar-accent/40 group/collab">
      <div className="flex items-center gap-2.5">
        <UserAvatar
          size="md"
          seed={collab.userId}
          name={collab.displayName || collab.email}
          src={collab.avatarUrl}
        />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 shrink truncate text-[14px] font-medium leading-5 text-sidebar-foreground">
              {collab.displayName || collab.email}
            </span>
            {isSelf && (
              <span className="flex-shrink-0 whitespace-nowrap text-[13px] font-normal leading-4 text-muted-foreground">
                (you)
              </span>
            )}
            {detail && (
              <Badge
                onClick={onDetailClick}
                title={detail}
                className="min-w-0 max-w-[140px] shrink-[2]"
              >
                <span className="block min-w-0 truncate">{detail}</span>
              </Badge>
            )}
          </div>
          <p className="truncate text-[13px] leading-4 text-muted-foreground">{collab.email}</p>
        </div>

        <div className="flex flex-shrink-0 items-center">
          {options.length > 1 ? (
            <AccessDropdown
              value={selectedLevel}
              options={options}
              onChange={onAccessSelect}
              align="right"
              size="md"
              muted
            />
          ) : (
            <span
              className={`inline-flex items-center rounded-md px-2 py-1 text-[14px] font-medium leading-5 select-none ${
                displayLevel === 'NO_ACCESS'
                  ? 'text-destructive dark:text-red-400'
                  : 'text-muted-foreground'
              }`}
            >
              {ACCESS_LABELS[displayLevel] ?? displayLevel}
            </span>
          )}
        </div>
      </div>

      {displayLevel === 'NO_ACCESS' && hasEffectivePublicLink && (
        <p className="mt-1 pl-10 text-[13px] leading-snug text-amber-600 dark:text-amber-400/90">
          {collab.displayName || collab.email} is blocked while signed in; anyone with the public
          link can still {linkActionPhrase} this document.
        </p>
      )}
    </li>
  );
}
