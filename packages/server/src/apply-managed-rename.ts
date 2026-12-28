import { randomUUID } from 'node:crypto';
import { prependFrontmatter, stripFrontmatter } from '@gitquire/core';
import {
  type CanonicalDocName,
  canonicalDocNameBeforeRename,
  type GitMovedPageLinkTargets,
  rewriteJsxSrcRefsForDocumentRename,
  rewriteMarkdownLinksForDocumentRename,
  rewriteOutboundMarkdownLinksForSourceMove,
  rewriteRelativeLinksOfGitMovedPage,
  rewriteWikiLinksForRenameMap,
  type WikiRenameContext,
} from './managed-rename-rewrite.ts';

interface ManagedRenameAffectedDocPair {
  from: string;
  to: string;
}

interface ManagedRenameRewriteSummary {
  markdown: string;
  rewrites: number;
}

export class ManagedRenameCollisionError extends Error {
  readonly colliding: ReadonlyArray<{
    readonly existing: string;
    readonly incoming: string;
    readonly to: string;
  }>;

  constructor(
    colliding: ReadonlyArray<{
      readonly existing: string;
      readonly incoming: string;
      readonly to: string;
    }>,
  ) {
    super(
      `Managed rename collision: ${colliding
        .map((c) => `'${c.existing}' and '${c.incoming}' both target '${c.to}'`)
        .join('; ')}`,
    );
    this.name = 'ManagedRenameCollisionError';
    this.colliding = colliding;
  }
}

export class ManagedRenameSourceNotFoundError extends Error {
  readonly kind: 'file' | 'folder' | 'asset';
  constructor(kind: 'file' | 'folder' | 'asset', message = `${kind} does not exist`) {
    super(message);
    this.name = 'ManagedRenameSourceNotFoundError';
    this.kind = kind;
  }
}

export class ManagedRenameDestinationExistsError extends Error {
  constructor() {
    super('Destination already exists');
    this.name = 'ManagedRenameDestinationExistsError';
  }
}

export class ManagedRenameSourceTypeMismatchError extends Error {
  readonly kind: 'file' | 'folder' | 'asset';
  constructor(kind: 'file' | 'folder' | 'asset', message = `Source path is not a ${kind}`) {
    super(message);
    this.name = 'ManagedRenameSourceTypeMismatchError';
    this.kind = kind;
  }
}

export class ManagedRenameInvalidRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ManagedRenameInvalidRequestError';
  }
}

export class ManagedRenameReservedPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ManagedRenameReservedPathError';
  }
}

export { SymlinkEscapeError } from './fs-safety.ts';

export class BacklinkIndexRequiredError extends Error {
  constructor() {
    super('Managed rename requires backlink index support');
    this.name = 'BacklinkIndexRequiredError';
  }
}

export class ManagedRenameSnapshotMissingError extends Error {
  readonly docName: string;
  constructor(docName: string) {
    super(`Cannot snapshot missing document: ${docName}`);
    this.name = 'ManagedRenameSnapshotMissingError';
    this.docName = docName;
  }
}

export class ManagedRenameMissingDocumentError extends Error {
  readonly docName: string;
  constructor(docName: string) {
    super(`Cannot rename missing document: ${docName}`);
    this.name = 'ManagedRenameMissingDocumentError';
    this.docName = docName;
  }
}

export function buildRenameMap(
  affectedDocs: readonly ManagedRenameAffectedDocPair[],
): Map<string, string> {
  const map = new Map<string, string>();
  const collisions: Array<{ existing: string; incoming: string; to: string }> = [];
  const sourcesByTarget = new Map<string, Set<string>>();
  for (const { from, to } of affectedDocs) {
    const previousTarget = map.get(from);
    if (previousTarget !== undefined) sourcesByTarget.get(previousTarget)?.delete(from);
    const sources = sourcesByTarget.get(to) ?? new Set<string>();
    for (const existing of sources) collisions.push({ existing, incoming: from, to });
    sourcesByTarget.set(to, sources.add(from));
    map.set(from, to);
  }
  if (collisions.length > 0) throw new ManagedRenameCollisionError(collisions);
  return map;
}

function rewriteSupportedLinksForRename(
  markdown: string,
  sourceDocName: string,
  oldDocName: string,
  newDocName: string,
  canonical: CanonicalDocName,
): ManagedRenameRewriteSummary {
  const { frontmatter, body } = stripFrontmatter(markdown);
  const markdownRewrite = rewriteMarkdownLinksForDocumentRename(
    body,
    sourceDocName,
    oldDocName,
    newDocName,
    canonical,
  );
  const jsxRewrite = rewriteJsxSrcRefsForDocumentRename(
    markdownRewrite.markdown,
    sourceDocName,
    oldDocName,
    newDocName,
    canonical,
  );
  return {
    markdown: prependFrontmatter(frontmatter, jsxRewrite.markdown),
    rewrites: markdownRewrite.rewrites + jsxRewrite.rewrites,
  };
}

