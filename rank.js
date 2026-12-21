// 兵牌战役 · 排位匹配（只在公网模式下启用，由 server.js 加载）
// 自己注册账号；1v1 / 2v2 / 3v3 按时代排队；人够了自动分队开房；双方上报结果后按 Elo 算分。
// 数据在 data/rank.json：账号（密码只存加盐哈希）、积分、最近的对局。
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const DIR = path.join(__dirname, 'data'), FILE = path.join(DIR, 'rank.json');
const MODES = { '1v1': 1, '2v2': 2, '3v3': 3 }, ERAS = [0, 1, 2], K = 32, START = 1000;
const SIZE = { '1v1': ['m', 'm'], '2v2': ['l', 'l'], '3v3': ['l', 'l'] };
const rid = (n) => crypto.randomBytes(n).toString('hex');
const code4 = () => { const a = 'abcdefghjkmnpqrstuvwxyz23456789'; let s = ''; for (let i = 0; i < 4; i++) s += a[crypto.randomInt(0, a.length)]; return s; };
const hash = (pw, salt) => crypto.scryptSync(String(pw), salt, 32).toString('hex');

let D = null;
function load() {
  try { fs.mkdirSync(DIR, { recursive: true }); } catch (e) {}
  try { D = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { D = null; }
  if (!D || !Array.isArray(D.users)) D = { v: 1, users: [], tokens: {}, matches: [] };
}
let saveT = null;
function save() { clearTimeout(saveT); saveT = setTimeout(() => { try { fs.writeFileSync(FILE + '.tmp', JSON.stringify(D)); fs.renameSync(FILE + '.tmp', FILE); } catch (e) { console.error('保存排位数据失败', e.message); } }, 300); }

// ---------- 在线、排队（只在内存里） ----------
const seen = new Map();   // uid（没登录的用 ip:地址）-> 最后一次拉状态的时间（算在线人数）
setInterval(() => { const now = Date.now(); for (const [k, t] of seen) if (now - t > 60000) seen.delete(k); }, 30000).unref();
const queue = new Map();  // uid -> {uid, mode, era, fac, at, ping}
const regIP = new Map();  // ip -> [注册时间]（防刷号）
function user(uid) { return D.users[uid] || null; }
function elo(u, mode) { return (u.elo && u.elo[mode]) || START; }
function liveOf(uid) { return D.matches.find(m => m.st === 'live' && (m.t[0].includes(uid) || m.t[1].includes(uid))) || null; }

function tick() {
  const now = Date.now();
  for (const [uid, q] of queue) if (now - q.ping > 15000 || liveOf(uid)) queue.delete(uid); // 15 秒没回音的当作走了
  for (const mode in MODES) for (const era of ERAS) {
    const n = MODES[mode] * 2;
    const L = [...queue.values()].filter(q => q.mode === mode && q.era === era).sort((a, b) => a.at - b.at);
    while (L.length >= n) {
      const grp = L.splice(0, n);
      // 分队：按分数从高到低蛇形分（1 4 5 / 2 3 6），两边总分尽量接近
      const byE = grp.slice().sort((a, b) => elo(user(b.uid), mode) - elo(user(a.uid), mode));
      const t = [[], []]; byE.forEach((q, i) => { const r = Math.floor(i / 2), side = (i % 2) ^ (r % 2); t[side].push(q.uid); });
      if (Math.random() < 0.5) t.reverse();
      const host = grp[0].uid, fac = {}; for (const q of grp) fac[q.uid] = q.fac;
      const [size, mt] = SIZE[mode];
      D.matches.push({ id: 'r' + rid(3), mode, era, t, host, room: code4(), seed: rid(3), size, mt, fac, st: 'live', reps: {}, at: now });
      for (const q of grp) queue.delete(q.uid);
    }
  }
  // 结算：双方都报了就定；只有一方报了，等 2 分钟没人反对也定；开打 90 分钟还没人报的作废
  for (const m of D.matches) {
    if (m.st !== 'live') continue;
    const R = Object.entries(m.reps);
    if (R.length) {
      const sides = new Set(R.map(([uid]) => sideOf(m, +uid)));
      const w0 = R[0][1].win, same = R.every(([, r]) => r.win === w0);
      if (!same) { m.st = 'void'; m.why = '双方上报的结果不一致'; save(); continue; }
      if (sides.size >= 2 || now - Math.min(...R.map(([, r]) => r.at)) > 120000) settle(m, w0);
    } else if (now - m.at > 90 * 60000) { m.st = 'void'; m.why = '没有人上报结果'; save(); }
  }
  if (D.matches.length > 600) { D.matches = D.matches.filter(m => m.st === 'live').concat(D.matches.filter(m => m.st !== 'live').slice(-500)); save(); }
}
function sideOf(m, uid) { return m.t[0].includes(uid) ? 0 : m.t[1].includes(uid) ? 1 : -1; }
function settle(m, win) {
  // Elo：每队取平均分算期望胜率，同队每人加减一样多
  const avg = sd => m.t[sd].reduce((s, u) => s + elo(user(u), m.mode), 0) / m.t[sd].length;
  const e0 = 1 / (1 + Math.pow(10, (avg(1) - avg(0)) / 400)), s0 = win === 2 ? 0.5 : win === 0 ? 1 : 0;
  const d0 = Math.round(K * (s0 - e0)); m.delta = [d0, -d0];
  for (const sd of [0, 1]) for (const uid of m.t[sd]) { const u = user(uid); if (!u) continue;
    u.elo = u.elo || {}; u.elo[m.mode] = elo(u, m.mode) + m.delta[sd];
    u.rec = u.rec || {}; const r = u.rec[m.mode] = u.rec[m.mode] || [0, 0, 0]; r[win === 2 ? 2 : win === sd ? 0 : 1]++; }
  m.win = win; m.st = 'done'; m.end = Date.now(); save();
}
setInterval(tick, 1000).unref();

// ---------- 接口 ----------
function body(req, max) {
  return new Promise((res, rej) => { const ch = []; let n = 0;
    req.on('data', d => { n += d.length; if (n > max) { rej(new Error('too big')); req.destroy(); return; } ch.push(d); });
    req.on('end', () => res(Buffer.concat(ch))); req.on('error', rej); });
}
function out(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); }
function who(tok) { const t = tok && D.tokens[tok]; return t != null && D.users[t] ? t : null; }
function newTok(uid) { const tok = rid(12); D.tokens[tok] = uid; save(); return tok; }
function pubMatch(m) { return { id: m.id, mode: m.mode, era: m.era, t: m.t, names: m.t.map(s => s.map(u => (user(u) || {}).name || '?')), host: m.host, room: m.room, seed: m.seed, size: m.size, mt: m.mt, fac: m.fac, st: m.st, win: m.win, delta: m.delta, why: m.why, at: m.at }; }
function board(mode) {
  return D.users.filter(u => u.rec && u.rec[mode] && (u.rec[mode][0] + u.rec[mode][1] + u.rec[mode][2]) > 0)
    .map(u => ({ n: u.name, e: elo(u, mode), r: u.rec[mode] })).sort((a, b) => b.e - a.e).slice(0, 50);
}
function counts() {
  const now = Date.now(), q = {}; for (const mode in MODES) { q[mode] = [0, 0, 0]; }
  for (const x of queue.values()) q[x.mode][x.era]++;
  let on = 0; for (const t of seen.values()) if (now - t < 30000) on++;
  let live = 0; for (const m of D.matches) if (m.st === 'live') live++;
  return { online: on, queue: q, live };
}

