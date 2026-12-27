import { posix } from 'node:path';
import {
  encodeHrefPath,
  encodeHrefPathSegment,
  getWikiLinkText,
  type HeadingRenameOrigin,
  type HeadingSlugChange,
  isExternalHref,
  type JsxSrcRefTagSpec,
  prependFrontmatter,
  rawSegmentOr,
  resolveAssetProjectPath,
  resolveInternalHref,
  resolveName,
  resolveWikiLinkTargetDocName,
  stripFrontmatter,
  toWikiLinkSlug,
  type WikiLinkLookupIndex,
} from '@gitquire/core';
import { namesClash } from '@gitquire/core/gitquire/naming';
import type { Nodes as MdastNodes } from 'mdast';
import {
  createJsxSrcAttrRe,
  readJsxSrcRefTagAt,
  resolveJsxSrcRefTarget,
} from './jsx-src-ref-tags.ts';
import {
  type ReadWikiLinkOptions,
  readMarkdownLinkAt,
  readWikiLinkAt,
  type WikiLinkMatch,
} from './link-syntax.ts';
import { mdManager } from './md-manager.ts';
import { buildProjectWikiLinkLookup } from './project-wiki-link-lookup.ts';

interface FenceState {
  char: '`' | '~';
  length: number;
}

export interface RenameRewriteResult {
  markdown: string;
  rewrites: number;
}

