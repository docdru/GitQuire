function cookieJar(door) {
  const jar = new Map();
  const host = new URL(door).hostname;
  return {
    header: () => [...jar.values()].map((c) => `${c.name}=${c.value}`).join('; '),
    size: () => jar.size,
    keep(res) {
      for (const line of res.headers.getSetCookie?.() ?? []) {
        const [pair, ...flags] = line.split(';').map((part) => part.trim());
        const at = pair.indexOf('=');
        const name = pair.slice(0, at);
        const value = pair.slice(at + 1);
        const lower = flags.map((flag) => flag.toLowerCase());
        if (value === '' || lower.includes('max-age=0')) {
          jar.delete(name);
          continue;
        }
        const path = flags.find((flag) => flag.toLowerCase().startsWith('path='))?.slice(5) ?? '/';
        const same = flags.find((flag) => flag.toLowerCase().startsWith('samesite='))?.slice(9);
        jar.set(name, {
          name,
          value,
          domain: host,
          path,
          expires: -1,
          httpOnly: lower.includes('httponly'),
          secure: lower.includes('secure'),
          sameSite:
            same === undefined ? 'Lax' : same[0].toUpperCase() + same.slice(1).toLowerCase(),
        });
      }
    },
    state: () => ({ cookies: [...jar.values()], origins: [] }),
  };
}

export async function signIn({ door, fake, login, addWikis = [] }) {
  const jar = cookieJar(door);
  const request = async (url, init = {}) => {
    const own = url.startsWith(door);
    const headers = { ...init.headers };
    if (own && jar.size() > 0) headers.cookie = jar.header();
    if (own && init.method !== undefined && init.method !== 'GET') headers.origin = door;
    const res = await fetch(url, { ...init, headers, redirect: 'manual' });
    if (own) jar.keep(res);
    return res;
  };
  const round = async (start) => {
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
  };

  await round('/auth/github/login?next=%2F');
  const wikis = {};
  if (addWikis.length > 0) {
    await round('/auth/github/add-wiki?next=%2F');
    for (const id of addWikis) {
      const made = await request(`${door}/api/front-door/wikis`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ host: 'github', id }),
      });
      const body = await made.json();
      if (made.status !== 201)
        throw new Error(`Add wiki ${id}: ${made.status} ${JSON.stringify(body)}`);
      wikis[id] = body.wiki;
    }
  }
  return { login, state: jar.state(), wikis, request };
}

export async function waitForWiki(session, door, address) {
  for (let attempt = 0; attempt < 240; attempt++) {
    const res = await session.request(`${door}${address}api/documents`, {
      headers: { accept: 'application/json' },
    });
    await res.arrayBuffer();
    if (res.status === 200) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${session.login}: the wiki at ${address} did not open`);
}
