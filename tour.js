// 兵牌战役 · 比赛管理（只在公网模式下启用，由 server.js 加载）
// 最多 12 个账号（管理员勾选参赛）；1v1 瑞士轮、2v2 / 3v3 每轮换队友；排程、自动分房、记录结果、保存录像。
// 数据都在 data/ 目录：tour.json（账号、赛程、结果）、replays/<比赛号>.bin（录像，压缩后的原样数据）。
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
let RANK = null; try { RANK = require('./rank.js'); } catch (e) {} /* 排位账号：选手位可以绑定一个排位账号，用它直接登录比赛 */
const DIR = path.join(__dirname, 'data'), RDIR = path.join(DIR, 'replays'), FILE = path.join(DIR, 'tour.json');
const NP = 12; // 最多 12 个选手位；管理员勾「参赛」的才排进赛程（老数据前 8 个默认参赛）
const TYPES = { '1v1': 1, '2v2': 2, '3v3': 3 };
const MODES = ['rt', 'we']; // rt 即时；we 同时下令（每回合限时）
const pin = () => String(crypto.randomInt(0, 10000)).padStart(4, '0');
const rid = (n) => crypto.randomBytes(n).toString('hex');
const code4 = () => { const a = 'abcdefghjkmnpqrstuvwxyz23456789'; let s = ''; for (let i = 0; i < 4; i++) s += a[crypto.randomInt(0, a.length)]; return s; };

