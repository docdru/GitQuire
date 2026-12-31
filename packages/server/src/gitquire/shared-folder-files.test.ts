import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionUser } from './access-gate.ts';
import { createDrafts, type Drafts } from './drafts/setup.ts';
import { createTestRepos, git, type TestRepos } from './drafts/test-repo.test-helper.ts';
import { resumeCheckout } from './repo-bootstrap.ts';

const ALICE: SessionUser = { id: 42, login: 'alice', name: 'Alice A', avatarUrl: '' };
const TEMPLATE = 'Books/.gitquire/templates/book.md';
const PROPERTIES = 'Books/.gitquire/frontmatter.yml';
const ROOT_TEMPLATE = '.gitquire/templates/note.md';
const DOOR = {
  host: 'github',
  repo: { owner: 'alice', name: 'notes' },
  webUrl: 'https://example.org',
  gitHost: 'example.org',
} as const;

let repos: TestRepos;
let running: Drafts[];

beforeEach(() => {
  repos = createTestRepos({ 'hello.md': 'hello\n', 'Books/old.md': 'old\n' });
  running = [];
});

afterEach(async () => {
  for (const drafts of running) await drafts.stop();
  repos.cleanup();
});

function write(dir: string, path: string, content: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content);
}

function initLocalOnly(dir: string): void {
  write(dir, '.gitquire/config.yml', 'content:\n  dir: .\n');
  write(dir, '.gitquire/.gitignore', 'local/\n');
  write(dir, '.okignore', '');
  write(dir, '.git/info/exclude', '# local\n.gitquire/\n.okignore\n');
}

function draftsOf(): Drafts {
  const drafts = createDrafts({
    env: {},
    projectDir: repos.live,
    cli: [],
    initProject: initLocalOnly,
    appConfig: undefined,
    client: undefined,
    token: () => undefined,
    sessionUser: () => undefined,
    agentOwner: () => undefined,
    log: { info: () => {}, warn: () => {}, error: () => {} },
  });
  if (drafts === undefined) throw new Error('drafts are off');
  running.push(drafts);
  return drafts;
}

function writeFolderFiles(dir: string): void {
  write(dir, 'Books/.gitquire/config.yml', '');
  write(dir, 'Books/.gitquire/.gitignore', '');
  write(dir, 'Books/.gitquire/local/state.json', '{}');
  for (const folder of ['', 'Books/']) {
    write(dir, `${folder}.gitquire/templates/server.pem`, '');
    write(dir, `${folder}.gitquire/templates/.hidden.md`, '');
    write(dir, `${folder}.gitquire/templates/.ssh/id_rsa`, '');
    write(dir, `${folder}.gitquire/templates/sub/nested.md`, '');
    write(dir, `${folder}.gitquire/templates/folder.md/nested.md`, '');
  }
  write(dir, TEMPLATE, '# Book\n');
  write(dir, PROPERTIES, 'icon: book\n');
  write(dir, ROOT_TEMPLATE, '# Note\n');
}

function untracked(dir: string): string[] {
  return git(['ls-files', '--others', '--exclude-standard'], dir).split('\n').filter(Boolean);
}

describe('templates and folder properties made in a draft', () => {
  it('are published and arrive in a fresh clone, without the server files', async () => {
    const { service, instances } = draftsOf();
    const draft = await service.create(ALICE, 'My draft');
    await instances.prepareDir(draft);
    const dir = instances.dir(draft.slug);
    writeFolderFiles(dir);
    write(dir, 'dist/.gitquire/frontmatter.yml', 'icon: x\n');
    write(dir, 'node_modules/pkg/.gitquire/templates/x.md', 'x\n');
    rmSync(join(dir, 'Books/old.md'));

    expect(service.changes(draft.slug).map(({ path, change }) => `${change} ${path}`)).toEqual(
      expect.arrayContaining([
        `added ${TEMPLATE}`,
        `added ${PROPERTIES}`,
        `added ${ROOT_TEMPLATE}`,
        'deleted Books/old.md',
      ]),
    );
    await service.publish(draft.slug, ALICE);

    const clone = mkdtempSync(join(tmpdir(), 'gq-clone-'));
    git(['clone', '--quiet', repos.origin, clone], repos.root);
    const files = git(['ls-files'], clone).split('\n').filter(Boolean).sort();
    rmSync(clone, { recursive: true, force: true });
    expect(files).toEqual([ROOT_TEMPLATE, PROPERTIES, TEMPLATE, 'hello.md'].sort());
  });

  it('count as a change of their own', async () => {
    const { service, instances } = draftsOf();
    const draft = await service.create(ALICE, 'My draft');
    await instances.prepareDir(draft);
    write(instances.dir(draft.slug), TEMPLATE, '# Book\n');
    expect((await service.markReady(draft.slug, ALICE, [], '')).status).toBe('review');
  });

  it('are no longer hidden in a draft that was opened before the fix', async () => {
    const first = draftsOf();
    const draft = await first.service.create(ALICE, 'My draft');
    await first.instances.prepareDir(draft);
    const dir = first.instances.dir(draft.slug);
    initLocalOnly(dir);
    writeFolderFiles(dir);

    draftsOf();

    expect(untracked(dir).sort()).toEqual([ROOT_TEMPLATE, PROPERTIES, TEMPLATE].sort());
  });
});

describe('the live copy of a wiki', () => {
  it('stops hiding templates and folder properties, and keeps server files out of Git', async () => {
    initLocalOnly(repos.live);
    writeFolderFiles(repos.live);
    write(repos.live, '.gitquire/local/state.json', '{}');
    expect(untracked(repos.live)).toEqual([]);

    expect(await resumeCheckout(repos.live, DOOR)).toBe(true);
    const exclude = readFileSync(join(repos.live, '.git/info/exclude'), 'utf8');
    expect(await resumeCheckout(repos.live, DOOR)).toBe(true);

    expect(untracked(repos.live).sort()).toEqual([ROOT_TEMPLATE, PROPERTIES, TEMPLATE].sort());
    expect(readFileSync(join(repos.live, '.git/info/exclude'), 'utf8')).toBe(exclude);
    expect(exclude).toContain('# local\n');
  });

  it('keeps sharing its settings when they were shared on purpose', async () => {
    initLocalOnly(repos.live);
    write(repos.live, '.git/info/exclude', '# local\n');
    expect(await resumeCheckout(repos.live, DOOR)).toBe(true);
    expect(readFileSync(join(repos.live, '.git/info/exclude'), 'utf8')).toBe('# local\n');
  });

  it('is set up again when the clone brought templates but no settings', async () => {
    write(repos.live, ROOT_TEMPLATE, '# Note\n');
    expect(await resumeCheckout(repos.live, DOOR)).toBe(false);
  });
});
