import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { getTreeView, resetTreeView } from '@/lib/gitquire/tree-view-store';
import { renderLinguiTemplate } from '@/test-utils/lingui-mock';

vi.doMock('@lingui/react/macro', () => ({
  useLingui: () => ({ t: renderLinguiTemplate }),
}));

const { NotInSidebarIndicator } = await import('./NotInSidebarIndicator');

const indicator = () => screen.queryByTestId('not-in-sidebar-indicator');
const hiddenFilesFlip = () => screen.queryByTestId('not-in-sidebar-flip-hidden-files');
const otherFilesFlip = () => screen.queryByTestId('not-in-sidebar-flip-other-files');

afterEach(() => {
  cleanup();
  resetTreeView();
});

describe('NotInSidebarIndicator', () => {
  test('a dot-path page offers to show hidden files, for this session', () => {
    render(<NotInSidebarIndicator entry={{ kind: 'document', docName: '.scratch/note' }} />);
    expect(otherFilesFlip()).toBeNull();

    fireEvent.click(hiddenFilesFlip() as HTMLElement);
    expect(getTreeView().showHiddenFiles).toBe(true);
    expect(indicator()).toBeNull();
  });

  test.each(['notes/meeting.assets/photo.png', 'report.pdf'])(
    'the file %s offers to show other files',
    (path) => {
      render(<NotInSidebarIndicator entry={{ kind: 'asset', path }} />);
      expect(hiddenFilesFlip()).toBeNull();

      fireEvent.click(otherFilesFlip() as HTMLElement);
      expect(getTreeView().showOtherFiles).toBe(true);
      expect(indicator()).toBeNull();
    },
  );

  test('renders nothing for a page in the tree or documents that never belong there', () => {
    for (const docName of [
      'notes/todo',
      '.gitquire/skills/writer/SKILL',
      '__skill__/global/writer',
      '__template__/.private/meeting-notes',
    ]) {
      const rendered = render(<NotInSidebarIndicator entry={{ kind: 'document', docName }} />);
      expect(indicator()).toBeNull();
      rendered.unmount();
    }
  });
});
