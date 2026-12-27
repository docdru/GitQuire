import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionUser } from '../access-gate.ts';
import type { HostPull } from '../github-pulls.ts';
import { runGitSync } from '../repo-bootstrap.ts';
import type { ChangedPage } from './model.ts';
import {
  createProposalStore,
  createProposals,
  type Proposals,
  withProposals,
} from './proposals.ts';
import { plainGitRemote } from './remote.ts';
import { createDraftService, DraftError, type DraftService } from './service.ts';
import { createDraftStore } from './store.ts';
import { createTestRepos, fakeInstances, git, type TestRepos } from './test-repo.test-helper.ts';

const LENA: SessionUser = { id: 7, login: 'lena', name: 'Lena', avatarUrl: '' };
const BOB: SessionUser = { id: 43, login: 'bob', name: 'Bob B', avatarUrl: '' };
const silentLog = { info: () => {}, warn: () => {}, error: () => {} };
const IDENTITY = ['-c', 'user.name=Lena', '-c', 'user.email=lena@example.com'];

let repos: TestRepos;
let drafts: DraftService;
let draftStore: ReturnType<typeof createDraftStore>;
let proposals: Proposals;
let pulls: HostPull[];
let files: Record<number, ChangedPage[]>;
let fileCalls: number;

function pushPull(number: number, branch: string | undefined, path: string, content: string) {
  const work = join(repos.root, `work-${number}`);
  git(['clone', '--quiet', repos.origin, work], repos.root);
  writeFileSync(join(work, path), content);
  git(['add', '-A'], work);
  git([...IDENTITY, 'commit', '--quiet', '-m', `change ${path}`], work);
  if (branch !== undefined) git(['push', '--quiet', 'origin', `HEAD:refs/heads/${branch}`], work);
  git(['push', '--quiet', 'origin', `HEAD:refs/pull/${number}/head`], work);
  return git(['rev-parse', 'HEAD'], work).trim();
}

function pull(number: number, overrides: Partial<HostPull>): HostPull {
  return {
    number,
    title: `Change ${number}`,
    url: `https://github.example/o/r/pull/${number}`,
    head: `topic-${number}`,
    headSha: 'a'.repeat(40),
    headRepo: 'o/r',
    base: 'main',
    fork: false,
    draft: false,
    author: { id: LENA.id, login: LENA.login },
    requested: [],
    updatedAt: '2026-12-09T10:00:00Z',
    ...overrides,
  };
}

beforeEach(() => {
  repos = createTestRepos({ 'hello.md': '# Hello\n\nFirst.\n' });
  const store = createDraftStore(join(repos.root, 'drafts.json'));
  draftStore = store;
  drafts = createDraftService({
    projectDir: repos.live,
    store,
    instances: fakeInstances(repos),
    remote: plainGitRemote(repos.live, runGitSync, () => ({})),
    runGit: runGitSync,
    authEnv: () => ({}),
    baseBranch: async () => 'main',
    log: silentLog,
  });
  pulls = [];
  files = {};
  fileCalls = 0;
  proposals = createProposals({
    host: 'github',
    client: {
      openPulls: async () => pulls,
      pullFiles: async (number) => {
        fileCalls++;
        return files[number] ?? [];
      },
    },
    store: createProposalStore(join(repos.root, 'proposals.json')),
    drafts: () => store.all(),
    baseBranch: async () => 'main',
    projectDir: repos.live,
    checkoutDir: join(repos.root, 'proposals'),
    runGit: runGitSync,
    authEnv: () => ({}),
    log: silentLog,
    ttlMs: 0,
  });
});

afterEach(() => repos.cleanup());

