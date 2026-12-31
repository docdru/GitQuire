import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const container = process.env.GITQUIRE_CONTAINER ?? 'gq-e2e';
const dataDir = process.env.GITQUIRE_DATA_DIR ?? '/data';
const state = process.env.GITQUIRE_STATE;
const origin = new URL(process.env.GITQUIRE_URL ?? 'http://127.0.0.1:8080').origin;
const workspace = process.env.GITHUB_WORKSPACE ?? process.cwd();
const run = Date.now().toString(36);

function inContainer(...args) {
  return execFileSync('docker', ['exec', '-u', 'node', container, ...args], { encoding: 'utf8' });
}

function readOnDisk(path) {
  try {
    return inContainer('cat', `${dataDir}/${path}`);
  } catch {
    return '';
  }
}

function existsOnDisk(path) {
  try {
    inContainer('test', '-e', `${dataDir}/${path}`);
    return true;
  } catch {
    return false;
  }
}

function samplePdf(pages) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>'];
  const fontId = 3 + pages.length * 2;
  objects.push(
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
  );
  pages.forEach((text, i) => {
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${4 + i * 2} 0 R >>`,
    );
    const stream = `BT /F1 24 Tf 72 760 Td (${text}) Tj ET`;
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let out = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

function editor(page) {
  return page.locator('.ProseMirror:not(.composer-prosemirror)').first();
}

async function openPage(page, name, text) {
  await expect(async () => {
    await page.goto(`#/${name}`);
    await expect(editor(page)).toContainText(text, { timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
}

async function dropFile(page, name, bytes, size) {
  const area = editor(page);
  const box = await area.locator('p').last().boundingBox();
  const dataTransfer = await page.evaluateHandle(
    ({ name, b64, size }) => {
      let data;
      if (size !== undefined) {
        data = new Uint8Array(size);
        data.set(new TextEncoder().encode('%PDF-1.4\n'));
      } else {
        const raw = atob(b64);
        data = Uint8Array.from(raw, (c) => c.charCodeAt(0));
      }
      const transfer = new DataTransfer();
      transfer.items.add(new File([data], name, { type: 'application/pdf' }));
      return transfer;
    },
    { name, b64: bytes === undefined ? '' : bytes.toString('base64'), size },
  );
  const x = (box?.x ?? 0) + (box?.width ?? 0) - 2;
  const y = (box?.y ?? 0) + (box?.height ?? 0) / 2;
  await area.dispatchEvent('dragover', { dataTransfer, clientX: x, clientY: y });
  await area.dispatchEvent('drop', { dataTransfer, clientX: x, clientY: y });
}

test('a dropped PDF is a thumbnail, Show PDF is kept in the page and seen by others', async ({
  page,
  browser,
}) => {
  const created = await page.request.post('api/create-page', {
    data: { path: `pdf-page-${run}.md` },
    headers: { origin },
  });
  expect(created.status(), await created.text()).toBe(200);
  const fetched = [];
  page.on('request', (req) => fetched.push(new URL(req.url()).pathname));
  await openPage(page, `pdf-page-${run}`, '');
  await editor(page).click();
  await page.keyboard.insertText('Text before the PDF.');
  await expect.poll(() => readOnDisk(`pdf-page-${run}.md`), { timeout: 30_000 }).toContain('Text before');

  await dropFile(page, 'report.pdf', samplePdf(['Hello page one', 'Second page zebra']));
  const block = page.getByTestId('pdf-embed').first();
  await expect(block).toBeVisible();
  await expect(block).toHaveAttribute('data-mode', 'thumbnail');
  await expect(block.getByAltText('First page of report.pdf')).toBeVisible();
  await expect(block).toContainText('2 pages');
  expect(
    await block
      .getByAltText('First page of report.pdf')
      .evaluate((img) => img.naturalWidth),
  ).toBeGreaterThan(0);
  await expect(block.locator('iframe')).toHaveCount(0);
  expect(fetched.filter((path) => /\.pdf$|pdf\.worker|pdfjs/i.test(path))).toEqual([]);
  await expect
    .poll(() => readOnDisk(`pdf-page-${run}.md`), { timeout: 30_000 })
    .toContain(`[report.pdf](./pdf-page-${run}.assets/report.pdf "pdf")`);
  expect(existsOnDisk(`pdf-page-${run}.assets/report.pdf`)).toBe(true);
  expect(existsOnDisk('.gitquire/local/pdf')).toBe(true);

  await block.hover();
  await block.getByRole('switch', { name: 'Show PDF' }).click();
  await expect(block).toHaveAttribute('data-mode', 'show');
  await expect
    .poll(() => readOnDisk(`pdf-page-${run}.md`), { timeout: 30_000 })
    .toContain('"pdf show")');
  expect(readOnDisk(`pdf-page-${run}.md`)).toContain('Text before the PDF.');

  await page.reload();
  await expect(page.getByTestId('pdf-embed').first()).toHaveAttribute('data-mode', 'show');

  const other = await (await browser.newContext({ storageState: state })).newPage();
  await openPage(other, `pdf-page-${run}`, 'Text before the PDF.');
  await expect(other.getByTestId('pdf-embed').first()).toHaveAttribute('data-mode', 'show');
  await expect(
    other.getByTestId('pdf-viewer-frame').or(other.getByTestId('pdf-viewer-fallback')),
  ).toBeVisible();
  await other.context().close();

  await expect(async () => {
    const res = await page.request.post('api/search', {
      data: { query: 'zebra', intent: 'full_text' },
      headers: { origin },
    });
    const body = await res.json();
    const hit = (body.results ?? []).find(
      (row) => row.path === `pdf-page-${run}.assets/report.pdf`,
    );
    expect(hit?.page).toBe(2);
  }).toPass({ timeout: 60_000 });

  const served = await page.request.get(`pdf-page-${run}.assets/report.pdf`, {
    headers: { Range: 'bytes=0-7' },
  });
  expect(served.status()).toBe(206);
  expect(served.headers()['content-security-policy']).toBe("frame-ancestors 'self'");
});

test('a damaged and an encrypted PDF still work as links', async ({ page }) => {
  const created = await page.request.post('api/create-page', {
    data: { path: `pdf-broken-${run}.md` },
    headers: { origin },
  });
  expect(created.status(), await created.text()).toBe(200);
  await openPage(page, `pdf-broken-${run}`, '');
  await editor(page).click();
  await page.keyboard.insertText('Broken PDFs below.');
  await dropFile(page, 'damaged.pdf', Buffer.from('%PDF-1.4\nnot really a pdf\n'));
  await expect(page.getByTestId('pdf-embed')).toHaveCount(1);
  const encrypted = readFileSync(
    join(workspace, 'packages/server/src/gitquire/pdf/fixtures/encrypted.pdf'),
  );
  await editor(page).locator('p').last().click();
  await dropFile(page, 'locked.pdf', encrypted);
  await expect(page.getByTestId('pdf-embed')).toHaveCount(2);
  const links = page.getByTestId('pdf-embed-link');
  await expect(links).toHaveCount(2);
  await expect(page.getByText('No preview for this PDF.').first()).toBeVisible();
  await expect(links.first()).toHaveAttribute('href', /damaged\.pdf|locked\.pdf/);
});

test('a PDF above the upload limit is refused and nothing is written', async ({ page }) => {
  const created = await page.request.post('api/create-page', {
    data: { path: `pdf-big-${run}.md` },
    headers: { origin },
  });
  expect(created.status(), await created.text()).toBe(200);
  await openPage(page, `pdf-big-${run}`, '');
  await editor(page).click();
  await page.keyboard.insertText('A big file follows.');
  await dropFile(page, 'big.pdf', undefined, 30 * 1024 * 1024);
  await expect(page.getByText('This file is larger than the upload limit of 25 MB.')).toBeVisible();
  await expect(page.getByTestId('pdf-embed')).toHaveCount(0);
  expect(existsOnDisk(`pdf-big-${run}.assets/big.pdf`)).toBe(false);
});
