// 兵牌战役 · 局域网联机服务器（不依赖任何第三方包，Node 18+ 直接运行）
// 用法：node server.js [端口]   默认端口 8737
// 作用：1) 把游戏网页发给同一局域网里的浏览器；2) 用 WebSocket 在房间里转发各玩家的状态（presence）。
// 游戏逻辑全部在房主的游戏里跑，服务器只负责转发。
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto'), dgram = require('dgram'), zlib = require('zlib');
const DISC_PORT = 8738;                      // 局域网广播发现房间用的 UDP 端口
const SID = crypto.randomBytes(4).toString('hex'); // 本服务器的随机编号，用来认出自己的广播

let PORT = +process.argv.slice(2).find(a => /^\d+$/.test(a)) || +process.env.BP_PORT || 8737;
// 公网模式（放在云服务器上给大家远程联机）：node server.js --public [端口]
// 和局域网模式的区别：可以同时开很多房间，用 4 位房间码加入；不做局域网广播；网页上显示「在线联机」。
const PUBLIC = process.argv.includes('--public') || process.env.BP_PUBLIC === '1';
const MAX_ROOMS = 300, MAX_CONNS = 800;
// 比赛管理（账号、赛程、结果、录像）：只在公网模式下启用，代码在 tour.js
const TOUR = PUBLIC && fs.existsSync(path.join(__dirname, 'tour.js')) ? require('./tour.js') : null;
// 排位匹配（自己注册账号、按时代排队、Elo 积分）：也只在公网模式下启用，代码在 rank.js
const RANK = PUBLIC && fs.existsSync(path.join(__dirname, 'rank.js')) ? require('./rank.js') : null;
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
// ---------- 小壳：网页大头从 CDN（GitHub 镜像）下，服务器只发几 KB ----------
// update.sh 换网页时会写 cdn.txt（提交号 分块数 校验码）；校验码和本地 index.html 对得上才用小壳，否则照旧整页发。
let SHELL = { key: '', html: null };
function shellPage() {
  if (!PUBLIC) return null;
  try {
    const cf = path.join(path.dirname(GAME), 'cdn.txt'); if (!fs.existsSync(cf)) return null;
    const st = fs.statSync(GAME), cs = fs.statSync(cf), key = st.mtimeMs + ':' + st.size + ':' + cs.mtimeMs;
    if (SHELL.key === key) return SHELL.html;
    const [c, n, sum] = fs.readFileSync(cf, 'utf8').trim().split(/\s+/);
    const real = crypto.createHash('sha256').update(fs.readFileSync(GAME)).digest('hex');
    SHELL = { key, html: null };
    if (!/^[0-9a-f]{7,40}$/.test(c || '') || !(+n > 0) || sum !== real) return null;
    const lan = JSON.stringify({ port: PORT, pub: 1, ips: [] });
    SHELL.html = `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>兵牌战役</title>
<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><meta name="apple-mobile-web-app-capable" content="yes">
<style>html,body{margin:0;height:100%;background:#2a1e14;color:#e9d9b4;font:16px/1.6 "PingFang SC","Microsoft YaHei",sans-serif}#ld{position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px}#bar{width:220px;height:8px;border-radius:4px;background:#4a3826;overflow:hidden}#bar i{display:block;height:100%;width:0;background:#c9a24a;transition:width .2s}</style></head>
<body><div id="ld"><div>兵牌战役 · 正在载入</div><div id="bar"><i></i></div><div id="tx" style="font-size:13px;opacity:.75"></div></div>
<script>(function(){var C=${JSON.stringify(c)},N=${+n},SUM=${JSON.stringify(sum)},LAN=${lan};
var H=['https://fastly.jsdelivr.net','https://gcore.jsdelivr.net','https://cdn.jsdelivr.net'],bar=document.querySelector('#bar i'),tx=document.getElementById('tx');
function full(){location.replace('/?full=1');}
function sha(b){var K=[],H0=[],p=2,n=0;function f(x){return(x-Math.floor(x))*4294967296|0}while(n<64){for(var q=2;q*q<=p;q++)if(p%q==0)break;if(q*q>p){if(n<8)H0[n]=f(Math.pow(p,1/2));K[n++]=f(Math.pow(p,1/3));}p++;}
 var l=b.length,L=((l+9+63)>>6)<<6,m=new Uint8Array(L);m.set(b);m[l]=128;var bl=l*8;for(var i=0;i<4;i++)m[L-1-i]=(bl/Math.pow(2,8*i))&255;var W=new Int32Array(64),h=H0.slice();
 for(var o=0;o<L;o+=64){for(i=0;i<16;i++)W[i]=m[o+i*4]<<24|m[o+i*4+1]<<16|m[o+i*4+2]<<8|m[o+i*4+3];for(i=16;i<64;i++){var a=W[i-15],c=W[i-2];W[i]=((a>>>7|a<<25)^(a>>>18|a<<14)^a>>>3)+W[i-7]+((c>>>17|c<<15)^(c>>>19|c<<13)^c>>>10)+W[i-16]|0;}
  var A=h[0],B=h[1],Cc=h[2],D=h[3],E=h[4],F=h[5],G=h[6],Hh=h[7];for(i=0;i<64;i++){var t1=Hh+((E>>>6|E<<26)^(E>>>11|E<<21)^(E>>>25|E<<7))+(E&F^~E&G)+K[i]+W[i]|0,t2=((A>>>2|A<<30)^(A>>>13|A<<19)^(A>>>22|A<<10))+(A&B^A&Cc^B&Cc)|0;Hh=G;G=F;F=E;E=D+t1|0;D=Cc;Cc=B;B=A;A=t1+t2|0;}
  h[0]=h[0]+A|0;h[1]=h[1]+B|0;h[2]=h[2]+Cc|0;h[3]=h[3]+D|0;h[4]=h[4]+E|0;h[5]=h[5]+F|0;h[6]=h[6]+G|0;h[7]=h[7]+Hh|0;}
 var s='';for(i=0;i<8;i++)s+=('00000000'+(h[i]>>>0).toString(16)).slice(-8);return s;}
function idb(){return new Promise(function(r){try{var q=indexedDB.open('bp-shell',1);q.onupgradeneeded=function(){q.result.createObjectStore('f');};q.onsuccess=function(){r(q.result);};q.onerror=function(){r(null);};}catch(e){r(null);}});}
function iget(db,k){return new Promise(function(r){if(!db)return r(null);try{var q=db.transaction('f').objectStore('f').get(k);q.onsuccess=function(){r(q.result||null);};q.onerror=function(){r(null);};}catch(e){r(null);}});}
function iput(db,k,v){try{var s=db.transaction('f','readwrite').objectStore('f');s.clear();s.put(v,k);}catch(e){}}
function get(i,hi){var nm='p'+('0'+i).slice(-2);return new Promise(function(res,rej){var x=new XMLHttpRequest();x.open('GET',H[hi]+'/gh/jackatalats/bingpai@'+C+'/parts/'+nm);x.responseType='arraybuffer';x.timeout=25000;
 x.onload=function(){x.status==200?res(new Uint8Array(x.response)):rej();};x.onerror=x.ontimeout=function(){rej();};x.send();}).catch(function(){if(hi+1<H.length)return get(i,hi+1);throw 0;});}
function run(u8){var html=new TextDecoder('utf-8').decode(u8),inj='<script>window.BP_LAN='+JSON.stringify(LAN)+';<\\/script>';html=html.indexOf('<head>')>=0?html.replace('<head>','<head>'+inj):inj+html;document.open();document.write(html);document.close();}
idb().then(function(db){return iget(db,SUM).then(function(hit){if(hit){run(new Uint8Array(hit));return;}
 var got=0,P=[];for(var i=0;i<N;i++)P.push(get(i,0).then(function(b){got++;bar.style.width=(got/N*100)+'%';tx.textContent=got+' / '+N;return b;}));
 var to=setTimeout(full,60000);
 Promise.all(P).then(function(L){clearTimeout(to);var t=0;L.forEach(function(b){t+=b.length;});var u=new Uint8Array(t),o=0;L.forEach(function(b){u.set(b,o);o+=b.length;});
  tx.textContent='校验中…';setTimeout(function(){if(sha(u)!==SUM){full();return;}if(db)iput(db,SUM,u.buffer);run(u);},20);}).catch(function(){clearTimeout(to);full();});});});
})();</script></body></html>`;
    return SHELL.html;
  } catch (e) { return null; }
}
const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  if (RANK && u.startsWith('/api/rk/')) { RANK.handle(req, res, u); return; }
  if (TOUR && u.startsWith('/api/')) { TOUR.handle(req, res, u); return; }
  if (u === '/' || u === '/index.html') {
    try { const sh = req.url.includes('full=1') ? null : shellPage(); const b = sh || page(); res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(b); }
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
  // 压缩：浏览器支持就开（战场数据能压到四分之一）。iOS 15 的浏览器压缩有毛病，会断线，跳过
  const zip = /permessage-deflate/.test(req.headers['sec-websocket-extensions'] || '') && !/OS 15_|Version\/15\./.test(req.headers['user-agent'] || '');
  sock.zip = zip;
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + acc + (zip ? '\r\nSec-WebSocket-Extensions: permessage-deflate; server_no_context_takeover; client_no_context_takeover' : '') + '\r\n\r\n');
  sock.setNoDelay(true);
  return sock;
}
const TAIL = Buffer.from([0, 0, 0xff, 0xff]);
function head(op, n) {
  let h;
  if (n < 126) { h = Buffer.alloc(2); h[1] = n; }
  else if (n < 65536) { h = Buffer.alloc(4); h[1] = 126; h.writeUInt16BE(n, 2); }
  else { h = Buffer.alloc(10); h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2); }
  h[0] = op; return h;
}
function frame(str, zip) {
  let p = Buffer.from(str, 'utf8'), op = 0x81;
  if (zip && p.length > 256) { p = zlib.deflateRawSync(p, { level: 4, finishFlush: zlib.constants.Z_SYNC_FLUSH }); p = p.slice(0, p.length - 4); op = 0xc1; }
  return Buffer.concat([head(op, p.length), p]);
}
function reader(onText, onClose, onPong) {
  let buf = Buffer.alloc(0), parts = [], zp = false;
  return chunk => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = buf[0] & 0x80, rsv = buf[0] & 0x40, op = buf[0] & 0x0f, masked = buf[1] & 0x80; let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      if (len > 4 * 1024 * 1024) { onClose(); return; }
      const mk = masked ? buf.slice(off, off + 4) : null; if (masked) off += 4;
      if (buf.length < off + len) return;
      const data = buf.slice(off, off + len); buf = buf.slice(off + len);
      if (mk) for (let i = 0; i < data.length; i++) data[i] ^= mk[i & 3];
      if (op === 0x8) { onClose(); return; }
      if (op === 0xa) { if (onPong) onPong(data); continue; }
      if (op === 0x9) continue; // ping：浏览器不会主动发，忽略
      if (op === 0x1 || op === 0x0) { if (op === 0x1) zp = !!rsv; parts.push(data); if (fin) { let b = Buffer.concat(parts); parts = []; if (zp) { try { b = zlib.inflateRawSync(Buffer.concat([b, TAIL]), { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: 4 * 1024 * 1024 }); } catch (e) { onClose(); return; } } onText(b.toString('utf8')); } }
    }
  };
}

