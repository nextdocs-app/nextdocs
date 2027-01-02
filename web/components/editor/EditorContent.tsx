'use client';

import {
  BlockNoteSchema,
  combineByGroup,
  createCodeBlockSpec,
  type User as CommentUser,
} from '@blocknote/core';
import { CommentsExtension } from '@blocknote/core/comments';
import { filterSuggestionItems } from '@blocknote/core/extensions';
import {
  createYHubVersionStorage,
  YVersioningExtension,
  withCollaboration,
} from '@blocknote/core/y';
import { en } from '@blocknote/core/locales';
import {
  BasicTextStyleButton,
  BlockTypeSelect,
  blockTypeSelectItems,
  ColorStyleButton,
  CreateLinkButton,
  FileCaptionButton,
  FileDeleteButton,
  FileDownloadButton,
  FileRenameButton,
  FileReplaceButton,
  FormattingToolbar,
  FormattingToolbarController,
  getDefaultReactSlashMenuItems,
  NestBlockButton,
  RenderInPortalElement,
  SideMenuController,
  SuggestionMenuController,
  TableCellMergeButton,
  TextAlignButton,
  UnnestBlockButton,
  useCreateBlockNote,
} from '@blocknote/react';
import {
  AddCommentButton,
  FloatingComposerController,
  FloatingThreadController,
} from '@blocknote/react/comments';
import { ShadCNDefaultComponents, type ShadCNComponents } from '@blocknote/shadcn';
import { VersioningSidebar } from '@blocknote/react/versioning';
import '@blocknote/shadcn/style.css';
import {
  getMultiColumnSlashMenuItems,
  locales as multiColumnLocales,
  multiColumnDropCursor as baseMultiColumnDropCursor,
  withMultiColumn,
} from '@blocknote/xl-multi-column';
import {
  createReactInlineMathSpec,
  createReactMathBlockSpec,
  getMathBlockTypeSelectItems,
  getMathSlashMenuItems,
  locales as mathLocales,
} from '@blocknote/math-block';
import {
  createReactDiagramBlockSpec,
  getDiagramBlockTypeSelectItems,
  getDiagramSlashMenuItems,
  locales as diagramLocales,
} from '@blocknote/diagram-block';
import 'katex/dist/katex.min.css';
import '@blocknote/math-block/style.css';
import { codeBlockOptions } from '@blocknote/code-block';
import { syntaxHighlighter } from './codeBlockHighlighter';
import { MobileDraggableBlocksExtension } from './mobileDraggableBlocks';
import { CustomSideMenu, SIDE_MENU_FLOATING_OPTIONS } from './SideMenu';
import { CustomTableHandlesController } from './TableHandlesController';
import { MobileFormattingToolbarController } from './MobileFormattingToolbar';
import { MobileAddBlockButton } from './MobileAddBlockButton';
import { MobileDeleteBlockButton } from './MobileDeleteBlockButton';
import { createAlert, getAlertBlockTypeSelectItem, getAlertSlashMenuItem } from './alert';
import { VersionHistoryToolbarActions, VersionSnapshotMenu } from './VersionHistoryRail';
import { isValidElement, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CommentsSidebar, type CommentThreadStats } from '@/components/comments/CommentsSidebar';
import { useTheme } from '@/hooks/useTheme.hook';
import { useAppDispatch } from '@/stores/hooks';
import { addToast } from '@/stores/toasts/toasts.slice';
import { useIsTouchInput } from '@/hooks/useMediaQuery.hook';
import { useDocumentToolbarInset } from '@/hooks/useDocumentToolbarInset.hook';
import { getRealtimeUrl } from '@/lib/api-url.util';
import { getAvatarBackground } from '@/lib/avatar.util';
import { buildYHubApiBaseUrl, YHUB_ORG } from '@/lib/version-history.util';
import { documentService } from '@/services/document.service';
import type { DocumentAccessLevel } from '@/services/document.service';
import type { AuthUser } from '@/types/auth.types';
import type { CommentsFilter, CommentsSort } from '@/components/comments/CommentProvider';
import type { DocumentMeta } from '@/types/document.types';
import type * as Y from '@y/y';
import type { WebsocketProvider } from '@y/websocket';
import type { Awareness } from '@y/protocols/awareness';
import {
  COMMENT_USER_CACHE_TTL_MS,
  commentAvatarUrl,
  createCommentThreadFloatingOptions,
} from './comment.utils';
import { CommentThreadStore, CommentThreadStoreAuth } from '@/lib/comment-thread.store';
import { useAttachmentHandlers } from './useAttachmentHandlers';
import { DocumentPageHeader } from '@/components/page/DocumentPageHeader';
import { useNetworkStatus } from '@/hooks/useNetworkStatus.hook';
import type { DocumentCover, DocumentIcon } from '@/types/document.types';
import { BlockNoteViewWithMentions } from './mentions/BlockNoteViewWithMentions';
import type { MentionConfig } from './mentions/MentionConfigContext';
import { UserMention } from './mentions/UserMention';
import { commentEditorSchema } from './mentions/comment-schema';
import { MentionSuggestionMenu } from './mentions/MentionSuggestionMenu';
import { createMentionMenuItems } from './mentions/mention-menu';

type CodeLanguageInfo = {
  name: string;
  aliases?: string[];
};

