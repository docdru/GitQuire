import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import * as docContext from '../extensions/doc-context';
import { JsxComponentHostProvider } from './jsx-host-context.tsx';
import { MirrorSource } from './MirrorSource.tsx';

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  else Reflect.deleteProperty(navigator, 'clipboard');
});

describe('a Mirror Source block', () => {
  test('written with a name that has no value, is labelled as unnamed', () => {
    const { container } = render(<MirrorSource name={true}>Body</MirrorSource>);
    expect(container.textContent).toContain('(no name)');
    expect(container.querySelector('[data-mirror-source-name="true"]')).toBeNull();
  });
});

describe('Copy as mirror', () => {
  test('copies a Mirror tag for this page and source name', () => {
    vi.spyOn(docContext, 'getEditorDocName').mockReturnValue('sales/pricing');
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const host = {
      editor: {} as never,
      getPos: () => 0,
      addChild: null,
      setProp: null,
      hasProp: () => false,
    };
    const { getByTestId } = render(
      <JsxComponentHostProvider value={host}>
        <MirrorSource name="pricing-plans">Body</MirrorSource>
      </JsxComponentHostProvider>,
    );
    fireEvent.click(getByTestId('copy-as-mirror'));
    expect(writeText).toHaveBeenCalledWith('<Mirror src="sales/pricing" name="pricing-plans" />');
  });

  test('is not offered without a source name', () => {
    vi.spyOn(docContext, 'getEditorDocName').mockReturnValue('sales/pricing');
    const host = {
      editor: {} as never,
      getPos: () => 0,
      addChild: null,
      setProp: null,
      hasProp: () => false,
    };
    const { queryByTestId } = render(
      <JsxComponentHostProvider value={host}>
        <MirrorSource>Body</MirrorSource>
      </JsxComponentHostProvider>,
    );
    expect(queryByTestId('copy-as-mirror')).toBeNull();
  });

  test('is not offered outside an editor', () => {
    const { queryByTestId } = render(<MirrorSource name="pricing-plans">Body</MirrorSource>);
    expect(queryByTestId('copy-as-mirror')).toBeNull();
  });
});