// ---------- 房间：每个连接一份 presence，补丁合并后广播 ----------
const rooms = new Map(); // name -> Map(id -> {sock, p})
let nextId = 1;
const conns = new Set();
// 房间里的玩家每 1.5 秒会发一次心跳；20 秒没动静的连接（比如手机锁屏、直接断网）就清掉
setInterval(() => { const now = Date.now(); for (const c of [...conns]) if (c.room && now - c.at > 20000) c.kill(); }, 5000).unref();
function send(c, obj) { try { c.sock.write(frame(JSON.stringify(obj), c.sock.zip)); } catch (e) {} }
function bcast(room, obj, except) { const s = JSON.stringify(obj), F = {}; for (const c of room.values()) if (c !== except) { const z = c.sock.zip ? 1 : 0; try { c.sock.write(F[z] || (F[z] = frame(s, z))); } catch (e) {} } }
// 战场画面（snap / snaps）又大又勤，单独处理：
// 1) 多人局里只发给每个人他自己那一边的画面；
// 2) 每发一帧跟一个 ping，对方回了 pong 才算收到。路上最多压 4 帧，再多就先不发、只留最新的一份，网一通马上补上最新画面。
//    （原来网一慢，旧画面全在路上排队，客人看到的是好几秒前的战场，越打越卡）
const MAXF = 4;
function heavy(d) { return d.snap || d.snaps; }
function sideOf(host, c) { const g = host.p.cfg && host.p.cfg.asg; if (!Array.isArray(g) || !c.p.pid) return -1; const a = g.find(a => Array.isArray(a) && a[0] === c.p.pid); return a ? a[1] : -1; }
function cutFor(from, c, d) {
  if (!d.snaps || typeof d.snaps !== 'object') return d; const sd = sideOf(from, c); if (sd < 0 || !d.snaps[sd]) return d;
  return Object.assign({}, d, { snaps: { [sd]: d.snaps[sd] } });
}
function ping(c) { c.sq = (c.sq + 1) >>> 0; const p = Buffer.alloc(4); p.writeUInt32BE(c.sq, 0); c.pt = c.pt || Date.now(); try { c.sock.write(Buffer.concat([head(0x89, 4), p])); } catch (e) {} }
function flush(c) { if (!c.q.size || c.sq - c.ak >= MAXF) return; const Q = c.q; c.q = new Map(); let big = false; for (const [id, d] of Q) { send(c, { t: 'p', id, d }); if (heavy(d)) big = true; } if (big) ping(c); }
function patch(room, from, d) {
  const F = new Map(), big = heavy(d);
  for (const c of room.values()) { if (c === from) continue;
    if (c.sq !== c.ak && Date.now() - c.pt > 4000) { c.ak = c.sq; c.pt = 0; flush(c); } // 不回 pong 的客户端：别一直等
    const x = big ? cutFor(from, c, d) : d, wait = c.q.get(from.id);
    if (wait) { Object.assign(wait, x); continue; } // 这个人的旧画面还没发出去：并进去，只留最新的
    if (big && c.sq - c.ak >= MAXF) { c.q.set(from.id, Object.assign({}, x)); continue; }
    const z = c.sock.zip ? 1 : 0, k = z + ':' + (x === d ? 'a' : Object.keys(x.snaps)[0]); let f = F.get(k); if (!f) F.set(k, f = frame(JSON.stringify({ t: 'p', id: from.id, d: x }), z));
    try { c.sock.write(f); } catch (e) {} if (big) ping(c); }
}

