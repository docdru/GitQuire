import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createAccessGateFromEnv } from './index.ts';
import { handSecret, secretPipeEnv, startedByFrontDoor } from './internal-request.ts';

const moduleUrl = new URL('./internal-request.ts', import.meta.url).href;
const silentLog = { info: () => {}, warn: () => {}, error: () => {} };

function childSees(secret: string | undefined, how: 'pipe' | 'env' = 'pipe'): Promise<string> {
  const base: NodeJS.ProcessEnv = { ...process.env };
  delete base.GITQUIRE_INTERNAL_SECRET;
  delete base.GITQUIRE_INTERNAL_SECRET_FD;
  if (secret !== undefined && how === 'env') base.GITQUIRE_INTERNAL_SECRET = secret;
  const piped = secret !== undefined && how === 'pipe';
  const child = spawn(
    process.execPath,
    [
      '--experimental-strip-types',
      '--no-warnings',
      '--input-type=module',
      '-e',
      `const m = await import(${JSON.stringify(moduleUrl)}); console.log(JSON.stringify([m.startedByFrontDoor(), process.env.GITQUIRE_INTERNAL_SECRET_FD ?? null, process.env.GITQUIRE_INTERNAL_SECRET ?? null]));`,
    ],
    {
      env: piped ? secretPipeEnv(base) : base,
      cwd: fileURLToPath(new URL('.', import.meta.url)),
      stdio: piped ? ['ignore', 'pipe', 'inherit', 'pipe'] : ['ignore', 'pipe', 'inherit'],
    },
  );
  if (piped) handSecret(child, secret);
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    child.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.once('error', reject);
    child.once('exit', () => resolve(Buffer.concat(chunks).toString('utf8').trim()));
  });
}

describe('the front door secret (O5)', () => {
  it('is read once at start from a pipe, never from the environment', async () => {
    expect(await childSees('s'.repeat(64))).toBe('[true,null,null]');
    expect(await childSees('short')).toBe('[false,null,null]');
    expect(await childSees(undefined)).toBe('[false,null,null]');
    expect(await childSees('s'.repeat(64), 'env')).toBe(`[false,null,"${'s'.repeat(64)}"]`);
  });

  it('decides whether an editor has the front-door gate', () => {
    expect(startedByFrontDoor()).toBe(false);
    expect(createAccessGateFromEnv({}, silentLog)).toBeUndefined();
  });
});
