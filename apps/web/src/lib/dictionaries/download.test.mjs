// node --experimental-strip-types --test src/lib/dictionaries/download.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  ARCHIVE_IDLE_MS,
  CATALOG_TIMEOUT_MS,
  DownloadError,
  archiveUrl,
  downloadPack,
  fetchCatalog
} from './download.ts';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const DATA = Uint8Array.from({ length: 1000 }, (_, i) => (i * 31) % 256);
const PACK = Object.freeze({
  id: 'jmdict-en',
  title: 'JMdict',
  sourceLanguage: 'ja',
  targetLanguage: 'en',
  revision: 'JMdict.2026-12-04',
  bytes: DATA.length,
  sha256: sha(DATA),
  attribution: 'EDRDG'
});

/** Manual clock: timers fire only when advanced. */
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
    },
    get pending() {
      return timers.size;
    }
  };
}
const flush = () => new Promise((r) => setImmediate(r));

function abortable(signal) {
  return new Promise((_, reject) =>
    signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
  );
}

/** A response whose chunks the test pushes by hand; aborts error the body like real fetch. */
function controlledResponse(signal, status = 200) {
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
  return {
    response: new Response(body, { status }),
    push: (bytes) => ctl.enqueue(bytes),
    end: () => ctl.close()
  };
}

function staticFetch(bodyBytes, { status = 200, onUrl } = {}) {
  return async (url, init) => {
    onUrl?.(url);
    return new Response(bodyBytes, { status, headers: init?.signal ? {} : {} });
  };
}

function deps(fetch, c = clock()) {
  return { fetch, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout };
}

// ------------------------------------------------------------------ catalog

test('catalog: valid entries parse', async () => {
  let seen;
  const packs = await fetchCatalog(
    deps(async (url) => {
      seen = url;
      return Response.json({ packs: [PACK] });
    })
  );
  assert.equal(seen, '/dictionaries/catalog.json');
  assert.deepEqual(packs, [PACK]);
});

test('catalog: bad fields are rejected', async () => {
  const bad = [
    { packs: 'x' },
    {},
    { packs: [{ ...PACK, sha256: PACK.sha256.toUpperCase() }] },
    { packs: [{ ...PACK, sha256: 'abc' }] },
    { packs: [{ ...PACK, bytes: 0 }] },
    { packs: [{ ...PACK, bytes: 1.5 }] },
    { packs: [{ ...PACK, bytes: 2 ** 53 }] },
    { packs: [{ ...PACK, bytes: '1000' }] },
    { packs: [{ ...PACK, title: '' }] },
    { packs: [{ ...PACK, revision: 5 }] },
    { packs: [PACK, { ...PACK }] }
  ];
  for (const body of bad) {
    await assert.rejects(
      fetchCatalog(deps(async () => Response.json(body))),
      (e) => e instanceof DownloadError && e.reason === 'invalid-catalog',
      JSON.stringify(body)
    );
  }
  await assert.rejects(
    fetchCatalog(deps(async () => new Response('not json'))),
    (e) => e.reason === 'invalid-catalog'
  );
});

test('catalog: 403 and network failure are retryable unreachable errors', async () => {
  await assert.rejects(
    fetchCatalog(deps(async () => new Response('{}', { status: 403 }))),
    (e) => e instanceof DownloadError && e.reason === 'http' && e.status === 403
  );
  await assert.rejects(
    fetchCatalog(
      deps(async () => {
        throw new TypeError('Load failed');
      })
    ),
    (e) => e instanceof DownloadError && e.reason === 'network'
  );
});

test('catalog: hung request times out at 8 s and releases its timer', async () => {
  const c = clock();
  const p = fetchCatalog(deps((url, init) => abortable(init.signal), c));
  let settled = false;
  p.catch(() => {}).finally(() => (settled = true));
  await c.advance(CATALOG_TIMEOUT_MS - 1);
  assert.equal(settled, false);
  await c.advance(1);
  await assert.rejects(p, (e) => e.reason === 'timeout');
  assert.equal(c.pending, 0);
  assert.equal(CATALOG_TIMEOUT_MS, 8000);
});

// ------------------------------------------------------------------ archive

test('archive: valid stream returns identical bytes and reports progress', async () => {
  const c = clock();
  const events = [];
  let url;
  const p = downloadPack(
    PACK,
    (n, phase) => events.push([n, phase]),
    deps(async (u, init) => {
      url = u;
      const r = controlledResponse(init.signal);
      queueMicrotask(async () => {
        r.push(DATA.slice(0, 400));
        await flush();
        r.push(DATA.slice(400));
        r.end();
      });
      return r.response;
    }, c)
  );
  const blob = await p;
  assert.equal(url, archiveUrl(PACK.sha256));
  assert.equal(url, `/dictionaries/${PACK.sha256}.zip`);
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), DATA);
  assert.deepEqual(events.at(-1), [1000, 'verifying']);
  assert.ok(events.some(([n, ph]) => n === 400 && ph === 'downloading'));
  assert.equal(c.pending, 0);
});