// Languages missing from `@blocknote/code-block`'s bundled list that users
// already have in documents (e.g. via ```http) or commonly type. Without an
// entry here, BlockNote 0.54's language dropdown throws
// `Language <x> is not supported` and crashes the whole editor (upstream
// TypeCellOS/BlockNote#3005; 0.51.x rendered these as plain text instead).
// Kept in sync with the grammars in codeBlockHighlighter.ts so these
// languages highlight instead of falling back to plain text.
const EXTRA_CODE_LANGUAGES: Record<string, CodeLanguageInfo> = {
  http: { name: 'HTTP', aliases: ['http'] },
  go: { name: 'Go', aliases: ['go', 'golang'] },
  dockerfile: { name: 'Dockerfile', aliases: ['dockerfile'] },
  docker: { name: 'Docker', aliases: ['docker', 'docker-compose', 'compose'] },
  diff: { name: 'Diff', aliases: ['diff', 'patch'] },
  toml: { name: 'TOML', aliases: ['toml'] },
  ini: {
    name: 'INI',
    aliases: ['ini', 'properties', 'prop', 'cfg', 'conf', 'config', 'env', 'dotenv'],
  },
  nginx: { name: 'Nginx', aliases: ['nginx', 'nginx-conf'] },
  apache: { name: 'Apache', aliases: ['apache', 'apacheconf', 'htaccess'] },
  powershell: { name: 'PowerShell', aliases: ['powershell', 'ps1', 'psm1', 'psd1'] },
  dart: { name: 'Dart', aliases: ['dart'] },
  proto: { name: 'Protocol Buffers', aliases: ['proto', 'protobuf'] },
  bat: { name: 'Batch', aliases: ['bat', 'batch', 'cmd'] },
  elixir: { name: 'Elixir', aliases: ['elixir', 'ex', 'exs'] },
  clojure: { name: 'Clojure', aliases: ['clojure', 'clj', 'cljs', 'cljc'] },
  groovy: { name: 'Groovy', aliases: ['groovy', 'gvy', 'gradle'] },
  perl: { name: 'Perl', aliases: ['perl', 'pl', 'pm'] },
  solidity: { name: 'Solidity', aliases: ['solidity', 'sol'] },
  vim: { name: 'Vim', aliases: ['vim', 'viml', 'vimscript'] },
  matlab: { name: 'MATLAB', aliases: ['matlab', 'octave'] },
};

// Wraps the supported-languages map so BlockNote never throws on an unknown
// language (including "" from a bare ``` + Enter). Any string reports as
// supported, so such blocks fall back to plain text instead of crashing —
// restoring the tolerant 0.51.x behavior. Enumeration (dropdown options,
// alias resolution) only sees the real entries, so the picker is unchanged
// apart from EXTRA_CODE_LANGUAGES above.
export function createTolerantSupportedLanguages(
  base: Record<string, CodeLanguageInfo>
): Record<string, CodeLanguageInfo> {
  const target: Record<string, CodeLanguageInfo> = { ...base, ...EXTRA_CODE_LANGUAGES };
  const fallbackFor = (p: string): CodeLanguageInfo => ({
    name: p || 'Plain Text',
    aliases: [],
  });
  return new Proxy(target, {
    has: (t, p) => (typeof p === 'string' ? true : p in t),
    get: (t, p, receiver) => {
      if (typeof p === 'string' && !(p in t)) {
        return fallbackFor(p);
      }
      return Reflect.get(t, p, receiver);
    },
    getOwnPropertyDescriptor: (t, p) => {
      if (typeof p === 'string' && !(p in t)) {
        // configurable:true satisfies Proxy invariants; enumerable:false keeps
        // Object.keys/entries limited to real entries (dropdown unchanged).
        return {
          configurable: true,
          enumerable: false,
          value: fallbackFor(p),
          writable: false,
        };
      }
      return Reflect.getOwnPropertyDescriptor(t, p);
    },
  });
}

const extendedCodeBlockOptions = {
  ...codeBlockOptions,
  supportedLanguages: createTolerantSupportedLanguages(codeBlockOptions.supportedLanguages),
};

const editorSchema = withMultiColumn(
  BlockNoteSchema.create().extend({
    blockSpecs: {
      alert: createAlert(),
      codeBlock: createCodeBlockSpec(extendedCodeBlockOptions),
      mathBlock: createReactMathBlockSpec(),
      diagram: createReactDiagramBlockSpec(),
    },
    inlineContentSpecs: {
      math: createReactInlineMathSpec(),
      mention: UserMention,
    },
  })
);

export function resolveNativeButton(target: unknown, explicitNativeButton?: boolean): boolean {
  if (explicitNativeButton !== undefined) {
    return explicitNativeButton;
  }
  if (isValidElement(target)) {
    if (typeof target.type === 'string') {
      return target.type.toLowerCase() === 'button';
    }
  }
  return true;
}

// BlockNote 0.55 dropped `null` as a portal target (it used to mean
// `document.body`), so the CSS selector keeps floating UI portalled to the
// body, clear of the editor's stacking context and fixed panels like the
// comments sidebar. Table handles are rendered by CustomTableHandlesController,
// which uses the editor container's ambient portal element.
const DEFAULT_PORTAL_ELEMENTS = { default: 'body' } as const;

