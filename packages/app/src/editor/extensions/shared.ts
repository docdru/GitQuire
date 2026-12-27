import { sharedExtensions as coreExtensions } from '@gitquire/core/extensions/shared';
import { type AnyExtension, Extension } from '@tiptap/core';
import FileHandler from '@tiptap/extension-file-handler';
import { HeadingLinkCheck } from '../../gitquire-links/heading-link-check';
import { HeadingRename, sendHeadingRenames } from '../../gitquire-links/heading-rename';
import { TitleEdits } from '../../gitquire-names/title-edits';
import { KeyboardNav } from '../block-ux/keyboard-nav';
import { TiptapFindReplace } from '../find-replace/tiptap-find-replace-extension';
import { GfmAutolink } from '../gfm-autolink-plugin';
import { uploadAndInsert } from '../image-upload/index.ts';
import { InlineLinkInputRule } from '../inline-link-input-rule';
import { MathInputRule } from '../math-input-rule';
import { LandingFlash } from '../plugins/landing-flash-wysiwyg';
import { getComponentItems, getInlineComponentItems } from '../slash-command/component-items';
import { getEmbedStarterItems } from '../slash-command/embed-starter-items';
import { getSlashCommandItems } from '../slash-command/items';
import { getObjectItems } from '../slash-command/object-items';

import { BlockMover } from './block-mover';
import { BridgeIdPlugin } from './bridge-id-plugin';
import { CellInsertionGate } from './cell-insertion-gate';
import { chunkWrapperDecorationPlugin } from './chunk-wrapper-decoration';
import { CodeBlockFidelity } from './code-block';
import { BlockDragHandle } from './drag-handle';
import { DueDateTrigger } from './due-date-trigger';
import { EmojiColonTrigger } from './emoji-colon-trigger';
import { FootnoteAnchorScroll } from './footnote-anchor-scroll';
import { FormattingShortcuts } from './formatting-shortcuts';
import { HeadingAnchors } from './heading-anchors';
import { ImageInlineZoom } from './image-inline-zoom';
import { ImageReference } from './image-reference';
import { InternalLink } from './internal-link';
import { JsxComponent } from './jsx-component';
import { JsxInline } from './jsx-inline';
import { withAdjustedKeymap } from './keymap-overrides';
import { MathInline } from './math-inline';
import { RawMdxFallback } from './raw-mdx-fallback';
import { SelectionStatePlugin } from './selection-state-plugin';
import { SlashCommand } from './slash-command';
import { SourceDirtyObserver } from './source-dirty-observer';
import { SuggestionCompositionEnd } from './suggestion-ime';
import { TabFocusTrap } from './tab-focus-trap';
import { TableInsertControls } from './table-insert-controls';
import { TableOfContents } from './table-of-contents';
import { TableRowEnter } from './table-row-enter';
import { TagClickPlugin } from './tag-click-plugin';
import { Tag } from './tag-view';
import { ToggleTitleKeys } from './toggle-title-keys';
import { TrailingAffordance } from './trailing-affordance';
import { WikiLink } from './wiki-link';
import { WikiLinkEmbed } from './wiki-link-embed';
import { fetchHeadings } from './wiki-link-suggestion';

export const SLASH_ITEM_SOURCES = [
  getSlashCommandItems,
  getComponentItems,
  getEmbedStarterItems,
  getInlineComponentItems,
  getObjectItems,
] as const;

export const sharedExtensions = [
  ...coreExtensions
    .map((ext) => {
      if (ext.name === 'jsxComponent') return JsxComponent;
      if (ext.name === 'jsxInline') return JsxInline;
      if (ext.name === 'image') {
        const coreOptions = (ext as unknown as { options?: Record<string, unknown> }).options ?? {};
        return ImageInlineZoom.configure({ ...coreOptions, inline: true });
      }
      if (ext.name === 'imageReference') return ImageReference;
      if (ext.name === 'rawMdxFallback') return RawMdxFallback;
      if (ext.name === 'wikiLink') return WikiLink;
      if (ext.name === 'wikiLinkEmbed') return WikiLinkEmbed;
      if (ext.name === 'link') return InternalLink;
      if (ext.name === 'mathInline') return MathInline;
      if (ext.name === 'tag') return Tag;
      if (ext.name === 'codeBlock') return CodeBlockFidelity;
      return ext;
    })
    .map(withAdjustedKeymap),
  CellInsertionGate,
  SlashCommand.configure({
    itemsSources: [...SLASH_ITEM_SOURCES],
  }),
  SuggestionCompositionEnd,
  FormattingShortcuts,
  EmojiColonTrigger,
  DueDateTrigger,
  TabFocusTrap,
  ToggleTitleKeys,
  FileHandler.configure({
    onDrop(editor, files, pos) {
      for (const file of files) {
        uploadAndInsert(file, editor, pos);
      }
    },
    onPaste(editor, files, _html) {
      for (const file of files) {
        uploadAndInsert(file, editor, editor.state.selection.from);
      }
    },
  }),
  HeadingAnchors,
  HeadingRename.configure({ send: sendHeadingRenames }),
  TitleEdits,
  TableOfContents,
  HeadingLinkCheck.configure({ fetchHeadings }),
  TiptapFindReplace,
  TagClickPlugin,
  FootnoteAnchorScroll,
  BlockDragHandle,
  BlockMover,
  TrailingAffordance,
  TableInsertControls,
  TableRowEnter,
  SourceDirtyObserver,
  GfmAutolink,
  InlineLinkInputRule,
  MathInputRule,
  KeyboardNav,
  BridgeIdPlugin,
  SelectionStatePlugin,
  LandingFlash,
  Extension.create({
    name: 'chunkWrapperDecoration',
    addProseMirrorPlugins() {
      return [chunkWrapperDecorationPlugin()];
    },
  }),
];

const DOCUMENT_SCOPED_EXTENSION_NAMES: ReadonlySet<string> = new Set([
  'link',
  'wikiLink',
  'jsxComponent',
  'jsxInline',
  'imageReference',
]);

export function scopeExtensionsToDocument(
  extensions: readonly AnyExtension[],
  docName: string,
): AnyExtension[] {
  return extensions.map((ext) =>
    DOCUMENT_SCOPED_EXTENSION_NAMES.has(ext.name) ? ext.configure({ docName }) : ext,
  );
}
