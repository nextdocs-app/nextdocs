'use client';

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { ApiError } from '@/services/api-client';
import {
  documentService,
  DocumentServiceApiError,
  type Collaborator,
  type DocumentAccessLevel,
} from '@/services/document.service';
import { workspaceApiService } from '@/services/workspace.service';
import type { WorkspaceMember } from '@/types/workspace.types';
import {
  formatInviteFailureMessage,
  type InviteFailure,
  type InvitePill,
} from '@/components/share/memberInvite';

interface MembersSnapshot {
  key: string;
  members: WorkspaceMember[] | null;
  failed: boolean;
}

/**
 * Owns the workspace roster behind the share invite bar and the sequential
 * batched invite writes, so SharePanel only wires the invite bar to the panel
 * session and roster state.
 */
export function useShareInvite({
  documentId,
  isOpen,
  isAuthenticated,
  accessToken,
  canManageSharing,
  userId,
  collaborators,
  inviteAccess,
  panelSessionRef,
  rosterGenerationRef,
  setCollaborators,
  setRecentlyAddedUserIds,
  setInvitePills,
  setInviteQuery,
  setError,
}: {
  documentId: string;
  isOpen: boolean;
  isAuthenticated: boolean;
  accessToken: string | null;
  canManageSharing: boolean;
  userId?: string | null;
  collaborators: readonly Collaborator[];
  inviteAccess: DocumentAccessLevel;
  panelSessionRef: { current: number };
  rosterGenerationRef: { current: number };
  setCollaborators: Dispatch<SetStateAction<Collaborator[]>>;
  setRecentlyAddedUserIds: Dispatch<SetStateAction<Set<string>>>;
  setInvitePills: Dispatch<SetStateAction<InvitePill[]>>;
  setInviteQuery: (query: string) => void;
  setError: (message: string | null) => void;
}) {
  const [reloadKey, setReloadKey] = useState(0);
  const [isSavingInvite, setIsSavingInvite] = useState(false);
  const [membersSnapshot, setMembersSnapshot] = useState<MembersSnapshot>({
    key: '',
    members: null,
    failed: false,
  });
  const collaboratorsRef = useRef<readonly Collaborator[]>(collaborators);
  useEffect(() => {
    collaboratorsRef.current = collaborators;
  }, [collaborators]);

  // Keyed on the account, not the session token: a silent token refresh
  // refetches with the new token but must not flash the roster back to loading.
  const identityKey = userId ?? accessToken ?? '';
  const membersRequestKey = `${isOpen ? 'open' : 'closed'}:${
    isAuthenticated ? 'auth' : 'guest'
  }:${canManageSharing ? 'manage' : 'read'}:${identityKey}:${reloadKey}`;

  useEffect(() => {
    if (!isOpen || !isAuthenticated || !accessToken || !canManageSharing) {
      return;
    }

    let cancelled = false;
    const controller = new AbortController();

    workspaceApiService
      .listMembers(accessToken, controller.signal)
      .then((roster) => {
        if (!cancelled) {
          setMembersSnapshot({ key: membersRequestKey, members: roster, failed: false });
        }
      })
      .catch(() => {
        if (!cancelled && !controller.signal.aborted) {
          // Without the roster, an empty list would make every typed member look
          // invalid; keep it unavailable so the input blocks until a retry succeeds.
          setMembersSnapshot({ key: membersRequestKey, members: null, failed: true });
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [isOpen, isAuthenticated, accessToken, canManageSharing, membersRequestKey]);

  const isMembersCurrent = membersSnapshot.key === membersRequestKey;
  const workspaceMembers = isMembersCurrent ? membersSnapshot.members : null;
  const isMembersLoadFailed = isMembersCurrent && membersSnapshot.failed;
  const reloadMembers = useCallback(() => setReloadKey((key) => key + 1), []);

  const inviteCollaborators = async (members: WorkspaceMember[]) => {
    if (!accessToken || members.length === 0) return;
    const session = panelSessionRef.current;
    try {
      setIsSavingInvite(true);
      setError(null);
      const knownIds = new Set(collaboratorsRef.current.map((collab) => collab.userId));
      const addedUserIds = new Set<string>();
      const failedInvites: InviteFailure[] = [];
      let shouldReloadMembers = false;
      let latestRoster: Collaborator[] | null = null;

      for (const member of members) {
        if (panelSessionRef.current !== session) return;
        try {
          const next = await documentService.upsertCollaborator(
            documentId,
            { email: member.email, accessLevel: inviteAccess },
            accessToken
          );
          if (panelSessionRef.current !== session) return;
          latestRoster = next;
          addedUserIds.add(member.userId);
          if (!knownIds.has(member.userId) && next.some((c) => c.userId === member.userId)) {
            knownIds.add(member.userId);
            setRecentlyAddedUserIds((current) => new Set(current).add(member.userId));
          }
        } catch (e) {
          if (panelSessionRef.current !== session) return;
          failedInvites.push({
            member,
            message: e instanceof Error && e.message ? e.message : 'Failed to add collaborator',
          });
          const status =
            e instanceof DocumentServiceApiError || e instanceof ApiError ? e.status : undefined;
          if (status === 404 || status === 409) {
            shouldReloadMembers = true;
          }
        }
      }

      if (panelSessionRef.current !== session) return;

      if (latestRoster !== null) {
        rosterGenerationRef.current += 1;
        setCollaborators(latestRoster);
      }

      if (shouldReloadMembers) {
        reloadMembers();
      }

      if (failedInvites.length === 0) {
        setInvitePills([]);
        setInviteQuery('');
      } else {
        setInvitePills(
          failedInvites.map(({ member }) => ({
            kind: 'member' as const,
            key: `member-${member.userId}`,
            member,
          }))
        );
        setInviteQuery('');
        setError(formatInviteFailureMessage(addedUserIds.size, failedInvites));
      }
    } catch (e) {
      if (panelSessionRef.current !== session) return;
      setError(e instanceof Error ? e.message : 'Failed to add collaborator');
    } finally {
      if (panelSessionRef.current === session) setIsSavingInvite(false);
    }
  };

  return {
    workspaceMembers,
    isMembersLoadFailed,
    reloadMembers,
    isSavingInvite,
    setIsSavingInvite,
    inviteCollaborators,
  };
}
