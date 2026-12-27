// Few long requests instead of many short ones, and what long requests must not break: node test/requests.js [server.js to test] [one case, from 1 to 6]
// On a TV run one case at a time: all together they need more than 500 MB.
// Ports 7141-7147. Some services stop answering on a link after about 5000 requests: a long film must stay well below.
const http = require('http'), crypto = require('crypto'), cp = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const target = process.argv[2] || path.join(__dirname, '..', 'tv', 'server.js');
const MB = 1024 * 1024, SIZE = 400 * MB + 4321, LOOP = 1048583; // the film repeats a block whose length is a prime number: no two 4 MB blocks are alike
const loop = crypto.randomBytes(LOOP), twice = Buffer.concat([loop, loop]);
const bytes = (a, n) => { const p = a % LOOP; return twice.slice(p, p + Math.min(n, LOOP)); }; // at most LOOP bytes from position a
const seen = {}; let refuse = false, stuck = 0, parked = 0;
const answer = (q, r) => {
  const m = /bytes=(\d+)-(\d*)/.exec(q.headers.range || 'bytes=0-'), a = +m[1]; let b = m[2] ? Math.min(+m[2], SIZE - 1) : SIZE - 1;
  if (q.url === '/narrow') b = Math.min(b, a + 10 * MB - 1); // this source never gives more than 10 MB at a time
  const me = seen[q.url] = seen[q.url] || { asked: 0, sent: 0 };
  me.asked++;
  if (/^\/link/.test(q.url)) { r.writeHead(302, { location: '/shared?token=SECRETSECRETSECRETSECRET1234' }); return r.end(); }
  if (/^\/shared/.test(q.url) && refuse) { r.writeHead(400); return r.end('Invalid Presigned Token'); }
  r.writeHead(206, { 'content-length': b - a + 1, 'content-range': `bytes ${a}-${b}/${SIZE}` });
  const speed = q.url === '/narrow' ? 9e6 : 1e8, t0 = Date.now(); let p = a, over = false; // bytes per second of one connection
  r.on('close', () => { over = true; });
  const go = () => {
    if (over) return;
    if (p > b) return r.end();
    if (q.url === '/stuck' && a > 100 * MB && p - a > 6 * MB && b - a > 10 * MB && !stuck) { stuck = p; return; } // half way through a long request the data stops
    const early = (p - a) / speed * 1000 - (Date.now() - t0);
    if (early > 5) return setTimeout(go, early);
    const d = bytes(p, Math.min(b - p + 1, 65536)); p += d.length; me.sent += d.length;
    if (r.write(d)) return setImmediate(go);
    const idle = q.url === '/pause' && setTimeout(() => { parked++; }, 1500); // data nobody reads fills the network memory of the TV, and its network card starts losing packets
    r.once('drain', () => { clearTimeout(idle); go(); });
  };
  go();
};
const fake = http.createServer(answer).listen(7141, '127.0.0.1');
const wait = t => new Promise(ok => setTimeout(ok, t));
const errors = [];
const check = (name, good) => { console.log((good ? 'ok      ' : 'ERROR   ') + name); if (!good) errors.push(name); };
const start = async (port, env) => { // every case has its own Stremux: they run at the same time
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tvq')), me = { port, dir, out: '' };
  if (process.getuid && process.getuid() === 0) fs.chownSync(dir, 99, 99);
  const s = cp.spawn(process.execPath, [target], { env: Object.assign({}, process.env, { STREMUX_PORT: port, STREMUX_DATA: dir, STREMUX_TEST: '1', STREMUX_POOL: 24, STREMUX_GW: '127.0.0.1', STREMUX_NET: '127.0.0.1:7141' }, env) });
  s.stdout.on('data', d => me.out += d); s.stderr.on('data', d => me.out += d);
  for (let i = 0; i < 60; i++) { await wait(150); if (await new Promise(ok => http.get({ host: '127.0.0.1', port, agent: false }, r => { r.resume(); ok(true); }).on('error', () => ok(false)))) break; }
  me.stop = async () => { s.kill(); await wait(300); fs.readdirSync(dir).forEach(x => fs.unlinkSync(path.join(dir, x))); fs.rmdirSync(dir); };
  return me;
};
// Watches the film at 'speed' bytes per second from 'from', checking every byte; 'pause' stops it for that long every 45 MB
const watch = (srv, name, speed, from, pause) => new Promise(ok => {
  const key = JSON.parse(fs.readFileSync(path.join(srv.dir, 'config.json'))).key;
  const t = Buffer.from(JSON.stringify({ u: 'http://127.0.0.1:7141/' + name, h: {} })).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const p = '/p/' + crypto.createHmac('sha256', key).update(t).digest('hex').slice(0, 32) + '/' + t + '/f.mkv';
  http.get({ host: '127.0.0.1', port: srv.port, path: p, agent: false, headers: { range: 'bytes=' + (from || 0) + '-' } }, r => {
    const first = from || 0; let pos = first, right = true, gap = 0, last = Date.now(), t0 = 0, over = false, stop = first + 45 * MB;
    r.on('data', d => {
      const now = Date.now(); gap = Math.max(gap, now - last);
      for (let i = 0; i < d.length;) { const x = bytes(pos + i, d.length - i); if (x.compare(d, i, i + x.length)) right = false; i += x.length; }
      pos += d.length; last = now;
      if (!t0) t0 = now;
      let early = (pos - first) / speed * 1000 - (now - t0);
      if (pause && pos > stop) { early += pause; t0 += pause; stop += 45 * MB; }
      if (early > 5) { r.pause(); setTimeout(() => { last = Date.now(); r.resume(); }, early); }
    });
    const end = () => { if (!over) ok({ right: right && pos === SIZE, gap }); over = true; };
    r.on('end', end); r.on('aborted', end); r.on('error', end);
  }).on('error', () => ok({ right: false, gap: 0 }));
});
const cases = [
  async () => {
    const srv = await start(7142), r = await watch(srv, 'film', 4e7), f = seen['/film'];
    check('a 400 MB film takes ' + f.asked + ' requests (at most 30)', f.asked <= 30 && r.right);
    check('no data downloaded twice: ' + Math.round(f.sent / MB) + ' MB', f.sent < SIZE + 8 * MB);
    return srv;
  },
  async () => {
    const srv = await start(7143), r = await watch(srv, 'narrow', 2e7, 100 * MB);
    check('film faster than one connection, short answers: longest wait ' + r.gap + ' ms', r.right && r.gap < 1000 && !/block resumed/.test(srv.out));
    return srv;
  },
  async () => {
    const srv = await start(7144), r = await watch(srv, 'stuck', 2e7);
    check('data stops half way through a long request: longest wait ' + r.gap + ' ms', r.right && stuck > 0 && r.gap < 1000);
    return srv;
  },
  async () => {
    const srv = await start(7145), r = await watch(srv, 'pause', 1e8, 0, 3500), n = (srv.out.match(/block resumed/g) || []).length;
    check('paused with the buffer full: ' + parked + ' connections left waiting with data to read, ' + n + ' blocks resumed', r.right && !parked && !n);
    return srv;
  },
  async () => {
    const srv = await start(7146, { STREMUX_POOL: 12 });
    const r = await Promise.all([watch(srv, 'two', 4e7), watch(srv, 'two', 4e7, 200 * MB), watch(srv, 'two', 4e7, SIZE - 30 * MB)]);
    check('three requests sharing a small buffer: longest wait ' + Math.max.apply(0, r.map(x => x.gap)) + ' ms', r.every(x => x.right && x.gap < 1500));
    return srv;
  },
  async () => { // two links of the add-on lead to the same address, which is what the service counts
    const srv = await start(7147), film = async () => JSON.parse(await new Promise(ok => http.get({ host: '127.0.0.1', port: 7147, path: '/status', agent: false }, x => { let b = ''; x.on('data', d => b += d); x.on('end', () => ok(b)); }))).film;
    const one = await watch(srv, 'link1', 4e7, SIZE - 100 * MB), key = Object.keys(seen).find(x => /^\/shared/.test(x)), first = seen[key].asked, shown1 = (await film()).requests;
    check('requests counted: ' + shown1 + ' of ' + first, one.right && first > 4 && shown1 === first);
    const two = await watch(srv, 'link2', 4e7, SIZE - 100 * MB), shown2 = (await film()).requests;
    check('same address from another link: the count goes on, ' + shown2 + ' of ' + seen[key].asked, two.right && seen[key].asked > first && shown2 === seen[key].asked);
    check('log: the film line has the count', /film at .* reopened \d+, requests to this link \d+\n/.test(srv.out));
    refuse = true; await watch(srv, 'link1', 4e7, SIZE - 100 * MB); await wait(200);
    check('log: a refused link says after how many requests', new RegExp('status 400: Invalid Presigned Token, requests so far ' + (shown2 + 1) + '\\n').test(srv.out));
    check('log: no links', !/SECRET|7141/.test(srv.out));
    return srv;
  }
];
Promise.all(cases.filter((f, i) => !process.argv[3] || i === process.argv[3] - 1).map(f => f())).then(all => Promise.all(all.map(s => s.stop()))).then(() => {
  fake.close();
  console.log(errors.length ? 'FAILED ' + errors.length : 'ALL OK'); process.exit(errors.length ? 1 : 0);
});