test('archive: non-200 responses fail', async () => {
  for (const status of [403, 404, 206, 500]) {
    await assert.rejects(
      downloadPack(PACK, () => {}, deps(staticFetch(DATA, { status }))),
      (e) => e instanceof DownloadError && e.reason === 'http' && e.status === status
    );
  }
});

test('archive: truncated response fails', async () => {
  await assert.rejects(
    downloadPack(PACK, () => {}, deps(staticFetch(DATA.slice(0, 999)))),
    (e) => e.reason === 'truncated'
  );
});

test('archive: oversized response is aborted before copying', async () => {
  const big = new Uint8Array(1001);
  big.set(DATA);
  await assert.rejects(
    downloadPack(PACK, () => {}, deps(staticFetch(big))),
    (e) => e.reason === 'oversize'
  );
});

test('archive: same-length wrong digest fails', async () => {
  const wrong = DATA.slice();
  wrong[500] ^= 1;
  const events = [];
  await assert.rejects(
    downloadPack(PACK, (n, ph) => events.push(ph), deps(staticFetch(wrong))),
    (e) => e.reason === 'digest'
  );
  assert.equal(events.at(-1), 'verifying');
});

test('archive: invalid captured entry never fetches', async () => {
  let fetched = false;
  await assert.rejects(
    downloadPack(
      { ...PACK, bytes: -1 },
      () => {},
      deps(async () => {
        fetched = true;
        return new Response(DATA);
      })
    ),
    (e) => e.reason === 'invalid-catalog'
  );
  assert.equal(fetched, false);
});

test('archive: stalled first byte times out after 30 s idle', async () => {
  const c = clock();
  const p = downloadPack(PACK, () => {}, deps((u, init) => abortable(init.signal), c));
  p.catch(() => {});
  await c.advance(ARCHIVE_IDLE_MS - 1);
  await c.advance(1);
  await assert.rejects(p, (e) => e.reason === 'timeout');
  assert.equal(c.pending, 0);
  assert.equal(ARCHIVE_IDLE_MS, 30000);
});

test('archive: stall between chunks times out', async () => {
  const c = clock();
  let r;
  const p = downloadPack(
    PACK,
    () => {},
    deps(async (u, init) => {
      r = controlledResponse(init.signal);
      return r.response;
    }, c)
  );
  p.catch(() => {});
  await flush();
  r.push(DATA.slice(0, 100));
  await flush();
  await c.advance(ARCHIVE_IDLE_MS);
  await assert.rejects(p, (e) => e.reason === 'timeout');
  assert.equal(c.pending, 0);
});

test('archive: slow but advancing stream finishes', async () => {
  const c = clock();
  let r;
  const p = downloadPack(
    PACK,
    () => {},
    deps(async (u, init) => {
      r = controlledResponse(init.signal);
      return r.response;
    }, c)
  );
  await flush();
  for (let i = 0; i < 10; i++) {
    await c.advance(ARCHIVE_IDLE_MS - 1); // total elapsed far exceeds one idle window
    r.push(DATA.slice(i * 100, (i + 1) * 100));
    await flush();
  }
  r.end();
  const blob = await p;
  assert.equal(blob.size, 1000);
  assert.equal(c.pending, 0);
});

test('archive: retry is a fresh request from byte zero', async () => {
  let calls = 0;
  const f = async (url, init) => {
    calls++;
    assert.equal(init.headers?.Range ?? init.headers?.range, undefined);
    return new Response(calls === 1 ? DATA.slice(0, 10) : DATA);
  };
  await assert.rejects(downloadPack(PACK, () => {}, deps(f)));
  const blob = await downloadPack(PACK, () => {}, deps(f));
  assert.equal(blob.size, 1000);
  assert.equal(calls, 2);
});

test('archive: caller mutation after tap does not change the captured entry', async () => {
  const pack = { ...PACK };
  let r;
  const p = downloadPack(
    pack,
    () => {},
    deps(async (u, init) => {
      r = controlledResponse(init.signal);
      return r.response;
    })
  );
  await flush();
  pack.sha256 = 'f'.repeat(64); // e.g. a catalog refresh reusing the object
  pack.bytes = 5;
  r.push(DATA);
  r.end();
  const blob = await p;
  assert.equal(blob.size, 1000);
});
