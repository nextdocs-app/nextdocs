import { act, renderHook, waitFor } from '@testing-library/react';
import type { Dispatch, SetStateAction } from 'react';
import { useShareInvite } from '../../../hooks/useShareInvite.hook';
import { ApiError } from '../../../services/api-client';
import { documentService, type Collaborator } from '../../../services/document.service';
import { workspaceApiService } from '../../../services/workspace.service';
import type { InvitePill } from '../../../components/share/memberInvite';
import type { WorkspaceMember } from '../../../types/workspace.types';

jest.mock('../../../services/document.service', () => ({
  documentService: {
    upsertCollaborator: jest.fn(),
  },
  DocumentServiceApiError: class DocumentServiceApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  },
}));

jest.mock('../../../services/workspace.service', () => ({
  workspaceApiService: {
    listMembers: jest.fn(),
  },
}));

const ALICE: WorkspaceMember = {
  userId: 'u-alice',
  email: 'alice@ws.test',
  displayName: 'Alice',
  role: 'MEMBER',
  joinedAt: '2026-01-01',
};

const BOB: WorkspaceMember = {
  userId: 'u-bob',
  email: 'bob@ws.test',
  displayName: 'Bob',
  role: 'MEMBER',
  joinedAt: '2026-01-01',
};

function makeCollab(member: WorkspaceMember): Collaborator {
  return {
    userId: member.userId,
    email: member.email,
    displayName: member.displayName ?? member.email,
    accessLevel: 'EDIT',
    addedAt: '2026-01-01',
    inherited: false,
  };
}

function setup({
  collaborators = [] as Collaborator[],
  panelSessionRef = { current: 1 },
  rosterGenerationRef = { current: 0 },
} = {}) {
  const setCollaborators = jest.fn();
  const setRecentlyAddedUserIds = jest.fn<void, [SetStateAction<Set<string>>]>();
  const setInvitePills = jest.fn() as jest.MockedFunction<Dispatch<SetStateAction<InvitePill[]>>>;
  const setInviteQuery = jest.fn();
  const setError = jest.fn();

  const rendered = renderHook(
    ({ accessToken }) =>
      useShareInvite({
        documentId: 'doc-1',
        isOpen: true,
        isAuthenticated: true,
        accessToken,
        canManageSharing: true,
        userId: 'u-me',
        collaborators,
        inviteAccess: 'EDIT',
        panelSessionRef,
        rosterGenerationRef,
        setCollaborators,
        setRecentlyAddedUserIds,
        setInvitePills,
        setInviteQuery,
        setError,
      }),
    { initialProps: { accessToken: 'tok-1' as string | null } }
  );

  return {
    ...rendered,
    panelSessionRef,
    rosterGenerationRef,
    setCollaborators,
    setRecentlyAddedUserIds,
    setInvitePills,
    setInviteQuery,
    setError,
  };
}

