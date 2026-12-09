import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export const seedDir = fileURLToPath(new URL('../seed/', import.meta.url));

export function readSeedConfig() {
  return {
    ...JSON.parse(readFileSync(join(seedDir, 'wikis.json'), 'utf8')),
    history: JSON.parse(readFileSync(join(seedDir, 'history.json'), 'utf8')),
  };
}

function filesUnder(dir) {
  const found = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) found.push(...filesUnder(path));
    else found.push(path);
  }
  return found;
}

function git(args, cwd, env = {}) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
}

function laterLines(steps, index, path) {
  const lines = new Set();
  for (const step of steps.slice(index + 1)) {
    for (const line of step.lines?.[path] ?? []) lines.add(line);
  }
  return lines;
}

function writeStep(source, work, steps, index) {
  for (const file of filesUnder(source)) {
    const path = relative(source, file);
    const target = join(work, path);
    mkdirSync(join(target, '..'), { recursive: true });
    if (!path.endsWith('.md')) {
      cpSync(file, target);
      continue;
    }
    const hidden = laterLines(steps, index, path);
    const text = readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => !hidden.has(line))
      .join('\n');
    writeFileSync(target, text);
  }
}

function checkHiddenLines(source, steps, wikiName) {
  for (const step of steps) {
    for (const [path, lines] of Object.entries(step.lines ?? {})) {
      const fileLines = readFileSync(join(source, path), 'utf8').split('\n');
      for (const line of lines) {
        const count = fileLines.filter((fileLine) => fileLine === line).length;
        if (count !== 1) {
          throw new Error(
            `seed history ${wikiName}/${path}: line must occur exactly once, found ${count}: ${JSON.stringify(line)}`,
          );
        }
      }
    }
  }
}

export function buildSeedRepos(workRoot, config = readSeedConfig()) {
  const bares = {};
  for (const wiki of config.wikis) {
    const source = join(seedDir, wiki.name);
    const steps = config.history[wiki.name] ?? [{ author: config.admin, message: 'Seed' }];
    checkHiddenLines(source, steps, wiki.name);
    const work = join(workRoot, 'work', wiki.name);
    mkdirSync(work, { recursive: true });
    git(['init', '-q', '--initial-branch', 'main', work], workRoot);
    steps.forEach((step, index) => {
      writeStep(source, work, steps, index);
      const person = config.people[step.author];
      const who = {
        GIT_AUTHOR_NAME: person.login,
        GIT_AUTHOR_EMAIL: `${person.login}@example.org`,
        GIT_COMMITTER_NAME: person.login,
        GIT_COMMITTER_EMAIL: `${person.login}@example.org`,
        ...(step.date === undefined
          ? {}
          : { GIT_AUTHOR_DATE: step.date, GIT_COMMITTER_DATE: step.date }),
      };
      git(['add', '-A'], work);
      git(['commit', '-q', '--allow-empty', '-m', step.message], work, who);
    });
    const bare = join(workRoot, 'bare', `${wiki.name}.git`);
    git(['clone', '-q', '--bare', work, bare], workRoot);
    bares[wiki.name] = bare;
  }
  return bares;
}
