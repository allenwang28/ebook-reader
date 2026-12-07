import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FedoraUnreachable,
  LIST_TIMEOUT_MS,
  desanitizeTitle,
  fetchListing,
  mergeLibrary
} from './list.ts';

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function makeDeps(routes, extra = {}) {
  const timers = [];
  const calls = [];
  const deps = {
    fetch: async (url, init) => {
      calls.push({ url, init });
      const route = routes[url];
      if (typeof route === 'function') return route(init);
      if (route instanceof Error) throw route;
      return route;
    },
    setTimeout: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length - 1;
    },
    clearTimeout: () => {},
    now: () => 1234,
    ...extra
  };
  return { deps, timers, calls };
}

const LIST = {
  titles: [
    { name: 'Alpha', files: ['bookdata_1_6_100_1.zip', 'bookdata_1_6_99_1.zip', 'progress_1_6_555_0.5.json', 'statistics_1_6_10.json', 'statistics_1_6_9.json'], bytes: 4200 },
    { name: 'ProgressOnly', files: ['progress_1_6_9_0.1.json'], bytes: null },
    { name: 'NoStats', files: ['bookdata_1_6_1_1.zip'], bytes: null }
  ],
  root: []
};
const CATALOG = { books: [{ title: 'Dropped', file: 'd.epub', bytes: 10, sha256: 'abc', cover: null }] };

test('fetchListing populates uploaded entries and dropped catalog', async () => {
  const { deps, calls } = makeDeps({ '/api/list': json(LIST), '/library/catalog.json': json(CATALOG) });
  const listing = await fetchListing(deps);
  assert.equal(listing.fetchedAt, 1234);
  assert.deepEqual(listing.uploaded.map((u) => u.folder), ['Alpha', 'NoStats']);
  assert.deepEqual(listing.uploaded[0], {
    folder: 'Alpha',
    title: 'Alpha',
    bytes: 4200,
    bookdataFile: 'bookdata_1_6_99_1.zip',
    progressFile: 'progress_1_6_555_0.5.json',
    statisticsFile: 'statistics_1_6_9.json',
    remoteBookmarkModified: 555
  });
  assert.equal(listing.uploaded[1].progressFile, null);
  assert.equal(listing.uploaded[1].remoteBookmarkModified, 0);
  assert.equal(listing.dropped.length, 1);
  assert.equal(listing.dropped[0].file, 'd.epub');
  for (const c of calls) assert.equal(c.init.cache, 'no-store');
  assert.equal(calls[0].init.signal, calls[1].init.signal);
});

test('progress file is the lexically greatest, as the host serves it', async () => {
  const list = { titles: [{ name: 'P', files: ['bookdata_1', 'progress_1_6_999_0.1.json', 'progress_1_6_1000_0.2.json'], bytes: null }], root: [] };
  const { deps } = makeDeps({ '/api/list': json(list), '/library/catalog.json': json({ books: [] }) });
  const [entry] = (await fetchListing(deps)).uploaded;
  assert.equal(entry.progressFile, 'progress_1_6_999_0.1.json');
  assert.equal(entry.remoteBookmarkModified, 999);
});

test('catalog 404 gives no dropped books', async () => {
  const { deps } = makeDeps({ '/api/list': json(LIST), '/library/catalog.json': new Response('', { status: 404 }) });
  assert.deepEqual((await fetchListing(deps)).dropped, []);
});

test('catalog failure other than 404 keeps the listing reachable', async () => {
  for (const cat of [new Response('', { status: 500 }), new Error('boom'), new Response('not json', { status: 200 })]) {
    const { deps } = makeDeps({ '/api/list': json(LIST), '/library/catalog.json': cat });
    const listing = await fetchListing(deps);
    assert.deepEqual(listing.dropped, []);
    assert.equal(listing.uploaded.length, 2);
  }
});

