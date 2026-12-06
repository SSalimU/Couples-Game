'use strict';
// Игры для пар — сервер: раздаёт страницу и соединяет двух игроков по 6-значному коду.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { buildOffline } = require('./offline');

const PORT = Number(process.env.PORT) || 3000;
const PUB = path.join(__dirname, 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'rooms.json');
const ROOM_TTL = 3 * 24 * 3600 * 1000;   // игра без игроков живёт 3 дня
const MAX_ROOMS = 20000;
const MAX_ST = 8 * 1024;                 // размер состояния игры, байт
const PING_MS = 20000;

// ---------- комнаты ----------
// room = {code, st, v, slots:[slot|null, slot|null], touched}
// slot = {token, ans, ty, ws}
const rooms = new Map();
let dirty = false;

const newToken = () => crypto.randomBytes(18).toString('base64url');
function newCode() {
  for (let i = 0; i < 50; i++) {
    const c = String(crypto.randomInt(100000, 1000000));
    if (!rooms.has(c)) return c;
  }
  return null;
}
const online = s => !!(s && s.ws && s.ws.readyState === 1);
const mateInfo = (room, pl) => {
  const s = room.slots[1 - pl];
  return s ? { online: online(s), ans: s.ans || null, ty: !!s.ty && online(s) } : null;
};
const send = (ws, o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
function tellMate(room, pl) {
  const other = room.slots[1 - pl];
  if (online(other)) send(other.ws, { t: 'mate', mate: mateInfo(room, 1 - pl) });
}
const touch = room => { room.touched = Date.now(); dirty = true; };

// ---------- проверка входящих данных ----------
const isCode = c => typeof c === 'string' && /^\d{6}$/.test(c);
function cleanSt(st) {
  if (!st || typeof st !== 'object' || Array.isArray(st)) return null;
  let j;
  try { j = JSON.stringify(st); } catch (e) { return null; }
  if (j.length > MAX_ST) return null;
  const v = Number.parseInt(st.v, 10);
  if (!(v >= 0)) return null;
  return JSON.parse(j);
}
function cleanAns(a) {
  if (!a || typeof a !== 'object') return null;
  const p = a.p === 0 || a.p === 1 || a.p === 'y' || a.p === 'n' ? a.p : null;
  return { k: String(a.k || '').slice(0, 60), t: String(a.t || '').slice(0, 300), p };
}

// ---------- ограничение частоты (по IP) ----------
const hits = new Map();
function allow(ip, kind, max) {
  const k = kind + '|' + ip, now = Date.now();
  let h = hits.get(k);
  if (!h || now - h.t > 60000) { h = { t: now, n: 0 }; hits.set(k, h); }
  h.n++;
  return h.n <= max;
}

// ---------- сохранение на диск, чтобы перезапуск сервера не обрывал игры ----------
function load() {
  try {
    const arr = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    for (const r of arr) {
      if (!isCode(r.code)) continue;
      rooms.set(r.code, {
        code: r.code, st: r.st || null, v: r.v || 0, touched: r.touched || Date.now(),
        slots: (r.slots || [null, null]).slice(0, 2).map(s => s && s.token ? { token: s.token, ans: s.ans || null, ty: false, ws: null } : null)
      });
    }
    console.log(`загружено игр: ${rooms.size}`);
  } catch (e) { /* файла ещё нет */ }
}
function saveNow() {
  if (!dirty) return;
  dirty = false;
  const arr = [...rooms.values()].map(r => ({
    code: r.code, st: r.st, v: r.v, touched: r.touched,
    slots: r.slots.map(s => s ? { token: s.token, ans: s.ans } : null)
  }));
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(DATA_FILE + '.tmp', JSON.stringify(arr));
    fs.renameSync(DATA_FILE + '.tmp', DATA_FILE);
  } catch (e) { console.error('не удалось сохранить игры:', e.message); }
}
function sweep() {
  const now = Date.now();
  for (const [c, r] of rooms) {
    if (!r.slots.some(online) && now - r.touched > ROOM_TTL) { rooms.delete(c); dirty = true; }
  }
  for (const [k, h] of hits) if (now - h.t > 120000) hits.delete(k);
}
load();
setInterval(() => { sweep(); saveNow(); }, 20000).unref();

// ---------- раздача страницы ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/healthz') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok'); return; }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
  // один файл для игры без интернета, собирается из текущей страницы
  if (url.pathname === '/igry-dlya-par.html') {
    let body;
    try { body = buildOffline(); } catch (e) { console.error(e.message); res.writeHead(500); res.end(); return; }
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-disposition': "attachment; filename=\"igry-dlya-par.html\"; filename*=UTF-8''%D0%98%D0%B3%D1%80%D1%8B%20%D0%B4%D0%BB%D1%8F%20%D0%BF%D0%B0%D1%80.html",
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff'
    });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }
  let p;
  try { p = decodeURIComponent(url.pathname); } catch (e) { res.writeHead(400); res.end(); return; }
  if (p === '/' || /^\/\d{6}$/.test(p)) p = '/index.html';
  const file = path.normalize(path.join(PUB, p));
  if (!file.startsWith(PUB + path.sep)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('Не найдено'); return; }
    res.writeHead(200, {
      'content-type': TYPES[path.extname(file)] || 'application/octet-stream',
      'cache-control': /\.(html|js|webmanifest)$/.test(file) ? 'no-cache' : 'public, max-age=86400',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY'
    });
    res.end(req.method === 'HEAD' ? undefined : buf);
  });
});

