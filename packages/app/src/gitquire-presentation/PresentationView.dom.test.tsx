import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

let liveText = '';
vi.mock('@/editor/components/live-doc-pool', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/editor/components/live-doc-pool')>()),
  useLiveDocText: () => (liveText ? { kind: 'ready', text: liveText } : { kind: 'empty' }),
}));

import {
  openPresentation,
  resetPresentationRouteForTests,
  usePresentedDocName,
} from '@/gitquire-presentation/presentation-route';
import { fitSlideScale, nextSlideIndexForKey, SLIDE_BASE_WIDTH } from './PresentationView';

const { PresentationView } = await import('./PresentationView');

const DECK = '# Launch\n\nWelcome\n\n---\n\n## Status\n\n- Beta\n\n---\n\n## Thanks\n';

function counter(): string {
  return screen.getByTestId('presentation-counter').textContent ?? '';
}

async function slideText(expected: string): Promise<void> {
  await waitFor(() => {
    const slide = screen.getByTestId('presentation-slide');
    expect(slide.querySelector('.ProseMirror')?.textContent).toContain(expected);
  });
}

function PresentedProbe() {
  const docName = usePresentedDocName();
  return <span data-testid="presented">{docName ?? 'none'}</span>;
}

beforeEach(() => {
  resetPresentationRouteForTests();
  liveText = DECK;
});

afterEach(() => {
  cleanup();
  resetPresentationRouteForTests();
  window.history.replaceState(null, '', '/');
});

describe('PresentationView', () => {
  test('shows the first slide and steps with the arrow keys', async () => {
    render(<PresentationView docName="talks/Launch" />);
    expect(counter()).toBe('1 / 3');
    await slideText('Welcome');

    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(counter()).toBe('2 / 3');
    await slideText('Beta');

    fireEvent.keyDown(document.body, { key: 'End' });
    expect(counter()).toBe('3 / 3');
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(counter()).toBe('3 / 3');
    fireEvent.keyDown(document.body, { key: 'Home' });
    expect(counter()).toBe('1 / 3');
  });

  test('the buttons move between slides', () => {
    render(<PresentationView docName="talks/Launch" />);
    expect(screen.getByTestId('presentation-previous')).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByTestId('presentation-next'));
    expect(counter()).toBe('2 / 3');
    fireEvent.click(screen.getByTestId('presentation-previous'));
    expect(counter()).toBe('1 / 3');
  });

  test('clicking the slide advances, the left third goes back', () => {
    render(<PresentationView docName="talks/Launch" />);
    const stage = screen.getByTestId('presentation-stage');
    stage.getBoundingClientRect = () => ({ left: 0, width: 900 }) as DOMRect;
    fireEvent.click(screen.getByTestId('presentation-viewport'), { clientX: 800 });
    expect(counter()).toBe('2 / 3');
    fireEvent.click(screen.getByTestId('presentation-viewport'), { clientX: 100 });
    expect(counter()).toBe('1 / 3');
    fireEvent.click(screen.getByTestId('presentation-counter'), { clientX: 800 });
    expect(counter()).toBe('1 / 3');
  });

  test('Escape and the close button stop presenting', () => {
    render(<PresentedProbe />);
    act(() => openPresentation('talks/Launch'));
    expect(screen.getByTestId('presented').textContent).toBe('talks/Launch');
    render(<PresentationView docName="talks/Launch" />);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.getByTestId('presented').textContent).toBe('none');
    expect(window.location.search).toBe('');
  });

  test('says so when the page is empty', () => {
    liveText = '';
    render(<PresentationView docName="talks/Empty" />);
    expect(counter()).toBe('0 / 0');
    expect(screen.getByText('This page is empty.')).toBeTruthy();
  });

  test('stays on the last slide when an edit removes slides', async () => {
    const view = render(<PresentationView docName="talks/Launch" />);
    fireEvent.keyDown(document.body, { key: 'End' });
    expect(counter()).toBe('3 / 3');
    liveText = '# Launch\n\nWelcome\n';
    view.rerender(<PresentationView docName="talks/Launch" />);
    expect(counter()).toBe('1 / 1');
    await slideText('Welcome');
  });
});

describe('nextSlideIndexForKey', () => {
  test('maps the presenter keys and clamps to the deck', () => {
    expect(nextSlideIndexForKey(' ', 0, 3)).toBe(1);
    expect(nextSlideIndexForKey('PageDown', 2, 3)).toBe(2);
    expect(nextSlideIndexForKey('ArrowLeft', 0, 3)).toBe(0);
    expect(nextSlideIndexForKey('Backspace', 2, 3)).toBe(1);
    expect(nextSlideIndexForKey('x', 1, 3)).toBeNull();
    expect(nextSlideIndexForKey('ArrowRight', 0, 0)).toBeNull();
  });
});

describe('fitSlideScale', () => {
  test('fits the slide width, then shrinks a tall slide to the screen height', () => {
    expect(fitSlideScale({ width: SLIDE_BASE_WIDTH * 1.5, height: 2000 }, 400)).toBe(1.5);
    expect(fitSlideScale({ width: SLIDE_BASE_WIDTH * 1.5, height: 600 }, 1200)).toBe(0.5);
    expect(fitSlideScale({ width: SLIDE_BASE_WIDTH * 4, height: 4000 }, 100)).toBe(2.4);
    expect(fitSlideScale({ width: 0, height: 0 }, 100)).toBe(1);
  });
});
