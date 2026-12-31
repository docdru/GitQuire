export function accountIdIn(body: unknown): number | undefined {
  const id = (body as { user?: { id?: unknown } | null } | null | undefined)?.user?.id;
  return typeof id === 'number' ? id : undefined;
}
