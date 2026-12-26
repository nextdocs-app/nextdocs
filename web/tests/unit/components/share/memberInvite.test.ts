import {
  buildCandidateRows,
  formatInviteFailureMessage,
  hasTokenDelimiter,
  isDirectActiveCollaborator,
  mapCollaboratorsByUserId,
  memberDisplayName,
  resolveTokenToMember,
  resolveTokensToPills,
  splitAllTokens,
  splitCommittedTokens,
} from '@/components/share/memberInvite';
import type { Collaborator } from '@/services/document.service';
import type { WorkspaceMember } from '@/types/workspace.types';

const makeMember = (
  userId: string,
  email: string,
  displayName?: string | null
): WorkspaceMember => ({
  userId,
  email,
  displayName: displayName ?? null,
  avatarUrl: null,
  role: 'MEMBER',
  joinedAt: '2026-01-01T00:00:00Z',
});

const makeCollab = (
  userId: string,
  email: string,
  accessLevel: Collaborator['accessLevel'],
  inherited = false
): Collaborator => ({
  userId,
  email,
  displayName: email.split('@')[0],
  accessLevel,
  addedAt: '2026-01-01T00:00:00Z',
  inherited,
});

describe('memberInvite helpers', () => {
  describe('splitCommittedTokens', () => {
    it('leaves plain typing uncommitted', () => {
      expect(splitCommittedTokens('alice@ws.test')).toEqual({
        tokens: [],
        remainder: 'alice@ws.test',
      });
    });

    it('keeps a bare trailing comma uncommitted until space or next char', () => {
      expect(splitCommittedTokens('alice@ws.test,')).toEqual({
        tokens: [],
        remainder: 'alice@ws.test,',
      });
    });

    it('commits token on comma followed by space', () => {
      expect(splitCommittedTokens('alice@ws.test, ')).toEqual({
        tokens: ['alice@ws.test'],
        remainder: '',
      });
    });

    it('commits multiple tokens and trims leading spaces on remainder', () => {
      expect(splitCommittedTokens('alice@ws.test, bob@ws.test, charlie')).toEqual({
        tokens: ['alice@ws.test', 'bob@ws.test'],
        remainder: 'charlie',
      });
    });

    it('commits token when next character immediately follows comma', () => {
      expect(splitCommittedTokens('alice@ws.test,b')).toEqual({
        tokens: ['alice@ws.test'],
        remainder: 'b',
      });
    });

    it('drops empty tokens created by repeated commas', () => {
      expect(splitCommittedTokens(', alice@ws.test, , ')).toEqual({
        tokens: ['alice@ws.test'],
        remainder: '',
      });
    });
  });

  describe('splitAllTokens & hasTokenDelimiter', () => {
    it('splits on commas, semicolons, and newlines', () => {
      expect(splitAllTokens('a@x.com, b@x.com; c@x.com\nd@x.com\r\ne@x.com')).toEqual([
        'a@x.com',
        'b@x.com',
        'c@x.com',
        'd@x.com',
        'e@x.com',
      ]);
    });

    it('detects delimiters accurately', () => {
      expect(hasTokenDelimiter('a@x.com')).toBe(false);
      expect(hasTokenDelimiter('a@x.com, b@x.com')).toBe(true);
      expect(hasTokenDelimiter('a@x.com;b@x.com')).toBe(true);
      expect(hasTokenDelimiter('a@x.com\nb@x.com')).toBe(true);
    });
  });

  describe('buildCandidateRows', () => {
    const members = [
      makeMember('u-self', 'me@ws.test', 'Me'),
      makeMember('u-alice', 'alice@ws.test', 'Alice Smith'),
      makeMember('u-bob', 'bob@ws.test', 'Bob Jones'),
      makeMember('u-charlie', 'charlie@ws.test', 'Charlie Brown'),
      makeMember('u-diana', 'diana@ws.test', 'Diana Prince'),
      makeMember('u-eve', 'eve@ws.test', 'Eve Adams'),
    ];

    it('excludes current user and selected pills, marks direct/inherited/blocked rows, and sorts selectable first', () => {
      const collaborators = [
        makeCollab('u-alice', 'alice@ws.test', 'EDIT', false),
        makeCollab('u-charlie', 'charlie@ws.test', 'VIEW', true),
        makeCollab('u-diana', 'diana@ws.test', 'NO_ACCESS', false),
      ];

      const rows = buildCandidateRows(members, {
        currentUserId: 'u-self',
        collaboratorsByUserId: mapCollaboratorsByUserId(collaborators),
        selectedUserIds: new Set(['u-bob']),
        query: '',
      });

      expect(rows.map((r) => ({ id: r.member.userId, status: r.status, hint: r.hint }))).toEqual([
        { id: 'u-charlie', status: 'selectable', hint: 'Inherited' },
        { id: 'u-diana', status: 'selectable', hint: 'No access' },
        { id: 'u-eve', status: 'selectable', hint: null },
        { id: 'u-alice', status: 'added', hint: 'Has access' },
      ]);
    });

    it('ranks exact and prefix matches before substring matches', () => {
      const list = [
        makeMember('u-1', 'xal@ws.test', 'Zoe'),
        makeMember('u-2', 'alex@ws.test', 'Alex'),
        makeMember('u-3', 'al@ws.test', 'Al'),
      ];

      const rows = buildCandidateRows(list, {
        currentUserId: null,
        collaboratorsByUserId: new Map(),
        selectedUserIds: new Set(),
        query: 'al',
      });

      expect(rows.map((r) => r.member.userId)).toEqual(['u-3', 'u-2', 'u-1']);
    });
  });

  describe('resolveTokenToMember', () => {
    const members = [
      makeMember('u-self', 'me@ws.test', 'Me'),
      makeMember('u-alice', 'alice@ws.test', 'Alice'),
      makeMember('u-bob', 'bob@ws.test', 'Bob'),
      makeMember('u-sam1', 'sam1@ws.test', 'Sam'),
      makeMember('u-sam2', 'sam2@ws.test', 'Sam'),
    ];
    const collaborators = [makeCollab('u-alice', 'alice@ws.test', 'EDIT', false)];
    const collaboratorsByUserId = mapCollaboratorsByUserId(collaborators);

    it('resolves exact email case-insensitively', () => {
      expect(
        resolveTokenToMember('BOB@WS.TEST', {
          members,
          currentUserId: 'u-self',
          collaboratorsByUserId,
          selectedUserIds: new Set(),
        })
      ).toEqual({ status: 'member', member: members[2] });
    });

    it('resolves unique exact display name', () => {
      expect(
        resolveTokenToMember('bob', {
          members,
          currentUserId: 'u-self',
          collaboratorsByUserId,
          selectedUserIds: new Set(),
        })
      ).toEqual({ status: 'member', member: members[2] });
    });

    it('reports ambiguous when multiple members share exact display name', () => {
      const res = resolveTokenToMember('Sam', {
        members,
        currentUserId: 'u-self',
        collaboratorsByUserId,
        selectedUserIds: new Set(),
      });
      expect(res.status).toBe('ambiguous');
    });

    it('reports self, already_added, duplicate, and not_found accurately', () => {
      expect(
        resolveTokenToMember('me@ws.test', {
          members,
          currentUserId: 'u-self',
          collaboratorsByUserId,
          selectedUserIds: new Set(),
        }).status
      ).toBe('self');

      expect(
        resolveTokenToMember('alice@ws.test', {
          members,
          currentUserId: 'u-self',
          collaboratorsByUserId,
          selectedUserIds: new Set(),
        }).status
      ).toBe('already_added');

      expect(
        resolveTokenToMember('bob@ws.test', {
          members,
          currentUserId: 'u-self',
          collaboratorsByUserId,
          selectedUserIds: new Set(['u-bob']),
        }).status
      ).toBe('duplicate');

      expect(
        resolveTokenToMember('outsider@other.com', {
          members,
          currentUserId: 'u-self',
          collaboratorsByUserId,
          selectedUserIds: new Set(),
        }).status
      ).toBe('not_found');
    });
  });

  describe('resolveTokensToPills', () => {
    const members = [
      makeMember('u-self', 'me@ws.test', 'Me'),
      makeMember('u-alice', 'alice@ws.test', 'Alice'),
      makeMember('u-bob', 'bob@ws.test', 'Bob'),
      makeMember('u-sam1', 'sam1@ws.test', 'Sam'),
      makeMember('u-sam2', 'sam2@ws.test', 'Sam'),
    ];
    const collaboratorsByUserId = mapCollaboratorsByUserId([
      makeCollab('u-alice', 'alice@ws.test', 'EDIT', false),
    ]);

    it('adds valid members, deduplicates within the batch, and flags invalid and ambiguous entries', () => {
      let seq = 0;
      const result = resolveTokensToPills(
        ['bob@ws.test', 'bob@ws.test', 'alice@ws.test', 'me@ws.test', 'Sam', 'nope@ext.com'],
        {
          currentPills: [],
          members,
          currentUserId: 'u-self',
          collaboratorsByUserId,
          selectedUserIds: new Set(),
          makeInvalidKey: () => `inv-${++seq}`,
        }
      );

      expect(result.addedMembers).toEqual([members[2]]);
      expect(result.blocked).toBe(true);
      expect(result.nextPills).toEqual([
        { kind: 'member', key: 'member-u-bob', member: members[2] },
        {
          kind: 'invalid',
          key: 'inv-1',
          raw: 'Sam',
          reason: 'Multiple members match “Sam”. Pick one from the list.',
        },
        {
          kind: 'invalid',
          key: 'inv-2',
          raw: 'nope@ext.com',
          reason: '“nope@ext.com” is not a member of this workspace.',
        },
      ]);
      expect(result.noticeMessage).toBe(
        'Bob is already selected. Alice already has access to this page. You already have access to this page.'
      );
    });

    it('reports invalid and ambiguous tokens as notices when keepInvalidAsPill is false', () => {
      const result = resolveTokensToPills(['Sam', 'nope@ext.com'], {
        currentPills: [],
        members,
        currentUserId: 'u-self',
        collaboratorsByUserId,
        selectedUserIds: new Set(),
        keepInvalidAsPill: false,
      });

      expect(result.nextPills).toEqual([]);
      expect(result.blocked).toBe(true);
      expect(result.noticeMessage).toBe(
        'Multiple members match “Sam”. Pick one from the list. “nope@ext.com” is not a member of this workspace.'
      );
    });

    it('returns a copy of the current pills when there are no tokens', () => {
      const currentPills = [{ kind: 'member' as const, key: 'member-u-bob', member: members[2] }];
      const result = resolveTokensToPills([], {
        currentPills,
        members,
        currentUserId: 'u-self',
        collaboratorsByUserId,
        selectedUserIds: new Set(),
      });

      expect(result).toEqual({
        nextPills: currentPills,
        addedMembers: [],
        blocked: false,
        noticeMessage: null,
      });
      expect(result.nextPills).not.toBe(currentPills);
    });
  });

  describe('memberDisplayName & formatInviteFailureMessage', () => {
    it('falls back to email when display name is missing or blank', () => {
      expect(memberDisplayName({ displayName: null, email: 'a@ws.test' })).toBe('a@ws.test');
      expect(memberDisplayName({ displayName: '   ', email: 'b@ws.test' })).toBe('b@ws.test');
      expect(memberDisplayName({ displayName: ' Alice ', email: 'c@ws.test' })).toBe('Alice');
    });

    it('formats single and multiple invite failures with the added count', () => {
      const alice = makeMember('u-alice', 'alice@ws.test', '');
      const bob = makeMember('u-bob', 'bob@ws.test', 'Bob');

      expect(formatInviteFailureMessage(0, [{ member: alice, message: 'Not allowed' }])).toBe(
        'Could not add alice@ws.test: Not allowed'
      );
      expect(formatInviteFailureMessage(1, [{ member: bob, message: 'Not allowed' }])).toBe(
        'Added 1 person. Could not add Bob: Not allowed'
      );
      expect(
        formatInviteFailureMessage(2, [
          { member: alice, message: 'Not allowed' },
          { member: bob, message: 'Failed' },
        ])
      ).toBe('Added 2 people. Could not add alice@ws.test: Not allowed; Bob: Failed');
    });
  });

  describe('isDirectActiveCollaborator', () => {
    it('is true only for direct collaborators with an active access level', () => {
      expect(isDirectActiveCollaborator(undefined)).toBe(false);
      expect(isDirectActiveCollaborator(makeCollab('u-1', 'a@ws.test', 'EDIT', true))).toBe(false);
      expect(isDirectActiveCollaborator(makeCollab('u-2', 'b@ws.test', 'NO_ACCESS', false))).toBe(
        false
      );
      expect(isDirectActiveCollaborator(makeCollab('u-3', 'c@ws.test', 'VIEW', false))).toBe(true);
    });
  });

  describe('resolveTokenToMember blank tokens', () => {
    it('reports a blank token as not_found with its trimmed raw value', () => {
      expect(
        resolveTokenToMember('   ', {
          members: [],
          currentUserId: null,
          collaboratorsByUserId: new Map(),
          selectedUserIds: new Set(),
        })
      ).toEqual({ status: 'not_found', raw: '' });
    });
  });
});
