export const PDF_EMBED_COMPONENT = 'PdfEmbed';

export type PdfEmbedMode = 'thumbnail' | 'show';

export const PDF_EMBED_WORD = 'pdf';

const TITLE_RE = /^\s*(pdf)(?:\s+(show))?\s*$/i;
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

export interface PdfEmbedTitle {
  mode: PdfEmbedMode;
  word: string;
}

export function parsePdfEmbedTitle(title: string | null | undefined): PdfEmbedTitle | null {
  if (typeof title !== 'string') return null;
  const match = TITLE_RE.exec(title);
  if (match?.[1] === undefined) return null;
  return { mode: match[2] === undefined ? 'thumbnail' : 'show', word: match[1] };
}

export function pdfEmbedTitle(mode: PdfEmbedMode, word: string = PDF_EMBED_WORD): string {
  const base = /^pdf$/i.test(word) ? word : PDF_EMBED_WORD;
  return mode === 'show' ? `${base} show` : base;
}

export function splitPdfUrl(url: string): { path: string; fragment: string | null } {
  const hash = url.indexOf('#');
  const beforeHash = hash < 0 ? url : url.slice(0, hash);
  const query = beforeHash.indexOf('?');
  return {
    path: query < 0 ? beforeHash : beforeHash.slice(0, query),
    fragment: hash < 0 ? null : url.slice(hash + 1),
  };
}

export function isWikiPdfUrl(url: string | null | undefined): boolean {
  if (typeof url !== 'string' || url.trim() === '') return false;
  if (url.startsWith('//') || SCHEME_RE.test(url)) return false;
  const { path } = splitPdfUrl(url);
  return path.toLowerCase().endsWith('.pdf') && path.length > 4;
}

export function pageFromFragment(fragment: string | null | undefined): number | null {
  if (typeof fragment !== 'string') return null;
  const match = /(?:^|&)page=(\d+)(?:&|$)/.exec(fragment);
  if (match?.[1] === undefined) return null;
  const page = Number(match[1]);
  return Number.isInteger(page) && page > 0 ? page : null;
}

export function pdfFileName(url: string): string {
  const { path } = splitPdfUrl(url);
  const name = path.slice(path.lastIndexOf('/') + 1);
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

export function decodedPdfPath(rootPath: string): string {
  const { path } = splitPdfUrl(rootPath);
  const trimmed = path.replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
  try {
    return decodeURIComponent(trimmed);
  } catch {
    return trimmed;
  }
}

interface MdastTextLike {
  type: string;
  value?: unknown;
}

interface MdastLinkLike {
  type: string;
  url?: string | null;
  title?: string | null;
  children?: MdastTextLike[];
  data?: { sourceUrlForm?: unknown; sourceTitleMarker?: unknown; sourceLinkRaw?: unknown };
}

interface MdastParentLike {
  type: string;
  children?: unknown[];
}

export interface PdfEmbedProps {
  src: string;
  label: string;
  mode: PdfEmbedMode;
  titleWord: string;
  sourceUrlForm?: 'angle-bracketed';
  sourceTitleMarker?: 'single' | 'double' | 'paren';
  linkSource?: string;
  linkSourceKey?: string;
}

export function linkSourceKey(src: string, label: string): string {
  return `${src}\u0000${label}`;
}

const RAW_TITLE_RE = /(["'(])[ \t]*(pdf)(?:[ \t]+show)?[ \t]*(["')])([ \t]*\)[ \t]*)$/i;

export function linkSourceWithMode(raw: string, mode: PdfEmbedMode): string | null {
  if (!RAW_TITLE_RE.test(raw)) return null;
  return raw.replace(
    RAW_TITLE_RE,
    (_all, open: string, word: string, close: string, tail: string) =>
      `${open}${mode === 'show' ? `${word} show` : word}${close}${tail}`,
  );
}

export function pdfEmbedFromLink(
  link: MdastLinkLike,
  parent: MdastParentLike | undefined,
): PdfEmbedProps | null {
  if (parent?.type !== 'paragraph') return null;
  if (!Array.isArray(parent.children) || parent.children.length !== 1) return null;
  if (parent.children[0] !== link) return null;
  const title = parsePdfEmbedTitle(link.title);
  if (title === null) return null;
  const url = link.url ?? '';
  if (!isWikiPdfUrl(url)) return null;
  const children = link.children ?? [];
  if (!children.every((child) => child.type === 'text' && typeof child.value === 'string')) {
    return null;
  }
  const label = children.map((child) => child.value as string).join('');
  const props: PdfEmbedProps = { src: url, label, mode: title.mode, titleWord: title.word };
  if (link.data?.sourceUrlForm === 'angle-bracketed') props.sourceUrlForm = 'angle-bracketed';
  const marker = link.data?.sourceTitleMarker;
  if (marker === 'single' || marker === 'double' || marker === 'paren') {
    props.sourceTitleMarker = marker;
  }
  const raw = link.data?.sourceLinkRaw;
  if (typeof raw === 'string' && linkSourceWithMode(raw, title.mode) === raw) {
    props.linkSource = raw;
    props.linkSourceKey = linkSourceKey(url, label);
  }
  return props;
}

export function pdfEmbedMarkdown(
  path: string,
  options: { label?: string; mode?: PdfEmbedMode } = {},
): string {
  const label = (options.label ?? pdfFileName(path)).replace(/([\\[\]])/g, '\\$1');
  const destination = /[\s()<>]/.test(path) ? `<${path}>` : path;
  return `[${label}](${destination} "${pdfEmbedTitle(options.mode ?? 'thumbnail')}")`;
}
