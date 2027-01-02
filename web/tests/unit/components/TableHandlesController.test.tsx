import { act, render, screen } from '@testing-library/react';
import { getColspan, getNodeById, getRowspan } from '@blocknote/core';
import { useBlockNoteEditor, useExtensionState } from '@blocknote/react';
import {
  CustomTableHandlesController,
  getVisibleHorizontalSpan,
  isCellWithinWrapper,
} from '../../../components/editor/TableHandlesController';

const mockDismissHandles = jest.fn();
const mockGetBlock = jest.fn();
const mockNodeDOM = jest.fn();
let mockEditorEditable = true;
let mockReorderState:
  | {
      blockId: string;
      axis: 'row' | 'column';
      anchorCell: { row: number; col: number };
      mousePos: number;
    }
  | undefined;
const mockPopoverReferences: Record<string, { getBoundingClientRect?: () => DOMRect }> = {};

jest.mock('@blocknote/core', () => ({
  isTableCell: jest.fn((cell) => Boolean(cell && typeof cell === 'object')),
  getColspan: jest.fn(() => 1),
  getRowspan: jest.fn(() => 1),
  getNodeById: jest.fn(),
}));

jest.mock('@blocknote/core/extensions', () => ({
  TableHandlesExtension: { key: 'tableHandles' },
  TableReorderExtension: { key: 'tableReorder' },
}));

jest.mock('@blocknote/react', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const Container = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;

  return {
    useBlockNoteEditor: jest.fn(),
    useExtensionState: jest.fn(),
    useEditorDOMElement: jest.fn(() => null),
    useIsomorphicLayoutEffect: React.useLayoutEffect,
    useComponentsContext: jest.fn(() => ({
      Generic: { Menu: { Dropdown: Container } },
    })),
    PortalElementOverride: Container,
    GenericPopover: ({
      children,
      reference,
      useFloatingOptions,
    }: {
      children?: React.ReactNode;
      reference?: { getBoundingClientRect?: () => DOMRect };
      useFloatingOptions?: { placement?: string };
    }) => {
      if (reference && useFloatingOptions?.placement) {
        mockPopoverReferences[useFloatingOptions.placement] = reference;
      }
      return <div>{children}</div>;
    },
    TableHandle: ({ orientation }: { orientation?: string }) => (
      <div data-testid={`table-handle-${orientation}`} />
    ),
    ExtendButton: ({ orientation }: { orientation?: string }) => (
      <div data-testid={`extend-button-${orientation}`} />
    ),
    TableCellButton: ({ tableCellMenu: Menu }: { tableCellMenu?: React.FC }) => (
      <div data-testid="table-cell-handle">{Menu ? <Menu /> : null}</div>
    ),
    SplitButton: () => <button data-testid="split-cell">Split cell</button>,
  };
});

function createTableDom() {
  const tableFrame = document.createElement('div');
  const wrapper = document.createElement('div');
  wrapper.className = 'tableWrapper';
  const wrapperInner = document.createElement('div');
  wrapperInner.className = 'tableWrapper-inner';
  const table = document.createElement('table');
  const tbody = document.createElement('tbody');
  const tr = document.createElement('tr');
  const cell = document.createElement('td');

  tr.append(cell);
  tbody.append(tr);
  table.append(tbody);
  wrapperInner.append(table);
  wrapper.append(wrapperInner);
  tableFrame.append(wrapper);

  return { tableFrame, wrapper, tbody, cell };
}

