import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function keyDelay(char, base) {
  if (char === ' ') return base * 1.6;
  if ('.,:;!?'.includes(char)) return base * 3;
  return base * (0.6 + Math.random() * 0.9);
}

function showCursor({ scheme, cursor }) {
  try {
    localStorage.setItem('ok-theme-v1', scheme);
  } catch (error) {
    void error;
  }
  if (!cursor) return;
  const draw = () => {
    const dot = document.createElement('div');
    dot.setAttribute('aria-hidden', 'true');
    dot.style.cssText =
      'position:fixed;left:0;top:0;width:22px;height:22px;z-index:2147483647;pointer-events:none;' +
      'transition:transform 60ms linear;transform:translate(-100px,-100px)';
    dot.innerHTML =
      '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M4 2l15 11-6.5 1 3.8 7.2-2.6 1.3-3.8-7.3L4 20z" ' +
      'fill="#111" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>';
    document.documentElement.appendChild(dot);
    addEventListener(
      'mousemove',
      (event) => {
        dot.style.transform = `translate(${event.clientX - 3}px,${event.clientY - 2}px)`;
      },
      true,
    );
  };
  if (document.documentElement === null) addEventListener('DOMContentLoaded', draw);
  else draw();
}

export function createStudio({ browser, scene, outDir, size, door, wikis, users, colorScheme }) {
  const sceneDir = join(outDir, scene);
  const rawDir = join(sceneDir, '.raw');
  mkdirSync(rawDir, { recursive: true });
  const opened = [];
  const stills = [];
  let cutAt;

  const studio = {
    scene,
    size,
    door,
    wikis,
    users: Object.keys(users),
    dir: sceneDir,

    url(path = '', wiki = 'project-atlas') {
      const base = `${door}${wikis[wiki].address}`;
      return path === '' ? base : `${base}#/${path.replace(/\.md$/, '')}`;
    },

    async context(login, options = {}) {
      const { video = true, cursor = video, label = login, ...rest } = options;
      const context = await browser.newContext({
        viewport: size,
        deviceScaleFactor: 1,
        colorScheme,
        reducedMotion: 'no-preference',
        storageState: login === undefined ? undefined : users[login],
        ...(video ? { recordVideo: { dir: rawDir, size } } : {}),
        ...rest,
      });
      await context.addInitScript(showCursor, { scheme: colorScheme, cursor });
      opened.push({ context, label, startedAt: Date.now() });
      return context;
    },

    async open(login, path = '', options = {}) {
      const { wiki = 'project-atlas', ...rest } = options;
      const context = await studio.context(login, rest);
      const page = await context.newPage();
      await page.goto(studio.url(path, wiki), { waitUntil: 'domcontentloaded' });
      await studio.settle(page);
      return page;
    },

    editor(page) {
      return page.locator('.ProseMirror:not(.composer-prosemirror)').first();
    },

    async hideAskBox(page) {
      const hide = page.getByRole('button', { name: 'Hide', exact: true }).first();
      if (await hide.isVisible().catch(() => false)) await hide.click();
    },

    async settle(page, ms = 800) {
      await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
      await Promise.race([
        page.evaluate(() => document.fonts?.ready).catch(() => undefined),
        sleep(5_000),
      ]);
      await sleep(ms);
    },

    async type(page, text, { wpm = 55 } = {}) {
      const base = 60_000 / (wpm * 5);
      for (const char of text) {
        if (char === '\n') await page.keyboard.press('Enter');
        else await page.keyboard.type(char);
        await sleep(keyDelay(char, base));
      }
    },

    async moveTo(page, locator, { x = 0.5, y = 0.5 } = {}) {
      const box = await locator.boundingBox();
      if (box === null) throw new Error(`nothing to point at: ${locator}`);
      await page.mouse.move(box.x + box.width * x, box.y + box.height * y, { steps: 18 });
      await sleep(120);
    },

    async click(page, locator, options = {}) {
      await locator.waitFor({ timeout: 30_000 });
      await studio.moveTo(page, locator, options);
      await page.mouse.down();
      await sleep(70);
      await page.mouse.up();
      await sleep(250);
    },

    async selectText(page, locator, text) {
      const rects = await locator.evaluate((element, wanted) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
          const at = node.textContent.indexOf(wanted);
          if (at < 0) continue;
          node.parentElement.scrollIntoView({ block: 'center' });
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + wanted.length);
          const all = [...range.getClientRects()];
          const first = all[0];
          const last = all.at(-1);
          return {
            x0: first.left + 1,
            y0: first.top + first.height / 2,
            x1: last.right - 1,
            y1: last.top + last.height / 2,
          };
        }
        return null;
      }, text);
      if (rects === null) throw new Error(`text not found: ${text}`);
      await sleep(200);
      await page.mouse.move(rects.x0, rects.y0, { steps: 16 });
      await sleep(150);
      await page.mouse.down();
      await page.mouse.move(rects.x1, rects.y1, { steps: 24 });
      await page.mouse.up();
      await sleep(400);
    },

    async press(page, key, pauseAfter = 250) {
      await page.keyboard.press(key);
      await sleep(pauseAfter);
    },

    pause: sleep,

    cut() {
      cutAt = Date.now();
    },

    async still(page, name, options = {}) {
      const { restMouse = true, ...shot } = options;
      const path = join(sceneDir, `${name}.png`);
      if (restMouse) {
        const viewport = page.viewportSize() ?? size;
        await page.mouse.move(Math.round(viewport.width * 0.08), Math.round(viewport.height * 0.8));
        await sleep(300);
      }
      await page.screenshot({ path, ...shot });
      stills.push(path);
      console.log(`  still ${path}`);
      return path;
    },

    async failureShots() {
      let n = 0;
      for (const { context, label } of opened) {
        for (const page of context.pages()) {
          n += 1;
          await page
            .screenshot({ path: join(sceneDir, `failed-${label}-${n}.png`), timeout: 10_000 })
            .catch(() => undefined);
        }
      }
    },

    async finish() {
      const videos = [];
      const counts = new Map();
      for (const { context, label, startedAt } of opened) {
        const pages = context.pages();
        await context.close();
        for (const page of pages) {
          const video = page.video();
          if (video === null) continue;
          const n = (counts.get(label) ?? 0) + 1;
          counts.set(label, n);
          const path = join(sceneDir, `${label}${n === 1 ? '' : `-${n}`}.webm`);
          await video.saveAs(path);
          await video.delete();
          if (cutAt !== undefined && cutAt > startedAt) {
            writeFileSync(
              path.replace(/\.webm$/, '.start'),
              `${((cutAt - startedAt) / 1000).toFixed(2)}\n`,
            );
          }
          videos.push(path);
          console.log(`  video ${path}`);
        }
      }
      rmSync(rawDir, { recursive: true, force: true });
      return { videos, stills };
    },
  };
  return studio;
}
