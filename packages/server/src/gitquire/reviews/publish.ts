import { existsSync, readFileSync } from 'node:fs';
import { MAX_REQUIRED_APPROVALS } from '@gitquire/core';
import { resolveConfigPath } from '@gitquire/core/server';
import { parseDocument } from 'yaml';
import type { GateLogger, SessionUser } from '../access-gate.ts';
import type { DraftRecord } from '../drafts/model.ts';
import { DraftError } from '../drafts/service.ts';
import { HostRateLimitError } from '../github-pulls.ts';
import {
  type HostReviewApi,
  hostBody,
  markersIn,
  type ReviewSubject,
  reviewSubject,
} from './host.ts';
import type { StoredReviewThread, Verdict } from './model.ts';
import {
  memorySummaryStore,
  type PendingSummary,
  type PendingSummaryStore,
} from './summary-store.ts';

export const PUBLISHED_MARKER = 'published';

const SUMMARY_RETRY_MS: readonly number[] = [
  30_000, 120_000, 300_000, 900_000, 1_800_000, 3_600_000,
];
export const SUMMARY_GIVE_UP_MS = 24 * 60 * 60 * 1000;

export interface PublishChecks {
  required: number;
  approvals: string[];
  staleApprovals: string[];
  changes: { login: string; stale: boolean }[];
  openThreads: number;
  outdatedThreads: number;
}

export interface PublishDecision {
  checks: PublishChecks;
  overridden: boolean;
  pull: number | undefined;
}

interface ReviewStateSource {
  state: (
    slug: string,
    user: SessionUser,
  ) => {
    verdicts: readonly Verdict[];
    threads: readonly Pick<StoredReviewThread, 'resolved' | 'outdated'>[];
  };
}

export interface PublishingDeps {
  reviews: ReviewStateSource;
  requiredApprovals: () => number;
  api: HostReviewApi | undefined;
  log: GateLogger;
  pending?: PendingSummaryStore;
  now?: () => number;
}

export interface Publishing {
  requiredApprovals: () => number;
  check: (draft: DraftRecord, user: SessionUser, force: boolean) => PublishDecision;
  published: (draft: DraftRecord, user: SessionUser, decision: PublishDecision) => Promise<void>;
  follow: () => Promise<void>;
}

export function requiredApprovalsIn(source: string): number | undefined {
  const doc = parseDocument(source);
  if (doc.errors.length > 0) return undefined;
  const value = doc.getIn(['drafts', 'requiredApprovals']);
  if (value === undefined || value === null) return 0;
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_REQUIRED_APPROVALS
    ? value
    : undefined;
}

export function projectRequiredApprovals(projectDir: string, log: GateLogger): () => number {
  const path = resolveConfigPath('project', projectDir);
  return () => {
    if (!existsSync(path)) return 0;
    let found: number | undefined;
    try {
      found = requiredApprovalsIn(readFileSync(path, 'utf8'));
    } catch (err) {
      log.warn({ err }, '[gitquire-drafts] could not read the publish rule');
      return 0;
    }
    if (found === undefined) {
      log.warn({}, '[gitquire-drafts] drafts.requiredApprovals is not a whole number from 0 to 20');
      return 0;
    }
    return found;
  };
}

export function publishChecks(
  verdicts: readonly Verdict[],
  threads: readonly Pick<StoredReviewThread, 'resolved' | 'outdated'>[],
  required: number,
): PublishChecks {
  const approved = verdicts.filter((verdict) => verdict.verdict === 'approved');
  const unresolved = threads.filter((thread) => thread.resolved === undefined);
  return {
    required,
    approvals: approved.filter((verdict) => !verdict.stale).map((verdict) => verdict.login),
    staleApprovals: approved.filter((verdict) => verdict.stale).map((verdict) => verdict.login),
    changes: verdicts
      .filter((verdict) => verdict.verdict === 'changes')
      .map((verdict) => ({ login: verdict.login, stale: verdict.stale })),
    openThreads: unresolved.filter((thread) => thread.outdated !== true).length,
    outdatedThreads: unresolved.filter((thread) => thread.outdated === true).length,
  };
}

export function missingApprovals(checks: PublishChecks): number {
  return Math.max(0, checks.required - checks.approvals.length);
}

function people(logins: readonly string[]): string {
  return logins.map((login) => `@${login}`).join(', ');
}

function count(n: number, one: string, other: string): string {
  return `${n} ${n === 1 ? one : other}`;
}

