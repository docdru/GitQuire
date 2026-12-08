import { DEFAULT_LINTER_CONFIG, isEditableTextDocFile, type LinterConfig } from '@gitquire/core';
import type { HocuspocusProvider } from '@hocuspocus/provider';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { useDocDiagnostics } from './useDocDiagnostics';

function fakeProvider(
  initial: string,
  docName = 'test-doc',
): { provider: HocuspocusProvider; doc: Y.Doc } {
  const doc = new Y.Doc();
  doc.getText('source').insert(0, initial);
  return {
    provider: {
      document: doc,
      configuration: { name: docName },
    } as unknown as HocuspocusProvider,
    doc,
  };
}

const enabled: LinterConfig = {
  ...DEFAULT_LINTER_CONFIG,
  enabled: true,
  plugins: {
    ...DEFAULT_LINTER_CONFIG.plugins,
    frontmatter: {
      enabled: true,
      schemas: [{ file: 'title.schema.json', schema: { type: 'object', required: ['title'] } }],
    },
  },
};

const frontmatterAndOkfEnabled: LinterConfig = {
  ...enabled,
  plugins: {
    ...enabled.plugins,
    okf: { ...enabled.plugins.okf, enabled: true },
  },
};

const editableTextCases = [
  { docName: 'reference/data/glossary.csv', source: 'name,\tvalue\nfoo,bar\n' },
  { docName: 'settings.json', source: '{"name":\t"foo"}\n' },
] as const;

afterEach(() => cleanup());

describe('useDocDiagnostics', () => {
  test('returns [] when the provider is null', () => {
    const { result } = renderHook(() => useDocDiagnostics(null, enabled));
    expect(result.current).toEqual([]);
  });

  test('returns [] when linting is disabled', () => {
    const { provider } = fakeProvider('# Title\n\nbody\n');
    const { result } = renderHook(() =>
      useDocDiagnostics(provider, { ...enabled, enabled: false }),
    );
    expect(result.current).toEqual([]);
  });

  test('lints the live source text on mount', async () => {
    const { provider } = fakeProvider('# Title\n\nbody\n');
    const { result } = renderHook(() => useDocDiagnostics(provider, enabled));
    await waitFor(() => expect(result.current.some((d) => d.code === 'required')).toBe(true));
  });

  test('re-lints (debounced) when the source text changes', async () => {
    const { provider, doc } = fakeProvider('---\ntitle: ok\n---\n\nclean\n');
    const { result } = renderHook(() => useDocDiagnostics(provider, enabled));
    expect(result.current.some((d) => d.code === 'required')).toBe(false);

    const ytext = doc.getText('source');
    ytext.delete(0, ytext.length);
    ytext.insert(0, '# Title\n\nclean\n');
    await waitFor(() => expect(result.current.some((d) => d.code === 'required')).toBe(true));
  });

  test.each(editableTextCases)(
    '$docName stays outside frontmatter and OKF diagnostics',
    async ({ docName, source }) => {
      expect(isEditableTextDocFile(docName)).toBe(true);

      const markdownProvider = fakeProvider(source, 'notes').provider;
      const editableTextProvider = fakeProvider(source, docName).provider;
      const { result, rerender } = renderHook(
        ({ provider }: { provider: HocuspocusProvider }) =>
          useDocDiagnostics(provider, frontmatterAndOkfEnabled),
        { initialProps: { provider: markdownProvider } },
      );

      await waitFor(() => {
        const sources = new Set(result.current.map((diagnostic) => diagnostic.source));
        expect(sources.has('frontmatter')).toBe(true);
        expect(sources.has('okf')).toBe(true);
      });

      rerender({ provider: editableTextProvider });
      expect(result.current).toEqual([]);

      rerender({ provider: markdownProvider });
      await waitFor(() => {
        const sources = new Set(result.current.map((diagnostic) => diagnostic.source));
        expect(sources.has('frontmatter')).toBe(true);
        expect(sources.has('okf')).toBe(true);
      });
    },
  );
});