test('/api/list failures are FedoraUnreachable', async () => {
  for (const list of [new Error('net'), new Response('', { status: 503 }), new Response('nope', { status: 200 })]) {
    const { deps } = makeDeps({ '/api/list': list, '/library/catalog.json': json(CATALOG) });
    await assert.rejects(fetchListing(deps), FedoraUnreachable);
  }
});

test('timeout aborts both requests after LIST_TIMEOUT_MS', async () => {
  assert.equal(LIST_TIMEOUT_MS, 8000);
  const hang = (init) =>
    new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  const { deps, timers } = makeDeps({ '/api/list': hang, '/library/catalog.json': hang });
  const p = fetchListing(deps);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 8000);
  timers[0].fn();
  await assert.rejects(p, FedoraUnreachable);
});

test('desanitizeTitle', () => {
  assert.equal(desanitizeTitle('Re%3Aゼロ'), 'Re:ゼロ');
  assert.equal(desanitizeTitle('a~ttu-star~b~ttu-dend~c~ttu-spc~d'), 'a*b.c d');
  assert.equal(desanitizeTitle('bad%E3'), 'bad%E3');
});

const up = (title, extra = {}) => ({
  folder: title, title, bytes: 1, bookdataFile: 'bookdata_1', progressFile: null, statisticsFile: null, remoteBookmarkModified: 0, ...extra
});
const drop = (title) => ({ title, file: `${title}.epub`, bytes: 1, sha256: 'x', cover: null });

test('merge: local wins and carries uploaded entry', () => {
  const u = up('A');
  const out = mergeLibrary([{ id: 3, title: 'A' }], { uploaded: [u], dropped: [drop('A')], fetchedAt: 0 });
  assert.deepEqual(out, [{ key: 'local:3', title: 'A', state: 'local', localId: 3, uploaded: u }]);
});

test('merge: uploaded beats dropped; dropped otherwise listed', () => {
  const out = mergeLibrary([], { uploaded: [up('A')], dropped: [drop('A'), drop('B')], fetchedAt: 0 });
  assert.deepEqual(out.map((b) => [b.key, b.state, b.source.kind]), [
    ['fedora:A', 'fedora', 'uploaded'],
    ['fedora:B', 'fedora', 'dropped']
  ]);
});

test('merge: progress-only folder never hides a dropped EPUB (excluded by fetch)', async () => {
  const { deps } = makeDeps({
    '/api/list': json({ titles: [{ name: 'D', files: ['progress_1_6_9_0.1.json'], bytes: null }], root: [] }),
    '/library/catalog.json': json({ books: [{ title: 'D', file: 'D.epub', bytes: 1, sha256: 'x', cover: null }] })
  });
  const out = mergeLibrary([], await fetchListing(deps));
  assert.equal(out[0].source.kind, 'dropped');
});

test('merge: encoded folder matches decoded local title', () => {
  const out = mergeLibrary([{ id: 1, title: 'Re:ゼロ' }], {
    uploaded: [up('Re%3Aゼロ', { title: desanitizeTitle('Re%3Aゼロ') })], dropped: [], fetchedAt: 0
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].uploaded.folder, 'Re%3Aゼロ');
});

test('merge: null listing is local only', () => {
  const out = mergeLibrary([{ id: 1, title: 'A' }], null);
  assert.deepEqual(out, [{ key: 'local:1', title: 'A', state: 'local', localId: 1, uploaded: null }]);
});

test('merge: duplicate decoded titles resolve first-wins', () => {
  const a = up('A', { bookdataFile: 'first' });
  const b = up('A', { bookdataFile: 'second' });
  const withLocal = mergeLibrary([{ id: 1, title: 'A' }], { uploaded: [a, b], dropped: [], fetchedAt: 0 });
  assert.equal(withLocal[0].uploaded.bookdataFile, 'first');
  const noLocal = mergeLibrary([], { uploaded: [a, b], dropped: [], fetchedAt: 0 });
  assert.equal(noLocal.length, 1);
  assert.equal(noLocal[0].source.entry.bookdataFile, 'first');
});