export const customShadCNComponents: Partial<ShadCNComponents> = {
  DropdownMenu: {
    ...ShadCNDefaultComponents.DropdownMenu,
    DropdownMenuTrigger: ({
      nativeButton: explicitNativeButton,
      ...props
    }: React.ComponentProps<typeof ShadCNDefaultComponents.DropdownMenu.DropdownMenuTrigger>) => {
      const nativeButton = resolveNativeButton(props.render, explicitNativeButton);
      return (
        <ShadCNDefaultComponents.DropdownMenu.DropdownMenuTrigger
          nativeButton={nativeButton}
          {...props}
        />
      );
    },
    DropdownMenuContent: ({
      container,
      ...props
    }: React.ComponentProps<typeof ShadCNDefaultComponents.DropdownMenu.DropdownMenuContent>) => {
      // Respect BlockNote's portal element (a themed `.bn-root` child of the
      // body created by `PortalElementOverride` and registered with
      // `editor.registerPortalElement`, so focus inside still counts as within
      // the editor). Forcing `document.body` here drops that registration, so
      // focusing the popup blurs the editor and the formatting toolbar that
      // opened it unmounts. Fall back to the body only before the editor has
      // mounted (container is null) or during SSR.
      const portalContainer =
        container ?? (typeof document !== 'undefined' ? document.body : container);
      // BlockNote 0.59 started forwarding Menu.Root's `position` prop to Base UI.
      // That moved the drag-handle menu to the left of `::` and the table-handle /
      // cell menus to the right-center of their handles instead of opening below
      // the handle as 0.57 did when `Menu` ignored `position`.
      const placementProps =
        typeof props.className === 'string' &&
        (props.className.includes('bn-drag-handle-menu') ||
          props.className.includes('bn-table-handle-menu'))
          ? { side: undefined, align: undefined }
          : {};
      return (
        <ShadCNDefaultComponents.DropdownMenu.DropdownMenuContent
          container={portalContainer}
          {...props}
          {...placementProps}
        />
      );
    },
    DropdownMenuSubContent: ({
      ...props
    }: React.ComponentProps<
      typeof ShadCNDefaultComponents.DropdownMenu.DropdownMenuSubContent
    >) => {
      // BlockNote 0.59 forwards `align="center"` for `position="right"` on the
      // Colors submenu, which stacks on top of our centering margin-top in
      // editor-menus.css and pushes the submenu above the viewport. Restore
      // 0.57's `align="start"` default so the submenu stays anchored beside Colors.
      const placementProps =
        typeof props.className === 'string' && props.className.includes('bn-color-picker-dropdown')
          ? { align: 'start' as const }
          : {};
      return (
        <ShadCNDefaultComponents.DropdownMenu.DropdownMenuSubContent
          {...props}
          {...placementProps}
        />
      );
    },
  },
  Popover: {
    ...ShadCNDefaultComponents.Popover,
    PopoverTrigger: ({
      nativeButton: explicitNativeButton,
      ...props
    }: React.ComponentProps<typeof ShadCNDefaultComponents.Popover.PopoverTrigger>) => {
      const nativeButton = resolveNativeButton(props.render, explicitNativeButton);
      return (
        <ShadCNDefaultComponents.Popover.PopoverTrigger nativeButton={nativeButton} {...props} />
      );
    },
    PopoverContent: ({
      container,
      ...props
    }: React.ComponentProps<typeof ShadCNDefaultComponents.Popover.PopoverContent>) => {
      // Same as DropdownMenuContent above: the incoming container is already a
      // body-level, editor-registered root (see `DEFAULT_PORTAL_ELEMENTS`), so
      // it escapes the editor's stacking context without leaving the editor's
      // focus tracking. File rename/caption/replace popovers render their
      // inputs here — portaling them to raw `document.body` makes the input
      // count as outside the editor, so the toolbar closes as soon as the
      // input is focused and the buttons appear broken.
      const portalContainer =
        container ?? (typeof document !== 'undefined' ? document.body : container);
      return (
        <ShadCNDefaultComponents.Popover.PopoverContent container={portalContainer} {...props} />
      );
    },
  },
  Tooltip: {
    ...ShadCNDefaultComponents.Tooltip,
    TooltipContent: ({
      container,
      ...props
    }: React.ComponentProps<typeof ShadCNDefaultComponents.Tooltip.TooltipContent>) => {
      // By default, BlockNote's ToolbarButton passes container={editor.portalElement},
      // which traps the tooltip inside the editor's stacking context (behind fixed panels
      // like the comments sidebar). Portaling to document.body allows the tooltip to render
      // above the comments sidebar (z-index: 50).
      const portalContainer = typeof document !== 'undefined' ? document.body : container;
      return (
        <ShadCNDefaultComponents.Tooltip.TooltipContent container={portalContainer} {...props} />
      );
    },
  },
};

type MultiColumnDropContext = Parameters<
  NonNullable<typeof baseMultiColumnDropCursor.hooks.computeDropPosition>
>[0];

const multiColumnDropCursor = {
  hooks: {
    computeDropPosition: (context: MultiColumnDropContext) => {
      try {
        return (
          baseMultiColumnDropCursor.hooks.computeDropPosition?.(context) ?? context.defaultPosition
        );
      } catch {
        // Stale drag position during concurrent collaborative edits: fall back to default position
        return context.defaultPosition;
      }
    },
  },
};

function hasMeaningfulContent(blocks: unknown, title: unknown): boolean {
  if (typeof title === 'string' && title !== 'Untitled') {
    return true;
  }
  if (!Array.isArray(blocks)) {
    return false;
  }
  if (blocks.length > 1) {
    return true;
  }
  if (blocks.length === 1) {
    const first = blocks[0] as { content?: unknown[]; children?: unknown[] } | null | undefined;
    if (first && typeof first === 'object') {
      const hasContent = Array.isArray(first.content) && first.content.length > 0;
      const hasChildren = Array.isArray(first.children) && first.children.length > 0;
      return hasContent || hasChildren;
    }
  }
  return false;
}

