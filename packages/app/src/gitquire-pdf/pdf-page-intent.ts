const wanted = new Map<string, number>();

export function rememberPdfPage(path: string, page: number): void {
  wanted.set(path, page);
}

export function takePdfPage(path: string): number | null {
  const page = wanted.get(path);
  wanted.delete(path);
  return page ?? null;
}
