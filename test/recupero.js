// Sorgente che scade, server instabili, rallentamenti e pagina di stato: node test/recupero.js [server.js da provare]
// Porte 7130-7131, indirizzi 127.0.0.1 e 127.0.0.2 (due server diversi).
const http = require('http'), crypto = require('crypto'), cp = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const target = process.argv[2] || path.join(__dirname, '..', 'tv', 'server.js');
const MB = 1024 * 1024, data = crypto.randomBytes(24 * MB + 777), wrong = crypto.randomBytes(24 * MB + 778);
const A = 'http://127.0.0.1:7131', B = 'http://127.0.0.2:7131';
let list = [], broken = false, first503 = 0, slowUntil = 0, asked = 0;
const st = (name, u, filename, size) => ({ name, url: u, behaviorHints: { filename, videoSize: size } });
const answer = (q, r) => {
  q.url = q.url.replace(/\?.*/, '');
  if (q.url === '/a/manifest.json') return r.end(JSON.stringify({ name: 'Finto', resources: ['stream'], types: ['movie'] }));
  if (q.url.startsWith('/a/stream/')) { asked++; return r.end(JSON.stringify({ streams: list })); }
  const no = c => { r.writeHead(c); r.end(); };
  const m = /bytes=(\d+)-(\d*)/.exec(q.headers.range || 'bytes=0-'), a = +m[1];
  if (q.url === '/scade') { if (broken) return no(404); r.writeHead(302, { location: '/scade-finale' }); return r.end(); }
  if (q.url === '/scade-finale') { if (a >= 12 * MB) broken = true; if (broken) return no(403); }
  if (q.url === '/morto') return no(404);
  if (q.url === '/guasto') return no(503);
  if (q.url === '/passeggero' && !first503++) return no(503);
  const body = q.url === '/altro' ? wrong : data, b = m[2] ? Math.min(+m[2], body.length - 1) : body.length - 1;
  r.writeHead(206, { 'content-length': b - a + 1, 'content-range': `bytes ${a}-${b}/${body.length}` });
  if (q.url !== '/lento') return r.end(body.slice(a, b + 1));
  if (a >= 4 * MB && !slowUntil) slowUntil = Date.now() + 5000; // da qui tutte le connessioni vanno a 0,4 Mbps per 5 secondi
  let p = a; const t = setInterval(() => { const e = Math.min(b + 1, p + (Date.now() < slowUntil ? 2500 : 1e6)); r.write(body.slice(p, e)); p = e; if (p > b) { clearInterval(t); r.end(); } }, 50);
  r.on('close', () => clearInterval(t));
};
const fakes = ['127.0.0.1', '127.0.0.2'].map(h => http.createServer(answer).listen(7131, h));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tvr'));
if (process.getuid && process.getuid() === 0) fs.chownSync(dir, 99, 99);
const wait = t => new Promise(ok => setTimeout(ok, t));
let out = ''; const errors = [];
const get = (p, o, body) => new Promise(ok => { const q = http.request(Object.assign({ host: '127.0.0.1', port: 7130, path: p, agent: false }, o), r => { const c = []; r.on('data', d => c.push(d)); const e = () => ok({ s: r.statusCode, h: r.headers, b: Buffer.concat(c) }); r.on('end', e); r.on('aborted', e); r.on('error', e); }); q.setTimeout(20000, () => q.destroy()); q.on('error', () => ok({ s: 0, h: {}, b: Buffer.alloc(0) })); q.end(body); });
const start = async env => {
  const s = cp.spawn(process.execPath, [target], { env: Object.assign({}, process.env, { TVFAST_PORT: 7130, TVFAST_DATA: dir, TVFAST_TEST: '1', TVFAST_GIVEUP: 4000, TVFAST_GW: '127.0.0.1', TVFAST_NET: '127.0.0.1:7131' }, env) });
  s.stdout.on('data', d => out += d); s.stderr.on('data', d => out += d);
  for (let i = 0; i < 60; i++) { await wait(150); if ((await get('/')).s) break; }
  return s;
};
const check = (name, good) => { console.log((good ? 'ok      ' : 'ERRORE  ') + name); if (!good) errors.push(name); };
const streams = async () => JSON.parse((await get('/stream/movie/tt1.json')).b).streams;
const film = u => get(u.replace(/^http:\/\/[^/]+/, ''));
const count = (re, from) => (out.slice(from).match(re) || []).length;
(async () => {
  let srv = await start();
  await get('/config', { method: 'POST' }, 'u=' + encodeURIComponent(A + '/a/manifest.json'));

  list = [st('uno', A + '/scade', 'Film.mkv', data.length), st('falso', B + '/altro', 'Film.mkv'), st('altro film', B + '/altro', 'Altro.mkv', wrong.length), st('due', B + '/buono', 'Film.mkv', data.length)];
  let l = await streams(), t = Date.now(), r = await film(l[0].url);
  check('link e indirizzo scaduti a meta film: continua con lo stesso file (' + (Date.now() - t) + ' ms)', broken && r.b.equals(data));

  list = [st('uno', A + '/morto', 'Film.mkv', data.length), st('due', B + '/buono', 'Film.mkv', data.length)];
  l = await streams(); r = await film(l[0].url);
  check('link gia morto all\'avvio: parte lo stesso file da un altro link', r.s === 206 || r.s === 200 ? r.b.equals(data) : false);

  broken = false; list = [st('uno', A + '/scade?solo', 'Solo.mkv', data.length), st('falso', B + '/altro', 'Solo.mkv')];
  l = await streams(); t = Date.now(); r = await film(l[0].url);
  check('nessun altro link: si ferma senza dati di un altro file (' + r.b.length + ' byte)', r.b.length < data.length && r.b.equals(data.slice(0, r.b.length)));

  asked = 0; list = [st('uno', A + '/passeggero', 'P.mkv', data.length)];
  l = await streams(); t = Date.now(); r = await film(l[0].url);
  check('un solo 503 all\'avvio: parte senza richiedere l\'elenco (' + (Date.now() - t) + ' ms)', r.b.equals(data) && asked === 1 && Date.now() - t < 2500);
  srv.kill(); await wait(200); srv = await start(); // memoria dei server azzerata

  list = [st('a1', A + '/guasto', 'x.mkv'), st('b1', B + '/buono', 'y.mkv'), st('a2', A + '/buono', 'z.mkv'), st('b2', B + '/buono', 'w.mkv')];
  const names = x => x.map(s => s.name.split('\n')[0]).join(' ');
  l = await streams(); check('ordine invariato senza errori: ' + names(l), names(l) === 'a1 b1 a2 b2' && !/instabile/.test(JSON.stringify(l)));
  await film(l[0].url); l = await streams();
  check('server con errori in fondo: ' + names(l), names(l) === 'b1 b2 a1 a2' && l[2].name.endsWith('Server instabile') && !/instabile/.test(l[0].name));

  const from = out.length; list = [st('uno', B + '/lento', 'L.mkv', data.length)];
  l = await streams(); const going = film(l[0].url); await wait(3500);
  const now = await get('/stato'), live = now.s === 200 ? JSON.parse(now.b) : {}; r = await going;
  const n = count(/blocco ripreso/g, from);
  const d = live.dati_film || {}, last = live.serie && live.serie.length ? live.serie[live.serie.length - 1][0] : 0;
  check('dati del film: ' + JSON.stringify(d), d.totale_mb === Math.round(data.length / 1e6) && d.posizione_mb <= d.totale_mb && d.scaricati_mb > 0 && live.serie.length >= 1);
  const later = JSON.parse((await get('/stato?film=' + live.numero + '&da=' + last)).b);
  check('stato: solo i campioni nuovi', later.serie.length > 0 && later.serie.every(x => x[0] > last) && later.film === false && later.dati_film.totale_mb === d.totale_mb);
  check('stato: con un altro film si riparte da capo', JSON.parse((await get('/stato?film=99&da=' + last)).b).serie.length > later.serie.length);
  check('rallentano tutte insieme: ' + n + ' connessioni riaperte', r.b.equals(data) && n <= 3);
  check('diagnosi, colpa della sorgente', /la linea risponde bene, lenta la sorgente/.test(out.slice(from)));
  check('stato durante il film', live.film === true && typeof live.scarica_mbps === 'number' && live.ultimi.length > 0);

  const lan = [].concat.apply([], Object.values(os.networkInterfaces())).filter(x => /4/.test(x.family) && !x.internal).map(x => x.address)[0];
  if (lan) {
    const o = { host: lan }, s = await get('/stato', o), pg = await get('/', o), all = s.b.toString() + pg.b;
    check('stato visibile dalla rete di casa, senza titoli e indirizzi', s.s === 200 && pg.s === 200 && !/\.mkv|7131|tt1|127\.0\.0/.test(all));
    check('stato non leggibile da altri siti', !s.h['access-control-allow-origin']);
    check('add-on ancora chiuso alla rete di casa', (await get('/manifest.json', o)).s === 403 && (await get('/stream/movie/tt1.json', o)).s === 403);
  }
  srv.kill(); await wait(200); srv = await start({ TVFAST_NET: '10.255.255.1:443' });
  slowUntil = 0; const from2 = out.length; await film((await streams())[0].url); await wait(4500);
  check('diagnosi, colpa della linea', /Internet non risponde, problema della linea/.test(out.slice(from2)));
  check('nessun titolo o indirizzo nel registro', !/7131|\.mkv|tt1/.test(out));
  srv.kill(); fakes.forEach(f => f.close()); await wait(200); fs.readdirSync(dir).forEach(x => fs.unlinkSync(path.join(dir, x))); fs.rmdirSync(dir);
  if (process.env.VERBOSE) console.log(out);
  console.log(errors.length ? 'FALLITE ' + errors.length : 'TUTTO OK'); process.exit(errors.length ? 1 : 0);
})();
