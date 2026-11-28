'use strict';

const TIERS = [
  { key: 'bingo', label: 'Bingo', short: 'Bingo', emoji: '🎯', desc: '1 line' },
  { key: 'double', label: 'Double Bingo', short: 'Double', emoji: '✌️', desc: '2 lines' },
  { key: 'triple', label: 'Triple Bingo', short: 'Triple', emoji: '🔥', desc: '3 lines' },
  { key: 'blackout', label: 'Blackout', short: 'Blackout', emoji: '🏆', desc: 'whole card' },
];
const TIER = Object.fromEntries(TIERS.map((t) => [t.key, t]));

const $ = (sel, el = document) => el.querySelector(sel);

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

async function api(method, url, body, headers = {}) {
  const opts = { method, headers: { ...headers } };
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(url, opts);
  let data = null;
  try { data = await res.json(); } catch (_) { /* empty */ }
  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function store(key, val) {
  try {
    if (val === undefined) return JSON.parse(localStorage.getItem(key));
    if (val === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(val));
  } catch (_) { return null; }
}

let toastTimer;
function toast(msg, kind = '') {
  let el = $('#toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    document.body.appendChild(el);
  }
  el.className = 'toast show ' + kind;
  el.textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = 'toast ' + kind), 3500);
}

// Shrink photos on the phone before upload so they send fast on event wifi.
async function compressImage(file, maxDim = 1600, quality = 0.82) {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', quality));
    return blob && blob.size < file.size ? blob : file;
  } catch (_) {
    return file;
  }
}

function renderLeaderboard(el, winners, prizesPerTier, meId) {
  el.innerHTML = TIERS.map((t) => {
    const list = winners[t.key] || [];
    const rows = list.length
      ? list.map((w) => `
          <li class="${w.place <= prizesPerTier ? 'prize' : ''} ${w.playerId === meId ? 'me' : ''}">
            <span class="place">${w.place <= 3 ? ['🥇', '🥈', '🥉'][w.place - 1] : ordinal(w.place)}</span>
            <span class="who">${esc(w.name)}${w.playerId === meId ? ' (you)' : ''}</span>
            <span class="when">${new Date(w.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
          </li>`).join('')
      : '<li class="empty">Nobody yet</li>';
    return `<section class="tier tier-${t.key}">
      <h3><span>${t.emoji}</span> ${t.label} <small>${t.desc}</small></h3>
      <ol>${rows}</ol>
    </section>`;
  }).join('') + `<p class="hint">Top ${prizesPerTier} in each category win a prize.</p>`;
}

function connectStream(code, handlers) {
  const es = new EventSource(`/api/rooms/${code}/stream`);
  for (const [type, fn] of Object.entries(handlers)) {
    es.addEventListener(type, (e) => fn(JSON.parse(e.data || '{}')));
  }
  return es;
}

// Lightweight confetti
function confetti(duration = 2500) {
  const canvas = document.createElement('canvas');
  canvas.className = 'confetti';
  document.body.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  const W = (canvas.width = innerWidth);
  const H = (canvas.height = innerHeight);
  const colors = ['#ff4d6d', '#ffd166', '#06d6a0', '#118ab2', '#9b5de5', '#f15bb5'];
  const parts = [...Array(160)].map(() => ({
    x: Math.random() * W,
    y: -20 - Math.random() * H * 0.5,
    r: 4 + Math.random() * 6,
    c: colors[(Math.random() * colors.length) | 0],
    vy: 2 + Math.random() * 4,
    vx: -2 + Math.random() * 4,
    a: Math.random() * Math.PI,
    va: -0.2 + Math.random() * 0.4,
  }));
  const start = performance.now();
  (function frame(t) {
    ctx.clearRect(0, 0, W, H);
    for (const p of parts) {
      p.x += p.vx; p.y += p.vy; p.a += p.va;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.a);
      ctx.fillStyle = p.c;
      ctx.fillRect(-p.r, -p.r / 2, p.r * 2, p.r);
      ctx.restore();
    }
    if (t - start < duration) requestAnimationFrame(frame);
    else canvas.remove();
  })(start);
}

function lightbox(src, caption = '', actions = []) {
  const wrap = document.createElement('div');
  wrap.className = 'lightbox';
  wrap.innerHTML = `<figure><img src="${esc(src)}" alt=""><figcaption>${caption}</figcaption>
    <div class="lb-actions"></div></figure>`;
  const bar = $('.lb-actions', wrap);
  for (const a of actions) {
    const b = document.createElement('button');
    b.className = 'btn ' + (a.kind || '');
    b.textContent = a.label;
    b.onclick = (e) => { e.stopPropagation(); a.onClick(); wrap.remove(); };
    bar.appendChild(b);
  }
  const close = document.createElement('button');
  close.className = 'btn ghost';
  close.textContent = 'Close';
  close.onclick = () => wrap.remove();
  bar.appendChild(close);
  wrap.onclick = (e) => { if (e.target === wrap) wrap.remove(); };
  document.body.appendChild(wrap);
}
