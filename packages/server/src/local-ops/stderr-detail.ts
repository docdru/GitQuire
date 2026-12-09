import { scrubSecrets } from '@gitquire/core';
import { redactShareSubprocessStderr } from '../share/redact-stderr.ts';

const MAX_DETAIL_LEN = 500;

export function redactedStderrDetail(rawStderr: string): string {
  return scrubSecrets(redactShareSubprocessStderr(rawStderr)).trim().slice(0, MAX_DETAIL_LEN);
}

export function stderrDetailSuffix(rawStderr: string, secrets: readonly string[] = []): string {
  const withoutSecrets = secrets.reduce(
    (text, secret) => (secret.length > 0 ? text.split(secret).join('[REDACTED]') : text),
    rawStderr,
  );
  const detail = redactedStderrDetail(withoutSecrets);
  return detail.length > 0 ? ` — ${detail}` : '';
}
