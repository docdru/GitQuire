import { type DocumentListEntry, DocumentListEntrySchema } from '@gitquire/core';
import { describe, expect, test } from 'vitest';
import { createAssetFolders } from '@/lib/gitquire/asset-folders';
import {
  attributeTreeHiddenAxes,
  computeAncestors,
  defaultInitialDir,
  filterVisibleEntries,
  hasOkPathSegment,
  toFileEntries,
  treeSwitchesToReveal,
} from './file-tree-utils';

describe('hasOkPathSegment', () => {
  test('matches a .gitquire segment at root and nested depth', () => {
    expect(hasOkPathSegment('.gitquire')).toBe(true);
    expect(hasOkPathSegment('.gitquire/config.yml')).toBe(true);
    expect(hasOkPathSegment('notes/.gitquire/templates/starter')).toBe(true);
  });

  test('matches case variants, mirroring the server reserved-path guard', () => {
    expect(hasOkPathSegment('.GITQUIRE')).toBe(true);
    expect(hasOkPathSegment('notes/.GitQuire/templates')).toBe(true);
  });

  test('does not match lookalike segments or substrings', () => {
    expect(hasOkPathSegment('notes/.okay/file')).toBe(false);
    expect(hasOkPathSegment('book/chapter')).toBe(false);
    expect(hasOkPathSegment('ok/file')).toBe(false);
  });
});

describe('computeAncestors', () => {
  test('returns empty array for null', () => {
    expect(computeAncestors(null)).toEqual([]);
  });

  test('returns empty array for empty string', () => {
    expect(computeAncestors('')).toEqual([]);
  });

  test('returns empty array for top-level docName', () => {
    expect(computeAncestors('README')).toEqual([]);
  });

  test('returns single ancestor for one-level nesting', () => {
    expect(computeAncestors('docs/guide')).toEqual(['docs']);
  });

  test('returns ancestors from shallowest to deepest for multi-level path', () => {
    expect(computeAncestors('a/b/c')).toEqual(['a', 'a/b']);
  });

  test('handles deeply nested paths', () => {
    expect(computeAncestors('a/b/c/d/e')).toEqual(['a', 'a/b', 'a/b/c', 'a/b/c/d']);
  });
});

describe('defaultInitialDir', () => {
  test('returns empty string for null', () => {
    expect(defaultInitialDir(null)).toBe('');
  });

  test('returns empty string for root-level file', () => {
    expect(defaultInitialDir('README')).toBe('');
  });

  test('returns parent directory for nested file', () => {
    expect(defaultInitialDir('docs/guide')).toBe('docs');
  });

  test('returns deepest parent for deeply nested file', () => {
    expect(defaultInitialDir('a/b/c/d')).toBe('a/b/c');
  });

  test('returns empty string for empty string', () => {
    expect(defaultInitialDir('')).toBe('');
  });
});

