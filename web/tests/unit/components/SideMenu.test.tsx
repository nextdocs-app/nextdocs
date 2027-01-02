import React from 'react';
import { act, render } from '@testing-library/react';
import { CustomSideMenu, SIDE_MENU_FLOATING_OPTIONS } from '@/components/editor/SideMenu';
import { useBlockNoteEditor, useEditorState, useExtensionState } from '@blocknote/react';

jest.mock('@blocknote/react', () => ({
  useBlockNoteEditor: jest.fn(),
  useEditorState: jest.fn(),
  useExtensionState: jest.fn(),
  AddBlockButton: () => <button data-testid="add-block-button">Add</button>,
  DragHandleButton: () => <button data-testid="drag-handle-button">Drag</button>,
}));

jest.mock('@blocknote/core/extensions', () => ({
  SideMenuExtension: {},
}));

describe('CustomSideMenu', () => {
  const mockUseBlockNoteEditor = useBlockNoteEditor as jest.Mock;
  const mockUseEditorState = useEditorState as jest.Mock;
  const mockUseExtensionState = useExtensionState as jest.Mock;
  let mockGetBlock: jest.Mock;
  let editorChangeListeners: Set<() => void>;

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetBlock = jest.fn();
    editorChangeListeners = new Set();
    mockUseBlockNoteEditor.mockReturnValue({ getBlock: mockGetBlock });
    mockUseEditorState.mockImplementation(({ on, selector }) => {
      const [, setTick] = React.useState(0);
      React.useEffect(() => {
        if (on !== 'change') return;
        const listener = () => setTick((t) => t + 1);
        editorChangeListeners.add(listener);
        return () => {
          editorChangeListeners.delete(listener);
        };
      }, [on]);
      return selector({ editor: { getBlock: mockGetBlock }, transactionNumber: 0 });
    });
  });

  function mockActiveBlock(block: { id: string; type: string; props: Record<string, unknown> }) {
    mockGetBlock.mockImplementation((id: string) => (id === block.id ? block : undefined));
    mockUseExtensionState.mockImplementation((_ext, options) => {
      const state = { blockId: block.id };
      return options?.selector ? options.selector(state) : state;
    });
  }

  it('renders heading attributes with data-block-type and data-level', () => {
    mockActiveBlock({ id: 'heading-1', type: 'heading', props: { level: 1 } });

    const { container } = render(<CustomSideMenu />);
    const menu = container.querySelector('.bn-side-menu');

    expect(menu).not.toBeNull();
    expect(menu).toHaveAttribute('data-block-type', 'heading');
    expect(menu).toHaveAttribute('data-level', '1');
    expect(container.querySelector('[data-testid="add-block-button"]')).toBeInTheDocument();
    expect(container.querySelector('[data-testid="drag-handle-button"]')).toBeInTheDocument();
  });

  it('renders paragraph attributes without data-level', () => {
    mockActiveBlock({ id: 'p-1', type: 'paragraph', props: {} });

    const { container } = render(<CustomSideMenu />);
    const menu = container.querySelector('.bn-side-menu');

    expect(menu).not.toBeNull();
    expect(menu).toHaveAttribute('data-block-type', 'paragraph');
    expect(menu).not.toHaveAttribute('data-level');
  });

  it('renders codeBlock, checkListItem, and table block types', () => {
    const types = ['codeBlock', 'checkListItem', 'table', 'divider', 'alert'];

    for (const type of types) {
      mockActiveBlock({ id: `${type}-1`, type, props: {} });

      const { container } = render(<CustomSideMenu />);
      const menu = container.querySelector('.bn-side-menu');

      expect(menu).toHaveAttribute('data-block-type', type);
    }
  });

  it('renders children when provided instead of default buttons', () => {
    mockActiveBlock({ id: 'p-1', type: 'paragraph', props: {} });

    const { getByTestId, queryByTestId } = render(
      <CustomSideMenu>
        <span data-testid="custom-child">Custom</span>
      </CustomSideMenu>
    );

    expect(getByTestId('custom-child')).toBeInTheDocument();
    expect(queryByTestId('add-block-button')).not.toBeInTheDocument();
    expect(queryByTestId('drag-handle-button')).not.toBeInTheDocument();
  });

  it('provides SIDE_MENU_FLOATING_OPTIONS with cleared middleware', () => {
    expect(SIDE_MENU_FLOATING_OPTIONS.useFloatingOptions.middleware).toEqual([]);
  });

  it('updates data-block-type and data-level when the active block changes without changing blockId', () => {
    let activeBlock: { id: string; type: string; props: Record<string, unknown> } = {
      id: 'b-1',
      type: 'paragraph',
      props: {},
    };
    mockGetBlock.mockImplementation((id: string) => (id === 'b-1' ? activeBlock : undefined));
    mockUseExtensionState.mockImplementation((_ext, options) => {
      const state = { blockId: 'b-1' };
      return options?.selector ? options.selector(state) : state;
    });

    const { container } = render(<CustomSideMenu />);
    const menu = container.querySelector('.bn-side-menu');
    expect(menu).toHaveAttribute('data-block-type', 'paragraph');
    expect(menu).not.toHaveAttribute('data-level');

    activeBlock = { id: 'b-1', type: 'heading', props: { level: 1 } };
    act(() => {
      editorChangeListeners.forEach((listener) => listener());
    });
    expect(menu).toHaveAttribute('data-block-type', 'heading');
    expect(menu).toHaveAttribute('data-level', '1');

    activeBlock = { id: 'b-1', type: 'heading', props: { level: 3 } };
    act(() => {
      editorChangeListeners.forEach((listener) => listener());
    });
    expect(menu).toHaveAttribute('data-block-type', 'heading');
    expect(menu).toHaveAttribute('data-level', '3');
  });

  it('omits block attributes when no active block can be resolved', () => {
    mockGetBlock.mockReturnValue(undefined);
    mockUseExtensionState.mockImplementation((_ext, options) => {
      const state = { blockId: 'missing-id' };
      return options?.selector ? options.selector(state) : state;
    });

    const { container, rerender } = render(<CustomSideMenu />);
    const menu = container.querySelector('.bn-side-menu');
    expect(menu).not.toHaveAttribute('data-block-type');
    expect(menu).not.toHaveAttribute('data-level');

    mockUseExtensionState.mockImplementation((_ext, options) => {
      const state = { blockId: undefined };
      return options?.selector ? options.selector(state) : state;
    });
    rerender(<CustomSideMenu />);
    expect(menu).not.toHaveAttribute('data-block-type');
    expect(menu).not.toHaveAttribute('data-level');
  });
});