function matchFence(line: string): FenceState | null {
  const match = /^\s{0,3}([`~]{3,})/.exec(line);
  if (!match) return null;
  const fence = match[1];
  const char = fence[0];
  if (char !== '`' && char !== '~') return null;
  return { char, length: fence.length };
}

function isFenceClose(line: string, fence: FenceState): boolean {
  return new RegExp(`^\\s{0,3}\\${fence.char}{${fence.length},}\\s*$`).test(line);
}

function leadingMarkdownPrefixLength(line: string): number {
  const match = /^\s{0,3}(?:#{1,6}\s+|>\s+|(?:[-+*]|\d+[.)])\s+)/.exec(line);
  return match ? match[0].length : 0;
}

function readInlineCode(line: string, start: number): { nextIndex: number } | null {
  let runLength = 0;
  while (line[start + runLength] === '`') runLength++;
  if (runLength === 0) return null;
  const openEnd = start + runLength;

  let i = openEnd;
  while (i < line.length) {
    if (line[i] !== '`') {
      i++;
      continue;
    }
    let closeLen = 0;
    while (line[i + closeLen] === '`') closeLen++;
    if (closeLen === runLength) {
      return { nextIndex: i + runLength };
    }
    i += closeLen;
  }

  return { nextIndex: openEnd };
}

function readWikiLink(
  line: string,
  start: number,
  options?: ReadWikiLinkOptions,
): {
  target: string;
  targetRaw: string;
  alias: string | null;
  aliasRaw: string | null;
  anchor: string | null;
  anchorRaw: string | null;
  nextIndex: number;
} | null {
  const match = readWikiLinkAt(line, start, options);
  if (!match) return null;
  return {
    target: match.target,
    targetRaw: match.targetRaw,
    alias: match.alias,
    aliasRaw: match.aliasRaw,
    anchor: match.anchor,
    anchorRaw: match.anchorRaw,
    nextIndex: match.end,
  };
}

interface WikiLinkOrEmbed {
  target: string;
  targetRaw: string;
  alias: string | null;
  aliasRaw: string | null;
  anchor: string | null;
  anchorRaw: string | null;
  nextIndex: number;
  embed: boolean;
}

function readWikiLinkOrEmbed(line: string, start: number): WikiLinkOrEmbed | null {
  const match = readWikiLinkAt(line, start);
  if (!match) return null;
  return {
    target: match.target,
    targetRaw: match.targetRaw,
    alias: match.alias,
    aliasRaw: match.aliasRaw,
    anchor: match.anchor,
    anchorRaw: match.anchorRaw,
    nextIndex: match.end,
    embed: match.embed,
  };
}

function readMarkdownLink(
  line: string,
  start: number,
): {
  text: string;
  hrefRaw: string;
  href: string;
  titleSuffix: string;
  nextIndex: number;
} | null {
  const match = readMarkdownLinkAt(line, start);
  if (!match || match.image) return null;
  return {
    text: match.label,
    hrefRaw: match.hrefRaw,
    href: match.href,
    titleSuffix: match.titleSuffix,
    nextIndex: match.end,
  };
}

function readImageRef(
  line: string,
  start: number,
): {
  alt: string;
  hrefRaw: string;
  href: string;
  titleSuffix: string;
  nextIndex: number;
} | null {
  const match = readMarkdownLinkAt(line, start);
  if (!match?.image) return null;
  return {
    alt: match.label,
    hrefRaw: match.hrefRaw,
    href: match.href,
    titleSuffix: match.titleSuffix,
    nextIndex: match.end,
  };
}

function splitLines(markdown: string): Array<{ line: string; ending: string }> {
  const parts = markdown.split(/(\r\n|\r|\n)/);
  const lines: Array<{ line: string; ending: string }> = [];

  for (let i = 0; i < parts.length; i += 2) {
    lines.push({
      line: parts[i] ?? '',
      ending: parts[i + 1] ?? '',
    });
  }

  return lines;
}

function gfmTableRows(markdown: string): ReadonlySet<number> {
  const rows = new Set<number>();
  if (!markdown.includes('|')) return rows;
  const visit = (node: MdastNodes): void => {
    if (node.type === 'table' && node.position) {
      for (let line = node.position.start.line; line <= node.position.end.line; line++)
        rows.add(line - 1);
    }
    if ('children' in node) for (const child of node.children) visit(child);
  };
  visit(mdManager.parseToMdast(markdown));
  return rows;
}

type WikiLinkRenameSegments = Pick<
  WikiLinkMatch,
  'targetRaw' | 'anchor' | 'anchorRaw' | 'alias' | 'aliasRaw'
>;

function renderWikiLinkSegments(
  segments: WikiLinkRenameSegments,
  nextTarget: string,
  escapeAliasSeparator = false,
): string {
  let out = `[[${nextTarget}`;
  const anchorRaw = segments.anchorRaw;
  const anchorSegmentSurvived = anchorRaw !== null && anchorRaw.trim() !== '';
  if (segments.anchor) {
    out += `#${rawSegmentOr(anchorRaw, segments.anchor, 'separatorAdjacent')}`;
  } else if (anchorSegmentSurvived) {
    const emptyAnchorRaw = rawSegmentOr(anchorRaw, '', 'separatorAdjacent');
    if (emptyAnchorRaw.length > 0) out += `#${emptyAnchorRaw}`;
  }
  const alias = segments.alias
    ? rawSegmentOr(segments.aliasRaw, segments.alias, 'alias')
    : rawSegmentOr(segments.aliasRaw, '', 'alias');
  if (alias.length > 0) {
    if (!anchorSegmentSurvived && segments.targetRaw.trim().endsWith('\\')) out += '\\';
    out += escapeAliasSeparator ? `\\|${alias.replaceAll('|', '\\|')}` : `|${alias}`;
  }
  return `${out}]]`;
}

function rewriteWikiLinksInLine(
  line: string,
  oldDocName: string,
  newDocName: string,
  rewriteTarget?: (
    link: WikiLinkRenameSegments & { target: string },
    inTable: () => boolean,
  ) => string | null,
  inTable: () => boolean = () => false,
  samePageLinks = false,
): RenameRewriteResult {
  let rewritten = '';
  let rewrites = 0;
  let idx = 0;
  const prefixLength = leadingMarkdownPrefixLength(line);

  if (prefixLength > 0) {
    rewritten += line.slice(0, prefixLength);
    idx = prefixLength;
  }

  while (idx < line.length) {
    if (line[idx] === '\\' && idx + 1 < line.length) {
      rewritten += line.slice(idx, idx + 2);
      idx += 2;
      continue;
    }

    if (line[idx] === '`') {
      const inlineCode = readInlineCode(line, idx);
      if (inlineCode) {
        rewritten += line.slice(idx, inlineCode.nextIndex);
        idx = inlineCode.nextIndex;
        continue;
      }
    }

    if (line[idx] === '[' && line[idx + 1] === '[') {
      const wikiLink = readWikiLink(line, idx, { samePage: samePageLinks && !!rewriteTarget });
      if (wikiLink) {
        const replacement = rewriteTarget
          ? rewriteTarget(wikiLink, inTable)
          : wikiLink.target === oldDocName
            ? renderWikiLinkSegments(wikiLink, newDocName)
            : null;
        if (replacement !== null) {
          rewritten += replacement;
          rewrites++;
        } else {
          rewritten += line.slice(idx, wikiLink.nextIndex);
        }
        idx = wikiLink.nextIndex;
        continue;
      }
    }

    rewritten += line[idx];
    idx++;
  }

  return { markdown: rewritten, rewrites };
}

function recomputeRelativeImageHref(
  originalHref: string,
  oldSourceDocName: string,
  newSourceDocName: string,
): string | null {
  const hashIdx = originalHref.indexOf('#');
  const hashSuffix = hashIdx >= 0 ? originalHref.slice(hashIdx) : '';
  const beforeHash = hashIdx >= 0 ? originalHref.slice(0, hashIdx) : originalHref;
  const queryIdx = beforeHash.indexOf('?');
  const querySuffix = queryIdx >= 0 ? beforeHash.slice(queryIdx) : '';
  const pathPart = queryIdx >= 0 ? beforeHash.slice(0, queryIdx) : beforeHash;

  if (pathPart.startsWith('/') || pathPart.startsWith('//')) return null;
  if (isExternalHref(pathPart)) return null;

  const oldDir = posix.dirname(oldSourceDocName);
  const newDir = posix.dirname(newSourceDocName);
  if (oldDir === newDir) return null;

  const oldDirAnchored = oldDir === '.' ? '/' : `/${oldDir}/`;
  const assetFromRoot = posix.resolve(oldDirAnchored, pathPart).slice(1);

  let newRef = posix.relative(newDir === '.' ? '' : newDir, assetFromRoot);
  newRef ||= posix.basename(assetFromRoot);

  if (pathPart.startsWith('./') && !newRef.startsWith('./') && !newRef.startsWith('../')) {
    newRef = `./${newRef}`;
  }

  return `${newRef}${querySuffix}${hashSuffix}`;
}

function splitHrefPathAndSuffix(href: string): {
  pathPart: string;
  suffix: string;
} {
  const hashIndex = href.indexOf('#');
  const hashSuffix = hashIndex >= 0 ? href.slice(hashIndex) : '';
  const beforeHash = hashIndex >= 0 ? href.slice(0, hashIndex) : href;
  const queryIndex = beforeHash.indexOf('?');
  const querySuffix = queryIndex >= 0 ? beforeHash.slice(queryIndex) : '';
  const pathPart = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash;
  return { pathPart, suffix: `${querySuffix}${hashSuffix}` };
}

function buildAssetHrefFromSource(
  originalHref: string,
  sourceDocName: string,
  newAssetPath: string,
  options: { encodePath?: boolean } = {},
): string {
  const encodePath = options.encodePath ?? true;
  const formatPath = (path: string) => (encodePath ? encodeHrefPath(path) : path);
  const { pathPart, suffix } = splitHrefPathAndSuffix(originalHref);
  if (pathPart.startsWith('/')) return `/${formatPath(newAssetPath)}${suffix}`;

  const sourceDir = posix.dirname(sourceDocName);
  let nextHref = posix.relative(sourceDir === '.' ? '' : sourceDir, newAssetPath);
  nextHref ||= posix.basename(newAssetPath);

  if (pathPart.startsWith('./') && !nextHref.startsWith('./') && !nextHref.startsWith('../')) {
    nextHref = `./${nextHref}`;
  }

  return `${formatPath(nextHref)}${suffix}`;
}

function rewriteAssetHrefForRename(
  originalHref: string,
  sourceDocName: string,
  oldAssetPath: string,
  newAssetPath: string,
  options: { literal: boolean; encodePath?: boolean },
): string | null {
  const resolved = resolveAssetProjectPath(originalHref, sourceDocName, {
    literal: options.literal,
  });
  if (resolved !== oldAssetPath) return null;
  return buildAssetHrefFromSource(originalHref, sourceDocName, newAssetPath, options);
}

function recomputeRelativeMarkdownHref(
  originalHref: string,
  sourceDocName: string,
  newDocName: string,
): string {
  const hashIndex = originalHref.indexOf('#');
  const hashSuffix = hashIndex >= 0 ? originalHref.slice(hashIndex) : '';
  const beforeHash = hashIndex >= 0 ? originalHref.slice(0, hashIndex) : originalHref;
  const queryIndex = beforeHash.indexOf('?');
  const querySuffix = queryIndex >= 0 ? beforeHash.slice(queryIndex) : '';
  const pathPart = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash;

  const keepsRootPrefix = pathPart.startsWith('/');
  const sourceDir = posix.dirname(sourceDocName);
  let relativePath = keepsRootPrefix
    ? `/${encodeHrefPath(newDocName)}`
    : encodeHrefPath(posix.relative(sourceDir === '.' ? '' : sourceDir, newDocName));
  relativePath ||= encodeHrefPathSegment(posix.basename(newDocName));

  if (pathPart.endsWith('.mdx')) {
    relativePath += '.mdx';
  } else if (pathPart.endsWith('.md')) {
    relativePath += '.md';
  }

  if (
    !keepsRootPrefix &&
    pathPart.startsWith('./') &&
    !relativePath.startsWith('./') &&
    !relativePath.startsWith('../')
  ) {
    relativePath = `./${relativePath}`;
  }

  return `${relativePath}${querySuffix}${hashSuffix}`;
}

export type CanonicalDocName = (docName: string) => string;

const exactDocName: CanonicalDocName = (docName) => docName;

type MarkdownHrefRewrite = (
  href: string,
  resolved: { docName: string; anchor: string | null },
) => string | null;

function samePageHref(
  href: string,
  sourceDocName: string,
): { docName: string; anchor: string } | null {
  const trimmed = href.trim();
  if (!trimmed.startsWith('#') || trimmed.length === 1) return null;
  return { docName: sourceDocName, anchor: trimmed.slice(1) };
}

function rewriteMarkdownLinksInLine(
  line: string,
  sourceDocName: string,
  oldDocName: string,
  newDocName: string,
  canonical: CanonicalDocName,
  rewriteHref?: MarkdownHrefRewrite,
  rewriteAssetHref?: (href: string) => string | null,
): RenameRewriteResult {
  let rewritten = '';
  let rewrites = 0;
  let idx = 0;
  const prefixLength = leadingMarkdownPrefixLength(line);

  if (prefixLength > 0) {
    rewritten += line.slice(0, prefixLength);
    idx = prefixLength;
  }

  while (idx < line.length) {
    if (line[idx] === '\\' && idx + 1 < line.length) {
      rewritten += line.slice(idx, idx + 2);
      idx += 2;
      continue;
    }

    if (line[idx] === '`') {
      const inlineCode = readInlineCode(line, idx);
      if (inlineCode) {
        rewritten += line.slice(idx, inlineCode.nextIndex);
        idx = inlineCode.nextIndex;
        continue;
      }
    }

    if (line[idx] === '[' && line[idx + 1] === '[') {
      const wikiLink = readWikiLink(line, idx);
      if (wikiLink) {
        rewritten += line.slice(idx, wikiLink.nextIndex);
        idx = wikiLink.nextIndex;
        continue;
      }
    }

    if (line[idx] === '!' && line[idx + 1] === '[') {
      const imageRef = readImageRef(line, idx);
      if (imageRef) {
        const isContainingDocMove = sourceDocName === oldDocName && oldDocName !== newDocName;
        const nextHref = rewriteAssetHref
          ? rewriteAssetHref(imageRef.href)
          : isContainingDocMove
            ? recomputeRelativeImageHref(imageRef.href, oldDocName, newDocName)
            : null;
        if (nextHref !== null) {
          const hrefRaw =
            imageRef.hrefRaw.startsWith('<') && imageRef.hrefRaw.endsWith('>')
              ? `<${nextHref}>`
              : nextHref;
          rewritten += `![${imageRef.alt}](${hrefRaw}${imageRef.titleSuffix})`;
          rewrites++;
        } else {
          rewritten += line.slice(idx, imageRef.nextIndex);
        }
        idx = imageRef.nextIndex;
        continue;
      }
    }

    if (line[idx] === '[') {
      const markdownLink = readMarkdownLink(line, idx);
      if (markdownLink) {
        const resolved = resolveInternalHref(markdownLink.href, sourceDocName);
        if (rewriteHref) {
          const target = resolved ?? samePageHref(markdownLink.href, sourceDocName);
          const nextHref =
            target === null
              ? (rewriteAssetHref?.(markdownLink.href) ?? null)
              : rewriteHref(markdownLink.href, {
                  docName: canonical(target.docName),
                  anchor: target.anchor,
                });
          if (nextHref !== null) {
            const hrefRaw =
              markdownLink.hrefRaw.startsWith('<') && markdownLink.hrefRaw.endsWith('>')
                ? `<${nextHref}>`
                : nextHref;
            rewritten += `[${markdownLink.text}](${hrefRaw}${markdownLink.titleSuffix})`;
            rewrites++;
          } else {
            rewritten += line.slice(idx, markdownLink.nextIndex);
          }
          idx = markdownLink.nextIndex;
          continue;
        }
        if (resolved !== null && canonical(resolved.docName) === oldDocName) {
          const nextHref = recomputeRelativeMarkdownHref(
            markdownLink.href,
            sourceDocName,
            newDocName,
          );
          const hrefRaw =
            markdownLink.hrefRaw.startsWith('<') && markdownLink.hrefRaw.endsWith('>')
              ? `<${nextHref}>`
              : nextHref;
          rewritten += `[${markdownLink.text}](${hrefRaw}${markdownLink.titleSuffix})`;
          rewrites++;
        } else {
          rewritten += line.slice(idx, markdownLink.nextIndex);
        }
        idx = markdownLink.nextIndex;
        continue;
      }
    }

    rewritten += line[idx];
    idx++;
  }

  return { markdown: rewritten, rewrites };
}

function renderWikiLinkOrEmbed(link: WikiLinkOrEmbed, target: string): string {
  return `${link.embed ? '!' : ''}${renderWikiLinkSegments(link, target)}`;
}

const HTML_ASSET_ATTR_RE =
  /(\s(?:href|src)\s*=\s*)(?:"([^"\n]*)"|'([^'\n]*)'|“([^”\n]*)”|([^\s"'=<>`]+))/gi;

function rewriteHtmlAssetAttrsInTag(
  tag: string,
  sourceDocName: string,
  oldAssetPath: string,
  newAssetPath: string,
): RenameRewriteResult {
  let rewrites = 0;
  const markdown = tag.replace(HTML_ASSET_ATTR_RE, (whole, prefix, double, single, curly, bare) => {
    const value = double ?? single ?? curly ?? bare;
    if (typeof value !== 'string') return whole;
    const nextHref = rewriteAssetHrefForRename(value, sourceDocName, oldAssetPath, newAssetPath, {
      literal: false,
    });
    if (nextHref === null) return whole;
    rewrites++;
    if (double !== undefined) return `${prefix}"${nextHref}"`;
    if (single !== undefined) return `${prefix}'${nextHref}'`;
    if (curly !== undefined) return `${prefix}“${nextHref}”`;
    return `${prefix}${nextHref}`;
  });
  return { markdown, rewrites };
}

function rewriteAssetReferencesInLine(
  line: string,
  sourceDocName: string,
  oldAssetPath: string,
  newAssetPath: string,
): RenameRewriteResult {
  let rewritten = '';
  let rewrites = 0;
  let idx = 0;
  const prefixLength = leadingMarkdownPrefixLength(line);

  if (prefixLength > 0) {
    rewritten += line.slice(0, prefixLength);
    idx = prefixLength;
  }

  while (idx < line.length) {
    if (line[idx] === '\\' && idx + 1 < line.length) {
      rewritten += line.slice(idx, idx + 2);
      idx += 2;
      continue;
    }

    if (line[idx] === '`') {
      const inlineCode = readInlineCode(line, idx);
      if (inlineCode) {
        rewritten += line.slice(idx, inlineCode.nextIndex);
        idx = inlineCode.nextIndex;
        continue;
      }
    }

    const wikiLink = readWikiLinkOrEmbed(line, idx);
    if (wikiLink) {
      const nextTarget = rewriteAssetHrefForRename(
        wikiLink.target,
        sourceDocName,
        oldAssetPath,
        newAssetPath,
        { literal: true, encodePath: false },
      );
      if (nextTarget !== null) {
        rewritten += renderWikiLinkOrEmbed(wikiLink, nextTarget);
        rewrites++;
      } else {
        rewritten += line.slice(idx, wikiLink.nextIndex);
      }
      idx = wikiLink.nextIndex;
      continue;
    }

    if (line.startsWith('<!--', idx)) {
      const commentEnd = line.indexOf('-->', idx + 4);
      if (commentEnd === -1) {
        rewritten += line.slice(idx);
        break;
      }
      rewritten += line.slice(idx, commentEnd + 3);
      idx = commentEnd + 3;
      continue;
    }

    if (line[idx] === '<') {
      const tagEnd = line.indexOf('>', idx + 1);
      if (tagEnd !== -1) {
        const tag = line.slice(idx, tagEnd + 1);
        const htmlRewrite = rewriteHtmlAssetAttrsInTag(
          tag,
          sourceDocName,
          oldAssetPath,
          newAssetPath,
        );
        if (htmlRewrite.rewrites > 0) {
          rewritten += htmlRewrite.markdown;
          rewrites += htmlRewrite.rewrites;
          idx = tagEnd + 1;
          continue;
        }
      }
    }

    if (line[idx] === '!' && line[idx + 1] === '[') {
      const imageRef = readImageRef(line, idx);
      if (imageRef) {
        const nextHref = rewriteAssetHrefForRename(
          imageRef.href,
          sourceDocName,
          oldAssetPath,
          newAssetPath,
          { literal: false },
        );
        if (nextHref !== null) {
          const hrefRaw =
            imageRef.hrefRaw.startsWith('<') && imageRef.hrefRaw.endsWith('>')
              ? `<${nextHref}>`
              : nextHref;
          rewritten += `![${imageRef.alt}](${hrefRaw}${imageRef.titleSuffix})`;
          rewrites++;
        } else {
          rewritten += line.slice(idx, imageRef.nextIndex);
        }
        idx = imageRef.nextIndex;
        continue;
      }
    }

    if (line[idx] === '[') {
      const markdownLink = readMarkdownLink(line, idx);
      if (markdownLink) {
        const nextHref = rewriteAssetHrefForRename(
          markdownLink.href,
          sourceDocName,
          oldAssetPath,
          newAssetPath,
          { literal: false },
        );
        if (nextHref !== null) {
          const hrefRaw =
            markdownLink.hrefRaw.startsWith('<') && markdownLink.hrefRaw.endsWith('>')
              ? `<${nextHref}>`
              : nextHref;
          rewritten += `[${markdownLink.text}](${hrefRaw}${markdownLink.titleSuffix})`;
          rewrites++;
        } else {
          rewritten += line.slice(idx, markdownLink.nextIndex);
        }
        idx = markdownLink.nextIndex;
        continue;
      }
    }

    rewritten += line[idx];
    idx++;
  }

  return { markdown: rewritten, rewrites };
}

function relativeJsxSrcRef(
  anchorDocName: string,
  targetDocName: string,
  originalValue: string,
): string {
  const anchorDir = posix.dirname(anchorDocName);
  let ref = posix.relative(anchorDir === '.' ? '' : anchorDir, targetDocName);
  ref ||= posix.basename(targetDocName);
  if (originalValue.startsWith('./') && !ref.startsWith('./') && !ref.startsWith('../')) {
    ref = `./${ref}`;
  }
  return ref;
}

function rewriteJsxSrcAttrValue(
  spec: JsxSrcRefTagSpec,
  value: string,
  sourceDocName: string,
  oldDocName: string,
  newDocName: string,
  canonical: CanonicalDocName,
): string | null {
  const next = computeNextJsxSrcAttrValue(
    spec,
    value,
    sourceDocName,
    oldDocName,
    newDocName,
    canonical,
  );
  if (next !== null && /["'<>]/.test(next)) return null;
  return next;
}

function computeNextJsxSrcAttrValue(
  spec: JsxSrcRefTagSpec,
  value: string,
  sourceDocName: string,
  oldDocName: string,
  newDocName: string,
  canonical: CanonicalDocName,
): string | null {
  if (spec.resolution === 'bare-doc-name') {
    return canonical(value) === oldDocName ? newDocName : null;
  }
  const resolved = resolveJsxSrcRefTarget(spec, value, sourceDocName);
  if (resolved === null) return null;
  const pointsAtRenamed = canonical(resolved) === oldDocName;
  const isContainingDocMove = sourceDocName === oldDocName && oldDocName !== newDocName;
  if (!pointsAtRenamed && !isContainingDocMove) return null;
  const target = pointsAtRenamed ? newDocName : resolved;
  if (value.startsWith('/')) {
    return pointsAtRenamed ? `/${target}` : null;
  }
  const anchorDocName = isContainingDocMove ? newDocName : sourceDocName;
  const candidate = relativeJsxSrcRef(anchorDocName, target, value);
  const next =
    resolveJsxSrcRefTarget(spec, candidate, anchorDocName) === target ? candidate : `/${target}`;
  return next === value ? null : next;
}

function rewriteJsxSrcRefsInLine(
  line: string,
  sourceDocName: string,
  oldDocName: string,
  newDocName: string,
  canonical: CanonicalDocName,
): RenameRewriteResult {
  let rewritten = '';
  let rewrites = 0;
  let idx = 0;

  while (idx < line.length) {
    if (line[idx] === '\\' && idx + 1 < line.length) {
      rewritten += line.slice(idx, idx + 2);
      idx += 2;
      continue;
    }

    if (line[idx] === '`') {
      const inlineCode = readInlineCode(line, idx);
      if (inlineCode) {
        rewritten += line.slice(idx, inlineCode.nextIndex);
        idx = inlineCode.nextIndex;
        continue;
      }
    }

    if (line[idx] === '<') {
      const tag = readJsxSrcRefTagAt(line, idx);
      if (tag) {
        const attrRe = createJsxSrcAttrRe(tag.spec.attrName);
        const newAttrs = tag.attrs.replace(attrRe, (whole, prefix, quote, value) => {
          const nextValue = rewriteJsxSrcAttrValue(
            tag.spec,
            value,
            sourceDocName,
            oldDocName,
            newDocName,
            canonical,
          );
          if (nextValue === null) return whole;
          rewrites++;
          return `${prefix}${quote}${nextValue}${quote}`;
        });
        rewritten += `<${tag.spec.tagName}${newAttrs}/>`;
        idx += tag.matchLength;
        continue;
      }
    }

    rewritten += line[idx];
    idx++;
  }

  return { markdown: rewritten, rewrites };
}

export function rewriteJsxSrcRefsForDocumentRename(
  markdown: string,
  sourceDocName: string,
  oldDocName: string,
  newDocName: string,
  canonical: CanonicalDocName = exactDocName,
): RenameRewriteResult {
  let fence: FenceState | null = null;
  let rewrites = 0;

  const rewrittenMarkdown = splitLines(markdown)
    .map(({ line, ending }) => {
      if (fence) {
        if (isFenceClose(line, fence)) {
          fence = null;
        }
        return `${line}${ending}`;
      }

      const nextFence = matchFence(line);
      if (nextFence) {
        fence = nextFence;
        return `${line}${ending}`;
      }

      const rewrittenLine = rewriteJsxSrcRefsInLine(
        line,
        sourceDocName,
        oldDocName,
        newDocName,
        canonical,
      );
      rewrites += rewrittenLine.rewrites;
      return `${rewrittenLine.markdown}${ending}`;
    })
    .join('');

  return { markdown: rewrittenMarkdown, rewrites };
}

export interface WikiRenameContext {
  readonly before: WikiLinkLookupIndex;
  readonly after: WikiLinkLookupIndex;
  readonly renames: ReadonlyMap<string, string>;
  readonly linksShowNewName: boolean;
}

export function createWikiRenameContext(
  docNames: Iterable<string>,
  renameMap: ReadonlyMap<string, string>,
  linksShowNewName = false,
): WikiRenameContext {
  const renames = new Map(renameMap);
  const before = buildProjectWikiLinkLookup(docNames);
  const after = buildProjectWikiLinkLookup(
    [...before.pages].map((page) => renames.get(page) ?? page),
  );
  return { before, after, renames, linksShowNewName };
}

function leafOf(docName: string): string {
  return docName.slice(docName.lastIndexOf('/') + 1);
}

function targetShowingNewName(
  target: string,
  desired: string,
  context: WikiRenameContext,
): string | null {
  if (!context.linksShowNewName) return null;
  const original = resolveWikiLinkTargetDocName(target, context.before);
  if (original === undefined || leafOf(original) === leafOf(desired)) return null;
  if (target.trim().includes('/') || !namesClash(target.trim(), leafOf(original), false))
    return null;
  const name = leafOf(desired);
  return resolveWikiLinkTargetDocName(name, context.after) === desired ? name : null;
}

export function canonicalDocNameBeforeRename(context: WikiRenameContext): CanonicalDocName {
  return (docName) => resolveName(context.before.pages, docName) ?? docName;
}

export function wikiLinkRenameDestination(
  target: string,
  context: WikiRenameContext,
): string | null {
  const originalTarget = resolveWikiLinkTargetDocName(target, context.before);
  if (originalTarget === undefined) return null;
  const desired = context.renames.get(originalTarget) ?? originalTarget;
  return resolveWikiLinkTargetDocName(target, context.after) === desired ? null : desired;
}

export function rewriteWikiLinksForRenameMap(
  markdown: string,
  context: WikiRenameContext,
  onRewrite?: (originalTarget: string) => void,
): RenameRewriteResult {
  return rewriteWikiLinksForDocumentRename(markdown, '', '', (link, inTable) => {
    const desired = wikiLinkRenameDestination(link.target, context);
    if (desired === null) return null;
    if (onRewrite) {
      const originalTarget = resolveWikiLinkTargetDocName(link.target, context.before);
      if (originalTarget !== undefined) onRewrite(originalTarget);
    }
    const suffix = link.target.match(/\.(md|mdx)$/i)?.[0];
    const withSuffix = suffix ? `${desired}${suffix}` : desired;
    const nextTarget =
      resolveWikiLinkTargetDocName(withSuffix, context.after) === desired ? withSuffix : desired;
    if (link.alias) return renderWikiLinkSegments(link, nextTarget);
    const newName = targetShowingNewName(link.target, desired, context);
    if (newName !== null) return renderWikiLinkSegments(link, newName);
    const display = getWikiLinkText({ target: link.target, alias: null, anchor: link.anchor });
    return renderWikiLinkSegments(
      { ...link, alias: display, aliasRaw: display },
      nextTarget,
      inTable(),
    );
  });
}

export function rewriteWikiLinksForDocumentRename(
  markdown: string,
  oldDocName: string,
  newDocName: string,
  rewriteTarget?: (
    link: WikiLinkRenameSegments & { target: string },
    inTable: () => boolean,
  ) => string | null,
  options: { samePageLinks?: boolean } = {},
): RenameRewriteResult {
  let fence: FenceState | null = null;
  let rewrites = 0;
  const lines = splitLines(markdown);
  let tableRows: ReadonlySet<number> | undefined;

  const rewrittenMarkdown = lines
    .map(({ line, ending }, row) => {
      if (fence) {
        if (isFenceClose(line, fence)) {
          fence = null;
        }
        return `${line}${ending}`;
      }

      const nextFence = matchFence(line);
      if (nextFence) {
        fence = nextFence;
        return `${line}${ending}`;
      }

      const rewrittenLine = rewriteWikiLinksInLine(
        line,
        oldDocName,
        newDocName,
        rewriteTarget,
        () => {
          tableRows ??= gfmTableRows(markdown);
          return tableRows.has(row);
        },
        options.samePageLinks === true,
      );
      rewrites += rewrittenLine.rewrites;
      return `${rewrittenLine.markdown}${ending}`;
    })
    .join('');

  return { markdown: rewrittenMarkdown, rewrites };
}

export function rewriteMarkdownLinksForDocumentRename(
  markdown: string,
  sourceDocName: string,
  oldDocName: string,
  newDocName: string,
  canonical: CanonicalDocName = exactDocName,
): RenameRewriteResult {
  let fence: FenceState | null = null;
  let rewrites = 0;

  const rewrittenMarkdown = splitLines(markdown)
    .map(({ line, ending }) => {
      if (fence) {
        if (isFenceClose(line, fence)) {
          fence = null;
        }
        return `${line}${ending}`;
      }

      const nextFence = matchFence(line);
      if (nextFence) {
        fence = nextFence;
        return `${line}${ending}`;
      }

      const rewrittenLine = rewriteMarkdownLinksInLine(
        line,
        sourceDocName,
        oldDocName,
        newDocName,
        canonical,
      );
      rewrites += rewrittenLine.rewrites;
      return `${rewrittenLine.markdown}${ending}`;
    })
    .join('');

  return { markdown: rewrittenMarkdown, rewrites };
}

export interface HeadingRename {
  docName: string;
  renames: readonly HeadingSlugChange[];
}

export interface HeadingRenameOptions {
  includeSourcePage?: boolean;
  origin?: HeadingRenameOrigin;
}

const HEADING_RENAME_SUBJECT_SUFFIXES: Record<HeadingRenameOrigin, string | null> = {
  editor: null,
  'source-mode': 'in source mode',
  agent: 'by an agent',
  git: 'in Git',
};

export function headingRenameCommitSubject(
  rename: HeadingRename,
  origin: HeadingRenameOrigin = 'editor',
): string {
  const changes = rename.renames
    .map((change) => `${rename.docName}#${change.fromSlug} → #${change.toSlug}`)
    .join(', ');
  const label = HEADING_RENAME_SUBJECT_SUFFIXES[origin];
  return label === null ? `Renamed ${changes}` : `Renamed ${changes} ${label}`;
}

const WIKI_ANCHOR_UNSAFE_RE = /[[\]|#\\`\n\r]/;

function decodeAnchor(anchor: string): string {
  try {
    return decodeURIComponent(anchor);
  } catch {
    return anchor;
  }
}

export function anchorNamesHeading(anchor: string, slug: string): boolean {
  const trimmed = anchor.trim();
  return trimmed === slug || toWikiLinkSlug(decodeAnchor(trimmed)) === slug;
}

function changeFor(anchor: string, rename: HeadingRename): HeadingSlugChange | undefined {
  return (
    rename.renames.find((change) => anchor.trim() === change.fromSlug) ??
    rename.renames.find((change) => anchorNamesHeading(anchor, change.fromSlug))
  );
}

function nextWikiAnchor(anchor: string, change: HeadingSlugChange): string {
  if (anchor.trim() === change.fromSlug) return change.toSlug;
  const text = change.toText.trim();
  return text !== '' && !WIKI_ANCHOR_UNSAFE_RE.test(text) && toWikiLinkSlug(text) === change.toSlug
    ? text
    : change.toSlug;
}

function replaceHrefFragment(href: string, slug: string): string {
  const hashAt = href.indexOf('#');
  const base = hashAt < 0 ? href : href.slice(0, hashAt);
  return `${base}#${encodeHrefPathSegment(slug)}`;
}

export function rewriteHeadingLinks(
  markdown: string,
  sourceDocName: string,
  rename: HeadingRename,
  lookup: WikiLinkLookupIndex,
  options: { includeSourcePage?: boolean } = {},
): RenameRewriteResult {
  const samePage = sourceDocName === rename.docName;
  if (samePage && options.includeSourcePage !== true) return { markdown, rewrites: 0 };
  const canonical: CanonicalDocName = (docName) => resolveName(lookup.pages, docName) ?? docName;
  const wikiRewriter =
    (slugOnly: boolean) =>
    (link: WikiLinkRenameSegments & { target: string }, inTable: () => boolean): string | null => {
      const change = link.anchor ? changeFor(link.anchor, rename) : undefined;
      if (!link.anchor || !change) return null;
      const targetDocName =
        link.target === '' ? sourceDocName : resolveWikiLinkTargetDocName(link.target, lookup);
      if (targetDocName !== rename.docName) return null;
      const anchor = slugOnly ? change.toSlug : nextWikiAnchor(link.anchor, change);
      if (anchor === link.anchor.trim()) return null;
      const cell = inTable() && link.alias !== null;
      return renderWikiLinkSegments(
        { ...link, anchor, anchorRaw: null, aliasRaw: cell ? null : link.aliasRaw },
        link.targetRaw.trim(),
        cell,
      );
    };
  const { frontmatter, body } = stripFrontmatter(markdown);
  const frontmatterPass = rewriteWikiLinksForDocumentRename(
    frontmatter,
    '',
    '',
    wikiRewriter(true),
    { samePageLinks: samePage },
  );
  const wikiPass = rewriteWikiLinksForDocumentRename(body, '', '', wikiRewriter(false), {
    samePageLinks: samePage,
  });
  const markdownPass = rewriteMarkdownLinksInBody(
    wikiPass.markdown,
    sourceDocName,
    (href, resolved) => {
      if (canonical(resolved.docName) !== rename.docName || resolved.anchor === null) return null;
      const change = changeFor(resolved.anchor, rename);
      const next = change ? replaceHrefFragment(href, change.toSlug) : null;
      return next !== href ? next : null;
    },
  );
  const rewrites = frontmatterPass.rewrites + wikiPass.rewrites + markdownPass.rewrites;
  if (rewrites === 0) return { markdown, rewrites: 0 };
  return {
    markdown: prependFrontmatter(frontmatterPass.markdown, markdownPass.markdown),
    rewrites,
  };
}

const MISSING_HEADING_PROBE_SLUG = '\u0000';

export function countLinksToHeading(
  markdown: string,
  sourceDocName: string,
  docName: string,
  slug: string,
  lookup: WikiLinkLookupIndex,
): number {
  return rewriteHeadingLinks(
    markdown,
    sourceDocName,
    { docName, renames: [{ fromSlug: slug, toSlug: MISSING_HEADING_PROBE_SLUG, toText: '' }] },
    lookup,
    { includeSourcePage: true },
  ).rewrites;
}

function rewriteMarkdownLinksInBody(
  markdown: string,
  sourceDocName: string,
  rewriteHref: MarkdownHrefRewrite,
): RenameRewriteResult {
  let fence: FenceState | null = null;
  let rewrites = 0;
  const rewrittenMarkdown = splitLines(markdown)
    .map(({ line, ending }) => {
      if (fence) {
        if (isFenceClose(line, fence)) fence = null;
        return `${line}${ending}`;
      }
      const nextFence = matchFence(line);
      if (nextFence) {
        fence = nextFence;
        return `${line}${ending}`;
      }
      const rewrittenLine = rewriteMarkdownLinksInLine(
        line,
        sourceDocName,
        sourceDocName,
        sourceDocName,
        exactDocName,
        rewriteHref,
      );
      rewrites += rewrittenLine.rewrites;
      return `${rewrittenLine.markdown}${ending}`;
    })
    .join('');
  return { markdown: rewrittenMarkdown, rewrites };
}

export interface GitMovedPageLinkTargets {
  pageExists: (docName: string) => boolean;
  pageDestination: (oldTargetDocName: string) => string | null;
  assetExists: (assetPath: string) => boolean;
}

export function rewriteRelativeLinksOfGitMovedPage(
  markdown: string,
  oldDocName: string,
  newDocName: string,
  targets: GitMovedPageLinkTargets,
): RenameRewriteResult {
  if (oldDocName === newDocName) return { markdown, rewrites: 0 };
  const rewriteAssetHref = (href: string): string | null => {
    const fromNewPlace = resolveAssetProjectPath(href, newDocName, { literal: false });
    if (fromNewPlace === null || targets.assetExists(fromNewPlace)) return null;
    const fromOldPlace = resolveAssetProjectPath(href, oldDocName, { literal: false });
    if (fromOldPlace === null || !targets.assetExists(fromOldPlace)) return null;
    return recomputeRelativeImageHref(href, oldDocName, newDocName);
  };
  const rewriteHref: MarkdownHrefRewrite = (href, resolved) => {
    if (href.trim().startsWith('#') || targets.pageExists(resolved.docName)) return null;
    const fromOldPlace = resolveInternalHref(href, oldDocName);
    if (fromOldPlace === null) return null;
    const destination = targets.pageDestination(fromOldPlace.docName);
    if (destination === null) return rewriteAssetHref(href);
    const next = recomputeRelativeMarkdownHref(href, newDocName, destination);
    return next !== href ? next : null;
  };
  const { frontmatter, body } = stripFrontmatter(markdown);
  let fence: FenceState | null = null;
  let rewrites = 0;
  const rewrittenBody = splitLines(body)
    .map(({ line, ending }) => {
      if (fence) {
        if (isFenceClose(line, fence)) fence = null;
        return `${line}${ending}`;
      }
      const nextFence = matchFence(line);
      if (nextFence) {
        fence = nextFence;
        return `${line}${ending}`;
      }
      const rewrittenLine = rewriteMarkdownLinksInLine(
        line,
        newDocName,
        newDocName,
        newDocName,
        exactDocName,
        rewriteHref,
        rewriteAssetHref,
      );
      rewrites += rewrittenLine.rewrites;
      return `${rewrittenLine.markdown}${ending}`;
    })
    .join('');
  if (rewrites === 0) return { markdown, rewrites: 0 };
  return { markdown: prependFrontmatter(frontmatter, rewrittenBody), rewrites };
}

export function rewriteAssetReferencesForRename(
  markdown: string,
  sourceDocName: string,
  oldAssetPath: string,
  newAssetPath: string,
): RenameRewriteResult {
  let fence: FenceState | null = null;
  let rewrites = 0;

  const rewrittenMarkdown = splitLines(markdown)
    .map(({ line, ending }) => {
      if (fence) {
        if (isFenceClose(line, fence)) {
          fence = null;
        }
        return `${line}${ending}`;
      }

      const nextFence = matchFence(line);
      if (nextFence) {
        fence = nextFence;
        return `${line}${ending}`;
      }

      const rewrittenLine = rewriteAssetReferencesInLine(
        line,
        sourceDocName,
        oldAssetPath,
        newAssetPath,
      );
      rewrites += rewrittenLine.rewrites;
      return `${rewrittenLine.markdown}${ending}`;
    })
    .join('');

  return { markdown: rewrittenMarkdown, rewrites };
}

function rewriteOutboundMarkdownLinksInLine(
  line: string,
  oldSourceDocName: string,
  newSourceDocName: string,
): RenameRewriteResult {
  let rewritten = '';
  let rewrites = 0;
  let idx = 0;
  const prefixLength = leadingMarkdownPrefixLength(line);

  if (prefixLength > 0) {
    rewritten += line.slice(0, prefixLength);
    idx = prefixLength;
  }

  while (idx < line.length) {
    if (line[idx] === '\\' && idx + 1 < line.length) {
      rewritten += line.slice(idx, idx + 2);
      idx += 2;
      continue;
    }

    if (line[idx] === '`') {
      const inlineCode = readInlineCode(line, idx);
      if (inlineCode) {
        rewritten += line.slice(idx, inlineCode.nextIndex);
        idx = inlineCode.nextIndex;
        continue;
      }
    }

    if (line[idx] === '[' && line[idx + 1] === '[') {
      const wikiLink = readWikiLink(line, idx);
      if (wikiLink) {
        rewritten += line.slice(idx, wikiLink.nextIndex);
        idx = wikiLink.nextIndex;
        continue;
      }
    }

    if (line[idx] === '!' && line[idx + 1] === '[') {
      const imageRef = readImageRef(line, idx);
      if (imageRef) {
        rewritten += line.slice(idx, imageRef.nextIndex);
        idx = imageRef.nextIndex;
        continue;
      }
    }

    if (line[idx] === '[') {
      const markdownLink = readMarkdownLink(line, idx);
      if (markdownLink) {
        const resolved = resolveInternalHref(markdownLink.href, oldSourceDocName);
        if (resolved !== null) {
          const nextHref = recomputeRelativeMarkdownHref(
            markdownLink.href,
            newSourceDocName,
            resolved.docName,
          );
          if (nextHref !== markdownLink.href) {
            const hrefRaw =
              markdownLink.hrefRaw.startsWith('<') && markdownLink.hrefRaw.endsWith('>')
                ? `<${nextHref}>`
                : nextHref;
            rewritten += `[${markdownLink.text}](${hrefRaw}${markdownLink.titleSuffix})`;
            rewrites++;
          } else {
            rewritten += line.slice(idx, markdownLink.nextIndex);
          }
        } else {
          rewritten += line.slice(idx, markdownLink.nextIndex);
        }
        idx = markdownLink.nextIndex;
        continue;
      }
    }

    rewritten += line[idx];
    idx++;
  }

  return { markdown: rewritten, rewrites };
}

export function rewriteOutboundMarkdownLinksForSourceMove(
  markdown: string,
  oldSourceDocName: string,
  newSourceDocName: string,
): RenameRewriteResult {
  if (posix.dirname(oldSourceDocName) === posix.dirname(newSourceDocName)) {
    return { markdown, rewrites: 0 };
  }

  let fence: FenceState | null = null;
  let rewrites = 0;

  const rewrittenMarkdown = splitLines(markdown)
    .map(({ line, ending }) => {
      if (fence) {
        if (isFenceClose(line, fence)) {
          fence = null;
        }
        return `${line}${ending}`;
      }

      const nextFence = matchFence(line);
      if (nextFence) {
        fence = nextFence;
        return `${line}${ending}`;
      }

      const rewrittenLine = rewriteOutboundMarkdownLinksInLine(
        line,
        oldSourceDocName,
        newSourceDocName,
      );
      rewrites += rewrittenLine.rewrites;
      return `${rewrittenLine.markdown}${ending}`;
    })
    .join('');

  return { markdown: rewrittenMarkdown, rewrites };
}
