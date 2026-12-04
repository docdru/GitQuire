import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { Image } from './Image';

afterEach(cleanup);

describe('image caption', () => {
  test('the title shows as a caption under the image', () => {
    render(<Image src="/a.png" alt="A chart" title="Revenue in 2026" />);
    expect(screen.getByText('Revenue in 2026')).toBeTruthy();
  });

  test('no title, no caption element', () => {
    const { container } = render(<Image src="/a.png" alt="A chart" />);
    expect(container.querySelector('.gq-image-caption')).toBeNull();
  });
});
