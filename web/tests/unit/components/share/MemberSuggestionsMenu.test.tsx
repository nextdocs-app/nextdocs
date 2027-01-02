import { fireEvent, render, screen } from '@testing-library/react';
import { MemberSuggestionsMenu } from '@/components/share/MemberSuggestionsMenu';
import type { CandidateRow } from '@/components/share/memberInvite';
import type { WorkspaceMember } from '@/types/workspace.types';

const ALICE: WorkspaceMember = {
  userId: 'u-alice',
  email: 'alice@ws.test',
  displayName: 'Alice Smith',
  role: 'MEMBER',
  joinedAt: '2026-01-01',
};

const BOB: WorkspaceMember = {
  userId: 'u-bob',
  email: 'bob@ws.test',
  displayName: 'Bob Jones',
  role: 'MEMBER',
  joinedAt: '2026-01-01',
};

function renderMenu(overrides: Partial<React.ComponentProps<typeof MemberSuggestionsMenu>> = {}) {
  const props: React.ComponentProps<typeof MemberSuggestionsMenu> = {
    menuRef: { current: null },
    style: { position: 'fixed', top: 10, left: 10, width: 300 },
    listboxId: 'invite-listbox',
    workspaceMembers: [ALICE, BOB],
    isMembersLoadFailed: false,
    onRetryLoadMembers: jest.fn(),
    candidateRows: [],
    selectedMembers: [],
    totalOtherWorkspaceMembers: 2,
    trimmedQuery: '',
    effectiveActiveIndex: -1,
    activeRowRef: { current: null },
    onSelectMember: jest.fn(),
    onHighlight: jest.fn(),
    ...overrides,
  };
  return { ...render(<MemberSuggestionsMenu {...props} />), props };
}

describe('MemberSuggestionsMenu', () => {
  it('shows a retry action when loading members failed', () => {
    const { props } = renderMenu({
      isMembersLoadFailed: true,
      workspaceMembers: null,
    });

    expect(screen.getByRole('alert')).toHaveTextContent('Could not load workspace members.');
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Try again' }));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(props.onRetryLoadMembers).toHaveBeenCalledTimes(1);
  });

  it('shows a loading state while members are unavailable', () => {
    renderMenu({ workspaceMembers: null });

    expect(screen.getByRole('status')).toHaveTextContent('Loading workspace members…');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('shows the no-match message for a non-empty query', () => {
    renderMenu({ trimmedQuery: 'zzz' });

    expect(screen.getByRole('status')).toHaveTextContent('No workspace member matches “zzz”.');
  });

  it('shows the empty-workspace message when there are no other members', () => {
    renderMenu({ totalOtherWorkspaceMembers: 0 });

    expect(screen.getByRole('status')).toHaveTextContent('No other members in this workspace yet.');
  });

  it('distinguishes all-selected from everyone-already-has-access', () => {
    const { unmount } = renderMenu({
      totalOtherWorkspaceMembers: 2,
      selectedMembers: [ALICE],
    });
    expect(screen.getByRole('status')).toHaveTextContent(
      'All available workspace members are selected.'
    );
    unmount();

    renderMenu({ totalOtherWorkspaceMembers: 2, selectedMembers: [] });
    expect(screen.getByRole('status')).toHaveTextContent(
      'Everyone in this workspace already has access.'
    );
  });

  it('renders selectable and added rows with hints and only activates selectable rows', () => {
    const rows: CandidateRow[] = [
      { member: ALICE, status: 'selectable', hint: 'Inherited' },
      { member: BOB, status: 'added', hint: 'Has access' },
    ];
    const { props } = renderMenu({
      candidateRows: rows,
      effectiveActiveIndex: 0,
    });

    const listbox = screen.getByRole('listbox', { name: 'Workspace members' });
    expect(listbox).toBeInTheDocument();
    const aliceOption = screen.getByRole('option', { name: /Alice Smith/ });
    const bobOption = screen.getByRole('option', { name: /Bob Jones/ });
    expect(aliceOption).toHaveAttribute('aria-selected', 'true');
    expect(bobOption).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Inherited')).toBeInTheDocument();
    expect(screen.getByText('Has access')).toBeInTheDocument();

    fireEvent.mouseEnter(bobOption);
    expect(props.onHighlight).not.toHaveBeenCalled();
    fireEvent.mouseEnter(aliceOption);
    expect(props.onHighlight).toHaveBeenCalledWith(0);

    fireEvent.click(bobOption);
    expect(props.onSelectMember).not.toHaveBeenCalled();
    fireEvent.click(aliceOption);
    expect(props.onSelectMember).toHaveBeenCalledWith(ALICE);
    fireEvent.mouseDown(aliceOption);
  });
});
