'use strict';

const express = require('express');
const multer = require('multer');
const QRCode = require('qrcode');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const DB_FILE = path.join(DATA_DIR, 'db.json');

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// ---------------------------------------------------------------------------
// Persistence (a single JSON file, written shortly after each change)
// ---------------------------------------------------------------------------

let db = { rooms: {} };
try {
  db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  if (!db.rooms) db.rooms = {};
} catch (_) { /* first run */ }

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db));
    fs.renameSync(tmp, DB_FILE);
  }, 300);
}

// ---------------------------------------------------------------------------
// Game logic
// ---------------------------------------------------------------------------

const TIERS = ['bingo', 'double', 'triple', 'blackout'];
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function randomCode(len = 6) {
  let s = '';
  const bytes = crypto.randomBytes(len);
  for (let i = 0; i < len; i++) s += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return s;
}
const token = () => crypto.randomBytes(18).toString('base64url');

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function hasFree(room) {
  return room.freeCenter && room.size % 2 === 1;
}
function centerIndex(room) {
  return Math.floor((room.size * room.size) / 2);
}
function cellsNeeded(size, freeCenter) {
  return size * size - (freeCenter && size % 2 === 1 ? 1 : 0);
}

// Each guest gets their own shuffled card. If the host gave more events than
// there are cells, each card uses a different random subset.
function makeCard(room) {
  const picks = shuffle(room.events.map((_, i) => i)).slice(0, cellsNeeded(room.size, hasFree(room)));
  const card = [];
  const total = room.size * room.size;
  for (let i = 0; i < total; i++) {
    if (hasFree(room) && i === centerIndex(room)) card.push(-1);
    else card.push(picks.shift());
  }
  return card;
}

function linesOf(size) {
  const lines = [];
  for (let r = 0; r < size; r++) lines.push([...Array(size)].map((_, c) => r * size + c));
  for (let c = 0; c < size; c++) lines.push([...Array(size)].map((_, r) => r * size + c));
  lines.push([...Array(size)].map((_, i) => i * size + i));
  lines.push([...Array(size)].map((_, i) => i * size + (size - 1 - i)));
  return lines;
}

function isMarked(room, player, idx) {
  return player.card[idx] === -1 || !!player.marks[idx];
}

function progress(room, player) {
  const total = room.size * room.size;
  let marked = 0;
  for (let i = 0; i < total; i++) if (isMarked(room, player, i)) marked++;
  const completed = linesOf(room.size).filter((l) => l.every((i) => isMarked(room, player, i)));
  const lines = completed.length;
  const tiers = {
    bingo: lines >= 1,
    double: lines >= 2,
    triple: lines >= 3,
    blackout: marked === total,
  };
  return { marked, total, lines, completedLines: completed, tiers };
}

// Re-evaluates a player's achievements. New achievements are appended to the
// tier's winner list (so the list order is the finishing order). Achievements
// that are no longer valid (e.g. host rejected a photo) are removed.
function evaluate(room, player) {
  const p = progress(room, player);
  const newly = [];
  for (const tier of TIERS) {
    const list = room.winners[tier];
    const at = list.findIndex((w) => w.playerId === player.id);
    if (p.tiers[tier] && at === -1) {
      list.push({ playerId: player.id, at: Date.now() });
      newly.push({ tier, place: list.length });
    } else if (!p.tiers[tier] && at !== -1) {
      list.splice(at, 1);
    }
  }
  return newly;
}

function winnersView(room) {
  const out = {};
  for (const tier of TIERS) {
    out[tier] = room.winners[tier]
      .filter((w) => room.players[w.playerId])
      .map((w, i) => ({ place: i + 1, playerId: w.playerId, name: room.players[w.playerId].name, at: w.at }));
  }
  return out;
}

function cellView(room, player, idx) {
  const ev = player.card[idx];
  const mark = player.marks[idx];
  return {
    idx,
    free: ev === -1,
    text: ev === -1 ? 'FREE' : room.events[ev],
    photo: mark ? photoUrl(room, mark.photo) : null,
    at: mark ? mark.at : null,
  };
}

function photoUrl(room, file) {
  return `/uploads/${room.code}/${file}`;
}

function playerSummary(room, player) {
  const p = progress(room, player);
  return { id: player.id, name: player.name, joinedAt: player.joinedAt, marked: p.marked, total: p.total, lines: p.lines };
}

function publicRoom(room) {
  return {
    code: room.code,
    title: room.title,
    size: room.size,
    freeCenter: hasFree(room),
    prizesPerTier: room.prizesPerTier,
    locked: room.locked,
    playerCount: Object.keys(room.players).length,
    winners: winnersView(room),
    createdAt: room.createdAt,
  };
}

function feed(room, limit = 200) {
  const items = [];
  for (const pl of Object.values(room.players)) {
    for (const [idx, mark] of Object.entries(pl.marks)) {
      items.push({
        playerId: pl.id,
        name: pl.name,
        idx: Number(idx),
        event: room.events[pl.card[idx]],
        photo: photoUrl(room, mark.photo),
        at: mark.at,
      });
    }
  }
  items.sort((a, b) => b.at - a.at);
  return items.slice(0, limit);
}

