import { lintGutter } from '@codemirror/lint';
import { EditorState } from '@codemirror/state';
import { DEFAULT_LINTER_CONFIG, type LintDiagnostic, type LintRange } from '@gitquire/core';
import { describe, expect, test } from 'vitest';
import { createMarkdownLintExtension, mapLintDiagnostics } from './markdown-lint-source.ts';

const docOf = (text: string) => EditorState.create({ doc: text }).doc;

const range = (
  startLine: number,
  startCharacter: number,
  endLine: number,
  endCharacter: number,
): LintRange => ({
  start: { line: startLine, character: startCharacter },
  end: { line: endLine, character: endCharacter },
});

describe('mapLintDiagnostics', () => {
  test('maps a range to absolute offsets on the right line', () => {
    const doc = docOf('---\nstatus: done\n---\n');
    const results: LintDiagnostic[] = [
      {
        range: range(1, 8, 1, 12),
        severity: 'warning',
        source: 'frontmatter',
        code: 'enum',
        message: 'Invalid status',
      },
    ];
    const [d] = mapLintDiagnostics(doc, results);
    const line2 = doc.line(2);
    expect(d?.from).toBe(line2.from + 8);
    expect(d?.to).toBe(line2.from + 12);
    expect(d?.severity).toBe('warning');
    expect(d?.source).toBe('frontmatter/enum');
  });

  test('a whole-line range spans to end of line', () => {
    const doc = docOf('---\nstatus: draft\n---\n');
    const results: LintDiagnostic[] = [
      {
        range: range(0, 0, 0, '---'.length),
        severity: 'warning',
        source: 'frontmatter',
        code: 'required',
        message: 'Frontmatter property "title" is required',
      },
    ];
    const [d] = mapLintDiagnostics(doc, results);
    const line1 = doc.line(1);
    expect(d?.from).toBe(line1.from);
    expect(d?.to).toBe(line1.to);
  });

  test('clamps an out-of-range line instead of throwing', () => {
    const doc = docOf('one line\n');
    const results: LintDiagnostic[] = [
      {
        range: range(998, 0, 998, 5),
        severity: 'warning',
        source: 'frontmatter',
        code: 'required',
        message: 'x',
      },
    ];
    expect(() => mapLintDiagnostics(doc, results)).not.toThrow();
    expect(mapLintDiagnostics(doc, results)).toHaveLength(1);
  });
});

describe('createMarkdownLintExtension', () => {
  test('returns an empty extension when disabled', () => {
    const ext = createMarkdownLintExtension({ ...DEFAULT_LINTER_CONFIG, enabled: false });
    expect(Array.isArray(ext) ? ext.length : 1).toBe(0);
  });

  test('returns lint extensions when enabled', () => {
    const ext = createMarkdownLintExtension({ ...DEFAULT_LINTER_CONFIG, enabled: true });
    expect(Array.isArray(ext)).toBe(true);
    expect((ext as unknown[]).length).toBeGreaterThan(0);
    expect(lintGutter()).toBeDefined();
  });
});