// ---------- живая связь ----------
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });

wss.on('connection', (ws, req) => {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  ws.alive = true;
  ws.room = null;   // код комнаты
  ws.pl = null;     // 0 — создатель (Солнце), 1 — подключившийся (Котик)
  ws.on('pong', () => { ws.alive = true; });

  const me = () => { const r = ws.room && rooms.get(ws.room); return r && r.slots[ws.pl] && r.slots[ws.pl].ws === ws ? r : null; };

  function attach(room, pl, kind) {
    const slot = room.slots[pl];
    if (slot.ws && slot.ws !== ws) { send(slot.ws, { t: 'kicked' }); slot.ws.room = null; slot.ws.close(4000, 'replaced'); }
    if (ws.room && (ws.room !== room.code || ws.pl !== pl)) detach();
    slot.ws = ws; ws.room = room.code; ws.pl = pl;
    touch(room);
    send(ws, { t: 'joined', kind, code: room.code, pl, token: slot.token, st: room.st, mine: slot.ans || null, mate: mateInfo(room, pl) });
    tellMate(room, pl);
  }
  function detach() {
    const r = me();
    if (!r) { ws.room = null; return; }
    const slot = r.slots[ws.pl];
    slot.ws = null; slot.ty = false;
    touch(r);
    tellMate(r, ws.pl);
    ws.room = null;
  }

  ws.on('message', data => {
    let m;
    try { m = JSON.parse(data); } catch (e) { return; }
    if (!m || typeof m.t !== 'string') return;

    if (m.t === 'hb') { send(ws, { t: 'hb' }); return; }

    if (m.t === 'create') {
      if (!allow(ip, 'create', 10)) { send(ws, { t: 'err', e: 'rate' }); return; }
      if (rooms.size >= MAX_ROOMS) sweep();
      const code = newCode(), st = cleanSt(m.st);
      if (!code || rooms.size >= MAX_ROOMS) { send(ws, { t: 'err', e: 'busy' }); return; }
      const room = { code, st, v: st ? Number.parseInt(st.v, 10) : 0, slots: [{ token: newToken(), ans: null, ty: false, ws: null }, null], touched: Date.now() };
      rooms.set(code, room);
      attach(room, 0, 'create');
      return;
    }

    if (m.t === 'join') {
      const code = String(m.code || '');
      if (!isCode(code)) { send(ws, { t: 'err', e: 'bad' }); return; }
      if (!allow(ip, 'join', 20)) { send(ws, { t: 'err', e: 'rate' }); return; }
      const room = rooms.get(code);
      if (!room) { send(ws, { t: 'err', e: 'nf', code }); return; }
      // свободное место; если оба места заняты, можно занять место того, кто сейчас не в игре
      let pl = room.slots[1] === null ? 1 : room.slots[0] === null ? 0 : !online(room.slots[1]) ? 1 : !online(room.slots[0]) ? 0 : -1;
      if (pl < 0) { send(ws, { t: 'err', e: 'full', code }); return; }
      const old = room.slots[pl];
      room.slots[pl] = { token: newToken(), ans: null, ty: false, ws: null };
      if (old && old.ws) { send(old.ws, { t: 'err', e: 'gone' }); old.ws.room = null; }
      attach(room, pl, 'join');
      return;
    }

    if (m.t === 'resume') {
      const code = String(m.code || ''), room = isCode(code) && rooms.get(code);
      const pl = room ? room.slots.findIndex(s => s && typeof m.token === 'string' && s.token === m.token) : -1;
      if (!room || pl < 0) { send(ws, { t: 'err', e: 'gone', code }); return; }
      attach(room, pl, 'resume');
      return;
    }

    const room = me();
    if (!room) return;

    if (m.t === 'st') {
      const st = cleanSt(m.st);
      if (!st) return;
      const v = Number.parseInt(st.v, 10);
      if (v > room.v) {
        room.st = st; room.v = v; touch(room);
        const other = room.slots[1 - ws.pl];
        if (online(other)) send(other.ws, { t: 'st', st });
      } else {
        send(ws, { t: 'st', st: room.st });   // кто-то успел раньше — вернуть актуальное
      }
      return;
    }

    if (m.t === 'me') {
      const slot = room.slots[ws.pl];
      slot.ans = cleanAns(m.ans); slot.ty = m.ty === true;
      touch(room);
      tellMate(room, ws.pl);
      return;
    }

    if (m.t === 'leave') {
      const pl = ws.pl;
      detach();
      room.slots[pl] = null;
      if (!room.slots[0] && !room.slots[1]) rooms.delete(room.code);
      else { const o = room.slots[1 - pl]; if (online(o)) send(o.ws, { t: 'mate', mate: null }); }
      dirty = true;
      send(ws, { t: 'left' });
      return;
    }
  });

  ws.on('close', () => detach());
  ws.on('error', () => {});
});

const ping = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    try { ws.ping(); } catch (e) { /* ignore */ }
    send(ws, { t: 'hb' });
  }
}, PING_MS);
ping.unref();

function shutdown() { saveNow(); process.exit(0); }
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(PORT, () => console.log(`Игры для пар: http://localhost:${PORT}`));
