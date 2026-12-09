// A small, bounded zip reader for Actions artifacts (B8, ADR 0018): reads the central directory and inflates the
// entries a caller selects, in memory, with `node:zlib`. Stored and deflated entries only; encrypted, ZIP64 and
// other methods are skipped. Limits bound the entries read and the total inflated size (zip bombs stop early).
import { inflateRawSync } from 'node:zlib';

export interface ZipLimits {
  /** Entries returned at most (selected ones). */
  maxEntries: number;
  /** Total inflated bytes at most. */
  maxTotalBytes: number;
}

export class ZipError extends Error {
  constructor(
    message: string,
    readonly tooLarge = false,
  ) {
    super(message);
    this.name = 'ZipError';
  }
}

export interface ZipEntry {
  name: string;
  data: Buffer;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

/**
 * Reads the entries whose names `select` accepts, in central-directory order. Throws ZipError when the archive is
 * malformed, or with `tooLarge` when a limit is exceeded.
 */
export function readZip(
  buf: Buffer,
  select: (name: string) => boolean,
  limits: ZipLimits,
): ZipEntry[] {
  // End of central directory: 22 bytes plus a comment of up to 65,535 bytes, at the end of the file.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--)
    if (buf.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  if (eocd < 0) throw new ZipError('not a zip archive (no end of central directory)');
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset === 0xffffffff || count === 0xffff)
    throw new ZipError('ZIP64 archives are not supported');

  const out: ZipEntry[] = [];
  let total = 0;
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CENTRAL)
      throw new ZipError('malformed central directory');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compressed = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commentLen;

    const usable =
      !name.endsWith('/') &&
      (flags & 1) === 0 && // not encrypted
      (method === 0 || method === 8) &&
      compressed !== 0xffffffff &&
      size !== 0xffffffff;
    if (!usable || !select(name)) continue;
    if (out.length >= limits.maxEntries)
      throw new ZipError(`more than ${limits.maxEntries} report files`, true);
    if (total + size > limits.maxTotalBytes)
      throw new ZipError(`reports exceed ${limits.maxTotalBytes} bytes unzipped`, true);

    if (local + 30 > buf.length || buf.readUInt32LE(local) !== LOCAL)
      throw new ZipError('malformed local header');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    if (start + compressed > buf.length) throw new ZipError('truncated entry');
    const raw = buf.subarray(start, start + compressed);
    let data: Buffer;
    if (method === 0) data = Buffer.from(raw);
    else
      try {
        // The declared size can lie: inflation itself is capped by the remaining budget.
        data = inflateRawSync(raw, { maxOutputLength: Math.max(1, limits.maxTotalBytes - total) });
      } catch (e) {
        if (e instanceof RangeError)
          throw new ZipError(`reports exceed ${limits.maxTotalBytes} bytes unzipped`, true);
        throw new ZipError('corrupt deflate data');
      }
    if (data.length !== size) throw new ZipError('entry size does not match the directory');
    total += data.length;
    out.push({ name, data });
  }
  return out;
}