server.on('upgrade', (req, sock) => {
  if (!req.url.startsWith('/ws')) { sock.destroy(); return; }
  if (conns.size >= MAX_CONNS) { sock.destroy(); return; }
  if (!accept(req, sock)) return;
  const me = { id: 'p' + (nextId++), sock, p: {}, room: null, at: Date.now(), q: new Map(), sq: 0, ak: 0, pt: 0 };
  conns.add(me);
  const leave = () => {
    if (!me.room) return; const r = rooms.get(me.room); if (!r) return;
    r.delete(me.id); me.q.clear(); for (const c of r.values()) c.q.delete(me.id); bcast(r, { t: 'x', id: me.id }); if (!r.size) rooms.delete(me.room); me.room = null;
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
      Object.assign(me.p, m.d); patch(rooms.get(me.room), me, m.d);
    } else if (m.t === 'v' && me.room && typeof m.a === 'string' && m.a.length < 6000 && Array.isArray(m.to)) {
      /* 队友语音：只转给指定的队友，不存 */const r = rooms.get(me.room); if (!r) return; const s2 = JSON.stringify({ t: 'v', id: me.id, a: m.a, q: m.q | 0 });
      for (const id of m.to.slice(0, 7)) { const c = r.get(id); if (c && c !== me && c.sock.writableLength < 65536) { try { c.sock.write(frame(s2)); } catch (e) {} } }
    } else if (m.t === 'leave') leave();
  }, () => { leave(); try { sock.end(); } catch (e) {} }, b => { if (b.length !== 4) return; const n = b.readUInt32BE(0); if (n > me.ak && n <= me.sq) { me.ak = n; me.at = Date.now(); me.pt = me.ak === me.sq ? 0 : Date.now(); flush(me); } }));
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
