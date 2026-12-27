import type { ValidationAuditResponse } from '@gitquire/core/markdown/lint';
import { Trans } from '@lingui/react/macro';
import { AlertTriangle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { filePathToDocName, hashFromDocName, hashFromFolderPath } from '@/lib/doc-hash';

const SHOWN_MAX = 50;

interface NameProblem {
  path: string;
  folder: boolean;
  savedAs?: string;
  alike?: string;
}

function isNameProblem(value: unknown): value is NameProblem {
  return (
    value !== null &&
    typeof value === 'object' &&
    'path' in value &&
    typeof value.path === 'string' &&
    (('savedAs' in value && typeof value.savedAs === 'string') ||
      ('alike' in value && typeof value.alike === 'string'))
  );
}

async function loadNameProblems(signal: AbortSignal): Promise<NameProblem[]> {
  const res = await fetch('/api/gitquire/name-problems', { credentials: 'same-origin', signal });
  if (!res.ok) return [];
  const body: unknown = await res.json();
  if (body === null || typeof body !== 'object' || !('problems' in body)) return [];
  return Array.isArray(body.problems) ? body.problems.filter(isNameProblem) : [];
}

function lastSegment(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function NameProblemText({ problem }: { problem: NameProblem }) {
  const name = lastSegment(problem.path);
  const { savedAs, alike } = problem;
  if (alike !== undefined) {
    return (
      <Trans>
        “{name}” and “{alike}” are too alike. Some computers cannot keep both, and links can open
        the wrong one.
      </Trans>
    );
  }
  return (
    <Trans>
      “{name}” does not work on Windows or in wiki links. “{savedAs}” does.
    </Trans>
  );
}

export function useNameProblems(audit: ValidationAuditResponse | undefined): NameProblem[] {
  const [problems, setProblems] = useState<NameProblem[]>([]);
  useEffect(() => {
    if (audit === undefined) return;
    const controller = new AbortController();
    loadNameProblems(controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) setProblems(loaded);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [audit]);
  return problems;
}

export function NameProblems({ problems }: { problems: readonly NameProblem[] }) {
  if (problems.length === 0) return null;
  const hidden = problems.length - SHOWN_MAX;
  return (
    <section data-testid="problems-names" className="pb-2">
      <h3 className="px-2 py-1 text-xs font-medium text-muted-foreground">
        <Trans>File names</Trans>
      </h3>
      <ul className="flex flex-col gap-0.5">
        {problems.slice(0, SHOWN_MAX).map((problem) => (
          <li key={`${problem.path}:${problem.alike ?? ''}`}>
            <a
              href={
                problem.folder
                  ? hashFromFolderPath(problem.path)
                  : hashFromDocName(filePathToDocName(problem.path))
              }
              title={problem.path}
              className="flex items-start gap-1.5 rounded px-2 py-1.5 text-sm text-foreground transition-colors hover:bg-muted"
            >
              <AlertTriangle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-warning" />
              <span className="min-w-0 break-words">
                <NameProblemText problem={problem} />
              </span>
            </a>
          </li>
        ))}
      </ul>
      {hidden > 0 && (
        <p className="px-2 py-1 text-xs text-muted-foreground">
          <Trans>And {hidden} more</Trans>
        </p>
      )}
    </section>
  );
}
