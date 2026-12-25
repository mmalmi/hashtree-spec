// Zero-dependency strict Hashtree manifest decoder and path resolver
// matching specs/directory-manifests.md and specs/chunked-files-and-fanout.md.

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
const utf8Encoder = new TextEncoder();

export const LINK_BLOB = 0;
export const LINK_FILE = 1;
export const LINK_DIR = 2;
export const LINK_FANOUT = 3;

const DEFAULT_MAX_DEPTH = 32;
const DEFAULT_MAX_MANIFEST_BYTES = 1024 * 1024;
const DEFAULT_MAX_MANIFESTS = 256;

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

export function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += HEX[bytes[i]];
  return out;
}

export function compareUtf8(a, b) {
  const ab = utf8Encoder.encode(a);
  const bb = utf8Encoder.encode(b);
  const len = Math.min(ab.length, bb.length);
  for (let i = 0; i < len; i++) {
    if (ab[i] !== bb[i]) return ab[i] - bb[i];
  }
  return ab.length - bb.length;
}

class MsgPackReader {
  constructor(bytes) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.offset = 0;
  }

  readByte() {
    if (this.offset >= this.bytes.length) throw new Error('Unexpected end of MessagePack');
    return this.bytes[this.offset++];
  }

  readSlice(length) {
    if (this.offset + length > this.bytes.length) throw new Error('Unexpected end of MessagePack');
    const slice = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return slice;
  }

  readUint16() {
    if (this.offset + 2 > this.bytes.length) throw new Error('Unexpected end of MessagePack');
    const v = this.view.getUint16(this.offset);
    this.offset += 2;
    return v;
  }

  readUint32() {
    if (this.offset + 4 > this.bytes.length) throw new Error('Unexpected end of MessagePack');
    const v = this.view.getUint32(this.offset);
    this.offset += 4;
    return v;
  }

  readValue(depth = 0) {
    if (depth > 32) throw new Error('MessagePack nesting too deep');
    const b = this.readByte();
    if (b <= 0x7f) return b;
    if (b >= 0xe0) return b - 256;
    if ((b & 0xf0) === 0x80) return this.readMap(b & 0x0f, depth + 1);
    if ((b & 0xf0) === 0x90) return this.readArray(b & 0x0f, depth + 1);
    if ((b & 0xe0) === 0xa0) return this.readString(b & 0x1f);

    switch (b) {
      case 0xc0: return null;
      case 0xc2: return false;
      case 0xc3: return true;
      case 0xc4: return this.readSlice(this.readByte());
      case 0xc5: return this.readSlice(this.readUint16());
      case 0xc6: return this.readSlice(this.readUint32());
      case 0xca: {
        if (this.offset + 4 > this.bytes.length) throw new Error('Unexpected end of MessagePack');
        const v = this.view.getFloat32(this.offset);
        this.offset += 4;
        if (!Number.isFinite(v)) throw new Error('Non-finite float in MessagePack');
        return v;
      }
      case 0xcb: {
        if (this.offset + 8 > this.bytes.length) throw new Error('Unexpected end of MessagePack');
        const v = this.view.getFloat64(this.offset);
        this.offset += 8;
        if (!Number.isFinite(v)) throw new Error('Non-finite float in MessagePack');
        return v;
      }
      case 0xcc: return this.readByte();
      case 0xcd: return this.readUint16();
      case 0xce: return this.readUint32();
      case 0xcf: {
        if (this.offset + 8 > this.bytes.length) throw new Error('Unexpected end of MessagePack');
        const v = this.view.getBigUint64(this.offset);
        this.offset += 8;
        return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v;
      }
      case 0xd0: {
        const v = this.readByte();
        return v >= 128 ? v - 256 : v;
      }
      case 0xd1: {
        if (this.offset + 2 > this.bytes.length) throw new Error('Unexpected end of MessagePack');
        const v = this.view.getInt16(this.offset);
        this.offset += 2;
        return v;
      }
      case 0xd2: {
        if (this.offset + 4 > this.bytes.length) throw new Error('Unexpected end of MessagePack');
        const v = this.view.getInt32(this.offset);
        this.offset += 4;
        return v;
      }
      case 0xd3: {
        if (this.offset + 8 > this.bytes.length) throw new Error('Unexpected end of MessagePack');
        const v = this.view.getBigInt64(this.offset);
        this.offset += 8;
        return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v;
      }
      case 0xd9: return this.readString(this.readByte());
      case 0xda: return this.readString(this.readUint16());
      case 0xdb: return this.readString(this.readUint32());
      case 0xdc: return this.readArray(this.readUint16(), depth + 1);
      case 0xdd: return this.readArray(this.readUint32(), depth + 1);
      case 0xde: return this.readMap(this.readUint16(), depth + 1);
      case 0xdf: return this.readMap(this.readUint32(), depth + 1);
      default:
        throw new Error(`Unsupported MessagePack type 0x${b.toString(16)}`);
    }
  }

  readString(length) {
    return utf8Decoder.decode(this.readSlice(length));
  }

  readArray(length, depth) {
    const out = new Array(length);
    for (let i = 0; i < length; i++) out[i] = this.readValue(depth);
    return out;
  }

  readMap(length, depth) {
    const map = new Map();
    for (let i = 0; i < length; i++) {
      const key = this.readValue(depth);
      if (typeof key !== 'string') throw new Error('Map key must be a UTF-8 string');
      if (map.has(key)) throw new Error(`Duplicate map key: ${key}`);
      map.set(key, this.readValue(depth));
    }
    return map;
  }
}

