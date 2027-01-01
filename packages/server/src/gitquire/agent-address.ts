const ADDRESS_NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;

export const ADDRESS_NAME_RULE =
  'The name after the host key takes 1 to 32 lower-case letters, digits and dashes, and no dash at either end.';

export type AddressName = string | undefined;

export function isAddressName(value: unknown): value is string {
  return typeof value === 'string' && ADDRESS_NAME_RE.test(value);
}

export function addressPath(mcpPath: string, name: AddressName): string {
  return name === undefined ? mcpPath : `${mcpPath}/${name}`;
}

export function addressNameIn(
  path: string,
  mcpPath: string,
): { name: AddressName } | 'invalid' | undefined {
  if (path === mcpPath || path === `${mcpPath}/`) return { name: undefined };
  if (!path.startsWith(`${mcpPath}/`)) return undefined;
  const name = path.slice(mcpPath.length + 1).replace(/\/$/, '');
  return isAddressName(name) ? { name } : 'invalid';
}