function deletePhotoFile(room, file) {
  fs.unlink(path.join(UPLOAD_DIR, room.code, path.basename(file)), () => {});
}

// ---------------------------------------------------------------------------
// Live updates (Server-Sent Events)
// ---------------------------------------------------------------------------

const streams = new Map(); // code -> Set<res>

function broadcast(code, type, data = {}) {
  const set = streams.get(code);
  if (!set) return;
  const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of set) res.write(msg);
}

setInterval(() => {
  for (const set of streams.values()) for (const res of set) res.write(': ping\n\n');
}, 25000).unref();

function announce(room, player, newly) {
  for (const n of newly) {
    broadcast(room.code, 'winner', { playerId: player.id, name: player.name, tier: n.tier, place: n.place });
  }
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '200kb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '7d', immutable: true }));

app.get('/r/:code', (req, res) => res.sendFile(path.join(__dirname, 'public', 'room.html')));
app.get('/host/:code', (req, res) => res.sendFile(path.join(__dirname, 'public', 'host.html')));

const bad = (res, status, error) => res.status(status).json({ error });

function loadRoom(req, res, next) {
  const room = db.rooms[String(req.params.code || '').toUpperCase()];
  if (!room) return bad(res, 404, 'Room not found. Check the code and try again.');
  req.room = room;
  next();
}
function requireHost(req, res, next) {
  const key = req.get('x-host-key') || '';
  const a = Buffer.from(key);
  const b = Buffer.from(req.room.hostKey);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return bad(res, 403, 'Host key required.');
  next();
}
function requirePlayer(req, res, next) {
  const t = req.get('x-player-token') || '';
  const player = Object.values(req.room.players).find((p) => p.token === t);
  if (!player) return bad(res, 401, 'You are not in this room (or were removed). Join again.');
  req.player = player;
  next();
}

// Create a room
app.post('/api/rooms', (req, res) => {
  const title = String(req.body.title || '').trim().slice(0, 80) || 'Event Bingo';
  const size = [3, 4, 5].includes(Number(req.body.size)) ? Number(req.body.size) : 5;
  const freeCenter = req.body.freeCenter !== false;
  const prizesPerTier = Math.max(1, Math.min(50, parseInt(req.body.prizesPerTier, 10) || 3));
  const raw = Array.isArray(req.body.events) ? req.body.events : String(req.body.events || '').split('\n');
  const seen = new Set();
  const events = [];
  for (const e of raw) {
    const t = String(e).trim().slice(0, 120);
    if (t && !seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      events.push(t);
    }
  }
  const need = cellsNeeded(size, freeCenter);
  if (events.length < need) {
    return bad(res, 400, `A ${size}×${size} card needs at least ${need} different events — you have ${events.length}.`);
  }
  if (events.length > 500) return bad(res, 400, 'That is a lot of events — keep it under 500.');

  let code;
  do code = randomCode(); while (db.rooms[code]);
  const room = {
    code,
    hostKey: token(),
    title,
    size,
    freeCenter,
    prizesPerTier,
    events,
    locked: false,
    createdAt: Date.now(),
    players: {},
    winners: { bingo: [], double: [], triple: [], blackout: [] },
  };
  db.rooms[code] = room;
  fs.mkdirSync(path.join(UPLOAD_DIR, code), { recursive: true });
  save();
  res.json({ code, hostKey: room.hostKey });
});

app.get('/api/rooms/:code', loadRoom, (req, res) => res.json(publicRoom(req.room)));

app.get('/api/rooms/:code/feed', loadRoom, (req, res) => res.json(feed(req.room)));

app.get('/api/rooms/:code/qr.svg', loadRoom, async (req, res) => {
  const url = `${req.protocol}://${req.get('host')}/r/${req.room.code}`;
  const svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  res.type('image/svg+xml').send(svg);
});

app.get('/api/rooms/:code/stream', loadRoom, (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\n');
  const code = req.room.code;
  if (!streams.has(code)) streams.set(code, new Set());
  streams.get(code).add(res);
  req.on('close', () => streams.get(code)?.delete(res));
});

// Guests
app.post('/api/rooms/:code/join', loadRoom, (req, res) => {
  const room = req.room;
  const name = String(req.body.name || '').trim().slice(0, 30);
  if (!name) return bad(res, 400, 'Please enter your name.');
  if (room.locked) return bad(res, 403, 'This game has ended.');
  if (Object.values(room.players).some((p) => p.name.toLowerCase() === name.toLowerCase())) {
    return bad(res, 409, 'Someone already uses that name here — try another (add an initial?).');
  }
  const player = {
    id: crypto.randomBytes(6).toString('hex'),
    token: token(),
    name,
    joinedAt: Date.now(),
    card: makeCard(room),
    marks: {},
  };
  room.players[player.id] = player;
  save();
  broadcast(room.code, 'update', { reason: 'join' });
  res.json({ playerId: player.id, token: player.token });
});

app.get('/api/rooms/:code/me', loadRoom, requirePlayer, (req, res) => {
  const { room, player } = req;
  const p = progress(room, player);
  res.json({
    room: publicRoom(room),
    player: { id: player.id, name: player.name },
    cells: player.card.map((_, i) => cellView(room, player, i)),
    progress: { marked: p.marked, total: p.total, lines: p.lines, completedLines: p.completedLines, tiers: p.tiers },
  });
});

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const dir = path.join(UPLOAD_DIR, req.room.code);
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (req, file, cb) => {
      const ext = { 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/heic': '.heic' }[file.mimetype] || '.jpg';
      cb(null, crypto.randomBytes(12).toString('hex') + ext);
    },
  }),
  limits: { fileSize: 15 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => cb(null, /^image\//.test(file.mimetype)),
});

