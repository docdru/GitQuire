import { describe, expect, test } from 'vitest';
import { slashTriggerText } from './insert-block';

describe('slashTriggerText', () => {
  test('types a bare slash at the start of a line or after a space', () => {
    expect(slashTriggerText('')).toBe('/');
    expect(slashTriggerText('Hello ')).toBe('/');
  });

  test('adds a space after a word so the menu can open', () => {
    expect(slashTriggerText('Hello')).toBe(' /');
  });
});
