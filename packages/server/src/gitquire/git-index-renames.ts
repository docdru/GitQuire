import { runGit } from './git-heading-renames.ts';

export interface IndexMove {
  from: string;
  to: string;
}

export async function renameInGitIndex(
  projectDir: string,
  moves: readonly IndexMove[],
): Promise<void> {
  const prefix = (await runGit(projectDir, ['rev-parse', '--show-prefix'])).toString('utf8').trim();
  const targets = new Map(moves.map(({ from, to }) => [`${prefix}${from}`, `${prefix}${to}`]));
  const listed = await runGit(projectDir, ['ls-files', '--full-name', '--stage', '-z']);
  const removed: string[] = [];
  const added: string[] = [];
  for (const entry of listed.toString('utf8').split('\0')) {
    const tab = entry.indexOf('\t');
    const path = entry.slice(tab + 1);
    const target = targets.get(path);
    if (tab === -1 || target === undefined) continue;
    const [mode, object, stage] = entry.slice(0, tab).split(' ');
    if (stage !== '0' || object === undefined) continue;
    removed.push(`0 ${'0'.repeat(object.length)}\t${path}\0`);
    added.push(`${mode} ${object}\t${target}\0`);
  }
  if (removed.length === 0) return;
  const input = [...removed, ...added].join('');
  await runGit(projectDir, ['update-index', '-z', '--index-info'], input);
}
