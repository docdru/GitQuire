import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test } from '@playwright/test';

const container = process.env.GITQUIRE_CONTAINER ?? 'gq-e2e';
const appUrl = new URL(process.env.GITQUIRE_URL ?? 'http://127.0.0.1:8080/');
const MARKER = 'gq-changed-app-marker';

function docker(...args) {
  return execFileSync('docker', args, { encoding: 'utf8' }).trim();
}

function changedImage(from) {
  const publicDir = docker(
    'exec',
    container,
    'sh',
    '-c',
    'dirname "$(find / -path /proc -prune -o -path "*/dist/public/index.html" -print 2>/dev/null | head -1)"',
  );
  expect(publicDir).toMatch(/\/dist\/public$/);
  const dockerfile = [
    `FROM ${from}`,
    'USER root',
    `RUN sed -i 's#</body>#<!-- ${MARKER} --></body>#' ${publicDir}/index.html && rm -f ${publicDir}/index.html.br ${publicDir}/index.html.gz`,
    `USER ${docker('image', 'inspect', from, '--format', '{{.Config.User}}') || 'root'}`,
  ].join('\n');
  execFileSync('docker', ['build', '-t', 'gitquire:changed-app', '-'], { input: dockerfile });
  return 'gitquire:changed-app';
}

function restartOn(image) {
  const env = JSON.parse(docker('inspect', container, '--format', '{{json .Config.Env}}'));
  const binds =
    JSON.parse(docker('inspect', container, '--format', '{{json .HostConfig.Binds}}')) ?? [];
  docker('stop', '-t', '60', container);
  docker('rename', container, `${container}-before-update`);
  const args = ['run', '-d', '--name', container, '--network', 'host'];
  args.push('--volumes-from', `${container}-before-update`);
  for (const bind of binds) args.push('-v', bind);
  for (const entry of env) {
    if (/^(PATH|NODE_VERSION|YARN_VERSION|HOME)=/.test(entry)) continue;
    args.push('-e', entry);
  }
  args.push(image);
  docker(...args);
}

test('a container started from an image with a changed app serves the new files on the next load', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const state = JSON.parse(readFileSync(process.env.GITQUIRE_STATE ?? '', 'utf8'));
  const profile = mkdtempSync(join(tmpdir(), 'gq-cache-profile-'));
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: browser.browserType().executablePath(),
  });
  try {
    await context.addCookies(state.cookies);
    const page = await context.newPage();
    await page.goto(appUrl.toString());
    await expect(page.locator('[data-slot="sidebar-container"]')).toBeVisible();
    expect(await page.content()).not.toContain(MARKER);
    await page.goto('about:blank');

    const image = docker('inspect', container, '--format', '{{.Config.Image}}');
    restartOn(changedImage(image));
    const ready = new URL('/readyz', appUrl).toString();
    await expect
      .poll(
        async () => {
          try {
            return (await fetch(ready)).status;
          } catch {
            return 0;
          }
        },
        { timeout: 180_000 },
      )
      .toBe(200);

    await page.goto(appUrl.toString());
    await expect(page.locator('[data-slot="sidebar-container"]')).toBeVisible();
    expect(await page.content()).toContain(MARKER);
  } finally {
    await context.close();
  }
});
