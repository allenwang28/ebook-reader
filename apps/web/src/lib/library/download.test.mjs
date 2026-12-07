// node --experimental-strip-types --test src/lib/library/download.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  ARCHIVE_IDLE_MS,
  DownloadError,
  fetchWithIdleTimeout,
  sha256Hex
} from '../dictionaries/download.ts';
import { downloadDropped, downloadUploaded } from './download.ts';

const flush = () => new Promise((r) => setImmediate(r));

function clock() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  return {
    setTimeout: (fn, ms) => {
      const id = ++seq;
      timers.set(id, { fn, at: now + ms });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    async advance(ms) {
      now += ms;
      for (const [id, t] of [...timers]) {
        if (t.at <= now && timers.has(id)) {
          timers.delete(id);
          t.fn();
        }
      }
      await flush();
    }
  };
}

function controlled(signal, status = 200) {
  let ctl;
  const body = new ReadableStream({
    start(c) {
      ctl = c;
    }
  });
  signal?.addEventListener('abort', () => {
    try {
      ctl.error(new DOMException('aborted', 'AbortError'));
    } catch {}
  });
  return { response: new Response(body, { status }), push: (b) => ctl.enqueue(b), end: () => ctl.close() };
}

const mk = (fetch, c = clock()) => ({
  fetch,
  setTimeout: c.setTimeout,
  clearTimeout: c.clearTimeout,
  fetchWithIdleTimeout,
  sha256Hex,
  DownloadError
});

const UP = {
  folder: 'My~ttu-spc~Book',
  title: 'My Book',
  bytes: 100,
  bookdataFile: 'bookdata_1.zip',
  progressFile: 'progress_1_2_0.5.json',
  statisticsFile: 'statistics_1.json',
  remoteBookmarkModified: 2
};
const bytesOf = (n, v = 1) => new Uint8Array(n).fill(v);
const settle = (p) => p.then((v) => ({ v }), (error) => ({ error }));

test('uploaded: all slots arrive, urls and filenames come from the entry', async () => {
  const urls = [];
  const fractions = [];
  const d = mk(async (url) => {
    urls.push(url);
    return new Response(bytesOf(url.endsWith('bookdata') ? 60 : 20));
  });
  const parts = await downloadUploaded(UP, (f) => fractions.push(f), d);
  assert.deepEqual(urls, [
    '/api/file?title=My~ttu-spc~Book&slot=bookdata',
    '/api/file?title=My~ttu-spc~Book&slot=progress',
    '/api/file?title=My~ttu-spc~Book&slot=statistics'
  ]);
  assert.equal(parts.bookdata.filename, 'bookdata_1.zip');
  assert.equal(parts.bookdata.bytes.length, 60);
  assert.equal(parts.progress.filename, 'progress_1_2_0.5.json');
  assert.equal(parts.statistics.bytes.length, 20);
  for (let i = 1; i < fractions.length; i++) assert.ok(fractions[i] >= fractions[i - 1]);
  assert.ok(fractions.every((f) => f <= 0.9));
  assert.equal(fractions.at(-1), 0.9);
});

test('uploaded: url-encodes the folder', async () => {
  let seen;
  await downloadUploaded(
    { ...UP, folder: 'a b&c', progressFile: null, statisticsFile: null },
    () => {},
    mk(async (url) => ((seen = url), new Response(bytesOf(3))))
  );
  assert.equal(seen, '/api/file?title=a%20b%26c&slot=bookdata');
});

test('uploaded: progress 404 yields null; bookdata 404 rejects', async () => {
  const d = mk(async (url) =>
    url.endsWith('progress') ? new Response('', { status: 404 }) : new Response(bytesOf(10))
  );
  const parts = await downloadUploaded(UP, () => {}, d);
  assert.equal(parts.progress, null);
  assert.equal(parts.statistics.bytes.length, 10);
  await assert.rejects(
    downloadUploaded(UP, () => {}, mk(async () => new Response('', { status: 404 }))),
    (e) => e instanceof DownloadError && e.reason === 'http' && e.status === 404
  );
});

test('uploaded: a null slot is never requested', async () => {
  const urls = [];
  const parts = await downloadUploaded(
    { ...UP, progressFile: null, statisticsFile: null },
    () => {},
    mk(async (url) => (urls.push(url), new Response(bytesOf(5))))
  );
  assert.equal(urls.length, 1);
  assert.equal(parts.progress, null);
  assert.equal(parts.statistics, null);
});

test('uploaded: a stalled later slot rejects with no partial result', async () => {
  const c = clock();
  const d = mk(async (url, init) => {
    if (url.endsWith('bookdata')) return new Response(bytesOf(50));
    const r = controlled(init.signal);
    r.push(bytesOf(5));
    return r.response;
  }, c);
  const run = settle(downloadUploaded(UP, () => {}, d));
  await flush();
  await c.advance(ARCHIVE_IDLE_MS);
  const out = await run;
  assert.ok(out.error instanceof DownloadError);
  assert.equal(out.error.reason, 'timeout');
  assert.equal(out.v, undefined);
});

test('uploaded: headers that never arrive time out', async () => {
  const c = clock();
  const d = mk((url, init) => new Promise((_, reject) =>
    init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
  ), c);
  const run = settle(downloadUploaded(UP, () => {}, d));
  await flush();
  await c.advance(ARCHIVE_IDLE_MS - 1);
  await c.advance(1);
  const out = await run;
  assert.equal(out.error?.reason, 'timeout');
});

test('uploaded: unknown total reports 0 until done, then 0.9', async () => {
  const fractions = [];
  await downloadUploaded(
    { ...UP, bytes: null, progressFile: null, statisticsFile: null },
    (f) => fractions.push(f),
    mk(async () => new Response(bytesOf(9)))
  );
  assert.ok(fractions.slice(0, -1).every((f) => f === 0));
  assert.equal(fractions.at(-1), 0.9);
});

const BOOK = bytesOf(200, 7);
const DROP = {
  title: 'Dropped',
  file: 'book.epub',
  bytes: 200,
  sha256: createHash('sha256').update(BOOK).digest('hex'),
  cover: null
};

test('dropped: returns a verified File with name and epub type', async () => {
  let seen;
  const fractions = [];
  const file = await downloadDropped(
    DROP,
    (f) => fractions.push(f),
    mk(async (url) => ((seen = url), new Response(BOOK)))
  );
  assert.equal(seen, '/library/book.epub');
  assert.ok(file instanceof File);
  assert.equal(file.name, 'book.epub');
  assert.equal(file.type, 'application/epub+zip');
  assert.equal(file.size, 200);
  assert.ok(fractions.every((f) => f <= 0.9) && fractions.length > 0);
});

test('dropped: wrong digest, truncation and oversize are DownloadErrors', async () => {
  await assert.rejects(
    downloadDropped({ ...DROP, sha256: '0'.repeat(64) }, () => {}, mk(async () => new Response(BOOK))),
    (e) => e instanceof DownloadError && e.reason === 'digest'
  );
  await assert.rejects(
    downloadDropped(DROP, () => {}, mk(async () => new Response(bytesOf(10)))),
    (e) => e.reason === 'truncated'
  );
  await assert.rejects(
    downloadDropped(DROP, () => {}, mk(async () => new Response(bytesOf(300)))),
    (e) => e.reason === 'oversize'
  );
});