describe('filterVisibleEntries', () => {
  test('keeps top-level visible document and folder entries', () => {
    const entries = [
      { kind: 'document' as const, docName: 'README' },
      { kind: 'folder' as const, path: 'brain' },
    ];
    expect(filterVisibleEntries(entries)).toEqual(entries);
  });

  test('hides top-level dot-prefixed document and folder entries', () => {
    expect(
      filterVisibleEntries([
        { kind: 'document' as const, docName: 'README' },
        { kind: 'folder' as const, path: '.claude' },
        { kind: 'folder' as const, path: '.cursor' },
        { kind: 'document' as const, docName: '.config' },
      ]),
    ).toEqual([{ kind: 'document', docName: 'README' }]);
  });

  test('hides entries nested under a dot-prefixed ancestor at any depth', () => {
    expect(
      filterVisibleEntries([
        { kind: 'document' as const, docName: '.claude/agents/foo' },
        { kind: 'document' as const, docName: 'brain/.archived/note' },
        { kind: 'document' as const, docName: 'brain/visible' },
        { kind: 'folder' as const, path: 'brain/.archived' },
      ]),
    ).toEqual([{ kind: 'document', docName: 'brain/visible' }]);
  });

  test('hides asset entries when an ancestor segment is dot-prefixed', () => {
    expect(
      filterVisibleEntries(
        [
          { kind: 'asset' as const, path: 'images/logo.png' },
          { kind: 'asset' as const, path: '.attachments/secret.png' },
          { kind: 'asset' as const, path: 'brain/.private/diagram.svg' },
        ],
        { showOtherFiles: true },
      ),
    ).toEqual([{ kind: 'asset', path: 'images/logo.png' }]);
  });

  test('hides the non-dotted opencode.json agent config at root and nested', () => {
    expect(
      filterVisibleEntries([
        { kind: 'document' as const, docName: 'README' },
        { kind: 'asset' as const, path: 'opencode.json' },
        { kind: 'asset' as const, path: 'tools/opencode.json' },
      ]),
    ).toEqual([{ kind: 'document', docName: 'README' }]);
  });

  test('showHiddenFiles=true reveals opencode.json', () => {
    const entries = [
      { kind: 'document' as const, docName: 'README' },
      { kind: 'asset' as const, path: 'opencode.json' },
    ];
    expect(filterVisibleEntries(entries, { showHiddenFiles: true })).toEqual(entries);
  });

  test('skill bundle files stay out of the tree even with showHiddenFiles on', () => {
    const entries = [
      { kind: 'document' as const, docName: 'README' },
      { kind: 'document' as const, docName: '.agents/skills/consolidate-notes/SKILL' },
      { kind: 'document' as const, docName: '.claude/skills/consolidate-notes/references/x' },
      { kind: 'asset' as const, path: '.codex/skills/consolidate-notes/scripts/run.sh' },
    ];
    for (const showHiddenFiles of [false, true])
      expect(filterVisibleEntries(entries, { showHiddenFiles })).toEqual([
        { kind: 'document', docName: 'README' },
      ]);
  });

  test('returns empty array when every entry is hidden', () => {
    expect(
      filterVisibleEntries([
        { kind: 'folder' as const, path: '.claude' },
        { kind: 'document' as const, docName: '.claude/agents/foo' },
        { kind: 'folder' as const, path: '.codex' },
        { kind: 'asset' as const, path: 'opencode.json' },
      ]),
    ).toEqual([]);
  });

  test('the rules file for agents shows only with hidden files on', () => {
    const page = { kind: 'document' as const, docName: 'README' };
    const rules = { kind: 'document' as const, docName: 'AGENTS' };
    const folder = { kind: 'folder' as const, path: 'AGENTS' };
    expect(filterVisibleEntries([page, rules, folder])).toEqual([page, folder]);
    expect(filterVisibleEntries([page, rules], { showHiddenFiles: true })).toEqual([page, rules]);
    expect(attributeTreeHiddenAxes(rules).hiddenFiles).toBe(true);
  });

  test('default (showHiddenFiles unset) preserves today behavior — dot-segments dropped', () => {
    expect(
      filterVisibleEntries([
        { kind: 'document' as const, docName: 'README' },
        { kind: 'folder' as const, path: '.claude' },
      ]),
    ).toEqual([{ kind: 'document', docName: 'README' }]);
  });

  test('showHiddenFiles=false (explicit) preserves today behavior', () => {
    expect(
      filterVisibleEntries(
        [
          { kind: 'document' as const, docName: 'README' },
          { kind: 'folder' as const, path: '.claude' },
        ],
        { showHiddenFiles: false },
      ),
    ).toEqual([{ kind: 'document', docName: 'README' }]);
  });

  test('showHiddenFiles=true recovers top-level dot-prefixed entries', () => {
    const entries = [
      { kind: 'document' as const, docName: 'README' },
      { kind: 'folder' as const, path: '.claude' },
      { kind: 'document' as const, docName: '.config' },
    ];
    expect(filterVisibleEntries(entries, { showHiddenFiles: true })).toEqual(entries);
  });

  test('showHiddenFiles=true recovers entries nested under a dot-prefixed ancestor', () => {
    const entries = [
      { kind: 'document' as const, docName: '.claude/agents/foo' },
      { kind: 'document' as const, docName: 'brain/.archived/note' },
      { kind: 'document' as const, docName: 'brain/visible' },
      { kind: 'folder' as const, path: 'brain/.archived' },
    ];
    expect(filterVisibleEntries(entries, { showHiddenFiles: true })).toEqual(entries);
  });

  test('showHiddenFiles=true recovers asset entries with dot-prefixed ancestor', () => {
    const entries = [
      { kind: 'asset' as const, path: '.attachments/secret.png' },
      { kind: 'asset' as const, path: 'brain/.private/diagram.svg' },
    ];
    expect(filterVisibleEntries(entries, { showHiddenFiles: true })).toEqual(entries);
  });

  test('showHiddenFiles=true still rejects empty-ref entries', () => {
    expect(
      filterVisibleEntries(
        [
          { kind: 'document' as const, docName: '' },
          { kind: 'folder' as const, path: '' },
          { kind: 'document' as const, docName: 'README' },
        ],
        { showHiddenFiles: true },
      ),
    ).toEqual([{ kind: 'document', docName: 'README' }]);
  });

  test('showHiddenFiles toggle is idempotent — applying twice equals applying once', () => {
    const entries = [
      { kind: 'document' as const, docName: 'README' },
      { kind: 'folder' as const, path: '.claude' },
      { kind: 'document' as const, docName: 'brain/.archived/note' },
    ];
    const onceTrue = filterVisibleEntries(entries, { showHiddenFiles: true });
    expect(filterVisibleEntries(onceTrue, { showHiddenFiles: true })).toEqual(onceTrue);
    const onceFalse = filterVisibleEntries(entries, { showHiddenFiles: false });
    expect(filterVisibleEntries(onceFalse, { showHiddenFiles: false })).toEqual(onceFalse);
  });

  test('showHiddenFiles=true → false transition produces today behavior (no leak)', () => {
    const entries = [
      { kind: 'document' as const, docName: 'README' },
      { kind: 'folder' as const, path: '.claude' },
    ];
    const expanded = filterVisibleEntries(entries, { showHiddenFiles: true });
    expect(expanded).toEqual(entries);
    const reduced = filterVisibleEntries(expanded, { showHiddenFiles: false });
    expect(reduced).toEqual([{ kind: 'document', docName: 'README' }]);
  });
});

