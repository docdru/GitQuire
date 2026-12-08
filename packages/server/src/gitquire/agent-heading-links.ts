import {
  detectHeadingRenamesBetween,
  type HeadingLinksMissingWarning,
  type HeadingLinksNotUpdatedWarning,
  type HeadingLinksUpdatedWarning,
  type HeadingLinksWarning,
  type HeadingRenameOrigin,
  type HeadingSlugChange,
  markdownHeadings,
  stripFrontmatter,
} from '@gitquire/core';
import { normalizeSummary } from '../agent-write-summary.ts';
import type { AttributableActor } from '../extract-actor-identity.ts';
import type { HeadingRename, HeadingRenameOptions } from '../managed-rename-rewrite.ts';

const LISTED_PAGES_MAX = 10;
const LISTED_HEADINGS_MAX = 5;
const LISTED_RENAMES_MAX = 3;

export interface MissingHeadingLinkCount {
  slug: string;
  links: number;
  pages: number;
}

export interface MissingHeadingLinks {
  headings: MissingHeadingLinkCount[];
  pages: number;
}

export interface AgentHeadingLinkWriter {
  writerId: string;
  displayName: string;
  colorSeed: string | undefined;
  clientName: string | undefined;
  clientVersion: string | undefined;
  label: string | undefined;
}

export function agentWriterActor(
  writer: AgentHeadingLinkWriter,
  actor: Extract<AttributableActor, { kind: 'agent' }>['actor'],
): AttributableActor {
  return {
    kind: 'agent',
    writerId: writer.writerId,
    displayName: writer.displayName,
    colorSeed: writer.colorSeed ?? writer.writerId,
    clientName: writer.clientName,
    clientVersion: writer.clientVersion,
    label: writer.label,
    actor,
    summary: normalizeSummary(undefined),
  };
}

export interface AgentHeadingLinkDeps {
  performHeadingRename: (
    rename: HeadingRename,
    options: HeadingRenameOptions,
  ) => Promise<{ rewrittenDocs: readonly { docName: string }[] }>;
  recordHeadingRenameWrite: (
    rename: HeadingRename,
    rewrittenDocNames: readonly string[],
    actor: AttributableActor,
    origin: HeadingRenameOrigin,
  ) => void;
  countMissingHeadingLinks: (
    docName: string,
    slugs: readonly string[],
  ) => Promise<MissingHeadingLinks>;
  displayPath: (docName: string) => string;
  warn: (fields: Record<string, unknown>, message: string) => void;
}

export interface AgentHeadingLinkWrite {
  docName: string;
  before: string;
  after: string;
  actor: AttributableActor;
}

export type FollowAgentHeadingRenames = (
  write: AgentHeadingLinkWrite,
) => Promise<HeadingLinksWarning[]>;

interface HeadingChanges {
  renames: HeadingSlugChange[];
  removedSlugs: string[];
}

export function headingChangesBetween(before: string, after: string): HeadingChanges {
  const none: HeadingChanges = { renames: [], removedSlugs: [] };
  if (before === after) return none;
  const beforeBody = stripFrontmatter(before).body;
  const afterBody = stripFrontmatter(after).body;
  if (beforeBody === afterBody) return none;
  try {
    const beforeHeadings = markdownHeadings(beforeBody);
    const afterHeadings = markdownHeadings(afterBody);
    const renames = detectHeadingRenamesBetween(beforeHeadings, afterHeadings);
    const kept = new Set(afterHeadings.map((heading) => heading.slug));
    const renamed = new Set(renames.map((change) => change.fromSlug));
    const removedSlugs = [
      ...new Set(
        beforeHeadings
          .map((heading) => heading.slug)
          .filter((slug) => slug !== '' && !kept.has(slug) && !renamed.has(slug)),
      ),
    ];
    return { renames, removedSlugs };
  } catch {
    return none;
  }
}

