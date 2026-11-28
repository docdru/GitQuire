import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createAccessGateFromEnv } from './index.ts';
import { startedByFrontDoor } from './internal-request.ts';

const moduleUrl = new URL('./internal-request.ts', import.meta.url).href;
const silentLog = { info: () => {}, warn: () => {}, error: () => {} };

function childSees(secret: string | undefined): string {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.GITQUIRE_INTERNAL_SECRET;
  if (secret !== undefined) env.GITQUIRE_INTERNAL_SECRET = secret;
  return execFileSync(
    process.execPath,
    [
      '--experimental-strip-types',
      '--no-warnings',
      '--input-type=module',
      '-e',
      `const m = await import(${JSON.stringify(moduleUrl)}); console.log(JSON.stringify([m.startedByFrontDoor(), process.env.GITQUIRE_INTERNAL_SECRET ?? null]));`,
    ],
    { env, encoding: 'utf8', cwd: fileURLToPath(new URL('.', import.meta.url)) },
  ).trim();
}

describe('the front door secret (O5)', () => {
  it('is kept once at start and removed from the environment', () => {
    expect(childSees('s'.repeat(64))).toBe('[true,null]');
    expect(childSees('short')).toBe('[false,null]');
    expect(childSees(undefined)).toBe('[false,null]');
  });

  it('decides whether an editor has the front-door gate', () => {
    expect(startedByFrontDoor()).toBe(false);
    expect(createAccessGateFromEnv({}, silentLog)).toBeUndefined();
  });
});
