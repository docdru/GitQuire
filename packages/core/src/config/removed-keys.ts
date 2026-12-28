import type { Document } from 'yaml';
import { currentCliCommandName } from '../constants/product.ts';
import type { ConfigIssueSource, RemovedKeyDiagnostic } from './errors.ts';
import { locateIssue } from './source-locator.ts';

export interface RemovedKey {
  path: string[];
  readonly redirect: string;
}

const migrateHint = (): string =>
  `Run \`${currentCliCommandName()} config migrate\` to strip the obsolete key automatically, or remove it by hand.`;

const SESSION_TREE_VIEW =
  'The file tree shows pages and folders; other files, hidden files and .gitquire folders are switched on in the sidebar and stay on until the page is reloaded.';

export const REMOVED_KEYS: readonly RemovedKey[] = [
  {
    path: ['agents'],
    get redirect() {
      return [
        'agents.* has been removed with the in-app agents it configured.',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['terminal'],
    get redirect() {
      return [
        'terminal.* has been removed with the in-app terminal it configured.',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['skills'],
    get redirect() {
      return [
        'skills.* has been removed with the skills features it configured.',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['telemetry', 'skillInstallReports'],
    get redirect() {
      return [
        'telemetry.skillInstallReports has been removed with the skills features it configured.',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['appearance', 'sidebar', 'showSkillsSection'],
    get redirect() {
      return [
        'appearance.sidebar.showSkillsSection has been removed with the skills features it configured.',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['appearance', 'sidebar', 'showSkillGroups'],
    get redirect() {
      return [
        'appearance.sidebar.showSkillGroups has been removed with the skills features it configured.',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['appearance', 'sidebar', 'pinnedProjectSkills'],
    get redirect() {
      return [
        'appearance.sidebar.pinnedProjectSkills has been removed with the skills features it configured.',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['appearance', 'sidebar', 'pinnedGlobalSkills'],
    get redirect() {
      return [
        'appearance.sidebar.pinnedGlobalSkills has been removed with the skills features it configured.',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['contentRules', 'okf', 'enabled'],
    get redirect() {
      return [
        'contentRules.okf.enabled has been removed with the OKF plugin it configured.',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['contentRules', 'okf', 'rules'],
    get redirect() {
      return [
        'contentRules.okf.rules has been removed with the OKF plugin it configured.',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['contentRules', 'okf', 'generate'],
    get redirect() {
      return [
        'contentRules.okf.generate has been removed with the generated index pages it configured.',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['bridge', 'backgroundThrottle'],
    get redirect() {
      return [
        'bridge.backgroundThrottle has been removed with the desktop app it configured.',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['content', 'include'],
    get redirect() {
      return [
        'content.include has been removed.',
        'For subdirectory scoping, set content.dir in .gitquire/config.yml instead.',
        'For pattern-based filtering, use .okignore (gitignore syntax — exclude-only; do not copy include patterns directly).',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['content', 'exclude'],
    get redirect() {
      return [
        'Move these patterns to .okignore at the project root (gitignore syntax, 1:1 migration).',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['folders'],
    get redirect() {
      return [
        'folders is no longer a top-level config field.',
        "A folder's own frontmatter (open-shape, like a doc's) lives in nested `<folder>/.gitquire/frontmatter.yml`; new-doc starting properties come from templates in `<folder>/.gitquire/templates/`.",
        'Edit via the folder overview in the editor sidebar, or `edit({ folder: { path, frontmatter } })` via the MCP.',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['appearance', 'editorModeDefault'],
    get redirect() {
      return [
        'appearance.editorModeDefault was removed and is never read — new docs always open in WYSIWYG; toggle mode via the editor mode button.',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['upload', 'maxBytes'],
    get redirect() {
      return [
        'streaming uploads have no user-facing cap; the value is hardcoded in @gitquire/core.',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['github', 'oauthAppClientId'],
    get redirect() {
      return [
        'Use the OPEN_KNOWLEDGE_GITHUB_CLIENT_ID environment variable instead.',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['server', 'host'],
    get redirect() {
      return [
        'Use server.bind in .gitquire/config.yml instead — a list of bind addresses, e.g. [127.0.0.1]; a non-loopback bind additionally requires server.allowExternal.',
        'The --bind CLI flag and HOST environment variable also remain available.',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['remote', 'url'],
    get redirect() {
      return [
        'remote.url has been removed. Use server.externalUrl in .gitquire/config.yml instead (the public origin your tunnel serves).',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['remote', 'port'],
    get redirect() {
      return [
        'remote.port has been removed. Use server.port in .gitquire/config.yml instead.',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['server', 'publicUrl'],
    get redirect() {
      return [
        'server.publicUrl has been removed. Use server.externalUrl in .gitquire/config.yml instead (the same key under its current name).',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['server', 'openOnAgentEdit'],
    get redirect() {
      return ['This behavior was removed; the value is hardcoded.', migrateHint()].join(' ');
    },
  },
  {
    path: ['mcp', 'autoStart'],
    get redirect() {
      return ['To disable MCP auto-start, set GITQUIRE_MCP_AUTOSTART=0.', migrateHint()].join(' ');
    },
  },
  {
    path: ['mcp', 'tools', 'read_document', 'historyDepth'],
    get redirect() {
      return ['This value is hardcoded in @gitquire/core.', migrateHint()].join(' ');
    },
  },
  {
    path: ['mcp', 'tools', 'grep', 'maxResults'],
    get redirect() {
      return ['This value is hardcoded in @gitquire/core.', migrateHint()].join(' ');
    },
  },
  {
    path: ['mcp', 'tools', 'search', 'maxResults'],
    get redirect() {
      return [
        'The search result cap is hardcoded in @gitquire/core; this config key was removed.',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['preview', 'baseUrl'],
    get redirect() {
      return [
        `preview URLs now resolve only to the running server — start one with \`${currentCliCommandName()} start\`.`,
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['preview', 'scriptSrc'],
    get redirect() {
      return [
        'preview.scriptSrc has been removed.',
        'The code-block preview iframe now runs a fixed open network policy (it is no longer configurable).',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['appearance', 'sidebar', 'showAllFiles'],
    get redirect() {
      return [
        'appearance.sidebar.showAllFiles has been removed.',
        SESSION_TREE_VIEW,
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['appearance', 'sidebar', 'showHiddenFiles'],
    get redirect() {
      return [
        'appearance.sidebar.showHiddenFiles has been removed.',
        SESSION_TREE_VIEW,
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['appearance', 'sidebar', 'showOnlyMarkdownFiles'],
    get redirect() {
      return [
        'appearance.sidebar.showOnlyMarkdownFiles has been removed.',
        SESSION_TREE_VIEW,
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['appearance', 'sidebar', 'showOkFolders'],
    get redirect() {
      return [
        'appearance.sidebar.showOkFolders has been removed.',
        SESSION_TREE_VIEW,
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['server', 'openBrowser'],
    get redirect() {
      return [
        'server.openBrowser has been removed: GitQuire runs in a container and never opens a browser.',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['contentRules', 'markdownlint'],
    get redirect() {
      return [
        'contentRules.markdownlint has been removed with the markdownlint body checks.',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['linkPreviews'],
    get redirect() {
      return [
        'linkPreviews.* has been removed with the external link previews and GitHub reference cards it configured.',
        migrateHint(),
      ].join(' ');
    },
  },
  {
    path: ['search', 'semantic'],
    get redirect() {
      return [
        'search.semantic has been removed with search by meaning; search uses full-text ranking only.',
        migrateHint(),
      ].join(' ');
    },
  },
];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasLeaf(value: unknown, path: readonly string[]): boolean {
  let cursor: unknown = value;
  for (let i = 0; i < path.length - 1; i++) {
    if (!isPlainObject(cursor)) return false;
    cursor = cursor[path[i] as string];
  }
  if (!isPlainObject(cursor)) return false;
  return (path[path.length - 1] as string) in cursor;
}

export interface DetectRemovedKeysInput {
  value: unknown;
  file?: string | null;
  source?: string | null;
  doc?: Document | null;
}

export function detectRemovedKeys(input: DetectRemovedKeysInput): RemovedKeyDiagnostic[] {
  const { value, file, source, doc } = input;
  if (!isPlainObject(value)) return [];
  const diagnostics: RemovedKeyDiagnostic[] = [];
  for (const entry of REMOVED_KEYS) {
    if (!hasLeaf(value, entry.path)) continue;
    let located: ConfigIssueSource | undefined;
    if (doc != null && source != null && file != null) {
      located = locateIssue({ file, source, doc, path: entry.path });
    }
    diagnostics.push({
      code: 'REMOVED_KEY',
      path: entry.path,
      redirect: entry.redirect,
      ...(located !== undefined ? { source: located } : {}),
    });
  }
  return diagnostics;
}

function removePath(
  obj: Record<string, unknown>,
  path: readonly string[],
): Record<string, unknown> {
  const [head, ...rest] = path;
  if (head === undefined) return obj;
  const clone: Record<string, unknown> = { ...obj };
  if (rest.length === 0) {
    delete clone[head];
    return clone;
  }
  const child = clone[head];
  if (isPlainObject(child)) {
    clone[head] = removePath(child, rest);
  }
  return clone;
}

export function stripRemovedKeys(value: Record<string, unknown>): Record<string, unknown>;
export function stripRemovedKeys(value: unknown): unknown;
export function stripRemovedKeys(value: unknown): unknown {
  if (!isPlainObject(value)) return value;
  let result: Record<string, unknown> = value;
  for (const entry of REMOVED_KEYS) {
    if (!hasLeaf(result, entry.path)) continue;
    result = removePath(result, entry.path);
  }
  return result;
}