export function publishSummary(
  checks: PublishChecks,
  overridden: boolean,
  subject: ReviewSubject = 'draft',
): string {
  const lines: string[] = [];
  if (checks.approvals.length > 0) lines.push(`- Approved by ${people(checks.approvals)}.`);
  if (checks.staleApprovals.length > 0) {
    lines.push(`- Approved an earlier version: ${people(checks.staleApprovals)}.`);
  }
  if (checks.approvals.length === 0 && checks.staleApprovals.length === 0) {
    lines.push('- Nobody approved it.');
  }
  const current = checks.changes.filter((entry) => !entry.stale).map((entry) => entry.login);
  const earlier = checks.changes.filter((entry) => entry.stale).map((entry) => entry.login);
  if (current.length > 0) lines.push(`- Asked for changes: ${people(current)}.`);
  if (earlier.length > 0) {
    lines.push(`- Asked for changes before the ${subject} last changed: ${people(earlier)}.`);
  }
  const unresolved = checks.openThreads + checks.outdatedThreads;
  if (unresolved > 0) {
    const outdated =
      checks.outdatedThreads === 0 ? '' : `, ${checks.outdatedThreads} of them outdated`;
    lines.push(
      `- ${count(unresolved, 'review thread was', 'review threads were')} still open${outdated}. They stay on this pull request and were not copied into the pages.`,
    );
  }
  if (overridden) {
    lines.push(
      `- Published without the ${count(checks.required, 'approval', 'approvals')} this wiki asks for (${checks.approvals.length} given).`,
    );
  }
  return `Published this ${subject} to the live wiki.\n\n${lines.join('\n')}`;
}

export function createPublishing(deps: PublishingDeps): Publishing {
  const pending = deps.pending ?? memorySummaryStore();
  const now = deps.now ?? Date.now;
  const trying = new Set<number>();

  function check(draft: DraftRecord, user: SessionUser, force: boolean): PublishDecision {
    const required = deps.requiredApprovals();
    const state = deps.reviews.state(draft.slug, user);
    const checks = publishChecks(state.verdicts, state.threads, required);
    const missing = missingApprovals(checks);
    if (missing > 0 && !force) {
      throw new DraftError(
        409,
        'approvals-needed',
        `This wiki needs ${count(required, 'approval', 'approvals')} of the current version before publishing, and the draft has ${checks.approvals.length}. Publish anyway to go ahead without them.`,
      );
    }
    return { checks, overridden: missing > 0, pull: draft.pull };
  }

  async function alreadyPosted(api: HostReviewApi, pull: number): Promise<boolean> {
    const reviews = await api.markedReviews(pull);
    return reviews.some((review) => markersIn(review.body).includes(PUBLISHED_MARKER));
  }

  function retryDelay(attempts: number, err: unknown): number {
    const delay =
      SUMMARY_RETRY_MS[Math.min(attempts - 1, SUMMARY_RETRY_MS.length - 1)] ?? 3_600_000;
    return err instanceof HostRateLimitError ? Math.max(delay, err.untilMs - now()) : delay;
  }

  async function attempt(api: HostReviewApi, entry: PendingSummary): Promise<void> {
    if (trying.has(entry.pull)) return;
    trying.add(entry.pull);
    const where = { draft: entry.slug, pull: entry.pull };
    try {
      if (!(await alreadyPosted(api, entry.pull))) {
        await api.postVerdict(entry.pull, entry.body, undefined);
      }
      pending.remove(entry.pull);
      deps.log.info(where, '[gitquire-reviews] posted the publish summary');
    } catch (err) {
      const attempts = entry.attempts + 1;
      if (now() - entry.since >= SUMMARY_GIVE_UP_MS) {
        pending.remove(entry.pull);
        deps.log.warn(
          { err, ...where, attempts },
          '[gitquire-reviews] gave up posting the publish summary',
        );
        return;
      }
      pending.put({ ...entry, attempts, nextAt: now() + retryDelay(attempts, err) });
      deps.log.warn(
        { err, ...where, attempts },
        '[gitquire-reviews] could not post the publish summary yet',
      );
    } finally {
      trying.delete(entry.pull);
    }
  }

  async function published(
    draft: DraftRecord,
    user: SessionUser,
    decision: PublishDecision,
  ): Promise<void> {
    if (decision.overridden) {
      deps.log.info(
        { draft: draft.slug, by: user.login, required: decision.checks.required },
        '[gitquire-drafts] published without the required approvals',
      );
    }
    const api = deps.api;
    if (api === undefined || decision.pull === undefined) return;
    const summary = publishSummary(decision.checks, decision.overridden, reviewSubject(draft));
    const at = now();
    const entry: PendingSummary = {
      slug: draft.slug,
      pull: decision.pull,
      body: hostBody(user.login, summary, [PUBLISHED_MARKER]),
      since: at,
      attempts: 0,
      nextAt: at,
    };
    pending.put(entry);
    await attempt(api, entry);
  }

  async function follow(): Promise<void> {
    const api = deps.api;
    if (api === undefined) return;
    for (const entry of pending.all()) {
      if (entry.nextAt > now()) continue;
      await attempt(api, entry);
    }
  }

  return { requiredApprovals: deps.requiredApprovals, check, published, follow };
}
