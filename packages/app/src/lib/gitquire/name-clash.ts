import { t } from '@lingui/core/macro';
import { toast } from 'sonner';
import { hashFromDocName } from '@/lib/doc-hash';

const PAGE_EXTENSION_RE = /\.mdx?$/i;

export interface FailedRequest {
  title: string;
  existingPath?: string;
}

export function existingPathIn(body: unknown): string | undefined {
  if (body === null || typeof body !== 'object' || !('existingPath' in body)) return undefined;
  return typeof body.existingPath === 'string' ? body.existingPath : undefined;
}

export function hasSameName(body: unknown): boolean {
  return body !== null && typeof body === 'object' && 'sameName' in body && body.sameName === true;
}

export function nameClashMessage(existingPath: string, sameName: boolean): string {
  const existingName = existingPath.replace(PAGE_EXTENSION_RE, '');
  if (sameName) return t`“${existingName}” already exists.`;
  return t`“${existingName}” already exists, and the names are too alike to keep both.`;
}

export function existingPageHash(existingPath: string | undefined): string | undefined {
  if (existingPath === undefined || !PAGE_EXTENSION_RE.test(existingPath)) return undefined;
  return hashFromDocName(existingPath.replace(PAGE_EXTENSION_RE, ''));
}

export function toastFailedRequest(failed: FailedRequest): void {
  const hash = existingPageHash(failed.existingPath);
  if (hash === undefined) {
    toast.error(failed.title);
    return;
  }
  toast.error(failed.title, {
    action: {
      label: t`Open page`,
      onClick: () => {
        window.location.hash = hash;
      },
    },
  });
}