describe('filterVisibleEntries — axis composition', () => {
  type Axes = NonNullable<Parameters<typeof filterVisibleEntries>[1]>;
  const shows = (
    entry: { kind?: unknown; docName?: string; path?: string },
    axes?: Axes,
  ): boolean => filterVisibleEntries([entry], axes).length === 1;

  const visibleDoc = { kind: 'document' as const, docName: 'notes/todo' };
  const visibleAsset = { kind: 'asset' as const, path: 'src/main.rs' };
  const visibleWireFile = { kind: 'file' as const, path: 'LICENSE' };
  const dotDoc = { kind: 'document' as const, docName: '.scratch/note' };
  const dotAsset = { kind: 'asset' as const, path: '.scratch/data.csv' };
  const visibleFolder = { kind: 'folder' as const, path: 'guides' };
  const dotFolder = { kind: 'folder' as const, path: '.scratch' };

  test('pages and folders show without the other-files switch', () => {
    for (const entry of [visibleDoc, visibleFolder]) {
      expect(shows(entry)).toBe(true);
      expect(shows(entry, { showOtherFiles: true, showHiddenFiles: true })).toBe(true);
    }
  });

  test('other files show only with the other-files switch', () => {
    for (const leaf of [visibleAsset, visibleWireFile]) {
      expect(shows(leaf)).toBe(false);
      expect(shows(leaf, { showHiddenFiles: true, showOkFolders: true })).toBe(false);
      expect(shows(leaf, { showOtherFiles: true })).toBe(true);
    }
  });

  test('the hidden-files switch alone governs dot paths of every type', () => {
    for (const entry of [dotDoc, dotAsset, dotFolder]) {
      expect(shows(entry)).toBe(false);
      expect(shows(entry, { showOtherFiles: true })).toBe(false);
      expect(shows(entry, { showHiddenFiles: true })).toBe(true);
    }
  });

  const okRootFolder = { kind: 'folder' as const, path: '.gitquire' };
  const okTemplateDoc = { kind: 'document' as const, docName: '.gitquire/templates/meeting-notes' };
  const okConfigAsset = { kind: 'asset' as const, path: '.gitquire/config.yml' };
  const nestedOkDoc = { kind: 'document' as const, docName: 'docs/.gitquire/templates/spec' };
  const dotAncestorOkDoc = { kind: 'document' as const, docName: '.scratch/.gitquire/wip' };

  test('hidden-files on never reveals .gitquire entries — show-ok alone governs them', () => {
    for (const entry of [okRootFolder, okTemplateDoc, okConfigAsset, nestedOkDoc]) {
      expect(shows(entry, { showHiddenFiles: true })).toBe(false);
    }
  });

  test('show-ok reveals root and per-folder .gitquire entries without hidden-files', () => {
    const okOn = { showOkFolders: true };
    expect(shows(okRootFolder, okOn)).toBe(true);
    expect(shows(okTemplateDoc, okOn)).toBe(true);
    expect(shows(okConfigAsset, okOn)).toBe(true);
    expect(shows(nestedOkDoc, okOn)).toBe(true);
    expect(shows(dotDoc, okOn)).toBe(false);
  });

  test('a dot-segment ancestor above the .gitquire segment still follows hidden-files', () => {
    expect(shows(dotAncestorOkDoc, { showOkFolders: true })).toBe(false);
    expect(shows(dotAncestorOkDoc, { showOkFolders: true, showHiddenFiles: true })).toBe(true);
  });

  test('.gitquire entries never appear under default axes', () => {
    expect(filterVisibleEntries([okRootFolder, okTemplateDoc, nestedOkDoc])).toEqual([]);
  });

  test('empty refs stay rejected with every axis on', () => {
    expect(
      filterVisibleEntries([{ kind: 'document' as const, docName: '' }], {
        showHiddenFiles: true,
        showOtherFiles: true,
        showOkFolders: true,
      }),
    ).toEqual([]);
  });

  test('the default view is pages and folders', () => {
    const entries = [
      visibleDoc,
      visibleAsset,
      visibleWireFile,
      visibleFolder,
      dotDoc,
      dotFolder,
      { kind: 'asset' as const, path: 'opencode.json' },
      okTemplateDoc,
      { kind: 'document' as const, docName: '' },
    ];
    expect(filterVisibleEntries(entries)).toEqual([visibleDoc, visibleFolder]);
  });
});

