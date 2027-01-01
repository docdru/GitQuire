import { z } from 'zod';

const PathsSchema = z.union([z.string().min(1), z.array(z.string()).min(1)]);
const EncodedPathsSchema = z.union([
  z.array(z.string()).min(1),
  z.object({ path: PathsSchema }).strict(),
]);

type Paths = string | string[];

function decodeJsonPaths(value: string): Paths | undefined {
  if (!/^\s*[[{]/.test(value)) return undefined;
  try {
    const parsed = EncodedPathsSchema.safeParse(JSON.parse(value));
    if (!parsed.success) return undefined;
    return Array.isArray(parsed.data) ? parsed.data : parsed.data.path;
  } catch {
    return undefined;
  }
}

export function targetPaths(target: Paths | { path: Paths }): Paths {
  const paths = typeof target === 'object' && !Array.isArray(target) ? target.path : target;
  return typeof paths === 'string' ? (decodeJsonPaths(paths) ?? paths) : paths;
}