let D = null;
function fresh() {
  return { v: 1, admin: { pin: pin() }, players: Array.from({ length: NP }, (_, i) => ({ id: i, name: '选手' + (i + 1), pin: pin(), on: i < 8 })),
    rounds: [], matches: [], tokens: {}, settings: { '1v1': { size: 'm', mt: 'm' }, '2v2': { size: 'l', mt: 'l' }, '3v3': { size: 'l', mt: 'l' } } };
}
function load() {
  try { fs.mkdirSync(RDIR, { recursive: true }); } catch (e) {}
  try { D = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { D = null; }
  if (!D || !Array.isArray(D.players)) { D = fresh(); save(); }
  /* 老数据升级：补到 12 个位置、加 3v3 设置 */for (const p of D.players) if (p.on === undefined) p.on = true;
  while (D.players.length < NP) D.players.push({ id: D.players.length, name: '选手' + (D.players.length + 1), pin: pin(), on: false });
  D.settings = D.settings || {}; if (!D.settings['3v3']) D.settings['3v3'] = { size: 'l', mt: 'l' }; save();
  console.log('比赛管理已启用。管理员密码：' + D.admin.pin + '（在 data/tour.json 里也能看到）');
}
let saveT = null;
function save() { clearTimeout(saveT); saveT = setTimeout(() => { try { fs.writeFileSync(FILE + '.tmp', JSON.stringify(D)); fs.renameSync(FILE + '.tmp', FILE); } catch (e) { console.error('保存比赛数据失败', e.message); } }, 200); }

// ---------- 赛程 ----------
function played1v1() { const P = new Set(); for (const m of D.matches) if (m.type === '1v1') P.add(m.t[0][0] + '-' + m.t[1][0]).add(m.t[1][0] + '-' + m.t[0][0]); return P; }
function wins(pid, type) { let w = 0; for (const m of D.matches) if (m.type === type && m.res && m.res.win != null && m.t[m.res.win].includes(pid)) w++; return w; }
function games(pid, type) { let g = 0; for (const m of D.matches) if (m.type === type && (m.t[0].includes(pid) || m.t[1].includes(pid))) g++; return g; }
function newRound(type) {
  const ids = D.players.filter(p => p.on).map(p => p.id), n = D.rounds.filter(r => r.type === type && !r.custom).length, k = TYPES[type];
  let teams = [];
  if (type === '1v1') {
    // 瑞士轮：第一轮随机配对；之后按胜场排序，尽量不和打过的人再打；人数是单数时轮空一个（打得最多的优先轮空）
    let order = ids.slice();
    if (n === 0) order.sort(() => Math.random() - 0.5);
    else order.sort((a, b) => wins(b, '1v1') - wins(a, '1v1') || Math.random() - 0.5);
    if (order.length % 2) { const bye = order.slice().sort((a, b) => games(b, '1v1') - games(a, '1v1') || Math.random() - 0.5)[0]; order = order.filter(x => x !== bye); }
    const P = played1v1();
    for (let tr = 0; tr < 60; tr++) { /* 一次排完几轮时胜场都是 0：多试几次，找一个完全不重复对手的配对 */
      const used = new Set(); let rep = 0; teams = [];
      for (let i = 0; i < order.length; i++) {
        const a = order[i]; if (used.has(a)) continue;
        let b = order.find((x, j) => j > i && !used.has(x) && !P.has(a + '-' + x));
        if (b === undefined) { b = order.find((x, j) => j > i && !used.has(x)); rep++; }
        if (b === undefined) break;
        used.add(a).add(b); teams.push([[a], [b]]);
      }
      if (!rep) break; order.sort(() => Math.random() - 0.5);
    }
  } else {
    // 2v2 / 3v3：每轮换队友。随机试几百种分法，挑「和以前队友重复最少、轮空最公平」的一种；凑不满一场的人这轮轮空
    const mates = new Map(); for (const m of D.matches) if (m.type === type) for (const t of m.t) for (const a of t) for (const b of t) if (a !== b) mates.set(a + '-' + b, (mates.get(a + '-' + b) || 0) + 1);
    const per = 2 * k, nm = Math.floor(ids.length / per); if (!nm) return null;
    let best = null, bs = 1e9;
    for (let tr = 0; tr < 400; tr++) {
      const o = ids.slice().sort(() => Math.random() - 0.5), play = o.slice(0, nm * per), sit = o.slice(nm * per);
      let sc = 0;
      for (const p of sit) sc -= games(p, type) * 4; /* 打得多的人优先轮空 */
      const T = []; for (let i = 0; i < play.length; i += k) T.push(play.slice(i, i + k));
      for (const t of T) for (const a of t) for (const b of t) if (a < b) sc += 20 * (mates.get(a + '-' + b) || 0);
      if (sc < bs) { bs = sc; best = T; }
    }
    for (let i = 0; i + 1 < best.length; i += 2) teams.push([best[i], best[i + 1]]);
  }
  const r = { id: D.rounds.length + 1, type, no: n + 1, at: Date.now() };
  D.rounds.push(r);
  const st = D.settings[type] || { size: 'm', mt: 'm' };
  for (const t of teams) {
    const sw = Math.random() < 0.5; // 左右随机
    D.matches.push({ id: 'm' + rid(3), round: r.id, type, t: sw ? [t[1], t[0]] : t, seed: rid(3), size: st.size, mt: st.mt, era: st.era | 0, mode: st.mode === 'we' ? 'we' : 'rt',
      ready: {}, fac: {}, host: null, room: null, st: 'wait', res: null, reps: {}, rep: false, at: Date.now() });
  }
  save(); return r;
}

// ---------- 接口 ----------
function body(req, max) {
  return new Promise((res, rej) => { const ch = []; let n = 0;
    req.on('data', d => { n += d.length; if (n > max) { rej(new Error('too big')); req.destroy(); return; } ch.push(d); });
    req.on('end', () => res(Buffer.concat(ch))); req.on('error', rej); });
}
function out(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); }
function who(tok) { const t = tok && D.tokens[tok]; return t ? t : null; }
function pname(p) { const n = p.uid != null && RANK ? RANK.nameOf(p.uid) : null; return n || p.name; }
function sideOf(m, pid) { return m.t[0].includes(pid) ? 0 : m.t[1].includes(pid) ? 1 : -1; }
function pub(isAdmin) {
  return { train: isAdmin ? trainList().length + D.matches.filter(m => m.rep).length : undefined, players: D.players.map(p => ({ id: p.id, name: pname(p), on: p.on, bound: p.uid != null, pin: isAdmin ? p.pin : undefined })), rounds: D.rounds, settings: D.settings,
    matches: D.matches.map(m => ({ id: m.id, round: m.round, type: m.type, t: m.t, seed: m.seed, size: m.size, mt: m.mt, era: m.era != null ? m.era : ((D.settings[m.type] || {}).era | 0), mode: m.mode === 'we' ? 'we' : 'rt', ready: m.ready, fac: m.fac, host: m.host, room: m.room, st: m.st, res: m.res, rep: m.rep, conflict: m.conflict || false })) };
}
function settle(m) {
  // 双方各报一次：意见一致就定；只有一方报了，先算暂定；不一致标出来等管理员
  const R = Object.values(m.reps);
  if (!R.length) return;
  const w0 = R[0].win, same = R.every(r => r.win === w0);
  const sides = new Set(Object.keys(m.reps).map(pid => sideOf(m, +pid)));
  if (!same) { m.conflict = true; m.st = 'check'; return; }
  m.conflict = false;
  const best = R.find(r => r.host) || R[0];
  m.res = { win: w0 === 2 ? null : w0, draw: w0 === 2, pct: best.pct, t: best.t, by: sides.size >= 2 ? 'both' : 'one', at: Date.now() };
  m.st = 'done';
}

