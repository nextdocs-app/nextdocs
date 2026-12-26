/**
 * Block type definitions matching BlockNote's actual API.
 * Source: https://www.blocknotejs.org/docs/editor-basics/document-structure
 */

export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

export type TextAlignment = 'left' | 'center' | 'right' | 'justify';

// Source: https://www.blocknotejs.org/docs/features/blocks#default-block-properties
export interface DefaultBlockProps {
  textAlignment: TextAlignment;
  backgroundColor: string;
  textColor: string;
}

// Source: https://www.blocknotejs.org/docs/features/blocks/inline-content#default-styles
export interface Styles {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  textColor: string;
}

// Source: https://www.blocknotejs.org/docs/features/blocks/inline-content#styled-text
export interface StyledText {
  type: 'text';
  text: string;
  styles: Styles;
}

// Source: https://www.blocknotejs.org/docs/features/blocks/inline-content#link
export interface Link {
  type: 'link';
  href: string;
  content: StyledText[];
}

// Source: https://www.blocknotejs.org/docs/features/custom-schemas/custom-inline-content
/** A user mention. `label` is a display-name snapshot; `userId` is the authority. */
export interface Mention {
  type: 'mention';
  props: {
    userId: string;
    label: string;
  };
}

export type InlineContent = StyledText | Link | Mention;

// Base properties for all blocks
interface BaseBlock {
  id: string;
  children: Block[];
}

// Source: https://www.blocknotejs.org/docs/features/blocks/typography#paragraph
export interface ParagraphBlock extends BaseBlock {
  type: 'paragraph';
  props: DefaultBlockProps;
  content: InlineContent[];
}

// Source: https://www.blocknotejs.org/docs/features/blocks/typography#heading
export interface HeadingBlock extends BaseBlock {
  type: 'heading';
  props: DefaultBlockProps & { level: HeadingLevel };
  content: InlineContent[];
}

// Source: https://www.blocknotejs.org/docs/features/blocks/typography#quote
export interface QuoteBlock extends BaseBlock {
  type: 'quote';
  props: DefaultBlockProps;
  content: InlineContent[];
}

// Source: https://www.blocknotejs.org/docs/features/blocks/list-types#bullet-list-item
export interface BulletListItemBlock extends BaseBlock {
  type: 'bulletListItem';
  props: DefaultBlockProps;
  content: InlineContent[];
}

// Source: https://www.blocknotejs.org/docs/features/blocks/list-types#numbered-list-item
export interface NumberedListItemBlock extends BaseBlock {
  type: 'numberedListItem';
  props: DefaultBlockProps & { start?: number };
  content: InlineContent[];
}

// Source: https://www.blocknotejs.org/docs/features/blocks/list-types#check-list-item
export interface CheckListItemBlock extends BaseBlock {
  type: 'checkListItem';
  props: DefaultBlockProps & { checked: boolean };
  content: InlineContent[];
}

// Source: https://www.blocknotejs.org/docs/features/blocks/list-types#toggle-list-item
export interface ToggleListItemBlock extends BaseBlock {
  type: 'toggleListItem';
  props: DefaultBlockProps;
  content: InlineContent[];
}

// Source: https://www.blocknotejs.org/docs/features/blocks/code-blocks
export interface CodeBlock extends BaseBlock {
  type: 'codeBlock';
  props: DefaultBlockProps & { language: string };
  content: InlineContent[];
}

// Source: https://www.blocknotejs.org/docs/features/blocks/embeds#file
export interface FileBlock extends BaseBlock {
  type: 'file';
  props: DefaultBlockProps & { name: string; url: string; caption: string };
  content: undefined;
}

// Source: https://www.blocknotejs.org/docs/features/blocks/embeds#image
export interface ImageBlock extends BaseBlock {
  type: 'image';
  props: DefaultBlockProps & {
    url: string;
    caption: string;
    previewWidth: number;
  };
  content: undefined;
}

// Source: https://www.blocknotejs.org/docs/features/blocks/embeds#video
export interface VideoBlock extends BaseBlock {
  type: 'video';
  props: DefaultBlockProps & {
    name: string;
    url: string;
    caption: string;
    showPreview: boolean;
    previewWidth?: number;
  };
  content: undefined;
}

// Source: https://www.blocknotejs.org/docs/features/blocks/embeds#audio
export interface AudioBlock extends BaseBlock {
  type: 'audio';
  props: DefaultBlockProps & {
    name: string;
    url: string;
    caption: string;
    showPreview: boolean;
  };
  content: undefined;
}

export interface TableCell {
  type: 'tableCell';
  props: DefaultBlockProps & { colspan?: number; rowspan?: number };
  content: InlineContent[];
}

export interface TableContent {
  type: 'tableContent';
  columnWidths?: (number | undefined)[];
  headerRows?: number;
  headerCols?: number;
  rows: { cells: TableCell[] | InlineContent[][] }[];
}

// Source: https://www.blocknotejs.org/docs/features/blocks/tables#block-shape
export interface TableBlock extends BaseBlock {
  type: 'table';
  props: DefaultBlockProps;
  content: TableContent;
}

// Discriminated union of all block types
export type Block =
  | ParagraphBlock
  | HeadingBlock
  | QuoteBlock
  | BulletListItemBlock
  | NumberedListItemBlock
  | CheckListItemBlock
  | ToggleListItemBlock
  | CodeBlock
  | FileBlock
  | ImageBlock
  | VideoBlock
  | AudioBlock
  | TableBlock;

// Extract block type string union from Block
export type BlockType = Block['type'];

// Our extensions for document-level metadata (not part of BlockNote)

/** How a page icon is sourced. Mirrors the API's `DocumentIconType`. */
export type DocumentIconType = 'emoji' | 'builtin' | 'upload' | 'link';

/** Color theme for builtin page icons. Mirrors the API allowlist and `ICON_COLORS`. */
export type DocumentIconColor =
  'default' | 'gray' | 'brown' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple' | 'pink' | 'red';

export interface DocumentIcon {
  type: DocumentIconType;
  /** Emoji grapheme, builtin catalog slug, attachment id, or image URL. */
  value: string;
  /** Color theme for builtin icons; absent means the default theme. */
  color?: DocumentIconColor;
}

/** How a page cover is sourced. Mirrors the API's `DocumentCoverType`. */
export type DocumentCoverType = 'upload' | 'link';

export interface DocumentCover {
  type: DocumentCoverType;
  /** Attachment id or image URL. */
  value: string;
  /** Vertical focal offset in [0, 1]; 0 shows the top of the image, 1 the bottom. */
  position: number;
}

/** Reading column width preset. Mirrors the API's `DocumentPageWidth`. */
export type DocumentPageWidth = 'DEFAULT' | 'WIDE' | 'FULL';

export interface DocumentMeta {
  title: string;
  icon?: DocumentIcon;
  cover?: DocumentCover;
  pageWidth?: DocumentPageWidth;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
  purgeAt?: string;
}

export interface Document {
  id: string;
  meta: DocumentMeta;
  blocks: Block[];
}

// Y.Doc shared type keys
export const Y_DOC_KEYS = {
  META: 'meta',
  BLOCKS: 'blocks',
  AWARENESS: 'awareness',
} as const;
