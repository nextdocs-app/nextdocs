'use client';

// Forked from @blocknote/react 0.59.0:
//   src/components/TableHandles/TableHandlesController.tsx
//
// Deliberate deltas:
// - Row/column handles are pinned to the table wrapper's visible edge so a
//   horizontally scrolled table cannot push them into the sidebar.
// - Column-handle visibility follows the wrapper's scroll position instead of
//   the stale rect captured when the extension state last changed, and its
//   anchor is clipped to the wrapper so a partially scrolled-out column keeps
//   its handle inside the gutter.
// - The cell handle is kept, but its menu contains only SplitButton so the
//   cell background/text-color menu cannot duplicate the toolbar picker.
//
// Upstream is MPL-2.0; keep this notice with the copied code.

import {
  type BlockSchema,
  type DefaultInlineContentSchema,
  type DefaultStyleSchema,
  getColspan,
  getNodeById,
  getRowspan,
  type InlineContentSchema,
  isTableCell,
  type StyleSchema,
  type TableCell,
} from '@blocknote/core';
import { TableHandlesExtension, TableReorderExtension } from '@blocknote/core/extensions';
import { autoUpdate, offset, type ReferenceElement, size } from '@floating-ui/react';
import {
  ExtendButton,
  type ExtendButtonProps,
  type FloatingUIOptions,
  GenericPopover,
  type GenericPopoverReference,
  PortalElementOverride,
  SplitButton,
  TableCellButton,
  type TableCellButtonProps,
  TableHandle,
  type TableHandleProps,
  useBlockNoteEditor,
  useComponentsContext,
  useEditorDOMElement,
  useExtensionState,
  useIsomorphicLayoutEffect,
} from '@blocknote/react';
import {
  type FC,
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';

const SplitOnlyCellMenu = () => {
  const Components = useComponentsContext()!;

  return (
    <Components.Generic.Menu.Dropdown className="bn-menu-dropdown bn-table-handle-menu">
      <SplitButton />
    </Components.Generic.Menu.Dropdown>
  );
};

function subscribeToNothing() {
  return () => {};
}

function useTableReorderState() {
  const editor = useBlockNoteEditor();
  const store = editor.getExtension(TableReorderExtension)?.store;
  function getSnapshot() {
    return store?.state;
  }
  return useSyncExternalStore(store?.subscribe ?? subscribeToNothing, getSnapshot, getSnapshot);
}

function tableHandleSide(direction: 'ltr' | 'rtl', edge: 'start' | 'end'): 'left' | 'right' {
  return (direction === 'ltr') === (edge === 'start') ? 'left' : 'right';
}

function useEditorDirection(): 'ltr' | 'rtl' {
  const element = useEditorDOMElement();
  const [direction, setDirection] = useState<'ltr' | 'rtl'>('ltr');
  useIsomorphicLayoutEffect(() => {
    setDirection(element && getComputedStyle(element).direction === 'rtl' ? 'rtl' : 'ltr');
  });
  return direction;
}

/** True while the cell still overlaps the visible table wrapper. */
export function isCellWithinWrapper(
  cellRect: Pick<DOMRect, 'left' | 'right'>,
  wrapperRect: Pick<DOMRect, 'left' | 'right'>
): boolean {
  return cellRect.right >= wrapperRect.left && cellRect.left <= wrapperRect.right;
}

/** Horizontal span of `rect` that still overlaps `wrapperRect`, clamped at zero. */
export function getVisibleHorizontalSpan(
  rect: Pick<DOMRect, 'left' | 'right'>,
  wrapperRect: Pick<DOMRect, 'left' | 'right'>
): { left: number; width: number } {
  const left = Math.max(rect.left, wrapperRect.left);
  const right = Math.min(rect.right, wrapperRect.right);

  return { left, width: Math.max(0, right - left) };
}

type TableReferences = {
  tableReference?: GenericPopoverReference;
  cellReference?: GenericPopoverReference;
  rowReference?: GenericPopoverReference;
  columnReference?: GenericPopoverReference;
  cellElement?: Element;
  wrapperElement?: HTMLElement;
};

type TableLikeContent<I extends InlineContentSchema, S extends StyleSchema> = {
  rows?: ReadonlyArray<{ cells?: ReadonlyArray<TableCell<I, S>> }>;
};

export const CustomTableHandlesController = <
  I extends InlineContentSchema = DefaultInlineContentSchema,
  S extends StyleSchema = DefaultStyleSchema,
>(props: {
  tableCellHandle?: FC<TableCellButtonProps>;
  tableHandle?: FC<TableHandleProps>;
  extendButton?: FC<ExtendButtonProps>;
  portalElement?: HTMLElement;
}) => {
  const editor = useBlockNoteEditor<BlockSchema, I, S>();
  const direction = useEditorDirection();

  const state = useExtensionState(TableHandlesExtension);
  const drag = useTableReorderState();
  const onlyHandle = drag?.axis ?? (state?.kind === 'menu' ? state.activeMenu : undefined);
  const resizeAxis = state?.kind === 'resize' ? state.axis : undefined;
  const blockId = drag?.blockId ?? state?.blockId;
  const cell = drag?.anchorCell ?? (state?.kind !== 'resize' ? state?.cell : undefined);
  const rowIndex = cell?.row;
  const colIndex = cell?.col;
  const doc = editor.transact((tr) => tr.doc);

  const references = useMemo<TableReferences>(() => {
    if (blockId === undefined) {
      return {};
    }

    const nodePosInfo = getNodeById(blockId, doc);
    if (!nodePosInfo) {
      return {};
    }

    const tableBeforePos = nodePosInfo.posBeforeNode + 1;
    const tableFrame = editor.prosemirrorView.nodeDOM(tableBeforePos);
    const tableElement =
      tableFrame instanceof Element
        ? tableFrame.querySelector(':scope > .tableWrapper > .tableWrapper-inner > table > tbody')
        : null;
    if (!tableElement) {
      return {};
    }

    const tableWrapper = tableElement.closest<HTMLElement>('.tableWrapper');
    const getWrapperRect = () =>
      tableWrapper ? tableWrapper.getBoundingClientRect() : tableElement.getBoundingClientRect();

    const result: TableReferences = {
      tableReference: {
        element: tableElement,
        getBoundingClientRect: () => {
          const tableRect = tableElement.getBoundingClientRect();
          const { left, width } = getVisibleHorizontalSpan(tableRect, getWrapperRect());

          return new DOMRect(left, tableRect.top, width, tableRect.height);
        },
      },
    };

    if (rowIndex === undefined || colIndex === undefined) {
      return result;
    }

    const rowBeforePos = doc.resolve(tableBeforePos + 1).posAtIndex(rowIndex);
    const cellBeforePos = doc.resolve(rowBeforePos + 1).posAtIndex(colIndex);

    const cellElement = editor.prosemirrorView.nodeDOM(cellBeforePos);
    if (!(cellElement instanceof Element)) {
      return {};
    }

    result.cellElement = cellElement;
    result.wrapperElement = tableWrapper ?? undefined;
    result.cellReference = { element: cellElement };

    result.rowReference = {
      element: tableElement,
      getBoundingClientRect: () => {
        const tableRect = tableElement.getBoundingClientRect();
        const currentCellRect = cellElement.getBoundingClientRect();
        // Pin the handle's horizontal span to the visible table wrapper so
        // horizontal scrolling never displaces it into the sidebar.
        const { left: pinnedLeft, width } = getVisibleHorizontalSpan(tableRect, getWrapperRect());

        return new DOMRect(
          pinnedLeft,
          drag?.axis === 'row' ? drag.mousePos - currentCellRect.height / 2 : currentCellRect.top,
          width,
          currentCellRect.height
        );
      },
    };

    result.columnReference = {
      element: tableElement,
      getBoundingClientRect: () => {
        const tableRect = tableElement.getBoundingClientRect();
        const currentCellRect = cellElement.getBoundingClientRect();

        // Dragging follows the pointer, not the cell, so leave it untouched.
        if (drag?.axis === 'column') {
          return new DOMRect(
            drag.mousePos - currentCellRect.width / 2,
            tableRect.top,
            currentCellRect.width,
            tableRect.height
          );
        }

        // Anchor on the part of the column that is actually scrolled into view,
        // so floating-ui centers the handle in the gutter instead of over the
        // sidebar when the cell is only partly visible.
        const { left, width } = getVisibleHorizontalSpan(currentCellRect, getWrapperRect());

        return new DOMRect(left, tableRect.top, width, tableRect.height);
      },
    };

    return result;
  }, [editor, doc, blockId, rowIndex, colIndex, drag]);

  // The extension state only changes when the pointer moves over the table.
  // Watch the wrapper instead so a horizontally scrolled-out cell hides its
  // column handle immediately. Unmounting TableHandle also triggers upstream's
  // useTableMenu cleanup to release an open column menu lock.
  const [visibility, setVisibility] = useState<{
    cellElement: Element;
    wrapper: HTMLElement;
    visible: boolean;
  } | null>(null);
  const isCellVisible =
    references.cellElement &&
    references.wrapperElement &&
    visibility?.cellElement === references.cellElement &&
    visibility?.wrapper === references.wrapperElement
      ? visibility.visible
      : true;
  useLayoutEffect(() => {
    const cellElement = references.cellElement;
    const wrapper = references.wrapperElement;

    if (!cellElement || !wrapper) {
      return;
    }

    const updateVisibility = () => {
      const visible = isCellWithinWrapper(
        cellElement.getBoundingClientRect(),
        wrapper.getBoundingClientRect()
      );
      setVisibility((prev) =>
        prev &&
        prev.cellElement === cellElement &&
        prev.wrapper === wrapper &&
        prev.visible === visible
          ? prev
          : { cellElement, wrapper, visible }
      );
    };

    updateVisibility();
    wrapper.addEventListener('scroll', updateVisibility, { passive: true });
    window.addEventListener('resize', updateVisibility);

    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(updateVisibility);
      observer.observe(wrapper);
      observer.observe(cellElement);
    }

    return () => {
      wrapper.removeEventListener('scroll', updateVisibility);
      window.removeEventListener('resize', updateVisibility);
      observer?.disconnect();
    };
  }, [references.cellElement, references.wrapperElement]);

  // Hides the table handles on ancestor scroll so they don't overflow
  // outside the editor's scroll container.
  const whileElementsMounted = useCallback(
    (reference: ReferenceElement, floating: HTMLElement) => {
      let initialized = false;
      return autoUpdate(
        reference,
        floating,
        () => {
          if (!initialized) {
            initialized = true;
            return;
          }
          editor.getExtension(TableHandlesExtension)?.dismissHandles();
        },
        {
          ancestorScroll: true,
          ancestorResize: false,
          elementResize: false,
          layoutShift: false,
        }
      );
    },
    [editor]
  );

  const tableBlock = blockId ? editor.getBlock(blockId) : undefined;
  const tableContent =
    tableBlock?.type === 'table' && tableBlock.content && typeof tableBlock.content === 'object'
      ? (tableBlock.content as TableLikeContent<I, S>)
      : undefined;
  const cellToSplit =
    rowIndex !== undefined && colIndex !== undefined
      ? tableContent?.rows?.[rowIndex]?.cells?.[colIndex]
      : undefined;
  const canSplitCell = Boolean(
    cellToSplit &&
    isTableCell(cellToSplit) &&
    editor.settings.tables.splitCells &&
    (getRowspan(cellToSplit) > 1 || getColspan(cellToSplit) > 1)
  );

  const showRow = !!cell && (!onlyHandle || onlyHandle === 'row');
  const showColumn =
    !!cell &&
    (isCellVisible || drag?.axis === 'column') &&
    (!onlyHandle || onlyHandle === 'column');
  const showCell = !!cell && canSplitCell && (!onlyHandle || onlyHandle === 'cell');
  const showRowEdge =
    !drag && (resizeAxis === 'row' || (state?.kind === 'hover' && state.edges.row));
  const showColumnEdge =
    !drag && (resizeAxis === 'column' || (state?.kind === 'hover' && state.edges.column));

  const floatingUIOptions = useMemo<
    | {
        rowTableHandle: FloatingUIOptions;
        columnTableHandle: FloatingUIOptions;
        tableCellHandle: FloatingUIOptions;
        extendRowsButton: FloatingUIOptions;
        extendColumnsButton: FloatingUIOptions;
      }
    | undefined
  >(
    () =>
      blockId !== undefined
        ? {
            rowTableHandle: {
              useFloatingOptions: {
                open: showRow,
                placement: tableHandleSide(direction, 'start'),
                middleware: [offset(-10)],
                whileElementsMounted,
              },
              focusManagerProps: {
                disabled: true,
              },
              elementProps: {
                style: {
                  zIndex: 10,
                },
              },
            },
            columnTableHandle: {
              useFloatingOptions: {
                open: showColumn,
                placement: 'top',
                middleware: [offset(-12)],
                whileElementsMounted,
              },
              focusManagerProps: {
                disabled: true,
              },
              elementProps: {
                style: {
                  zIndex: 10,
                },
              },
            },
            tableCellHandle: {
              useFloatingOptions: {
                open: showCell,
                placement: 'top-end',
                middleware: [offset({ mainAxis: -15, crossAxis: -1 })],
                whileElementsMounted,
              },
              focusManagerProps: {
                disabled: true,
              },
              elementProps: {
                style: {
                  zIndex: 10,
                },
              },
            },
            extendRowsButton: {
              useFloatingOptions: {
                open: showRowEdge,
                placement: 'bottom',
                whileElementsMounted,
                middleware: [
                  size({
                    apply({ rects, elements }) {
                      Object.assign(elements.floating.style, {
                        width: `${rects.reference.width}px`,
                      });
                    },
                  }),
                ],
              },
              focusManagerProps: {
                disabled: true,
              },
              elementProps: {
                style: {
                  zIndex: 10,
                },
              },
            },
            extendColumnsButton: {
              useFloatingOptions: {
                open: showColumnEdge,
                placement: tableHandleSide(direction, 'end'),
                whileElementsMounted,
                middleware: [
                  size({
                    apply({ rects, elements }) {
                      Object.assign(elements.floating.style, {
                        height: `${rects.reference.height}px`,
                      });
                    },
                  }),
                ],
              },
              focusManagerProps: {
                disabled: true,
              },
              elementProps: {
                style: {
                  zIndex: 10,
                },
              },
            },
          }
        : undefined,
    [
      direction,
      whileElementsMounted,
      blockId,
      showRow,
      showColumn,
      showCell,
      showRowEdge,
      showColumnEdge,
    ]
  );

  if (blockId === undefined || !editor.isEditable) {
    return null;
  }

  const TableHandleComponent = props.tableHandle || TableHandle;
  const ExtendButtonComponent = props.extendButton || ExtendButton;
  const TableCellHandleComponent = props.tableCellHandle || TableCellButton;

  return (
    <PortalElementOverride target={props.portalElement}>
      <GenericPopover reference={references?.rowReference} {...floatingUIOptions?.rowTableHandle}>
        {showRow && <TableHandleComponent orientation="row" />}
      </GenericPopover>
      <GenericPopover
        reference={references?.columnReference}
        {...floatingUIOptions?.columnTableHandle}
      >
        {showColumn && <TableHandleComponent orientation="column" />}
      </GenericPopover>
      <GenericPopover reference={references?.cellReference} {...floatingUIOptions?.tableCellHandle}>
        {showCell && <TableCellHandleComponent tableCellMenu={SplitOnlyCellMenu} />}
      </GenericPopover>
      <GenericPopover
        reference={references?.tableReference}
        {...floatingUIOptions?.extendRowsButton}
      >
        {showRowEdge && (
          <ExtendButtonComponent orientation="addOrRemoveRows" resizing={resizeAxis === 'row'} />
        )}
      </GenericPopover>
      <GenericPopover
        reference={references?.tableReference}
        {...floatingUIOptions?.extendColumnsButton}
      >
        {showColumnEdge && (
          <ExtendButtonComponent
            orientation="addOrRemoveColumns"
            resizing={resizeAxis === 'column'}
          />
        )}
      </GenericPopover>
    </PortalElementOverride>
  );
};