// ---------- 玩家上传的训练录像 ----------
const TDIR = path.join(DIR, 'train'), TQ = { day: 0, n: new Map() };
// 录像保存时限：玩家上传的留 7 天，比赛录像留 30 天；开服时和之后每小时清一次。要改天数就改这两个数
const KEEP_TRAIN = 7, KEEP_MATCH = 30;
function sweep() {
  const now = Date.now(), old = (d, days) => { let n = []; try { for (const f of fs.readdirSync(d)) { const p = path.join(d, f), s = fs.statSync(p); if (s.isFile() && now - s.mtimeMs > days * 864e5) { fs.unlinkSync(p); n.push(f); } } } catch (e) {} return n; };
  const a = old(TDIR, KEEP_TRAIN), b = old(RDIR, KEEP_MATCH);
  if (b.length) { const S = new Set(b); for (const m of (D && D.matches) || []) if (m.rep && S.has(m.id + '.bin')) m.rep = false; save(); }
  if (a.length || b.length) console.log('清理过期录像：上传的 ' + a.length + ' 局，比赛的 ' + b.length + ' 局');
}
setTimeout(sweep, 3000).unref(); setInterval(sweep, 36e5).unref();
function trainList() { try { return fs.readdirSync(TDIR).filter(f => f.endsWith('.bpr')).sort().map(f => { const s = fs.statSync(path.join(TDIR, f)); return { f, n: s.size, at: s.mtimeMs }; }); } catch (e) { return []; } }
function tarHead(name, size, at) { const h = Buffer.alloc(512); h.write(name.slice(0, 99), 0); h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116); h.write(size.toString(8).padStart(11, '0') + '\0', 124); h.write(Math.floor(at / 1000).toString(8).padStart(11, '0') + '\0', 136); h.write('        ', 148); h.write('0', 156); h.write('ustar\0' + '00', 257); let c = 0; for (const x of h) c += x; h.write(c.toString(8).padStart(6, '0') + '\0 ', 148); return h; }

