// Malformed requests, end of file and slow connections: node test/faults.js [server.js to test] (ports 7120-7121)
const http = require('http'), net = require('net'), crypto = require('crypto'), cp = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const target = process.argv[2] || path.join(__dirname, '..', 'tv', 'server.js');
const data = crypto.randomBytes(24 * 1024 * 1024 + 12345); let slowDone = false;
const fake = http.createServer((q, r) => {
  if (q.url === '/a/manifest.json') return r.end(JSON.stringify({ name: 'Fake', resources: ['stream'], types: ['movie'] }));
  if (q.url.startsWith('/a/stream/')) return r.end('{"streams":[{"url":"https://x.example/a.mkv","behaviorHints":{"filename":"\\ud83d broken"}},{"url":"https://x.example/b.mkv"}]}');
  if (q.url.startsWith('/astray')) { r.writeHead(302, { location: 'http://%zz@x/' }); return r.end(); }
  const m = /bytes=(\d+)-(\d*)/.exec(q.headers.range || 'bytes=0-'), a = +m[1], b = q.url === '/toomuch' ? data.length - 1 : m[2] ? +m[2] : data.length - 1;
  r.writeHead(206, { 'content-length': b - a + 1, 'content-range': `bytes ${a}-${b}/${data.length}` });
  if (q.url === '/slow' && a === 8 * 1024 * 1024 && !slowDone) { // one block at 3 Mbps, above the old threshold of 2
    slowDone = true; let p = a; const t = setInterval(() => { r.write(data.slice(p, p += 37500)); }, 100);
    return r.on('close', () => clearInterval(t));
  }
  if (q.url !== '/slow') return r.end(data.slice(a, b + 1));
  let p = a; const t = setInterval(() => { const e = Math.min(b + 1, p + 4e5); r.write(data.slice(p, e)); p = e; if (p > b) { clearInterval(t); r.end(); } }, 50); // the others at 64 Mbps
  r.on('close', () => clearInterval(t));
}).listen(7121, '127.0.0.1');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tvg'));
if (process.getuid && process.getuid() === 0) fs.chownSync(dir, 99, 99);
const early = path.join(dir, 'node8.js'); // like Node 8: 'finish' comes right after end(), with data still to be sent
fs.writeFileSync(early, `const P=require('http').ServerResponse.prototype,on=P.on,end=P.end;
P.on=function(ev,f){if(ev==='finish'&&/^(cleanup|finish)$/.test(f.name))(this.early=this.early||[]).push(f);return on.call(this,ev,f)};
P.end=function(){const r=end.apply(this,arguments);process.nextTick(()=>(this.early||[]).forEach(f=>f()));return r}`);
fs.chmodSync(early, 0o644);
let alive, out = ''; const errors = [];
const start = async pre => {
  const s = cp.spawn(process.execPath, (pre ? ['-r', early] : []).concat(target), { env: Object.assign({}, process.env, { STREMUX_PORT: 7120, STREMUX_DATA: dir, STREMUX_TEST: '1' }) });
  alive = true; s.on('exit', () => { alive = false; }); s.stdout.on('data', d => out += d); s.stderr.on('data', d => out += d);
  for (let i = 0; i < 60; i++) { await wait(250); if ((await get('/')).s) break; }
  return s;
};
const wait = t => new Promise(r => setTimeout(r, t));
const get = (p, o, body, slow) => new Promise(ok => { const q = http.request(Object.assign({ host: '127.0.0.1', port: 7120, path: p, agent: false }, o), r => { const c = []; let n = 0; r.on('data', d => { c.push(d); if (slow && (n += d.length) > 1e6) { n = 0; r.pause(); setTimeout(() => r.resume(), slow); } }); const e = () => ok({ s: r.statusCode, b: Buffer.concat(c) }); r.on('end', e); r.on('aborted', e); r.on('error', e); }); q.setTimeout(9000, () => q.destroy()); q.on('error', () => ok({ s: 0, b: Buffer.alloc(0) })); q.end(body); });
const raw = text => new Promise(ok => { const s = net.connect(7120, '127.0.0.1', () => { s.write(text); setTimeout(() => { s.destroy(); ok(); }, 200); }); s.on('error', ok); });
const check = (name, good) => { console.log((good ? 'ok      ' : 'ERROR   ') + name); if (!good) errors.push(name); };
(async () => {
  let srv = await start(false);
  const up = async name => { check(name, alive); if (!alive) srv = await start(false); };
  await raw('GET http://%zz@x/ HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n'); await up('malformed address');
  await get('/config', { method: 'POST' }, 'u=a&u=b'); await wait(200); await up('form with two addresses');
  await get('/config', { method: 'POST' }, 'u=' + encodeURIComponent('http://127.0.0.1:7121/a/manifest.json'));
  const st = await get('/stream/movie/tt1.json'); check('damaged name in the list', st.s === 200 && JSON.parse(st.b).streams.length >= 1); await up('list with a damaged name');
  const key = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'))).key;
  const link = (u, h) => { const t = Buffer.from(JSON.stringify({ u, h: h || {} })).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); return '/p/' + crypto.createHmac('sha256', key).update(t).digest('hex').slice(0, 32) + '/' + t + '/f.mkv'; };
  const f = link('http://127.0.0.1:7121/f');
  await get(link('http://127.0.0.1:7121/f', { 'X-A': 'a\nb' })); await up('header with a line break');
  await get('/config', { method: 'POST' }, 'u=' + encodeURIComponent('http://127.0.0.1:7121/astray/manifest.json')); await wait(200); await up('add-on with a malformed redirect');
  await get(link('http://127.0.0.1:7121/astray')); await wait(200); await up('film with a malformed redirect');
  check('reversed range', (await get(f, { headers: { range: 'bytes=10-5' } })).s === 416);
  check('server that sends too much', (await get(link('http://127.0.0.1:7121/toomuch'))).b.equals(data));
  const t0 = Date.now(), l = await get(link('http://127.0.0.1:7121/slow')); check('one slow block: ' + (Date.now() - t0) + ' ms', l.b.equals(data) && Date.now() - t0 < 5000);
  srv.kill(); await wait(300); srv = await start(true);
  // the player is paused with the last data queued while another request reuses the free blocks
  const paused = a => new Promise(ok => { const q = http.get({ host: '127.0.0.1', port: 7120, path: f, agent: false, headers: { range: 'bytes=' + a + '-' } }, r => { const c = []; r.pause(); setTimeout(() => r.resume(), 700); r.on('data', d => c.push(d)); const e = () => ok(Buffer.concat(c)); r.on('end', e); r.on('aborted', e); r.on('error', e); }); q.on('error', () => ok(Buffer.alloc(0))); });
  let bad = 0; for (let i = 0; i < 6; i++) { const from = [1, 2, 3].map(k => data.length - 1000000 + k); const all = from.map(paused); await wait(250); const whole = [get(f), get(f)]; (await Promise.all(all)).forEach((x, j) => { if (!x.equals(data.slice(from[j]))) bad++; }); (await Promise.all(whole)).forEach(x => { if (!x.b.equals(data)) bad++; }); }
  check('end of file with several requests, like Node 8: ' + bad + ' wrong reads out of 30', bad === 0);
  srv.kill(); await wait(200);
  check('no addresses in the log', !/7121|x\.example/.test(out));
  fs.writeFileSync(path.join(dir, 'config.json'), '{broken'); srv = await start(false);
  check('damaged settings kept aside', fs.existsSync(path.join(dir, 'config.json.broken')));
  srv.kill(); fake.close(); fs.readdirSync(dir).forEach(x => fs.unlinkSync(path.join(dir, x))); fs.rmdirSync(dir);
  console.log(errors.length ? 'FAILED ' + errors.length : 'ALL OK'); process.exit(errors.length ? 1 : 0);
})();
