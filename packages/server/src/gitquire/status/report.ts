import { z } from 'zod';

export const WIKI_STATUS_PATH = '/api/gitquire/status';
export const ADMIN_STATUS_PAGE = '/admin/status';
export const ADMIN_STATUS_API = '/api/front-door/status';
export const ADMIN_STATUS_SLEEP_FORM = '/admin/status/sleep';
export const ADMIN_STATUS_SYNC_FORM = '/admin/status/sync';
export const WIKI_SYNC_NOW_PATH = '/api/gitquire/sync-now';
export const STATUS_CACHE_MS = 5_000;
export const WIKI_STATUS_TIMEOUT_MS = 2_000;
export const STATUS_EVENT_LIMIT = 200;
export const PUSH_FAILING_ATTENTION_MS = 30 * 60 * 1000;

const count = z.number().int().min(0);
const bytes = z.number().int().min(0);
const isoTime = z.string().min(1);

export const SyncSummarySchema = z.object({
  lastSyncAt: isoTime.nullable(),
  lastPushOkAt: isoTime.nullable(),
  ahead: count,
  behind: count,
  consecutivePushFailures: count,
  conflictCount: count,
  pushError: z.string().optional(),
  pausedReason: z.string().optional(),
});
export type SyncSummary = z.infer<typeof SyncSummarySchema>;

export const DraftSummarySchema = z.object({
  open: count,
  running: count,
});
export type DraftSummary = z.infer<typeof DraftSummarySchema>;

export const WikiProcessStatusSchema = z.object({
  rssBytes: bytes.nullable(),
  drafts: DraftSummarySchema.extend({ rssBytes: bytes }),
  sync: SyncSummarySchema.nullable(),
  draftBusyAnswers: count,
});
export type WikiProcessStatus = z.infer<typeof WikiProcessStatusSchema>;

export const WikiStateSchema = z.enum(['running', 'starting', 'asleep', 'disconnected']);
export type WikiState = z.infer<typeof WikiStateSchema>;

export const WikiStatusSchema = z.object({
  key: z.string().min(1),
  hostKey: z.string().min(1),
  hostLabel: z.string().min(1),
  owner: z.string().min(1),
  name: z.string().min(1),
  address: z.string().min(1),
  state: WikiStateSchema,
  disconnectReason: z.string().optional(),
  rssBytes: bytes.nullable(),
  lastUsedAt: isoTime.nullable(),
  connected: count,
  drafts: DraftSummarySchema.nullable(),
  sync: SyncSummarySchema.nullable(),
  source: z.enum(['live', 'disk', 'none']),
  answered: z.boolean(),
});
export type WikiStatus = z.infer<typeof WikiStatusSchema>;

export const StatusEventKindSchema = z.enum([
  'sleep',
  'start',
  'start-failed',
  'busy',
  'push-failed',
  'disconnected',
  'action',
]);
export type StatusEventKind = z.infer<typeof StatusEventKindSchema>;

export const StatusEventSchema = z.object({
  at: isoTime,
  kind: StatusEventKindSchema,
  wiki: z.string().min(1).optional(),
  text: z.string().min(1),
});
export type StatusEvent = z.infer<typeof StatusEventSchema>;

export const AttentionKindSchema = z.enum([
  'push-failing',
  'conflicts',
  'memory-tight',
  'disconnected',
  'no-answer',
]);
export type AttentionKind = z.infer<typeof AttentionKindSchema>;

export const AttentionSchema = z.object({
  kind: AttentionKindSchema,
  wiki: z.string().min(1).optional(),
  text: z.string().min(1),
});
export type Attention = z.infer<typeof AttentionSchema>;

export const BusyCountsSchema = z.object({
  today: count,
  last7Days: count,
  lastAt: isoTime.nullable(),
});
export type BusyCounts = z.infer<typeof BusyCountsSchema>;

export const ServerStatusSchema = z.object({
  version: z.string().min(1),
  startedAt: isoTime,
  memory: z.object({ usedBytes: bytes, limitBytes: bytes, tightShare: z.number() }).nullable(),
  heapLimitMb: count.nullable(),
  volume: z.object({ usedBytes: bytes, freeBytes: bytes }).nullable(),
  mcpSessions: z.object({ open: count, max: count }).nullable(),
  busy: BusyCountsSchema,
});
export type ServerStatus = z.infer<typeof ServerStatusSchema>;

export const StatusReportSchema = z.object({
  generatedAt: isoTime,
  server: ServerStatusSchema,
  wikis: z.array(WikiStatusSchema),
  events: z.array(StatusEventSchema),
  attention: z.array(AttentionSchema),
});
export type StatusReport = z.infer<typeof StatusReportSchema>;

const SECRET_PATTERNS: readonly [RegExp, string][] = [
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[redacted]@'],
  [/\b(authorization|proxy-authorization)\s*:\s*\S+(\s+\S+)?/gi, '$1: [redacted]'],
  [/\b(bearer|token|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]'],
  [/([?&](?:access_token|token|private_token|key|secret|password)=)[^&\s]+/gi, '$1[redacted]'],
  [/\b(gh[pousr]_|github_pat_)[A-Za-z0-9_]{10,}/g, '[redacted]'],
  [/\b[0-9a-f]{40,}\b/gi, '[redacted]'],
];

export function redactSecrets(text: string): string {
  return SECRET_PATTERNS.reduce(
    (out, [pattern, replacement]) => out.replace(pattern, replacement),
    text,
  );
}
