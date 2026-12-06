// @vitest-environment jsdom

import { MarkdownManager, sharedExtensions } from '@gitquire/core';
import { Editor, getSchema } from '@tiptap/core';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { setEditorDocName } from '../editor/extensions/doc-context';
import { toWikiLinkSlug } from '../editor/extensions/wiki-link-helpers';
import {
  resetLinkValidationPolicyForTest,
  setLinkValidationVisible,
} from '../editor/link-validation-policy';
import {
  __resetPageListCacheForTests,
  buildPagesByBasenameIndex,
  buildPagesBySlugIndex,
  setPageListCache,
} from '../editor/page-list-cache';
import {
  __resetHeadingLinkCheckForTests,
  anchorFound,
  checkHeadingLinks,
  collectPageAnchors,
  HEADING_MISSING_ATTR,
  HeadingLinkCheck,
  isHeadingMissingAt,
  type PageAnchors,
} from './heading-link-check';

const markdown = new MarkdownManager({ extensions: sharedExtensions });
const schema = getSchema(sharedExtensions);

function docFrom(source: string) {
  return schema.nodeFromJSON(markdown.parse(source));
}

const PAGES = new Set(['notes/setup', 'notes/roadmap', 'guide']);

function installPageList(): void {
  setPageListCache({
    pages: PAGES,
    folderPaths: new Set(['notes']),
    pagesBySlug: buildPagesBySlugIndex(PAGES, toWikiLinkSlug),
    pagesByBasename: buildPagesByBasenameIndex(PAGES, toWikiLinkSlug),
  });
}

function anchors(slugs: string[], names: string[] = []): PageAnchors {
  return { slugs: new Set(slugs), names: new Set(names) };
}

function missingTexts(source: string, lookup: Parameters<typeof checkHeadingLinks>[3]) {
  const doc = docFrom(source);
  const result = checkHeadingLinks(doc, 'notes/roadmap', getPageListCacheForTest(), lookup);
  const found = result.decorations.find().map((d) => doc.textBetween(d.from, d.to, ' ', '\u0001'));
  return { found, wanted: [...result.wanted] };
}

let pageListInstalled = false;
function getPageListCacheForTest() {
  return pageListInstalled
    ? {
        pages: PAGES,
        folderPaths: new Set(['notes']),
        pagesBySlug: buildPagesBySlugIndex(PAGES, toWikiLinkSlug),
        pagesByBasename: buildPagesByBasenameIndex(PAGES, toWikiLinkSlug),
      }
    : null;
}

