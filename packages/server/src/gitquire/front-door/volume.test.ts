import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { refuseSingleWikiVolume, startFrontDoor, unlistedHostKeys } from './start.ts';
import type { WikiRecord } from './wiki-table.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function volume(): string {
  const dir = mkdtempSync(join(tmpdir(), 'gq-volume-'));
  dirs.push(dir);
  return dir;
}

describe('one volume, one mode', () => {
  it('the front door refuses a volume with a single-wiki checkout', () => {
    const dir = volume();
    expect(() => refuseSingleWikiVolume(dir)).not.toThrow();
    mkdirSync(join(dir, '.git'));
    expect(() => refuseSingleWikiVolume(dir)).toThrow(
      /volume of the single-wiki mode \(it has \.git\).*Nothing on it was changed.*new, empty volume/,
    );
  });

  it.each(['.gitquire', '.ok', '.gitquire-moving-in', '.gitquire-moving-back'])(
    'the front door refuses a volume with %s and changes nothing on it',
    (marker) => {
      const dir = volume();
      mkdirSync(join(dir, marker));
      writeFileSync(join(dir, 'index.md'), '# Home\n');
      const before = readdirSync(dir).sort();
      expect(() => refuseSingleWikiVolume(dir)).toThrow(`it has ${marker}`);
      expect(readdirSync(dir).sort()).toEqual(before);
    },
  );

  it('takes a several-wikis volume whose top also has .gitquire or .ok, but never one with .git (O1)', () => {
    const dir = volume();
    mkdirSync(join(dir, 'server'));
    writeFileSync(join(dir, 'server', 'wikis.json'), '{"wikis":[]}');
    mkdirSync(join(dir, '.gitquire'));
    mkdirSync(join(dir, '.ok'));
    expect(() => refuseSingleWikiVolume(dir)).not.toThrow();
    mkdirSync(join(dir, '.git'));
    expect(() => refuseSingleWikiVolume(dir)).toThrow('it has .git');
  });

  it('startFrontDoor stops on a single-wiki volume before it writes anything (O2)', async () => {
    const dir = volume();
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, 'index.md'), '# Home\n');
    const before = readdirSync(dir).sort();
    const env = {
      GITQUIRE_HOSTS: 'forgejo',
      GITQUIRE_HOST_FORGEJO_URL: 'https://code.example.org',
      GITQUIRE_HOST_FORGEJO_CLIENT_ID: 'id',
      GITQUIRE_HOST_FORGEJO_CLIENT_SECRET: 'secret',
      GITQUIRE_HOST_FORGEJO_TOKEN: 'bot',
      GITQUIRE_HOST_FORGEJO_ALLOWED_OWNERS: 'team',
      GITQUIRE_SESSION_SECRET: '0123456789abcdef0123456789abcdef',
      GITQUIRE_EXTERNAL_URL: 'https://wiki.example.org',
    };
    const log = { info: () => {}, warn: () => {}, error: () => {} };
    await expect(startFrontDoor(dir, env, { log, cli: [] })).rejects.toThrow(
      /volume of the single-wiki mode/,
    );
    expect(readdirSync(dir).sort()).toEqual(before);
  });

  it('counts the wikis of a host key that GITQUIRE_HOSTS does not list, so the start can name it', () => {
    const wiki = (host: 'github' | 'forgejo', id: number, hostKey?: string): WikiRecord => ({
      host,
      id,
      owner: 'team',
      ownerId: 1,
      name: `w${id}`,
      ...(hostKey === undefined ? {} : { hostKey }),
      key: `${hostKey ?? host}-${id}`,
      state: 'on',
      formerNames: [],
      addedBy: 'a',
      addedAt: '',
    });
    const wikis = [wiki('forgejo', 1), wiki('forgejo', 2), wiki('github', 3, 'gh')];
    expect([...unlistedHostKeys(wikis, ['forgejo', 'gh'])]).toEqual([]);
    expect([...unlistedHostKeys(wikis, ['git', 'gh'])]).toEqual([['forgejo', 2]]);
  });

  it('refuses to start, before asking any host, when wikis belong to a host key GITQUIRE_HOSTS lacks', async () => {
    const dir = volume();
    mkdirSync(join(dir, 'server'));
    const wiki = {
      host: 'github',
      id: 3,
      owner: 'team',
      ownerId: 1,
      name: 'w',
      key: 'github-3',
      state: 'on',
      formerNames: [],
      addedBy: 'a',
      addedAt: '',
    };
    writeFileSync(
      join(dir, 'server', 'wikis.json'),
      JSON.stringify({ version: 1, wikis: [wiki], owners: {} }),
    );
    const env = {
      GITQUIRE_HOSTS: 'forgejo',
      GITQUIRE_HOST_FORGEJO_URL: 'https://127.0.0.1:1',
      GITQUIRE_HOST_FORGEJO_CLIENT_ID: 'id',
      GITQUIRE_HOST_FORGEJO_CLIENT_SECRET: 'secret',
      GITQUIRE_HOST_FORGEJO_TOKEN: 'bot',
      GITQUIRE_HOST_FORGEJO_ALLOWED_OWNERS: 'team',
      GITQUIRE_SESSION_SECRET: '0123456789abcdef0123456789abcdef',
      GITQUIRE_EXTERNAL_URL: 'https://wiki.example.org',
    };
    const log = { info: () => {}, warn: () => {}, error: () => {} };
    await expect(startFrontDoor(dir, env, { log, cli: [] })).rejects.toThrow(
      /host keys that GITQUIRE_HOSTS does not list: "github" \(1 wiki\)/,
    );
  });
});
