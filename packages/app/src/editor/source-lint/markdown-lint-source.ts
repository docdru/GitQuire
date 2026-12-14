import { type Diagnostic, linter, lintGutter } from '@codemirror/lint';
import type { Extension, Text } from '@codemirror/state';
import type { LintDiagnostic, LinterConfig, LintPosition } from '@gitquire/core/markdown/lint';
import { lintDocument } from '@gitquire/core/markdown/lint';

export function createMarkdownLintExtension(config: LinterConfig, docName?: string): Extension {
  if (!config.enabled) return [];
  return [
    lintGutter(),
    linter(
      async (view) =>
        mapLintDiagnostics(
          view.state.doc,
          await lintDocument(view.state.doc.toString(), config, docName),
        ),
      {
        delay: 600,
      },
    ),
  ];
}

function offsetOf(doc: Text, position: LintPosition): number {
  const lineNumber = Math.min(Math.max(position.line + 1, 1), doc.lines);
  const line = doc.line(lineNumber);
  return Math.min(line.from + Math.max(0, position.character), line.to);
}

export function mapLintDiagnostics(doc: Text, results: LintDiagnostic[]): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const result of results) {
    const from = offsetOf(doc, result.range.start);
    const to = offsetOf(doc, result.range.end);

    diagnostics.push({
      from,
      to: Math.max(to, from),
      severity: result.severity,
      message: result.message,
      source: `${result.source}/${result.code}`,
    });
  }
  return diagnostics;
}
