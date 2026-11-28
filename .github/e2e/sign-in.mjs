import { appendFileSync, writeFileSync } from 'node:fs';

const door = (process.env.GITQUIRE_DOOR_URL ?? 'http://127.0.0.1:8082').replace(/\/$/, '');
const fake = (process.env.GITHUB_FAKE_URL ?? 'https://127.0.0.1:3443').replace(/\/$/, '');
const login = process.env.E2E_LOGIN ?? 'alice';
const repoId = Number(process.env.E2E_REPO_ID ?? '701');
const stateFile = process.env.GITQUIRE_STATE ?? '/tmp/pw/state.json';

const jar = new Map();

function keep(res) {
  for (const line of res.headers.getSetCookie?.() ?? []) {
    const parts = line.split(';').map((part) => part.trim());
    const [pair, ...flags] = parts;
    const at = pair.indexOf('=');
    const name = pair.slice(0, at);
    const value = pair.slice(at + 1);
    const lower = flags.map((flag) => flag.toLowerCase());
    if (value === '' || lower.some((flag) => flag === 'max-age=0')) {
      jar.delete(name);
      continue;
    }
    const path = flags.find((flag) => flag.toLowerCase().startsWith('path='))?.slice(5) ?? '/';
    const same = flags.find((flag) => flag.toLowerCase().startsWith('samesite='))?.slice(9);
    jar.set(name, {
      name,
      value,
      domain: new URL(door).hostname,
      path,
      expires: -1,
      httpOnly: lower.includes('httponly'),
      secure: lower.includes('secure'),
      sameSite: same === undefined ? 'Lax' : same[0].toUpperCase() + same.slice(1).toLowerCase(),
    });
  }
}

async function request(url, init = {}) {
  const own = url.startsWith(door);
  const headers = { ...init.headers };
  if (own && jar.size > 0) {
    headers.cookie = [...jar.values()].map((c) => `${c.name}=${c.value}`).join('; ');
  }
  if (own && init.method !== undefined && init.method !== 'GET') headers.origin = door;
  const res = await fetch(url, { ...init, headers, redirect: 'manual' });
  if (own) keep(res);
  return res;
}

async function round(start) {
  await fetch(`${fake}/_fake/next-login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ login }),
  });
  let res = await request(door + start);
  for (let hop = 0; hop < 6 && res.status >= 300 && res.status < 400; hop++) {
    const next = new URL(res.headers.get('location'), door).toString();
    await res.arrayBuffer();
    if (next.startsWith(door) && !next.includes('/auth/')) return;
    res = await request(next);
  }
  throw new Error(`${start} for ${login}: ${res.status} ${(await res.text()).slice(0, 300)}`);
}

await round('/auth/github/login?next=%2F');
await round('/auth/github/add-wiki?next=%2F');
const made = await request(`${door}/api/front-door/wikis`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'application/json' },
  body: JSON.stringify({ host: 'github', id: repoId }),
});
const body = await made.json();
if (made.status !== 201) throw new Error(`Add a wiki: ${made.status} ${JSON.stringify(body)}`);
const address = body.wiki.address;
const key = body.wiki.key;

let open = false;
for (let attempt = 0; attempt < 120 && !open; attempt++) {
  const res = await request(`${door}${address}api/documents`, {
    headers: { accept: 'application/json' },
  });
  await res.arrayBuffer();
  open = res.status === 200;
  if (!open) await new Promise((resolve) => setTimeout(resolve, 500));
}
if (!open) throw new Error(`the wiki at ${address} did not open`);

writeFileSync(stateFile, JSON.stringify({ cookies: [...jar.values()], origins: [] }, null, 2));
console.log(`signed in as ${login}; wiki ${key} at ${door}${address}`);
if (process.env.GITHUB_ENV !== undefined) {
  appendFileSync(
    process.env.GITHUB_ENV,
    `GITQUIRE_URL=${door}${address}\nGITQUIRE_DATA_DIR=/data/wikis/${key}\nGITQUIRE_STATE=${stateFile}\n`,
  );
}