function cellIndex(req, res, next) {
  const idx = Number(req.params.idx);
  const player = req.player || req.room.players[req.params.playerId];
  if (!player) return bad(res, 404, 'Player not found.');
  if (!Number.isInteger(idx) || idx < 0 || idx >= player.card.length) return bad(res, 400, 'Bad square.');
  if (player.card[idx] === -1) return bad(res, 400, 'The free square is always marked.');
  req.idx = idx;
  req.target = player;
  next();
}

function notLocked(req, res, next) {
  if (req.room.locked) return bad(res, 403, 'This game has ended — no more photos.');
  next();
}

app.post(
  '/api/rooms/:code/cells/:idx',
  loadRoom,
  requirePlayer,
  notLocked,
  cellIndex,
  upload.single('photo'),
  (req, res) => {
    const { room, player, idx } = req;
    if (!req.file) return bad(res, 400, 'Please attach a photo.');
    const old = player.marks[idx];
    if (old) deletePhotoFile(room, old.photo);
    player.marks[idx] = { photo: req.file.filename, at: Date.now() };
    const newly = evaluate(room, player);
    save();
    broadcast(room.code, 'update', { reason: 'photo', playerId: player.id });
    announce(room, player, newly);
    res.json({ ok: true, newly });
  }
);

app.delete('/api/rooms/:code/cells/:idx', loadRoom, requirePlayer, notLocked, cellIndex, (req, res) => {
  const { room, player, idx } = req;
  const old = player.marks[idx];
  if (old) {
    deletePhotoFile(room, old.photo);
    delete player.marks[idx];
    evaluate(room, player);
    save();
    broadcast(room.code, 'update', { reason: 'unmark', playerId: player.id });
  }
  res.json({ ok: true });
});

// Host
app.get('/api/rooms/:code/host', loadRoom, requireHost, (req, res) => {
  const room = req.room;
  res.json({
    room: publicRoom(room),
    events: room.events,
    players: Object.values(room.players)
      .map((p) => ({ ...playerSummary(room, p), cells: p.card.map((_, i) => cellView(room, p, i)) }))
      .sort((a, b) => b.lines - a.lines || b.marked - a.marked || a.joinedAt - b.joinedAt),
  });
});

app.patch('/api/rooms/:code', loadRoom, requireHost, (req, res) => {
  const room = req.room;
  if (typeof req.body.locked === 'boolean') room.locked = req.body.locked;
  if (req.body.title) room.title = String(req.body.title).trim().slice(0, 80) || room.title;
  if (req.body.prizesPerTier) room.prizesPerTier = Math.max(1, Math.min(50, parseInt(req.body.prizesPerTier, 10) || room.prizesPerTier));
  save();
  broadcast(room.code, 'update', { reason: 'room' });
  res.json(publicRoom(room));
});

// Host rejects a photo: the square becomes unmarked and achievements are re-checked.
app.delete('/api/rooms/:code/players/:playerId/cells/:idx', loadRoom, requireHost, cellIndex, (req, res) => {
  const { room, target, idx } = req;
  const old = target.marks[idx];
  if (old) {
    deletePhotoFile(room, old.photo);
    delete target.marks[idx];
    evaluate(room, target);
    save();
    broadcast(room.code, 'update', { reason: 'reject', playerId: target.id, idx });
  }
  res.json({ ok: true });
});

app.delete('/api/rooms/:code/players/:playerId', loadRoom, requireHost, (req, res) => {
  const room = req.room;
  const player = room.players[req.params.playerId];
  if (!player) return bad(res, 404, 'Player not found.');
  for (const m of Object.values(player.marks)) deletePhotoFile(room, m.photo);
  delete room.players[player.id];
  for (const tier of TIERS) room.winners[tier] = room.winners[tier].filter((w) => w.playerId !== player.id);
  save();
  broadcast(room.code, 'update', { reason: 'kick', playerId: player.id });
  res.json({ ok: true });
});

app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) return bad(res, 400, err.code === 'LIMIT_FILE_SIZE' ? 'Photo is too large (max 15 MB).' : err.message);
  console.error(err);
  bad(res, 500, 'Something went wrong.');
});

if (require.main === module) {
  app.listen(PORT, () => console.log(`Event Bingo running on http://localhost:${PORT}`));
}

module.exports = { app, linesOf, progress };
