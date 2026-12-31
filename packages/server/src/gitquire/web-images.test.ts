import { describe, expect, test } from 'vitest';
import { rewriteWebImages, webImageFileName, webImagesIn } from './web-images.ts';

const PNG = 'https://example.org/a.png';

function rewrite(markdown: string, urls: Record<string, string> = { [PNG]: 'assets/a.png' }) {
  return rewriteWebImages(markdown, new Map(Object.entries(urls))).markdown;
}

describe('rewriteWebImages', () => {
  test.each([
    ['plain', `![a](${PNG})`, '![a](/assets/a.png)'],
    ['title', `text ![a](${PNG} "T") more`, 'text ![a](/assets/a.png "T") more'],
    ['angle brackets', `![a](<${PNG}>)`, '![a](/assets/a.png)'],
    ['brackets in the alt text', `![a [b] c](${PNG})`, '![a [b] c](/assets/a.png)'],
    ['linked image', `[![a](${PNG})](${PNG})`, `[![a](/assets/a.png)](${PNG})`],
    ['list and quote', `- x\n  > ![a](${PNG})`, '- x\n  > ![a](/assets/a.png)'],
    ['table', `| a |\n|---|\n| ![a](${PNG}) |`, '| a |\n|---|\n| ![a](/assets/a.png) |'],
    ['element', `<img src="${PNG}" width="300" />`, '<img src="/assets/a.png" width="300" />'],
    ['callout', `> [!NOTE]\n> ![a](${PNG})`, '> [!NOTE]\n> ![a](/assets/a.png)'],
    ['reference', `![a][r]\n\n[r]: ${PNG} "T"`, '![a][r]\n\n[r]: /assets/a.png "T"'],
    [
      'reference shared with a link',
      `![a][r] ![r] ![r][] and [link][r]\n\n[r]: ${PNG} "T"`,
      `![a](/assets/a.png "T") ![r](/assets/a.png "T") ![r](/assets/a.png "T") and [link][r]\n\n[r]: ${PNG} "T"`,
    ],
    [
      'untitled reference shared with a link',
      `![a][r]\n\n[r]\n\n[r]: ${PNG}`,
      `![a](/assets/a.png)\n\n[r]\n\n[r]: ${PNG}`,
    ],
    [
      'frontmatter',
      `---\ncover: ${PNG}\n---\n\n![a](${PNG})`,
      `---\ncover: ${PNG}\n---\n\n![a](/assets/a.png)`,
    ],
  ])('%s', (_name, before, after) => {
    expect(rewrite(before)).toBe(after);
  });

  test.each([
    ['inline code', `\`![a](${PNG})\``],
    ['fenced code', `\`\`\`md\n![a](${PNG})\n\`\`\``],
    ['plain link', `[a](${PNG})`],
    ['link definition', `[a][r]\n\n[r]: ${PNG}`],
    ['bare address', PNG],
    ['image already in the wiki', '![a](/assets/a.png)'],
  ])('leaves %s alone', (_name, markdown) => {
    expect(webImagesIn(markdown)).toEqual([]);
    expect(rewrite(markdown)).toBe(markdown);
  });

  test('keeps parentheses and escaped ampersands of an address', () => {
    const paren = 'https://example.org/A_(b).png';
    const query = 'https://example.org/i?a=1&b=2';
    const markdown = `![a](${paren}) ![b](https://example.org/i?a=1&amp;b=2)`;
    expect(webImagesIn(markdown).map(({ url }) => url)).toEqual([paren, query]);
    expect(rewrite(markdown, { [paren]: 'x y.png', [query]: 'z.png' })).toBe(
      '![a](/x%20y.png) ![b](/z.png)',
    );
  });

  test('reads an address the way pasting a website writes it', () => {
    const url = 'https://example.org/a_(1).png?x=1&y=2';
    const markdown =
      'Hi [![A](https://example.org/a_\\(1\\).png?x=1\\&y=2)](https://example.org/p)';
    expect(webImagesIn(markdown).map((image) => image.url)).toEqual([url]);
    expect(rewrite(markdown, { [url]: 'a.png' })).toBe('Hi [![A](/a.png)](https://example.org/p)');
  });

  test.each([
    '<img src="https://example.org/i?a=1&amp;b=2" />',
    'text <img src="https://example.org/i?a=1&#38;b=2" /> text',
    '![a](https://example.org/i?a=1&amp;b=2)',
  ])('decodes the address of %s', (markdown) => {
    expect(webImagesIn(markdown).map(({ url }) => url)).toEqual(['https://example.org/i?a=1&b=2']);
  });

  test('replaces every use and leaves images without a file', () => {
    const other = 'https://example.org/b.png';
    expect(rewrite(`![a](${PNG})\n\n![b](${other})\n\n![a](${PNG})`)).toBe(
      `![a](/assets/a.png)\n\n![b](${other})\n\n![a](/assets/a.png)`,
    );
  });

  test('reads an address without a scheme as https', () => {
    expect(webImagesIn('![a](//example.org/a.png)')[0]?.url).toBe(PNG);
  });
});

describe('webImageFileName', () => {
  test.each([
    ['https://example.org/pics/My%20Cat.JPEG?w=3', 'My Cat.jpg'],
    ['https://example.org/', 'image.jpg'],
    ['https://example.org/%E0%A4%A.png', 'E0_A4_A.jpg'],
    ['https://example.org/..%2F..%2Fetc.png', 'etc.jpg'],
    [`https://example.org/${'x'.repeat(300)}.png`, `${'x'.repeat(80)}.jpg`],
  ])('%s', (url, name) => {
    expect(webImageFileName(url, 'jpg')).toBe(name);
  });
});
