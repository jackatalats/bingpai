// 兵牌战役 · 局域网联机服务器（不依赖任何第三方包，Node 18+ 直接运行）
// 用法：node server.js [端口]   默认端口 8737
// 作用：1) 把游戏网页发给同一局域网里的浏览器；2) 用 WebSocket 在房间里转发各玩家的状态（presence）。
// 游戏逻辑全部在房主的游戏里跑，服务器只负责转发。
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto'), dgram = require('dgram');
const DISC_PORT = 8738;                      // 局域网广播发现房间用的 UDP 端口
const SID = crypto.randomBytes(4).toString('hex'); // 本服务器的随机编号，用来认出自己的广播

let PORT = +process.argv.slice(2).find(a => /^\d+$/.test(a)) || +process.env.BP_PORT || 8737;
// 公网模式（放在云服务器上给大家远程联机）：node server.js --public [端口]
// 和局域网模式的区别：可以同时开很多房间，用 4 位房间码加入；不做局域网广播；网页上显示「在线联机」。
const PUBLIC = process.argv.includes('--public') || process.env.BP_PUBLIC === '1';
const MAX_ROOMS = 300, MAX_CONNS = 800;
// 比赛管理（账号、赛程、结果、录像）：只在公网模式下启用，代码在 tour.js
const TOUR = PUBLIC && fs.existsSync(path.join(__dirname, 'tour.js')) ? require('./tour.js') : null;
let GAME = process.env.BP_GAME || [path.join(__dirname, 'index.html'), path.join(__dirname, '..', 'index.html')].find(f => fs.existsSync(f)) || path.join(__dirname, 'index.html');

function lanIPs() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || [])
    if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  return out;
}

const STATIC = { '/apple-touch-icon.png': 'image/png', '/icon-192.png': 'image/png', '/icon-512.png': 'image/png', '/manifest.webmanifest': 'application/manifest+json' };
// ---------- HTTP：发游戏网页，并告诉网页“你在局域网服务器上” ----------
function page() {
  const html = fs.readFileSync(GAME, 'utf8');
  const inj = `<script>window.BP_LAN=${JSON.stringify(PUBLIC ? { port: PORT, pub: 1, ips: [] } : { port: PORT, ips: lanIPs() })};</script>`;
  return html.includes('<head>') ? html.replace('<head>', '<head>' + inj) : inj + html;
}
const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  if (TOUR && u.startsWith('/api/')) { TOUR.handle(req, res, u); return; }
  if (u === '/' || u === '/index.html') {
    try { const b = page(); res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(b); }
    catch (e) { res.writeHead(500); res.end('找不到游戏文件：' + GAME); }
  } else if (STATIC[u]) {
    // 添加到主屏幕用的图标和应用清单：放在 index.html 旁边；没有就回 404，不影响游戏
    const f = [path.join(path.dirname(GAME), u.slice(1)), path.join(__dirname, u.slice(1))].find(x => fs.existsSync(x));
    if (!f) { res.writeHead(404); res.end(); }
    else { res.writeHead(200, { 'Content-Type': STATIC[u], 'Cache-Control': 'max-age=86400' }); fs.createReadStream(f).pipe(res); }
  } else if (u === '/favicon.ico') { res.writeHead(204); res.end();
  } else if (u === '/hosts') {
    // 同一局域网里正在开房间的服务器（包括本机）
    const now = Date.now(), list = [];
    const mine = roomSummary(); if (mine) list.push({ self: true, ip: 'localhost', port: PORT, name: os.hostname(), ...mine });
    for (const [k, h] of found) { if (now - h.at > 5000) { found.delete(k); continue; } if (h.room) list.push({ self: false, ip: h.ip, port: h.port, name: h.name, ...h.room }); }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(list));
  } else if (u === '/rooms') {
    // 公网模式的房间列表：只列有房主、还没开战的房间（开战的也列出来但标“进行中”）
    const list = [];
    for (const [name, r] of rooms) { if (!name.startsWith('bzb-') || name === 'bzb-lan') continue;
      for (const c of r.values()) if (c.p && c.p.role === 'host' && c.p.cfg) { const cf = c.p.cfg;
        list.push({ code: name.slice(4), sc: cf.sc, era: [1, 2].includes(cf.era) ? cf.era : 0, mode: cf.mode, n: r.size, started: cf.st === 1, map: cf.map && cf.map.n ? String(cf.map.n).slice(0, 24) : '' }); break; } }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(list.slice(0, 60)));
  } else if (u === '/info') {
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ port: PORT, ips: lanIPs(), rooms: [...rooms.keys()] }));
  } else { res.writeHead(404); res.end(); }
});