function validateMetadata(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Non-finite metadata number');
    return value;
  }
  if (typeof value === 'bigint') return value;
  if (Array.isArray(value)) return value.map(validateMetadata);
  if (value instanceof Map) {
    const out = Object.create(null);
    for (const [k, v] of value.entries()) out[k] = validateMetadata(v);
    return out;
  }
  throw new Error('Unsupported metadata value type');
}

function validateEntryName(name) {
  if (typeof name !== 'string' || name.length === 0) {
    throw new Error('Directory entry name must be a non-empty string');
  }
  if (name === '.' || name === '..' || name.includes('/') || name.includes('\0')) {
    throw new Error(`Invalid directory entry name: ${JSON.stringify(name)}`);
  }
}

function asNonNegativeSize(value) {
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 0) throw new Error('Invalid link size');
    return value;
  }
  if (typeof value === 'bigint') {
    if (value < 0n) throw new Error('Invalid link size');
    return value;
  }
  throw new Error('Link size must be an unsigned integer');
}

function asPositiveInt(value, label) {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value;
  if (typeof value === 'bigint' && value > 0n) return value;
  throw new Error(`${label} must be a positive integer`);
}

export function decodeManifest(bytes, options = {}) {
  const { allowEncrypted = true } = options;
  if (!(bytes instanceof Uint8Array)) throw new Error('Manifest bytes must be Uint8Array');
  const reader = new MsgPackReader(bytes);
  const root = reader.readValue();
  if (reader.offset !== bytes.length) throw new Error('Trailing bytes after manifest');
  if (!(root instanceof Map)) throw new Error('Manifest root must be a map');

  for (const key of root.keys()) {
    if (key !== 'l' && key !== 't') throw new Error(`Unknown root field: ${key}`);
  }
  const nodeType = root.get('t');
  if (nodeType !== LINK_FILE && nodeType !== LINK_DIR && nodeType !== LINK_FANOUT) {
    throw new Error(`Unsupported manifest node type: ${String(nodeType)}`);
  }
  const rawLinks = root.get('l');
  if (!Array.isArray(rawLinks)) throw new Error('Manifest links field must be an array');

  const seenNames = new Set();
  let prevLast = null;
  const links = rawLinks.map((entry) => {
    if (!(entry instanceof Map)) throw new Error('Link must be a map');
    for (const key of entry.keys()) {
      if (!['h', 'k', 'm', 'n', 's', 't'].includes(key)) {
        throw new Error(`Unknown link field: ${key}`);
      }
    }
    const rawHash = entry.get('h');
    if (!(rawHash instanceof Uint8Array) || rawHash.length !== 32) {
      throw new Error('Link hash must be 32-byte binary');
    }
    const link = {
      h: bytesToHex(rawHash),
      s: asNonNegativeSize(entry.get('s')),
      t: entry.get('t'),
    };
    if (link.t !== LINK_BLOB && link.t !== LINK_FILE && link.t !== LINK_DIR && link.t !== LINK_FANOUT) {
      throw new Error(`Unsupported link type: ${String(link.t)}`);
    }
    if (entry.has('k')) {
      if (!allowEncrypted) throw new Error('Encrypted links are not permitted');
      const rawKey = entry.get('k');
      if (!(rawKey instanceof Uint8Array) || (rawKey.length !== 32 && rawKey.length !== 33)) {
        throw new Error('Link key must be 32-byte or 33-byte binary');
      }
      if (rawKey.length === 33 && ![1, 2, 3, 4].includes(rawKey[0])) {
        throw new Error(`Unsupported encryption suite: ${rawKey[0]}`);
      }
      if (rawKey.length === 33 && (rawKey[0] === 3 || rawKey[0] === 4) && link.t !== LINK_BLOB) {
        throw new Error('Compressed encryption suites are only allowed on leaf blob links');
      }
      link.k = bytesToHex(rawKey);
    }
    if (entry.has('m')) {
      const rawMeta = entry.get('m');
      if (!(rawMeta instanceof Map)) throw new Error('Link metadata must be a map');
      link.m = validateMetadata(rawMeta);
    }
    if (entry.has('n')) {
      if (nodeType !== LINK_DIR) throw new Error('Only directory manifests may contain named links');
      const name = entry.get('n');
      validateEntryName(name);
      if (seenNames.has(name)) throw new Error(`Duplicate directory entry name: ${name}`);
      seenNames.add(name);
      link.n = name;
    } else if (nodeType === LINK_DIR) {
      throw new Error('Directory manifest links must include name');
    }

    if (nodeType === LINK_FILE && link.t !== LINK_BLOB && link.t !== LINK_FILE) {
      throw new Error(`Invalid file manifest child type: ${link.t}`);
    }
    if (nodeType === LINK_FANOUT) {
      if (link.t !== LINK_DIR && link.t !== LINK_FANOUT) {
        throw new Error(`Invalid fanout child type: ${link.t}`);
      }
      if (!link.m) throw new Error('Fanout links must include metadata');
      asPositiveInt(link.m.count, 'Fanout count');
      if (typeof link.m.first !== 'string' || typeof link.m.last !== 'string') {
        throw new Error('Fanout bounds must be strings');
      }
      validateEntryName(link.m.first);
      validateEntryName(link.m.last);
      if (compareUtf8(link.m.first, link.m.last) > 0) {
        throw new Error('Fanout link first bound exceeds last bound');
      }
      if (prevLast !== null && compareUtf8(prevLast, link.m.first) >= 0) {
        throw new Error('Fanout bounds must be strictly ascending and non-overlapping');
      }
      prevLast = link.m.last;
    }
    return link;
  });

  return { l: links, t: nodeType };
}

