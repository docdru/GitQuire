import {
  caseFoldedKey,
  compareSpellings,
  type IdentityKey,
  identityKey,
  leafName,
  type TargetKind,
} from './target-identity.ts';

export type TargetMatch =
  | { readonly kind: 'exact'; readonly name: string }
  | { readonly kind: 'equivalent'; readonly name: string }
  | { readonly kind: 'ambiguous'; readonly name: string; readonly candidates: readonly string[] }
  | { readonly kind: 'absent' };

export interface TargetNamespace<K extends TargetKind> extends ReadonlySet<string> {
  readonly kind: K;
  lookup(spelling: string): TargetMatch;
  resolve(spelling: string): string | undefined;
  resolveIgnoringCase(spelling: string): string | undefined;
  resolveLeafIgnoringCase(leaf: string): string | undefined;
}

export interface MutableTargetNamespace<K extends TargetKind> extends TargetNamespace<K> {
  add(name: string): this;
  delete(name: string): boolean;
  clear(): void;
}

const TARGET_NAMESPACE_BRAND = Symbol.for('@gitquire/core/target-namespace');

type Buckets<Key extends string> = Map<Key, string[]>;

function insertSorted<Key extends string>(buckets: Buckets<Key>, key: Key, name: string): void {
  const bucket = buckets.get(key);
  if (bucket === undefined) {
    buckets.set(key, [name]);
    return;
  }
  let index = 0;
  while (index < bucket.length && compareSpellings(bucket[index] as string, name) < 0) index++;
  bucket.splice(index, 0, name);
}

function removeFrom<Key extends string>(buckets: Buckets<Key>, key: Key, name: string): void {
  const bucket = buckets.get(key);
  if (bucket === undefined) return;
  const index = bucket.indexOf(name);
  if (index === -1) return;
  bucket.splice(index, 1);
  if (bucket.length === 0) buckets.delete(key);
}

interface CaseFoldedBuckets {
  readonly byPath: Buckets<string>;
  readonly byLeaf: Buckets<string>;
}

class SpellingIndexedNamespace<K extends TargetKind>
  extends Set<string>
  implements MutableTargetNamespace<K>
{
  readonly kind: K;
  readonly [TARGET_NAMESPACE_BRAND] = true;
  private readonly byKey: Buckets<IdentityKey<K>> = new Map();
  private caseFolded: CaseFoldedBuckets | undefined;

  constructor(kind: K, names: Iterable<string>) {
    super();
    this.kind = kind;
    for (const name of names) this.add(name);
  }

  override add(name: string): this {
    if (super.has(name)) return this;
    super.add(name);
    insertSorted(this.byKey, identityKey(this.kind, name), name);
    if (this.caseFolded !== undefined) this.addCaseFolded(this.caseFolded, name);
    return this;
  }

  override delete(name: string): boolean {
    if (!super.delete(name)) return false;
    removeFrom(this.byKey, identityKey(this.kind, name), name);
    if (this.caseFolded !== undefined) {
      removeFrom(this.caseFolded.byPath, caseFoldedKey(name), name);
      removeFrom(this.caseFolded.byLeaf, caseFoldedKey(leafName(name)), name);
    }
    return true;
  }

  override clear(): void {
    super.clear();
    this.byKey.clear();
    this.caseFolded = undefined;
  }

  lookup(spelling: string): TargetMatch {
    if (super.has(spelling)) return { kind: 'exact', name: spelling };
    const bucket = this.byKey.get(identityKey(this.kind, spelling));
    if (bucket === undefined) return { kind: 'absent' };
    const name = bucket[0] as string;
    return bucket.length === 1
      ? { kind: 'equivalent', name }
      : { kind: 'ambiguous', name, candidates: [...bucket] };
  }

  resolve(spelling: string): string | undefined {
    if (super.has(spelling)) return spelling;
    return this.byKey.get(identityKey(this.kind, spelling))?.[0];
  }

  resolveIgnoringCase(spelling: string): string | undefined {
    return this.caseFoldedBuckets().byPath.get(caseFoldedKey(spelling))?.[0];
  }

  resolveLeafIgnoringCase(leaf: string): string | undefined {
    return this.caseFoldedBuckets().byLeaf.get(caseFoldedKey(leaf))?.[0];
  }

  private addCaseFolded(buckets: CaseFoldedBuckets, name: string): void {
    insertSorted(buckets.byPath, caseFoldedKey(name), name);
    insertSorted(buckets.byLeaf, caseFoldedKey(leafName(name)), name);
  }

  private caseFoldedBuckets(): CaseFoldedBuckets {
    if (this.caseFolded !== undefined) return this.caseFolded;
    const buckets: CaseFoldedBuckets = { byPath: new Map(), byLeaf: new Map() };
    for (const name of this) this.addCaseFolded(buckets, name);
    this.caseFolded = buckets;
    return buckets;
  }
}

export function createTargetNamespace<K extends TargetKind>(
  kind: K,
  names: Iterable<string> = [],
): MutableTargetNamespace<K> {
  return new SpellingIndexedNamespace(kind, names);
}

export function addDocumentFolders(
  folders: MutableTargetNamespace<'folder'>,
  docNames: Iterable<string>,
): MutableTargetNamespace<'folder'> {
  for (const docName of docNames) {
    for (let slash = docName.indexOf('/'); slash !== -1; slash = docName.indexOf('/', slash + 1)) {
      folders.add(docName.slice(0, slash));
    }
  }
  return folders;
}

export function isTargetNamespace(
  names: ReadonlySet<string>,
): names is TargetNamespace<TargetKind> {
  return (
    (names as { readonly [TARGET_NAMESPACE_BRAND]?: unknown })[TARGET_NAMESPACE_BRAND] === true
  );
}

export function resolveName(names: ReadonlySet<string>, spelling: string): string | undefined {
  if (isTargetNamespace(names)) return names.resolve(spelling);
  return names.has(spelling) ? spelling : undefined;
}

function lowestMatch(
  names: ReadonlySet<string>,
  matches: (name: string) => boolean,
): string | undefined {
  let lowest: string | undefined;
  for (const name of names) {
    if (matches(name) && (lowest === undefined || compareSpellings(name, lowest) < 0)) {
      lowest = name;
    }
  }
  return lowest;
}

export function resolveNameIgnoringCase(
  names: ReadonlySet<string>,
  spelling: string,
): string | undefined {
  if (isTargetNamespace(names)) return names.resolveIgnoringCase(spelling);
  const lowered = spelling.toLowerCase();
  return lowestMatch(names, (name) => name.toLowerCase() === lowered);
}

export function resolveLeafIgnoringCase(
  names: ReadonlySet<string>,
  leaf: string,
): string | undefined {
  if (isTargetNamespace(names)) return names.resolveLeafIgnoringCase(leaf);
  const lowered = leaf.toLowerCase();
  return lowestMatch(names, (name) => leafName(name).toLowerCase() === lowered);
}

function isNamespaceOfKind<K extends TargetKind>(
  names: Iterable<string>,
  kind: K,
): names is TargetNamespace<K> {
  const candidate = names as Partial<TargetNamespace<K>> & {
    readonly [TARGET_NAMESPACE_BRAND]?: unknown;
  };
  return candidate[TARGET_NAMESPACE_BRAND] === true && candidate.kind === kind;
}

export function asTargetNamespace<K extends TargetKind>(
  kind: K,
  names: Iterable<string>,
): TargetNamespace<K> {
  return isNamespaceOfKind(names, kind) ? names : createTargetNamespace(kind, names);
}
