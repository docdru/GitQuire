import { describe, expect, test } from 'vitest';
import {
  anchorNamesHeading,
  type HeadingRename,
  headingRenameCommitSubject,
  rewriteHeadingLinks,
} from './managed-rename-rewrite.ts';
import { buildProjectWikiLinkLookup } from './project-wiki-link-lookup.ts';

const lookup = buildProjectWikiLinkLookup(['guides/setup', 'guides/other', 'notes/plan']);

const rename: HeadingRename = {
  docName: 'guides/setup',
  renames: [{ fromSlug: 'install', toSlug: 'install-the-app', toText: 'Install the app' }],
};

function rewrite(markdown: string, source = 'notes/plan') {
  return rewriteHeadingLinks(markdown, source, rename, lookup);
}

describe('anchorNamesHeading', () => {
  test('a slug, the heading text or an encoded form names the heading', () => {
    expect(anchorNamesHeading('install', 'install')).toBe(true);
    expect(anchorNamesHeading('Install', 'install')).toBe(true);
    expect(anchorNamesHeading('%49nstall', 'install')).toBe(true);
    expect(anchorNamesHeading('install-1', 'install')).toBe(false);
  });
});

describe('rewriteHeadingLinks', () => {
  test('wiki links keep their form: a slug stays a slug, text becomes the new text', () => {
    const result = rewrite('See [[guides/setup#install]] and [[setup#Install|how]].\n');
    expect(result.markdown).toBe(
      'See [[guides/setup#install-the-app]] and [[setup#Install the app|how]].\n',
    );
    expect(result.rewrites).toBe(2);
  });

  test('markdown links get the new slug and keep the path as written', () => {
    const result = rewrite('[a](../guides/setup.md#install) [b](/guides/setup.md#install "t")\n');
    expect(result.markdown).toBe(
      '[a](../guides/setup.md#install-the-app) [b](/guides/setup.md#install-the-app "t")\n',
    );
    expect(result.rewrites).toBe(2);
  });

  test('links to other headings, other pages and same-page links stay as they are', () => {
    const source =
      '[[guides/setup#faq]] [[guides/other#install]] [[#install]] [x](#install) [[guides/setup]]\n';
    expect(rewrite(source)).toEqual({ markdown: source, rewrites: 0 });
  });

  test('code spans and fences are left alone', () => {
    const source = '`[[guides/setup#install]]`\n\n```\n[[guides/setup#install]]\n```\n';
    expect(rewrite(source)).toEqual({ markdown: source, rewrites: 0 });
  });

  test('frontmatter typed links are rewritten too', () => {
    const result = rewrite('---\nsee: "[[guides/setup#install]]"\n---\nBody\n');
    expect(result.markdown).toBe('---\nsee: "[[guides/setup#install-the-app]]"\n---\nBody\n');
  });

  test('an aliased link in a table cell keeps its escaped separator', () => {
    const source = '| a |\n| - |\n| [[guides/setup#install\\|Set up]] |\n';
    expect(rewrite(source).markdown).toBe(
      '| a |\n| - |\n| [[guides/setup#install-the-app\\|Set up]] |\n',
    );
  });

  test('heading text a wiki link cannot hold falls back to the slug', () => {
    const result = rewriteHeadingLinks(
      '[[guides/setup#Install]]\n',
      'notes/plan',
      {
        docName: 'guides/setup',
        renames: [{ fromSlug: 'install', toSlug: 'install-the-app', toText: 'Install [beta]' }],
      },
      lookup,
    );
    expect(result.markdown).toBe('[[guides/setup#install-the-app]]\n');
  });

  test('several renames apply at once, so a shifted duplicate slug lands on the right heading', () => {
    const result = rewriteHeadingLinks(
      '[[guides/setup#intro]] [[guides/setup#intro-1]]\n',
      'notes/plan',
      {
        docName: 'guides/setup',
        renames: [
          { fromSlug: 'intro', toSlug: 'welcome', toText: 'Welcome' },
          { fromSlug: 'intro-1', toSlug: 'intro', toText: 'Intro' },
        ],
      },
      lookup,
    );
    expect(result.markdown).toBe('[[guides/setup#welcome]] [[guides/setup#intro]]\n');
  });

  test('a text link to a heading whose slug gained a duplicate suffix takes the new slug', () => {
    const result = rewriteHeadingLinks(
      '[[guides/setup#Intro]]\n',
      'notes/plan',
      {
        docName: 'guides/setup',
        renames: [{ fromSlug: 'intro', toSlug: 'intro-1', toText: 'Intro' }],
      },
      lookup,
    );
    expect(result).toEqual({ markdown: '[[guides/setup#intro-1]]\n', rewrites: 1 });
  });

  test('frontmatter links always get the slug, so quotes in the heading cannot break YAML', () => {
    const result = rewriteHeadingLinks(
      '---\nsee: "[[guides/setup#Install]]"\n---\n[[guides/setup#Install]]\n',
      'notes/plan',
      {
        docName: 'guides/setup',
        renames: [{ fromSlug: 'install', toSlug: 'say-hi', toText: 'Say "hi"' }],
      },
      lookup,
    );
    expect(result.markdown).toBe(
      '---\nsee: "[[guides/setup#say-hi]]"\n---\n[[guides/setup#Say "hi"]]\n',
    );
  });

  test('heading text ending in a backslash falls back to the slug', () => {
    const result = rewriteHeadingLinks(
      '[[guides/setup#Install]]\n',
      'notes/plan',
      {
        docName: 'guides/setup',
        renames: [{ fromSlug: 'install', toSlug: 'path-c', toText: 'Path C:\\' }],
      },
      lookup,
    );
    expect(result.markdown).toBe('[[guides/setup#path-c]]\n');
  });

  test('the renamed page itself is left to the editor', () => {
    const source = '[[guides/setup#install]]\n';
    expect(rewrite(source, 'guides/setup')).toEqual({ markdown: source, rewrites: 0 });
  });

  test('with includeSourcePage the renamed page rewrites its own links', () => {
    const source = [
      'See [[#install]], [[#Install|here]], [[setup#install]] and [[guides/setup#Install]].',
      '[a](#install) [b](setup.md#install) [c](./setup.md#Install "t") [d](other.md#install)',
      '[[#faq]] [e](#faq) `[[#install]]`',
      '',
    ].join('\n');
    const result = rewriteHeadingLinks(source, 'guides/setup', rename, lookup, {
      includeSourcePage: true,
    });
    expect(result.markdown).toBe(
      [
        'See [[#install-the-app]], [[#Install the app|here]], [[setup#install-the-app]] and [[guides/setup#Install the app]].',
        '[a](#install-the-app) [b](setup.md#install-the-app) [c](./setup.md#install-the-app "t") [d](other.md#install)',
        '[[#faq]] [e](#faq) `[[#install]]`',
        '',
      ].join('\n'),
    );
    expect(result.rewrites).toBe(7);
  });

  test('with includeSourcePage same-page links in frontmatter follow too', () => {
    const source = '---\nsee: "[[#install]]"\n---\nBody [[#install]]\n';
    const result = rewriteHeadingLinks(source, 'guides/setup', rename, lookup, {
      includeSourcePage: true,
    });
    expect(result.markdown).toBe(
      '---\nsee: "[[#install-the-app]]"\n---\nBody [[#install-the-app]]\n',
    );
    expect(result.rewrites).toBe(2);
  });

  test('with includeSourcePage a same-page link in a table cell keeps its escaped separator', () => {
    const source = '| a |\n| - |\n| [[#install\\|Set up]] [[#Install\\|b]] |\n';
    const result = rewriteHeadingLinks(source, 'guides/setup', rename, lookup, {
      includeSourcePage: true,
    });
    expect(result).toEqual({
      markdown: '| a |\n| - |\n| [[#install-the-app\\|Set up]] [[#Install the app\\|b]] |\n',
      rewrites: 2,
    });
  });

  test('with includeSourcePage an escaped separator outside a table reads like other links', () => {
    const source = '[[#install\\|Set up]] [[guides/setup#install\\|Set up]]\n';
    const result = rewriteHeadingLinks(source, 'guides/setup', rename, lookup, {
      includeSourcePage: true,
    });
    expect(result).toEqual({
      markdown: '[[#install-the-app|Set up]] [[guides/setup#install-the-app|Set up]]\n',
      rewrites: 2,
    });
  });

  test('a same-page wiki link in another page still points at that page', () => {
    const source = '[[#install]] [x](#install)\n';
    expect(rewrite(source, 'guides/other')).toEqual({ markdown: source, rewrites: 0 });
    expect(
      rewriteHeadingLinks(source, 'guides/other', rename, lookup, { includeSourcePage: true }),
    ).toEqual({ markdown: source, rewrites: 0 });
  });
});

describe('headingRenameCommitSubject', () => {
  test('names the source unless it is the visual editor', () => {
    expect(headingRenameCommitSubject(rename)).toBe(
      'Renamed guides/setup#install → #install-the-app',
    );
    expect(headingRenameCommitSubject(rename, 'git')).toBe(
      'Renamed guides/setup#install → #install-the-app in Git',
    );
  });
});
