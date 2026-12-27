import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { type ReactNode, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.doMock('@lingui/react/macro', () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
}));

const { setNamingRule } = await import('@/lib/gitquire/naming');
const { TreeRenameHint } = await import('./SavedAsHint');

function Tree() {
  const host = useRef<HTMLDivElement>(null);
  return (
    <div ref={host}>
      <TreeRenameHint host={host} />
      <div data-testid="tree" />
    </div>
  );
}

function openRenameInput(itemPath: string): HTMLInputElement {
  const root = screen.getByTestId('tree').attachShadow({ mode: 'open' });
  const row = document.createElement('div');
  row.dataset.itemPath = itemPath;
  const input = document.createElement('input');
  input.setAttribute('data-item-rename-input', 'true');
  row.append(input);
  root.append(row);
  return input;
}

function type(input: HTMLInputElement, value: string): void {
  input.value = value;
  act(() => {
    input.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
  });
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({})),
  );
  setNamingRule('natural');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('TreeRenameHint', () => {
  test('shows the file name while it differs from what is typed', () => {
    render(<Tree />);
    const input = openRenameInput('notes/Untitled.md');
    type(input, 'Q1: Plan?.md');
    expect(screen.getByTestId('tree-rename-hint').textContent).toBe('Saved as Q1 - Plan.md');
    type(input, 'Q1 Plan.md');
    expect(screen.queryByTestId('tree-rename-hint')).toBeNull();
  });

  test('a folder is previewed without an extension, and Enter hides the hint', () => {
    render(<Tree />);
    const input = openRenameInput('Area/');
    type(input, 'Area 51.');
    expect(screen.getByTestId('tree-rename-hint').textContent).toBe('Saved as Area 51');
    fireEvent.keyDown(input, { key: 'Enter', composed: true });
    expect(screen.queryByTestId('tree-rename-hint')).toBeNull();
  });
});