function listWithMore(items: readonly string[], max: number, joiner: string): string {
  if (items.length <= max) return items.join(joiner);
  return `${items.slice(0, max).join(joiner)} and ${items.length - max} more`;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function headingLinksUpdatedWarning(
  docNames: readonly string[],
  displayPath: (docName: string) => string,
): HeadingLinksUpdatedWarning | undefined {
  if (docNames.length === 0) return undefined;
  const paths = docNames.map(displayPath);
  return {
    kind: 'heading-links-updated',
    docNames: [...docNames],
    message: `Updated links to renamed headings in: ${listWithMore(paths, LISTED_PAGES_MAX, ', ')}`,
  };
}

export function headingLinksMissingWarning(
  missing: MissingHeadingLinks,
): HeadingLinksMissingWarning | undefined {
  const headings = missing.headings.filter((entry) => entry.links > 0);
  if (headings.length === 0) return undefined;
  const links = headings.reduce((sum, entry) => sum + entry.links, 0);
  const anchors = headings.map((entry) => `#${entry.slug}`);
  const named =
    anchors.length === 1
      ? anchors[0]
      : anchors.length <= LISTED_HEADINGS_MAX
        ? `${anchors.slice(0, -1).join(', ')} and ${anchors.at(-1)}`
        : listWithMore(anchors, LISTED_HEADINGS_MAX, ', ');
  const verb = links === 1 ? 'points' : 'point';
  const exists = headings.length === 1 ? 'exists' : 'exist';
  return {
    kind: 'heading-links-missing',
    headings: headings.map(({ slug, links, pages }) => ({ slug, links, pages })),
    message: `${plural(links, 'link', 'links')} in ${plural(missing.pages, 'page', 'pages')} ${verb} to ${named}, which no longer ${exists}`,
  };
}

export function headingLinksNotUpdatedWarning(
  renames: readonly HeadingSlugChange[],
): HeadingLinksNotUpdatedWarning {
  const changes = renames.map((change) => `#${change.fromSlug} → #${change.toSlug}`);
  return {
    kind: 'heading-links-not-updated',
    message: `Links to renamed headings may not all have been updated (${listWithMore(changes, LISTED_RENAMES_MAX, ', ')}); the write itself landed.`,
  };
}

export function createAgentHeadingLinkFollower(
  deps: AgentHeadingLinkDeps,
): FollowAgentHeadingRenames {
  return async ({ docName, before, after, actor }) => {
    const { renames, removedSlugs } = headingChangesBetween(before, after);
    const warnings: HeadingLinksWarning[] = [];
    if (renames.length > 0) {
      const rename: HeadingRename = { docName, renames };
      const origin: HeadingRenameOrigin = actor.kind === 'agent' ? 'agent' : 'editor';
      try {
        const { rewrittenDocs } = await deps.performHeadingRename(rename, {
          includeSourcePage: true,
          origin,
        });
        const rewrittenDocNames = rewrittenDocs.map((entry) => entry.docName);
        if (rewrittenDocNames.length > 0) {
          deps.recordHeadingRenameWrite(rename, rewrittenDocNames, actor, origin);
        }
        const updated = headingLinksUpdatedWarning(
          rewrittenDocNames.filter((name) => name !== docName),
          deps.displayPath,
        );
        if (updated) warnings.push(updated);
      } catch (err) {
        deps.warn(
          { err, docName, renames: renames.length },
          '[agent-heading-links] updating links to renamed headings failed',
        );
        warnings.push(headingLinksNotUpdatedWarning(renames));
      }
    }
    if (removedSlugs.length > 0) {
      try {
        const missing = headingLinksMissingWarning(
          await deps.countMissingHeadingLinks(docName, removedSlugs),
        );
        if (missing) warnings.push(missing);
      } catch (err) {
        deps.warn(
          { err, docName, removed: removedSlugs.length },
          '[agent-heading-links] counting links to removed headings failed',
        );
      }
    }
    return warnings;
  };
}
