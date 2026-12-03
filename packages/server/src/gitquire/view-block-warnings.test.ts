import { LintViolationWarningSchema } from '@gitquire/core';
import { describe, expect, test } from 'vitest';
import { formatAdvisoryLines } from '../mcp/tools/advisory-warnings.ts';
import { viewBlockWarnings } from './view-block-warnings.ts';

const PAGE = ['# Tasks', '', '```gitquire-view', 'view: kanban', 'group: status', '```', ''].join(
  '\n',
);

describe('viewBlockWarnings', () => {
  test('turns view problems into lint warnings with page line numbers', () => {
    const warnings = viewBlockWarnings(PAGE);
    expect(warnings).toEqual([
      expect.objectContaining({
        kind: 'lint-violation',
        source: 'gitquire-view',
        code: 'bad-value',
        severity: 'warning',
        line: 4,
        column: 1,
      }),
    ]);
    for (const warning of warnings) {
      expect(LintViolationWarningSchema.safeParse(warning).success).toBe(true);
    }
  });

  test('reaches the agent as a readable line', () => {
    const [line] = formatAdvisoryLines(viewBlockWarnings(PAGE));
    expect(line).toContain('gitquire-view/bad-value');
    expect(line).toContain('line 4');
    expect(line).toContain('`board`');
  });

  test('is empty for valid views and pages without views', () => {
    expect(viewBlockWarnings('```gitquire-view\nview: board\ngroup: status\n```\n')).toEqual([]);
    expect(viewBlockWarnings('# Notes\n')).toEqual([]);
  });

  test('caps the number of warnings', () => {
    const lines = Array.from({ length: 20 }, (_, index) => `bogus${index}: x`);
    const page = `\`\`\`gitquire-view\nview: table\n${lines.join('\n')}\n\`\`\`\n`;
    expect(viewBlockWarnings(page)).toHaveLength(10);
  });
});
