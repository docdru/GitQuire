import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { expect, test } from '@playwright/test';

const container = process.env.GITQUIRE_CONTAINER ?? 'gq-e2e';
const appUrl = new URL(process.env.GITQUIRE_URL ?? 'http://127.0.0.1:8080/');
const wikiName = appUrl.pathname.split('/').filter(Boolean).slice(-2).join('/');
const HASHED = /\/assets\/[^/]*-[A-Za-z0-9_-]{8,}\.(?!html?$)[A-Za-z0-9]+$/;

function wikiProcesses() {
  const out = execFileSync('docker', ['exec', container, 'ps', '-eo', 'pid=,args='], {
    encoding: 'utf8',
  });
  return out
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /gitquire-server \S+/.test(line) && !/draft/.test(line));
}

async function putWikiToSleep() {
  for (const line of wikiProcesses()) {
    const pid = line.split(/\s+/)[0];
    execFileSync('docker', ['exec', container, 'kill', '-TERM', pid]);
  }
  await expect.poll(() => wikiProcesses().length, { timeout: 60_000 }).toBe(0);
}

function expectedPolicy(html) {
  const hashes = [...html.matchAll(/<script(?![^>]*\ssrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)].map(
    (match) =>
      `'sha256-${createHash('sha256')
        .update(match[1] ?? '')
        .digest('base64')}'`,
  );
  return [
    ["script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'", ...hashes].join(' '),
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
  ].join('; ');
}

async function watchNetwork(page) {
  const client = await page.context().newCDPSession(page);
  await client.send('Network.enable');
  const seen = new Map();
  client.on('Network.requestWillBeSent', ({ requestId, request }) => {
    seen.set(requestId, { ...seen.get(requestId), url: request.url, network: true });
  });
  client.on('Network.requestWillBeSentExtraInfo', ({ requestId, headers }) => {
    seen.set(requestId, { ...seen.get(requestId), headers });
  });
  client.on('Network.requestServedFromCache', ({ requestId }) => {
    seen.set(requestId, { ...seen.get(requestId), cached: true });
  });
  client.on('Network.responseReceived', ({ requestId, response }) => {
    seen.set(requestId, {
      ...seen.get(requestId),
      status: response.status,
      cached:
        seen.get(requestId)?.cached === true ||
        response.fromDiskCache === true ||
        response.fromPrefetchCache === true,
    });
  });
  return () => [...seen.values()].filter((entry) => entry.url !== undefined);
}

function rawGet(url, headers) {
  const state = JSON.parse(readFileSync(process.env.GITQUIRE_STATE ?? '', 'utf8'));
  const cookie = state.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  return new Promise((resolve, reject) => {
    request(url, { headers: { cookie, ...headers } }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
    })
      .on('error', reject)
      .end();
  });
}

async function loadApp(page) {
  await page.goto(appUrl.toString());
  await expect(page.locator('[data-slot="sidebar-container"]')).toBeVisible();
  await page.waitForLoadState('networkidle');
}

test('a second load fetches no hashed file over the network and revalidates index.html', async ({
  page,
}) => {
  await loadApp(page);
  await page.evaluate(() => Promise.all([...document.fonts].map((font) => font.load())));
  const requests = await watchNetwork(page);
  await loadApp(page);
  const seen = requests();
  const hashed = seen.filter((entry) => HASHED.test(new URL(entry.url).pathname));
  expect(hashed.length).toBeGreaterThan(0);
  const fetched = hashed.filter((entry) => entry.cached !== true);
  expect(fetched.map((entry) => entry.url)).toEqual([]);
  const index = seen.find((entry) => new URL(entry.url).pathname === appUrl.pathname);
  expect(index).toBeDefined();
  expect(index.cached).not.toBe(true);
  const sent = Object.fromEntries(
    Object.entries(index.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]),
  );
  expect(sent['if-none-match']).toBeDefined();
  expect([200, 304]).toContain(index.status);
});

test('hashed files are immutable and compressed; index.html keeps its policy', async ({ page }) => {
  await loadApp(page);
  const scripts = await page
    .locator('script[src]')
    .evaluateAll((nodes) => nodes.map((node) => node.src));
  const hashedScript = scripts.find((src) => HASHED.test(new URL(src).pathname));
  expect(hashedScript).toBeDefined();
  for (const encoding of ['br', 'gzip']) {
    const answer = await rawGet(hashedScript, { 'accept-encoding': encoding });
    expect(answer.status).toBe(200);
    expect(answer.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(answer.headers['content-encoding']).toBe(encoding);
  }
  const index = await page.request.get(appUrl.toString(), {
    headers: { 'accept-encoding': 'identity' },
  });
  expect(index.status()).toBe(200);
  expect(index.headers()['cache-control']).toBe('no-cache');
  expect(index.headers()['content-security-policy']).toBe(expectedPolicy(await index.text()));
});

test('loading the app leaves a sleeping wiki asleep; opening a page wakes it', async ({ page }) => {
  await loadApp(page);
  const scripts = await page
    .locator('script[src], link[rel="stylesheet"][href]')
    .evaluateAll((nodes) => nodes.map((node) => node.src || node.href));
  await page.goto('about:blank');
  await putWikiToSleep();
  const index = await page.request.get(appUrl.toString());
  expect(index.status()).toBe(200);
  for (const file of scripts) expect((await page.request.get(file)).status(), file).toBe(200);
  for (const icon of ['favicon.svg', 'manifest.webmanifest']) {
    expect((await page.request.get(new URL(icon, appUrl).toString())).status(), icon).toBe(200);
  }
  expect(wikiProcesses()).toEqual([]);
  await loadApp(page);
  await expect(page.getByRole('treeitem', { name: 'welcome.md', exact: true })).toBeVisible();
  expect(wikiProcesses().length).toBe(1);
});

test('signed out, the app files name no wiki', async ({ browser }) => {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  try {
    const signedOut = await context.newPage();
    const index = await signedOut.request.get(appUrl.toString(), {
      maxRedirects: 0,
      headers: { accept: 'text/html' },
    });
    expect(index.status()).toBe(302);
    expect(index.headers()['location']).toContain('/auth/');
    const signedIn = await browser.newContext({ storageState: process.env.GITQUIRE_STATE });
    const page = await signedIn.newPage();
    await loadApp(page);
    const files = await page
      .locator('script[src], link[href]')
      .evaluateAll((nodes) => nodes.map((node) => node.src || node.href));
    await signedIn.close();
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const answer = await signedOut.request.get(file, { maxRedirects: 0 });
      expect(answer.status(), file).toBe(200);
      const body = await answer.text();
      expect(body.includes(wikiName), file).toBe(false);
      expect(JSON.stringify(answer.headers()).includes(wikiName), file).toBe(false);
      expect(answer.headers()['set-cookie'], file).toBeUndefined();
    }
  } finally {
    await context.close();
  }
});