async function handle(req, res, u) {
  try {
    const q = new URL(req.url, 'http://x').searchParams;
    if (u === '/api/rk/state') {
      const uid = who(q.get('tok')); let me = null;
      if (uid == null) { const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0]; seen.set('ip:' + ip, Date.now()); } /* 没登录的也算在线 */
      if (uid != null) { const us = user(uid); seen.set(uid, Date.now()); const qq = queue.get(uid); if (qq) qq.ping = Date.now();
        const recent = D.matches.filter(m => m.t[0].includes(uid) || m.t[1].includes(uid)).slice(-10).reverse().map(pubMatch);
        me = { uid, name: us.name, elo: Object.fromEntries(Object.keys(MODES).map(k => [k, elo(us, k)])), rec: us.rec || {}, queue: qq ? { mode: qq.mode, era: qq.era, at: qq.at } : null, recent }; }
      const mode = MODES[q.get('mode')] ? q.get('mode') : '1v1';
      return out(res, 200, { me, ...counts(), board: board(mode), boardMode: mode, now: Date.now() });
    }
    if (req.method !== 'POST') { res.writeHead(405); res.end(); return; }
    const B = JSON.parse((await body(req, 16 * 1024)).toString('utf8') || '{}');
    if (u === '/api/rk/reg' || u === '/api/rk/login') {
      const name = String(B.name || '').trim(), pw = String(B.pw || '');
      if (u === '/api/rk/reg') {
        if (name.length < 2 || name.length > 12 || /[<>&"'\s]/.test(name) || /^(admin|管理员)$/i.test(name)) return out(res, 400, { err: '名字要 2～12 个字，不能有空格和符号' });
        if (pw.length < 4 || pw.length > 64) return out(res, 400, { err: '密码至少 4 位' });
        if (D.users.some(x => x.name.toLowerCase() === name.toLowerCase())) return out(res, 400, { err: '这个名字已经有人用了' });
        const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0], now = Date.now();
        const L = (regIP.get(ip) || []).filter(t => now - t < 3600000); if (L.length >= 10) return out(res, 429, { err: '注册太频繁，过一会儿再试' }); L.push(now); regIP.set(ip, L);
        const salt = rid(8); D.users.push({ id: D.users.length, name, salt, ph: hash(pw, salt), at: now, elo: {}, rec: {} });
        return out(res, 200, { tok: newTok(D.users.length - 1) });
      }
      const us = D.users.find(x => x.name.toLowerCase() === name.toLowerCase());
      if (!us || hash(pw, us.salt) !== us.ph) return out(res, 403, { err: '名字或密码不对' });
      return out(res, 200, { tok: newTok(us.id) });
    }
    const uid = who(B.tok); if (uid == null) return out(res, 401, { err: '请重新登录' });
    if (u === '/api/rk/pw') { const us = user(uid); if (hash(B.old || '', us.salt) !== us.ph) return out(res, 403, { err: '旧密码不对' });
      const pw = String(B.pw || ''); if (pw.length < 4 || pw.length > 64) return out(res, 400, { err: '新密码至少 4 位' });
      us.salt = rid(8); us.ph = hash(pw, us.salt); for (const k in D.tokens) if (D.tokens[k] === uid) delete D.tokens[k]; return out(res, 200, { tok: newTok(uid) }); }
    if (u === '/api/rk/queue') {
      if (B.cancel) { queue.delete(uid); return out(res, 200, { ok: 1 }); }
      if (!MODES[B.mode] || !ERAS.includes(+B.era)) return out(res, 400, { err: '模式不对' });
      const lv = liveOf(uid); if (lv) return out(res, 400, { err: '你还有一局排位没打完' });
      queue.set(uid, { uid, mode: B.mode, era: +B.era, fac: Number.isInteger(+B.fac) ? +B.fac : -1, at: Date.now(), ping: Date.now() });
      seen.set(uid, Date.now()); tick(); return out(res, 200, { ok: 1 });
    }
    if (u === '/api/rk/live') { const m = liveOf(uid); return out(res, 200, { m: m ? pubMatch(m) : null }); }
    if (u === '/api/rk/result') {
      const m = D.matches.find(x => x.id === B.mid); if (!m) return out(res, 404, { err: '没有这局' });
      if (sideOf(m, uid) < 0) return out(res, 403, { err: '这局没有你' });
      if (m.st !== 'live') return out(res, 200, { ok: 1, st: m.st });
      m.reps[uid] = { win: B.win === 0 || B.win === 1 ? B.win : 2, t: +B.t || 0, at: Date.now() }; save(); tick();
      return out(res, 200, { ok: 1, st: m.st, delta: m.delta });
    }
    if (u === '/api/rk/quit') { /* 自己认输退出：算对面赢 */const m = liveOf(uid); if (m) { const sd = sideOf(m, uid); m.reps[uid] = { win: 1 - sd, t: 0, at: Date.now() }; save(); tick(); } return out(res, 200, { ok: 1 }); }
    out(res, 404, { err: '没有这个接口' });
  } catch (e) { out(res, 500, { err: '服务器出错：' + e.message }); }
}
load();
/* 给比赛模块用：排位账号就是大家唯一的账号 */
function byTok(tok) { const uid = who(tok); return uid == null ? null : { uid, name: user(uid).name }; }
function byName(name) { const n = String(name || '').trim().toLowerCase(); const u = D.users.find(x => x.name.toLowerCase() === n); return u ? { uid: u.id, name: u.name } : null; }
function nameOf(uid) { const u = user(uid); return u ? u.name : null; }
function resetPw(name) { const r = byName(name); if (!r) return null; const u = user(r.uid), pw = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  u.salt = rid(8); u.ph = hash(pw, u.salt); for (const k in D.tokens) if (D.tokens[k] === r.uid) delete D.tokens[k]; save(); return { name: u.name, pw }; }
module.exports = { handle, counts, byTok, byName, nameOf, resetPw };
