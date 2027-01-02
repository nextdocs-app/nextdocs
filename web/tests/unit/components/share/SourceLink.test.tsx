import { render, screen, fireEvent } from '@testing-library/react';
import { SourceLink, formatSourceLabel } from '@/components/share/SourceLink';

describe('formatSourceLabel', () => {
  it('formats a quoted title and falls back to the bare prefix when blank', () => {
    expect(formatSourceLabel('From', 'Parent Wiki')).toBe('From “Parent Wiki”');
    expect(formatSourceLabel('From', '  Parent Wiki  ')).toBe('From “Parent Wiki”');
    expect(formatSourceLabel('From', undefined)).toBe('From');
    expect(formatSourceLabel('From', '   ')).toBe('From');
  });
});

describe('SourceLink', () => {
  it('renders a button that stops propagation when clickable', () => {
    const parentClick = jest.fn();
    const onClick = jest.fn();

    render(
      <div onClick={parentClick}>
        <SourceLink onClick={onClick} title="Parent Wiki">
          From “Parent Wiki”
        </SourceLink>
      </div>
    );

    fireEvent.click(screen.getByRole('button', { name: 'From “Parent Wiki”' }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(parentClick).not.toHaveBeenCalled();
  });

  it('renders a plain span when no click handler is provided', () => {
    render(<SourceLink title="Parent Wiki">From “Parent Wiki”</SourceLink>);

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText('From “Parent Wiki”')).toHaveAttribute('title', 'Parent Wiki');
  });
});
