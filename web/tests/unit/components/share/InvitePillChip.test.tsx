import { render, screen, fireEvent } from '@testing-library/react';
import { InvitePillChip } from '@/components/share/InvitePillChip';
import type { WorkspaceMember } from '@/types/workspace.types';

const ALICE: WorkspaceMember = {
  userId: 'u-alice',
  email: 'alice@ws.test',
  displayName: 'Alice',
  role: 'MEMBER',
  joinedAt: '2026-01-01',
};

describe('InvitePillChip', () => {
  it('removes a member pill without propagating the click to the parent', () => {
    const parentClick = jest.fn();
    const onRemove = jest.fn();

    render(
      <div onClick={parentClick}>
        <InvitePillChip
          pill={{ kind: 'member', key: 'member-u-alice', member: ALICE }}
          isSaving={false}
          onRemove={onRemove}
        />
      </div>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Remove Alice' }));
    expect(onRemove).toHaveBeenCalledWith('member-u-alice');
    expect(parentClick).not.toHaveBeenCalled();
  });

  it('removes an invalid pill and disables removal while saving', () => {
    const parentClick = jest.fn();
    const onRemove = jest.fn();
    const pill = {
      kind: 'invalid' as const,
      key: 'invalid-1',
      raw: 'nobody@ext.test',
      reason: 'Not a member',
    };

    const { rerender } = render(
      <div onClick={parentClick}>
        <InvitePillChip pill={pill} isSaving={false} onRemove={onRemove} />
      </div>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Remove nobody@ext.test' }));
    expect(onRemove).toHaveBeenCalledWith('invalid-1');
    expect(parentClick).not.toHaveBeenCalled();

    rerender(
      <div onClick={parentClick}>
        <InvitePillChip pill={pill} isSaving onRemove={onRemove} />
      </div>
    );
    const disabledButton = screen.getByRole('button', { name: 'Remove nobody@ext.test' });
    expect(disabledButton).toBeDisabled();
    fireEvent.click(disabledButton);
    expect(onRemove).toHaveBeenCalledTimes(1);
  });
});
