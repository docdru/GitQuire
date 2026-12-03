import { renderToString } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { Toggle } from './Toggle.tsx';

describe('Toggle — rendered markup', () => {
  test('renders a chevron <svg> as a child of <summary>', () => {
    const html = renderToString(<Toggle title="Hello">body</Toggle>);
    expect(html).toContain('toggle-chevron');
    expect(html).toMatch(/<summary[^>]*>[^<]*<svg[^>]*toggle-chevron/);
  });

  test('chevron renders before the title group', () => {
    const html = renderToString(<Toggle title="Hello">body</Toggle>);
    const chevronIdx = html.indexOf('toggle-chevron');
    const titleGroupIdx = html.indexOf('toggle-title-group');
    expect(chevronIdx).toBeGreaterThan(-1);
    expect(titleGroupIdx).toBeGreaterThan(-1);
    expect(chevronIdx).toBeLessThan(titleGroupIdx);
  });

  test('chevron coexists with the icon override (both before title)', () => {
    const html = renderToString(
      <Toggle title="Hello" icon="lucide:ChevronRight">
        body
      </Toggle>,
    );
    expect(html).toContain('toggle-chevron');
    expect(html).toMatch(/class="[^"]*\btoggle-icon\b/);
    const chevronIdx = html.indexOf('toggle-chevron');
    const iconClassMatch = html.match(/class="[^"]*\btoggle-icon\b/);
    expect(iconClassMatch).not.toBeNull();
    const iconClassIdx = iconClassMatch ? (iconClassMatch.index ?? -1) : -1;
    const titleIdx = html.indexOf('toggle-title-group');
    expect(chevronIdx).toBeLessThan(iconClassIdx);
    expect(iconClassIdx).toBeLessThan(titleIdx);
  });

  test('defaultOpen=true renders the open attribute on <details>', () => {
    const html = renderToString(
      <Toggle title="Hello" defaultOpen>
        body
      </Toggle>,
    );
    expect(html).toMatch(/<details[^>]+open[\s=>]/);
  });

  test('defaultOpen omitted does NOT render the open attribute', () => {
    const html = renderToString(<Toggle title="Hello">body</Toggle>);
    expect(html).not.toMatch(/<details[^>]+open[\s=>]/);
  });
});
