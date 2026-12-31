import {
  CONFIG_DOC_NAME_OKIGNORE,
  CONFIG_DOC_NAME_PROJECT,
  CONFIG_DOC_NAME_PROJECT_LOCAL,
  CONFIG_DOC_NAME_USER,
} from '@gitquire/core';
import { afterEach, describe, expect, test } from 'vitest';
import {
  applySettingsAccess,
  isServerOnlySettingsDoc,
  setAdminResolver,
} from './settings-admin.ts';

afterEach(() => setAdminResolver(undefined));

function authPayload(documentName: string, cookie: string) {
  return {
    documentName,
    context: {} as Record<string, unknown>,
    requestHeaders: { cookie },
    connectionConfig: { readOnly: false },
  };
}

function useAdmins(...cookies: string[]) {
  setAdminResolver((req) => cookies.includes(String(req.headers.cookie)));
}

describe('applySettingsAccess', () => {
  test('leaves everything writable without sign-in', () => {
    const payload = authPayload(CONFIG_DOC_NAME_PROJECT, 'anyone');
    applySettingsAccess(payload);
    expect(payload.connectionConfig.readOnly).toBe(false);
  });

  test('makes shared settings read-only for members', () => {
    useAdmins('admin');
    for (const doc of [
      CONFIG_DOC_NAME_PROJECT,
      CONFIG_DOC_NAME_PROJECT_LOCAL,
      CONFIG_DOC_NAME_OKIGNORE,
    ]) {
      const member = authPayload(doc, 'member');
      applySettingsAccess(member);
      expect(member.connectionConfig.readOnly).toBe(true);
      const admin = authPayload(doc, 'admin');
      applySettingsAccess(admin);
      expect(admin.connectionConfig.readOnly).toBe(false);
    }
  });

  test('ignores page documents', () => {
    useAdmins();
    const payload = authPayload('notes/plan', 'member');
    applySettingsAccess(payload);
    expect(payload.connectionConfig.readOnly).toBe(false);
    expect(payload.context).toEqual({});
  });
});

describe('isServerOnlySettingsDoc', () => {
  test('closes the user settings document to everyone once people sign in', () => {
    expect(isServerOnlySettingsDoc(CONFIG_DOC_NAME_USER)).toBe(false);
    useAdmins('admin');
    expect(isServerOnlySettingsDoc(CONFIG_DOC_NAME_USER)).toBe(true);
    expect(isServerOnlySettingsDoc(CONFIG_DOC_NAME_PROJECT)).toBe(false);
    expect(isServerOnlySettingsDoc('notes/plan')).toBe(false);
  });
});
