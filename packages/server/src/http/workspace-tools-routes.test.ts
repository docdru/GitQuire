import { describe, expect, test } from 'vitest';
import type { SearchService } from '../services/search.ts';
import { createWorkspaceToolsRoutes } from './workspace-tools-routes.ts';

function buildGroup() {
  return createWorkspaceToolsRoutes({
    homeDirOverride: '/nonexistent-home',
    savedThemeLockTimeoutMs: undefined,
    searchService: {} as SearchService,
    getGeneratedIndexSettingsStatus: undefined,
    setGeneratedIndexEnabled: undefined,
  });
}

describe('createWorkspaceToolsRoutes table', () => {
  test('registers exactly the four workspace-tool paths', () => {
    expect([...buildGroup().paths].sort()).toEqual(
      [
        '/api/search',
        '/api/saved-themes',
        '/api/saved-theme',
        '/api/generated-index/settings',
      ].sort(),
    );
  });

  test('legacy MUTATING_ROUTES members are mutating on every verb; the reads are not', () => {
    const { table } = buildGroup();
    for (const path of ['/api/saved-theme', '/api/generated-index/settings']) {
      expect(table.isMutating(path), path).toBe(true);
    }
    for (const path of ['/api/search', '/api/saved-themes']) {
      expect(table.isMutating(path), path).toBe(false);
    }
  });
});
