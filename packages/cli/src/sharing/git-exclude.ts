import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  GQ_DIR,
  isSharedFolderFile,
  LEGACY_SKILL_STORE_ROOT,
  pathspecArgs,
  SERVER_FILE_EXCLUDE_RULES,
  toPathspec,
} from '@gitquire/core';
import { discoverGitRepository } from '@gitquire/core/git-repository';

const GQ_IGNORE_FILENAME = '.okignore';

const [GQ_CARVE_CHILDREN, ...GQ_CARVE_FOLDER_FILES] = SERVER_FILE_EXCLUDE_RULES;
const GQ_CARVE_SKILLS_REINCLUDE = `!**/${LEGACY_SKILL_STORE_ROOT}/`;

export type ExcludeWriteResult =
  | { kind: 'updated'; appended: string[]; alreadyPresent: string[]; removed: string[] }
  | {
      kind: 'no-exclude';
      reason: 'no-git' | 'no-info-dir' | 'malformed-pointer' | 'inaccessible';
    };

export interface TrackedRefusal {
  kind: 'refused-tracked';
  tracked: string[];
  remediation: string;
}

export type SharingMode = 'shared' | 'local-only' | 'no-git';

export function getOkArtifactPaths(_projectRoot: string): readonly string[] {
  return [`${GQ_DIR}/`, GQ_IGNORE_FILENAME];
}

export function addOkPathsToGitExclude(
  projectRoot: string,
  paths: readonly string[],
): ExcludeWriteResult | TrackedRefusal {
  const tracked = probeTrackedOkPaths(projectRoot, paths).tracked;
  if (tracked.length > 0) {
    return {
      kind: 'refused-tracked',
      tracked,
      remediation: formatTrackedRemediation(tracked),
    };
  }
  const resolved = resolveExcludePath(projectRoot);
  if (resolved.kind !== 'ok') return resolved.result;

  const existing = existsSync(resolved.path) ? readFileSync(resolved.path, 'utf-8') : '';

  const presentVariants = collectPresentVariants(existing);

  const appended: string[] = [];
  const alreadyPresent: string[] = [];
  for (const p of paths) {
    if (hasAnyVariant(presentVariants, p) || isCarvedOut(presentVariants, p)) {
      alreadyPresent.push(p);
    } else {
      appended.push(p);
    }
  }

  if (appended.length === 0) {
    return { kind: 'updated', appended, alreadyPresent, removed: [] };
  }

  const separator =
    appended.length === 0 || existing.length === 0 || existing.endsWith('\n') ? '' : '\n';
  const additions = `${appended.join('\n')}\n`;
  try {
    writeFileSync(resolved.path, `${existing}${separator}${additions}`, 'utf-8');
  } catch {
    return { kind: 'no-exclude', reason: 'inaccessible' };
  }

  return { kind: 'updated', appended, alreadyPresent, removed: [] };
}

export function removeOkPathsFromGitExclude(
  projectRoot: string,
  paths: readonly string[],
): ExcludeWriteResult {
  const resolved = resolveExcludePath(projectRoot);
  if (resolved.kind !== 'ok') return resolved.result;
  if (!existsSync(resolved.path)) {
    return { kind: 'updated', appended: [], alreadyPresent: [], removed: [] };
  }

  const variantsByPath = paths.map((p) => buildVariants(p));
  const allVariants = new Set<string>();
  for (const set of variantsByPath) {
    for (const v of set) allVariants.add(v);
  }
  for (const rule of SERVER_FILE_EXCLUDE_RULES) allVariants.add(rule);
  allVariants.add(GQ_CARVE_SKILLS_REINCLUDE);

  let before: string;
  try {
    before = readFileSync(resolved.path, 'utf-8');
  } catch {
    return { kind: 'no-exclude', reason: 'inaccessible' };
  }
  const lines = before.split('\n');
  const removedLines = new Set<string>();
  const kept: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (allVariants.has(trimmed)) {
      removedLines.add(trimmed);
      continue;
    }
    kept.push(line);
  }

  const removed = [...removedLines];

  if (removedLines.size === 0) {
    return { kind: 'updated', appended: [], alreadyPresent: [], removed: [] };
  }

  const after = kept.join('\n');
  if (after !== before) {
    try {
      writeFileSync(resolved.path, after, 'utf-8');
    } catch {
      return { kind: 'no-exclude', reason: 'inaccessible' };
    }
  }
  return { kind: 'updated', appended: [], alreadyPresent: [], removed };
}

export function readSharingMode(projectRoot: string): SharingMode {
  const resolved = resolveExcludePath(projectRoot);
  if (resolved.kind !== 'ok') {
    return resolved.result.reason === 'no-git' ||
      resolved.result.reason === 'malformed-pointer' ||
      resolved.result.reason === 'inaccessible'
      ? 'no-git'
      : 'shared';
  }
  if (!existsSync(resolved.path)) return 'shared';
  let content: string;
  try {
    content = readFileSync(resolved.path, 'utf-8');
  } catch {
    return 'shared';
  }
  const present = collectPresentVariants(content);
  const artifacts = getOkArtifactPaths(projectRoot);
  for (const p of artifacts) {
    if (hasAnyVariant(present, p)) return 'local-only';
  }
  if (present.has(GQ_CARVE_CHILDREN)) return 'local-only';
  return 'shared';
}

