import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
// node: prefix: vite.main.config.ts externalizes only the builtins it lists and /^node:/; any other
// builtin is bundled as an empty module, and its calls fail at run time
import * as zlib from 'node:zlib';

/**
 * CRX3 packages from the Chrome Web Store, checked as Chrome checks them
 * (components/crx_file/crx_verifier.cc, format CRX3_WITH_PUBLISHER_PROOF), and unzipped.
 *
 * electron-chrome-web-store reads a CRX without verifying any signature: it takes the key whose
 * hash is the declared ID and trusts the rest to TLS. Here every proof in the header must verify
 * over the signed data and the archive, one of them must be the developer's key (the one the
 * extension ID is the hash of), and one must be the Web Store's publisher key, so the package is
 * one Google published for that extension.
 *
 * File layout: "Cr24", version 3, header size, header (protobuf CrxFileHeader), zip archive.
 * Signatures cover "CRX3 SignedData\0", the signed header's size, the signed header, the archive.
 */

/** SHA-256 of the Web Store's publisher key (kPublisherKeyHash in crx_verifier.cc). */
const PUBLISHER_KEY_HASH = Buffer.from('61f7f2a6bfcf74cd0bc1fe2497cc9b04254c658f79f2145392867ea8366367cf', 'hex');
const SIGNATURE_CONTEXT = Buffer.from('CRX3 SignedData\x00', 'latin1');

export interface VerifiedCrx {
  id: string;
  /** The developer's public key, base64 DER SPKI: the manifest's `key`, which gives the ID when loaded unpacked. */
  publicKey: string;
  archive: Buffer;
}

