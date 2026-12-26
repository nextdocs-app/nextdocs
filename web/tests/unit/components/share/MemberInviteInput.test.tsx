import React, { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemberInviteInput } from '@/components/share/MemberInviteInput';
import type { InvitePill } from '@/components/share/memberInvite';
import type { Collaborator, DocumentAccessLevel } from '@/services/document.service';
import type { WorkspaceMember } from '@/types/workspace.types';

const MEMBERS: WorkspaceMember[] = [
  { userId: 'u-me', email: 'me@ws.test', displayName: 'Me', role: 'OWNER', joinedAt: '2026-01-01' },
  {
    userId: 'u-alice',
    email: 'alice@ws.test',
    displayName: 'Alice Smith',
    role: 'MEMBER',
    joinedAt: '2026-01-01',
  },
  {
    userId: 'u-bob',
    email: 'bob@ws.test',
    displayName: 'Bob Jones',
    role: 'MEMBER',
    joinedAt: '2026-01-01',
  },
  {
    userId: 'u-charlie',
    email: 'charlie@ws.test',
    displayName: 'Charlie Brown',
    role: 'MEMBER',
    joinedAt: '2026-01-01',
  },
];

function Harness({
  workspaceMembers = MEMBERS,
  collaborators = [],
  isMembersLoadFailed = false,
  isSaving = false,
  onSubmit = jest.fn(),
  onRetryLoadMembers = jest.fn(),
  error = null,
}: {
  workspaceMembers?: WorkspaceMember[] | null;
  collaborators?: Collaborator[];
  isMembersLoadFailed?: boolean;
  isSaving?: boolean;
  onSubmit?: (members: WorkspaceMember[]) => void;
  onRetryLoadMembers?: () => void;
  error?: string | null;
}) {
  const [pills, setPills] = useState<InvitePill[]>([]);
  const [query, setQuery] = useState('');
  const [access, setAccess] = useState<DocumentAccessLevel>('EDIT');

  return (
    <MemberInviteInput
      workspaceMembers={workspaceMembers}
      isMembersLoadFailed={isMembersLoadFailed}
      onRetryLoadMembers={onRetryLoadMembers}
      collaborators={collaborators}
      currentUserId="u-me"
      pills={pills}
      onPillsChange={setPills}
      query={query}
      onQueryChange={setQuery}
      inviteAccess={access}
      onInviteAccessChange={setAccess}
      isSaving={isSaving}
      error={error}
      onSubmit={onSubmit}
    />
  );
}

