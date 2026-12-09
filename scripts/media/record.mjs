import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildSeedRepos, readSeedConfig } from './lib/seed.mjs';
import { authorityIn, makeAuthority, startDoor, startFake, stopAll } from './lib/servers.mjs';
import { signIn, waitForWiki } from './lib/sign-in.mjs';
import { createStudio } from './lib/studio.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const sceneDir = join(here, 'scenes');
const available = readdirSync(sceneDir)
  .filter((name) => name.endsWith('.mjs'))
  .map((name) => name.slice(0, -4))
  .sort();

const { values } = parseArgs({
  options: {
    scenes: { type: 'string', default: 'smoke' },
    size: { type: 'string', default: '1920x1080' },
    out: { type: 'string', default: join(here, 'out') },
    theme: { type: 'string', default: 'light' },
    'fake-port': { type: 'string', default: '3443' },
    'door-port': { type: 'string', default: '8090' },
    work: { type: 'string' },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  console.log(`node scripts/media/record.mjs [--scenes ${available.join(',')}|all] [--size 1920x1080|1280x720]
  [--out dir] [--theme light|dark] [--fake-port 3443] [--door-port 8090] [--work dir]
Environment: MEDIA_PLAYWRIGHT_DIR (folder with node_modules/playwright), MEDIA_CHROME (browser binary),
MEDIA_CLI (built cli.mjs), MEDIA_DOOR_IMAGE (run the front door from this Docker image instead).`);
  process.exit(0);
}

const sizeMatch = /^(\d+)x(\d+)$/.exec(values.size);
if (sizeMatch === null) throw new Error(`--size must look like 1920x1080, not ${values.size}`);
const size = { width: Number(sizeMatch[1]), height: Number(sizeMatch[2]) };
const scenes = values.scenes === 'all' ? available : values.scenes.split(',').map((s) => s.trim());
for (const scene of scenes) {
  if (!available.includes(scene))
    throw new Error(`no scene ${scene}; scenes: ${available.join(', ')}`);
}

function loadPlaywright() {
  const dir = process.env.MEDIA_PLAYWRIGHT_DIR;
  const require = createRequire(dir === undefined ? import.meta.url : join(dir, 'package.json'));
  return require('playwright');
}

const workMarker = '.gq-media-work';

function prepareWork(given) {
  if (given === undefined) return mkdtempSync(join(tmpdir(), 'gq-media-'));
  if (existsSync(given) && readdirSync(given).length > 0) {
    if (!existsSync(join(given, workMarker)))
      throw new Error(
        `--work ${given} is not empty and was not made by this script; give an empty or new folder`,
      );
    rmSync(given, { recursive: true, force: true });
  }
  mkdirSync(given, { recursive: true });
  return given;
}

const isParent = process.env.MEDIA_CA_CHILD === undefined;
const work = isParent ? prepareWork(values.work) : values.work;

if (isParent) {
  writeFileSync(join(work, workMarker), '');
  const authority = makeAuthority(join(work, 'ca'));
  const rest = process.argv
    .slice(2)
    .filter((arg, i, all) => arg !== '--work' && all[i - 1] !== '--work');
  const child = spawnSync(process.execPath, [process.argv[1], ...rest, '--work', work], {
    stdio: 'inherit',
    env: { ...process.env, MEDIA_CA_CHILD: authority.dir, NODE_EXTRA_CA_CERTS: authority.cert },
  });
  const status = child.status ?? 1;
  if (status === 0 && values.work === undefined) rmSync(work, { recursive: true, force: true });
  else if (status !== 0) console.error(`work folder kept for debugging: ${work}`);
  process.exit(status);
}

const ca = authorityIn(process.env.MEDIA_CA_CHILD);
const logDir = join(work, 'logs');
mkdirSync(logDir, { recursive: true });
const outDir = values.out;
mkdirSync(outDir, { recursive: true });

let exitCode = 0;
let browser;
function stopAndExit(code) {
  stopAll();
  process.exit(code);
}
process.on('exit', stopAll);
process.on('SIGINT', () => stopAndExit(130));
process.on('SIGTERM', () => stopAndExit(143));
process.on('uncaughtException', (error) => {
  console.error(error.stack ?? String(error));
  stopAndExit(1);
});

try {
  const config = readSeedConfig();
  console.log(`work folder ${work}`);
  const bares = buildSeedRepos(join(work, 'seed'), config);
  const fake = await startFake({
    ca,
    root: join(work, 'github-fake'),
    port: Number(values['fake-port']),
    config,
    bares,
    logDir,
  });
  const door = await startDoor({
    port: Number(values['door-port']),
    fakeUrl: fake,
    config,
    ca,
    dataDir: join(work, 'data'),
    logDir,
    image: process.env.MEDIA_DOOR_IMAGE,
  });
  console.log(`front door ${door}, GitHub fake ${fake}`);

  const admin = await signIn({
    door,
    fake,
    login: config.admin,
    addWikis: config.wikis.map((wiki) => wiki.id),
  });
  const wikis = {};
  for (const wiki of config.wikis) {
    const made = admin.wikis[wiki.id];
    wikis[wiki.name] = { id: wiki.id, key: made.key, address: made.address };
    await waitForWiki(admin, door, made.address);
  }
  const users = { [config.admin]: admin.state };
  for (const login of Object.keys(config.people)) {
    if (login === config.admin) continue;
    const session = await signIn({ door, fake, login });
    for (const wiki of Object.values(wikis)) await waitForWiki(session, door, wiki.address);
    users[login] = session.state;
  }
  writeFileSync(join(work, 'wikis.json'), JSON.stringify({ door, wikis }, null, 2));
  console.log(`signed in ${Object.keys(users).join(', ')}; wikis ${Object.keys(wikis).join(', ')}`);

  const { chromium } = loadPlaywright();
  const executablePath = process.env.MEDIA_CHROME;
  if (executablePath !== undefined && !existsSync(executablePath)) {
    throw new Error(`MEDIA_CHROME points at ${executablePath}, which does not exist`);
  }
  browser = await chromium.launch({
    ...(executablePath !== undefined ? { executablePath } : {}),
    args: [
      '--hide-scrollbars',
      '--force-color-profile=srgb',
      '--disable-dev-shm-usage',
      '--disable-component-update',
    ],
  });

  for (const scene of scenes) {
    console.log(`scene ${scene}`);
    const { default: run } = await import(join(sceneDir, `${scene}.mjs`));
    const studio = createStudio({
      browser,
      scene,
      outDir,
      size,
      door,
      wikis,
      users,
      colorScheme: values.theme,
    });
    try {
      await run(studio);
    } catch (error) {
      exitCode = 1;
      console.error(`scene ${scene} failed: ${error.stack ?? error}`);
      await studio.failureShots();
    } finally {
      await studio.finish();
    }
  }
} catch (error) {
  exitCode = 1;
  console.error(error.stack ?? String(error));
  console.error(`logs in ${logDir}`);
} finally {
  await browser?.close();
  stopAll();
}
process.exit(exitCode);
