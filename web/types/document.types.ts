import type { DocumentMeta } from '@/../../realtime/src/types/blocks';
import type { DocumentAccessLevel } from '@/services/document.service';
import type * as Y from '@y/y';

export type {
  Document,
  DocumentMeta,
  Block,
  BlockType,
  ParagraphBlock,
  HeadingBlock,
  QuoteBlock,
  BulletListItemBlock,
  NumberedListItemBlock,
  CheckListItemBlock,
  ToggleListItemBlock,
  CodeBlock,
  FileBlock,
  ImageBlock,
  VideoBlock,
  AudioBlock,
  TableBlock,
  TableCell,
  TableContent,
  InlineContent,
  StyledText,
  Link,
  Mention,
  Styles,
  DefaultBlockProps,
  HeadingLevel,
  TextAlignment,
  DocumentIcon,
  DocumentIconType,
  DocumentCover,
  DocumentCoverType,
  DocumentPageWidth,
} from '@/../../realtime/src/types/blocks';

// Format we use when storing documents in IndexedDB
export interface StoredDocument {
  id: string;
  meta: DocumentMeta;
  yjsState: Uint8Array;
  version: number;
  /**
   * Provenance of the cached bytes. Documents mirrored from an anonymous
   * share-link view are tagged 'public-link' so private listings (sidebar,
   * panels, login promotion) can exclude someone else's shared content.
   * Absent on records written before this tag existed — treated as local.
   */
  origin?: 'local' | 'public-link';
}

// Format we use when passing loaded documents to components
export interface DocumentLoadResult {
  ydoc: Y.Doc;
  meta: DocumentMeta;
  origin?: StoredDocument['origin'];
  /**
   * Effective access level the server reported alongside the payload, when it sent one.
   * A share-link read carries it, so callers do not need a second access check for a
   * level the server already resolved.
   */
  accessLevel?: DocumentAccessLevel | null;
}
