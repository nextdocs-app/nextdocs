'use client';

import {
  mergeCSSClasses,
  type BlockSchema,
  type InlineContentSchema,
  type StyleSchema,
} from '@blocknote/core';
import {
  BlockNoteViewRaw,
  ComponentsContext,
  type ComponentProps,
  type Components,
} from '@blocknote/react';
import {
  ShadCNComponentsContext,
  ShadCNDefaultComponents,
  components as shadcnComponents,
  type ShadCNComponents,
} from '@blocknote/shadcn';
import { useMemo } from 'react';
import { MentionableCommentEditor } from './MentionableCommentEditor';
import { MentionConfigProvider, type MentionConfig } from './MentionConfigContext';

/**
 * BlockNote 0.59's default Timestamp appends the clock time, crowding the
 * 300px comments rail. Keep the compact date format from 0.57 while leaving
 * the full locale timestamp in `title` and ISO string in `dateTime`.
 */
function CompactTimestamp({ timestamp }: ComponentProps['Generic']['Timestamp']) {
  return (
    <time dateTime={timestamp.toISOString()} title={timestamp.toLocaleString()}>
      {timestamp.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
    </time>
  );
}

/**
 * The shadcn `BlockNoteView` with two components swapped: the comment editor
 * and the compact comment timestamp.
 *
 * `@blocknote/shadcn` hard-codes its component map, so overriding `shadCNComponents`
 * only replaces primitives (buttons, popovers). Mentions need `Comments.Editor`,
 * and date-only comment headers need `Generic.Timestamp`, which are both part of
 * that map. Reproducing the view here keeps every other shadcn component identical.
 */
const componentsWithMentions: Components = {
  ...shadcnComponents,
  Comments: {
    ...shadcnComponents.Comments,
    Editor: MentionableCommentEditor,
  },
  Generic: {
    ...shadcnComponents.Generic,
    Timestamp: CompactTimestamp,
  },
};

export function BlockNoteViewWithMentions<
  BSchema extends BlockSchema,
  ISchema extends InlineContentSchema,
  SSchema extends StyleSchema,
>({
  className,
  shadCNComponents,
  mentionConfig,
  ...rest
}: React.ComponentProps<typeof BlockNoteViewRaw<BSchema, ISchema, SSchema>> & {
  shadCNComponents?: Partial<ShadCNComponents>;
  mentionConfig: MentionConfig;
}) {
  const componentsValue = useMemo(
    () => ({
      ...ShadCNDefaultComponents,
      ...shadCNComponents,
    }),
    [shadCNComponents]
  );

  return (
    <MentionConfigProvider value={mentionConfig}>
      <ShadCNComponentsContext.Provider value={componentsValue}>
        <ComponentsContext.Provider value={componentsWithMentions}>
          <BlockNoteViewRaw className={mergeCSSClasses('bn-shadcn', className || '')} {...rest} />
        </ComponentsContext.Provider>
      </ShadCNComponentsContext.Provider>
    </MentionConfigProvider>
  );
}