describe('MemberInviteInput', () => {
  it('opens workspace member suggestions on focus and turns clicked members into pills', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);

    const listbox = screen.getByRole('listbox', { name: 'Workspace members' });
    expect(within(listbox).getByText('Alice Smith')).toBeInTheDocument();
    expect(within(listbox).getByText('Bob Jones')).toBeInTheDocument();
    expect(within(listbox).queryByText('Me')).not.toBeInTheDocument();

    await user.click(within(listbox).getByText('Alice Smith'));

    expect(screen.getByRole('button', { name: 'Remove Alice Smith' })).toBeInTheDocument();
    expect(within(listbox).queryByText('Alice Smith')).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Access level for new collaborators' })
    ).toBeInTheDocument();
  });

  it('converts an exact member email into a pill on comma + space and supports multiple members', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    render(<Harness onSubmit={onSubmit} />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.type(input, 'alice@ws.test, bob@ws.test, ');

    expect(screen.getByRole('button', { name: 'Remove Alice Smith' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove Bob Jones' })).toBeInTheDocument();
    expect(input).toHaveValue('');

    const addButton = screen.getByRole('button', { name: 'Add (2) people' });
    expect(addButton).toHaveTextContent('Add (2)');
    await user.click(addButton);

    expect(onSubmit).toHaveBeenCalledWith([MEMBERS[1], MEMBERS[2]]);
  });

  it('flags non-workspace emails as invalid pills and blocks Add until removed', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    render(<Harness onSubmit={onSubmit} />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.type(input, 'alice@ws.test, outsider@other.com, ');

    expect(screen.getByRole('button', { name: 'Remove Alice Smith' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove outsider@other.com' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      '1 entry isn’t available in this workspace. Remove it to continue.'
    );
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Remove outsider@other.com' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(onSubmit).toHaveBeenCalledWith([MEMBERS[1]]);
  });

  it('parses pasted comma-separated emails immediately into valid and invalid pills', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);
    fireEvent.paste(input, {
      clipboardData: {
        getData: () => 'alice@ws.test, charlie@ws.test, bob@ws.test, nope@ext.com',
      },
    });

    expect(screen.getByRole('button', { name: 'Remove Alice Smith' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove Charlie Brown' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove Bob Jones' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove nope@ext.com' })).toBeInTheDocument();
    expect(input).toHaveValue('');
  });

  it('supports keyboard navigation, Enter to pick then Enter to submit, and Backspace to remove last pill', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    render(<Harness onSubmit={onSubmit} />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);

    // ArrowDown picks Alice, Enter turns her into a pill
    await user.keyboard('{ArrowDown}{Enter}');
    expect(screen.getByRole('button', { name: 'Remove Alice Smith' })).toBeInTheDocument();

    // Type to filter to Charlie (auto-highlighted), Enter turns him into a pill
    await user.type(input, 'charl');
    await user.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'Remove Charlie Brown' })).toBeInTheDocument();

    // Backspace on empty input removes Charlie
    await user.keyboard('{Backspace}');
    expect(screen.queryByRole('button', { name: 'Remove Charlie Brown' })).not.toBeInTheDocument();

    // Enter with empty input submits remaining pill (Alice)
    await user.keyboard('{Enter}');
    expect(onSubmit).toHaveBeenCalledWith([MEMBERS[1]]);
  });

  it('marks Escape as handled when closing suggestions so parent dialogs stay open', async () => {
    const user = userEvent.setup();
    const outerClose = jest.fn();
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) outerClose();
    };
    document.addEventListener('keydown', onEsc);

    try {
      render(<Harness />);
      const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
      await user.click(input);
      expect(screen.getByRole('listbox')).toBeInTheDocument();

      await user.keyboard('{Escape}');
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
      expect(outerClose).not.toHaveBeenCalled();

      await user.keyboard('{Escape}');
      expect(outerClose).toHaveBeenCalledTimes(1);
    } finally {
      document.removeEventListener('keydown', onEsc);
    }
  });

  it('shows already-added collaborators as disabled and rejects typing them via comma + space', async () => {
    const user = userEvent.setup();
    const collaborators: Collaborator[] = [
      {
        userId: 'u-alice',
        email: 'alice@ws.test',
        displayName: 'Alice Smith',
        accessLevel: 'EDIT',
        addedAt: '2026-01-01',
        inherited: false,
      },
    ];
    render(<Harness collaborators={collaborators} />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);

    const aliceOption = screen.getByText('Alice Smith').closest('[role="option"]');
    expect(aliceOption).toHaveAttribute('aria-disabled', 'true');
    expect(within(aliceOption as HTMLElement).getByText('Has access')).toBeInTheDocument();

    await user.click(aliceOption as HTMLElement);
    expect(screen.queryByRole('button', { name: 'Remove Alice Smith' })).not.toBeInTheDocument();

    await user.type(input, 'alice@ws.test, ');
    expect(screen.getByRole('status')).toHaveTextContent(
      'Alice Smith already has access to this page.'
    );
    expect(screen.queryByRole('button', { name: 'Remove Alice Smith' })).not.toBeInTheDocument();
  });

  it('shows retry action when workspace members fail to load', async () => {
    const user = userEvent.setup();
    const onRetry = jest.fn();
    const onSubmit = jest.fn();
    render(
      <Harness
        workspaceMembers={[]}
        isMembersLoadFailed
        onRetryLoadMembers={onRetry}
        onSubmit={onSubmit}
      />
    );

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);

    expect(screen.getByText('Could not load workspace members.')).toBeInTheDocument();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    // A failed roster must never resolve tokens against its empty fallback and
    // turn a real workspace member into an invalid pill.
    await user.type(input, 'bob@ws.test, ');
    expect(screen.queryByRole('button', { name: 'Remove bob@ws.test' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Could not load workspace members. Try again.'
    );

    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Remove bob@ws.test' })).not.toBeInTheDocument();
  });

  it('renders the loading state without a listbox until members arrive', async () => {
    const user = userEvent.setup();
    render(<Harness workspaceMembers={null} />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);

    expect(screen.getByRole('status')).toHaveTextContent('Loading workspace members…');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(input).not.toHaveAttribute('aria-controls');
  });

  it('resolves a typed member email when clicking Add without pressing comma or Enter', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    render(<Harness onSubmit={onSubmit} />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.type(input, 'bob@ws.test');
    await user.click(screen.getByRole('button', { name: 'Add' }));

    expect(onSubmit).toHaveBeenCalledWith([MEMBERS[2]]);
  });

  it('ignores Enter while IME composition is active', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    render(<Harness onSubmit={onSubmit} />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.type(input, 'bob@ws.test');
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });

    expect(screen.queryByRole('button', { name: 'Remove Bob Jones' })).not.toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('flags ambiguous display names as invalid pills and blocks submit', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    const duplicateNames: WorkspaceMember[] = [
      ...MEMBERS,
      {
        userId: 'u-alice-2',
        email: 'alice2@ws.test',
        displayName: 'Alice Smith',
        role: 'MEMBER',
        joinedAt: '2026-01-01',
      },
    ];
    render(<Harness workspaceMembers={duplicateNames} onSubmit={onSubmit} />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.type(input, 'Alice Smith, ');

    const removePill = screen.getByRole('button', { name: 'Remove Alice Smith' });
    expect(removePill.parentElement).toHaveAttribute(
      'title',
      'Multiple members match “Alice Smith”. Pick one from the list.'
    );
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('supports Home, End, and Tab dismissal', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);

    await user.keyboard('{End}');
    const listbox = screen.getByRole('listbox', { name: 'Workspace members' });
    const options = within(listbox).getAllByRole('option');
    expect(options[options.length - 1]).toHaveAttribute('aria-selected', 'true');

    await user.keyboard('{Home}');
    expect(options[0]).toHaveAttribute('aria-selected', 'true');

    await user.keyboard('{Tab}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('submits on Ctrl+Enter and clears highlighted option on reopen', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    render(<Harness onSubmit={onSubmit} />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);
    // Select Alice via keyboard, highlight Bob, then submit with Ctrl+Enter.
    await user.keyboard('{ArrowDown}{Enter}{ArrowDown}{ArrowDown}');
    expect(screen.getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true');

    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(onSubmit).toHaveBeenCalledWith([MEMBERS[1]]);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    await user.click(input);
    expect(
      screen.getAllByRole('option').every((opt) => opt.getAttribute('aria-selected') === 'false')
    ).toBe(true);
  });

  it('reopens the menu when typing while it is closed', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'al' } });
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    expect(input).toHaveValue('al');
  });

  it('ignores pastes without delimiters and accepts delimiter-only pastes', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);
    fireEvent.paste(input, {
      clipboardData: { getData: () => 'alice@ws.test' },
    });
    expect(input).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'Remove Alice Smith' })).not.toBeInTheDocument();

    fireEvent.paste(input, { clipboardData: { getData: () => '' } });
    fireEvent.paste(input, { clipboardData: { getData: () => ', ' } });
    fireEvent.paste(input);
    expect(screen.queryByRole('button', { name: 'Remove Alice Smith' })).not.toBeInTheDocument();
    expect(input).toHaveValue('');

    Object.defineProperty(input, 'selectionStart', { configurable: true, value: null });
    Object.defineProperty(input, 'selectionEnd', { configurable: true, value: null });
    fireEvent.paste(input, { clipboardData: { getData: () => 'bob@ws.test, ' } });
    expect(screen.getByRole('button', { name: 'Remove Bob Jones' })).toBeInTheDocument();
  });

  it('keeps pasted text in the query and shows the roster notice while members are unavailable', async () => {
    const user = userEvent.setup();
    render(<Harness workspaceMembers={[]} isMembersLoadFailed />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);
    fireEvent.paste(input, {
      clipboardData: { getData: () => 'alice@ws.test, bob@ws.test' },
    });

    expect(screen.getByRole('status')).toHaveTextContent(
      'Could not load workspace members. Try again.'
    );
    expect(input).toHaveValue('alice@ws.test, bob@ws.test');
    expect(screen.queryByRole('button', { name: 'Remove Alice Smith' })).not.toBeInTheDocument();
  });

  it('shows a notice when a paste includes the current user or duplicates', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);
    fireEvent.paste(input, {
      clipboardData: { getData: () => 'me@ws.test, bob@ws.test' },
    });

    expect(screen.getByRole('button', { name: 'Remove Bob Jones' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('You already have access to this page.');
    expect(input).toHaveValue('');
  });

  it('ignores Ctrl+Enter while saving', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    const { rerender } = render(<Harness onSubmit={onSubmit} />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);
    await user.type(input, 'bob@ws.test');
    rerender(<Harness isSaving onSubmit={onSubmit} />);

    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('turns an unresolved Add click into an invalid pill and blocks submit', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    render(<Harness onSubmit={onSubmit} />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.type(input, 'outsider@other.com');
    await user.click(screen.getByRole('button', { name: 'Add' }));

    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Remove outsider@other.com' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      '1 entry isn’t available in this workspace. Remove it to continue.'
    );
    expect(input).toHaveValue('');
  });

  it('shows the self-access notice when Add resolves the current user', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    render(<Harness onSubmit={onSubmit} />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.type(input, 'me@ws.test');
    await user.click(screen.getByRole('button', { name: 'Add' }));

    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('You already have access to this page.');
    expect(input).toHaveValue('');
  });

  it('ignores Ctrl+Enter when there is nothing valid to submit', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    render(<Harness onSubmit={onSubmit} />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(onSubmit).not.toHaveBeenCalled();

    await user.type(input, 'nope@ext.com, ');
    expect(screen.getByRole('alert')).toHaveTextContent('1 entry');
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('reopens the menu with ArrowDown and moves the highlight while open', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    expect(screen.getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true');

    await user.keyboard('{ArrowDown}');
    expect(screen.getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true');
  });

  it('reopens the menu with ArrowUp, wraps from the first row, and moves up while open', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    let options = screen.getAllByRole('option');
    expect(options[options.length - 1]).toHaveAttribute('aria-selected', 'true');

    await user.keyboard('{Home}');
    options = screen.getAllByRole('option');
    expect(options[0]).toHaveAttribute('aria-selected', 'true');

    await user.keyboard('{ArrowUp}');
    options = screen.getAllByRole('option');
    expect(options[options.length - 1]).toHaveAttribute('aria-selected', 'true');

    await user.keyboard('{ArrowUp}');
    options = screen.getAllByRole('option');
    expect(options[options.length - 2]).toHaveAttribute('aria-selected', 'true');
  });

  it('handles Enter with a typed query while the roster is unavailable', async () => {
    const user = userEvent.setup();
    render(<Harness workspaceMembers={[]} isMembersLoadFailed />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);
    await user.type(input, 'bob@ws.test');
    await user.keyboard('{Enter}');

    expect(screen.getByRole('status')).toHaveTextContent(
      'Could not load workspace members. Try again.'
    );
    expect(screen.queryByRole('button', { name: 'Remove bob@ws.test' })).not.toBeInTheDocument();
  });

  it('shows the loading notice when pressing Enter while members are still loading', async () => {
    const user = userEvent.setup();
    render(<Harness workspaceMembers={null} />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);
    await user.type(input, 'bob@ws.test');
    await user.keyboard('{Enter}');

    expect(screen.getAllByRole('status').map((node) => node.textContent)).toContain(
      'Workspace members are still loading…'
    );
    expect(screen.queryByRole('button', { name: 'Remove bob@ws.test' })).not.toBeInTheDocument();
  });

  it('commits an unmatched query as an invalid pill on Enter', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    render(<Harness onSubmit={onSubmit} />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);
    await user.type(input, 'nope@ext.com');
    await user.keyboard('{ArrowDown}{ArrowUp}');
    await user.keyboard('{Enter}');

    expect(screen.getByRole('button', { name: 'Remove nope@ext.com' })).toBeInTheDocument();
    expect(input).toHaveValue('');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('opens the menu with arrow keys even when there are no selectable rows', async () => {
    const user = userEvent.setup();
    render(<Harness workspaceMembers={[]} />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);
    await user.keyboard('{Escape}');
    await user.keyboard('{ArrowDown}');
    expect(screen.getByText('No other members in this workspace yet.')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await user.keyboard('{ArrowUp}');
    expect(screen.getByText('No other members in this workspace yet.')).toBeInTheDocument();
  });

  it('does not submit on Enter when no members are selected', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    render(<Harness onSubmit={onSubmit} />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);
    await user.keyboard('{Enter}');

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('shows the self-access notice when Enter resolves the current user query', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);
    await user.type(input, 'me@ws.test');
    await user.keyboard('{Enter}');

    expect(screen.getByRole('status')).toHaveTextContent('You already have access to this page.');
    expect(input).toHaveValue('');
  });

  it('uses the plural message for multiple invalid entries', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.type(input, 'nope@ext.com, bad@ext.com, ');

    expect(screen.getByRole('alert')).toHaveTextContent(
      '2 entries aren’t available in this workspace. Remove them to continue.'
    );
  });

  it('ignores container clicks while saving', async () => {
    render(<Harness isSaving />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    expect(input).toBeDisabled();
    fireEvent.click(input.parentElement as HTMLElement);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('only removes a pill on Backspace when the caret is at the start', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);
    await user.keyboard('{ArrowDown}{Enter}');
    expect(screen.getByRole('button', { name: 'Remove Alice Smith' })).toBeInTheDocument();

    Object.defineProperty(input, 'selectionStart', { configurable: true, value: 1 });
    fireEvent.keyDown(input, { key: 'Backspace' });
    expect(screen.getByRole('button', { name: 'Remove Alice Smith' })).toBeInTheDocument();

    Object.defineProperty(input, 'selectionStart', { configurable: true, value: null });
    fireEvent.keyDown(input, { key: 'Backspace' });
    expect(screen.queryByRole('button', { name: 'Remove Alice Smith' })).not.toBeInTheDocument();
  });

  it('resolves an exact email match on Enter before accepting the auto-highlighted row', async () => {
    const user = userEvent.setup();
    render(
      <Harness
        workspaceMembers={[
          {
            userId: 'bob-1',
            email: 'bob@ws.test',
            displayName: 'Bob Already',
            role: 'MEMBER',
            joinedAt: '2026-01-01T00:00:00Z',
          },
          {
            userId: 'bob-2',
            email: 'bob@ws.test.org',
            displayName: 'Bob Other',
            role: 'MEMBER',
            joinedAt: '2026-01-01T00:00:00Z',
          },
        ]}
        collaborators={[
          {
            userId: 'bob-1',
            email: 'bob@ws.test',
            displayName: 'Bob Already',
            accessLevel: 'EDIT',
            addedAt: '2026-01-01T00:00:00Z',
          },
        ]}
      />
    );

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);
    await user.type(input, 'bob@ws.test');
    // `bob@ws.test` already has access, so `bob@ws.test.org` is auto-highlighted.
    await user.keyboard('{Enter}');

    expect(screen.queryByRole('button', { name: 'Remove Bob Other' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Bob Already already has access to this page.'
    );
  });

  it('preserves deliberate ArrowDown row selection over exact email match on Enter', async () => {
    const user = userEvent.setup();
    render(
      <Harness
        workspaceMembers={[
          {
            userId: 'bob-1',
            email: 'bob@ws.test',
            displayName: 'Bob Already',
            role: 'MEMBER',
            joinedAt: '2026-01-01T00:00:00Z',
          },
          {
            userId: 'bob-2',
            email: 'bob@ws.test.org',
            displayName: 'Bob Other',
            role: 'MEMBER',
            joinedAt: '2026-01-01T00:00:00Z',
          },
        ]}
        collaborators={[
          {
            userId: 'bob-1',
            email: 'bob@ws.test',
            displayName: 'Bob Already',
            accessLevel: 'EDIT',
            addedAt: '2026-01-01T00:00:00Z',
          },
        ]}
      />
    );

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);
    await user.type(input, 'bob@ws.test');
    await user.keyboard('{ArrowDown}{Enter}');

    expect(screen.getByRole('button', { name: 'Remove Bob Other' })).toBeInTheDocument();
  });

  it('keeps retry inline, unoccluded, and reachable by keyboard when the roster fails', async () => {
    const user = userEvent.setup();
    const onRetry = jest.fn();
    render(<Harness workspaceMembers={[]} isMembersLoadFailed onRetryLoadMembers={onRetry} />);

    const input = screen.getByRole('combobox', { name: 'Add people from workspace' });
    await user.click(input);
    expect(input).toHaveAttribute('aria-expanded', 'false');
    expect(document.querySelector('[data-member-invite-menu]')).not.toBeInTheDocument();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Could not load workspace members.');
    expect(input).toHaveAttribute('aria-describedby', alert.id);

    await user.tab();
    expect(input).toHaveAttribute('aria-expanded', 'false');

    const retryButton = screen.getByRole('button', { name: 'Try again' });
    expect(retryButton).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
