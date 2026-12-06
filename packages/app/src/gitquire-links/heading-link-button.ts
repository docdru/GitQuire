import { t } from '@lingui/core/macro';
import { toast } from 'sonner';
import { hashFromDocName } from '../lib/doc-hash';
import { scheduleClipboardWrite } from '../lib/share/clipboard-adapter';

const HEADING_LINK_SVG = `<svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-link"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`;

export function headingLinkUrl(docName: string, slug: string): string {
  const { origin, pathname, search } = window.location;
  return `${origin}${pathname}${search}${hashFromDocName(docName, slug)}`;
}

export function copyHeadingLink(docName: string, slug: string): Promise<void> {
  return scheduleClipboardWrite(headingLinkUrl(docName, slug))
    .then(() => {
      toast.success(t`Copied link to heading`);
    })
    .catch(() => {
      toast.error(t`Could not copy the link`);
    });
}

export function renderHeadingLinkButton(
  slug: string,
  getDocName: () => string | null,
): HTMLElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'gq-heading-link';
  button.contentEditable = 'false';
  button.tabIndex = -1;
  button.setAttribute('aria-hidden', 'true');
  button.setAttribute('data-heading-link', slug);
  button.title = t`Copy link to this heading`;
  button.innerHTML = HEADING_LINK_SVG;
  button.addEventListener('mousedown', (event) => event.preventDefault());
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    const docName = getDocName();
    if (docName === null) return;
    void copyHeadingLink(docName, slug);
  });
  return button;
}
