import {
  ACTION_GROUPINGS,
  VIEW_BLOCK_KEYS,
  VIEW_KINDS,
  viewBlockProblemsInMarkdown,
} from '@gitquire/core/gitquire/view-block';
import { describe, expect, test } from 'vitest';
import { agentsSection } from './agents-file.ts';
import {
  agentsFileSections,
  authoringSummary,
  PAGE_FEATURE_FORMS,
  VIEW_SETTINGS,
} from './authoring-guide.ts';
import { systemPrompt } from './chat/agent.ts';

const USER = { id: 7, login: 'alice', name: 'Alice', avatarUrl: '' };

function form(id: string) {
  const found = PAGE_FEATURE_FORMS.find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`no form ${id}`);
  return found;
}

describe('authoring guide', () => {
  test('the view guidance covers every setting and kind the parser knows', () => {
    expect(VIEW_SETTINGS.map(([key]) => key)).toEqual([...VIEW_BLOCK_KEYS]);
    const guidance = form('View').guidance;
    for (const key of VIEW_BLOCK_KEYS) expect(guidance).toContain(`\`${key}:\``);
    for (const kind of VIEW_KINDS) expect(guidance).toContain(`\`${kind}\``);
    for (const grouping of ACTION_GROUPINGS) expect(guidance).toContain(`\`${grouping}\``);
  });

  test('the view example is a valid view', () => {
    expect(form('View').example).toContain('```gitquire-view');
    expect(viewBlockProblemsInMarkdown(form('View').example)).toEqual([]);
  });

  test('the mirror entry shows both tags', () => {
    const mirror = form('Mirror');
    expect(mirror.example).toContain('<MirrorSource name="pricing-plans">');
    expect(mirror.example).toContain('<Mirror src="sales/pricing" name="pricing-plans" />');
    expect(mirror.authoring).toBe('jsx');
  });

  test('the summary names every feature in one line each and points to palette', () => {
    const summary = authoringSummary();
    for (const entry of PAGE_FEATURE_FORMS) expect(summary).toContain(entry.summary);
    expect(summary).toContain('`palette`');
  });

  test('the chat prompt teaches views and mirrors', () => {
    const prompt = systemPrompt({ user: USER, wikiName: 'acme/wiki', today: '2026-12-02' });
    expect(prompt).toContain(authoringSummary());
    expect(prompt).toContain('```gitquire-view');
    expect(prompt).toContain('<Mirror src=');
  });

  test('AGENTS.md explains views, properties and mirrors instead of only forbidding them', () => {
    expect(agentsSection('slug')).toContain(agentsFileSections());
    expect(agentsSection('slug')).toContain('## View');
    expect(agentsSection('slug')).toContain('## Mirror');
    expect(agentsSection('slug')).toContain('````markdown\n# Open tasks\n\n```gitquire-view');
    expect(agentsSection('slug')).not.toContain('blocks unchanged; they are saved views, not text');
  });
});
