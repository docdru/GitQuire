import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const NAME_RE = /\bGITQUIRE_[A-Z0-9_]*[A-Z0-9]\b/g;
const SOURCE_RE = /\.(?:ts|tsx|mjs|js|sh)$/;
const SKIP_DIR = new Set(['node_modules', 'dist', 'test', 'tests', '__fixtures__']);
const SKIP_FILE = /(?:\.test\.|\.test-helper\.|\.e2e\.|\.reads\.|\.d\.ts$)/;

export const INTERNAL = new Map([
  ['GITQUIRE_BRANCH', 'set by an editor for its draft processes'],
  ['GITQUIRE_DRAFT', 'set by an editor for its draft processes'],
  ['GITQUIRE_DRAFT_BASE', 'set by an editor for its draft processes'],
  ['GITQUIRE_DRAFT_TITLE', 'set by an editor for its draft processes'],
  ['GITQUIRE_STOP_DEADLINE_MS', 'set by the front door and editors for the processes they start'],
  ['GITQUIRE_INTERNAL_SECRET', 'set by the front door for the processes it starts'],
  ['GITQUIRE_DOOR_TOKEN_SOCKET', 'set by the front door for the processes it starts'],
  ['GITQUIRE_PERSON_SOCKET', 'set by the front door for the processes it starts'],
  ['GITQUIRE_SOCKET', 'set by the front door and editors for the processes they start'],
  ['GITQUIRE_REPO', 'set by the front door for each editor'],
  ['GITQUIRE_REPO_ID', 'set by the front door for each editor'],
  ['GITQUIRE_WIKI_NAME', 'set by the front door for each editor'],
  ['GITQUIRE_HOST', 'set by the front door for each editor'],
  ['GITQUIRE_HOST_URL', 'set by the front door for each editor'],
  ['GITQUIRE_HOST_API_URL', 'set by the front door for each editor'],
  ['GITQUIRE_HOST_KEY', 'set by the front door for each editor'],
  ['GITQUIRE_HOST_LABEL', 'set by the front door for each editor'],
  ['GITQUIRE_GITHUB_WEB_URL', 'set by the front door for each editor'],
  ['GITQUIRE_GITHUB_API_URL', 'set by the front door for each editor'],
  ['GITQUIRE_ADMINS', 'set by the front door for each editor'],
  ['GITQUIRE_COMMIT_EMAIL_FORMAT', 'set by the front door for each editor'],
  ['GITQUIRE_GH_TOKEN', 'set by GitQuire for its own git credential helper'],
  ['GITQUIRE_GH_TOKEN_HOST', 'set by GitQuire for its own git credential helper'],
  ['GITQUIRE_GH_TOKEN_LOGIN', 'set by GitQuire for its own git credential helper'],
  ['GITQUIRE_LOCK_KIND', 'set by GitQuire for servers it starts itself'],
  ['GITQUIRE_STARTUP_TRACEPARENT', 'set by GitQuire for servers it starts itself'],
  ['GITQUIRE_CHANNEL', 'release channel baked into the build'],
  ['GITQUIRE_CONSOLE_LEVEL', 'set by the CLI from --verbose and --quiet'],
  ['GITQUIRE_IDLE_SHUTDOWN', 'not used in the image: the front door puts idle wikis to sleep'],
  ['GITQUIRE_PORT', 'named only to say it is not read; the port is PORT'],
  ['GITQUIRE_MCP_AUTOSTART', 'named only in the message about a removed setting'],
  ['GITQUIRE_DESTROY_STEP_TIMEOUT_MS', 'developer diagnostics'],
  ['GITQUIRE_BOOT_RENAME_GC_RETRY_INTERVAL_MS', 'developer diagnostics'],
  ['GITQUIRE_RETHROW_BRIDGE_LOSS', 'developer diagnostics'],
  ['GITQUIRE_DISABLE_LOCAL_SINK', 'developer diagnostics'],
  ['GITQUIRE_E2E_COVERAGE_DIR', 'build of the coverage bundle for browser tests'],
  ['GITQUIRE_EMBEDDINGS_BASE_URL', 'the search-by-meaning evaluation script, not the server'],
  ['GITQUIRE_EMBEDDINGS_DIMENSIONS', 'the search-by-meaning evaluation script, not the server'],
]);

export const NOT_ENVIRONMENT = new Set(['GITQUIRE_COMMENTS_NODE', 'GITQUIRE_COMMENT_MARK_NODE']);

const REFUSED_SETTINGS_FILE = 'packages/server/src/gitquire/front-door/old-settings.ts';

export const DIAGNOSTIC_PREFIXES = [
  'GITQUIRE_BRIDGE_',
  'GITQUIRE_SHADOW_',
  'GITQUIRE_PERF_',
  'GITQUIRE_TELEMETRY_',
  'GITQUIRE_DEBUG_',
];

function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIR.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (SOURCE_RE.test(name) && !SKIP_FILE.test(name)) out.push(path);
  }
  return out;
}

export function sourceFiles() {
  const files = [];
  for (const pkg of readdirSync(join(root, 'packages'))) {
    const src = join(root, 'packages', pkg, 'src');
    try {
      if (statSync(src).isDirectory()) walk(src, files);
    } catch {}
  }
  walk(join(root, 'docker'), files);
  files.push(join(root, 'Dockerfile'));
  return files;
}

export function namesIn(text) {
  return new Set(text.match(NAME_RE) ?? []);
}

export function undocumented(files, deployText) {
  const documented = namesIn(deployText);
  for (const name of namesIn(readFileSync(join(root, REFUSED_SETTINGS_FILE), 'utf8'))) {
    documented.add(name);
  }
  const missing = new Map();
  for (const file of files) {
    for (const name of namesIn(readFileSync(file, 'utf8'))) {
      if (name.startsWith('GITQUIRE_TEST_')) continue;
      if (documented.has(name) || INTERNAL.has(name) || NOT_ENVIRONMENT.has(name)) continue;
      if (DIAGNOSTIC_PREFIXES.some((prefix) => name.startsWith(prefix))) continue;
      if (!missing.has(name)) missing.set(name, relative(root, file));
    }
  }
  return missing;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const missing = undocumented(sourceFiles(), readFileSync(join(root, 'DEPLOY.md'), 'utf8'));
  if (missing.size === 0) {
    console.log(
      'Every GITQUIRE_ variable the code reads is documented in DEPLOY.md or listed as internal.',
    );
  } else {
    console.error(
      `These variables are read by the code but neither documented in DEPLOY.md nor listed as internal in scripts/check-env-docs.mjs (C5):\n${[...missing].map(([name, file]) => `  ${name} (${file})`).join('\n')}`,
    );
    process.exit(1);
  }
}