describe('hidden asset folders', () => {
  const hiddenAssetFolders = createAssetFolders(undefined, ['notes/meeting']);
  const entries = [
    { kind: 'folder' as const, path: 'notes' },
    { kind: 'folder' as const, path: 'notes/meeting.assets' },
    { kind: 'document' as const, docName: 'notes/meeting' },
    { kind: 'asset' as const, path: 'notes/meeting.assets/photo.png' },
    { kind: 'asset' as const, path: 'notes/report.pdf' },
  ];

  test('leaves pages and ordinary folders', () => {
    expect(
      filterVisibleEntries(entries, { hiddenAssetFolders }).map((e) => e.docName ?? e.path),
    ).toEqual(['notes', 'notes/meeting']);
  });

  test('shows everything with the other-files switch', () => {
    expect(filterVisibleEntries(entries, { showOtherFiles: true, hiddenAssetFolders })).toEqual(
      entries,
    );
  });
});

describe('treeSwitchesToReveal', () => {
  const page = { kind: 'document' as const, docName: 'notes/todo' };
  const table = { kind: 'asset' as const, path: 'data.csv' };
  const hidden = { kind: 'asset' as const, path: 'opencode.json' };

  test('names no switch when every entry is already visible', () => {
    expect(treeSwitchesToReveal([page])).toBeNull();
    expect(treeSwitchesToReveal([page, table], { showOtherFiles: true })).toBeNull();
  });

  test('names exactly the switches that make every entry visible', () => {
    expect(treeSwitchesToReveal([page, table])).toEqual({ showOtherFiles: true });
    expect(treeSwitchesToReveal([hidden])).toEqual({ showHiddenFiles: true });
    expect(treeSwitchesToReveal([hidden], { showOtherFiles: true })).toEqual({
      showHiddenFiles: true,
    });
    const both = treeSwitchesToReveal([table, hidden]);
    expect(both).toEqual({ showHiddenFiles: true, showOtherFiles: true });
    expect(filterVisibleEntries([table, hidden], both ?? {})).toEqual([table, hidden]);
  });
});