beforeEach(() => {
  __resetHeadingLinkCheckForTests();
  __resetPageListCacheForTests();
  resetLinkValidationPolicyForTest();
  pageListInstalled = true;
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('anchorFound', () => {
  const page = anchors(['set-up', 'faq'], ['pricing-plans']);

  test('a slug, the heading text, or an encoded slug all count', () => {
    expect(anchorFound('set-up', page)).toBe(true);
    expect(anchorFound('Set up', page)).toBe(true);
    expect(anchorFound('set%2Dup', page)).toBe(true);
  });

  test('a Mirror source name counts', () => {
    expect(anchorFound('pricing-plans', page)).toBe(true);
  });

  test('footnote, block and Mirror-prefixed anchors are not checked', () => {
    expect(anchorFound('fn-1', page)).toBe(true);
    expect(anchorFound('^block', page)).toBe(true);
    expect(anchorFound('source:anything', page)).toBe(true);
  });

  test('an unknown heading is missing', () => {
    expect(anchorFound('install', page)).toBe(false);
  });
});

describe('collectPageAnchors', () => {
  test('heading slugs follow the ids the editor gives headings, duplicates included', () => {
    const page = collectPageAnchors(docFrom('# Intro\n\n## Set up: v2\n\n## Intro\n'));
    expect([...page.slugs]).toEqual(['intro', 'set-up-v2', 'intro-1']);
  });
});

describe('checkHeadingLinks', () => {
  test('same-page links are checked against the open page', () => {
    const { found } = missingTexts('# Intro\n\nSee [[#intro]] and [[#gone]].\n', () => null);
    expect(found).toEqual(['\u0001']);
  });

  test('markdown links to an anchor on the same page are checked too', () => {
    const { found } = missingTexts('# Intro\n\n[ok](#intro) and [bad](#nope)\n', () => null);
    expect(found).toEqual(['bad']);
  });

  test('links to another page use that page’s headings', () => {
    const lookup = (docName: string) => (docName === 'notes/setup' ? anchors(['install']) : null);
    const { found } = missingTexts(
      '[[notes/setup#install]] [[notes/setup#missing]] [a](setup.md#install) [b](setup.md#gone)\n',
      lookup,
    );
    expect(found).toEqual(['\u0001', 'b']);
  });

  test('a page not loaded yet is asked for and not flagged meanwhile', () => {
    const { found, wanted } = missingTexts('[[guide#anything]]\n', () => 'pending');
    expect(found).toEqual([]);
    expect(wanted).toEqual(['guide']);
  });

  test('a link to a page that does not exist is left to the missing-page check', () => {
    const { found, wanted } = missingTexts('[[nowhere#x]] [y](nowhere.md#x)\n', () => 'pending');
    expect(found).toEqual([]);
    expect(wanted).toEqual([]);
  });

  test('a link to the open page by name is checked locally', () => {
    const { found, wanted } = missingTexts(
      '# Plan\n\n[[notes/roadmap#plan]] [[notes/roadmap#nope]]\n',
      () => 'pending',
    );
    expect(found).toEqual(['\u0001']);
    expect(wanted).toEqual([]);
  });

  test('without a page list only same-page links are checked', () => {
    pageListInstalled = false;
    const { found } = missingTexts('[[notes/setup#x]] [[#y]]\n', () => anchors([]));
    expect(found).toEqual(['\u0001']);
  });
});

describe('HeadingLinkCheck in an editor', () => {
  function mount(
    source: string,
    fetchHeadings: (docName: string) => Promise<{ level: number; text: string; slug: string }[]>,
  ) {
    installPageList();
    const element = document.createElement('div');
    document.body.appendChild(element);
    const editor = new Editor({
      element,
      extensions: [...sharedExtensions, HeadingLinkCheck.configure({ fetchHeadings })],
    });
    setEditorDocName(editor, 'notes/roadmap');
    editor.commands.setContent(markdown.parse(source));
    return editor;
  }

  test('flags a missing heading once the other page’s headings arrive', async () => {
    const requested: string[] = [];
    const editor = mount('[[notes/setup#install]] [[notes/setup#gone]]\n', async (docName) => {
      requested.push(docName);
      return [{ level: 2, text: 'Install', slug: 'install' }];
    });
    expect(editor.view.dom.querySelectorAll(`[${HEADING_MISSING_ATTR}]`)).toHaveLength(0);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(requested).toEqual(['notes/setup']);
    const flagged = editor.view.dom.querySelectorAll(`[${HEADING_MISSING_ATTR}]`);
    expect(flagged).toHaveLength(1);
    let secondLinkPos = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'wikiLink' && node.attrs.anchor === 'gone') secondLinkPos = pos;
    });
    expect(isHeadingMissingAt(editor.state, secondLinkPos, secondLinkPos + 1)).toBe(true);
    editor.destroy();
  });

  test('adding the heading clears the warning on a same-page link', () => {
    const editor = mount('See [[#later]].\n', async () => []);
    expect(editor.view.dom.querySelectorAll(`[${HEADING_MISSING_ATTR}]`)).toHaveLength(1);
    editor.commands.insertContentAt(editor.state.doc.content.size, {
      type: 'heading',
      attrs: { level: 2 },
      content: [{ type: 'text', text: 'Later' }],
    });
    expect(editor.view.dom.querySelectorAll(`[${HEADING_MISSING_ATTR}]`)).toHaveLength(0);
    editor.destroy();
  });

  test('a second editor waiting on the same request is updated too', async () => {
    let calls = 0;
    const fetchHeadings = async () => {
      calls += 1;
      return [{ level: 2, text: 'Install', slug: 'install' }];
    };
    const first = mount('[[notes/setup#gone]]\n', fetchHeadings);
    const second = mount('[[notes/setup#gone]]\n', fetchHeadings);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toBe(1);
    expect(first.view.dom.querySelectorAll(`[${HEADING_MISSING_ATTR}]`)).toHaveLength(1);
    expect(second.view.dom.querySelectorAll(`[${HEADING_MISSING_ATTR}]`)).toHaveLength(1);
    first.destroy();
    second.destroy();
  });

  test('a broken link right next to a good one does not mark the good one', () => {
    const editor = mount('## Here\n\n[[#here]][[#gone]]\n', async () => []);
    const links: Array<{ anchor: string; pos: number; size: number }> = [];
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'wikiLink') {
        links.push({ anchor: node.attrs.anchor, pos, size: node.nodeSize });
      }
    });
    const good = links.find((link) => link.anchor === 'here');
    const bad = links.find((link) => link.anchor === 'gone');
    if (!good || !bad) throw new Error('links not parsed');
    expect(isHeadingMissingAt(editor.state, good.pos, good.pos + good.size)).toBe(false);
    expect(isHeadingMissingAt(editor.state, bad.pos, bad.pos + bad.size)).toBe(true);
    editor.destroy();
  });

  test('a failed request flags nothing', async () => {
    const editor = mount('[[notes/setup#gone]]\n', async () => {
      throw new Error('offline');
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(editor.view.dom.querySelectorAll(`[${HEADING_MISSING_ATTR}]`)).toHaveLength(0);
    editor.destroy();
  });

  test('headings older than 30 seconds are asked for again', async () => {
    let now = 1_000_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    let headings = [{ level: 2, text: 'Install', slug: 'install' }];
    let calls = 0;
    const editor = mount('[[notes/setup#gone]]\n', async () => {
      calls += 1;
      return headings;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toBe(1);
    expect(editor.view.dom.querySelectorAll(`[${HEADING_MISSING_ATTR}]`)).toHaveLength(1);
    headings = [{ level: 2, text: 'Gone', slug: 'gone' }];
    now += 31_000;
    editor.commands.insertContentAt(editor.state.doc.content.size, ' ');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toBe(2);
    expect(editor.view.dom.querySelectorAll(`[${HEADING_MISSING_ATTR}]`)).toHaveLength(0);
    clock.mockRestore();
    editor.destroy();
  });

  test('headings are checked again after 30 seconds without any edit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      let headings = [{ level: 2, text: 'Install', slug: 'install' }];
      let calls = 0;
      const editor = mount('[[notes/setup#gone]]\n', async () => {
        calls += 1;
        return headings;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toBe(1);
      expect(editor.view.dom.querySelectorAll(`[${HEADING_MISSING_ATTR}]`)).toHaveLength(1);
      headings = [{ level: 2, text: 'Gone', slug: 'gone' }];
      await vi.advanceTimersByTimeAsync(31_000);
      expect(calls).toBe(2);
      expect(editor.view.dom.querySelectorAll(`[${HEADING_MISSING_ATTR}]`)).toHaveLength(0);
      editor.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  test('turning link checks off hides the warning', () => {
    const editor = mount('See [[#later]].\n', async () => []);
    setLinkValidationVisible(false);
    expect(editor.view.dom.querySelectorAll(`[${HEADING_MISSING_ATTR}]`)).toHaveLength(0);
    editor.destroy();
  });
});
