import { EditorView } from '@codemirror/view';
import { MarkdownManager, sharedExtensions } from '@gitquire/core';
import { htmlToMdast } from '@gitquire/core/markdown/html-to-mdast';
import { Editor } from '@tiptap/core';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { renderLinguiTemplate } from '@/test-utils/lingui-mock';
import { GQ_INTERNAL_CLIPBOARD_MIME } from '../editor/clipboard/comment-scrub';

vi.doMock('@lingui/core/macro', () => ({
  t: renderLinguiTemplate,
  plural: (count: number, forms: { one: string; other: string }) =>
    (count === 1 ? forms.one : forms.other).replace('#', String(count)),
}));
const toast = Object.assign(vi.fn(), { error: vi.fn() });
vi.doMock('sonner', () => ({ toast }));
const downloadPageImages = vi.fn();
vi.doMock('./download-images', () => ({ downloadPageImages }));

const { offerPastedImages, webImagesInContent } = await import('./pasted-images');
const { createHandlePaste } = await import('../editor/clipboard/handle-paste');

const sourceClipboard = await import('../editor/clipboard/source-clipboard');

const mdManager = new MarkdownManager({ extensions: sharedExtensions });
const A = 'https://example.org/a_(1).png?x=1&y=2';
const B = 'https://example.org/b.png';
const MARKDOWN_FORMS: Array<[string, string]> = [
  ['a full reference', `![a][Pic One]\n\n[pic  one]: ${B}\n[pic one]: ${A}`],
  ['a collapsed reference', `[Pic]: ${B}\n\n![pic][]`],
  ['a shortcut reference', `![pic]\n\n[pic]: ${B}\n[other]: ${A}`],
  ['an <img>', `<img src="${B}" />`],
  ['an <Image>', `<Image src="${B}" />`],
  ['a <CommonMarkImage>', `<CommonMarkImage src="${B}" />`],
];
const HTML = `<p>Hi <a href="https://example.org/p"><img src="${A.replace('&', '&amp;')}"></a></p><img src="${B}">`;

interface Offer {
  action: { onClick: () => void };
  onDismiss: () => void;
}

function lastOffer(): Offer {
  return toast.mock.calls.at(-1)?.[1] as Offer;
}

function paste(data: Record<string, string>): void {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: [...sharedExtensions],
  });
  const event = {
    clipboardData: { types: Object.keys(data), getData: (type: string) => data[type] ?? '' },
  } as unknown as ClipboardEvent;
  createHandlePaste({ mdManager, getDocName: () => 'notes/Trip' })(editor.view, event);
  editor.destroy();
}

beforeEach(() => {
  if (toast.mock.calls.length > 0) lastOffer().onDismiss();
  vi.clearAllMocks();
});

describe('images in pasted content', () => {
  test('are found in converted HTML and in editor content', () => {
    expect(webImagesInContent(htmlToMdast(HTML))).toEqual([A, B]);
    expect(webImagesInContent(mdManager.parse(`![a](${B})\n\ntext ![b](/assets/b.png)`))).toEqual([
      B,
    ]);
  });
});

describe('pasting into the editor', () => {
  test('asks about the images of a website and downloads only those', () => {
    paste({ 'text/html': HTML, 'text/plain': 'Hi' });
    expect(toast.mock.calls[0]?.[0]).toBe('Download the 2 pasted images?');
    expect(downloadPageImages).not.toHaveBeenCalled();
    lastOffer().action.onClick();
    expect(downloadPageImages).toHaveBeenCalledWith('notes/Trip', [A, B]);
  });

  test('asks about pasted Markdown', () => {
    paste({ 'text/plain': `# Trip\n\n![a](${B})` });
    expect(toast.mock.calls[0]?.[0]).toBe('Download the pasted image?');
  });

  test.each(MARKDOWN_FORMS)('asks about %s in pasted Markdown', (_name, markdown) => {
    paste({ 'text/plain': `# Trip\n\n${markdown}` });
    lastOffer().action.onClick();
    expect(downloadPageImages).toHaveBeenCalledWith('notes/Trip', [B]);
  });

  test('does not ask without web images or when copying inside the wiki', () => {
    paste({ 'text/html': '<p>Hi</p>', 'text/plain': 'Hi' });
    paste({
      'text/html': sourceClipboard.buildSourceModeHtml('x'),
      'text/plain': `# Trip\n\n![a](${B})`,
    });
    paste({ [GQ_INTERNAL_CLIPBOARD_MIME]: `![a](${B})`, 'text/plain': 'Hi' });
    expect(toast).not.toHaveBeenCalled();
  });
});

describe('pasting into the source editor', () => {
  function pasteSource(data: Record<string, string>): void {
    const view = new EditorView();
    const ydoc = new Y.Doc();
    const event = {
      clipboardData: { types: Object.keys(data), getData: (type: string) => data[type] ?? '' },
      preventDefault: () => {},
    } as unknown as ClipboardEvent;
    const deps = { ydoc, ytext: ydoc.getText('source'), docName: 'notes/Trip' };
    sourceClipboard.handlePaste(event, view, deps);
    view.destroy();
  }

  test('asks about the images of a website', () => {
    pasteSource({ 'text/html': HTML });
    lastOffer().action.onClick();
    expect(downloadPageImages).toHaveBeenCalledWith('notes/Trip', [A, B]);
  });

  test.each<[string, Record<string, string>]>([
    ['alone', {}],
    ['beside HTML', { 'text/html': '<h1>Trip</h1>' }],
  ])('asks about pasted Markdown %s', (_name, html) => {
    pasteSource({ 'text/plain': `# Trip\n\n![a](${B})\n\n\`![c](${A})\``, ...html });
    lastOffer().action.onClick();
    expect(downloadPageImages).toHaveBeenCalledWith('notes/Trip', [B]);
  });

  test.each(MARKDOWN_FORMS)('asks about %s in pasted Markdown', (_name, markdown) => {
    pasteSource({ 'text/plain': `# Trip\n\n${markdown}` });
    lastOffer().action.onClick();
    expect(downloadPageImages).toHaveBeenCalledWith('notes/Trip', [B]);
  });

  test('does not ask when copying inside the wiki', () => {
    const plain = { 'text/plain': `# Trip\n\n![a](${B})` };
    pasteSource({ ...plain, 'text/html': sourceClipboard.buildSourceModeHtml('x') });
    pasteSource({ ...plain, 'text/html': HTML, [GQ_INTERNAL_CLIPBOARD_MIME]: 'x' });
    pasteSource({ 'text/plain': 'Hi', 'text/html': HTML, [GQ_INTERNAL_CLIPBOARD_MIME]: 'x' });
    expect(toast).not.toHaveBeenCalled();
  });
});

describe('offerPastedImages', () => {
  const image = (url: string) => ({ type: 'image', url });

  test('adds up pastes while the question is open and forgets them once it closes', () => {
    offerPastedImages(image(A), 'a');
    offerPastedImages(image(B), 'a');
    expect(toast.mock.calls.at(-1)?.[0]).toBe('Download the 2 pasted images?');
    lastOffer().onDismiss();
    offerPastedImages(image(B), 'a');
    expect(toast.mock.calls.at(-1)?.[0]).toBe('Download the pasted image?');
  });
});