export function getExcludedOkPaths(projectRoot: string): readonly string[] {
  const resolved = resolveExcludePath(projectRoot);
  if (resolved.kind !== 'ok') return [];
  if (!existsSync(resolved.path)) return [];
  let content: string;
  try {
    content = readFileSync(resolved.path, 'utf-8');
  } catch {
    return [];
  }
  const present = collectPresentVariants(content);
  const reported = getOkArtifactPaths(projectRoot).filter((p) => hasAnyVariant(present, p));
  const orphans = [...present].filter(
    (line) =>
      line === GQ_CARVE_SKILLS_REINCLUDE || SERVER_FILE_EXCLUDE_RULES.some((rule) => rule === line),
  );
  return [...reported, ...orphans];
}

export function probeTrackedOkPaths(
  projectRoot: string,
  paths: readonly string[],
): { tracked: string[] } {
  const tracked: string[] = [];
  for (const p of paths) {
    const abs = resolve(projectRoot, p);
    if (!existsSync(abs)) continue;
    if (p === `${GQ_DIR}/`) {
      tracked.push(...trackedServerFiles(projectRoot));
      continue;
    }
    try {
      execFileSync('git', ['ls-files', '--error-unmatch', ...pathspecArgs([p])], {
        cwd: projectRoot,
        stdio: ['ignore', 'ignore', 'ignore'],
      });
      tracked.push(p);
    } catch {}
  }
  return { tracked };
}

function trackedServerFiles(projectRoot: string): string[] {
  const dir = `${GQ_DIR}/`;
  let files: string[];
  try {
    files = execFileSync('git', ['ls-files', '-z', ...pathspecArgs([dir])], {
      cwd: projectRoot,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .split('\0')
      .filter((file) => file !== '');
  } catch {
    return [];
  }
  const serverFiles = files.filter((file) => !isSharedFolderFile(file.slice(dir.length)));
  if (serverFiles.length === 0) return [];
  return serverFiles.length === files.length ? [dir] : serverFiles;
}

const SHELL_AND_PATHSPEC_SAFE = /^[\w.\-/]+$/;

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function remediationOperand(path: string): string {
  return SHELL_AND_PATHSPEC_SAFE.test(path) ? path : shellQuote(toPathspec(path));
}

export function formatTrackedRemediation(tracked: readonly string[]): string {
  const lines: string[] = [];
  lines.push('Cannot switch GitQuire to local-only — these OK files are tracked upstream:');
  lines.push('');
  for (const p of tracked) lines.push(`  ${p}`);
  lines.push('');
  lines.push(
    ".git/info/exclude only hides files that git isn't already tracking. To proceed, untrack them first:",
  );
  lines.push('');
  for (const p of tracked) {
    const arg = p.replace(/\/$/, '');
    const recursive = p.endsWith('/') ? '-r ' : '';
    lines.push(`  git rm --cached ${recursive}-- ${remediationOperand(arg)}`);
  }
  lines.push('');
  lines.push(
    "Then re-run the command. Note: `git rm --cached` removes the files from the index — your teammates will see a deletion on their next pull. If you don't want that, leave sharing mode set to 'shared'.",
  );
  return lines.join('\n');
}

type ResolveExcludePathResult =
  | { kind: 'ok'; path: string }
  | { kind: 'no-exclude'; result: Extract<ExcludeWriteResult, { kind: 'no-exclude' }> };

function resolveExcludePath(projectRoot: string): ResolveExcludePathResult {
  const inspected = discoverGitRepository(projectRoot);
  switch (inspected.kind) {
    case 'repository': {
      const commonDir = inspected.repository.readCommonDir();
      if (commonDir.kind === 'unreadable') {
        return { kind: 'no-exclude', result: { kind: 'no-exclude', reason: 'inaccessible' } };
      }
      const info = join(commonDir.path, 'info');
      if (!existsSync(info)) {
        return { kind: 'no-exclude', result: { kind: 'no-exclude', reason: 'no-info-dir' } };
      }
      return { kind: 'ok', path: join(info, 'exclude') };
    }
    case 'absent':
      return { kind: 'no-exclude', result: { kind: 'no-exclude', reason: 'no-git' } };
    case 'malformed-pointer':
      return {
        kind: 'no-exclude',
        result: { kind: 'no-exclude', reason: 'malformed-pointer' },
      };
    case 'inaccessible':
      return { kind: 'no-exclude', result: { kind: 'no-exclude', reason: 'inaccessible' } };
  }
}

function buildVariants(path: string): Set<string> {
  const noTrail = path.replace(/\/$/, '');
  return new Set([path, noTrail, `/${path}`, `/${noTrail}`]);
}

function hasAnyVariant(presentVariants: Set<string>, path: string): boolean {
  for (const v of buildVariants(path)) {
    if (presentVariants.has(v)) return true;
  }
  return false;
}

function isCarvedOut(present: Set<string>, path: string): boolean {
  return (
    path === `${GQ_DIR}/` &&
    present.has(GQ_CARVE_CHILDREN) &&
    GQ_CARVE_FOLDER_FILES.every((rule) => present.has(rule))
  );
}

function collectPresentVariants(excludeFileContent: string): Set<string> {
  const present = new Set<string>();
  for (const raw of excludeFileContent.split('\n')) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) continue;
    present.add(trimmed);
  }
  return present;
}
