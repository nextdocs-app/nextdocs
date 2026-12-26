'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  documentService,
  DocumentServiceApiError,
  type Collaborator,
  type CollaboratorAccessLevel,
  type DocumentBreadcrumbItem,
  type DocumentAccessLevel,
  type DocumentSpaceSummary,
  type SharingSettings,
} from '@/services/document.service';
import { useAuth } from '@/hooks/useAuth.hook';
import { useShareInvite } from '@/hooks/useShareInvite.hook';
import { dispatchDocumentAccessChanged } from '@/lib/document-access-event.util';
import { ChainLink, Close, Globe, Lock, Users } from '@/icons';
import { dispatchOpenSpaceSettings } from '@/lib/space-settings-event.util';
import { AccessDropdown } from './share/AccessDropdown';
import { GeneralAccessRow } from './share/GeneralAccessRow';
import { MemberInviteInput } from './share/MemberInviteInput';
import { INVITE_MENU_SELECTOR, type InvitePill } from './share/memberInvite';
import { PeopleSection } from './share/PeopleSection';
import { SourceLink, formatSourceLabel } from './share/SourceLink';
import { getPeopleGroups, type PeopleGroupKind } from './share/peopleGroups';
import {
  ACCESS_ACTION_LABELS,
  GENERAL_ACCESS_LEVEL_OPTIONS,
  getGeneralAccessModeOptions,
  getGeneralAccessViewModel,
  getWorkspaceAccessViewModel,
  withInheritedSuffix,
  type CollaboratorDropdownValue,
  type GeneralAccessModeDropdownValue,
} from './share/shareOptions';

// ─── Types ───────────────────────────────────────────────────────────────────

interface SharePanelProps {
  documentId: string;
  isOpen: boolean;
  onClose: () => void;
  anchorRef: React.RefObject<HTMLButtonElement | null>;
  canManageSharing?: boolean;
  documentSpace?: DocumentSpaceSummary | null;
  onNavigate?: (documentId: string) => void;
}

// ─── Main Component ───────────────────────────────────────────────────────────