// ---------- 极简 WebSocket（RFC 6455，只用文本帧） ----------
function accept(req, sock) {
  const key = req.headers['sec-websocket-key'];
  if (!key) { sock.destroy(); return null; }
  const acc = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + acc + '\r\n\r\n');
  sock.setNoDelay(true);
  return sock;
}
function frame(str) {
  const p = Buffer.from(str, 'utf8'), n = p.length;
  let h;
  if (n < 126) { h = Buffer.alloc(2); h[1] = n; }
  else if (n < 65536) { h = Buffer.alloc(4); h[1] = 126; h.writeUInt16BE(n, 2); }
  else { h = Buffer.alloc(10); h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2); }
  h[0] = 0x81; return Buffer.concat([h, p]);
}
function reader(onText, onClose) {
  let buf = Buffer.alloc(0), parts = [];
  return chunk => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = buf[0] & 0x80, op = buf[0] & 0x0f, masked = buf[1] & 0x80; let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      if (len > 4 * 1024 * 1024) { onClose(); return; }
      const mk = masked ? buf.slice(off, off + 4) : null; if (masked) off += 4;
      if (buf.length < off + len) return;
      const data = buf.slice(off, off + len); buf = buf.slice(off + len);
      if (mk) for (let i = 0; i < data.length; i++) data[i] ^= mk[i & 3];
      if (op === 0x8) { onClose(); return; }
      if (op === 0x9) continue; // ping：浏览器不会主动发，忽略
      if (op === 0x1 || op === 0x0) { parts.push(data); if (fin) { const s = Buffer.concat(parts).toString('utf8'); parts = []; onText(s); } }
    }
  };
}

// ---------- 房间：每个连接一份 presence，补丁合并后广播 ----------
const rooms = new Map(); // name -> Map(id -> {sock, p})
let nextId = 1;
const conns = new Set();
// 房间里的玩家每 1.5 秒会发一次心跳；20 秒没动静的连接（比如手机锁屏、直接断网）就清掉
setInterval(() => { const now = Date.now(); for (const c of [...conns]) if (c.room && now - c.at > 20000) c.kill(); }, 5000).unref();
function send(c, obj) { try { c.sock.write(frame(JSON.stringify(obj))); } catch (e) {} }
function bcast(room, obj, except) { const s = frame(JSON.stringify(obj)); for (const c of room.values()) if (c !== except) { try { c.sock.write(s); } catch (e) {} } }

server.on('upgrade', (req, sock) => {
  if (!req.url.startsWith('/ws')) { sock.destroy(); return; }
  if (conns.size >= MAX_CONNS) { sock.destroy(); return; }
  if (!accept(req, sock)) return;
  const me = { id: 'p' + (nextId++), sock, p: {}, room: null, at: Date.now() };
  conns.add(me);
  const leave = () => {
    if (!me.room) return; const r = rooms.get(me.room); if (!r) return;
    r.delete(me.id); bcast(r, { t: 'x', id: me.id }); if (!r.size) rooms.delete(me.room); me.room = null;
  };
  sock.on('data', reader(txt => {
    let m; try { m = JSON.parse(txt); } catch (e) { return; }
    me.at = Date.now();
    if (m.t === 'join' && typeof m.room === 'string') {
      leave(); const nm = m.room.slice(0, 40); if (!rooms.has(nm) && rooms.size >= MAX_ROOMS) { send(me, { t: 'full' }); return; } me.room = nm; if (!rooms.has(me.room)) rooms.set(me.room, new Map());
      const r = rooms.get(me.room); r.set(me.id, me); me.p = {};
      send(me, { t: 'hello', id: me.id, peers: [...r.values()].filter(c => c !== me).map(c => ({ id: c.id, p: c.p })) });
      bcast(r, { t: 'p', id: me.id, d: {} }, me);
    } else if (m.t === 'p' && me.room && m.d && typeof m.d === 'object') {
      Object.assign(me.p, m.d); bcast(rooms.get(me.room), { t: 'p', id: me.id, d: m.d }, me);
    } else if (m.t === 'v' && me.room && typeof m.a === 'string' && m.a.length < 6000 && Array.isArray(m.to)) {
      /* 队友语音：只转给指定的队友，不存 */const r = rooms.get(me.room); if (!r) return; const s2 = frame(JSON.stringify({ t: 'v', id: me.id, a: m.a, q: m.q | 0 }));
      for (const id of m.to.slice(0, 7)) { const c = r.get(id); if (c && c !== me) { try { c.sock.write(s2); } catch (e) {} } }
    } else if (m.t === 'leave') leave();
  }, () => { leave(); try { sock.end(); } catch (e) {} }));
  sock.on('close', () => { leave(); conns.delete(me); }); sock.on('error', () => { leave(); conns.delete(me); });
  me.kill = () => { leave(); conns.delete(me); try { sock.destroy(); } catch (e) {} };
});