/** Extension ID from 16 bytes of hash: hex digits 0–f written as letters a–p. */
function idFromHash(hash: Buffer): string {
  return [...hash.subarray(0, 16).toString('hex')].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

/* ────── Protobuf, the few fields CRX3 uses ────── */

/** Length-delimited fields of a message, by field number; other wire types are skipped. */
function protoFields(buf: Buffer): Map<number, Buffer[]> {
  const fields = new Map<number, Buffer[]>();
  let pos = 0;
  const varint = (): number => {
    let result = 0;
    for (let shift = 0; ; shift += 7) {
      if (pos >= buf.length || shift > 49) throw new Error('CRX header: bad varint');
      const byte = buf[pos++];
      result += (byte & 0x7f) * 2 ** shift;
      if (!(byte & 0x80)) return result;
    }
  };
  while (pos < buf.length) {
    const key = varint();
    const field = Math.floor(key / 8);
    switch (key & 7) {
      case 0:
        varint();
        break;
      case 1:
        pos += 8;
        break;
      case 5:
        pos += 4;
        break;
      case 2: {
        const len = varint();
        if (pos + len > buf.length) throw new Error('CRX header: field past its end');
        const list = fields.get(field) ?? [];
        list.push(buf.subarray(pos, pos + len));
        fields.set(field, list);
        pos += len;
        break;
      }
      default:
        throw new Error('CRX header: unknown wire type');
    }
  }
  if (pos > buf.length) throw new Error('CRX header: truncated');
  return fields;
}

/* ────── Verification ────── */

/**
 * Verify a CRX3 file as a Web Store package of `expectedId`.
 * Throws with the reason when anything does not hold.
 */
export function verifyCrx(file: Buffer, expectedId: string): VerifiedCrx {
  if (file.length < 12 || file.toString('latin1', 0, 4) !== 'Cr24') throw new Error('not a CRX file');
  const version = file.readUInt32LE(4);
  if (version !== 3) throw new Error(`CRX version ${version} is not accepted, only 3`);
  const headerSize = file.readUInt32LE(8);
  if (12 + headerSize > file.length) throw new Error('CRX header past the end of the file');
  const header = file.subarray(12, 12 + headerSize);
  const archive = file.subarray(12 + headerSize);
  // As Chrome does: a zip end-of-central-directory token in the header could confuse unzipping
  if (header.includes(Buffer.from('PK\x05\x06', 'latin1')) || header.includes(Buffer.from('PK\x06\x07', 'latin1'))) {
    throw new Error('CRX header contains a zip token');
  }

  // CrxFileHeader: 2 sha256_with_rsa, 3 sha256_with_ecdsa, 10000 signed_header_data
  const fields = protoFields(header);
  const signedHeader = fields.get(10000)?.[0];
  if (!signedHeader) throw new Error('CRX has no signed header');
  const crxId = protoFields(signedHeader).get(1)?.[0]; // SignedData: 1 crx_id
  if (!crxId || crxId.length !== 16) throw new Error('CRX has no ID');
  const declaredId = idFromHash(crxId);
  if (declaredId !== expectedId) throw new Error(`CRX is for ${declaredId}, not ${expectedId}`);

  const sizeOctets = Buffer.alloc(4);
  sizeOctets.writeUInt32LE(signedHeader.length);
  const signed = Buffer.concat([SIGNATURE_CONTEXT, sizeOctets, signedHeader, archive]);

  let developerKey: Buffer | undefined;
  let publisherSigned = false;
  let proofs = 0;
  for (const [field, keyType] of [[2, 'rsa'], [3, 'ec']] as const) {
    for (const proof of fields.get(field) ?? []) {
      const parts = protoFields(proof); // AsymmetricKeyProof: 1 public_key, 2 signature
      const key = parts.get(1)?.[0];
      const signature = parts.get(2)?.[0];
      if (!key || !signature) throw new Error('CRX proof without key or signature');
      const publicKey = crypto.createPublicKey({ key, format: 'der', type: 'spki' });
      if (publicKey.asymmetricKeyType !== keyType) throw new Error(`CRX proof key is not ${keyType}`);
      if (!crypto.verify('sha256', signed, publicKey, signature)) throw new Error('CRX signature does not verify');
      proofs++;
      const keyHash = crypto.createHash('sha256').update(key).digest();
      if (idFromHash(keyHash) === declaredId) developerKey = key;
      if (keyHash.equals(PUBLISHER_KEY_HASH)) publisherSigned = true;
    }
  }
  if (proofs === 0) throw new Error('CRX is not signed');
  if (!developerKey) throw new Error("CRX lacks the developer's signature");
  if (!publisherSigned) throw new Error("CRX lacks the Chrome Web Store's signature");
  return { id: declaredId, publicKey: developerKey.toString('base64'), archive };
}

/* ────── Unzipping ────── */

/** Unzipped size allowed for one extension. */
const MAX_UNZIPPED_BYTES = 1024 * 1024 * 1024;

/** A zip entry's path inside `dest`, or an error for anything that would leave it. */
function entryPath(dest: string, name: string): string {
  if (!name || name.includes('\\') || name.includes('\0') || name.startsWith('/') || /^[a-zA-Z]:/.test(name)) {
    throw new Error(`zip entry with a bad name: ${JSON.stringify(name)}`);
  }
  const parts = name.split('/').filter((p) => p !== '' && p !== '.');
  if (parts.some((p) => p === '..')) throw new Error(`zip entry outside the folder: ${JSON.stringify(name)}`);
  const target = path.join(dest, ...parts);
  if (target !== dest && !target.startsWith(dest + path.sep)) throw new Error(`zip entry outside the folder: ${JSON.stringify(name)}`);
  return target;
}

interface ZipEntry {
  name: string;
  /** Uncompressed size, as the central directory says. */
  size: number;
  isDirectory: boolean;
  /** Inflated contents, checked against the size and CRC-32 of the entry. */
  read(): Buffer;
}

/** The entries of a zip archive. Only stored and deflated entries, no zip64, no encryption. */
function* zipEntries(archive: Buffer): Generator<ZipEntry> {
  // End of central directory: 22 bytes plus a comment of up to 64 KB, at the end
  let eocd = -1;
  for (let i = archive.length - 22; i >= Math.max(0, archive.length - 22 - 0xffff); i--) {
    if (archive.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('zip: no end of central directory');
  const count = archive.readUInt16LE(eocd + 10);
  const cdSize = archive.readUInt32LE(eocd + 12);
  const cdOffset = archive.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error('zip64 is not supported');
  if (cdOffset + cdSize > eocd) throw new Error('zip: central directory out of range');

  let pos = cdOffset;
  for (let n = 0; n < count; n++) {
    if (pos + 46 > eocd || archive.readUInt32LE(pos) !== 0x02014b50) throw new Error('zip: bad central directory entry');
    const flags = archive.readUInt16LE(pos + 8);
    const method = archive.readUInt16LE(pos + 10);
    const crc = archive.readUInt32LE(pos + 16);
    const compressedSize = archive.readUInt32LE(pos + 20);
    const size = archive.readUInt32LE(pos + 24);
    const nameLength = archive.readUInt16LE(pos + 28);
    const extraLength = archive.readUInt16LE(pos + 30);
    const commentLength = archive.readUInt16LE(pos + 32);
    const localOffset = archive.readUInt32LE(pos + 42);
    const name = archive.toString(flags & 0x800 ? 'utf8' : 'latin1', pos + 46, pos + 46 + nameLength);
    pos += 46 + nameLength + extraLength + commentLength;

    if (flags & 1) throw new Error('zip: encrypted entries are not supported');
    if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) throw new Error('zip64 is not supported');
    if (method !== 0 && method !== 8) throw new Error(`zip: compression method ${method} is not supported`);
    yield {
      name,
      size,
      isDirectory: name.endsWith('/'),
      read() {
        if (localOffset + 30 > archive.length || archive.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('zip: bad local header');
        const dataStart = localOffset + 30 + archive.readUInt16LE(localOffset + 26) + archive.readUInt16LE(localOffset + 28);
        if (dataStart + compressedSize > archive.length) throw new Error('zip: entry past the end');
        const raw = archive.subarray(dataStart, dataStart + compressedSize);
        const data = method === 0 ? raw : zlib.inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) });
        if (data.length !== size || zlib.crc32(data) !== crc) throw new Error(`zip: ${name} is damaged`);
        return data;
      },
    };
  }
}

/** One file of a zip archive by its exact name, or undefined. */
export function readZipFile(archive: Buffer, name: string): Buffer | undefined {
  for (const entry of zipEntries(archive)) {
    if (entry.name === name && !entry.isDirectory) return entry.read();
  }
  return undefined;
}

/**
 * Unzip `archive` into the empty or missing folder `dest`. Symlinks come out as plain files;
 * a name that would land outside `dest` fails the whole archive.
 */
export async function unzipTo(archive: Buffer, dest: string): Promise<void> {
  await fs.promises.mkdir(dest, { recursive: true });
  let total = 0;
  for (const entry of zipEntries(archive)) {
    const target = entryPath(dest, entry.name);
    if (entry.isDirectory) {
      await fs.promises.mkdir(target, { recursive: true });
      continue;
    }
    total += entry.size;
    if (total > MAX_UNZIPPED_BYTES) throw new Error('zip: unpacks to more than 1 GB');
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    await fs.promises.writeFile(target, entry.read());
  }
}
