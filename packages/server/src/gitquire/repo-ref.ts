export interface GitHubRepoRef {
  owner: string;
  name: string;
}

export class GitHubAuthConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitHubAuthConfigError';
  }
}

const REPO_RE = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/;

export function loginSet(value: string | undefined): ReadonlySet<string> {
  const logins = (value ?? '')
    .split(/[\s,]+/)
    .map((login) => login.trim().replace(/^@/, '').toLowerCase())
    .filter((login) => login !== '');
  return new Set(logins);
}

export function parseGitHubRepo(value: string | undefined): GitHubRepoRef | undefined {
  const raw = value?.trim();
  if (raw === undefined || raw === '') return undefined;
  const match = REPO_RE.exec(raw.replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, ''));
  if (match === null) {
    throw new GitHubAuthConfigError(
      `GITQUIRE_REPO must look like owner/name or https://github.com/owner/name, got "${raw}".`,
    );
  }
  return { owner: match[1], name: match[2] };
}
