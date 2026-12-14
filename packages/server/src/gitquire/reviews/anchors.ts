import type { DiffLines } from './host.ts';
import type { ReviewSide } from './model.ts';

export type LineRange = [number, number];

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const CONTEXT_CHARS = 200;

export function paragraphRanges(text: string): LineRange[] {
  const lines = text.split('\n');
  const ranges: LineRange[] = [];
  let start: number | undefined;
  let fence: string | undefined;
  let frontmatter = lines[0]?.trim() === '---';
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] as string;
    const number = index + 1;
    if (frontmatter) {
      start ??= number;
      if (index > 0 && line.trim() === '---') {
        ranges.push([start, number]);
        start = undefined;
        frontmatter = false;
      }
      continue;
    }
    const opener = FENCE_RE.exec(line)?.[1];
    if (fence !== undefined) {
      if (opener !== undefined && opener[0] === fence[0] && opener.length >= fence.length) {
        fence = undefined;
      }
      continue;
    }
    if (opener !== undefined) {
      fence = opener;
      start ??= number;
      continue;
    }
    if (line.trim() === '') {
      if (start !== undefined) ranges.push([start, number - 1]);
      start = undefined;
      continue;
    }
    start ??= number;
  }
  if (start !== undefined) {
    let end = lines.length;
    while (end > start && (lines[end - 1] as string).trim() === '') end--;
    ranges.push([start, end]);
  }
  return ranges;
}

function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset && index < text.length; index++) {
    if (text.charCodeAt(index) === 10) line++;
  }
  return line;
}

function commonSuffix(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

function commonPrefix(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

const DROPPED = new Set(['*', '_', '`']);

function normalized(text: string): { text: string; offsets: number[] } {
  let out = '';
  const offsets: number[] = [];
  let space = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index] as string;
    if (DROPPED.has(char)) continue;
    if (/\s/.test(char)) {
      if (space || out === '') continue;
      space = true;
      out += ' ';
      offsets.push(index);
      continue;
    }
    space = false;
    out += char;
    offsets.push(index);
  }
  return { text: out.trimEnd(), offsets };
}

function occurrences(haystack: string, needle: string): number[] {
  const found: number[] = [];
  if (needle === '') return found;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
    found.push(at);
    if (found.length >= 200) break;
  }
  return found;
}

interface Match {
  start: number;
  end: number;
  before: number;
  after: number;
  score: number;
  count: number;
}

function bestMatch(text: string, quote: string, prefix: string, suffix: string): Match | undefined {
  let best: Match | undefined;
  const found = occurrences(text, quote);
  for (const at of found) {
    const before = commonSuffix(text.slice(Math.max(0, at - prefix.length), at), prefix);
    const after = commonPrefix(
      text.slice(at + quote.length, at + quote.length + suffix.length),
      suffix,
    );
    const score = before + after;
    if (best === undefined || score > best.score) {
      best = { start: at, end: at + quote.length, before, after, score, count: found.length };
    }
  }
  return best;
}

interface Found {
  start: number;
  end: number;
  context: boolean;
  score: number;
}

const CONTEXT_NEEDED = 16;

function contextFits(match: Match, prefix: string, suffix: string): boolean {
  if (prefix === '' && suffix === '') return match.count === 1;
  return (
    (prefix !== '' && match.before >= Math.min(prefix.length, CONTEXT_NEEDED)) ||
    (suffix !== '' && match.after >= Math.min(suffix.length, CONTEXT_NEEDED))
  );
}

function quoteOffsets(
  text: string,
  anchor: { quote: string; prefix: string; suffix: string },
): Found | undefined {
  const exact = bestMatch(text, anchor.quote, anchor.prefix, anchor.suffix);
  if (exact !== undefined) {
    return {
      start: exact.start,
      end: exact.end,
      context: contextFits(exact, anchor.prefix, anchor.suffix),
      score: exact.score,
    };
  }
  const source = normalized(text);
  const quote = normalized(anchor.quote).text.trim();
  if (quote === '') return undefined;
  const prefix = normalized(anchor.prefix).text;
  const suffix = normalized(anchor.suffix).text;
  const loose = bestMatch(source.text, quote, prefix, suffix);
  if (loose === undefined) return undefined;
  const start = source.offsets[loose.start];
  const last = source.offsets[loose.end - 1];
  if (start === undefined || last === undefined) return undefined;
  return {
    start,
    end: last + 1,
    context: contextFits(loose, prefix, suffix),
    score: loose.score,
  };
}

