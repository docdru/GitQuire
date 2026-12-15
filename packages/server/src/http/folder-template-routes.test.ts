import type { Hocuspocus } from '@hocuspocus/server';
import { describe, expect, test } from 'vitest';
import type { AgentSessionManager } from '../agent-sessions.ts';
import { loggerFactory } from '../logger.ts';
import { createFolderTemplateRoutes } from './folder-template-routes.ts';

function buildGroup() {
  return createFolderTemplateRoutes({
    contentDir: '/nonexistent-content',
    projectDir: undefined,
    log: loggerFactory.getLogger('test'),
    hocuspocus: {} as Hocuspocus,
    sessionManager: {} as AgentSessionManager,
    getPrincipal: undefined,
    signalChannel: undefined,
    getSyncEngine: undefined,
    recentlyRemovedDocs: undefined,
    isSafeDocName: () => false,
    resolveAlias: (docName) => docName,
    resolveContentEntryPath: () => '/nonexistent-content/none',
    validateFolderRel: () => null,
    extractAgentIdentity: () => ({
      agentId: 'test',
      agentName: 'test',
      colorSeed: 'test',
      clientName: undefined,
    }),
    extractActorIdentityFromQuery: () => ({ kind: 'invalid-summary' as const }),
    okArtifactKey: () => '',
    attributeOkArtifactWrite: () => {},
    scheduleOkArtifactFlush: () => {},
    flushDiskAndDetectOutcome: () => Promise.resolve(null),
    markAgentWriteStore: () => {},
    respondPersistenceFailure: () => {},
    respondStaleExternalWrite: () => {},
    registerWrittenDocInFileIndex: () => {},
    captureAndCloseDocuments: () => Promise.resolve(new Map()),
    renameTrackedPathInGit: () => Promise.resolve(false),
    renamePathOnDisk: () => {},
    splitContentPath: (path) => ({ parent: '', basename: path }),
    mutateFileIndex: undefined,
  });
}

describe('createFolderTemplateRoutes table', () => {
  test('registers exactly the five folder-template paths', () => {
    expect([...buildGroup().paths].sort()).toEqual(
      [
        '/api/folder-config',
        '/api/folder-icons',
        '/api/template',
        '/api/template/import',
        '/api/templates',
      ].sort(),
    );
  });

  test('every path reproduces its legacy MUTATING_ROUTES membership (all three mutating)', () => {
    const { table } = buildGroup();
    for (const path of ['/api/folder-config', '/api/template', '/api/template/import']) {
      expect(table.isMutating(path), path).toBe(true);
    }
  });
});