export async function resolvePath(rootHash, path, fetchVerifiedBlob, options = {}) {
  const {
    allowEncrypted = false,
    maxDepth = DEFAULT_MAX_DEPTH,
    maxManifestBytes = DEFAULT_MAX_MANIFEST_BYTES,
    maxManifests = DEFAULT_MAX_MANIFESTS,
  } = options;

  const segments = path.split('/').filter((s) => s.length > 0);
  let manifestsLoaded = 0;

  async function loadNode(hash, expectedTypes) {
    if (++manifestsLoaded > maxManifests) throw new Error('Manifest traversal limit exceeded');
    const bytes = await fetchVerifiedBlob(hash);
    if (!bytes) return null;
    if (bytes.length > maxManifestBytes) throw new Error('Manifest exceeds size limit');
    const node = decodeManifest(bytes, { allowEncrypted });
    if (!expectedTypes.includes(node.t)) {
      throw new Error(`Unexpected manifest node type ${node.t}`);
    }
    return node;
  }

  async function lookupInDir(hash, segment, depth) {
    if (depth > maxDepth) throw new Error('Directory traversal depth exceeded');
    const node = await loadNode(hash, [LINK_DIR, LINK_FANOUT]);
    if (!node) return null;
    if (node.t === LINK_DIR) {
      return node.l.find((link) => link.n === segment) ?? null;
    }
    for (const child of node.l) {
      if (compareUtf8(segment, child.m.first) >= 0 && compareUtf8(segment, child.m.last) <= 0) {
        return lookupInDir(child.h, segment, depth + 1);
      }
    }
    return null;
  }

  if (segments.length === 0) {
    const rootNode = await loadNode(rootHash, [LINK_DIR, LINK_FANOUT]);
    return rootNode ? { h: rootHash, s: 0, t: rootNode.t } : null;
  }

  let currentHash = rootHash;
  let currentLink = null;
  for (let i = 0; i < segments.length; i++) {
    validateEntryName(segments[i]);
    currentLink = await lookupInDir(currentHash, segments[i], i);
    if (!currentLink) return null;
    if (i < segments.length - 1) {
      if (currentLink.t !== LINK_DIR && currentLink.t !== LINK_FANOUT) return null;
      currentHash = currentLink.h;
    }
  }
  return currentLink;
}

export async function collectFileChunks(fileLink, fetchVerifiedBlob, options = {}) {
  const {
    allowEncrypted = false,
    maxDepth = DEFAULT_MAX_DEPTH,
    maxManifestBytes = DEFAULT_MAX_MANIFEST_BYTES,
    maxManifests = DEFAULT_MAX_MANIFESTS,
  } = options;

  if (fileLink.t === LINK_BLOB) return [{ h: fileLink.h, s: fileLink.s }];
  if (fileLink.t !== LINK_FILE) throw new Error(`Not a file link: type ${fileLink.t}`);

  let manifestsLoaded = 0;
  const chunks = [];

  async function walk(hash, depth) {
    if (depth > maxDepth) throw new Error('File manifest depth exceeded');
    if (++manifestsLoaded > maxManifests) throw new Error('Manifest traversal limit exceeded');
    const bytes = await fetchVerifiedBlob(hash);
    if (!bytes) throw new Error(`Missing file manifest blob ${hash}`);
    if (bytes.length > maxManifestBytes) throw new Error('Manifest exceeds size limit');
    const node = decodeManifest(bytes, { allowEncrypted });
    if (node.t !== LINK_FILE) throw new Error(`Expected file manifest, got type ${node.t}`);
    for (const child of node.l) {
      if (child.t === LINK_BLOB) chunks.push({ h: child.h, s: child.s });
      else if (child.t === LINK_FILE) await walk(child.h, depth + 1);
    }
  }

  await walk(fileLink.h, 0);
  return chunks;
}
