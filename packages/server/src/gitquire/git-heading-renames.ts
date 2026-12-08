import { spawn } from 'node:child_process';
import {
  detectHeadingRenames,
  type HeadingSlugChange,
} from '@gitquire/core/gitquire/heading-renames';
import { DocInConflictError } from '../conflict-errors.ts';
import { isSupportedDocFile, stripDocExtension } from '../doc-extensions.ts';
import type { ManagedRenameRewrittenDoc } from '../http/file-ops-routes.ts';
import { getLogger } from '../logger.ts';
import type { HeadingRename, HeadingRenameOptions } from '../managed-rename-rewrite.ts';
import { headingRenameCommitSubject } from '../managed-rename-rewrite.ts';

const log = getLogger('git-heading-renames');

const GIT_MOVE_PAGE_COMPARE_LIMIT = 500;
export const GIT_HEADING_RENAMES_COMBINED_SUBJECT = 'Update links to renamed headings';

const GIT_READ_TIMEOUT_MS = 60_000;
const NULL_OBJECT = /^0+$/;
const REPOSITORY_SCOPED_GIT_VARIABLES = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
];

export interface GitMoveChangedPage {
  status: 'modified' | 'renamed';
  fromPath: string;
  toPath: string;
  fromBlob: string;
  toBlob: string;
}

export interface GitMoveLinkWork {
  headingRenames: HeadingRename[];
}

export interface CollectGitMoveLinkWorkInput {
  contentDir: string;
  oldHead: string;
  newHead: string;
  pageLimit?: number;
}

export interface GitMoveLinkRewriter {
  performHeadingRename: (
    rename: HeadingRename,
    options: HeadingRenameOptions,
  ) => Promise<{ rewrittenDocs: ManagedRenameRewrittenDoc[] }>;
  commitLinkRewrites: (
    entries: ReadonlyArray<{ docName: string; subject: string }>,
  ) => Promise<void>;
}

export interface GitMoveLinkOutcome {
  rewrittenDocs: string[];
  skippedInConflict: string[];
  failed: string[];
  subject: string | null;
}

function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of REPOSITORY_SCOPED_GIT_VARIABLES) delete env[name];
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_NO_LAZY_FETCH = '1';
  return env;
}

function runGit(cwd: string, args: readonly string[], input?: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-c', 'core.quotePath=false', ...args], {
      cwd,
      env: gitEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let settled = false;
    const settle = (error: Error | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(Buffer.concat(stdout));
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      settle(new Error(`git ${args[0]} timed out`));
    }, GIT_READ_TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 16) stderr.push(chunk);
    });
    child.stdin.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code !== 'EPIPE') settle(err);
    });
    child.on('error', (err) => settle(err));
    child.on('close', (code) => {
      if (code === 0) {
        settle(null);
        return;
      }
      const detail = Buffer.concat(stderr).toString('utf-8').slice(0, 500);
      settle(new Error(`git ${args[0]} exited with ${code}: ${detail}`));
    });
    child.stdin.end(input ?? '');
  });
}

function isComparablePage(contentRelPath: string): boolean {
  if (contentRelPath.startsWith('../')) return false;
  if (contentRelPath.split('/').some((segment) => segment.startsWith('.'))) return false;
  return isSupportedDocFile(contentRelPath);
}

export function parseRawDiff(raw: string): GitMoveChangedPage[] {
  const fields = raw.split('\0');
  const pages: GitMoveChangedPage[] = [];
  for (let i = 0; i < fields.length; i++) {
    const header = fields[i];
    if (!header?.startsWith(':')) continue;
    const [, , fromBlob = '', toBlob = '', status = ''] = header.slice(1).split(' ');
    const kind = status[0];
    const pathCount = kind === 'R' || kind === 'C' ? 2 : 1;
    const fromPath = fields[i + 1] ?? '';
    const toPath = pathCount === 2 ? (fields[i + 2] ?? '') : fromPath;
    i += pathCount;
    if (kind !== 'M' && kind !== 'R') continue;
    if (NULL_OBJECT.test(fromBlob) || NULL_OBJECT.test(toBlob) || fromBlob === toBlob) continue;
    if (!isComparablePage(fromPath) || !isComparablePage(toPath)) continue;
    pages.push({
      status: kind === 'R' ? 'renamed' : 'modified',
      fromPath,
      toPath,
      fromBlob,
      toBlob,
    });
  }
  return pages;
}

async function listChangedPages(
  contentDir: string,
  oldHead: string,
  newHead: string,
): Promise<GitMoveChangedPage[]> {
  const raw = await runGit(contentDir, [
    'diff',
    '--raw',
    '-z',
    '-M',
    '--no-abbrev',
    '--relative',
    oldHead,
    newHead,
  ]);
  return parseRawDiff(raw.toString('utf-8'));
}

