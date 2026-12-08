import { DEFAULT_LINTER_CONFIG, type LinterConfig, lintDocument } from '@gitquire/core';
import { describe, expect, test } from 'vitest';
import { computeBrokenOutboundLinks } from '../backlink-index.ts';
import { buildIndexMarkdown, type IndexEntry } from './generate-index.ts';

const OKF_LINT_CONFIG: LinterConfig = {
  ...DEFAULT_LINTER_CONFIG,
  enabled: true,
  plugins: { ...DEFAULT_LINTER_CONFIG.plugins, okf: { enabled: true } },
};

const ENTRIES: IndexEntry[] = [
  {
    path: 'welcome.md',
    title: 'Welcome',
    description: 'what this knowledge base is and how it is organized',
    type: 'note',
  },
  {
    path: 'concepts/bounded-context.md',
    title: 'Bounded Context',
    description: 'where a model stops applying',
    type: 'concept',
  },
  {
    path: 'concepts/ubiquitous-language.md',
    title: 'Ubiquitous Language',
    description: undefined,
    type: 'concept',
  },
  { path: 'scratch.md', title: 'Scratch', description: undefined, type: undefined },
];

const ADMITTED = ['index', ...ENTRIES.map((e) => e.path.replace(/\.md$/, ''))];

describe('generated index — OKF conformance', () => {
  test('the generated root index produces zero okf findings', async () => {
    const markdown = buildIndexMarkdown(ENTRIES, { warningScope: false, isRoot: true });

    const findings = await lintDocument(markdown, OKF_LINT_CONFIG, 'index.md');
    const detail = findings
      .map((f) => `${f.code} @ ${f.range.start.line + 1} — ${f.message}`)
      .join('; ');

    expect(findings, `generated root index produced okf findings: ${detail}`).toEqual([]);
  });

  test('a generated non-root index produces zero okf findings', async () => {
    const markdown = buildIndexMarkdown(ENTRIES, { warningScope: false, isRoot: false });
    const findings = await lintDocument(markdown, OKF_LINT_CONFIG, 'concepts/index.md');

    expect(findings.map((f) => f.code)).toEqual([]);
  });

  test('an empty bundle still yields a conformant root index', async () => {
    const markdown = buildIndexMarkdown([], { warningScope: false, isRoot: true });
    const findings = await lintDocument(markdown, OKF_LINT_CONFIG, 'index.md');
    expect(findings.map((f) => f.code)).toEqual([]);
  });

  test('every link in the generated index resolves', () => {
    const markdown = buildIndexMarkdown(ENTRIES, { warningScope: false, isRoot: true });
    const broken = computeBrokenOutboundLinks(markdown, 'index', ADMITTED);

    expect(
      broken,
      `generated index emitted unresolvable links: ${broken.map((b) => b.href).join(', ')}`,
    ).toEqual([]);
  });

  test('a bare folder href would be caught — the guard is not vacuous', () => {
    const withFolderLink = ['# concept', '', '* [concepts/](./concepts/) - a folder', ''].join(
      '\n',
    );
    const broken = computeBrokenOutboundLinks(withFolderLink, 'index', ADMITTED);

    expect(broken.map((b) => b.href)).toEqual(['./concepts/']);
  });
});
