import { render, screen, fireEvent } from '@testing-library/react';
import { AccessDropdown } from '@/components/share/AccessDropdown';
import { getCollaboratorRowOptions } from '@/components/share/CollaboratorRow';
import { withInheritedSuffix } from '@/components/share/shareOptions';
import type { Collaborator } from '@/services/document.service';

const baseCollab: Collaborator = {
  userId: 'u-1',
  email: 'a@example.com',
  displayName: 'A',
  accessLevel: 'VIEW',
  addedAt: '2024-01-01T00:00:00.000Z',
  inherited: false,
  inheritedFromId: null,
  inheritedFromTitle: null,
  inheritedAccessLevel: null,
};

describe('AccessDropdown', () => {
  it('opens, selects an option, and closes', () => {
    const onChange = jest.fn();
    render(
      <AccessDropdown
        value="VIEW"
        options={[
          { value: 'VIEW', label: 'Can view' },
          { value: 'EDIT', label: 'Can edit' },
        ]}
        onChange={onChange}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Can view' }));
    expect(screen.getByRole('listbox')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('option', { name: 'Can edit' }));
    expect(onChange).toHaveBeenCalledWith('EDIT');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('closes on outside mousedown', () => {
    render(
      <AccessDropdown
        value="VIEW"
        options={[{ value: 'VIEW', label: 'Can view' }]}
        onChange={() => {}}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Can view' }));
    expect(screen.getByRole('listbox')).toBeInTheDocument();

    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('marks Escape as handled so an outer panel handler stays shut', () => {
    const outerClosed = jest.fn();
    const outerOnKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) outerClosed();
    };
    // Bubble phase like SharePanel's onEsc (registered first, runs last).
    document.addEventListener('keydown', outerOnKey);

    try {
      render(
        <AccessDropdown
          value="VIEW"
          options={[
            { value: 'VIEW', label: 'Can view' },
            { value: 'EDIT', label: 'Can edit' },
          ]}
          onChange={() => {}}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: 'Can view' }));
      const menu = screen.getByRole('listbox');
      expect(menu).toBeInTheDocument();

      // Target inside the menu (not document itself): at-target dispatch
      // would run same-node listeners in registration order, hiding the
      // capture-before-bubble layering the fix relies on.
      fireEvent.keyDown(menu, { key: 'Escape' });
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
      expect(outerClosed).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', outerOnKey);
    }
  });

  it('renders the suffix beside the option label and exposes it to screen readers', () => {
    render(
      <AccessDropdown
        value="VIEW"
        options={withInheritedSuffix(
          [
            { value: 'VIEW', label: 'Can view' },
            { value: 'EDIT', label: 'Can edit', description: 'Can edit and manage sharing' },
          ],
          'EDIT'
        )}
        onChange={() => {}}
      />
    );

    // The closed trigger stays clean without the inherited suffix.
    fireEvent.click(screen.getByRole('button', { name: 'Can view' }));
    const option = screen.getByRole('option', { name: 'Can edit (inherited)' });
    expect(option).toHaveTextContent('Can edit');
    expect(option).toHaveTextContent('(inherited)');
    // The description is not folded into the accessible name.
    expect(option).toHaveTextContent('Can edit and manage sharing');
  });

  it('keeps compact 13px defaults for settings callers and applies 14px styling only with size="md"', () => {
    const { rerender } = render(
      <AccessDropdown
        value="VIEW"
        options={[{ value: 'VIEW', label: 'Can view', description: 'Read only' }]}
        onChange={() => {}}
        muted
      />
    );

    const smTrigger = screen.getByRole('button', { name: 'Can view' });
    expect(smTrigger).toHaveClass('text-[13px]', 'px-2', 'py-1', 'text-muted-foreground/80');

    rerender(
      <AccessDropdown
        value="VIEW"
        options={[{ value: 'VIEW', label: 'Can view', description: 'Read only' }]}
        onChange={() => {}}
        size="md"
        inRow
        muted
      />
    );

    const mdTrigger = screen.getByRole('button', { name: 'Can view' });
    expect(mdTrigger).toHaveClass(
      'text-[14px]',
      'pl-1.5',
      'pr-1.5',
      'py-0.5',
      'text-muted-foreground'
    );
  });

  it('renders a read-only label, falls back to the raw value, and stops row clicks only in a row', () => {
    const parentClick = jest.fn();
    const { rerender } = render(
      <div onClick={parentClick}>
        <AccessDropdown
          value={'CUSTOM' as never}
          options={[]}
          onChange={() => {}}
          readOnly
          inRow
          size="md"
        />
      </div>
    );

    const customLabel = screen.getByText('CUSTOM');
    expect(customLabel.parentElement).toHaveClass('text-[14px]', 'pl-1.5', 'pr-1.5', 'py-0.5');
    fireEvent.click(customLabel);
    expect(parentClick).not.toHaveBeenCalled();

    rerender(
      <div onClick={parentClick}>
        <AccessDropdown
          value="VIEW"
          options={[{ value: 'VIEW', label: 'Can view' }]}
          onChange={() => {}}
          readOnly
        />
      </div>
    );

    const viewLabel = screen.getByText('Can view');
    expect(viewLabel.parentElement).toHaveClass('text-[13px]', 'px-2', 'py-1');
    fireEvent.click(viewLabel);
    expect(parentClick).toHaveBeenCalledTimes(1);
  });
});

describe('getCollaboratorRowOptions', () => {
  it('labels the matching level (inherited), offers Inherit, and separates No access', () => {
    const options = getCollaboratorRowOptions({
      ...baseCollab,
      inherited: false,
      inheritedFromId: 'p-1',
      inheritedFromTitle: '  Parent   Wiki ',
      inheritedAccessLevel: 'EDIT',
    });

    const edit = options.find((o) => o.value === 'EDIT');
    const inherit = options.find((o) => o.value === 'INHERIT');
    const noAccess = options.find((o) => o.value === 'NO_ACCESS');
    expect(edit?.suffix).toBe('inherited');
    expect(inherit).toEqual({
      value: 'INHERIT',
      label: 'Inherit from Parent Wiki (can edit)',
      dividerBefore: false,
    });
    expect(noAccess?.dividerBefore).toBe(true);
    expect(noAccess?.isDestructive).toBe(true);
  });

  it('labels the inherited level on an overridden No access row', () => {
    const options = getCollaboratorRowOptions({
      ...baseCollab,
      accessLevel: 'NO_ACCESS',
      inherited: false,
      inheritedFromId: 'p-1',
      inheritedAccessLevel: 'EDIT',
    });

    expect(options.find((o) => o.value === 'EDIT')?.suffix).toBe('inherited');
    expect(options.find((o) => o.value === 'NO_ACCESS')?.suffix).toBeUndefined();
  });

  it('separates No access for inherited and direct rows', () => {
    expect(
      getCollaboratorRowOptions({ ...baseCollab, inherited: true }).find(
        (o) => o.value === 'NO_ACCESS'
      )?.dividerBefore
    ).toBe(true);
    expect(
      getCollaboratorRowOptions(baseCollab).find((o) => o.value === 'NO_ACCESS')?.dividerBefore
    ).toBe(true);
  });

  it('offers Owner for a page-level grant', () => {
    expect(getCollaboratorRowOptions(baseCollab).some((option) => option.value === 'OWNER')).toBe(
      true
    );
  });

  it('offers a single revoke entry when nothing is inherited to shadow', () => {
    const options = getCollaboratorRowOptions(baseCollab);
    const revokeOptions = options.filter((o) => o.value === 'NO_ACCESS' || o.value === 'LEAVE');

    // One entry, not a "No access" and a "Remove" that do the same delete.
    expect(revokeOptions.map((o) => o.value)).toEqual(['NO_ACCESS']);
    expect(revokeOptions[0].isDestructive).toBe(true);
    expect(revokeOptions[0].dividerBefore).toBe(true);
  });

  it('offers no suffix on a direct row without an inherited source', () => {
    const options = getCollaboratorRowOptions({
      ...baseCollab,
      inherited: false,
      inheritedFromId: null,
      inheritedAccessLevel: null,
    });
    expect(options.every((o) => o.suffix === undefined)).toBe(true);
  });
});
