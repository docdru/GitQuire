import { GQ_INTERNAL_CLIPBOARD_MIME } from './comment-scrub.ts';

const SOURCE_MODE_HTML_WRAPPER_RE =
  /<pre\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bmdx-component\b[^"']*["'])[^>]*>\s*<code\b/i;

export function isSourceModeHtmlWrapper(html: string): boolean {
  return SOURCE_MODE_HTML_WRAPPER_RE.test(html);
}

export function isCopiedFromWiki(data: DataTransfer): boolean {
  return (
    data.getData(GQ_INTERNAL_CLIPBOARD_MIME) !== '' ||
    isSourceModeHtmlWrapper(data.getData('text/html'))
  );
}
