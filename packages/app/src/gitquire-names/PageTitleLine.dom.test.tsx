import type { HocuspocusProvider } from '@hocuspocus/provider';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { renderLinguiTemplate } from '@/test-utils/lingui-mock';

vi.doMock('@lingui/react/macro', () => ({ useLingui: () => ({ t: renderLinguiTemplate }) }));
vi.doMock('@/lib/gitquire/naming', () => ({ useNamingRule: () => 'natural' }));
const rename = vi.fn(async (body: { toPath: string }) => body.toPath);
const offerUndo = vi.fn();
vi.doMock('./use-page-rename', () => ({ usePageRename: () => ({ rename, offerUndo }) }));

const { PageTitleLine } = await import('./PageTitleLine');

function providerFor(docName: string, source: string): HocuspocusProvider {
  const document = new Y.Doc();
  document.getText('source').insert(0, source);
  return {
    document,
    configuration: { name: docName },
    on: () => {},
    off: () => {},
  } as unknown as HocuspocusProvider;
}

function titleInput(): HTMLInputElement {
  return screen.getByTestId<HTMLInputElement>('page-title-line');
}

beforeEach(() => {
  rename.mockClear();
  offerUndo.mockClear();
});

afterEach(cleanup);

describe('PageTitleLine', () => {
  test('shows the file name and renames the page when it is edited', async () => {
    render(<PageTitleLine provider={providerFor('Books/Some Book', 'notes\n\n# Quotes\n')} />);
    expect(titleInput().value).toBe('Some Book');
    fireEvent.change(titleInput(), { target: { value: 'Another Book' } });
    fireEvent.blur(titleInput());
    await waitFor(() => expect(offerUndo).toHaveBeenCalled());
    expect(rename).toHaveBeenCalledWith({
      fromPath: 'Books/Some Book',
      toPath: 'Books/Another Book',
      keepTitle: true,
    });
    expect(offerUndo).toHaveBeenCalledWith('Books/Another Book', {
      fromPath: 'Books/Another Book',
      toPath: 'Books/Some Book',
      keepTitle: true,
    });
  });

  test('an empty page is renamed and undone without touching its text', async () => {
    render(<PageTitleLine provider={providerFor('Untitled', '')} />);
    fireEvent.change(titleInput(), { target: { value: 'Q1: Plan?' } });
    fireEvent.blur(titleInput());
    await waitFor(() => expect(offerUndo).toHaveBeenCalled());
    expect(rename).toHaveBeenCalledWith({
      fromPath: 'Untitled',
      toPath: 'Q1: Plan?',
      keepTitle: true,
    });
    expect(offerUndo).toHaveBeenCalledWith('Q1: Plan?', {
      fromPath: 'Q1: Plan?',
      toPath: 'Untitled',
      keepTitle: true,
    });
  });

  test('Escape and an unchanged name rename nothing', () => {
    render(<PageTitleLine provider={providerFor('Plan', 'text\n')} />);
    fireEvent.change(titleInput(), { target: { value: 'Other' } });
    fireEvent.keyDown(titleInput(), { key: 'Escape' });
    expect(titleInput().value).toBe('Plan');
    fireEvent.blur(titleInput());
    expect(rename).not.toHaveBeenCalled();
  });

  test('is left out when a heading is the title and appears when it goes', async () => {
    const provider = providerFor('Plan', '# Plan\n\ntext\n');
    render(<PageTitleLine provider={provider} />);
    expect(screen.queryByTestId('page-title-line')).toBeNull();
    provider.document.getText('source').delete(0, '# Plan\n\n'.length);
    await waitFor(() => expect(titleInput().value).toBe('Plan'));
  });

  test('edits the title property and leaves the file alone', async () => {
    const provider = providerFor('Books/Some Book', '---\nTitle: Some Book\n---\nnotes\n');
    render(<PageTitleLine provider={provider} />);
    fireEvent.change(titleInput(), { target: { value: 'A Better Title' } });
    fireEvent.blur(titleInput());
    await waitFor(() => expect(titleInput().value).toBe('A Better Title'));
    expect(provider.document.getText('source').toString()).toBe(
      '---\nTitle: A Better Title\n---\nnotes\n',
    );
    expect(rename).not.toHaveBeenCalled();
  });

  test('a page with a fixed name is shown but cannot be edited', () => {
    render(<PageTitleLine provider={providerFor('docs/index', 'text\n')} />);
    expect(titleInput().value).toBe('docs');
    expect(titleInput().readOnly).toBe(true);
  });
});
