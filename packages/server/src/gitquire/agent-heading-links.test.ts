import { describe, expect, test, vi } from 'vitest';
import { normalizeSummary } from '../agent-write-summary.ts';
import type { AttributableActor } from '../extract-actor-identity.ts';
import {
  type AgentHeadingLinkDeps,
  agentWriterActor,
  createAgentHeadingLinkFollower,
  headingChangesBetween,
  headingLinksMissingWarning,
  headingLinksUpdatedWarning,
} from './agent-heading-links.ts';

const actor = agentWriterActor(
  {
    writerId: 'agent-x',
    displayName: 'X',
    colorSeed: undefined,
    clientName: undefined,
    clientVersion: undefined,
    label: undefined,
  },
  {},
);

function deps(overrides: Partial<AgentHeadingLinkDeps> = {}): AgentHeadingLinkDeps {
  return {
    performHeadingRename: async () => ({ rewrittenDocs: [] }),
    recordHeadingRenameWrite: () => {},
    countMissingHeadingLinks: async () => ({ headings: [], pages: 0 }),
    displayPath: (docName) => `${docName}.md`,
    warn: () => {},
    ...overrides,
  };
}

describe('headingChangesBetween', () => {
  test('tells renamed headings from removed ones', () => {
    expect(headingChangesBetween('# A\n\n## Install\n\n## FAQ\n', '# A\n\n## Setup\n')).toEqual({
      renames: [],
      removedSlugs: ['install', 'faq'],
    });
    expect(
      headingChangesBetween('# A\n\n## Install\n\n## FAQ\n', '# A\n\n## Setup\n\n## FAQ\n'),
    ).toEqual({
      renames: [{ fromSlug: 'install', toSlug: 'setup', toText: 'Setup' }],
      removedSlugs: [],
    });
  });

  test('a page whose body starts with a second frontmatter-like block keeps it as a heading', () => {
    const before = '---\ntitle: x\n---\n---\na: b\n---\n\n## Install\n';
    const after = '---\ntitle: x\n---\n---\na: c\n---\n\n## Install\n';
    expect(headingChangesBetween(before, after)).toEqual({
      renames: [{ fromSlug: 'a-b', toSlug: 'a-c', toText: 'a: c' }],
      removedSlugs: [],
    });
    expect(headingChangesBetween(before, '---\ntitle: x\n---\n---\n\n## Install\n')).toEqual({
      renames: [],
      removedSlugs: ['a-b'],
    });
  });

  test('a change outside the headings finds nothing', () => {
    expect(headingChangesBetween('# A\n\nOne.\n', '# A\n\nTwo.\n')).toEqual({
      renames: [],
      removedSlugs: [],
    });
  });
});

describe('result lines', () => {
  test('the updated list stops at ten pages', () => {
    const names = Array.from({ length: 12 }, (_, i) => `p${i}`);
    expect(headingLinksUpdatedWarning(names, (n) => `${n}.md`)?.message).toBe(
      'Updated links to renamed headings in: p0.md, p1.md, p2.md, p3.md, p4.md, p5.md, p6.md, p7.md, p8.md, p9.md and 2 more',
    );
    expect(headingLinksUpdatedWarning([], (n) => n)).toBeUndefined();
  });

  test('missing-heading lines count links and pages', () => {
    expect(
      headingLinksMissingWarning({ headings: [{ slug: 'setup', links: 1, pages: 1 }], pages: 1 })
        ?.message,
    ).toBe('1 link in 1 page points to #setup, which no longer exists');
    expect(
      headingLinksMissingWarning({
        headings: [
          { slug: 'setup', links: 2, pages: 1 },
          { slug: 'faq', links: 1, pages: 1 },
        ],
        pages: 2,
      })?.message,
    ).toBe('3 links in 2 pages point to #setup and #faq, which no longer exist');
    expect(headingLinksMissingWarning({ headings: [], pages: 0 })).toBeUndefined();
  });
});

describe('createAgentHeadingLinkFollower', () => {
  const before = '# A\n\n## Install\n';
  const after = '# A\n\n## Setup\n';

  test('renames as an agent, attributes the rewritten pages and lists only the other pages', async () => {
    const performHeadingRename = vi.fn(async () => ({
      rewrittenDocs: [{ docName: 'a' }, { docName: 'b' }],
    }));
    const recordHeadingRenameWrite = vi.fn();
    const follow = createAgentHeadingLinkFollower(
      deps({ performHeadingRename, recordHeadingRenameWrite }),
    );

    const warnings = await follow({ docName: 'a', before, after, actor });

    const rename = {
      docName: 'a',
      renames: [{ fromSlug: 'install', toSlug: 'setup', toText: 'Setup' }],
    };
    expect(performHeadingRename).toHaveBeenCalledWith(rename, {
      includeSourcePage: true,
      origin: 'agent',
    });
    expect(recordHeadingRenameWrite).toHaveBeenCalledWith(rename, ['a', 'b'], actor, 'agent');
    expect(warnings.map((w) => w.message)).toEqual(['Updated links to renamed headings in: b.md']);
  });

  test('a person fixing the page renames with editor wording, not as an agent', async () => {
    const performHeadingRename = vi.fn(async () => ({ rewrittenDocs: [{ docName: 'b' }] }));
    const recordHeadingRenameWrite = vi.fn();
    const follow = createAgentHeadingLinkFollower(
      deps({ performHeadingRename, recordHeadingRenameWrite }),
    );
    const person: AttributableActor = {
      kind: 'principal',
      writerId: 'p-1',
      displayName: 'Pat',
      colorSeed: 'p-1',
      actor: {},
      summary: normalizeSummary(undefined),
    };

    await follow({ docName: 'a', before, after, actor: person });

    expect(performHeadingRename).toHaveBeenCalledWith(expect.anything(), {
      includeSourcePage: true,
      origin: 'editor',
    });
    expect(recordHeadingRenameWrite).toHaveBeenCalledWith(
      expect.anything(),
      ['b'],
      person,
      'editor',
    );
  });

  test('nothing rewritten means nothing attributed and no line', async () => {
    const recordHeadingRenameWrite = vi.fn();
    const follow = createAgentHeadingLinkFollower(deps({ recordHeadingRenameWrite }));
    expect(await follow({ docName: 'a', before, after, actor })).toEqual([]);
    expect(recordHeadingRenameWrite).not.toHaveBeenCalled();
  });

  test('a failing link step is logged and reported, never thrown', async () => {
    const warn = vi.fn();
    const follow = createAgentHeadingLinkFollower(
      deps({
        performHeadingRename: async () => {
          throw new Error('page in conflict');
        },
        warn,
      }),
    );

    const warnings = await follow({ docName: 'a', before, after, actor });

    expect(warn).toHaveBeenCalledOnce();
    expect(warnings).toEqual([
      {
        kind: 'heading-links-not-updated',
        message:
          'Links to renamed headings may not all have been updated (#install → #setup); the write itself landed.',
      },
    ]);
  });

  test('a failing count of links to removed headings adds nothing', async () => {
    const warn = vi.fn();
    const follow = createAgentHeadingLinkFollower(
      deps({
        countMissingHeadingLinks: async () => {
          throw new Error('index busy');
        },
        warn,
      }),
    );
    expect(await follow({ docName: 'a', before, after: '# A\n', actor })).toEqual([]);
    expect(warn).toHaveBeenCalledOnce();
  });
});
