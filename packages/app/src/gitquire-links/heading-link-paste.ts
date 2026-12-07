import { anchorFromHash, docNameFromHash, mirrorSourceNameFromAnchor } from '../lib/doc-hash';

export interface PastedHeadingLink {
  target: string;
  alias: null;
  anchor: string;
}

interface WikiLocation {
  origin: string;
  pathname: string;
}

export function headingLinkFromPastedUrl(
  raw: string,
  currentDocName: string | null,
  location: WikiLocation = window.location,
): PastedHeadingLink | null {
  const token = raw.trim();
  if (!token || /\s/.test(token)) return null;
  let url: URL;
  try {
    url = new URL(token);
  } catch {
    return null;
  }
  if (url.origin !== location.origin || url.pathname !== location.pathname) return null;
  const docName = docNameFromHash(url.hash);
  const anchor = anchorFromHash(url.hash);
  if (!docName || docName.endsWith('/') || !anchor) return null;
  if (mirrorSourceNameFromAnchor(anchor) !== null) return null;
  if (/[[\]|#\n\r]/.test(docName) || /[[\]|#\n\r]/.test(anchor)) return null;
  return {
    target: currentDocName !== null && docName === currentDocName ? '' : docName,
    alias: null,
    anchor,
  };
}