describe('attributeTreeHiddenAxes', () => {
  const none = { hiddenFiles: false, otherFiles: false };

  test('dot-path markdown doc attributes hidden-files at defaults', () => {
    expect(attributeTreeHiddenAxes({ kind: 'document', docName: '.scratch/note' })).toEqual({
      hiddenFiles: true,
      otherFiles: false,
    });
  });

  test('dot-path markdown doc attributes nothing once hidden-files is on', () => {
    expect(
      attributeTreeHiddenAxes(
        { kind: 'document', docName: '.scratch/note' },
        { showHiddenFiles: true },
      ),
    ).toEqual(none);
  });

  test('an open project skill attributes nothing in every axis cell', () => {
    for (const entry of [
      { kind: 'document' as const, docName: '.agents/skills/consolidate-notes/SKILL' },
      { kind: 'document' as const, docName: '.claude/skills/ai-sdk/references/gateway' },
      { kind: 'asset' as const, path: '.codex/skills/ai-sdk/scripts/run.sh' },
    ]) {
      for (const showHiddenFiles of [false, true]) {
        for (const showOtherFiles of [false, true]) {
          expect(attributeTreeHiddenAxes(entry, { showHiddenFiles, showOtherFiles })).toEqual(none);
        }
      }
    }
  });

  test('a non-page file attributes other-files until the switch is on', () => {
    const entry = { kind: 'asset' as const, path: 'data.csv' };
    expect(attributeTreeHiddenAxes(entry)).toEqual({ hiddenFiles: false, otherFiles: true });
    expect(attributeTreeHiddenAxes(entry, { showOtherFiles: true })).toEqual(none);
  });

  test('a dot-path file attributes hidden-files alone', () => {
    const entry = { kind: 'asset' as const, path: '.scratch/data.csv' };
    expect(attributeTreeHiddenAxes(entry)).toEqual({ hiddenFiles: true, otherFiles: false });
    expect(attributeTreeHiddenAxes(entry, { showHiddenFiles: true })).toEqual(none);
  });

  test('visible markdown doc attributes nothing in every axis cell', () => {
    const entry = { kind: 'document' as const, docName: 'notes/todo' };
    for (const showHiddenFiles of [false, true]) {
      for (const showOtherFiles of [false, true]) {
        expect(attributeTreeHiddenAxes(entry, { showHiddenFiles, showOtherFiles })).toEqual(none);
      }
    }
  });

  test('.gitquire paths attribute nothing — the O axis alone governs them', () => {
    for (const ref of [
      '.gitquire/skills/writer/SKILL',
      '.gitquire/templates/meeting',
      'docs/.gitquire/config.yml',
    ]) {
      expect(attributeTreeHiddenAxes({ kind: 'document', docName: ref })).toEqual(none);
      expect(
        attributeTreeHiddenAxes(
          { kind: 'asset', path: ref },
          { showHiddenFiles: false, showOtherFiles: false },
        ),
      ).toEqual(none);
    }
  });

  test('managed-artifact doc names attribute nothing, even with dot segments inside', () => {
    for (const ref of ['__skill__/global/writer', '__template__/.private/meeting-notes']) {
      expect(attributeTreeHiddenAxes({ kind: 'document', docName: ref })).toEqual(none);
      expect(
        attributeTreeHiddenAxes({ kind: 'document', docName: ref }, { showOtherFiles: false }),
      ).toEqual(none);
    }
  });

  test('empty refs attribute nothing', () => {
    expect(attributeTreeHiddenAxes({ kind: 'document', docName: '' })).toEqual(none);
  });

  test('agrees with filterVisibleEntries: axes attributed ⇔ the filter drops the entry', () => {
    const entries = [
      { kind: 'document' as const, docName: 'notes/todo' },
      { kind: 'document' as const, docName: '.scratch/note' },
      { kind: 'asset' as const, path: 'data.csv' },
      { kind: 'asset' as const, path: '.scratch/data.csv' },
      { kind: 'file' as const, path: 'LICENSE' },
      { kind: 'folder' as const, path: 'guides' },
      { kind: 'folder' as const, path: '.scratch' },
      { kind: 'asset' as const, path: 'opencode.json' },
    ];
    for (const entry of entries) {
      for (const showHiddenFiles of [false, true]) {
        for (const showOtherFiles of [false, true]) {
          const axes = { showHiddenFiles, showOtherFiles };
          const attributed = attributeTreeHiddenAxes(entry, axes);
          const dropped = filterVisibleEntries([entry], axes).length === 0;
          expect(attributed.hiddenFiles || attributed.otherFiles).toBe(dropped);
        }
      }
    }
  });
});

