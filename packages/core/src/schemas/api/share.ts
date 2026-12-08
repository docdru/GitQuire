import type { StandardSchemaV1 } from '@standard-schema/spec';
import { z } from 'zod';
import { RefusedSymlinkPathsSchema } from './sync-seed.ts';

export function isValidBranchName(branch: unknown): branch is string {
  if (typeof branch !== 'string') return false;
  if (branch.length === 0) return false;
  if (branch.startsWith('-')) return false;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control chars are exactly what we want to reject
  if (/[\x00-\x1F\x7F]/.test(branch)) return false;
  if (/\s/.test(branch)) return false;
  if (branch.includes(':')) return false;
  if (branch.split('/').includes('..')) return false;
  return true;
}

const refineBranchName = <T extends z.ZodString>(schema: T) =>
  schema.refine(isValidBranchName, 'invalid branch name');

export function isBranchNotFoundGitError(error: unknown): boolean {
  if (error === null || error === undefined) return false;
  const message = error instanceof Error ? error.message : String(error);
  return /couldn'?t find remote ref|Remote branch .+ not found/i.test(message);
}

export type GitAuthFailureSubclass =
  | 'no-credential'
  | '401'
  | '403'
  | 'scope-mismatch'
  | 'ssh-auth'
  | 'not-found-as-identity'
  | 'unknown-auth';

export type ClassifiedGitAuthError =
  | { kind: 'auth'; subclass: GitAuthFailureSubclass }
  | { kind: 'non-auth' };

const GIT_AUTH_NO_CREDENTIAL_PATTERNS: RegExp[] = [
  /could not read (username|password)/i,
  /terminal prompts disabled/i,
  /user interactivity has been disabled/i,
  /unable to get password from user/i,
];

const GIT_AUTH_SCOPE_MISMATCH_PATTERNS: RegExp[] = [
  /insufficient scopes/i,
  /missing.*scope/i,
  /required scope/i,
];

const GIT_AUTH_SSH_PATTERNS: RegExp[] = [
  /permission denied.*\(publickey\)/i,
  /host key verification failed/i,
];

const GIT_AUTH_REPO_NOT_FOUND_PATTERN = /fatal:.*repository.*not found/i;

const GIT_AUTH_GENERAL_PATTERNS: RegExp[] = [
  /\b(401|403)\b/,
  /authentication failed/i,
  /authorization failed/i,
  /invalid credentials/i,
  /credential helper/i,
  /bad credentials/i,
  /token.*expired/i,
  /expired.*token/i,
  GIT_AUTH_REPO_NOT_FOUND_PATTERN,
];

function gitAuthExtractStderr(error: unknown): string {
  if (error === null || typeof error !== 'object') return '';
  const git = (error as { git?: unknown }).git;
  return git == null ? '' : String(git);
}

export function classifyGitAuthError(error: unknown): ClassifiedGitAuthError {
  if (error === null || error === undefined) return { kind: 'non-auth' };
  const message = error instanceof Error ? error.message : String(error);
  const combined = `${message}\n${gitAuthExtractStderr(error)}`;

  if (GIT_AUTH_NO_CREDENTIAL_PATTERNS.some((re) => re.test(combined))) {
    return { kind: 'auth', subclass: 'no-credential' };
  }
  if (GIT_AUTH_SCOPE_MISMATCH_PATTERNS.some((re) => re.test(combined))) {
    return { kind: 'auth', subclass: 'scope-mismatch' };
  }
  if (GIT_AUTH_SSH_PATTERNS.some((re) => re.test(combined))) {
    return { kind: 'auth', subclass: 'ssh-auth' };
  }
  if (GIT_AUTH_GENERAL_PATTERNS.some((re) => re.test(combined))) {
    if (/\b401\b/.test(combined) || /token.*expired/i.test(combined)) {
      return { kind: 'auth', subclass: '401' };
    }
    if (/\b403\b/.test(combined)) {
      return { kind: 'auth', subclass: '403' };
    }
    if (GIT_AUTH_REPO_NOT_FOUND_PATTERN.test(combined)) {
      return { kind: 'auth', subclass: 'not-found-as-identity' };
    }
    return { kind: 'auth', subclass: 'unknown-auth' };
  }
  return { kind: 'non-auth' };
}

export function isLoginFixableGitAuthError(classified: ClassifiedGitAuthError): boolean {
  if (classified.kind !== 'auth') return false;
  return (
    classified.subclass === 'no-credential' ||
    classified.subclass === '401' ||
    classified.subclass === 'unknown-auth'
  );
}

const BranchInfoSharedFields = {
  shareTargetExists: z.boolean(),
  dirtyConflicts: z
    .object({
      conflicts: z.boolean(),
      files: z.array(z.string().min(1)),
    })
    .loose(),
  branchIsLocal: z.boolean(),
  shareTargetOnOriginBranch: z.boolean().optional(),
};

export const BranchInfoResponseSchema = z.discriminatedUnion('detached', [
  z
    .object({
      detached: z.literal(false),
      currentBranch: z.string().min(1).nullable(),
      currentHeadSha: z.null(),
      ...BranchInfoSharedFields,
    })
    .loose(),
  z
    .object({
      detached: z.literal(true),
      currentBranch: z.null(),
      currentHeadSha: z.string().min(1),
      ...BranchInfoSharedFields,
    })
    .loose(),
]) satisfies StandardSchemaV1;
export type BranchInfoResponse = z.infer<typeof BranchInfoResponseSchema>;

export const CheckoutRequestSchema = z
  .object({
    branch: refineBranchName(z.string().min(1)),
    principalId: z.string().optional(),
    fastForward: z.boolean().optional(),
  })
  .loose() satisfies StandardSchemaV1;
export type CheckoutRequest = z.infer<typeof CheckoutRequestSchema>;

export const CheckoutFailureReasonSchema = z.enum([
  'dirty-conflict',
  'branch-not-found',
  'fetch-failed',
  'checkout-failed',
  'branch-in-other-worktree',
  'ff-diverged',
  'unsafe-symlinks',
  'symlink-check-failed',
]) satisfies StandardSchemaV1;
export type CheckoutFailureReason = z.infer<typeof CheckoutFailureReasonSchema>;

export const CheckoutResponseSchema = z.discriminatedUnion('ok', [
  z
    .object({
      ok: z.literal(true),
    })
    .loose(),
  z
    .object({
      ok: z.literal(false),
      reason: CheckoutFailureReasonSchema,
      files: z.array(z.string().min(1)).optional(),
      otherWorktreePath: z.string().min(1).optional(),
      refusedSymlinkPaths: RefusedSymlinkPathsSchema.optional(),
    })
    .loose(),
]) satisfies StandardSchemaV1;
export type CheckoutResponse = z.infer<typeof CheckoutResponseSchema>;
