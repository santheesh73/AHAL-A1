// Canonical JSON: object keys sorted by code unit, no insignificant whitespace, `undefined` fields dropped.
// Used for snapshot byte-equality, golden fixtures and input hashes.
import { compareStrings } from './model.js';

function canon(value: unknown): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return JSON.stringify(value);
    case 'number':
      if (!Number.isFinite(value)) throw new TypeError('canonicalJson: non-finite number');
      return JSON.stringify(value);
    case 'object': {
      if (Array.isArray(value))
        return `[${value.map((v) => canon(v === undefined ? null : v)).join(',')}]`;
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record)
        .filter((k) => record[k] !== undefined)
        .sort(compareStrings);
      return `{${keys.map((k) => `${JSON.stringify(k)}:${canon(record[k])}`).join(',')}}`;
    }
    default:
      throw new TypeError(`canonicalJson: unsupported value of type ${typeof value}`);
  }
}

export const canonicalJson = (value: unknown): string => canon(value);
