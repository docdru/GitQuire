interface CopyImageRequest {
  readonly src: string;
}

export type CopyImageOutcome =
  | { ok: true }
  | {
      ok: false;
      reason: 'clipboard-unavailable' | 'fetch-failed' | 'write-error';
      detail: string;
    };

export interface CopyImageEnv {
  readonly writeClipboard: ((items: ClipboardItem[]) => Promise<void>) | null;
  readonly createClipboardItem: (items: Record<string, Blob>) => ClipboardItem;
  readonly fetch: typeof fetch;
}

export async function copyImage(
  request: CopyImageRequest,
  env: CopyImageEnv = browserCopyImageEnv(),
): Promise<CopyImageOutcome> {
  if (!env.writeClipboard) {
    return {
      ok: false,
      reason: 'clipboard-unavailable',
      detail: 'navigator.clipboard.write unavailable',
    };
  }
  let png: Blob;
  try {
    const res = await env.fetch(request.src, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return { ok: false, reason: 'fetch-failed', detail: `HTTP ${res.status}` };
    const fetched = await res.blob();
    png = fetched.type === 'image/png' ? fetched : new Blob([fetched], { type: 'image/png' });
  } catch (err) {
    return { ok: false, reason: 'fetch-failed', detail: errorMessage(err) };
  }
  try {
    await env.writeClipboard([env.createClipboardItem({ 'image/png': png })]);
  } catch (err) {
    return { ok: false, reason: 'write-error', detail: errorMessage(err) };
  }
  return { ok: true };
}

function browserCopyImageEnv(): CopyImageEnv {
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
  return {
    writeClipboard: clipboard?.write ? (items) => clipboard.write(items) : null,
    createClipboardItem: (items) => new ClipboardItem(items),
    fetch: (input, init) => fetch(input, init),
  };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
