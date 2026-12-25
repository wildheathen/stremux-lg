// Prova completa con add-on e server finti: node test/test.js (usa le porte 7110-7111).
const http = require('http'), crypto = require('crypto'), assert = require('assert'), cp = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const data = crypto.randomBytes((+process.env.MB || 40) * 1024 * 1024); let cut = 0, stall = 0, live = 0, asked = 0, dead = false, downUntil = 0, late = 0, first = 0;
const fake = http.createServer((q, r) => {
  if (q.url === '/a/manifest.json') return r.end(JSON.stringify({ name: 'Finto', resources: [{ name: 'stream', types: ['movie'], idPrefixes: ['tt'] }] }));
  if (q.url.startsWith('/a/stream/')) return r.end(JSON.stringify({ streams: [{ name: 'X', url: 'https://segreto.example/f.mkv', behaviorHints: { filename: 'à b.mkv' } }, { infoHash: 'x' }, { url: 'https://e/x.m3u8' }] }));
  if (q.url === '/r') { r.writeHead(302, { location: '/f' }); return r.end(); }
  const m0 = /bytes=(\d+)/.exec(q.headers.range || ''); if (m0 && +m0[1] >= data.length) { r.writeHead(416, { 'content-range': 'bytes */' + data.length }); return r.end(); }
  const m = /bytes=(\d+)-(\d*)/.exec(q.headers.range || ''), a = m ? +m[1] : 0, b = m && m[2] ? +m[2] : data.length - 1;
  // link che funziona solo la prima volta; indirizzo finale che smette di funzionare; sorgente ferma per qualche secondo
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
const srv = cp.spawn(process.execPath, [path.join(__dirname, '..', 'tv', 'server.js')], { env: Object.assign({}, process.env, { TVFAST_PORT: 7110, TVFAST_DATA: dir, TVFAST_TEST: '1', TVFAST_IDLE: '5000' }) });
let out = ''; srv.stdout.on('data', d => out += d); srv.stderr.on('data', d => out += d);
(async () => {
  for (let i = 0; i < 40; i++) { await wait(500); if (await get('/').then(() => true, () => false)) break; }
  const post = u => get('/config', { method: 'POST' }, 'u=' + encodeURIComponent(u));
  assert(/non valido/.test((await post('ftp://x')).b.toString()));
  assert(/salvata/.test((await post('http://127.0.0.1:7111/a/manifest.json')).b.toString()));
  assert.strictEqual((await get('/config', { method: 'POST', headers: { origin: 'http://male.example' } }, 'u=x')).s, 403);
  assert.strictEqual((await get('/', { headers: { host: 'male.example' } })).s, 403);
  assert.deepStrictEqual(JSON.parse((await get('/manifest.json')).b).idPrefixes, ['tt']);
  const st = JSON.parse((await get('/stream/movie/tt1.json')).b).streams;
  assert.strictEqual(st.length, 1); assert(/^http:\/\/127\.0\.0\.1:7110\/p\//.test(st[0].url)); assert(!/segreto/.test(st[0].url));
  assert.strictEqual((await get(st[0].url.slice(21).replace('/p/', '/p/').replace(/\/p\/./, x => '/p/' + (x[3] === '0' ? '1' : '0')))).s, 403);
  const key = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'))).key;
  const link = u => { const t = Buffer.from(JSON.stringify({ u, h: {} })).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); return '/p/' + crypto.createHmac('sha256', key).update(t).digest('hex').slice(0, 32) + '/' + t + '/f.mkv'; };
  const f = link('http://127.0.0.1:7111/r');
  let r = await get(f); assert(r.s === 200 && r.b.equals(data), 'intero');
  r = await get(f, { headers: { range: 'bytes=1000-5000999' } }); assert(r.s === 206 && r.b.equals(data.slice(1000, 5001000)), 'intervallo');
  cut = 3; r = await get(f, { headers: { range: 'bytes=777-' } }); assert(r.b.equals(data.slice(777)), 'ripresa dopo 3 cadute');
  stall = 2; let t0 = Date.now(); r = await get(f, { headers: { range: 'bytes=5-' } }); assert(r.b.equals(data.slice(5)), 'connessioni ferme'); console.log('ripresa da 2 connessioni ferme:', Date.now() - t0, 'ms');
  const once = link('http://127.0.0.1:7111/once');
  r = await get(once); assert(r.b.equals(data), 'link valido una volta sola');
  cut = 4; r = await get(once); assert(r.b.equals(data) && asked === 1, 'indirizzo buono cambiato senza motivo');
  r = await get(link('http://127.0.0.1:7111/moves')); assert(dead && r.b.equals(data), 'indirizzo finale morto a meta');
  const [slow, stuck] = await Promise.all([get(link('http://127.0.0.1:7111/late')), get(link('http://127.0.0.1:7111/first'))]);
  assert(slow.b.equals(data) && late > 3, 'link lento: deve usare piu connessioni'); assert(stuck.b.equals(data), 'connessione singola ferma');
  t0 = Date.now(); r = await get(link('http://127.0.0.1:7111/down')); assert(r.b.equals(data), 'sorgente in errore per 8 secondi'); console.log('ripresa dopo 8 s di errori:', Date.now() - t0, 'ms');
  r = await get(link('http://127.0.0.1:7111/n')); assert(r.s === 200 && r.b.equals(data), 'server senza intervalli');
  r = await get(f, { headers: { range: 'bytes=99999999-' } }); console.log('oltre la fine:', r.s);
  r = await get(f, { headers: { range: 'bytes=0-0' } }); assert(r.s === 206 && r.b.length === 1 && r.h['content-range'] === 'bytes 0-0/' + data.length, 'un byte');
  const both = await Promise.all([get(f), get(f), get(f)]); assert(both.every(x => x.b.equals(data)), 'tre insieme');
  await new Promise(ok => { const q = http.get({ host: '127.0.0.1', port: 7110, path: f, agent: false }, x => { x.once('data', () => { q.abort(); ok(); }); }); q.on('error', () => {}); });
  await wait(800); const s = JSON.parse((await get('/stats')).b);
  assert(s.open === 0 && live <= 0, 'connessioni rimaste aperte'); assert(s.scorta_mb === 0, 'scorta non liberata'); assert(!/segreto|7111/.test(out), 'indirizzi nel registro');
  console.log('TUTTO OK', JSON.stringify(s)); done(0);
})().catch(e => { console.log('ERRORE', e.stack, '\n' + out); done(1); });
function done(c) { srv.kill(); fake.close(); try { fs.unlinkSync(path.join(dir, 'config.json')); fs.rmdirSync(dir); } catch (e) {} process.exit(c); }