export function EditorContent({
  documentId,
  ydoc,
  awareness,
  meta,
  updateMeta,
  updateIcon,
  updateCover,
  isReadOnly,
  isVersionHistoryOpen,
  onVersionHistoryClose,
  versionHistoryActionsTarget,
  canManageVersionHistory,
  accessLevel,
  realtimeProvider,
  user,
  isAuthenticated,
  accessToken,
  commentsUiEnabled,
  commentsSidebarOpen,
  initialCommentThreadId,
  commentsFilter,
  commentsSort,
  onCommentsFilterChange,
  onCommentsSortChange,
  onCommentsClose,
  onCommentsThreadStatsChange,
}: {
  documentId: string;
  ydoc: Y.Doc;
  awareness?: Awareness | null;
  meta: DocumentMeta;
  updateMeta: (updates: Partial<DocumentMeta>) => void;
  /** Applies (or clears, with null) the page icon; see useDocument's commit path. */
  updateIcon: (icon: DocumentIcon | null) => void;
  /** Applies (or clears, with null) the page cover, position included. */
  updateCover: (cover: DocumentCover | null) => void;
  isReadOnly: boolean;
  isVersionHistoryOpen: boolean;
  onVersionHistoryClose: () => void;
  /** Toolbar element outside BlockNoteView that receives Restore / Close. */
  versionHistoryActionsTarget: HTMLDivElement | null;
  canManageVersionHistory: boolean;
  accessLevel: DocumentAccessLevel | null;
  realtimeProvider: WebsocketProvider | null;
  user: AuthUser | null;
  isAuthenticated: boolean;
  accessToken: string | null;
  commentsUiEnabled: boolean;
  commentsSidebarOpen: boolean;
  /** Thread id from a notification link; selected once the editor exists. */
  initialCommentThreadId?: string;
  commentsFilter: CommentsFilter;
  commentsSort: CommentsSort;
  onCommentsFilterChange: (filter: CommentsFilter) => void;
  onCommentsSortChange: (sort: CommentsSort) => void;
  onCommentsClose: () => void;
  onCommentsThreadStatsChange: (stats: CommentThreadStats) => void;
}) {
  const { resolvedTheme } = useTheme();
  const dispatch = useAppDispatch();
  const isTouchInput = useIsTouchInput();
  const documentToolbarInset = useDocumentToolbarInset();
  const { isOnline } = useNetworkStatus();

  // Bounds the floating thread card; see `createCommentThreadFloatingOptions`.
  // Rebuilt when the toolbar's height changes, which is also the signal that a
  // breakpoint or a wrapped notice moved it.
  const commentThreadFloatingOptions = useMemo(
    () => createCommentThreadFloatingOptions(documentToolbarInset),
    [documentToolbarInset]
  );

  const collaboratorCache = useRef<Map<string, CommentUser>>(new Map());
  const collaboratorCacheUpdatedAt = useRef(0);

  const commentsDictionary = useMemo(
    () => ({
      ...en,
      // Adds column / column list strings (Two Columns, Three Columns) to the
      // slash menu dictionary.
      multi_column: multiColumnLocales.en,
      math: mathLocales.en,
      diagram: diagramLocales.en,
      formatting_toolbar: {
        ...en.formatting_toolbar,
        code: {
          tooltip: 'Code',
          secondary_tooltip: 'Mod+E',
        },
      },
      comments: {
        ...en.comments,
        save_button_text: 'Comment',
      },
      versioning: {
        ...en.versioning,
        title: 'Version history',
      },
    }),
    []
  );

  const activeCommentUser = useMemo<CommentUser>(() => {
    const id = user?.id || 'anonymous';
    const username = user?.displayName || user?.email || 'Anonymous';
    return {
      id,
      username,
      avatarUrl: commentAvatarUrl(id, username, user?.avatarUrl),
      color: getAvatarBackground(id),
    };
  }, [user?.id, user?.displayName, user?.email, user?.avatarUrl]);

  const canComment = accessLevel === 'COMMENT' || accessLevel === 'EDIT' || accessLevel === 'OWNER';
  const isViewer = accessLevel === 'VIEW';

  // Keep references to volatile auth and permission props so callbacks and
  // dynamic adapters remain completely stable across renders without tearing down the editor.
  const accessTokenRef = useRef(accessToken);
  accessTokenRef.current = accessToken;

  const isAuthenticatedRef = useRef(isAuthenticated);
  isAuthenticatedRef.current = isAuthenticated;

  const activeCommentUserRef = useRef(activeCommentUser);
  activeCommentUserRef.current = activeCommentUser;

  const canCommentRef = useRef(canComment);
  canCommentRef.current = canComment;

  // Mention candidates are only offered to signed-in users: a share-link guest has no
  // stable identity to notify, and the candidate endpoint is authenticated. COMMENT
  // is enough, because the comment composer is the other place a mention can be added.
  const getMentionAccessToken = useCallback(() => accessTokenRef.current, []);
  const mentionConfig = useMemo<MentionConfig>(
    () => ({
      documentId,
      getAccessToken: getMentionAccessToken,
      enabled: isAuthenticated && canComment,
    }),
    [documentId, getMentionAccessToken, isAuthenticated, canComment]
  );

  // File-block uploads and signed-URL resolution live in a dedicated hook so this
  // component stays out of the auth-retry and toast-throttling details.
  const { uploadFile, resolveFileUrl } = useAttachmentHandlers({
    documentId,
    isAuthenticated,
    accessToken,
    isOnline,
    accessLevel,
    deletedAt: meta.deletedAt,
  });

  // Threads and replies live in Spring Boot now. The store is created once per
  // document; identity and permission are read through refs so a login or an access
  // change never tears down the CommentsExtension (which would lose selection and
  // draft state) while its filters still see the current caller.
  const threadStore = useMemo(
    () =>
      new CommentThreadStore(documentId, {
        auth: new CommentThreadStoreAuth(
          () => activeCommentUserRef.current.id,
          () => canCommentRef.current
        ),
        getAccessToken: () => accessTokenRef.current,
        awareness: null,
        canRead: () => canCommentRef.current,
        onError: (error) => console.warn('Comment request failed:', error),
        onAnchorError: () =>
          dispatch(
            addToast({
              message:
                'Comment posted, but its highlight could not be placed. The comment is saved.',
              type: 'warning',
              duration: 6000,
            })
          ),
      }),
    [documentId, dispatch]
  );

  useEffect(() => {
    threadStore.setAwareness(awareness ?? realtimeProvider?.awareness ?? null);
  }, [threadStore, awareness, realtimeProvider]);

  // Deferred so React StrictMode's mount/cleanup/mount cycle cannot destroy the
  // store that the remounted effect is about to use again.
  const storeMountedRef = useRef(false);
  useEffect(() => {
    storeMountedRef.current = true;
    return () => {
      storeMountedRef.current = false;
      setTimeout(() => {
        if (!storeMountedRef.current) {
          threadStore.destroy();
        }
      }, 0);
    };
  }, [threadStore]);

  // A visitor gains an account, or the server changes their effective level, on
  // the same mounted document. Reload so abilities and visibility follow the caller.
  useEffect(() => {
    if (!canComment) {
      return;
    }
    void threadStore.refresh();
    if (!realtimeProvider || typeof realtimeProvider.on !== 'function') {
      return;
    }
    const handleStatus = ({ status }: { status: string }) => {
      if (status === 'connected') {
        void threadStore.refresh();
      }
    };
    realtimeProvider.on('status', handleStatus);
    return () => {
      if (typeof realtimeProvider.off === 'function') {
        realtimeProvider.off('status', handleStatus);
      }
    };
  }, [threadStore, canComment, accessToken, accessLevel, realtimeProvider]);

  const resolveUsers = useCallback(
    async (userIds: string[]): Promise<CommentUser[]> => {
      if (userIds.length === 0) {
        return [];
      }

      const now = Date.now();
      const isAuth = isAuthenticatedRef.current;
      const token = accessTokenRef.current;
      const activeUser = activeCommentUserRef.current;

      const shouldRefreshCollaborators =
        isAuth && !!token && now - collaboratorCacheUpdatedAt.current > COMMENT_USER_CACHE_TTL_MS;

      if (shouldRefreshCollaborators) {
        try {
          const collaborators = await documentService.listCollaborators(documentId, token);
          const nextCollaborators = new Map<string, CommentUser>();

          for (const collaborator of collaborators) {
            const username = collaborator.displayName || collaborator.email;
            nextCollaborators.set(collaborator.userId, {
              id: collaborator.userId,
              username,
              avatarUrl: commentAvatarUrl(collaborator.userId, username, collaborator.avatarUrl),
              color: getAvatarBackground(collaborator.userId),
            });
          }

          collaboratorCache.current = nextCollaborators;
        } catch (error) {
          console.warn('Failed to resolve collaborators for comment users:', error);
        } finally {
          collaboratorCacheUpdatedAt.current = Date.now();
        }
      }

      const usersById = new Map<string, CommentUser>(collaboratorCache.current);
      usersById.set(activeUser.id, activeUser);

      // Yhub records earlier activity under the author label it stored at write
      // time, which is a display name on deployments that do not expose ids.
      // Resolve those labels too, so a version row keeps its presence colour.
      const usersByName = new Map<string, CommentUser>();
      for (const collaborator of usersById.values()) {
        usersByName.set(collaborator.username.trim().toLowerCase(), collaborator);
      }

      return userIds.map((rawId) => {
        const id = rawId || 'anonymous';
        const cached = usersById.get(id) ?? usersByName.get(id.trim().toLowerCase());

        if (cached) {
          // Keep the requested key so the shared user store can look the
          // snapshot author up by the value Yhub returned.
          return cached.id === id ? cached : { ...cached, id };
        }

        const profile = threadStore.getProfile(id);
        if (profile) {
          return {
            id,
            username: profile.displayName,
            avatarUrl: commentAvatarUrl(id, profile.displayName, profile.avatarUrl),
            color: getAvatarBackground(id),
          };
        }

        const fallbackName = id === activeUser.id ? activeUser.username : `User ${id.slice(0, 6)}`;
        return {
          id,
          username: fallbackName,
          avatarUrl: commentAvatarUrl(id, fallbackName),
          color: getAvatarBackground(id),
        };
      });
    },
    [documentId, threadStore]
  );

  const isTouchInputRef = useRef(isTouchInput);
  isTouchInputRef.current = isTouchInput;

  // Yhub history is addressed over HTTP on the realtime origin. The token is
  // read through a getter so a silent refresh — or an in-place sign-in on a
  // share link — does not rebuild the editor (and lose the live collaboration
  // binding) just to update one header.
  const versioningAuthHeaders = useMemo<Record<string, string>>(() => {
    const headers: Record<string, string> = {};
    Object.defineProperty(headers, 'Authorization', {
      enumerable: true,
      get: () => {
        const token = accessTokenRef.current;
        return token ? `Bearer ${token}` : '';
      },
    });
    return headers;
  }, []);

  // The editor is created once per document, so the capability cannot be baked
  // into the storage at mount: an access change while the page is open (a share
  // grant, the 30s recheck) has to reach the controller. These getters are read
  // by canRestore/canCreate/canRename/canRemove on every render and again when an
  // action runs, so viewers never receive a mutator and an upgraded editor does
  // not need a remount to use one.
  const canManageVersioningRef = useRef(canManageVersionHistory);
  canManageVersioningRef.current = canManageVersionHistory;

  const versioningStorage = useMemo(() => {
    const storage = createYHubVersionStorage({
      baseUrl: buildYHubApiBaseUrl(getRealtimeUrl()),
      org: YHUB_ORG,
      docId: documentId,
      headers: versioningAuthHeaders,
      fragment: ydoc.get('blocknote'),
      beforeRestoreName: en.versioning.before_restore,
    });

    return {
      ...storage,
      get create() {
        return canManageVersioningRef.current ? storage.create : undefined;
      },
      get restore() {
        return canManageVersioningRef.current ? storage.restore : undefined;
      },
      get rename() {
        return canManageVersioningRef.current ? storage.rename : undefined;
      },
      get remove() {
        return canManageVersioningRef.current ? storage.remove : undefined;
      },
    };
  }, [documentId, ydoc, versioningAuthHeaders]);

  const versioningExtension = useMemo(
    () => YVersioningExtension({ storage: versioningStorage, scrollToFirstChange: true }),
    [versioningStorage]
  );

  const editorExtensions = useMemo(() => {
    // Custom Shiki highlighter (github-dark/light, extended language set from
    // codeBlockHighlighter.ts) alongside the comments extension, mobile
    // draggable blocks, and Yhub's activity-backed version history.
    return [
      CommentsExtension({
        threadStore,
        resolveUsers,
        schema: commentEditorSchema,
      }),
      syntaxHighlighter,
      MobileDraggableBlocksExtension({
        isTouchInput: () => isTouchInputRef.current,
      }),
      versioningExtension,
    ];
  }, [resolveUsers, threadStore, versioningExtension]);

  // Use the continuous awareness instance tied to ydoc (or fallback to realtimeProvider)
  // so the collaboration provider object remains stable across WebSocket connects/reconnects.
  const collaborationProvider = useMemo(() => {
    if (awareness) {
      return { awareness };
    }
    return realtimeProvider || undefined;
  }, [awareness, realtimeProvider]);

  // Single writer for presence user info (useDocument must not also write to
  // the same awareness field to avoid last-render-wins nondeterminism).
  // Keeps awareness updated without recreating the editor.
  //
  // This field is also the toolbar's presence source: Yhub hands every peer's state
  // to every client, so carrying the avatar here is what lets the viewer group draw
  // someone the moment they connect, without a roster request. The value stays the
  // API's own relative path - every peer resolves it against its own API origin, and
  // the reader of the field can check it names this very user before loading it.
  // Nothing here is authenticated: a peer can claim any of it, so the toolbar treats
  // presence as advisory and the server's view-history row as the identity.
  useEffect(() => {
    const awarenessInstance = awareness ?? realtimeProvider?.awareness;
    if (awarenessInstance && activeCommentUser.username) {
      // activeCommentUser.id falls back to 'anonymous', so derive a per-client
      // seed for guests to avoid all guests sharing the same color.
      const colorSeed =
        activeCommentUser.id !== 'anonymous'
          ? activeCommentUser.id
          : `${documentId}:${ydoc.clientID}:${activeCommentUser.username}`;
      awarenessInstance.setLocalStateField('user', {
        id: activeCommentUser.id !== 'anonymous' ? activeCommentUser.id : undefined,
        name: activeCommentUser.username,
        avatarUrl: user?.avatarUrl ?? null,
        color: getAvatarBackground(colorSeed),
      });
    }
  }, [
    awareness,
    realtimeProvider,
    activeCommentUser.username,
    activeCommentUser.id,
    user?.avatarUrl,
    documentId,
    ydoc,
  ]);

  const editor = useCreateBlockNote(
    withCollaboration({
      schema: editorSchema,
      // The default drop cursor only shows above/below blocks - the
      // multi-column one also shows on the sides for column drops. Wrapped
      // to fall back to the default cursor on stale positions instead of
      // throwing "Position out of range" during concurrent remote edits.
      dropCursor: multiColumnDropCursor,
      tables: {
        splitCells: true,
        cellBackgroundColor: true,
        cellTextColor: true,
        headers: true,
      },
      collaboration: {
        provider: collaborationProvider,
        fragment: ydoc.get('blocknote'),
        user: {
          id: activeCommentUser.id,
          name: activeCommentUser.username,
          color: getAvatarBackground(
            activeCommentUser.id !== 'anonymous'
              ? activeCommentUser.id
              : `${documentId}:${ydoc.clientID}:${activeCommentUser.username}`
          ),
        },
        // Resolves the author ids Yhub attributes edits to (the JWT subject) in
        // the version history and diff tooltips. The same cache the comments UI uses.
        resolveUsers,
      },
      dictionary: commentsDictionary,
      extensions: editorExtensions,
      // The API keys uploads by document, not by block; BlockNote still passes the target id.
      uploadFile: (file) => uploadFile(file),
      resolveFileUrl: (url) => resolveFileUrl(url),
    }),
    // The editor is created strictly once per document mount. Keyed by documentId at parent.
    // uploadFile/resolveFileUrl are effect events with stable identity, so listing them
    // keeps exhaustive-deps honest without ever rebuilding the editor.
    [documentId, ydoc, uploadFile, resolveFileUrl]
  );

  const appliedInitialCommentRef = useRef<{
    editor: typeof editor;
    threadId: string;
  } | null>(null);

  // A notification email links to `?comment=<threadId>`. The sidebar can open on a
  // thread the editor has not drawn yet, so select by id instead of waiting for a mark.
  useEffect(() => {
    if (!commentsUiEnabled || !initialCommentThreadId) {
      return;
    }
    const applied = appliedInitialCommentRef.current;
    if (applied?.editor === editor && applied.threadId === initialCommentThreadId) {
      return;
    }
    appliedInitialCommentRef.current = { editor, threadId: initialCommentThreadId };
    editor.getExtension(CommentsExtension)?.selectThread(initialCommentThreadId);
  }, [commentsUiEnabled, editor, initialCommentThreadId]);

  // A fresh factory per editor/config keeps its abort controller scoped to this
  // document; `mentionConfig` is memoized so a token refresh does not rebuild it.
  const getMentionMenuItems = useMemo(
    () => createMentionMenuItems(editor, mentionConfig),
    [editor, mentionConfig]
  );

  const getSlashMenuItems = useCallback(
    async (query: string) => {
      const defaultItems = getDefaultReactSlashMenuItems(editor);
      const columnItems = getMultiColumnSlashMenuItems(editor);
      const mathItems = getMathSlashMenuItems(editor);
      const diagramItems = getDiagramSlashMenuItems(editor);

      const lastBasicBlockIndex = defaultItems.findLastIndex(
        (item) => item.group === 'Basic blocks'
      );
      const alertItem = getAlertSlashMenuItem(editor);
      if (lastBasicBlockIndex !== -1) {
        defaultItems.splice(lastBasicBlockIndex + 1, 0, alertItem);
      } else {
        defaultItems.push(alertItem);
      }

      return filterSuggestionItems(
        combineByGroup(defaultItems, columnItems, mathItems, diagramItems),
        query
      );
    },
    [editor]
  );

  const toolbarBlockTypeSelectItems = useMemo(
    () => [
      ...blockTypeSelectItems(editor),
      ...getMathBlockTypeSelectItems(editor),
      ...getDiagramBlockTypeSelectItems(editor),
      getAlertBlockTypeSelectItem(),
    ],
    [editor]
  );

  const toolbarButtons = useMemo(
    () => [
      <BlockTypeSelect key="blockTypeSelect" items={toolbarBlockTypeSelectItems} />,
      <TableCellMergeButton key="tableCellMergeButton" />,
      <FileCaptionButton key="fileCaptionButton" />,
      <FileReplaceButton key="replaceFileButton" />,
      <FileRenameButton key="fileRenameButton" />,
      <FileDeleteButton key="fileDeleteButton" />,
      <FileDownloadButton key="fileDownloadButton" />,
      <BasicTextStyleButton basicTextStyle="bold" key="boldStyleButton" />,
      <BasicTextStyleButton basicTextStyle="italic" key="italicStyleButton" />,
      <BasicTextStyleButton basicTextStyle="underline" key="underlineStyleButton" />,
      <BasicTextStyleButton basicTextStyle="strike" key="strikeStyleButton" />,
      <BasicTextStyleButton basicTextStyle="code" key="codeStyleButton" />,
      <TextAlignButton textAlignment="left" key="textAlignLeftButton" />,
      <TextAlignButton textAlignment="center" key="textAlignCenterButton" />,
      <TextAlignButton textAlignment="right" key="textAlignRightButton" />,
      <ColorStyleButton key="colorStyleButton" />,
      <NestBlockButton key="nestBlockButton" />,
      <UnnestBlockButton key="unnestBlockButton" />,
      <CreateLinkButton key="createLinkButton" />,
      <AddCommentButton key="addCommentButton" />,
    ],
    [toolbarBlockTypeSelectItems]
  );

  // Stable component identity for the formatting toolbar. Passing an inline
  // `() => (...)` closure would create a new component type on every
  // EditorContent render (e.g. realtime reconnect, meta update), unmounting
  // and remounting the toolbar and dropping transient state (open link
  // editor, block-type menu).
  const renderFormattingToolbar = useCallback(
    () => (
      <FormattingToolbar blockTypeSelectItems={toolbarBlockTypeSelectItems}>
        {toolbarButtons}
      </FormattingToolbar>
    ),
    [toolbarBlockTypeSelectItems, toolbarButtons]
  );

  // The docked bar carries the floating toolbar's buttons plus the two block
  // actions touch has no other way to reach: the add-block "+" and the
  // delete-block trash, which on desktop live in the side menu's "+" and
  // drag-handle menu (see MobileAddBlockButton / MobileDeleteBlockButton). The
  // dismiss-editing button is not a toolbar item — it is rendered beside the
  // scrolling row by the controller (dismissButton).
  const renderMobileFormattingToolbar = useCallback(
    () => (
      <FormattingToolbar blockTypeSelectItems={toolbarBlockTypeSelectItems}>
        <MobileAddBlockButton key="mobileAddBlockButton" />
        <MobileDeleteBlockButton key="mobileDeleteBlockButton" />
        {toolbarButtons}
      </FormattingToolbar>
    ),
    [toolbarBlockTypeSelectItems, toolbarButtons]
  );

  useEffect(() => {
    editor.isEditable = !isReadOnly;
  }, [editor, isReadOnly]);

  // Freeze `editable` at first mount. BlockNoteViewEditor recreates its `mount`
  // callback ref whenever `editable` changes, causing React to call
  // `mount(null)` + `mount(element)` synchronously and tearing down the
  // ProseMirror view / Yjs UndoManager (breaks undo/redo). Driving read-only
  // solely via `editor.isEditable` above avoids the bounce without patching
  // `editor.mount`/`editor.unmount`.
  // Parent keys EditorContent by documentId, so the initial value is per-document.
  const initialEditableRef = useRef(!isReadOnly);

  const [versionPanel, setVersionPanel] = useState<HTMLDivElement | null>(null);

  // The rail is fixed and reserves space in the shell, so the shell needs to know
  // whether it is open (and whether the nav rail currently occupies the left edge).
  useEffect(() => {
    if (!isVersionHistoryOpen) {
      return;
    }

    document.body.setAttribute('data-version-history-open', 'true');
    return () => {
      document.body.removeAttribute('data-version-history-open');
    };
  }, [isVersionHistoryOpen]);

  const focusRequested = useRef(false);

  const [isEditorVisible, setIsEditorVisible] = useState(() => {
    return hasMeaningfulContent(editor?.document, meta.title);
  });

  useEffect(() => {
    const revealIfHasContent = () => {
      // Title is covered by the initializer above (fresh mount per document);
      // this subscription only reacts to content arriving later (e.g. Yjs
      // sync), so typing a title alone doesn't prematurely reveal the editor.
      if (hasMeaningfulContent(editor?.document, undefined)) {
        setIsEditorVisible(true);
      }
    };

    revealIfHasContent();
    if (typeof editor?.onChange === 'function') {
      return editor.onChange(revealIfHasContent);
    }
  }, [editor]);

  useEffect(() => {
    if (isEditorVisible && focusRequested.current) {
      const timer = setTimeout(() => {
        editor.focus();
        focusRequested.current = false;
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [isEditorVisible, editor]);

  const handleTitleChange = (nextTitle: string) => {
    if (isReadOnly) {
      return;
    }

    updateMeta({ title: nextTitle });
  };

  const handleTitleBlur = () => {
    if (isReadOnly) {
      return;
    }

    if (!meta.title || meta.title.trim() === '') {
      updateMeta({ title: 'Untitled' });
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isReadOnly) {
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      if (!isEditorVisible) {
        setIsEditorVisible(true);
        focusRequested.current = true;
      } else {
        editor.focus();
      }
    }
  };

  // Page icon/cover editing needs EDIT access on a live document; uploading an
  // image additionally needs a signed-in session (guests may paste a link).
  const canEditPageMedia =
    !isReadOnly && !meta.deletedAt && (accessLevel === 'EDIT' || accessLevel === 'OWNER');
  const canUploadPageMedia = canEditPageMedia && isAuthenticated && !!accessToken && isOnline;

  const handleRemoveIcon = useCallback(() => updateIcon(null), [updateIcon]);
  const handleRemoveCover = useCallback(() => updateCover(null), [updateCover]);
  const handleCoverPositionChange = useCallback(
    (position: number) => {
      if (!meta.cover) {
        return;
      }
      updateCover({ ...meta.cover, position });
    },
    [meta.cover, updateCover]
  );

  // What the comments extension had selected when the press started. Its own
  // click handling runs on mouseup — after this snapshot and before our click
  // handler — so the pair is what tells an opened thread from one that was
  // already open before the click.
  const threadSelectedBeforePress = useRef<string | undefined>(undefined);

  const handleEditorPointerDownCapture = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      threadSelectedBeforePress.current =
        editor.getExtension(CommentsExtension)?.store.state.selectedThreadId;

      if (accessLevel !== 'COMMENT') {
        return;
      }

      const target = event.target;
      if (!(target instanceof HTMLElement)) {
        return;
      }

      if (!target.closest('.bn-formatting-toolbar')) {
        return;
      }

      event.preventDefault();
      editor.focus();
    },
    [accessLevel, editor]
  );

  // Clicking comment text opens that thread, and the click also focuses the
  // contenteditable — the browser does that on the way down, before the comments
  // extension selects the thread on the way up. Focus was never the point of the
  // click: it brings the on-screen keyboard and the docked formatting bar up
  // over a thread that was opened to be read. Blur once a thread is actually
  // open, and only then — clicking a thread that is already open is how the
  // cursor gets back into the commented text, and that click has to keep the
  // editor focused so the caret it places survives.
  const handleEditorClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (!commentsUiEnabled) {
        return;
      }

      const target = event.target;

      if (!(target instanceof HTMLElement) || !target.closest('.bn-thread-mark')) {
        return;
      }

      const selectedThreadId = editor.getExtension(CommentsExtension)?.store.state.selectedThreadId;

      if (
        selectedThreadId === undefined ||
        selectedThreadId === threadSelectedBeforePress.current
      ) {
        return;
      }

      editor.blur();
    },
    [commentsUiEnabled, editor]
  );

  return (
    <div
      className={`flex flex-col w-full pb-[40vh] relative bg-background ${
        meta.cover ? '' : 'pt-8 md:pt-16'
      }`}
    >
      <DocumentPageHeader
        documentId={documentId}
        title={meta.title}
        icon={meta.icon}
        cover={meta.cover}
        isReadOnly={isReadOnly || isVersionHistoryOpen}
        canEdit={canEditPageMedia && !isVersionHistoryOpen}
        canUpload={canUploadPageMedia && !isVersionHistoryOpen}
        accessToken={accessToken}
        onTitleChange={handleTitleChange}
        onTitleBlur={handleTitleBlur}
        onTitleKeyDown={handleKeyDown}
        onSelectIcon={updateIcon}
        onRemoveIcon={handleRemoveIcon}
        onSelectCover={updateCover}
        onRemoveCover={handleRemoveCover}
        onCoverPositionChange={handleCoverPositionChange}
      />
      {/* Portal target for the history rail. It lives outside BlockNoteView so
        the panel can fixed-position itself, while RenderInPortalElement keeps
        the editor context (extension store, theme, user store). */}
      {isVersionHistoryOpen && (
        <div
          ref={setVersionPanel}
          className="nd-version-history-rail"
          data-testid="version-history-rail"
        />
      )}
      {/* Version history needs BlockNoteView's context (extension store, theme,
        user store) for its portals, so an empty document still mounts it while
        the rail is open — hidden, because the body has nothing to show. */}
      {(isEditorVisible || isVersionHistoryOpen) && (
        <div
          className={
            isEditorVisible
              ? 'w-full max-w-4xl mx-auto px-2 sm:px-4 animate-in fade-in duration-300'
              : 'hidden'
          }
        >
          <BlockNoteViewWithMentions
            mentionConfig={mentionConfig}
            editor={editor}
            theme={resolvedTheme}
            editable={initialEditableRef.current}
            onPointerDownCapture={handleEditorPointerDownCapture}
            onClick={handleEditorClick}
            shadCNComponents={customShadCNComponents}
            portalElements={DEFAULT_PORTAL_ELEMENTS}
            formattingToolbar={false}
            linkToolbar={!isViewer}
            slashMenu={false}
            sideMenu={false}
            filePanel={!isViewer}
            tableHandles={false}
            emojiPicker={!isViewer}
            // BlockNote's default comments UI is off so that the thread card can
            // be given its own floating options (see below); the two controllers
            // it would have rendered are rendered here instead. When the comments
            // sidebar is open, disable the floating thread as well. Otherwise
            // selecting a thread in the sidebar would also open a second floating
            // copy in the editor — BlockNote only supports a single expanded
            // Thread instance. Sidebar clicks still call `selectThread(id)` (via
            // ThreadsSidebar) so the editor scrolls to the mark, but only the
            // sidebar copy stays open. New-comment drafts still need a composer,
            // so one is rendered manually below while the sidebar is open.
            comments={false}
          >
            {/*
            Touch devices get a bar docked to the bottom of the viewport
            instead of the floating toolbar, which is routinely buried under
            the on-screen keyboard. Both take the same `formattingToolbar`, so
            the button set is identical on either layout.
          */}
            {!isViewer &&
              (isTouchInput ? (
                <MobileFormattingToolbarController
                  editor={editor}
                  formattingToolbar={renderMobileFormattingToolbar}
                  dismissButton
                />
              ) : (
                <FormattingToolbarController formattingToolbar={renderFormattingToolbar} />
              ))}
            {!isViewer && (
              <SuggestionMenuController triggerCharacter={'/'} getItems={getSlashMenuItems} />
            )}
            {!isViewer && !isReadOnly && mentionConfig.enabled && (
              <SuggestionMenuController
                triggerCharacter={'@'}
                getItems={getMentionMenuItems}
                suggestionMenuComponent={MentionSuggestionMenu}
              />
            )}
            {/*
            The block side menu is a mouse affordance: hover-driven handles
            smaller than a fingertip. Touch devices get no handles at all, and
            the gutter they would have reserved goes back to the text (see
            the `(pointer: coarse)` rules in `styles/layout-responsive.css`).
          */}
            {!isViewer && !isTouchInput && (
              <SideMenuController
                floatingUIOptions={SIDE_MENU_FLOATING_OPTIONS}
                sideMenu={CustomSideMenu}
              />
            )}
            {!isViewer && <CustomTableHandlesController />}
            {/*
            The thread card is the one piece of floating comments UI that
            needs placement rules of its own: it is the tallest thing anchored
            inside the document, so it has to stay clear of the document
            toolbar above the editor and of the bottom of the screen.
          */}
            {commentsUiEnabled && !commentsSidebarOpen && (
              <>
                <FloatingComposerController />
                <FloatingThreadController floatingUIOptions={commentThreadFloatingOptions} />
              </>
            )}
            {/* Manual floating composer while the sidebar owns thread display. */}
            {commentsUiEnabled && commentsSidebarOpen && <FloatingComposerController />}
            {commentsUiEnabled && (
              <CommentsSidebar
                isOpen={commentsSidebarOpen}
                filter={commentsFilter}
                sort={commentsSort}
                onFilterChange={onCommentsFilterChange}
                onSortChange={onCommentsSortChange}
                onClose={onCommentsClose}
                onThreadStatsChange={onCommentsThreadStatsChange}
                canComment={canComment}
              />
            )}
            {isVersionHistoryOpen && versionPanel && (
              <RenderInPortalElement target={versionPanel}>
                <VersioningSidebar
                  onClose={onVersionHistoryClose}
                  onError={(error) =>
                    console.warn('Failed to load document version history:', error)
                  }
                  snapshotMenu={<VersionSnapshotMenu />}
                />
              </RenderInPortalElement>
            )}
            {isVersionHistoryOpen && versionHistoryActionsTarget && (
              <RenderInPortalElement target={versionHistoryActionsTarget}>
                <VersionHistoryToolbarActions onClose={onVersionHistoryClose} />
              </RenderInPortalElement>
            )}
          </BlockNoteViewWithMentions>
        </div>
      )}
    </div>
  );
}
