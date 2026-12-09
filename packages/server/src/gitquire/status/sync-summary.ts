import { redactSecrets, type SyncSummary, SyncSummarySchema } from './report.ts';

export interface SyncStatusSource {
  hasRemote: boolean;
  lastSyncUtc: string | null;
  lastPushOkUtc: string | null;
  ahead: number;
  behind: number;
  consecutivePushFailures?: number;
  conflictCount: number;
  pushError?: string;
  pausedReason?: string;
}

function timeOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function countOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
}

function redactedText(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  return redactSecrets(value);
}

function summary(fields: Record<string, unknown>): SyncSummary | null {
  const pushError = redactedText(fields.pushError);
  const pausedReason = redactedText(fields.pausedReason);
  const parsed = SyncSummarySchema.safeParse({
    lastSyncAt: timeOrNull(fields.lastSyncUtc),
    lastPushOkAt: timeOrNull(fields.lastPushOkUtc),
    ahead: countOrZero(fields.ahead),
    behind: countOrZero(fields.behind),
    consecutivePushFailures: countOrZero(fields.consecutivePushFailures),
    conflictCount: countOrZero(fields.conflictCount),
    ...(pushError === undefined ? {} : { pushError }),
    ...(pausedReason === undefined ? {} : { pausedReason }),
  });
  return parsed.success ? parsed.data : null;
}

export function syncSummaryFromStatus(
  status: SyncStatusSource | null | undefined,
): SyncSummary | null {
  if (status === null || status === undefined || !status.hasRemote) return null;
  return summary({ ...status });
}

export function syncSummaryFromState(state: unknown): SyncSummary | null {
  if (typeof state !== 'object' || state === null || Array.isArray(state)) return null;
  const fields = state as Record<string, unknown>;
  if (fields.version !== 1) return null;
  return summary(fields);
}
