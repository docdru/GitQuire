import { plural, t } from '@lingui/core/macro';
import { toast } from 'sonner';
import { z } from 'zod';

const ResultSchema = z.object({
  found: z.number(),
  downloaded: z.number(),
  failed: z.array(z.object({ url: z.string(), reason: z.string() })),
});

const MAX_HOSTS_SHOWN = 3;
const running = new Set<string>();

function hostsOf(urls: readonly string[]): string {
  const hosts = new Set(urls.map((url) => (URL.canParse(url) ? new URL(url).host : url)));
  const shown = [...hosts].slice(0, MAX_HOSTS_SHOWN).join(', ');
  return hosts.size > MAX_HOSTS_SHOWN ? `${shown}, …` : shown;
}

export async function downloadPageImages(docName: string, urls?: readonly string[]): Promise<void> {
  const run = JSON.stringify({ docName, urls });
  if (running.has(run)) return;
  running.add(run);
  const id = toast.loading(t`Downloading web images…`);
  try {
    const res = await fetch('/api/download-images', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: run,
    });
    if (res.status === 409) {
      toast.error(t`This page has a conflict. Resolve it first, then download the images.`, { id });
      return;
    }
    if (!res.ok) throw new Error(`download-images responded ${res.status}`);
    const { found, downloaded, failed } = ResultSchema.parse(await res.json());
    if (found === 0) {
      toast.info(
        urls ? t`The pasted images are no longer on this page.` : t`This page has no web images.`,
        { id },
      );
      return;
    }
    const saved = plural(downloaded, {
      one: '# image saved as an attachment',
      other: '# images saved as attachments',
    });
    if (failed.length === 0) {
      toast.success(saved, { id });
      return;
    }
    const failedCount = failed.length;
    const hosts = hostsOf(failed.map(({ url }) => url));
    const missed = plural(failedCount, {
      one: '# image could not be downloaded and keeps its web address',
      other: '# images could not be downloaded and keep their web addresses',
    });
    if (downloaded === 0) toast.error(missed, { id, description: hosts });
    else toast.warning(saved, { id, description: `${missed} (${hosts})` });
  } catch (err) {
    console.warn('[download-images] failed:', err);
    toast.error(t`Could not download the images.`, { id });
  } finally {
    running.delete(run);
  }
}