function linesOf(text: string, found: { start: number; end: number }): LineRange {
  const first = lineAt(text, found.start);
  const last = lineAt(text, Math.max(found.start, found.end - 1));
  const paragraphs = paragraphRanges(text);
  const from = paragraphs.find(([a, b]) => a <= first && first <= b)?.[0] ?? first;
  const to = paragraphs.find(([a, b]) => a <= last && last <= b)?.[1] ?? last;
  return [from, to];
}

export function locate(
  text: string,
  anchor: { quote: string; prefix: string; suffix: string },
): LineRange | undefined {
  if (anchor.quote.trim() === '') return undefined;
  const found = quoteOffsets(text, anchor);
  return found === undefined ? undefined : linesOf(text, found);
}

export function suggestionInPlace(
  text: string,
  anchor: { quote: string; prefix: string; suffix: string },
  replace: string,
): LineRange | undefined {
  if (replace.trim() === '' || replace === anchor.quote) return undefined;
  const suggested = quoteOffsets(text, { ...anchor, quote: replace });
  if (suggested === undefined || !suggested.context) return undefined;
  const quoted = anchor.quote.trim() === '' ? undefined : quoteOffsets(text, anchor);
  if (quoted !== undefined && quoted.score >= suggested.score) return undefined;
  return linesOf(text, suggested);
}

export function passageAt(
  text: string,
  lines: LineRange,
): { quote: string; prefix: string; suffix: string } {
  const all = text.split('\n');
  const [from, to] = lines;
  const quote = all.slice(from - 1, to).join('\n');
  const before = from > 1 ? `${all.slice(0, from - 1).join('\n')}\n` : '';
  const after = to < all.length ? `\n${all.slice(to).join('\n')}` : '';
  return {
    quote,
    prefix: before.slice(-CONTEXT_CHARS),
    suffix: after.slice(0, CONTEXT_CHARS),
  };
}

export interface HostCapabilities {
  ranges: boolean;
  fileComments: boolean;
}

export interface Placement {
  lines?: LineRange;
  quoted: boolean;
}

function nearest(lines: Set<number>, target: number): number | undefined {
  let best: number | undefined;
  for (const line of lines) {
    if (best === undefined || Math.abs(line - target) < Math.abs(best - target)) best = line;
  }
  return best;
}

export function placeOnHost(
  host: HostCapabilities,
  lines: LineRange | undefined,
  side: ReviewSide,
  diff: DiffLines | undefined,
  hasQuote: boolean,
): Placement | undefined {
  const commentable = diff === undefined ? undefined : side === 'new' ? diff.new : diff.old;
  if (host.fileComments) {
    if (lines === undefined || commentable === undefined) {
      return { quoted: hasQuote };
    }
    let last = lines[1];
    while (last >= lines[0] && !commentable.has(last)) last--;
    if (last < lines[0]) return { quoted: hasQuote };
    let first = last;
    while (first - 1 >= lines[0] && commentable.has(first - 1)) first--;
    return { lines: host.ranges ? [first, last] : [last, last], quoted: false };
  }
  if (commentable === undefined || commentable.size === 0) return undefined;
  if (lines !== undefined) {
    for (let line = lines[1]; line >= lines[0]; line--) {
      if (commentable.has(line)) {
        return { lines: [line, line], quoted: false };
      }
    }
  }
  const fallback = nearest(commentable, lines?.[1] ?? 1);
  if (fallback === undefined) return undefined;
  return { lines: [fallback, fallback], quoted: hasQuote };
}
