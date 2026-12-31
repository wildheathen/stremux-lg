// Expiring source, unstable servers, slowdowns, status page and access code: node test/recovery.js [server.js to test]
// Ports 7130-7131, addresses 127.0.0.1 and 127.0.0.2 (two different servers).
const http = require('http'), crypto = require('crypto'), cp = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const target = process.argv[2] || path.join(__dirname, '..', 'tv', 'server.js');
const MB = 1024 * 1024, data = crypto.randomBytes(24 * MB + 777), wrong = crypto.randomBytes(24 * MB + 778);
// an MKV: a header, then a block that says how long the rest is
const segment = Buffer.from('1853806701' + '00000000000000', 'hex'); segment.writeUIntBE(data.length - 24, 6, 6);
const mkv = Buffer.concat([Buffer.from('1a45dfa387' + '42828400000000', 'hex'), segment, data.slice(24)]), PART = 9 * MB;
const A = 'http://127.0.0.1:7131', B = 'http://127.0.0.2:7131';
let list = [], broken = false, silent = false, first503 = 0, slowUntil = 0, asked = 0, heads = 0, cuts = 0, heldUntil = 0, lates = 0;
const st = (name, u, filename, size) => ({ name, url: u, behaviorHints: { filename, videoSize: size } });
const answer = (q, r) => {
  q.url = q.url.replace(/\?.*/, '');
  if (q.url === '/a/manifest.json') return r.end(JSON.stringify({ name: 'Fake', resources: ['stream'], types: ['movie'] }));
  if (q.url.startsWith('/a/stream/')) { asked++; return r.end(JSON.stringify({ streams: list })); }
  const no = c => { r.writeHead(c); r.end(); };
  const m = /bytes=(\d+)-(\d*)/.exec(q.headers.range || 'bytes=0-'), a = +m[1];
  if (q.url === '/expires') { if (broken) return no(404); r.writeHead(302, { location: '/expires-final' }); return r.end(); }
  if (q.url === '/expires-final') { if (a >= 12 * MB) broken = true; if (broken) return no(403); }
  if (q.url === '/hangs' || q.url === '/page') { // from 12 MB on: no answer at all, or an error page in place of the film
    if (a >= 12 * MB) silent = true;
    if (silent && q.url === '/hangs') return;
    if (silent) return r.end('<p>Error</p>');
  }
  if (q.url === '/dead') return no(404);
  if (q.url === '/faulty') return no(503);
  if (q.url === '/temporary' && !first503++) return no(503);
  if (q.url === '/cuts' && a >= 8 * MB && a < 12 * MB && ++cuts <= 5) { // one block: cut off four times, then it stalls
    r.writeHead(206, { 'content-length': +m[2] - a + 1, 'content-range': `bytes ${a}-${m[2]}/${data.length}` });
    return r.write(data.slice(a, a + 256 * 1024), () => { if (cuts < 5) r.destroy(); });
  }
  if (q.url === '/held' && a >= 8 * MB && a < 12 * MB) { // one block gets no answer for 7 seconds
    if (!heldUntil) heldUntil = Date.now() + 7000;
    if (Date.now() < heldUntil) return;
  }
  if (q.url === '/late' && a >= 8 * MB && a < 12 * MB) { // one block: cut off once, then every answer takes 5 seconds
    const head = () => r.writeHead(206, { 'content-length': +m[2] - a + 1, 'content-range': `bytes ${a}-${m[2]}/${data.length}` });
    if (!lates++) { head(); return r.write(data.slice(a, a + 256 * 1024), () => r.destroy()); }
    return void setTimeout(() => { if (!r.destroyed) { head(); r.end(data.slice(a, +m[2] + 1)); } }, 5000);
  }
  // a link that always leads to the same refused address, as a resolver with an old link does
  if (q.url === '/stale') { r.writeHead(307, { location: B + '/stale-cdn?token=SECRETSECRETSECRETSECRET1234' }); return r.end(); }
  if (q.url === '/stale-cdn') { r.writeHead(400, { 'content-type': 'text/html' }); return r.end('<html><style>p{}</style><h1>Invalid Presigned Token</h1><p>Get a new link for Zebra.Title.mkv at https://cdn.example/a?token=SECRETSECRETSECRETSECRET1234 (your address 10.1.2.3)</p></html>'); }
  if (q.url === '/big') { // 400 MB of zeros
    r.writeHead(206, { 'content-length': m[2] - a + 1, 'content-range': `bytes ${a}-${m[2]}/${400 * MB}` }); return r.end(Buffer.alloc(m[2] - a + 1));
  }
  if (m[2] === '255') heads++;
  const body = q.url === '/other' ? wrong : q.url === '/whole' ? mkv : q.url === '/part' ? mkv.slice(0, PART) : data, b = m[2] ? Math.min(+m[2], body.length - 1) : body.length - 1;
  r.writeHead(206, { 'content-length': b - a + 1, 'content-range': `bytes ${a}-${b}/${body.length}` });
  if (q.url !== '/slow') return r.end(body.slice(a, b + 1));
  if (a >= 4 * MB && !slowUntil) slowUntil = Date.now() + 5000; // from here on all connections run at 0.4 Mbps for 5 seconds
  let p = a; const t = setInterval(() => { const e = Math.min(b + 1, p + (Date.now() < slowUntil ? 2500 : 1e6)); r.write(body.slice(p, e)); p = e; if (p > b) { clearInterval(t); r.end(); } }, 50);
  r.on('close', () => clearInterval(t));
};
const fakes = ['127.0.0.1', '127.0.0.2'].map(h => http.createServer(answer).listen(7131, h));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tvr'));
if (process.getuid && process.getuid() === 0) fs.chownSync(dir, 99, 99);
const wait = t => new Promise(ok => setTimeout(ok, t));
let out = ''; const errors = [];
const get = (p, o, body) => new Promise(ok => { const q = http.request(Object.assign({ host: '127.0.0.1', port: 7130, path: p, agent: false }, o), r => { const c = []; r.on('data', d => c.push(d)); const e = () => ok({ s: r.statusCode, h: r.headers, b: Buffer.concat(c) }); r.on('end', e); r.on('aborted', e); r.on('error', e); }); q.setTimeout(40000, () => q.destroy()); q.on('error', () => ok({ s: 0, h: {}, b: Buffer.alloc(0) })); q.end(body); });
const start = async env => {
  const s = cp.spawn(process.execPath, [target], { env: Object.assign({}, process.env, { STREMUX_PORT: 7130, STREMUX_DATA: dir, STREMUX_TEST: '1', STREMUX_GIVEUP: 4000, STREMUX_GW: '127.0.0.1', STREMUX_NET: '127.0.0.1:7131' }, env) });
  s.stdout.on('data', d => out += d); s.stderr.on('data', d => out += d);
  for (let i = 0; i < 60; i++) { await wait(150); if ((await get('/')).s) break; }
  return s;
};
const stop = s => new Promise(ok => { s.on('exit', ok); s.kill(); }); // on a slow TV closing takes longer than a fixed wait
process.on('unhandledRejection', e => { console.log('FAILED: ' + e.stack); process.exit(1); });
const check = (name, good) => { console.log((good ? 'ok      ' : 'ERROR   ') + name); if (!good) errors.push(name); };
const streams = async () => JSON.parse((await get('/stream/movie/tt1.json')).b).streams;
const shown = x => (/role="status">([^<]*)/.exec(x.b.toString()) || [])[1]; // the message only: the page always contains every text, for the translations
const film = u => get(u.replace(/^http:\/\/[^/]+/, ''));
const timed = u => new Promise(ok => { // as film(), with the longest wait for data
  http.get(u, r => { let last = Date.now(), gap = 0; const c = [], end = () => ok({ b: Buffer.concat(c), gap });
    r.on('data', d => { const n = Date.now(); gap = Math.max(gap, n - last); last = n; c.push(d); }); r.on('end', end); r.on('aborted', end); });
});
const count = (re, from) => (out.slice(from).match(re) || []).length;
(async () => {
  let srv = await start();
  await get('/config', { method: 'POST' }, 'u=' + encodeURIComponent(A + '/a/manifest.json'));

  list = [st('one', A + '/expires', 'Film.mkv', data.length), st('fake', B + '/other', 'Film.mkv'), st('other film', B + '/other', 'Other.mkv', wrong.length), st('two', B + '/good', 'Film.mkv', data.length)];
  let l = await streams(), t = Date.now(), r = await film(l[0].url);
  check('link and address expired halfway: goes on with the same file (' + (Date.now() - t) + ' ms)', broken && r.b.equals(data));

  list = [st('one', A + '/dead', 'Film.mkv', data.length), st('two', B + '/good', 'Film.mkv', data.length)];
  l = await streams(); r = await film(l[0].url);
  check('link already dead at the start: plays the same file from another link', r.s === 206 || r.s === 200 ? r.b.equals(data) : false);

  broken = false; list = [st('one', A + '/expires?alone', 'Alone.mkv', data.length), st('fake', B + '/other', 'Alone.mkv')];
  l = await streams(); t = Date.now(); r = await film(l[0].url);
  check('no other link: stops without data from another file (' + r.b.length + ' bytes)', r.b.length < data.length && r.b.equals(data.slice(0, r.b.length)));

  asked = 0; list = [st('one', A + '/temporary', 'P.mkv', data.length)];
  l = await streams(); t = Date.now(); r = await film(l[0].url);
  check('a single 503 at the start: plays without asking for the list again (' + (Date.now() - t) + ' ms)', r.b.equals(data) && asked === 1 && Date.now() - t < 2500);
  await stop(srv); srv = await start(); // server memory cleared

  let mark = out.length; list = [st('one', A + '/part', 'Cut.mkv', mkv.length), st('two', B + '/whole', 'Cut.mkv', mkv.length)];
  l = await streams(); r = await film(l[0].url);
  check('source with only the beginning of the film: plays the whole one from another link', r.b.equals(mkv));
  check('the log says how much of the film was there', /incomplete file: the source has 9 of 25 MB/.test(out.slice(mark)));
  asked = 0; list = [st('one', A + '/part?alone', 'Cut.mkv', mkv.length), st('two', B + '/part', 'Cut.mkv', mkv.length), st('three', B + '/whole', 'Other.mkv', mkv.length)];
  l = await streams(); r = await film(l[0].url);
  check('only the beginning, and no other link: plays what there is', r.b.equals(mkv.slice(0, PART)));
  r = await film(l[0].url); check('the next requests do not look for it again', asked === 2 && r.b.equals(mkv.slice(0, PART)));
  l = await streams();
  check('it goes last in the list, marked as incomplete: ' + l.map(x => x.name.replace(/\n/g, ' ')).join(', '), /^three/.test(l[1].name) && /^one[^]*Incomplete file$/.test(l[2].name) && !/Incomplete/.test(l[0].name + l[1].name));
  asked = heads = 0; mark = out.length; list = [st('one', A + '/whole', 'E1.mkv', 10 * mkv.length), st('two', A + '/good', 'E2.mkv', 10 * mkv.length)];
  l = await streams(); r = await film(l[0].url); const again = await film(l[0].url), other = await film(l[1].url);
  check('size of a whole season from the add-on: the episode plays as it is, checked only once', r.b.equals(mkv) && again.b.equals(mkv) && other.b.equals(data)
    && asked === 1 && heads === 2 && !/incomplete file/.test(out.slice(mark)) && !/Incomplete/.test(JSON.stringify(await streams())));
  await stop(srv); srv = await start();

  await stop(srv); srv = await start({ STREMUX_IDLE: 3000, STREMUX_GIVEUP: 30000 });
  for (const u of ['/hangs', '/page']) {
    silent = false; list = [st('one', A + u, 'H.mkv', data.length), st('two', B + '/good', 'H.mkv', data.length)];
    l = await streams(); t = Date.now(); r = await film(l[0].url);
    check('source that ' + (u === '/page' ? 'turns into an error page' : 'stops answering') + ': goes on with the same file (' + (Date.now() - t) + ' ms)', silent && r.b.equals(data));
  }
  await stop(srv); srv = await start();

  // the block the player is waiting for stalls, with the following ones already downloaded
  await stop(srv); srv = await start({ STREMUX_GIVEUP: 30000 });
  const stuck = out.length; list = [st('one', B + '/cuts', 'C.mkv', data.length)];
  l = await streams(); r = await timed(l[0].url);
  check('block stalled after many retries: reopened soon (longest wait ' + r.gap + ' ms)', r.b.equals(data) && cuts > 5 && r.gap < 4000);
  check('the wait for one block is in the log', /one block held up the film for/.test(out.slice(stuck)));
  await wait(300);
  const told = out.slice(stuck);
  check('log: each block resumed says which, how far it was and from which server', /block resumed: cut off \(block at 8 MB, the one the player waits for, attempt 2, 512 of 4096 KB, [\d.]+ s, server 127\.0\.0\.2\)/.test(told));
  check('log: a request is followed from start to end', /request \d+: from 0 MB of 25 MB/.test(told) && /request \d+ closed after [\d.]+ s: 25 MB sent, complete/.test(told));
  check('log: the film is noted while it plays', /film at \d+ of 25 MB: buffer \d+ MB, download \d+ Mbps, player \d+ Mbps, reopened \d+/.test(told));
  const dead = out.length; list = [st('one', A + '/stale', 'Zebra.Title.mkv', data.length)];
  l = await streams(); r = await film(l[0].url); await wait(200);
  const said = out.slice(dead);
  check('refused link: the player gets the answer of the source', r.s === 400 && /Invalid Presigned Token/.test(r.b));
  check('refused link: the log says who refuses it and why', /link failed: add-on link, 127\.0\.0\.1 -> 127\.0\.0\.2 \(address #[0-9a-f]{6}\), status 400: Invalid Presigned Token/.test(said));
  check('refused link: the log says how many copies were found', /same file: 1 sources listed, 1 with the same name and size, 0 on another link/.test(said));
  check('refused link: no keys, links or titles in the log', !/SECRET|https?:\/\/|token=|Zebra|10\.1\.2\.3|\.mkv/.test(said));
  list = [st('one', B + '/held', 'D.mkv', data.length)];
  l = await streams(); const waited = timed(l[0].url); await wait(5000);
  const held5 = JSON.parse((await get('/status')).b).buffer_mb; r = await waited;
  check('buffer: only what the player can get now is counted (' + held5 + ' MB)', r.b.equals(data) && held5 <= 1);
  list = [st('one', B + '/late', 'E.mkv', data.length)];
  l = await streams(); t = Date.now(); r = await film(l[0].url);
  check('block that is slow to answer: still arrives (' + (Date.now() - t) + ' ms)', r.b.equals(data));
  await stop(srv); srv = await start();

  list = [st('a1', A + '/faulty', 'x.mkv'), st('b1', B + '/good', 'y.mkv'), st('a2', A + '/good', 'z.mkv'), st('b2', B + '/good', 'w.mkv')];
  const names = x => x.map(s => s.name.split('\n')[0]).join(' ');
  l = await streams(); check('order unchanged without errors: ' + names(l), names(l) === 'a1 b1 a2 b2' && !/unstable/i.test(JSON.stringify(l)));
  await film(l[0].url); l = await streams();
  check('failing server goes last: ' + names(l), names(l) === 'b1 b2 a1 a2' && l[2].name.endsWith('Unstable server') && !/unstable/i.test(l[0].name));

  const from = out.length; list = [st('one', B + '/slow', 'L.mkv', data.length)];
  l = await streams(); const going = film(l[0].url); await wait(3500);
  const now = await get('/status'), live = now.s === 200 ? JSON.parse(now.b) : {}; r = await going;
  const n = count(/block resumed/g, from);
  const d = live.film || {}, last = live.samples && live.samples.length ? live.samples[live.samples.length - 1][0] : 0;
  check('film data: ' + JSON.stringify(d), d.total_mb === Math.round(data.length / 1e6) && d.position_mb <= d.total_mb && d.downloaded_mb > 0 && live.samples.length >= 1);
  const later = JSON.parse((await get('/status?film=' + live.number + '&since=' + last)).b);
  check('status: new samples only', later.samples.length > 0 && later.samples.every(x => x[0] > last) && later.playing === false && later.film.total_mb === d.total_mb);
  check('status: starts over with another film', JSON.parse((await get('/status?film=99&since=' + last)).b).samples.length > later.samples.length);
  check('all slow together: ' + n + ' connections reopened', r.b.equals(data) && n <= 3);
  check('diagnosis, the source is to blame', /the line answers well, the source is slow/.test(out.slice(from)));
  check('status while playing', live.playing === true && typeof live.download_mbps === 'number' && live.events.length > 0);

  const lan = [].concat.apply([], Object.values(os.networkInterfaces())).filter(x => /4/.test(x.family) && !x.internal).map(x => x.address)[0];
  if (lan) {
    const o = { host: lan }, s = await get('/status', o), pg = await get('/', o), all = s.b.toString() + pg.b;
    check('status visible from the home network, without titles or addresses', s.s === 200 && pg.s === 200 && !/\.mkv|7131|tt1|127\.0\.0/.test(all));
    check('status not readable by other sites', !s.h['access-control-allow-origin']);
    check('add-on closed to the home network', (await get('/manifest.json', o)).s === 403 && (await get('/stream/movie/tt1.json', o)).s === 403);
    const code = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'))).code, wrongCode = code === '00000000' ? '11111111' : '00000000';
    const change = k => get('/config', Object.assign({ method: 'POST' }, o), 'k=' + k + '&u=' + encodeURIComponent(A + '/a/manifest.json')).then(shown);
    check('access code: shown on the TV only', (await get('/')).b.includes(code) && !pg.b.includes(code) && /name="k"/.test(pg.b));
    check('access code: wrong or missing is refused', /Wrong access code/.test(await change(wrongCode)) && /Wrong access code/.test(await change('')));
    check('access code: the right one saves', /Settings saved/.test(await change(code)));
    for (let i = 0; i < 5; i++) await change(wrongCode);
    check('access code: locked after 5 wrong ones, not on the TV itself', /Too many wrong codes/.test(await change(code)) && /Settings saved/.test(shown(await get('/config', { method: 'POST' }, 'u=' + encodeURIComponent(A + '/a/manifest.json')))));
  }
  // buffer size from a fake /proc/meminfo: [memory in kB or whole text, blocks expected, STREMUX_POOL]
  const mem = path.join(dir, 'meminfo'), sizes = [[1600000, 24], [1677721, 24], [1258292, 24], [1258000, 23], [944000, 18], [400000, 12], [2097152, 24], [3145728, 36], [16000000, 48],
    ['', 24], ['MemTotal: none', 24], [null, 24], [400000, 30, 30], [1600000, 6, 6]];
  for (const x of sizes) {
    await stop(srv); if (fs.existsSync(mem)) fs.unlinkSync(mem);
    if (x[0] !== null) fs.writeFileSync(mem, typeof x[0] === 'string' ? x[0] : 'MemFree:          300000 kB\nMemTotal:       ' + x[0] + ' kB\nSwapTotal: 9 kB\n');
    srv = await start(Object.assign({ STREMUX_MEMINFO: mem }, x[2] ? { STREMUX_POOL: x[2] } : {}));
    const got = JSON.parse((await get('/status')).b).buffer_max_mb;
    check('buffer with memory ' + JSON.stringify(x[0]) + (x[2] ? ' and STREMUX_POOL=' + x[2] : '') + ': ' + got + ' MB', got === Math.round(x[1] * 4 * MB / 1e6));
  }
  await stop(srv); fs.writeFileSync(mem, 'MemTotal: 400000 kB\n'); srv = await start({ STREMUX_MEMINFO: mem });
  const before = list; list = [st('one', B + '/big', 'M.mkv', 400 * MB)]; l = await streams(); list = before;
  const paused = http.get(l[0].url, x => x.pause()); paused.on('error', () => {});
  await wait(1500); const held = JSON.parse((await get('/stats')).b).buffer_mb; paused.abort();
  check('buffer: the limit is respected (' + held + ' MB)', held <= 48 && held >= 32); // new blocks are asked for a few at a time
  await stop(srv); srv = await start({ STREMUX_NET: '10.255.255.1:443' });
  slowUntil = 0; const from2 = out.length; await film((await streams())[0].url); await wait(4500);
  check('diagnosis, the line is to blame', /the Internet does not answer, problem on the line/.test(out.slice(from2)));
  check('no titles or addresses in the log', !/7131|\.mkv|tt1/.test(out));
  srv.kill(); fakes.forEach(f => f.close()); await wait(200); fs.readdirSync(dir).forEach(x => fs.unlinkSync(path.join(dir, x))); fs.rmdirSync(dir);
  if (process.env.VERBOSE) console.log(out);
  console.log(errors.length ? 'FAILED ' + errors.length : 'ALL OK'); process.exit(errors.length ? 1 : 0);
})();