export function SharePanel({
  documentId,
  isOpen,
  onClose,
  anchorRef,
  canManageSharing = false,
  documentSpace = null,
  onNavigate,
}: SharePanelProps) {
  const router = useRouter();
  const { isAuthenticated, accessToken, user } = useAuth();
  const panelRef = useRef<HTMLDivElement>(null);
  const workspaceModeTriggerRef = useRef<HTMLButtonElement | null>(null);
  const workspaceRowRef = useRef<HTMLDivElement | null>(null);
  const linkModeTriggerRef = useRef<HTMLButtonElement | null>(null);
  const linkRowRef = useRef<HTMLDivElement | null>(null);

  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [collaborators, setCollaborators] = useState<Collaborator[]>([]);
  const [hiddenSharingSources, setHiddenSharingSources] = useState(false);
  const [settings, setSettings] = useState<SharingSettings | null>(null);
  const [inviteQuery, setInviteQuery] = useState('');
  const [invitePills, setInvitePills] = useState<InvitePill[]>([]);
  const [inviteAccess, setInviteAccess] = useState<DocumentAccessLevel>('EDIT');
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const [copied, setCopied] = useState(false);
  const [recentlyAddedUserIds, setRecentlyAddedUserIds] = useState<Set<string>>(new Set());
  const [breadcrumbs, setBreadcrumbs] = useState<DocumentBreadcrumbItem[]>([]);
  const copyResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const collaboratorWrites = useRef<Promise<void>>(Promise.resolve());
  const settingsWrites = useRef<Promise<void>>(Promise.resolve());
  // Shared between the load effect and collaborator write handlers so an in-flight
  // load cannot overwrite a roster installed by a newer write.
  const rosterGenerationRef = useRef(0);
  // Shared between the load effect and settings writes so an in-flight load cannot
  // overwrite settings installed by a newer save.
  const settingsGenerationRef = useRef(0);
  const inFlightSettingsCountRef = useRef(0);
  // Identifies the open panel session (document + visibility). A response from a
  // save or roster write sent for an older session is discarded instead of being
  // painted onto the document the panel shows now.
  const panelSessionRef = useRef(0);
  const panelSessionKeyRef = useRef('');
  const panelSessionKey = `${documentId}:${isOpen}`;
  if (panelSessionKeyRef.current !== panelSessionKey) {
    panelSessionKeyRef.current = panelSessionKey;
    panelSessionRef.current += 1;
  }

  const [coords, setCoords] = useState<{ top: number; right: number } | null>(null);

  const space = documentSpace;

  const {
    workspaceMembers,
    isMembersLoadFailed,
    reloadMembers,
    isSavingInvite,
    setIsSavingInvite,
    inviteCollaborators,
  } = useShareInvite({
    documentId,
    isOpen,
    isAuthenticated,
    accessToken,
    canManageSharing,
    userId: user?.id ?? null,
    collaborators,
    inviteAccess,
    panelSessionRef,
    rosterGenerationRef,
    setCollaborators,
    setRecentlyAddedUserIds,
    setInvitePills,
    setInviteQuery,
    setError,
  });

  useEffect(
    () => () => {
      if (copyResetTimer.current) clearTimeout(copyResetTimer.current);
    },
    []
  );

  useEffect(() => {
    if (!isOpen) {
      setCoords(null);
      return;
    }
    if (!anchorRef.current) return;

    const updatePosition = () => {
      const rect = anchorRef.current?.getBoundingClientRect();
      if (rect) {
        let right = window.innerWidth - rect.right;
        // On narrow screens use the full available width instead of shrinking below
        // the 480px design width with side gutters.
        const fullWidth = window.innerWidth < 512;
        const panelWidth = fullWidth ? window.innerWidth : Math.min(480, window.innerWidth - 32);
        const minMargin = fullWidth ? 0 : 16;
        const maxRightValue = Math.max(minMargin, window.innerWidth - panelWidth - minMargin);
        right = Math.max(minMargin, Math.min(right, maxRightValue));

        setCoords({
          top: rect.bottom + 8,
          right: right,
        });
      }
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);

    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [isOpen, anchorRef]);

  // ── Load ────────────────────────────────────────────────────────────────

  useEffect(() => {
    if (!isOpen || !isAuthenticated || !accessToken) return;
    let cancelled = false;
    const generation = ++rosterGenerationRef.current;
    const settingsGeneration = ++settingsGenerationRef.current;

    // Reset stale roster state up front: DocToolbar keeps isShareOpen across
    // documentId changes (no key remount), so without this the previous
    // document's collaborators briefly render under the new document.
    setCollaborators([]);
    setHiddenSharingSources(false);
    setSettings(null);
    setBreadcrumbs([]);
    setError(null);
    setInviteQuery('');
    setInvitePills([]);
    setIsSavingInvite(false);
    inFlightSettingsCountRef.current = 0;
    setIsSavingSettings(false);
    // "New" is a session marker, not a property of the grant. A reopen or a
    // document switch starts a new session.
    setRecentlyAddedUserIds(new Set());

    const load = async () => {
      try {
        setIsLoading(true);
        setError(null);

        if (typeof documentService.getDocumentBreadcrumbs === 'function') {
          void documentService
            .getDocumentBreadcrumbs(documentId, accessToken)
            .then((crumbs) => {
              if (!cancelled && crumbs) {
                setBreadcrumbs(crumbs);
              }
            })
            .catch(() => {
              if (!cancelled) {
                setBreadcrumbs([]);
              }
            });
        }

        if (typeof documentService.hasHiddenSharingSources === 'function') {
          void documentService
            .hasHiddenSharingSources(documentId, accessToken)
            .then((hidden) => {
              if (!cancelled) setHiddenSharingSources(hidden);
            })
            .catch(() => {});
        }

        const [cols, sett] = await Promise.all([
          documentService.listCollaborators(documentId, accessToken),
          documentService.getSharingSettings(documentId, accessToken),
        ]);
        if (!cancelled) {
          if (rosterGenerationRef.current === generation) {
            setCollaborators(cols);
          }
          if (settingsGenerationRef.current === settingsGeneration) {
            setSettings(sett);
          }
        }
      } catch (e) {
        // A link-only outsider has no workspace identity: the API withholds the roster
        // and the settings together. Hide both instead of surfacing an error.
        if (e instanceof DocumentServiceApiError && (e.status === 403 || e.status === 404)) {
          if (!cancelled) {
            if (rosterGenerationRef.current === generation) {
              setCollaborators([]);
            }
            if (settingsGenerationRef.current === settingsGeneration) {
              setSettings(null);
            }
          }
        } else if (!cancelled) {
          setError(e instanceof Error ? e.message : 'Failed to load sharing settings');
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [isOpen, isAuthenticated, accessToken, documentId, canManageSharing, setIsSavingInvite]);

  // ── Outside click / Escape ───────────────────────────────────────────────

  useEffect(() => {
    if (!isOpen) return;
    const onOut = (e: MouseEvent) => {
      const t = e.target as Node;
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest(INVITE_MENU_SELECTOR)) return;
      if (
        panelRef.current &&
        !panelRef.current.contains(t) &&
        anchorRef.current &&
        !anchorRef.current.contains(t)
      ) {
        onClose();
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) onClose();
    };
    const timer = setTimeout(() => {
      document.addEventListener('mousedown', onOut);
      document.addEventListener('keydown', onEsc);
    }, 0);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', onOut);
      document.removeEventListener('keydown', onEsc);
    };
  }, [isOpen, onClose, anchorRef]);

  if (!isOpen) return null;

  // ── Handlers ────────────────────────────────────────────────────────────

  // Each response contains the whole roster, so concurrent writes can otherwise
  // replace a newer roster with an older response. The session is captured when the
  // write is queued: a write that only starts after the panel switched documents must
  // not run against the document it was queued for.
  const queueCollaboratorWrite = (write: () => Promise<void>) => {
    const session = panelSessionRef.current;
    const run = () => (panelSessionRef.current === session ? write() : Promise.resolve());
    collaboratorWrites.current = collaboratorWrites.current.then(run, run);
  };

  const handleAccessChange = async (userId: string, level: CollaboratorAccessLevel) => {
    if (!accessToken) return;
    const session = panelSessionRef.current;
    try {
      setError(null);
      const next = await documentService.updateCollaboratorAccess(
        documentId,
        userId,
        level,
        accessToken
      );
      // A self-change invalidates the access level this tab resolved at load: the
      // editor, share button and trash affordances all follow it, even if the panel
      // closed or switched documents while the write was in flight.
      if (user?.id === userId) {
        dispatchDocumentAccessChanged(documentId);
      }
      if (panelSessionRef.current !== session) return;
      const generation = ++rosterGenerationRef.current;
      if (rosterGenerationRef.current === generation) {
        setCollaborators(next);
      }
    } catch (e) {
      if (panelSessionRef.current !== session) return;
      setError(e instanceof Error ? e.message : 'Failed to update access');
    }
  };

  const handleRemove = async (userId: string) => {
    if (!accessToken) return;
    const session = panelSessionRef.current;
    try {
      setError(null);
      const next = await documentService.removeCollaborator(documentId, userId, accessToken);
      if (panelSessionRef.current !== session) return;
      const generation = ++rosterGenerationRef.current;
      if (rosterGenerationRef.current === generation) {
        setCollaborators(next);
      }
    } catch (e) {
      if (panelSessionRef.current !== session) return;
      setError(e instanceof Error ? e.message : 'Failed to remove collaborator');
    }
  };

  /**
   * Removing yourself goes through `DELETE /collaborators/me`: the API refuses a self
   * No access row (only an admin could undo that breakpoint), and leaving a page you
   * inherit from a space or an ancestor is not possible at all. When the grant you
   * dropped was your only channel the roster is no longer readable, so the panel closes
   * and the workspace root replaces the page that just became unreachable.
   */
  const handleLeave = async () => {
    if (!accessToken) return;
    const session = panelSessionRef.current;
    try {
      setError(null);
      await documentService.leaveSharedDocument(documentId, accessToken);
      dispatchDocumentAccessChanged(documentId);
      if (panelSessionRef.current !== session) return;
      const generation = ++rosterGenerationRef.current;

      // Roster 403/404 can mean either no access at all or a link-only reader whose
      // roster is withheld. Confirm document readability before redirecting home.
      let lostAccess = false;
      try {
        const next = await documentService.listCollaborators(documentId, accessToken);
        if (panelSessionRef.current !== session) return;
        if (rosterGenerationRef.current === generation) {
          setCollaborators(next);
        }
      } catch (e) {
        if (panelSessionRef.current !== session) return;
        const rosterDenied =
          e instanceof DocumentServiceApiError && (e.status === 403 || e.status === 404);
        if (!rosterDenied) {
          setError('You left the page, but its people list could not be refreshed.');
        } else {
          if (rosterGenerationRef.current === generation) {
            setCollaborators([]);
          }
          settingsGenerationRef.current += 1;
          setSettings(null);
          try {
            const myAccess = await documentService.getMyAccess(documentId, accessToken);
            if (panelSessionRef.current !== session) return;
            lostAccess = !myAccess.allowed || !myAccess.accessLevel;
          } catch (accessErr) {
            if (panelSessionRef.current !== session) return;
            lostAccess =
              accessErr instanceof DocumentServiceApiError &&
              (accessErr.status === 403 || accessErr.status === 404);
          }
        }
      }

      if (lostAccess) {
        onClose();
        router.replace('/');
      }
    } catch (e) {
      if (panelSessionRef.current !== session) return;
      setError(e instanceof Error ? e.message : 'Failed to leave page');
    }
  };

  const handleCollaboratorAccessSelect = (
    collab: Collaborator,
    nextValue: CollaboratorDropdownValue
  ) => {
    // A non-admin's own row is read-only; re-selecting its configured grant is not an edit.
    if (!canManageSharing && collab.userId === user?.id && nextValue === collab.accessLevel) {
      return;
    }
    if (nextValue === 'INHERIT') {
      queueCollaboratorWrite(() => handleRemove(collab.userId));
      return;
    }
    // Re-selecting an inherited row's own level is a no-op; a different level creates an
    // explicit override, and explicit overrides are removed only via Inherit.
    if (collab.inherited && nextValue === collab.accessLevel) {
      return;
    }
    if (nextValue === 'LEAVE') {
      queueCollaboratorWrite(handleLeave);
    } else {
      queueCollaboratorWrite(() => handleAccessChange(collab.userId, nextValue));
    }
  };

  // Every general-access write answers with the whole settings document, so
  // serialize them per panel session and bump settingsGenerationRef on completion
  // so neither an older save nor an in-flight load can overwrite newer settings.
  const queueSettingsWrite = (write: () => Promise<void>) => {
    const session = panelSessionRef.current;
    const run = () => (panelSessionRef.current === session ? write() : Promise.resolve());
    settingsWrites.current = settingsWrites.current.then(run, run);
  };

  const saveSettings = (
    payload: Parameters<typeof documentService.updateSharingSettings>[1],
    failureMessage: string
  ) => {
    if (!accessToken) return;
    const session = panelSessionRef.current;
    inFlightSettingsCountRef.current += 1;
    setIsSavingSettings(true);
    setError(null);
    queueSettingsWrite(async () => {
      try {
        const next = await documentService.updateSharingSettings(documentId, payload, accessToken);
        if (panelSessionRef.current !== session) return;
        const settingsGeneration = ++settingsGenerationRef.current;
        if (settingsGenerationRef.current === settingsGeneration) {
          setSettings(next);
        }
      } catch (e) {
        if (panelSessionRef.current !== session) return;
        setError(e instanceof Error ? e.message : failureMessage);
      } finally {
        if (panelSessionRef.current === session) {
          inFlightSettingsCountRef.current = Math.max(0, inFlightSettingsCountRef.current - 1);
          if (inFlightSettingsCountRef.current === 0) {
            setIsSavingSettings(false);
          }
        }
      }
    });
  };

  // Both general-access rows use the same mode values: each row shows its
  // own audience and also offers the other audience while it is inactive, so
  // setting both creates two independent rows without a separate add flow.
  const handleGeneralAccessModeSelect = (
    row: 'workspace' | 'link',
    nextValue: GeneralAccessModeDropdownValue
  ) => {
    if (!accessToken || !settings) return;
    const workspace = getWorkspaceAccessViewModel(settings);
    const link = getGeneralAccessViewModel(settings);
    const workspaceFailure = 'Failed to update workspace access';

    // Restore parent inheritance (mirrors deleting a collaborator override row
    // via its Inherit option).
    if (nextValue === 'INHERIT') {
      return saveSettings(
        row === 'workspace'
          ? { workspaceAccessMode: 'RESTRICTED', workspaceInheritBlocked: false }
          : { generalAccessMode: 'RESTRICTED', linkInheritBlocked: false },
        `Failed to restore ${row === 'workspace' ? 'workspace' : 'link'} inheritance`
      );
    }

    if (nextValue === 'WORKSPACE_MEMBERS') {
      // Selecting the audience that already owns this row is a no-op. The
      // link row can still use the same option to turn workspace access on.
      if (row === 'workspace' && workspace.displayMode === 'WORKSPACE_MEMBERS') return;
      if (row === 'workspace' && workspace.state === 'blocked') {
        if (settings.workspaceInheritedAccessLevel) {
          return saveSettings(
            { workspaceAccessMode: 'RESTRICTED', workspaceInheritBlocked: false },
            workspaceFailure
          );
        }
        return saveSettings(
          {
            workspaceAccessMode: 'WORKSPACE_MEMBERS',
            workspaceAccessLevel: workspace.level,
            workspaceInheritBlocked: false,
          },
          workspaceFailure
        );
      }
      return saveSettings(
        {
          workspaceAccessMode: 'WORKSPACE_MEMBERS',
          workspaceAccessLevel: workspace.level,
          ...(settings.workspaceInheritBlocked ? { workspaceInheritBlocked: false } : {}),
        },
        workspaceFailure
      );
    }

    if (nextValue === 'ANYONE_WITH_LINK') {
      // An own or inherited active link is already represented; an expired own link is not.
      if (row === 'link' && (link.state === 'own' || link.state === 'inherited')) return;
      if (link.state === 'blocked') {
        if (settings.inheritedLinkAccessLevel) {
          // Unblock and resume inheriting cleanly when a live inherited grant exists.
          return saveSettings(
            { generalAccessMode: 'RESTRICTED', linkInheritBlocked: false },
            'Failed to update sharing settings'
          );
        }
        // No live inherited grant remains: enable an own link on the first selection.
        return saveSettings(
          {
            generalAccessMode: 'ANYONE_WITH_LINK',
            linkAccessLevel: settings.linkAccessLevel || 'VIEW',
            linkInheritBlocked: false,
          },
          'Failed to update sharing settings'
        );
      }
      return saveSettings(
        {
          generalAccessMode: 'ANYONE_WITH_LINK',
          linkAccessLevel: settings.linkAccessLevel || 'VIEW',
          ...(link.state === 'expired' ? { clearLinkExpiresAt: true } : {}),
        },
        'Failed to update sharing settings'
      );
    }

    // RESTRICTED turns the channel off. The block is what makes the page private when
    // something still supplies the audience (an ancestor page or the space). Send it
    // unconditionally: redaction can hide that source, and the server normalizes a block
    // away when no reachable ancestor supplies one, so a hidden source is never mistaken
    // for "nothing to shadow".
    if (row === 'workspace') {
      if (workspace.displayMode === 'RESTRICTED') return;
      return saveSettings(
        { workspaceAccessMode: 'RESTRICTED', workspaceInheritBlocked: true },
        workspaceFailure
      );
    }

    if (link.state === 'private' || link.state === 'blocked') return;
    return saveSettings(
      { generalAccessMode: 'RESTRICTED', linkInheritBlocked: true },
      'Failed to update sharing settings'
    );
  };

  const handleWorkspaceAccessChange = (level: DocumentAccessLevel) => {
    if (!settings) return;
    const workspaceVm = getWorkspaceAccessViewModel(settings);
    if (workspaceVm.state === 'inherited' && level === workspaceVm.level) return;
    return saveSettings(
      {
        workspaceAccessMode: 'WORKSPACE_MEMBERS',
        workspaceAccessLevel: level,
        ...(settings.workspaceInheritBlocked ? { workspaceInheritBlocked: false } : {}),
      },
      'Failed to update workspace access'
    );
  };

  const handleLinkAccessChange = (level: DocumentAccessLevel) => {
    if (!settings) return;
    if (
      generalAccessState === 'inherited' &&
      level === settings.linkAccessLevel &&
      !settings.linkExpiresAt
    ) {
      return;
    }
    // Changing the level on an inherited link creates an override on this
    // document (same as changing an inherited collaborator row), so the
    // mode must be ANYONE_WITH_LINK even though the stored own mode is RESTRICTED.
    const modeToSend =
      isInheritedPublicLink && !hasOwnPublicLink ? 'ANYONE_WITH_LINK' : settings.generalAccessMode;
    return saveSettings(
      {
        generalAccessMode: modeToSend,
        linkAccessLevel: level,
        ...(generalAccessState === 'expired' ||
        (generalAccessState === 'inherited' && Boolean(settings.linkExpiresAt))
          ? { clearLinkExpiresAt: true }
          : {}),
      },
      'Failed to update link access'
    );
  };

  const handleCopyLink = async () => {
    try {
      const url = typeof window !== 'undefined' ? window.location.href : '';
      await navigator.clipboard.writeText(url);
      setCopied(true);
      if (copyResetTimer.current) clearTimeout(copyResetTimer.current);
      copyResetTimer.current = setTimeout(() => setCopied(false), 2000);
    } catch (e) {
      setError('Failed to copy link. Please check clipboard permissions and try again.');
      console.error('Failed to copy share link to clipboard', e);
    }
  };

  /**
   * The source note beside the workspace row names the page or space that supplies the
   * setting. A page opens in the editor; a space opens the settings that own the audience.
   */
  const handleWorkspaceSourceClick = () => {
    if (!workspaceVm.sourceId) return;
    if (workspaceVm.sourceKind === 'SPACE') {
      onClose();
      dispatchOpenSpaceSettings({ spaceId: workspaceVm.sourceId, tab: 'general' });
      return;
    }
    handleNavigate(workspaceVm.sourceId);
  };

  const handleNavigate = (targetDocId: string) => {
    if (space && targetDocId === space.id) {
      openSpaceSettings('members');
      return;
    }
    onClose();
    if (onNavigate) {
      onNavigate(targetDocId);
    } else {
      router.push(`/doc/${targetDocId}`);
    }
  };

  /** A `From “…”` group opens the space settings or the ancestor page it came from. */
  const handleOpenPeopleSource = (sourceId: string, kind: PeopleGroupKind) => {
    if (kind === 'space') {
      onClose();
      dispatchOpenSpaceSettings({ spaceId: sourceId, tab: 'members' });
      return;
    }
    handleNavigate(sourceId);
  };

  const linkVm = getGeneralAccessViewModel(settings);
  const {
    state: generalAccessState,
    hasOwnPublicLink,
    isInheritedPublicLink,
    hasEffectivePublicLink,
    showInheritOption: showLinkInheritOption,
    showProvenanceBadge,
    provenanceBadgePrefix,
    provenanceBadgeTooltip,
    inheritedFromTitle,
    displayMode: displayGeneralMode,
  } = linkVm;
  const workspaceVm = getWorkspaceAccessViewModel(settings);
  const effectiveLinkAction = ACCESS_ACTION_LABELS[settings?.linkAccessLevel ?? 'VIEW'] ?? 'view';
  // An effective workspace audience already explains who else can open this page. The
  // hidden sources warning exists for sources and rosters the viewer cannot see; repeating
  // it under the workspace row would contradict that row.
  const showHiddenSharingSources = hiddenSharingSources && !workspaceVm.hasEffectiveWorkspaceAccess;
  const roster = collaborators;
  const {
    pinned: pinnedCollaborator,
    flat: flatCollaborators,
    groups: peopleGroups,
  } = getPeopleGroups(roster, {
    spaceId: space?.id ?? null,
    pinnedUserId: user?.id ?? null,
  });

  // Every reader who can see the roster sees the same General Access rows; the controls
  // render as text when the caller is not an owner. The workspace row appears when it
  // carries a setting, and the link row doubles as the empty state, exactly as it does
  // for a manager.
  const showsWorkspaceAccessRow = Boolean(settings) && workspaceVm.state !== 'private';
  const showsLinkAccessRow =
    Boolean(settings) && (generalAccessState !== 'private' || !showsWorkspaceAccessRow);
  const showsGeneralAccessSection = showsWorkspaceAccessRow || showsLinkAccessRow;
  const workspaceModeOptions = settings
    ? getGeneralAccessModeOptions({
        current: workspaceVm.displayMode,
        canRestrict: canManageSharing,
        canAddWorkspace: canManageSharing,
        canAddLink: canManageSharing && !hasEffectivePublicLink,
        showInheritOption: canManageSharing && workspaceVm.showInheritOption,
        inheritFromTitle: workspaceVm.inheritFromTitle,
        inheritedMode: workspaceVm.inheritedMode,
      })
    : [];

  const openSpaceSettings = (tab: 'general' | 'members' = 'members') => {
    if (!space) return;
    onClose();
    dispatchOpenSpaceSettings({ spaceId: space.id, tab });
  };

  // ── Render ───────────────────────────────────────────────────────────────

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-label="Share document"
      style={
        coords
          ? {
              top: coords.top,
              right: coords.right,
            }
          : { opacity: 0 }
      }
      className="
        fixed z-50
        w-[30rem] max-w-[calc(100vw-2rem)] max-[512px]:left-0 max-[512px]:w-auto max-[512px]:max-w-none
        flex flex-col
        max-h-[calc(100dvh-4.5rem)]
        rounded-xl
        bg-card text-sidebar-foreground
        shadow-[0_12px_40px_-6px_rgba(0,0,0,0.15),0_4px_12px_-2px_rgba(0,0,0,0.08)]
        dark:shadow-[0_12px_40px_-6px_rgba(0,0,0,0.65)]
        border border-border dark:border-white/10
        overflow-hidden
        animate-in fade-in slide-in-from-top-1 duration-150
      "
    >
      {/* ── Header ── */}
      <div className="flex items-center justify-between border-b border-border/70 px-4 py-2.5 dark:border-white/10">
        <span className="text-[15px] font-semibold leading-5 text-sidebar-foreground">Share</span>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="-mr-1.5 p-1.5 rounded-md text-muted-foreground hover:text-sidebar-foreground hover:bg-sidebar-accent transition-colors focus-visible:nd-focus-outline cursor-pointer"
        >
          <Close size={16} />
        </button>
      </div>

      {/* ── Invite bar / read-only notice ─────────────────────── */}
      <div className="px-4 pt-3 pb-3">
        {!isAuthenticated || !accessToken ? (
          <p className="py-2 text-[14px] text-muted-foreground">Sign in to manage sharing.</p>
        ) : !canManageSharing ? (
          <div className="py-1">
            <p className="text-[14px] text-muted-foreground">Only owners can manage sharing.</p>
            {error && <p className="mt-2 text-[13px] text-destructive">{error}</p>}
          </div>
        ) : (
          <MemberInviteInput
            key={documentId}
            workspaceMembers={workspaceMembers}
            isMembersLoadFailed={isMembersLoadFailed}
            onRetryLoadMembers={reloadMembers}
            collaborators={collaborators}
            currentUserId={user?.id}
            pills={invitePills}
            onPillsChange={setInvitePills}
            query={inviteQuery}
            onQueryChange={setInviteQuery}
            inviteAccess={inviteAccess}
            onInviteAccessChange={setInviteAccess}
            isSaving={isSavingInvite}
            error={error}
            onClearError={() => setError(null)}
            onSubmit={(members) => queueCollaboratorWrite(() => inviteCollaborators(members))}
          />
        )}
      </div>

      {/* ── Body (Scrollable) ─────────────────────────────────── */}
      {isAuthenticated && accessToken && (
        <div className="min-h-0 flex-1 max-h-[52vh] overflow-y-auto px-2 pt-1 pb-3">
          {isLoading ? (
            <div className="space-y-1.5 py-0.5">
              {[1, 2].map((i) => (
                <div key={i} className="flex items-center gap-2.5 rounded-lg px-2 py-1">
                  <div className="h-8 w-8 rounded-full bg-sidebar-accent/40 animate-pulse flex-shrink-0" />
                  <div className="flex-1 space-y-1.5">
                    <div className="h-3 w-32 rounded bg-sidebar-accent/40 animate-pulse" />
                    <div className="h-2.5 w-44 rounded bg-sidebar-accent/30 animate-pulse" />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <>
              {/* ── People ── */}
              {(roster.length > 0 || showHiddenSharingSources) && (
                <section>
                  <PeopleSection
                    pinned={pinnedCollaborator}
                    flat={flatCollaborators}
                    groups={peopleGroups}
                    canManageSharing={canManageSharing}
                    currentUserId={user?.id}
                    spaceId={space?.id ?? null}
                    documentSpace={space}
                    accessToken={accessToken}
                    breadcrumbs={breadcrumbs}
                    hasEffectivePublicLink={hasEffectivePublicLink}
                    effectiveLinkAction={effectiveLinkAction}
                    recentlyAddedUserIds={recentlyAddedUserIds}
                    onAccessSelect={handleCollaboratorAccessSelect}
                    onNavigate={handleNavigate}
                    onOpenSource={handleOpenPeopleSource}
                  />
                  {showHiddenSharingSources && (
                    <p className="px-2 pt-2 pb-1 text-[13.5px] text-muted-foreground">
                      Others may have access through locations you can’t view.
                    </p>
                  )}
                </section>
              )}

              {/* ── General Access ── */}
              {showsGeneralAccessSection && (
                <section className="mt-2 pt-2 border-t border-border/70 dark:border-white/10">
                  <p className="mb-1 px-2 text-[13.5px] font-medium text-muted-foreground select-none">
                    General Access
                  </p>

                  <div className="space-y-1.5">
                    {showsWorkspaceAccessRow && (
                      <GeneralAccessRow
                        modeTriggerRef={workspaceModeTriggerRef}
                        rowRef={workspaceRowRef}
                        interactive={canManageSharing && !isSavingSettings}
                        active={workspaceVm.hasEffectiveWorkspaceAccess}
                        icon={
                          workspaceVm.hasEffectiveWorkspaceAccess ? (
                            <Users size={17} strokeWidth={1.75} />
                          ) : (
                            <Lock size={16} strokeWidth={1.75} />
                          )
                        }
                        modeControl={
                          <AccessDropdown
                            value={workspaceVm.displayMode}
                            options={workspaceModeOptions}
                            onChange={(v) => void handleGeneralAccessModeSelect('workspace', v)}
                            disabled={isSavingSettings}
                            readOnly={!canManageSharing}
                            align="left"
                            size="md"
                            inRow
                            buttonRef={workspaceModeTriggerRef}
                            dismissBoundaryRef={workspaceRowRef}
                            ariaLabel="Workspace general access"
                          />
                        }
                        levelControl={
                          workspaceVm.hasEffectiveWorkspaceAccess && settings ? (
                            <AccessDropdown
                              value={workspaceVm.level}
                              options={withInheritedSuffix(
                                GENERAL_ACCESS_LEVEL_OPTIONS,
                                workspaceVm.inheritedLevel
                              )}
                              onChange={(v) => void handleWorkspaceAccessChange(v)}
                              disabled={isSavingSettings}
                              readOnly={!canManageSharing}
                              align="right"
                              size="md"
                              muted
                              ariaLabel="Workspace access level"
                            />
                          ) : undefined
                        }
                        footer={
                          workspaceVm.showSourceBadge ? (
                            <div className="flex min-w-0 items-center">
                              <SourceLink
                                onClick={
                                  workspaceVm.sourceId ? handleWorkspaceSourceClick : undefined
                                }
                                title={workspaceVm.sourceBadgeTooltip}
                              >
                                {formatSourceLabel(
                                  workspaceVm.sourceBadgePrefix,
                                  workspaceVm.sourceTitle
                                )}
                              </SourceLink>
                            </div>
                          ) : (
                            <p className="truncate text-[13px] leading-4 text-muted-foreground">
                              {workspaceVm.hasEffectiveWorkspaceAccess
                                ? `Everyone in this workspace can ${
                                    ACCESS_ACTION_LABELS[workspaceVm.level] ?? 'view'
                                  }`
                                : 'Only people with access can open'}
                            </p>
                          )
                        }
                      />
                    )}

                    {showsLinkAccessRow && settings && (
                      <GeneralAccessRow
                        modeTriggerRef={linkModeTriggerRef}
                        rowRef={linkRowRef}
                        interactive={canManageSharing && !isSavingSettings}
                        active={hasEffectivePublicLink}
                        icon={
                          hasEffectivePublicLink ? (
                            <Globe size={17} strokeWidth={1.75} />
                          ) : (
                            <Lock size={16} strokeWidth={1.75} />
                          )
                        }
                        modeControl={
                          <AccessDropdown
                            value={displayGeneralMode}
                            options={getGeneralAccessModeOptions({
                              current: displayGeneralMode,
                              canRestrict: canManageSharing,
                              canAddWorkspace: canManageSharing && workspaceVm.state === 'private',
                              canAddLink: canManageSharing,
                              showInheritOption: canManageSharing && showLinkInheritOption,
                              inheritFromTitle: settings.inheritedFromTitle,
                              inheritedMode: linkVm.inheritedMode,
                            })}
                            onChange={(v) => void handleGeneralAccessModeSelect('link', v)}
                            disabled={isSavingSettings}
                            readOnly={!canManageSharing}
                            align="left"
                            size="md"
                            inRow
                            buttonRef={linkModeTriggerRef}
                            dismissBoundaryRef={linkRowRef}
                          />
                        }
                        levelControl={
                          hasEffectivePublicLink || generalAccessState === 'expired' ? (
                            <AccessDropdown
                              value={settings.linkAccessLevel ?? 'VIEW'}
                              options={withInheritedSuffix(
                                GENERAL_ACCESS_LEVEL_OPTIONS,
                                linkVm.inheritedLevel
                              )}
                              onChange={(v) => void handleLinkAccessChange(v)}
                              disabled={isSavingSettings}
                              readOnly={!canManageSharing}
                              align="right"
                              size="md"
                              muted
                            />
                          ) : undefined
                        }
                        footer={
                          isInheritedPublicLink || showProvenanceBadge ? (
                            <div className="flex min-w-0 items-center gap-1.5">
                              {isInheritedPublicLink && (
                                <SourceLink
                                  onClick={
                                    settings.inheritedFromId || space?.id
                                      ? () => handleNavigate(settings.inheritedFromId || space!.id)
                                      : undefined
                                  }
                                  title={formatSourceLabel('From', inheritedFromTitle)}
                                >
                                  {formatSourceLabel('From', inheritedFromTitle)}
                                </SourceLink>
                              )}
                              {showProvenanceBadge && (
                                <SourceLink
                                  onClick={() => handleNavigate(settings.inheritedFromId!)}
                                  title={provenanceBadgeTooltip}
                                >
                                  {formatSourceLabel(provenanceBadgePrefix, inheritedFromTitle)}
                                </SourceLink>
                              )}
                            </div>
                          ) : (
                            <p className="truncate text-[13px] leading-4 text-muted-foreground">
                              {hasEffectivePublicLink
                                ? `Anyone on the internet with the link can ${effectiveLinkAction}`
                                : generalAccessState === 'expired'
                                  ? canManageSharing
                                    ? 'Link expired — update link access or re-enable to revive'
                                    : 'The share link has expired'
                                  : 'Only people with access can open with the link'}
                            </p>
                          )
                        }
                      />
                    )}
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      )}

      {/* ── Footer ──────────────────────────────────────────────────── */}
      <div className="flex items-center justify-end border-t border-border/70 bg-muted/20 px-4 py-2.5 dark:border-white/10 dark:bg-muted/10">
        <button
          type="button"
          onClick={() => void handleCopyLink()}
          className={`
            inline-flex h-8 items-center gap-1.5 rounded-md
            border px-2.5
            text-[14px] font-medium leading-5
            transition-colors cursor-pointer
            focus-visible:nd-focus-outline
            ${
              copied
                ? 'border-[var(--nd-brand)] bg-[var(--nd-brand)]/15 text-[#c06d62] dark:text-[var(--nd-brand)]'
                : 'border-border dark:border-white/10 text-sidebar-foreground hover:bg-sidebar-accent'
            }
          `}
        >
          <ChainLink className="h-3.5 w-3.5" />
          <span>{copied ? 'Copied!' : 'Copy link'}</span>
        </button>
      </div>
    </div>
  );
}
