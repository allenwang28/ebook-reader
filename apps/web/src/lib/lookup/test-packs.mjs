// Test helper: synthetic lookup-pack zips built in memory (same layout as scripts/build-lookup-pack.py).
import { BlobWriter, TextReader, Uint8ArrayReader, ZipWriter } from '@zip.js/zip.js';
import { fnv1_32, fnv1a32, shardName, shardOf } from './hash.ts';
import { savePack } from '../dictionaries/storage.ts';

export function bloomBytes(keys, hashes = 7) {
  const nbits = Math.ceil((Math.max(keys.length, 1) * 10) / 8) * 8;
  const bits = new Uint8Array(nbits / 8);
  for (const key of keys) {
    const h1 = fnv1a32(key);
    const h2 = (fnv1_32(key) | 1) >>> 0;
    for (let i = 0; i < hashes; i += 1) {
      const p = ((h1 + Math.imul(i, h2)) >>> 0) % nbits;
      bits[p >> 3] |= 1 << (p & 7);
    }
  }
  return { bits, nbits };
}

/**
 * entries: { key: { e?, r?, x? } }. Options: shards (default 16), tags (default {}; null omits tags.json),
 * bloom ('exact' | 'all' forces every bit set), noMeta (old raw-pack shape), format, maxKeyLength.
 */
export async function makeLookupZip({
  id,
  kind = 'terms',
  title = id,
  revision = '1+lookup1',
  attribution = 'test',
  entries = {},
  tags = {},
  shards = 16,
  bloom = 'exact',
  noMeta = false,
  format = 1,
  maxKeyLength
}) {
  const keys = Object.keys(entries);
  const { bits, nbits } = bloomBytes(keys);
  if (bloom === 'all') bits.fill(0xff);
  const shardObjs = new Map();
  for (const key of keys) {
    const name = shardName(shardOf(key, shards), shards);
    if (!shardObjs.has(name)) shardObjs.set(name, {});
    shardObjs.get(name)[key] = entries[key];
  }
  const meta = {
    format,
    kind,
    id,
    title,
    revision,
    attribution,
    shards,
    hash: 'fnv1a32-utf8',
    maxKeyLength: maxKeyLength ?? Math.max(1, ...keys.map((k) => [...k].length)),
    bloom: { bits: nbits, hashes: 7 }
  };
  const writer = new ZipWriter(new BlobWriter('application/zip'), { useWebWorkers: false });
  if (noMeta) {
    await writer.add('index.json', new TextReader(JSON.stringify({ title, revision })));
  } else {
    await writer.add('meta.json', new TextReader(JSON.stringify(meta)));
    await writer.add('bloom.bin', new Uint8ArrayReader(bits));
    for (const [name, obj] of shardObjs) await writer.add(name, new TextReader(JSON.stringify(obj)));
    if (tags !== null) await writer.add('tags.json', new TextReader(JSON.stringify(tags)));
  }
  return writer.close();
}

export async function sha256Of(blob) {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Builds a lookup zip and saves it through storage.ts; returns { blob, sha256, pack }. */
export async function savePackFromZip(opts) {
  const blob = await makeLookupZip(opts);
  const sha256 = await sha256Of(blob);
  const pack = {
    id: opts.id,
    title: opts.title ?? opts.id,
    sourceLanguage: 'ja',
    targetLanguage: 'en',
    revision: opts.revision ?? '1+lookup1',
    bytes: blob.size,
    sha256,
    attribution: 'test'
  };
  await savePack(pack, blob);
  return { blob, sha256, pack };
}
