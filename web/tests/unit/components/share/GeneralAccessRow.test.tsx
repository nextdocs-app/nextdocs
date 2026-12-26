import { render, screen, fireEvent } from '@testing-library/react';
import { GeneralAccessRow } from '@/components/share/GeneralAccessRow';

describe('GeneralAccessRow', () => {
  it('is non-interactive when no mode trigger ref is supplied', () => {
    const { container } = render(
      <GeneralAccessRow
        active={false}
        icon={<span>icon</span>}
        modeControl={<button type="button">Mode</button>}
        footer="footer"
      />
    );

    const row = container.firstElementChild as HTMLElement;
    expect(row).not.toHaveClass('cursor-pointer');
    fireEvent.click(screen.getByText('footer'));
    expect(row).not.toHaveClass('hover:bg-sidebar-accent/40');
  });

  it('clicks the mode trigger from the row surface but not from the level column', () => {
    const click = jest.fn();
    const modeTriggerRef = { current: { click } as unknown as HTMLButtonElement };

    render(
      <GeneralAccessRow
        active
        icon={<span>icon</span>}
        modeControl={<span>Mode</span>}
        levelControl={<button type="button">Level</button>}
        footer="footer"
        modeTriggerRef={modeTriggerRef}
      />
    );

    fireEvent.click(screen.getByText('footer'));
    expect(click).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Level' }));
    expect(click).toHaveBeenCalledTimes(1);
  });
});
