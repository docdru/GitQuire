import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

const children = [];
const containers = [];
const volumes = [];

export function stopAll() {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  }
  for (const { name, log } of containers.splice(0)) {
    saveLogs(name, log);
    quietly('docker', ['rm', '-f', name]);
  }
  for (const name of volumes.splice(0)) quietly('docker', ['volume', 'rm', '-f', name]);
}

function saveLogs(name, path) {
  const log = openSync(path, 'a');
  try {
    execFileSync('docker', ['logs', name], { stdio: ['ignore', log, log] });
  } catch (error) {
    console.error(`docker logs ${name}: ${error.message}`);
  } finally {
    closeSync(log);
  }
}

function quietly(command, args) {
  try {
    execFileSync(command, args, { stdio: 'ignore' });
  } catch (error) {
    console.error(`${command} ${args.join(' ')}: ${error.message}`);
  }
}

function start(name, command, args, env, logDir) {
  const log = openSync(join(logDir, `${name}.log`), 'a');
  const child = spawn(command, args, { env, stdio: ['ignore', log, log] });
  children.push(child);
  child.on('exit', (code, signal) => {
    if (code !== 0 && signal === null)
      console.error(`${name} exited with ${code}, see ${logDir}/${name}.log`);
  });
  return child;
}

async function waitFor(what, probe, seconds) {
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) {
    if (await probe().catch(() => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${what} did not start within ${seconds} s`);
}

export function makeAuthority(dir) {
  mkdirSync(dir, { recursive: true });
  chmodSync(dirname(dir), 0o755);
  chmodSync(dir, 0o755);
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '2',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1,DNS:localhost',
      '-keyout',
      join(dir, 'key.pem'),
      '-out',
      join(dir, 'cert.pem'),
    ],
    { stdio: 'ignore' },
  );
  execFileSync('openssl', ['genrsa', '-out', join(dir, 'app.pem'), '2048'], { stdio: 'ignore' });
  for (const file of ['cert.pem', 'app.pem']) chmodSync(join(dir, file), 0o644);
  chmodSync(join(dir, 'key.pem'), 0o600);
  return authorityIn(dir);
}

export function authorityIn(dir) {
  return { dir, cert: join(dir, 'cert.pem'), key: join(dir, 'key.pem'), app: join(dir, 'app.pem') };
}

export async function startFake({ ca, root, port, config, bares, logDir }) {
  const repos = config.wikis.map((wiki) => ({
    id: wiki.id,
    owner: config.owner,
    name: wiki.name,
    seedBare: bares[wiki.name],
  }));
  const levels = {};
  for (const wiki of config.wikis) {
    for (const [login, level] of Object.entries(wiki.levels)) {
      levels[login] = { ...levels[login], [wiki.name]: level };
    }
  }
  start(
    'github-fake',
    process.execPath,
    [join(repoRoot, '.github/prototypes/github-fake.mjs')],
    {
      ...process.env,
      GITHUB_FAKE_PORT: String(port),
      GITHUB_FAKE_ROOT: root,
      GITHUB_FAKE_KEY: ca.key,
      GITHUB_FAKE_CERT: ca.cert,
      GITHUB_FAKE_PEOPLE: JSON.stringify(config.people),
      GITHUB_FAKE_LEVELS: JSON.stringify(levels),
      GITHUB_FAKE_REPOS: JSON.stringify(repos),
      NODE_EXTRA_CA_CERTS: ca.cert,
    },
    logDir,
  );
  const url = `https://127.0.0.1:${port}`;
  await waitFor(
    'the GitHub fake',
    async () => (await fetch(`${url}/_fake/unknown`, { method: 'POST' })).ok,
    30,
  );
  return url;
}

function doorSettings({ port, fakeUrl, config, caPaths }) {
  return {
    PORT: String(port),
    GITQUIRE_BIND: '127.0.0.1',
    GITQUIRE_EXTERNAL_URL: `http://127.0.0.1:${port}`,
    GITQUIRE_SESSION_SECRET: randomBytes(32).toString('hex'),
    GITQUIRE_HOSTS: 'github',
    GITQUIRE_HOST_GITHUB_URL: fakeUrl,
    GITQUIRE_HOST_GITHUB_API_URL: `${fakeUrl}/api/v3`,
    GITQUIRE_HOST_GITHUB_CLIENT_ID: 'fake-client',
    GITQUIRE_HOST_GITHUB_CLIENT_SECRET: 'fake-secret',
    GITQUIRE_HOST_GITHUB_APP_ID: '4242',
    GITQUIRE_HOST_GITHUB_APP_PRIVATE_KEY_FILE: caPaths.app,
    GITQUIRE_HOST_GITHUB_ALLOWED_OWNERS: config.owner,
    GITQUIRE_HOST_GITHUB_ADMINS: config.admin,
    NODE_EXTRA_CA_CERTS: caPaths.cert,
    GIT_SSL_CAINFO: caPaths.cert,
  };
}

export async function startDoor({ port, fakeUrl, config, ca, dataDir, logDir, image }) {
  const url = `http://127.0.0.1:${port}`;
  if (image === undefined || image === '') {
    const gitConfig = join(logDir, 'gitconfig');
    writeFileSync(gitConfig, '[user]\n\tname = GitQuire\n\temail = gitquire@localhost\n');
    const cli = process.env.MEDIA_CLI ?? join(repoRoot, 'packages/cli/dist/cli.mjs');
    start(
      'front-door',
      process.execPath,
      [cli, 'front-door', dataDir],
      {
        ...process.env,
        GIT_CONFIG_GLOBAL: gitConfig,
        ...doorSettings({ port, fakeUrl, config, caPaths: ca }),
      },
      logDir,
    );
  } else {
    const name = `gq-media-${port}`;
    const volume = `${name}-data`;
    const settings = doorSettings({
      port,
      fakeUrl,
      config,
      caPaths: { cert: '/ca/cert.pem', app: '/ca/app.pem' },
    });
    const envArgs = Object.entries(settings).flatMap(([key, value]) => ['-e', `${key}=${value}`]);
    quietly('docker', ['rm', '-f', name]);
    quietly('docker', ['volume', 'rm', '-f', volume]);
    execFileSync('docker', [
      'run',
      '-d',
      '--name',
      name,
      '--network',
      'host',
      '-v',
      `${ca.dir}:/ca:ro`,
      '-v',
      `${volume}:/data`,
      ...envArgs,
      image,
    ]);
    containers.push({ name, log: join(logDir, 'front-door.log') });
    volumes.push(volume);
  }
  await waitFor('the front door', async () => (await fetch(`${url}/readyz`)).ok, 180);
  return url;
}
