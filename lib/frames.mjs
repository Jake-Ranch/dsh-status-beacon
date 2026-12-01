/**
 * Minimal Zstandard frame geometry (RFC 8878), enough to split a byte stream
 * into complete frames before decompressing each one.
 */

export const ZSTD_FRAME_MAGIC = 0xfd2fb528;
const SKIPPABLE_MASK = 0xfffffff0;
const SKIPPABLE_MAGIC = 0x184d2a50;

export function isSkippable(magic) {
  return (magic & SKIPPABLE_MASK) === SKIPPABLE_MAGIC;
}

/**
 * Byte length of the complete zstd frame starting at off, or -1 when the
 * buffer does not yet contain the whole frame.
 * @param {Buffer} buf
 * @param {number} off
 */
export function frameLength(buf, off) {
  if (buf.length - off < 4) return -1;
  const magic = buf.readUInt32LE(off);
  if (isSkippable(magic)) {
    if (buf.length - off < 8) return -1;
    return 8 + buf.readUInt32LE(off + 4);
  }
  if (magic !== ZSTD_FRAME_MAGIC) return -1;

  let p = off + 4;
  if (p >= buf.length) return -1;
  const fhd = buf[p++];
  const fcsFlag = fhd >> 6;
  const singleSegment = (fhd >> 5) & 1;
  const checksum = (fhd >> 2) & 1;
  const dictFlag = fhd & 3;

  if (!singleSegment) p += 1;
  p += [0, 1, 2, 4][dictFlag];
  p += [singleSegment ? 1 : 0, 2, 4, 8][fcsFlag];

  for (;;) {
    if (buf.length - p < 3) return -1;
    const header = buf[p] | (buf[p + 1] << 8) | (buf[p + 2] << 16);
    const last = header & 1;
    const type = (header >> 1) & 3;
    const size = header >>> 3;
    p += 3;
    if (type === 3) return -1;
    p += type === 1 ? 1 : size;
    if (p > buf.length) return -1;
    if (last) break;
  }
  if (checksum) p += 4;
  if (p > buf.length) return -1;
  return p - off;
}

/** Index of the next frame magic at/after from, or -1. */
export function findMagic(buf, from = 0) {
  for (let i = Math.max(0, from); i + 4 <= buf.length; i++) {
    const magic = buf.readUInt32LE(i);
    if (magic === ZSTD_FRAME_MAGIC || isSkippable(magic)) return i;
  }
  return -1;
}
