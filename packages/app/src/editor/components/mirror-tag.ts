function escapeAttr(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
}

export function mirrorTagFor(src: string, name: string): string {
  return `<Mirror src="${escapeAttr(src)}" name="${escapeAttr(name)}" />`;
}