describe('CustomTableHandlesController', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    for (const key of Object.keys(mockPopoverReferences)) {
      delete mockPopoverReferences[key];
    }
    mockEditorEditable = true;
    mockReorderState = undefined;
    (getColspan as jest.Mock).mockReturnValue(1);
    (getRowspan as jest.Mock).mockReturnValue(1);
    (getNodeById as jest.Mock).mockReturnValue({ posBeforeNode: 0 });
    mockGetBlock.mockReturnValue({
      id: 'table-1',
      type: 'table',
      content: {
        rows: [{ cells: [{ type: 'tableCell', props: {}, content: [] }] }],
      },
    });
    const { tableFrame, cell } = createTableDom();
    mockNodeDOM.mockReset().mockImplementation((pos: number) => (pos === 1 ? tableFrame : cell));

    (useBlockNoteEditor as jest.Mock).mockReturnValue({
      isEditable: mockEditorEditable,
      settings: { tables: { splitCells: true } },
      transact: (fn: (tr: { doc: { resolve: () => { posAtIndex: () => number } } }) => unknown) =>
        fn({ doc: { resolve: () => ({ posAtIndex: () => 2 }) } }),
      getBlock: mockGetBlock,
      prosemirrorView: { nodeDOM: mockNodeDOM },
      getExtension: (ext: { key?: string }) =>
        ext.key === 'tableReorder'
          ? { store: { subscribe: () => () => {}, state: mockReorderState } }
          : { dismissHandles: mockDismissHandles },
    });
  });

  it('renders nothing while no table is hovered', () => {
    (useExtensionState as jest.Mock).mockReturnValue(undefined);

    const { container } = render(<CustomTableHandlesController />);

    expect(container.innerHTML).toBe('');
  });

  it('renders nothing when the editor is read-only', () => {
    (useBlockNoteEditor as jest.Mock).mockReturnValue({
      isEditable: false,
      settings: { tables: { splitCells: true } },
      transact: (fn: (tr: { doc: { resolve: () => { posAtIndex: () => number } } }) => unknown) =>
        fn({ doc: { resolve: () => ({ posAtIndex: () => 2 }) } }),
      getBlock: mockGetBlock,
      prosemirrorView: { nodeDOM: mockNodeDOM },
      getExtension: () => ({
        store: { subscribe: () => () => {}, state: undefined },
        dismissHandles: mockDismissHandles,
      }),
    });
    (useExtensionState as jest.Mock).mockReturnValue({
      kind: 'hover',
      blockId: 'table-1',
      cell: { row: 0, col: 0 },
      edges: { row: false, column: false },
    });

    const { container } = render(<CustomTableHandlesController />);

    expect(container.innerHTML).toBe('');
  });

  it('renders the split-only cell handle for a merged cell', () => {
    (getRowspan as jest.Mock).mockReturnValue(2);
    (useExtensionState as jest.Mock).mockReturnValue({
      kind: 'hover',
      blockId: 'table-1',
      cell: { row: 0, col: 0 },
      edges: { row: false, column: false },
    });

    render(<CustomTableHandlesController />);

    expect(screen.getByTestId('table-handle-row')).toBeDefined();
    expect(screen.getByTestId('table-handle-column')).toBeDefined();
    expect(screen.getByTestId('table-cell-handle')).toBeDefined();
    expect(screen.getByTestId('split-cell')).toBeDefined();
  });

  it('does not render the cell handle for an unmerged cell', () => {
    (useExtensionState as jest.Mock).mockReturnValue({
      kind: 'hover',
      blockId: 'table-1',
      cell: { row: 0, col: 0 },
      edges: { row: false, column: false },
    });

    render(<CustomTableHandlesController />);

    expect(screen.queryByTestId('table-cell-handle')).toBeNull();
  });

  it('keeps the cell handle visible only while it overlaps the wrapper', () => {
    expect(isCellWithinWrapper({ left: 0, right: 10 }, { left: 5, right: 20 })).toBe(true);
    expect(isCellWithinWrapper({ left: 0, right: 4 }, { left: 5, right: 20 })).toBe(false);
    expect(isCellWithinWrapper({ left: 25, right: 30 }, { left: 5, right: 20 })).toBe(false);
  });

  it('clips the column anchor to the visible wrapper', () => {
    expect(getVisibleHorizontalSpan({ left: 40, right: 120 }, { left: 60, right: 200 })).toEqual({
      left: 60,
      width: 60,
    });
    expect(getVisibleHorizontalSpan({ left: 10, right: 40 }, { left: 60, right: 200 })).toEqual({
      left: 60,
      width: 0,
    });
    expect(getVisibleHorizontalSpan({ left: 150, right: 260 }, { left: 60, right: 200 })).toEqual({
      left: 150,
      width: 50,
    });
  });

  it('pins row and column references to the visible table wrapper', () => {
    const { tableFrame, wrapper, tbody, cell } = createTableDom();
    document.body.append(tableFrame);
    const rect = (left: number, right: number) =>
      ({ left, right, top: 10, bottom: 30, width: right - left, height: 20 }) as DOMRect;
    wrapper.getBoundingClientRect = () => rect(60, 200);
    tbody.getBoundingClientRect = () => rect(20, 260);
    cell.getBoundingClientRect = () => rect(40, 100);
    mockNodeDOM.mockImplementation((pos: number) => (pos === 1 ? tableFrame : cell));
    (useExtensionState as jest.Mock).mockReturnValue({
      kind: 'hover',
      blockId: 'table-1',
      cell: { row: 0, col: 0 },
      edges: { row: false, column: false },
    });

    render(<CustomTableHandlesController />);

    const rowRect = mockPopoverReferences.left.getBoundingClientRect?.();
    const colRect = mockPopoverReferences.top.getBoundingClientRect?.();
    expect(rowRect?.left).toBe(60);
    expect(rowRect?.width).toBe(140);
    expect(colRect?.left).toBe(60);
    expect(colRect?.width).toBe(40);

    tableFrame.remove();
  });

  it('hides only the column handle when the row menu is active', () => {
    (useExtensionState as jest.Mock).mockReturnValue({
      kind: 'menu',
      blockId: 'table-1',
      cell: { row: 0, col: 0 },
      activeMenu: 'row',
      session: Symbol('row'),
    });

    render(<CustomTableHandlesController />);

    expect(screen.getByTestId('table-handle-row')).toBeDefined();
    expect(screen.queryByTestId('table-handle-column')).toBeNull();
  });

  it('unmounts the column handle once the cell scrolls out of the wrapper', () => {
    const { tableFrame, wrapper, tbody, cell } = createTableDom();
    document.body.append(tableFrame);

    let cellLeft = 80;
    const rect = (left: number, right: number) =>
      ({ left, right, top: 0, bottom: 20, width: right - left, height: 20 }) as DOMRect;
    cell.getBoundingClientRect = () => rect(cellLeft, cellLeft + 40);
    tbody.getBoundingClientRect = () => rect(60, 200);
    wrapper.getBoundingClientRect = () => rect(60, 200);

    mockNodeDOM.mockImplementation((pos: number) => (pos === 1 ? tableFrame : cell));
    (useExtensionState as jest.Mock).mockReturnValue({
      kind: 'menu',
      blockId: 'table-1',
      cell: { row: 0, col: 0 },
      activeMenu: 'column',
      session: Symbol('column'),
    });

    render(<CustomTableHandlesController />);

    expect(screen.getByTestId('table-handle-column')).toBeDefined();
    expect(screen.queryByTestId('table-handle-row')).toBeNull();

    // Scroll while visibility is unchanged so the state updater keeps prev.
    act(() => {
      wrapper.dispatchEvent(new Event('scroll'));
    });
    expect(screen.getByTestId('table-handle-column')).toBeDefined();

    cellLeft = -100;
    act(() => {
      wrapper.dispatchEvent(new Event('scroll'));
    });

    expect(screen.queryByTestId('table-handle-column')).toBeNull();

    tableFrame.remove();
  });

  it('keeps the column handle mounted while dragging a column out of the wrapper', () => {
    const { tableFrame, wrapper, tbody, cell } = createTableDom();
    document.body.append(tableFrame);

    const rect = (left: number, right: number) =>
      ({ left, right, top: 0, bottom: 20, width: right - left, height: 20 }) as DOMRect;
    cell.getBoundingClientRect = () => rect(-100, -60);
    tbody.getBoundingClientRect = () => rect(60, 200);
    wrapper.getBoundingClientRect = () => rect(60, 200);

    mockReorderState = {
      blockId: 'table-1',
      axis: 'column',
      anchorCell: { row: 0, col: 0 },
      mousePos: 120,
    };
    mockNodeDOM.mockImplementation((pos: number) => (pos === 1 ? tableFrame : cell));
    (useExtensionState as jest.Mock).mockReturnValue({
      kind: 'hover',
      blockId: 'table-1',
      cell: { row: 0, col: 0 },
      edges: { row: false, column: false },
    });

    render(<CustomTableHandlesController />);

    expect(screen.getByTestId('table-handle-column')).toBeDefined();
    expect(screen.queryByTestId('table-handle-row')).toBeNull();

    tableFrame.remove();
  });

  it('treats a newly hovered cell as visible after another cell scrolled out', () => {
    const { tableFrame, wrapper, tbody, cell } = createTableDom();
    const secondCell = document.createElement('td');
    tableFrame.querySelector('tr')!.append(secondCell);
    document.body.append(tableFrame);

    const rect = (left: number, right: number) =>
      ({ left, right, top: 0, bottom: 20, width: right - left, height: 20 }) as DOMRect;
    cell.getBoundingClientRect = () => rect(-100, -60);
    secondCell.getBoundingClientRect = () => rect(80, 120);
    tbody.getBoundingClientRect = () => rect(60, 200);
    wrapper.getBoundingClientRect = () => rect(60, 200);

    let activeCell: Element = cell;
    mockNodeDOM.mockImplementation((pos: number) => (pos === 1 ? tableFrame : activeCell));
    (useExtensionState as jest.Mock).mockReturnValue({
      kind: 'hover',
      blockId: 'table-1',
      cell: { row: 0, col: 0 },
      edges: { row: false, column: false },
    });

    const { rerender } = render(<CustomTableHandlesController />);
    expect(screen.queryByTestId('table-handle-column')).toBeNull();

    activeCell = secondCell;
    (useExtensionState as jest.Mock).mockReturnValue({
      kind: 'hover',
      blockId: 'table-1',
      cell: { row: 0, col: 1 },
      edges: { row: false, column: false },
    });

    rerender(<CustomTableHandlesController />);
    expect(screen.getByTestId('table-handle-column')).toBeDefined();

    tableFrame.remove();
  });
});
