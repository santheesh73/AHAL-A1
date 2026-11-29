// Builds small SCIP indexes in memory (same protobuf schema scip-typescript writes).
import { create, toBinary } from '@bufbuild/protobuf';
import { DocumentSchema, IndexSchema, OccurrenceSchema, SymbolRole } from '@scip-code/scip';

export interface Occ {
  range: [number, number, number];
  symbol: string;
  definition?: boolean;
}

export function scipBytes(docs: Record<string, Occ[]>): Uint8Array {
  return toBinary(
    IndexSchema,
    create(IndexSchema, {
      documents: Object.entries(docs).map(([relativePath, occs]) =>
        create(DocumentSchema, {
          relativePath,
          occurrences: occs.map((o) =>
            create(OccurrenceSchema, {
              range: o.range,
              symbol: o.symbol,
              symbolRoles: o.definition ? SymbolRole.Definition : 0,
            }),
          ),
        }),
      ),
    }),
  );
}

export const sym = (pkg: string, path: string, descriptor: string) =>
  `scip-typescript npm ${pkg} 1.0.0 ${path}/${descriptor}`;
