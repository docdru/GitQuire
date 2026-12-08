import { describe, expect, test } from 'vitest';
import type { HeadingEntry } from '../utils/slug.ts';
import {
  detectHeadingRenames,
  detectHeadingRenamesBetween,
  type HeadingSlugChange,
  markdownHeadings,
} from './heading-renames.ts';

const page = (...lines: string[]) => `${lines.join('\n')}\n`;

const rename = (fromSlug: string, toSlug: string, toText: string): HeadingSlugChange => ({
  fromSlug,
  toSlug,
  toText,
});

describe('detectHeadingRenames', () => {
  test.each<[string, string, string, HeadingSlugChange[]]>([
    [
      'a plain rename',
      page('# Guide', '', '## Install', '', 'Text.', '', '## Usage'),
      page('# Guide', '', '## Install the app', '', 'Text.', '', '## Usage'),
      [rename('install', 'install-the-app', 'Install the app')],
    ],
    [
      'a rename with other edits around it',
      page('# Guide', '', 'Intro.', '', '## Install', '', 'Old body.', '', '## Usage'),
      page(
        '# Guide',
        '',
        'New intro.',
        '',
        '## Setup',
        '',
        'New body.',
        '',
        'More.',
        '',
        '## Usage',
      ),
      [rename('install', 'setup', 'Setup')],
    ],
    [
      'a heading renamed and moved past another heading',
      page('# Guide', '## Install', '## Usage', '# End'),
      page('# Guide', '## Usage', '## Setup', '# End'),
      [],
    ],
    [
      'two renames in one gap',
      page('# Guide', '## Install', '## Configure', '# End'),
      page('# Guide', '## Setup', '## Settings', '# End'),
      [rename('install', 'setup', 'Setup'), rename('configure', 'settings', 'Settings')],
    ],
    [
      'a delete and an add with unequal counts',
      page('# Guide', '## Install', '# End'),
      page('# Guide', '## Setup', '## Settings', '# End'),
      [],
    ],
    [
      'a rename that also changes the level',
      page('# Guide', '## Install', '# End'),
      page('# Guide', '### Setup', '# End'),
      [],
    ],
    ['a swap of two headings', page('## Alpha', '## Beta'), page('## Beta', '## Alpha'), []],
    [
      'a heading split in two',
      page('# Guide', '## Install and configure', '# End'),
      page('# Guide', '## Install', '## Configure', '# End'),
      [],
    ],
    [
      'a duplicate slug that shifts when the first one is renamed',
      page('## Notes', '## Usage', '## Notes'),
      page('## Overview', '## Usage', '## Notes'),
      [rename('notes', 'overview', 'Overview'), rename('notes-1', 'notes', 'Notes')],
    ],
    [
      'a duplicate slug that shifts when the first one is deleted',
      page('## Notes', '## Usage', '## Notes'),
      page('## Usage', '## Notes'),
      [rename('notes-1', 'notes', 'Notes')],
    ],
    [
      'a heading inside a code fence',
      page('# Guide', '', '```md', '## Install', '```', '', '## Usage'),
      page('# Guide', '', '```md', '## Setup', '```', '', '## Usage'),
      [],
    ],
    [
      'a setext heading',
      page('Install', '=======', '', 'Usage', '-----'),
      page('Install the app', '===============', '', 'Usage', '-----'),
      [rename('install', 'install-the-app', 'Install the app')],
    ],
    [
      'a frontmatter change only',
      page('---', 'title: Install', '---', '', '## Install'),
      page('---', 'title: Setup', '---', '', '## Install'),
      [],
    ],
    [
      'a rename below frontmatter',
      page('---', 'title: x', '---', '', '## Install'),
      page('---', 'title: x', '---', '', '## Setup'),
      [rename('install', 'setup', 'Setup')],
    ],
    [
      'a setext heading at the top of the body below frontmatter',
      page('---', 'title: x', '---', '---', 'a: b', '---', '', '## Install'),
      page('---', 'title: x', '---', '---', 'c: d', '---', '', '## Install'),
      [rename('a-b', 'c-d', 'c: d')],
    ],
    [
      'a heading emptied',
      page('# Guide', '## Install', '# End'),
      page('# Guide', '##', '# End'),
      [],
    ],
    [
      'a slug over the limit',
      page('# Guide', '## Install', '# End'),
      page('# Guide', `## ${'a'.repeat(501)}`, '# End'),
      [],
    ],
    [
      'inline markup that the editor does not show',
      page('## See [the docs](http://example.com) now'),
      page('## Read [the docs](http://example.com) now'),
      [rename('see-the-docs-now', 'read-the-docs-now', 'Read the docs now')],
    ],
  ])('%s', (_name, before, after, expected) => {
    expect(detectHeadingRenames(before, after)).toEqual(expected);
  });

  test('keeps the slug but drops a text over 1000 characters', () => {
    const long = `${'!'.repeat(1001)} end`;
    expect(detectHeadingRenames(page('## Short'), page(`## ${long}`))).toEqual([
      rename('short', 'end', ''),
    ]);
  });

  test('reads a heading between HTML comment lines as the editor shows it', () => {
    expect(markdownHeadings(page('## Install', '', '<!--', '## Old', '-->'))).toEqual(
      markdownHeadings(page('## Install', '', '## Old')),
    );
  });
});

describe('detectHeadingRenamesBetween', () => {
  test('gives up past the alignment cap', () => {
    const headings = (prefix: string): HeadingEntry[] =>
      Array.from({ length: 2001 }, (_, index) => ({
        level: 2,
        text: `${prefix} ${index}`,
        slug: `${prefix}-${index}`,
      }));
    expect(detectHeadingRenamesBetween(headings('old'), headings('new'))).toEqual([]);
    expect(
      detectHeadingRenamesBetween(headings('old').slice(0, 1999), headings('new').slice(0, 1999)),
    ).toHaveLength(1999);
  });
});

describe('markdownHeadings', () => {
  test('numbers duplicate slugs like the editor does', () => {
    expect(
      markdownHeadings(page('# A', '## Notes', '## Notes', '## Notes')).map((h) => h.slug),
    ).toEqual(['a', 'notes', 'notes-1', 'notes-2']);
  });
});