async function handle(req, res, u) {
  try {
    const q = new URL(req.url, 'http://x').searchParams;
    if (u === '/api/state') { const w = who(q.get('tok')); return out(res, 200, { me: w ? { pid: w.pid, admin: !!w.admin } : null, ...pub(!!(w && w.admin)) }); }
    if (u.startsWith('/api/replay/') && req.method === 'GET') {
      const id = u.slice(12).replace(/[^a-z0-9]/g, ''); const f = path.join(RDIR, id + '.bin');
      if (!id || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'max-age=3600' }); fs.createReadStream(f).pipe(res); return;
    }
    if (u === '/api/train/all' && req.method === 'GET') { // 管理员打包下载玩家上传的录像（.tar）；win=1 只要人赢了电脑的，pvp=1 只要真人对战
      const w = who(q.get('tok')); if (!w || !w.admin) return out(res, 403, { err: '没有权限' });
      const L = trainList().filter(x => q.get('pvp') === '1' ? /-pvp-/.test(x.f) : q.get('win') === '1' ? /-w1-/.test(x.f) && !/-pvp-/.test(x.f) : true);
      if (q.get('win') !== '1') try { // 比赛的录像本来就自动存着，一起打包（都是真人对战）
        for (const f of fs.readdirSync(RDIR)) if (f.endsWith('.bin')) { const s = fs.statSync(path.join(RDIR, f)); L.push({ f: 'match-' + f.replace('.bin', '') + '-pvp.bpr', n: s.size, at: s.mtimeMs, p: path.join(RDIR, f) }); } } catch (e) {}
      res.writeHead(200, { 'Content-Type': 'application/x-tar', 'Content-Disposition': 'attachment; filename="train.tar"', 'Cache-Control': 'no-store' });
      for (const x of L) { let b; try { b = fs.readFileSync(x.p || path.join(TDIR, x.f)); } catch (e) { continue; } res.write(tarHead(x.f, b.length, x.at)); res.write(b); const r = b.length % 512; if (r) res.write(Buffer.alloc(512 - r)); }
      res.end(Buffer.alloc(1024)); return;
    }
    if (req.method !== 'POST') { res.writeHead(405); res.end(); return; }
    if (u === '/api/train') { // 玩家自愿上传的录像，用来训练电脑：不记名、不记地址；每个地址每天最多 20 局，总量满了删最旧的
      const ra = String(req.socket.remoteAddress || ''), ip = /127\.0\.0\.1$|^::1$/.test(ra) ? String(req.headers['x-forwarded-for'] || ra).split(',').pop().trim() : ra, day = Math.floor(Date.now() / 864e5);
      if (TQ.day !== day) { TQ.day = day; TQ.n.clear(); } const c = TQ.n.get(ip) || 0; if (c >= 20) return out(res, 429, { err: '今天传得够多啦，明天再来' });
      TQ.n.set(ip, c + 1); const b = await body(req, 2 * 1024 * 1024); if (b.length < 200 || b[0] !== 0x1f || b[1] !== 0x8b) return out(res, 400, { err: '不是录像文件' });
      let J; try { const z = require('zlib').gunzipSync(b, { maxOutputLength: 40 * 1024 * 1024 }); const n = z.readUInt32LE(0); J = JSON.parse(z.subarray(4, 4 + n).toString('utf8')); if (!J.cfg || !Array.isArray(J.man) || !Array.isArray(J.fr)) throw 0; } catch (e) { return out(res, 400, { err: '录像打不开' }); }
      const cl = (v, n) => String(v == null ? '' : v).replace(/[^a-zA-Z0-9]/g, '').slice(0, n) || 'x', side = q.get('side') === '1' ? 1 : 0;
      fs.mkdirSync(TDIR, { recursive: true }); fs.writeFileSync(path.join(TDIR, Date.now().toString(36) + '-' + cl(J.cfg.sc, 20) + '-' + cl(J.cfg.diff, 8) + '-s' + side + '-w' + (J.win === side ? 1 : 0) + (q.get('pvp') === '1' ? '-pvp' : '') + '-' + rid(3) + '.bpr'), b);
      const L = trainList(); let t = L.reduce((a, x) => a + x.n, 0); while (t > 300 * 1024 * 1024 && L.length) { const x = L.shift(); t -= x.n; try { fs.unlinkSync(path.join(TDIR, x.f)); } catch (e) {} }
      return out(res, 200, { ok: 1 });
    }
    if (u === '/api/replay') { // 录像：原样保存（客户端已压缩），只收比赛里的选手传的
      const w = who(q.get('tok')), m = D.matches.find(x => x.id === q.get('mid'));
      if (!w || !m || (sideOf(m, w.pid) < 0 && !w.admin)) return out(res, 403, { err: '没有权限' });
      const b = await body(req, 30 * 1024 * 1024); fs.writeFileSync(path.join(RDIR, m.id + '.bin'), b); m.rep = true; save(); return out(res, 200, { ok: 1 });
    }
    const B = JSON.parse((await body(req, 64 * 1024)).toString('utf8') || '{}');
    if (u === '/api/login') {
      if (B.rk) { /* 用排位账号登录：找绑定了这个账号的选手位 */const r = RANK && RANK.byTok(String(B.rk)); if (!r) return out(res, 403, { err: '排位账号没登录' });
        const pl = D.players.find(x => x.uid === r.uid); if (!pl) return out(res, 403, { err: '你的账号「' + r.name + '」还没被管理员加进比赛' });
        const tok = rid(12); D.tokens[tok] = { pid: pl.id }; save(); return out(res, 200, { tok }); }
      const name = String(B.name || ''), p = String(B.pin || '');
      if (name === 'admin' || name === '管理员') { if (p !== D.admin.pin) return out(res, 403, { err: '密码不对' }); const tok = rid(12); D.tokens[tok] = { pid: -1, admin: 1 }; save(); return out(res, 200, { tok }); }
      const pl = D.players.find(x => pname(x) === name || String(x.id) === name);
      if (!pl || pl.pin !== p) return out(res, 403, { err: '名字或密码不对' });
      const tok = rid(12); D.tokens[tok] = { pid: pl.id }; save(); return out(res, 200, { tok });
    }
    const w = who(B.tok); if (!w) return out(res, 401, { err: '请重新登录' });
    if (u === '/api/ready') {
      const m = D.matches.find(x => x.id === B.mid); if (!m) return out(res, 404, { err: '没有这场比赛' });
      if (m.st === 'done') return out(res, 400, { err: '这场已经结束了' });
      const sd = sideOf(m, w.pid); if (sd < 0) return out(res, 403, { err: '这场没有你' });
      if (B.cancel) { delete m.ready[w.pid]; if (m.host === w.pid && !m.room) m.host = null; save(); return out(res, 200, pub(false)); }
      { const o = D.matches.find(x => x !== m && x.st !== 'done' && !x.res && (x.ready[w.pid] || x.st === 'live' && sideOf(x, w.pid) >= 0)); /* 一个人同时只能准备一场 */
        if (o) return out(res, 400, { err: o.st === 'live' ? '你还有一场正在进行（第 ' + o.round + ' 轮 ' + o.type + '），打完再准备这场' : '你已经在第 ' + o.round + ' 轮 ' + o.type + ' 点了准备，先取消那场' }); }
      m.ready[w.pid] = Date.now(); if (B.fac != null) m.fac[w.pid] = +B.fac;
      if (m.host == null) m.host = w.pid;
      const all = m.t[0].concat(m.t[1]);
      if (!m.room && all.every(p => m.ready[p])) { m.room = code4(); m.st = 'live'; m.liveAt = Date.now(); }
      save(); return out(res, 200, pub(false));
    }
    if (u === '/api/result') {
      const m = D.matches.find(x => x.id === B.mid); if (!m) return out(res, 404, { err: '没有这场比赛' });
      if (sideOf(m, w.pid) < 0) return out(res, 403, { err: '这场没有你' });
      const win = B.win === 0 || B.win === 1 ? B.win : 2;
      m.reps[w.pid] = { win, pct: Array.isArray(B.pct) ? B.pct.slice(0, 2).map(x => Math.max(0, Math.min(100, +x || 0))) : null, t: +B.t || 0, host: m.host === w.pid, at: Date.now() };
      if (m.st !== 'done' || m.res && m.res.by === 'one') settle(m);
      save(); return out(res, 200, { ok: 1, st: m.st });
    }
    if (u === '/api/admin') {
      if (!w.admin) return out(res, 403, { err: '只有管理员能操作' });
      const a = B.act;
      if (a === 'bind') { /* 选手位绑定排位账号（空着就解绑） */const p = D.players[+B.pid]; if (!p) return out(res, 404, { err: '没有这个位置' });
        const nm = String(B.name || '').trim(); if (!nm) { delete p.uid; } else { const r = RANK && RANK.byName(nm); if (!r) return out(res, 400, { err: '没有叫「' + nm + '」的排位账号' }); if (D.players.some(x => x !== p && x.uid === r.uid)) return out(res, 400, { err: '这个账号已经绑在别的位置上了' }); p.uid = r.uid; p.on = true; }
        for (const k in D.tokens) if (D.tokens[k].pid === p.id) delete D.tokens[k]; }
      else if (a === 'rkreset') { /* 排位账号忘了密码：管理员重置成 6 位数字 */const r = RANK && RANK.resetPw(B.name); if (!r) return out(res, 400, { err: '没有这个排位账号' }); save(); return out(res, 200, { ...pub(true), rkreset: r }); }
      else if (a === 'names') { (B.names || []).slice(0, NP).forEach((n, i) => { n = String(n || '').trim().slice(0, 16); if (n && !D.players.some((p, j) => j !== i && p.name === n)) D.players[i].name = n; }); if (Array.isArray(B.on)) B.on.slice(0, NP).forEach((v, i) => { D.players[i].on = !!v; }); }
      else if (a === 'repin') { const p = D.players[+B.pid]; if (p) { p.pin = pin(); for (const k in D.tokens) if (D.tokens[k].pid === p.id) delete D.tokens[k]; } }
      else if (a === 'round') { if (!TYPES[B.type]) return out(res, 400, { err: '类型不对' }); if (!newRound(B.type)) return out(res, 400, { err: '参赛人数不够排 ' + B.type }); }
      else if (a === 'allrounds') { /* 一次把剩下的轮次排完（每种 3 轮） */if (!TYPES[B.type]) return out(res, 400, { err: '类型不对' }); let k = 0; while (D.rounds.filter(r => r.type === B.type && !r.custom).length < 3 && k++ < 3) if (!newRound(B.type)) return out(res, 400, { err: '参赛人数不够排 ' + B.type }); }
      else if (a === 'custom') { /* 管理员手动加一场：指定双方选手 */const A = (B.a || []).map(Number), Bb = (B.b || []).map(Number), all = A.concat(Bb);
        if (!A.length || A.length !== Bb.length || A.length > 3 || new Set(all).size !== all.length || all.some(x => !D.players.some(p => p.id === x))) return out(res, 400, { err: '双方人数要一样（1～3 人），而且不能重复' });
        const type = A.length + 'v' + A.length, st = D.settings[type] || { size: 'm', mt: 'm' }, era = [0, 1, 2].includes(+B.era) ? +B.era : (st.era | 0);
        const sz = ['s', 'm', 'l'].includes(B.size) ? B.size : st.size, mt = ['s', 'm', 'l', 'h'].includes(B.mt) ? B.mt : st.mt;
        const r = { id: D.rounds.length + 1, type, no: D.rounds.filter(x => x.custom).length + 1, custom: 1, at: Date.now() }; D.rounds.push(r);
        D.matches.push({ id: 'm' + rid(3), round: r.id, type, t: [A, Bb], seed: rid(3), size: sz, mt, era, mode: MODES.includes(B.mode) ? B.mode : st.mode === 'we' ? 'we' : 'rt', ready: {}, fac: {}, host: null, room: null, st: 'wait', res: null, reps: {}, rep: false, at: Date.now() }); save(); }
      else if (a === 'setres') { const m = D.matches.find(x => x.id === B.mid); if (!m) return out(res, 404, { err: '没有这场比赛' });
        if (B.win === 'void') { m.res = null; m.st = 'wait'; m.ready = {}; m.host = null; m.room = null; m.reps = {}; m.conflict = false; }
        else { const win = B.win === 0 || B.win === 1 ? B.win : null; m.res = { win, draw: win == null, pct: null, t: 0, by: 'admin', at: Date.now() }; m.st = 'done'; m.conflict = false; } }
      else if (a === 'reopen') { const m = D.matches.find(x => x.id === B.mid); if (m) { m.ready = {}; m.host = null; m.room = null; m.st = m.res ? 'done' : 'wait'; m.seed = rid(3); } }
      else if (a === 'editmatch') { /* 单独改某一场的规模、地图、时代（还没开打的才能改） */const m = D.matches.find(x => x.id === B.mid); if (!m) return out(res, 404, { err: '没有这场比赛' });
        if (m.st !== 'wait' || m.room || m.res) return out(res, 400, { err: '这场已经开打或打完了，先「作废重打」再改' });
        if (['s', 'm', 'l'].includes(B.size)) m.size = B.size; if (['s', 'm', 'l', 'h'].includes(B.mt)) m.mt = B.mt; if (MODES.includes(B.mode)) m.mode = B.mode;
        if ([0, 1, 2].includes(+B.era) && +B.era !== (m.era | 0)) { m.era = +B.era; m.fac = {}; m.ready = {}; m.host = null; } }
      else if (a === 'delround') { const r = D.rounds[D.rounds.length - 1]; if (r) { D.matches = D.matches.filter(m => m.round !== r.id); D.rounds.pop(); } }
      else if (a === 'settings') { for (const t of Object.keys(TYPES)) { const s = B.settings && B.settings[t]; if (s && ['s', 'm', 'l'].includes(s.size) && ['s', 'm', 'l', 'h'].includes(s.mt)) { const era = [0, 1, 2].includes(+s.era) ? +s.era : 0; const mode = s.mode === 'we' ? 'we' : 'rt'; D.settings[t] = { size: s.size, mt: s.mt, era, mode }; for (const m of D.matches) if (m.type === t && m.st === 'wait' && !m.room && !m.res) { if (m.era !== era) m.fac = {}; m.era = era; if (s.mode) m.mode = mode; } } } }
      else if (a === 'reset') { const keep = D.players, ad = D.admin; D = fresh(); D.players = keep; D.admin = ad; }
      else return out(res, 400, { err: '未知操作' });
      save(); return out(res, 200, pub(true));
    }
    out(res, 404, { err: '没有这个接口' });
  } catch (e) { out(res, 500, { err: '服务器出错：' + e.message }); }
}
load();
module.exports = { handle };
