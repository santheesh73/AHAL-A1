// Symbol ID scheme (ADR 0002): `<repo-relative path>#<qualified name>[:<kind>][~<n>]`.
//   - qualified name follows syntactic nesting: `Class.method`, `Namespace.fn`, `outer.inner`;
//   - `:<kind>` is appended only when declarations of different kinds share a qualified name in one file
//     (e.g. `interface Props` + `const Props`);
//   - `~<n>` (n ≥ 2, declaration order) separates same-name, same-kind duplicates (e.g. redeclared locals);
//   - no line numbers, so an ID survives any edit that does not rename or move its declaration;
//   - the file itself is `<path>` (no `#`), used for module-level code.
// `#`, `:` and `~` cannot appear in JS identifiers, so the format is unambiguous.

export type DeclKind =
  | 'function'
  | 'method'
  | 'class'
  | 'interface'
  | 'type'
  | 'enum'
  | 'variable'
  | 'property'
  | 'namespace';

export interface SymbolIdParts {
  path: string;
  qualifiedName: string | null;
  kind: DeclKind | null;
  ordinal: number | null;
}

export const fileSymbolId = (path: string): string => path;

export function formatSymbolId(parts: SymbolIdParts): string {
  if (parts.qualifiedName === null) return parts.path;
  let id = `${parts.path}#${parts.qualifiedName}`;
  if (parts.kind !== null) id += `:${parts.kind}`;
  if (parts.ordinal !== null && parts.ordinal > 1) id += `~${parts.ordinal}`;
  return id;
}

const ID_PATTERN = /^([^#]+)(?:#([^:~]+)(?::([a-z]+))?(?:~(\d+))?)?$/;

export function parseSymbolId(id: string): SymbolIdParts {
  const m = ID_PATTERN.exec(id);
  if (!m) throw new Error(`invalid symbol id: ${id}`);
  return {
    path: m[1]!,
    qualifiedName: m[2] ?? null,
    kind: (m[3] as DeclKind | undefined) ?? null,
    ordinal: m[4] === undefined ? null : Number(m[4]),
  };
}

/**
 * Assigns IDs to a file's declarations (given in source order). Pure and order-stable: the same
 * declarations always get the same IDs.
 */
export function assignSymbolIds(
  path: string,
  decls: readonly { qualifiedName: string; kind: DeclKind }[],
): string[] {
  const kindsByName = new Map<string, Set<DeclKind>>();
  for (const d of decls) {
    const kinds = kindsByName.get(d.qualifiedName) ?? new Set<DeclKind>();
    kinds.add(d.kind);
    kindsByName.set(d.qualifiedName, kinds);
  }
  const seen = new Map<string, number>();
  return decls.map((d) => {
    const needsKind = (kindsByName.get(d.qualifiedName)?.size ?? 0) > 1;
    const key = `${d.qualifiedName}\0${d.kind}`;
    const ordinal = (seen.get(key) ?? 0) + 1;
    seen.set(key, ordinal);
    return formatSymbolId({
      path,
      qualifiedName: d.qualifiedName,
      kind: needsKind ? d.kind : null,
      ordinal,
    });
  });
}
