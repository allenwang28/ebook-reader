// node --experimental-strip-types --test src/lib/library/upload.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flushPendingUploads, uploadOrQueue } from './upload.ts';

function makeDeps({ local = {}, replicate = async () => '', pending = [] } = {}) {
  const pendingSet = new Set(pending);
  const calls = [];
  const deps = {
    findLocalBook: async (title) => local[title],
    replicateToFedora: async (ctx) => {
      calls.push(ctx);
      return replicate(ctx);
    },
    addPending: async (title) => {
      pendingSet.add(title);
    },
    removePending: async (title) => {
      pendingSet.delete(title);
    },
    listPending: async () => [...pendingSet]
  };
  return { deps, calls, pending: () => [...pendingSet].sort() };
}

const cover = new Blob(['img'], { type: 'image/jpeg' });

test('success uploads with id and cover, nothing pending', async () => {
  const { deps, calls, pending } = makeDeps({ local: { A: { id: 7, coverImage: cover } } });
  assert.equal(await uploadOrQueue('A', deps), 'uploaded');
  assert.deepEqual(calls, [{ id: 7, title: 'A', imagePath: cover }]);
  assert.deepEqual(pending(), []);
});

test('success clears a stale pending entry for the same title', async () => {
  const { deps, pending } = makeDeps({ local: { A: { id: 1 } }, pending: ['A'] });
  assert.equal(await uploadOrQueue('A', deps), 'uploaded');
  assert.deepEqual(pending(), []);
});

test('a non-empty ttsu error string queues the title', async () => {
  const { deps, pending } = makeDeps({
    local: { A: { id: 1 } },
    replicate: async () => 'Error Processing A: offline'
  });
  assert.equal(await uploadOrQueue('A', deps), 'queued');
  assert.deepEqual(pending(), ['A']);
});

test('a throw queues the title', async () => {
  const { deps, pending } = makeDeps({
    local: { A: { id: 1 } },
    replicate: async () => {
      throw new TypeError('Failed to fetch');
    }
  });
  assert.equal(await uploadOrQueue('A', deps), 'queued');
  assert.deepEqual(pending(), ['A']);
});

test('flush uploads each pending title once and removes it', async () => {
  const { deps, calls, pending } = makeDeps({
    local: { A: { id: 1, coverImage: cover }, B: { id: 2 } },
    pending: ['A', 'B']
  });
  assert.equal(await flushPendingUploads(deps), 2);
  assert.deepEqual(
    calls.map((c) => c.title).sort(),
    ['A', 'B']
  );
  assert.equal(calls.find((c) => c.title === 'A').imagePath, cover);
  assert.deepEqual(pending(), []);
});

test('flush keeps titles that fail and counts only successes', async () => {
  const { deps, pending } = makeDeps({
    local: { A: { id: 1 }, B: { id: 2 } },
    pending: ['A', 'B'],
    replicate: async (ctx) => (ctx.title === 'A' ? 'boom' : '')
  });
  assert.equal(await flushPendingUploads(deps), 1);
  assert.deepEqual(pending(), ['A']);
});

test('flush drops titles no longer on this device without uploading', async () => {
  const { deps, calls, pending } = makeDeps({ local: {}, pending: ['Gone'] });
  assert.equal(await flushPendingUploads(deps), 0);
  assert.deepEqual(calls, []);
  assert.deepEqual(pending(), []);
});

test('concurrent flushes do not double-upload', async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const { deps, calls, pending } = makeDeps({
    local: { A: { id: 1 }, B: { id: 2 } },
    pending: ['A', 'B'],
    replicate: async () => {
      await gate;
      return '';
    }
  });
  const first = flushPendingUploads(deps);
  const second = flushPendingUploads(deps);
  release();
  assert.deepEqual(await Promise.all([first, second]), [2, 2]);
  assert.equal(calls.length, 2);
  assert.deepEqual(pending(), []);
});

test('a flush after the previous one finished runs again', async () => {
  const { deps, calls } = makeDeps({ local: { A: { id: 1 } }, pending: ['A'] });
  await flushPendingUploads(deps);
  await deps.addPending('A');
  assert.equal(await flushPendingUploads(deps), 1);
  assert.equal(calls.length, 2);
});
