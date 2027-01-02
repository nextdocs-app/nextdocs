'use client';

import type { ReactNode } from 'react';
import {
  AddBlockButton,
  DragHandleButton,
  type SideMenuProps,
  useBlockNoteEditor,
  useEditorState,
  useExtensionState,
} from '@blocknote/react';
import { SideMenuExtension } from '@blocknote/core/extensions';

export const SIDE_MENU_FLOATING_OPTIONS = {
  useFloatingOptions: {
    middleware: [],
  },
};

export function CustomSideMenu(props: SideMenuProps & { children?: ReactNode }) {
  const editor = useBlockNoteEditor();
  const blockId = useExtensionState(SideMenuExtension, {
    selector: (state) => state?.blockId,
  });
  // SideMenuExtension skips state updates while the hovered blockId stays the same,
  // so subscribe to editor changes to keep type/level alignment attributes fresh.
  const blockMeta = useEditorState({
    editor,
    on: 'change',
    selector: () => {
      const block = blockId ? editor.getBlock(blockId) : undefined;
      if (!block) {
        return undefined;
      }
      const level =
        block.props && 'level' in block.props ? (block.props.level as number) : undefined;
      return { type: block.type, level };
    },
  });

  return (
    <div className="bn-side-menu" data-block-type={blockMeta?.type} data-level={blockMeta?.level}>
      {props.children || (
        <>
          <AddBlockButton />
          <DragHandleButton dragHandleMenu={props.dragHandleMenu} />
        </>
      )}
    </div>
  );
}
