import { DEFAULT_LINTER_CONFIG } from '@gitquire/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createEmptyFrontmatterSchema,
  deleteFrontmatterSchema,
  removeFrontmatterSchemaField,
  renameFrontmatterSchemaField,
  subscribeToLintConfigChanged,
  writeFrontmatterSchemaField,
} from './lint-config-client.ts';

type FetchFn = typeof globalThis.fetch;

let originalFetch: FetchFn;

function stubFetch(fn: FetchFn): void {
  globalThis.fetch = fn;
}

beforeEach(() => {
  originalFetch = globalThis.fetch;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.unstubAllGlobals();
});

const CONFIG_RESPONSE = {
  effective: DEFAULT_LINTER_CONFIG,
  configProblems: [],
};

describe('frontmatter schema writes', () => {
  it('serializes every operation and emits the local event only for successful create and delete', async () => {
    const calls: Array<{ input: string | URL | Request; init?: RequestInit }> = [];
    stubFetch(async (input, init) => {
      calls.push({ input, init });
      return new Response(JSON.stringify(CONFIG_RESPONSE), { status: 200 });
    });
    vi.stubGlobal('window', new EventTarget());
    let eventCount = 0;
    const unsubscribe = subscribeToLintConfigChanged(() => {
      eventCount += 1;
    });
    try {
      await expect(
        createEmptyFrontmatterSchema('.gitquire/schemas/doc.schema.json'),
      ).resolves.toEqual({
        ok: true,
        response: CONFIG_RESPONSE,
      });
      await expect(
        writeFrontmatterSchemaField(
          '.gitquire/schemas/doc.schema.json',
          'name',
          { type: 'string', required: true },
          ['items', { items: true }],
        ),
      ).resolves.toEqual({ ok: true, response: CONFIG_RESPONSE });
      await expect(
        removeFrontmatterSchemaField('.gitquire/schemas/doc.schema.json', 'name', ['items']),
      ).resolves.toEqual({ ok: true, response: CONFIG_RESPONSE });
      await expect(
        renameFrontmatterSchemaField('.gitquire/schemas/doc.schema.json', 'name', 'title'),
      ).resolves.toEqual({ ok: true, response: CONFIG_RESPONSE });
      await expect(deleteFrontmatterSchema('.gitquire/schemas/doc.schema.json')).resolves.toEqual({
        ok: true,
        response: CONFIG_RESPONSE,
      });

      expect(eventCount).toBe(2);
      expect(calls.map((call) => call.input)).toEqual(
        Array.from({ length: 5 }, () => '/api/lint/frontmatter-schema'),
      );
      expect(calls.map((call) => call.init?.method)).toEqual(
        Array.from({ length: 5 }, () => 'POST'),
      );
      expect(calls.map((call) => JSON.parse(String(call.init?.body)))).toEqual([
        { file: '.gitquire/schemas/doc.schema.json' },
        {
          file: '.gitquire/schemas/doc.schema.json',
          field: 'name',
          constraint: { type: 'string', required: true },
          parentPath: ['items', { items: true }],
        },
        {
          file: '.gitquire/schemas/doc.schema.json',
          field: 'name',
          removeField: true,
          parentPath: ['items'],
        },
        { file: '.gitquire/schemas/doc.schema.json', field: 'name', renameTo: 'title' },
        { file: '.gitquire/schemas/doc.schema.json', delete: true },
      ]);
    } finally {
      unsubscribe();
    }
  });

  it('does not emit a local event when create or delete fails', async () => {
    stubFetch(
      async () =>
        new Response(JSON.stringify({ title: 'Schema cannot be rewritten.' }), { status: 409 }),
    );
    vi.stubGlobal('window', new EventTarget());
    let eventCount = 0;
    const unsubscribe = subscribeToLintConfigChanged(() => {
      eventCount += 1;
    });
    try {
      await expect(
        createEmptyFrontmatterSchema('.gitquire/schemas/doc.schema.json'),
      ).resolves.toEqual({
        ok: false,
        errorDetail: 'Schema cannot be rewritten.',
      });
      await expect(deleteFrontmatterSchema('.gitquire/schemas/doc.schema.json')).resolves.toEqual({
        ok: false,
        errorDetail: 'Schema cannot be rewritten.',
      });
      expect(eventCount).toBe(0);
    } finally {
      unsubscribe();
    }
  });

  it.each([
    ['malformed JSON', new Response('{', { status: 200 })],
    ['a schema-invalid body', new Response(JSON.stringify({ unexpected: true }), { status: 200 })],
  ])('rejects a successful response with %s', async (_label, response) => {
    stubFetch(async () => response.clone());
    await expect(
      createEmptyFrontmatterSchema('.gitquire/schemas/doc.schema.json'),
    ).resolves.toEqual({
      ok: false,
      errorDetail: null,
    });
  });

  it('returns a title-less failure when the request does not reach the server', async () => {
    stubFetch(async () => {
      throw new TypeError('fetch failed');
    });
    await expect(
      createEmptyFrontmatterSchema('.gitquire/schemas/doc.schema.json'),
    ).resolves.toEqual({
      ok: false,
      errorDetail: null,
    });
  });
});
