import { existsSync, readFileSync } from 'node:fs';
import { MAX_REQUIRED_APPROVALS } from '@gitquire/core';
import { resolveConfigPath } from '@gitquire/core/server';
import { parseDocument } from 'yaml';
import type { GateLogger, SessionUser } from '../access-gate.ts';
import type { DraftRecord } from '../drafts/model.ts';
import { DraftError } from '../drafts/service.ts';
import {
  type HostReviewApi,
  hostBody,
  markersIn,
  type ReviewSubject,
  reviewSubject,
} from './host.ts';
import type { StoredReviewThread, Verdict } from './model.ts';

export const PUBLISHED_MARKER = 'published';

const SUMMARY_RETRY_MS = [30_000, 120_000];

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
  wait?: (ms: number, run: () => void) => void;
}

export interface Publishing {
  requiredApprovals: () => number;
  check: (draft: DraftRecord, user: SessionUser, force: boolean) => PublishDecision;
  published: (draft: DraftRecord, user: SessionUser, decision: PublishDecision) => Promise<void>;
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
  const wait =
    deps.wait ??
    ((ms: number, run: () => void) => {
      setTimeout(run, ms).unref();
    });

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

  async function post(api: HostReviewApi, pull: number, body: string, slug: string) {
    for (let attempt = 0; ; attempt++) {
      try {
        if (!(await alreadyPosted(api, pull))) await api.postVerdict(pull, body, undefined);
        deps.log.info({ draft: slug, pull }, '[gitquire-reviews] posted the publish summary');
        return;
      } catch (err) {
        const delay = SUMMARY_RETRY_MS[attempt];
        if (delay === undefined) {
          deps.log.warn(
            { err, draft: slug, pull },
            '[gitquire-reviews] could not post the publish summary',
          );
          return;
        }
        await new Promise<void>((resolve) => wait(delay, resolve));
      }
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
    const body = hostBody(user.login, summary, [PUBLISHED_MARKER]);
    await post(api, decision.pull, body, draft.slug);
  }

  return { requiredApprovals: deps.requiredApprovals, check, published };
}