describe('toFileEntries', () => {
  const modified = '2026-06-12T00:00:00.000Z';

  test('maps schema-parsed wire entries to per-kind FileEntry shapes', () => {
    const wire = [
      {
        kind: 'document',
        docName: 'brain/note',
        docExt: '.mdx',
        size: 7,
        modified,
        isSymlink: true,
        canonicalDocName: 'brain/canonical',
        targetPath: 'brain/canonical.mdx',
      },
      {
        kind: 'asset',
        path: 'images/logo.png',
        assetExt: '.png',
        referencedBy: ['brain/note'],
        size: 9,
        modified,
      },
      { kind: 'folder', path: 'team', size: 0, modified, hasChildren: true },
    ].map((entry) => DocumentListEntrySchema.parse(entry));

    expect(toFileEntries(wire)).toEqual([
      {
        kind: 'document',
        docName: 'brain/note',
        docExt: '.mdx',
        size: 7,
        modified,
        isSymlink: true,
        canonicalDocName: 'brain/canonical',
        targetPath: 'brain/canonical.mdx',
      },
      {
        kind: 'asset',
        path: 'images/logo.png',
        assetExt: '.png',
        mediaKind: null,
        size: 9,
        modified,
        referencedBy: ['brain/note'],
      },
      {
        kind: 'folder',
        path: 'team',
        size: 0,
        modified,
        hasChildren: true,
        isSymlink: false,
        targetPath: null,
      },
    ]);
  });

  test('carries isSymlink + targetPath through for a symlinked folder', () => {
    const wire = [
      DocumentListEntrySchema.parse({
        kind: 'folder',
        path: 'alias-A',
        size: 0,
        modified,
        hasChildren: true,
        isSymlink: true,
        canonicalDocName: 'canonical-folder',
        targetPath: 'canonical-folder',
      }),
    ];
    expect(toFileEntries(wire)).toEqual([
      {
        kind: 'folder',
        path: 'alias-A',
        size: 0,
        modified,
        hasChildren: true,
        isSymlink: true,
        targetPath: 'canonical-folder',
      },
    ]);
  });

  test('carries a populated asset mediaKind through unchanged', () => {
    const wire = [
      DocumentListEntrySchema.parse({
        kind: 'asset',
        path: 'images/demo.mp4',
        assetExt: '.mp4',
        mediaKind: 'video',
        referencedBy: [],
        size: 3,
        modified,
      }),
    ];
    expect(toFileEntries(wire)).toEqual([
      {
        kind: 'asset',
        path: 'images/demo.mp4',
        assetExt: '.mp4',
        mediaKind: 'video',
        size: 3,
        modified,
        referencedBy: [],
      },
    ]);
  });

  test('skips entries the static type admits but the wire refine forbids', () => {
    const malformed: DocumentListEntry[] = [
      {
        kind: 'document',
        docExt: '.md',
        size: 1,
        modified,
        isSymlink: false,
        canonicalDocName: null,
        targetPath: null,
      },
      {
        kind: 'asset',
        path: 'images/orphan.png',
        docExt: '.md',
        size: 1,
        modified,
        isSymlink: false,
        canonicalDocName: null,
        targetPath: null,
      },
      {
        kind: 'folder',
        docExt: '.md',
        size: 0,
        modified,
        isSymlink: false,
        canonicalDocName: null,
        targetPath: null,
      },
    ];
    expect(toFileEntries(malformed)).toEqual([]);
  });
});