async function readBlobs(cwd: string, blobs: readonly string[]): Promise<Map<string, string>> {
  const wanted = [...new Set(blobs)];
  const contents = new Map<string, string>();
  if (wanted.length === 0) return contents;
  const out = await runGit(cwd, ['cat-file', '--batch'], `${wanted.join('\n')}\n`);
  let offset = 0;
  for (const blob of wanted) {
    const headerEnd = out.indexOf(0x0a, offset);
    if (headerEnd < 0) break;
    const [sha, type, size] = out.subarray(offset, headerEnd).toString('utf-8').split(' ');
    if (type === 'missing' || size === undefined) {
      offset = headerEnd + 1;
      continue;
    }
    const length = Number(size);
    if (!Number.isFinite(length)) break;
    if (sha === blob && type === 'blob') {
      contents.set(blob, out.subarray(headerEnd + 1, headerEnd + 1 + length).toString('utf-8'));
    }
    offset = headerEnd + 1 + length + 1;
  }
  return contents;
}

export async function collectGitMoveLinkWork(
  input: CollectGitMoveLinkWorkInput,
): Promise<GitMoveLinkWork> {
  const limit = input.pageLimit ?? GIT_MOVE_PAGE_COMPARE_LIMIT;
  const changed = await listChangedPages(input.contentDir, input.oldHead, input.newHead);
  const compared = changed.slice(0, limit);
  if (changed.length > limit) {
    log.warn(
      { changed: changed.length, compared: compared.length, limit },
      `[git-heading-renames] ${changed.length} pages changed in one Git move; comparing headings in the first ${limit} only`,
    );
  }
  const blobs = await readBlobs(
    input.contentDir,
    compared.flatMap((page) => [page.fromBlob, page.toBlob]),
  );
  const headingRenames: HeadingRename[] = [];
  for (const page of compared) {
    const before = blobs.get(page.fromBlob);
    const after = blobs.get(page.toBlob);
    if (before === undefined || after === undefined) continue;
    const renames: HeadingSlugChange[] = detectHeadingRenames(before, after);
    if (renames.length === 0) continue;
    headingRenames.push({ docName: stripDocExtension(page.toPath), renames });
  }
  return { headingRenames };
}

function gitHeadingRenamesSubject(renamed: readonly HeadingRename[]): string {
  const [only] = renamed;
  if (renamed.length === 1 && only !== undefined) return headingRenameCommitSubject(only, 'git');
  return GIT_HEADING_RENAMES_COMBINED_SUBJECT;
}

export async function applyGitMoveLinkWork(
  work: GitMoveLinkWork,
  rewriter: GitMoveLinkRewriter,
  shouldStop: () => boolean = () => false,
): Promise<GitMoveLinkOutcome> {
  const outcome: GitMoveLinkOutcome = {
    rewrittenDocs: [],
    skippedInConflict: [],
    failed: [],
    subject: null,
  };
  const applied: HeadingRename[] = [];
  const rewritten = new Set<string>();
  for (const [index, rename] of work.headingRenames.entries()) {
    if (shouldStop()) {
      log.info(
        { left: work.headingRenames.length - index },
        '[git-heading-renames] stopping: the server is shutting down',
      );
      break;
    }
    try {
      const result = await rewriter.performHeadingRename(rename, {
        includeSourcePage: true,
        origin: 'git',
      });
      if (result.rewrittenDocs.length === 0) continue;
      applied.push(rename);
      for (const entry of result.rewrittenDocs) rewritten.add(entry.docName);
    } catch (err) {
      if (err instanceof DocInConflictError) {
        outcome.skippedInConflict.push(rename.docName);
        log.warn(
          { docName: rename.docName, file: err.file },
          `[git-heading-renames] skipped links to renamed headings in ${rename.docName}: a page they touch is in conflict`,
        );
        continue;
      }
      outcome.failed.push(rename.docName);
      log.error(
        { err, docName: rename.docName },
        `[git-heading-renames] updating links to renamed headings in ${rename.docName} failed`,
      );
    }
  }
  if (rewritten.size === 0) return outcome;
  const subject = gitHeadingRenamesSubject(applied);
  outcome.subject = subject;
  outcome.rewrittenDocs = [...rewritten].sort((a, b) => a.localeCompare(b));
  await rewriter.commitLinkRewrites(outcome.rewrittenDocs.map((docName) => ({ docName, subject })));
  log.info(
    { docs: outcome.rewrittenDocs.length, subject },
    `[git-heading-renames] updated links to renamed headings in ${outcome.rewrittenDocs.length} page(s)`,
  );
  return outcome;
}
