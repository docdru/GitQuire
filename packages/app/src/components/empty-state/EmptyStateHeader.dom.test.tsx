import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { EmptyStateHeader } from './EmptyStateHeader';

describe('EmptyStateHeader', () => {
  afterEach(() => cleanup());

  test('renders the title and the optional subtitle', () => {
    const { rerender } = render(<EmptyStateHeader title="Choose a starter" subtitle="Pick one" />);

    expect(screen.getByRole('heading', { level: 2, name: 'Choose a starter' })).toBeTruthy();
    expect(screen.getByText('Pick one')).toBeTruthy();

    rerender(<EmptyStateHeader title="Choose a starter" />);

    expect(screen.queryByText('Pick one')).toBeNull();
  });
});