describe('proposed pull requests', () => {
  it('lists open pull requests that change pages and are not GitQuire drafts', async () => {
    pulls = [
      pull(1, {}),
      pull(2, { head: 'draft/notes' }),
      pull(3, { base: 'other' }),
      pull(4, { head: 'draft/theirs', fork: true, headRepo: 'mvidal/r', requested: ['Bob'] }),
      pull(5, {}),
    ];
    files = {
      1: [{ path: 'hello.md', change: 'modified' }],
      2: [{ path: 'hello.md', change: 'modified' }],
      3: [{ path: 'hello.md', change: 'modified' }],
      4: [{ path: 'es/glossary.md', change: 'added' }],
      5: [{ path: '.github/workflows/ci.yml', change: 'modified' }],
    };
    const listed = await proposals.list(BOB);
    expect(listed.map((entry) => [entry.slug, entry.fork, entry.waiting])).toEqual([
      ['pr-4', true, true],
      ['pr-1', false, false],
    ]);
    await proposals.list(BOB);
    expect(fileCalls).toBe(3);
  });

  it('leaves out a pull request that an open draft already tracks', async () => {
    const draft = await drafts.create(LENA, 'Mine');
    draftStore.put({ ...draft, pull: 1 });
    pulls = [pull(1, {})];
    files = { 1: [{ path: 'hello.md', change: 'modified' }] };
    expect(await proposals.list(BOB)).toEqual([]);
  });

  it('fetches the pull request for review and shows its changes', async () => {
    const head = pushPull(9, undefined, 'hello.md', '# Hello\n\nFirst, better.\n');
    pulls = [pull(9, { fork: true, headSha: head, head: 'patch-1', headRepo: 'mvidal/r' })];
    files = { 9: [{ path: 'hello.md', change: 'modified' }] };
    await proposals.prepare('pr-9');
    expect(proposals.changes('pr-9')).toEqual([
      {
        path: 'hello.md',
        change: 'modified',
        before: '# Hello\n\nFirst.\n',
        after: '# Hello\n\nFirst, better.\n',
      },
    ]);
    expect(proposals.openedSlugs()).toEqual(['pr-9']);
    expect(proposals.head('pr-9')).toBe(head);
    expect(git(['rev-parse', 'HEAD'], proposals.dir('pr-9')).trim()).toBe(head);
    const record = proposals.record('pr-9');
    expect(record).toMatchObject({ slug: 'pr-9', pull: 9, status: 'review' });
    expect(record?.baseSha).toBe(git(['rev-parse', 'main'], repos.origin).trim());
  });

  it('shows changed pages whose names have spaces or umlauts', async () => {
    const head = pushPull(9, undefined, 'Größe und Maße.md', '# New\n');
    pulls = [pull(9, { fork: true, headSha: head, head: 'patch-1', headRepo: 'mvidal/r' })];
    files = { 9: [{ path: 'Größe und Maße.md', change: 'added' }] };
    await proposals.prepare('pr-9');
    expect(proposals.changes('pr-9')).toMatchObject([
      { path: 'Größe und Maße.md', change: 'added', after: '# New\n' },
    ]);
  });

  it('keeps verdicts on a pull request and refuses one from its author', async () => {
    pulls = [pull(1, {})];
    files = { 1: [{ path: 'hello.md', change: 'modified' }] };
    await proposals.refresh();
    const reviewDrafts = withProposals(drafts, proposals);
    const draft = reviewDrafts.review('pr-1', BOB, 'approved', 'Looks good', 'b'.repeat(40));
    expect(draft.reviews).toMatchObject([{ login: 'bob', verdict: 'approved' }]);
    expect(reviewDrafts.get('pr-1')?.reviews).toHaveLength(1);
    expect(() => reviewDrafts.review('pr-1', LENA, 'approved', '')).toThrow(DraftError);
    expect(await reviewDrafts.ensurePull('pr-1')).toBe(1);
  });

  it('refuses to open a fork pull request as a draft', async () => {
    pulls = [pull(4, { fork: true, headRepo: 'mvidal/r' })];
    files = { 4: [{ path: 'hello.md', change: 'modified' }] };
    await proposals.refresh();
    await expect(proposals.adoption('pr-4')).rejects.toMatchObject({ code: 'review-only' });
    await expect(
      drafts.adopt({
        slug: 'pr-4',
        pull: 4,
        branch: 'topic-4',
        fork: true,
        title: 'x',
        base: 'main',
        baseSha: 'c'.repeat(40),
        author: LENA,
        reviews: [],
        requests: [],
      }),
    ).rejects.toMatchObject({ code: 'review-only' });
  });

  it('opens a same-repository pull request as a draft and keeps its slug', async () => {
    const head = pushPull(12, 'docs/typos', 'hello.md', '# Hello\n\nFirst!\n');
    pulls = [pull(12, { head: 'docs/typos', headSha: head, requested: ['bob'] })];
    files = { 12: [{ path: 'hello.md', change: 'modified' }] };
    await proposals.refresh();
    proposals.review('pr-12', BOB, 'comment', 'Thanks');
    const draft = await drafts.adopt(await proposals.adoption('pr-12'));
    proposals.forget('pr-12');
    expect(draft).toMatchObject({
      slug: 'pr-12',
      branch: 'docs/typos',
      pull: 12,
      status: 'review',
      adopted: true,
      author: { id: 7, login: 'lena' },
    });
    expect(draft.reviews).toMatchObject([{ login: 'bob', verdict: 'comment' }]);
    expect(draft.requests[0]?.logins).toEqual(['bob']);
    expect(existsSync(proposals.dir('pr-12'))).toBe(false);
    expect(proposals.has('pr-12')).toBe(false);
    expect(await proposals.list(BOB)).toEqual([]);
    await expect(drafts.adopt(adoptionOf(draft))).rejects.toMatchObject({
      code: 'already-a-draft',
    });
  });

  it('never gives a new draft a slug that names a pull request', async () => {
    const draft = await drafts.create(LENA, 'PR 12');
    expect(draft.slug).toBe('pr-12-2');
  });
});

function adoptionOf(draft: { slug: string; pull?: number; branch: string }) {
  return {
    slug: draft.slug,
    pull: draft.pull ?? 0,
    branch: draft.branch,
    fork: false,
    title: 'again',
    base: 'main',
    baseSha: 'c'.repeat(40),
    author: LENA,
    reviews: [],
    requests: [],
  };
}
