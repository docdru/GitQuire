import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  closePresentation,
  openPresentation,
  presentationLink,
  resetPresentationRouteForTests,
  searchWithPresent,
  usePresentedDocName,
} from './presentation-route';

function setUrl(path: string): void {
  window.history.replaceState({ kept: true }, '', path);
}

beforeEach(() => {
  resetPresentationRouteForTests();
  setUrl('/team/#/talks/Launch');
});

afterEach(() => {
  resetPresentationRouteForTests();
  setUrl('/');
});

describe('searchWithPresent', () => {
  test('adds and removes the flag and keeps other parameters', () => {
    expect(searchWithPresent('', true)).toBe('?present');
    expect(searchWithPresent('?lang=fr', true)).toBe('?lang=fr&present');
    expect(searchWithPresent('?lang=fr&present', false)).toBe('?lang=fr');
    expect(searchWithPresent('?present=', false)).toBe('');
    expect(searchWithPresent('?present', true)).toBe('?present');
  });
});

describe('presentation route', () => {
  test('opening puts ?present in the URL, keeps the page hash and history state', () => {
    const { result } = renderHook(() => usePresentedDocName());
    expect(result.current).toBeNull();
    act(() => openPresentation('talks/Launch'));
    expect(result.current).toBe('talks/Launch');
    expect(window.location.search).toBe('?present');
    expect(window.location.pathname).toBe('/team/');
    expect(window.location.hash).toBe('#/talks/Launch');
    expect(window.history.state).toEqual({ kept: true });
  });

  test('closing removes ?present', () => {
    const { result } = renderHook(() => usePresentedDocName());
    act(() => openPresentation('talks/Launch'));
    act(() => closePresentation());
    expect(result.current).toBeNull();
    expect(window.location.search).toBe('');
    expect(window.location.hash).toBe('#/talks/Launch');
  });

  test('a link with ?present opens the page from the hash', () => {
    setUrl('/team/?present#/talks/Q3%20review');
    const { result } = renderHook(() => usePresentedDocName());
    expect(result.current).toBe('talks/Q3 review');
  });

  test('builds a shareable link to the presentation', () => {
    expect(presentationLink('talks/Q3 review')).toBe(
      `${window.location.origin}/team/?present#/talks/Q3%20review`,
    );
  });
});
