import { useLingui } from '@lingui/react/macro';
import { useEffect, useState } from 'react';

interface LargeFile {
  path: string;
  bytes: number;
}

interface RepositorySize {
  bytes: number;
  largest: LargeFile[];
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

function isRepositorySize(value: unknown): value is RepositorySize {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { bytes?: unknown; largest?: unknown };
  return typeof candidate.bytes === 'number' && Array.isArray(candidate.largest);
}

export function RepositorySizeSetting({ fetchImpl = fetch }: { fetchImpl?: typeof fetch } = {}) {
  const { t } = useLingui();
  const [size, setSize] = useState<RepositorySize | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let stale = false;
    fetchImpl('/api/gitquire/repository/size', { credentials: 'same-origin' })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((value: unknown) => {
        if (stale) return;
        if (isRepositorySize(value)) setSize(value);
        else setFailed(true);
      })
      .catch(() => {
        if (!stale) setFailed(true);
      });
    return () => {
      stale = true;
    };
  }, [fetchImpl]);

  return (
    <div className="space-y-2 border-t pt-4 text-sm" data-testid="repository-size">
      <h3 className="font-medium">{t`Repository size`}</h3>
      {failed ? (
        <p className="text-muted-foreground">{t`The repository's size could not be read.`}</p>
      ) : size === null ? (
        <p className="text-muted-foreground">{t`Reading the repository's size…`}</p>
      ) : (
        <>
          <p className="text-muted-foreground">
            {t`The repository takes ${formatBytes(size.bytes)} on the server, with its history. Every version of a file stays in the history.`}
          </p>
          {size.largest.length > 0 && (
            <table className="w-full text-start" data-testid="repository-largest-files">
              <caption className="sr-only">{t`Largest files`}</caption>
              <thead>
                <tr className="text-muted-foreground">
                  <th className="py-1 font-normal">{t`Largest files`}</th>
                  <th className="py-1 text-end font-normal">{t`Size`}</th>
                </tr>
              </thead>
              <tbody>
                {size.largest.map((file) => (
                  <tr key={file.path}>
                    <td className="max-w-0 truncate py-0.5 font-mono text-xs" title={file.path}>
                      {file.path}
                    </td>
                    <td className="whitespace-nowrap py-0.5 ps-4 text-end tabular-nums">
                      {formatBytes(file.bytes)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </div>
  );
}