// ---------- 局域网发现：每 1.5 秒广播一次“这里有房间”，同时收听别人的广播 ----------
function roomSummary() {
  const r = rooms.get('bzb-lan'); if (!r) return null;
  for (const c of r.values()) if (c.p && c.p.role === 'host' && c.p.cfg) return { sc: c.p.cfg.sc, era: [1, 2].includes(c.p.cfg.era) ? c.p.cfg.era : 0, mode: c.p.cfg.mode, n: r.size, started: c.p.cfg.st === 1 };
  return null;
}
const found = new Map(); // "ip:port" -> {ip, port, name, room, at}
function bcastAddrs() {
  const out = new Set(['255.255.255.255']);
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) {
    if (a.family !== 'IPv4' || a.internal || !a.netmask) continue;
    const ip = a.address.split('.').map(Number), m = a.netmask.split('.').map(Number);
    out.add(ip.map((v, i) => (v & m[i]) | (~m[i] & 255)).join('.'));
  }
  return [...out];
}
function startDiscovery() {
  let sock;
  try { sock = dgram.createSocket({ type: 'udp4', reuseAddr: true }); } catch (e) { return; }
  sock.on('error', () => { try { sock.close(); } catch (e) {} });
  sock.on('message', (buf, rinfo) => {
    let m; try { m = JSON.parse(buf.toString('utf8')); } catch (e) { return; }
    if (!m || m.bp !== 1 || m.sid === SID) return;
    found.set(rinfo.address + ':' + m.port, { ip: rinfo.address, port: m.port, name: String(m.name || '').slice(0, 40), room: m.room || null, at: Date.now() });
  });
  sock.bind(DISC_PORT, () => {
    try { sock.setBroadcast(true); } catch (e) {}
    const beat = () => {
      const msg = Buffer.from(JSON.stringify({ bp: 1, sid: SID, port: PORT, name: os.hostname(), room: roomSummary() }));
      for (const a of bcastAddrs()) sock.send(msg, DISC_PORT, a, () => {});
    };
    beat(); setInterval(beat, 1500).unref();
  });
}

// 直接运行：node server.js [端口]；被桌面版 require 时用 start()
function start(port, game, cb) {
  if (port) PORT = port; if (game) GAME = game;
  server.once('error', e => cb && cb(e));
  server.listen(PORT, '0.0.0.0', () => {
    if (PUBLIC) {
      console.log('兵牌战役在线联机服务器已启动（公网模式），端口 ' + PORT);
      console.log('  大家用浏览器打开：http://<服务器公网IP>:' + PORT);
      console.log('  记得在云服务器控制台的防火墙/安全组里放行 TCP ' + PORT);
    } else {
      console.log('兵牌战役局域网服务器已启动');
      console.log('  本机：  http://localhost:' + PORT);
      for (const ip of lanIPs()) console.log('  局域网：http://' + ip + ':' + PORT);
      startDiscovery();
    }
    cb && cb(null, PORT);
  });
}
if (require.main === module) start();
module.exports = { start, lanIPs, get port() { return PORT; } };
