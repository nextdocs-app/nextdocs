import {
  WorkspaceIconTile,
  workspaceIconTileStyle,
} from '@/components/workspace/WorkspaceIconTile';
import type { DocumentIcon } from '@/types/document.types';

export interface WorkspaceLockupProps {
  name: string;
  /** Workspace icon; falls back to a neutral placeholder tile. */
  workspaceIcon?: DocumentIcon | null;
}

/**
 * The workspace lockup at the top of the rail. Sized to the document toolbar's
 * row: a 23px mark and a 16px label, with the account row's 12px gap after the
 * mark.
 */
export function WorkspaceLockup({ name, workspaceIcon }: WorkspaceLockupProps) {
  const tile = workspaceIconTileStyle(workspaceIcon);

  return (
    <span className="flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden rounded-sm px-0.5">
      <span
        style={tile.style}
        className={`flex h-[23px] w-[23px] flex-shrink-0 items-center justify-center overflow-hidden rounded-[5px] ${tile.className}`}
        data-testid={workspaceIcon ? undefined : 'workspace-placeholder'}
      >
        <WorkspaceIconTile icon={workspaceIcon} size={23} />
      </span>
      <span
        className="relative top-[0.5px] min-w-0 flex-1 truncate whitespace-nowrap text-[16px] font-medium leading-normal"
        title={name}
      >
        {name}
      </span>
    </span>
  );
}