function pagesLinkedByPath(
  markdown: string,
  sourceDocName: string,
  canonical: CanonicalDocName,
): ReadonlySet<string> {
  const linked = new Set<string>();
  const nothing = '';
  rewriteSupportedLinksForRename(markdown, sourceDocName, nothing, nothing, (docName) => {
    const page = canonical(docName);
    linked.add(page);
    return page;
  });
  return linked;
}

export function applyRenameMap(
  content: string,
  currentDocName: string,
  wikiContext: WikiRenameContext,
  onRewrite?: (fromDocName: string) => void,
): ManagedRenameRewriteSummary {
  const { frontmatter, body } = stripFrontmatter(content);
  const frontmatterRewrite = rewriteWikiLinksForRenameMap(frontmatter, wikiContext, onRewrite);
  const wikiRewrite = rewriteWikiLinksForRenameMap(body, wikiContext, onRewrite);
  const canonical = canonicalDocNameBeforeRename(wikiContext);
  let markdown = prependFrontmatter(frontmatterRewrite.markdown, wikiRewrite.markdown);
  let rewrites = frontmatterRewrite.rewrites + wikiRewrite.rewrites;

  const ownNewName = wikiContext.renames.get(currentDocName);
  const selfRenamedTo = ownNewName === currentDocName ? undefined : ownNewName;

  if (selfRenamedTo !== undefined) {
    const selfPass = rewriteSupportedLinksForRename(
      markdown,
      currentDocName,
      currentDocName,
      selfRenamedTo,
      canonical,
    );
    markdown = selfPass.markdown;
    rewrites += selfPass.rewrites;
    if (selfPass.rewrites > 0) onRewrite?.(currentDocName);

    const { frontmatter: fm2, body: body2 } = stripFrontmatter(markdown);
    const outboundPass = rewriteOutboundMarkdownLinksForSourceMove(
      body2,
      currentDocName,
      selfRenamedTo,
    );
    markdown = prependFrontmatter(fm2, outboundPass.markdown);
    rewrites += outboundPass.rewrites;
  }

  const resolutionSourceName = selfRenamedTo ?? currentDocName;
  const linkedPages = pagesLinkedByPath(markdown, resolutionSourceName, canonical);

  const placeholderToFinal = new Map<string, string>();
  for (const from of linkedPages) {
    const to = wikiContext.renames.get(from);
    if (to === undefined || to === from || from === currentDocName) continue;
    const placeholder = `__OK_RENAME_${randomUUID().replaceAll('-', '')}__`;
    const phase1 = rewriteSupportedLinksForRename(
      markdown,
      resolutionSourceName,
      from,
      placeholder,
      canonical,
    );
    if (phase1.rewrites > 0) {
      markdown = phase1.markdown;
      rewrites += phase1.rewrites;
      placeholderToFinal.set(placeholder, to);
      onRewrite?.(from);
    }
  }

  for (const [placeholder, to] of placeholderToFinal) {
    const phase2 = rewriteSupportedLinksForRename(
      markdown,
      resolutionSourceName,
      placeholder,
      to,
      canonical,
    );
    markdown = phase2.markdown;
  }

  return { markdown, rewrites };
}

export interface GitPageRenameRewrite extends ManagedRenameRewriteSummary {
  renamedFrom: ReadonlySet<string>;
}

export function applyGitPageRenameMap(
  content: string,
  docName: string,
  movedFrom: string | undefined,
  wikiContext: WikiRenameContext,
  targets: GitMovedPageLinkTargets,
): GitPageRenameRewrite {
  const renamedFrom = new Set<string>();
  const renamed = applyRenameMap(content, docName, wikiContext, (from) => renamedFrom.add(from));
  const moved =
    movedFrom === undefined
      ? { markdown: renamed.markdown, rewrites: 0 }
      : rewriteRelativeLinksOfGitMovedPage(renamed.markdown, movedFrom, docName, targets);
  if (moved.markdown === content) return { markdown: content, rewrites: 0, renamedFrom: new Set() };
  if (movedFrom !== undefined && moved.rewrites > 0) renamedFrom.add(movedFrom);
  return { markdown: moved.markdown, rewrites: renamed.rewrites + moved.rewrites, renamedFrom };
}
