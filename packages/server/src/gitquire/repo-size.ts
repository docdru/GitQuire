import { execFile } from 'node:child_process';

export interface LargeFile {
  path: string;
  bytes: number;
}

export interface RepositorySize {
  bytes: number;
  largest: LargeFile[];
}

export type GitText = (args: readonly string[], cwd: string) => Promise<string>;

const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

export const gitText: GitText = (args, cwd) =>
  new Promise((resolve, reject) => {
    execFile(
      'git',
      [...args],
      {
        cwd,
        encoding: 'utf8',
        maxBuffer: MAX_OUTPUT_BYTES,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      },
      (err, stdout) => (err ? reject(err) : resolve(stdout)),
    );
  });

export function parseCountObjects(output: string): number {
  const fields = new Map<string, number>();
  for (const line of output.split('\n')) {
    const match = /^([a-z-]+):\s*(\d+)$/.exec(line.trim());
    if (match?.[1] !== undefined && match[2] !== undefined) fields.set(match[1], Number(match[2]));
  }
  return ((fields.get('size') ?? 0) + (fields.get('size-pack') ?? 0)) * 1024;
}

export function largestFiles(lsTree: string, count: number): LargeFile[] {
  const files: LargeFile[] = [];
  for (const entry of lsTree.split('\0')) {
    const tab = entry.indexOf('\t');
    if (tab < 0) continue;
    const meta = entry.slice(0, tab).trim().split(/\s+/);
    if (meta[1] !== 'blob') continue;
    const bytes = Number(meta[3]);
    if (!Number.isFinite(bytes)) continue;
    files.push({ path: entry.slice(tab + 1), bytes });
  }
  files.sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));
  return files.slice(0, count);
}

export async function repositorySize(
  projectDir: string,
  git: GitText = gitText,
): Promise<RepositorySize> {
  const counted = await git(['count-objects', '-v'], projectDir);
  let tree = '';
  try {
    tree = await git(['ls-tree', '-r', '-l', '-z', 'HEAD'], projectDir);
  } catch {
    tree = '';
  }
  return { bytes: parseCountObjects(counted), largest: largestFiles(tree, 10) };
}
