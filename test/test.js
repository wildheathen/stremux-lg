// Full test with a fake add-on and server: node test/test.js (uses ports 7110-7111).
const http = require('http'), crypto = require('crypto'), assert = require('assert'), cp = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const data = crypto.randomBytes((+process.env.MB || 40) * 1024 * 1024); let cut = 0, stall = 0, live = 0, asked = 0, dead = false, downUntil = 0, late = 0, first = 0;
const fake = http.createServer((q, r) => {
  if (q.url === '/a/manifest.json') return r.end(JSON.stringify({ name: 'Fake', resources: [{ name: 'stream', types: ['movie'], idPrefixes: ['tt'] }] }));
  if (q.url.startsWith('/a/stream/')) return r.end(JSON.stringify({ streams: [{ name: 'X', url: 'https://secret.example/f.mkv', behaviorHints: { filename: 'à b.mkv' } }, { infoHash: 'x' }, { url: 'https://e/x.m3u8' }] }));
  if (q.url === '/r') { r.writeHead(302, { location: '/f' }); return r.end(); }
  const m0 = /bytes=(\d+)/.exec(q.headers.range || ''); if (m0 && +m0[1] >= data.length) { r.writeHead(416, { 'content-range': 'bytes */' + data.length }); return r.end(); }
  const m = /bytes=(\d+)-(\d*)/.exec(q.headers.range || ''), a = m ? +m[1] : 0, b = m && m[2] ? +m[2] : data.length - 1;
  // link that works only once; final address that stops working; source that stalls for a few seconds
  if (q.url === '/once') { r.writeHead(asked++ ? 404 : 302, asked > 1 ? {} : { location: '/f' }); return r.end(); }
  if (q.url === '/moves') { r.writeHead(302, { location: dead ? '/f' : '/old' }); return r.end(); }
  if (q.url === '/old' && (dead = dead || +(/=(\d+)/.exec(q.headers.range) || [])[1] > 5e6)) { r.writeHead(404); return r.end(); }
  if (q.url === '/late' && !late++) return setTimeout(() => { r.writeHead(302, { location: '/late' }); r.end(); }, 3000);
  if (q.url === '/first' && ++first === 1) { r.writeHead(500); return r.end(); }
  if (q.url === '/first' && first === 2) { r.writeHead(200, { 'content-length': data.length }); return r.write(data.slice(0, 1e5)); }
  if (q.url === '/down') { if (!downUntil && +(/=(\d+)/.exec(q.headers.range) || [])[1] > 5e6) downUntil = Date.now() + 8000; }
  if (Date.now() < downUntil) { r.writeHead(503); return r.end(); }
  if (q.url === '/n') { r.writeHead(200, { 'content-length': data.length }); return r.end(data); }
  if (stall-- > 0) { r.writeHead(206, { 'content-length': b - a + 1, 'content-range': `bytes ${a}-${b}/${data.length}` }); return r.write(data.slice(a, a + 1e5)); }
  r.writeHead(m ? 206 : 200, Object.assign({ 'content-length': b - a + 1, 'accept-ranges': 'bytes' }, m ? { 'content-range': `bytes ${a}-${b}/${data.length}` } : {}));
  if (cut-- > 0) { r.write(data.slice(a, Math.min(b + 1, a + 1e6))); return setTimeout(() => q.socket.destroy(), 300); }
  r.end(data.slice(a, b + 1));
}).listen(7111, '127.0.0.1');
fake.on('connection', s => { live++; s.on('close', () => live--); });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tvf'));
if (process.getuid && process.getuid() === 0) fs.chownSync(dir, 99, 99);
const get = (p, o, body) => new Promise((ok, ko) => { const q = http.request(Object.assign({ host: '127.0.0.1', port: 7110, path: p, agent: false }, o), r => { const c = []; r.on('data', d => c.push(d)); r.on('end', () => ok({ s: r.statusCode, h: r.headers, b: Buffer.concat(c) })); r.on('aborted', () => ko(new Error('aborted'))); }); q.on('error', ko); q.end(body); });
const wait = t => new Promise(r => setTimeout(r, t));
const srv = cp.spawn(process.execPath, [path.join(__dirname, '..', 'tv', 'server.js')], { env: Object.assign({}, process.env, { STREMUX_PORT: 7110, STREMUX_DATA: dir, STREMUX_TEST: '1', STREMUX_IDLE: '5000' }) });
let out = ''; srv.stdout.on('data', d => out += d); srv.stderr.on('data', d => out += d);
(async () => {
  for (let i = 0; i < 40; i++) { await wait(500); if (await get('/').then(() => true, () => false)) break; }
  // only the message shown: the page always contains every text, for the translations
  const post = u => get('/config', { method: 'POST' }, 'u=' + encodeURIComponent(u)).then(x => (/role="status">([^<]*)/.exec(x.b.toString()) || [])[1]);
  assert(/Invalid address/.test(await post('ftp://x')));
  assert(/Settings saved/.test(await post('http://127.0.0.1:7111/a/manifest.json')));
  // the page Stremio opens to install an add-on carries its address inside, encoded or not
  const inside = 'http://127.0.0.1:7111/a/manifest.json', stremio = 'https://app.strem.io/shell-v4.4/#/addons/community/all?addon=';
  for (const u of [stremio + encodeURIComponent(inside), stremio + inside, stremio + encodeURIComponent(inside) + '&x=1'])
    assert(/Settings saved/.test(await post(u)), 'link of the Stremio page: ' + u);
  assert(/Invalid address/.test(await post(stremio + '%E0%A4%A')));
  assert.strictEqual((await get('/config', { method: 'POST', headers: { origin: 'http://evil.example' } }, 'u=x')).s, 403);
  assert.strictEqual((await get('/', { headers: { host: 'evil.example' } })).s, 403);
  assert.deepStrictEqual(JSON.parse((await get('/manifest.json')).b).idPrefixes, ['tt']);
  const st = JSON.parse((await get('/stream/movie/tt1.json')).b).streams;
  assert.strictEqual(st.length, 1); assert(/^http:\/\/127\.0\.0\.1:7110\/p\//.test(st[0].url)); assert(!/secret/.test(st[0].url));
  assert.strictEqual((await get(st[0].url.slice(21).replace('/p/', '/p/').replace(/\/p\/./, x => '/p/' + (x[3] === '0' ? '1' : '0')))).s, 403);
  const key = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'))).key;
  const link = u => { const t = Buffer.from(JSON.stringify({ u, h: {} })).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); return '/p/' + crypto.createHmac('sha256', key).update(t).digest('hex').slice(0, 32) + '/' + t + '/f.mkv'; };
  const f = link('http://127.0.0.1:7111/r');
  let r = await get(f); assert(r.s === 200 && r.b.equals(data), 'whole file');
  r = await get(f, { headers: { range: 'bytes=1000-5000999' } }); assert(r.s === 206 && r.b.equals(data.slice(1000, 5001000)), 'range');
  cut = 3; r = await get(f, { headers: { range: 'bytes=777-' } }); assert(r.b.equals(data.slice(777)), 'resume after 3 drops');
  stall = 2; let t0 = Date.now(); r = await get(f, { headers: { range: 'bytes=5-' } }); assert(r.b.equals(data.slice(5)), 'stalled connections'); console.log('resumed from 2 stalled connections:', Date.now() - t0, 'ms');
  const once = link('http://127.0.0.1:7111/once');
  r = await get(once); assert(r.b.equals(data), 'link that works only once');
  cut = 4; r = await get(once); assert(r.b.equals(data) && asked === 1, 'good address changed for no reason');
  r = await get(link('http://127.0.0.1:7111/moves')); assert(dead && r.b.equals(data), 'final address dead halfway');
  const [slow, stuck] = await Promise.all([get(link('http://127.0.0.1:7111/late')), get(link('http://127.0.0.1:7111/first'))]);
  assert(slow.b.equals(data) && late > 3, 'slow link: it must use several connections'); assert(stuck.b.equals(data), 'stalled single connection');
  t0 = Date.now(); r = await get(link('http://127.0.0.1:7111/down')); assert(r.b.equals(data), 'source failing for 8 seconds'); console.log('resumed after 8 s of errors:', Date.now() - t0, 'ms');
  r = await get(link('http://127.0.0.1:7111/n')); assert(r.s === 200 && r.b.equals(data), 'server without ranges');
  r = await get(f, { headers: { range: 'bytes=99999999-' } }); console.log('past the end:', r.s);
  r = await get(f, { headers: { range: 'bytes=0-0' } }); assert(r.s === 206 && r.b.length === 1 && r.h['content-range'] === 'bytes 0-0/' + data.length, 'one byte');
  const both = await Promise.all([get(f), get(f), get(f)]); assert(both.every(x => x.b.equals(data)), 'three at once');
  await new Promise(ok => { const q = http.get({ host: '127.0.0.1', port: 7110, path: f, agent: false }, x => { x.once('data', () => { q.abort(); ok(); }); }); q.on('error', () => {}); });
  await wait(800); const s = JSON.parse((await get('/stats')).b);
  assert(s.open === 0 && live <= 0, 'connections left open'); assert(s.buffer_mb === 0, 'buffer not released'); assert(!/secret|7111/.test(out), 'addresses in the log');
  console.log('ALL OK', JSON.stringify(s)); done(0);
})().catch(e => { console.log('ERROR', e.stack, '\n' + out); done(1); });
function done(c) { srv.kill(); fake.close(); try { fs.unlinkSync(path.join(dir, 'config.json')); fs.rmdirSync(dir); } catch (e) {} process.exit(c); }
