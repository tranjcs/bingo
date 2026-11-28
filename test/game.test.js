'use strict';

const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-test-'));
const { app } = require('../server');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

let base;
let server;
test.before(() => new Promise((r) => { server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; r(); }); }));
test.after(() => server.close());

async function call(method, url, { body, headers = {}, form } = {}) {
  const opts = { method, headers };
  if (form) opts.body = form;
  else if (body) { opts.body = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
  const res = await fetch(base + url, opts);
  return { status: res.status, json: await res.json().catch(() => null) };
}

async function mark(code, tok, idx) {
  const form = new FormData();
  form.append('photo', new Blob([PNG], { type: 'image/png' }), 'p.png');
  return call('POST', `/api/rooms/${code}/cells/${idx}`, { form, headers: { 'x-player-token': tok } });
}

test('rejects too few events', async () => {
  const r = await call('POST', '/api/rooms', { body: { size: 5, events: ['a', 'b'] } });
  assert.equal(r.status, 400);
});

test('full game: places, tiers, rejection', async () => {
  const events = 'abcdefghij'.split('');
  const { json: room } = await call('POST', '/api/rooms', { body: { title: 'T', size: 3, freeCenter: true, events } });
  const code = room.code;

  const a = (await call('POST', `/api/rooms/${code}/join`, { body: { name: 'Ann' } })).json;
  const b = (await call('POST', `/api/rooms/${code}/join`, { body: { name: 'Bob' } })).json;
  assert.equal((await call('POST', `/api/rooms/${code}/join`, { body: { name: 'ann' } })).status, 409);

  const me = (await call('GET', `/api/rooms/${code}/me`, { headers: { 'x-player-token': a.token } })).json;
  assert.equal(me.cells.length, 9);
  assert.ok(me.cells[4].free);
  assert.equal(new Set(me.cells.filter((c) => !c.free).map((c) => c.text)).size, 8);

  // Bob: top row (0,1,2) -> bingo, 1st
  for (const i of [0, 1]) await mark(code, b.token, i);
  let r = await mark(code, b.token, 2);
  assert.deepEqual(r.json.newly, [{ tier: 'bingo', place: 1 }]);

  // Ann: middle column (1,4 free,7) -> bingo 2nd; then 0 & 8 -> diagonal + ...
  await mark(code, a.token, 1);
  r = await mark(code, a.token, 7);
  assert.deepEqual(r.json.newly, [{ tier: 'bingo', place: 2 }]);
  r = await mark(code, a.token, 0);
  r = await mark(code, a.token, 8); // diagonal 0-4-8 -> double
  assert.deepEqual(r.json.newly, [{ tier: 'double', place: 1 }]);
  r = await mark(code, a.token, 2); // row 0-1-2 + diag 2-4-6? no; row0 complete -> triple
  assert.deepEqual(r.json.newly, [{ tier: 'triple', place: 1 }]);
  for (const i of [3, 5]) await mark(code, a.token, i);
  r = await mark(code, a.token, 6);
  assert.deepEqual(r.json.newly.map((n) => n.tier), ['blackout']);

  const host = { 'x-host-key': room.hostKey };
  assert.equal((await call('GET', `/api/rooms/${code}/host`)).status, 403);
  const info = (await call('GET', `/api/rooms/${code}/host`, { headers: host })).json;
  assert.equal(info.players.length, 2);

  // Host rejects Bob's square 0 -> Bob loses bingo, Ann becomes 1st
  await call('DELETE', `/api/rooms/${code}/players/${b.playerId}/cells/0`, { headers: host });
  const pub = (await call('GET', `/api/rooms/${code}`)).json;
  assert.deepEqual(pub.winners.bingo.map((w) => [w.name, w.place]), [['Ann', 1]]);

  // Locking blocks uploads
  await call('PATCH', `/api/rooms/${code}`, { body: { locked: true }, headers: host });
  assert.equal((await mark(code, b.token, 0)).status, 403);

  const feed = (await call('GET', `/api/rooms/${code}/feed`)).json;
  assert.equal(feed.length, 8 + 2);
});
