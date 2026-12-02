import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, relative, resolve, sep } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const COMPRESSIBLE = new Set([
  '.html',
  '.js',
  '.mjs',
  '.css',
  '.json',
  '.map',
  '.svg',
  '.webmanifest',
  '.txt',
  '.xml',
  '.wasm',
  '.ttf',
  '.otf',
]);
const MIN_BYTES = 1024;
export const MANIFEST = 'precompressed.json';

export function precompress(dir) {
  const root = resolve(dir);
  let written = 0;
  let before = 0;
  let after = 0;
  const sources = {};
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && /\.(br|gz)$/.test(entry.name)) rmSync(join(entry.parentPath, entry.name));
  }
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    if (!COMPRESSIBLE.has(extname(file).toLowerCase())) continue;
    if (statSync(file).size < MIN_BYTES) continue;
    const bytes = readFileSync(file);
    const br = brotliCompressSync(bytes, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: 11,
        [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
      },
    });
    const gz = gzipSync(bytes, { level: 9 });
    if (br.length < bytes.length) {
      writeFileSync(`${file}.br`, br);
      written++;
    }
    if (gz.length < bytes.length) {
      writeFileSync(`${file}.gz`, gz);
      written++;
    }
    if (br.length < bytes.length || gz.length < bytes.length) {
      sources[relative(root, file).split(sep).join('/')] = createHash('sha256')
        .update(bytes)
        .digest('base64url');
    }
    before += bytes.length;
    after += Math.min(br.length, bytes.length);
  }
  writeFileSync(join(root, MANIFEST), `${JSON.stringify(sources)}\n`);
  return { written, before, after };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2] ?? 'dist';
  const { written, before, after } = precompress(dir);
  console.log(
    `precompressed ${written} files in ${dir}: ${(before / 1048576).toFixed(1)} MB -> ${(after / 1048576).toFixed(1)} MB with br`,
  );
}