describe('useShareInvite', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (workspaceApiService.listMembers as jest.Mock).mockResolvedValue([ALICE, BOB]);
  });

  it('keeps only failed pills, reports partial failure, and reloads roster on 409', async () => {
    const concurrentOther: Collaborator = {
      userId: 'u-other',
      email: 'other@ws.test',
      displayName: 'Other',
      accessLevel: 'VIEW',
      addedAt: '2026-01-01',
      inherited: false,
    };
    const aliceRoster = [makeCollab(ALICE), concurrentOther];
    (documentService.upsertCollaborator as jest.Mock)
      .mockResolvedValueOnce(aliceRoster)
      .mockRejectedValueOnce(new ApiError('Already modified', 409));

    const hook = setup();
    await waitFor(() => expect(hook.result.current.workspaceMembers).toEqual([ALICE, BOB]));
    expect(workspaceApiService.listMembers).toHaveBeenCalledTimes(1);

    await act(async () => {
      await hook.result.current.inviteCollaborators([ALICE, BOB]);
    });

    expect(hook.setCollaborators).toHaveBeenCalledWith(aliceRoster);
    expect(hook.rosterGenerationRef.current).toBe(1);
    expect(hook.setInvitePills).toHaveBeenCalledWith([
      { kind: 'member', key: 'member-u-bob', member: BOB },
    ]);
    expect(hook.setInviteQuery).toHaveBeenCalledWith('');
    expect(hook.setError).toHaveBeenCalledWith(
      'Added 1 person. Could not add Bob: Already modified'
    );

    // Only the invited member is marked recently added, not an unrelated concurrent addition.
    expect(hook.setRecentlyAddedUserIds).toHaveBeenCalledTimes(1);
    const updater = hook.setRecentlyAddedUserIds.mock.calls[0][0] as (
      prev: Set<string>
    ) => Set<string>;
    expect(Array.from(updater(new Set()))).toEqual(['u-alice']);

    await waitFor(() => expect(workspaceApiService.listMembers).toHaveBeenCalledTimes(2));
  });

  it('discards stale invite responses when the panel session changes mid-request', async () => {
    let resolveInvite!: (value: Collaborator[]) => void;
    (documentService.upsertCollaborator as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<Collaborator[]>((resolve) => {
          resolveInvite = resolve;
        })
    );

    const hook = setup();
    await waitFor(() => expect(hook.result.current.workspaceMembers).toEqual([ALICE, BOB]));

    let promise!: Promise<void>;
    act(() => {
      promise = hook.result.current.inviteCollaborators([ALICE]);
    });

    hook.panelSessionRef.current += 1;
    await act(async () => {
      resolveInvite([makeCollab(ALICE)]);
      await promise;
    });

    expect(hook.setCollaborators).not.toHaveBeenCalled();
    expect(hook.setInvitePills).not.toHaveBeenCalled();
    expect(hook.setRecentlyAddedUserIds).not.toHaveBeenCalled();
  });

  it('keeps the loaded roster visible without flashing null on silent token refresh', async () => {
    const hook = setup();
    await waitFor(() => expect(hook.result.current.workspaceMembers).toEqual([ALICE, BOB]));

    let resolveRefresh!: (value: WorkspaceMember[]) => void;
    (workspaceApiService.listMembers as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<WorkspaceMember[]>((resolve) => {
          resolveRefresh = resolve;
        })
    );

    hook.rerender({ accessToken: 'tok-2' });
    expect(hook.result.current.workspaceMembers).toEqual([ALICE, BOB]);

    await act(async () => {
      resolveRefresh([ALICE]);
    });
    await waitFor(() => expect(hook.result.current.workspaceMembers).toEqual([ALICE]));
  });

  it('marks the roster as failed when listMembers rejects', async () => {
    (workspaceApiService.listMembers as jest.Mock).mockRejectedValueOnce(new Error('boom'));
    const hook = setup();

    await waitFor(() => expect(hook.result.current.isMembersLoadFailed).toBe(true));
    expect(hook.result.current.workspaceMembers).toBeNull();
  });

  it('ignores a resolved roster after unmount', async () => {
    let resolveList!: (value: WorkspaceMember[]) => void;
    (workspaceApiService.listMembers as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<WorkspaceMember[]>((resolve) => {
          resolveList = resolve;
        })
    );
    const hook = setup();
    hook.unmount();

    await act(async () => {
      resolveList([ALICE]);
      await Promise.resolve();
    });
  });

  it('ignores a rejected roster after unmount', async () => {
    let rejectList!: (reason: unknown) => void;
    (workspaceApiService.listMembers as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<WorkspaceMember[]>((_, reject) => {
          rejectList = reject;
        })
    );
    const hook = setup();
    hook.unmount();

    await act(async () => {
      rejectList(new Error('late'));
      await Promise.resolve();
    });
  });

  it('skips inviting when there is no token or no member selected', async () => {
    const hook = setup();
    await waitFor(() => expect(hook.result.current.workspaceMembers).toEqual([ALICE, BOB]));

    await act(async () => {
      await hook.result.current.inviteCollaborators([]);
    });
    expect(documentService.upsertCollaborator).not.toHaveBeenCalled();

    hook.rerender({ accessToken: null });
    await act(async () => {
      await hook.result.current.inviteCollaborators([ALICE]);
    });
    expect(documentService.upsertCollaborator).not.toHaveBeenCalled();
    expect(hook.setCollaborators).not.toHaveBeenCalled();
  });

  it('stops the loop when the panel session changes after a successful invite', async () => {
    const panelSessionRef = { current: 1 };
    (documentService.upsertCollaborator as jest.Mock).mockResolvedValueOnce([makeCollab(ALICE)]);
    const hook = setup({ panelSessionRef });
    await waitFor(() => expect(hook.result.current.workspaceMembers).toEqual([ALICE, BOB]));
    hook.setRecentlyAddedUserIds.mockImplementation(() => {
      panelSessionRef.current += 1;
    });

    await act(async () => {
      await hook.result.current.inviteCollaborators([ALICE, BOB]);
    });

    expect(documentService.upsertCollaborator).toHaveBeenCalledTimes(1);
    expect(hook.setCollaborators).not.toHaveBeenCalled();
  });

  it('returns before applying results when the panel session changes after the loop', async () => {
    const panelSessionRef = { current: 1 };
    (documentService.upsertCollaborator as jest.Mock).mockResolvedValueOnce([makeCollab(ALICE)]);
    const hook = setup({ panelSessionRef });
    await waitFor(() => expect(hook.result.current.workspaceMembers).toEqual([ALICE, BOB]));
    hook.setRecentlyAddedUserIds.mockImplementation(() => {
      panelSessionRef.current += 1;
    });

    await act(async () => {
      await hook.result.current.inviteCollaborators([ALICE]);
    });

    expect(hook.setCollaborators).not.toHaveBeenCalled();
    expect(hook.setInvitePills).not.toHaveBeenCalled();
  });

  it('discards a failed invite when the panel session changes before the rejection is handled', async () => {
    let rejectInvite!: (reason: unknown) => void;
    (documentService.upsertCollaborator as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<Collaborator[]>((_, reject) => {
          rejectInvite = reject;
        })
    );
    const panelSessionRef = { current: 1 };
    const hook = setup({ panelSessionRef });
    await waitFor(() => expect(hook.result.current.workspaceMembers).toEqual([ALICE, BOB]));

    let promise!: Promise<void>;
    act(() => {
      promise = hook.result.current.inviteCollaborators([ALICE]);
    });
    panelSessionRef.current += 1;

    await act(async () => {
      rejectInvite(new Error('nope'));
      await promise;
    });

    expect(hook.setError).toHaveBeenCalledTimes(1);
    expect(hook.setError).toHaveBeenCalledWith(null);
    expect(hook.setInvitePills).not.toHaveBeenCalled();
  });

  it('falls back to a generic failure message and no status for non-Error rejections', async () => {
    (documentService.upsertCollaborator as jest.Mock)
      .mockRejectedValueOnce(new Error(''))
      .mockRejectedValueOnce('plain failure');
    const hook = setup();
    await waitFor(() => expect(hook.result.current.workspaceMembers).toEqual([ALICE, BOB]));

    await act(async () => {
      await hook.result.current.inviteCollaborators([ALICE, BOB]);
    });

    expect(hook.setError).toHaveBeenCalledWith(
      'Could not add Alice: Failed to add collaborator; Bob: Failed to add collaborator'
    );
  });

  it('reports an Error thrown outside the invite loop and ignores it after a session change', async () => {
    (documentService.upsertCollaborator as jest.Mock).mockResolvedValue([makeCollab(ALICE)]);
    const hook = setup();
    await waitFor(() => expect(hook.result.current.workspaceMembers).toEqual([ALICE, BOB]));

    hook.setError.mockImplementationOnce(() => {
      throw new Error('setup failed');
    });
    await act(async () => {
      await hook.result.current.inviteCollaborators([ALICE]);
    });
    expect(hook.setError).toHaveBeenLastCalledWith('setup failed');

    const panelSessionRef = { current: 1 };
    const second = setup({ panelSessionRef });
    await waitFor(() => expect(second.result.current.workspaceMembers).toEqual([ALICE, BOB]));
    second.setError.mockImplementationOnce(() => {
      throw 'string failure';
    });
    await act(async () => {
      await second.result.current.inviteCollaborators([ALICE]);
    });
    expect(second.setError).toHaveBeenLastCalledWith('Failed to add collaborator');

    const third = setup({ panelSessionRef });
    await waitFor(() => expect(third.result.current.workspaceMembers).toEqual([ALICE, BOB]));
    third.setError.mockImplementationOnce(() => {
      panelSessionRef.current += 1;
      throw new Error('stale');
    });
    await act(async () => {
      await third.result.current.inviteCollaborators([ALICE]);
    });
    expect(third.setError).toHaveBeenCalledTimes(1);
  });
});
