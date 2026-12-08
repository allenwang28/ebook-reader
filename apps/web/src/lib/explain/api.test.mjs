// node --experimental-strip-types --test src/lib/explain/api.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askQuestion, differentlyQuestion, errorText, ExplainError, parseExplainReply, requestExplain } from './api.ts';

const PASSAGE = { sentence: '猫が寝ている。', before: '前。', after: '後。' };
const REPLY = {
  model: 'm',
  outline: [{ depth: 0, text: '寝ている', gloss: 'is sleeping' }],
  grammar: [{ chunk: '寝ている', grammar_id: 'te_iru', name: 'ている', explain: 'ongoing' }],
  translation: 'The cat sleeps.'
};
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
function recorder(reply) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return typeof reply === 'function' ? reply() : reply;
  };
  return { calls, fn };
}
const signal = () => new AbortController().signal;

test('explain request: JSON body without book, JSON content type', async () => {
  const r = recorder(json(200, REPLY));
  const got = await requestExplain(PASSAGE, ['passive'], signal(), r.fn);
  assert.deepEqual(got, REPLY);
  const [call] = r.calls;
  assert.equal(call.url, '/api/explain');
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.headers['Content-Type'], 'application/json');
  assert.equal(call.init.credentials, 'same-origin');
  assert.equal(call.init.cache, 'no-store');
  assert.deepEqual(call.body, { ...PASSAGE, weak: ['passive'] });
  assert.ok(!('book' in call.body));
});

test('malformed reply is an ExplainError', async () => {
  const r = recorder(json(200, { ...REPLY, outline: [{ depth: 'x' }] }));
  await assert.rejects(requestExplain(PASSAGE, [], signal(), r.fn), ExplainError);
  assert.equal(parseExplainReply({ ...REPLY, translation: 1 }), null);
  assert.deepEqual(parseExplainReply({ ...REPLY, extra: 1 }), REPLY);
});

test('429 shows the server message', async () => {
  const r = recorder(json(429, { error: 'Daily Explain limit reached' }));
  const err = await requestExplain(PASSAGE, [], signal(), r.fn).catch((e) => e);
  assert.equal(err.status, 429);
  assert.equal(errorText(err), 'Daily Explain limit reached');
  assert.equal(errorText(new ExplainError(503, '')), 'Explain failed. Try again.');
  assert.equal(errorText(new ExplainError(502, 'model call failed')), 'Explain failed. Try again.');
});

test('a network failure needs a connection', async () => {
  const r = recorder(() => {
    throw new TypeError('Failed to fetch');
  });
  const err = await requestExplain(PASSAGE, [], signal(), r.fn).catch((e) => e);
  assert.equal(err.status, 0);
  assert.equal(errorText(err), 'Explain needs a connection.');
});

test('requestExplain rejects with AbortError when aborted', async () => {
  const controller = new AbortController();
  const fetchFn = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    });
  const pending = requestExplain(PASSAGE, [], controller.signal, fetchFn);
  controller.abort();
  await assert.rejects(pending, (e) => e.name === 'AbortError');
});

test('ask sends the last 6 turns and only the explanation fields', async () => {
  const r = recorder(json(200, { answer: 'Because.', grammar_ids: ['te_iru'] }));
  const thread = Array.from({ length: 8 }, (_, i) => ({ q: `q${i}`, a: `a${i}` }));
  const got = await askQuestion(
    { ...PASSAGE, explanation: { ...REPLY, book: 'B', sentence: 'S' }, thread, question: 'Why?' },
    signal(),
    r.fn
  );
  assert.deepEqual(got, { answer: 'Because.', grammar_ids: ['te_iru'] });
  const [call] = r.calls;
  assert.equal(call.url, '/api/explain/ask');
  assert.deepEqual(call.body.thread.map((t) => t.q), ['q2', 'q3', 'q4', 'q5', 'q6', 'q7']);
  assert.deepEqual(Object.keys(call.body.explanation).sort(), ['grammar', 'outline', 'translation']);
  assert.equal(call.body.question, 'Why?');
  const bad = recorder(json(200, { answer: 3 }));
  await assert.rejects(askQuestion({ ...PASSAGE, explanation: REPLY, thread: [], question: 'q' }, signal(), bad.fn), ExplainError);
});

test('differentlyQuestion text', () => {
  assert.equal(
    differentlyQuestion({ chunk: '寝ている', grammar_id: 'te_iru', name: 'ている', explain: '' }),
    'Explain 寝ている (ている) a different way, building it up from its parts.'
  );
});
