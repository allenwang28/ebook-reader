import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fnv1a32, fnv1_32, shardOf, shardName, Bloom } from './hash.ts';

const V = JSON.parse(readFileSync(new URL('./hash-vectors.json', import.meta.url), 'utf8'));

test('vectors match Python', () => {
  for (const [k, v] of Object.entries(V.fnv1a32)) assert.equal(fnv1a32(k), v, k);
  for (const [k, v] of Object.entries(V.fnv1_32)) assert.equal(fnv1_32(k), v, k);
  assert.ok(Object.values(V.fnv1_32).some((v) => v >= 2 ** 31));
  for (const [k, s, n] of V.shard_of) assert.equal(shardOf(k, s), n, `${k}/${s}`);
  const bytes = Uint8Array.from(Buffer.from(V.bloom.bytes_hex, 'hex'));
  const bloom = new Bloom(bytes, V.bloom.nbits, V.bloom.hashes);
  for (const k of V.bloom.keys) assert.equal(bloom.has(k), true, k);
  assert.equal(bloom.has('これは入っていない長い文字列'), false);
});

test('shardName digits', () => {
  assert.equal(shardName(7, 16), 's/0007.json');
  assert.equal(shardName(7, 16384), 's/00007.json');
});
