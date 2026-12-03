import type { LintViolationWarning } from '@gitquire/core';
import { viewBlockProblemsInMarkdown } from '@gitquire/core/gitquire/view-block';
import { VIEW_PROBLEM_SOURCE } from './authoring-guide.ts';

const MAX_VIEW_WARNINGS = 10;

export function viewBlockWarnings(source: string): LintViolationWarning[] {
  return viewBlockProblemsInMarkdown(source)
    .slice(0, MAX_VIEW_WARNINGS)
    .map(
      (problem): LintViolationWarning => ({
        kind: 'lint-violation',
        source: VIEW_PROBLEM_SOURCE,
        code: problem.code,
        message: problem.message,
        severity: 'warning',
        line: problem.line,
        column: 1,
      }),
    );
}
