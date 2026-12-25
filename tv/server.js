'use strict';
// tvfast: add-on per Stremio che gira sulla TV LG (Node 8, nessuna dipendenza).
// Inoltra le richieste agli add-on configurati e riscrive i link https dei film verso un proxy locale:
// la decifratura la fa Node (OpenSSL, veloce) e il lettore della TV riceve http in chiaro da 127.0.0.1.
// - Add-on e proxy rispondono solo a 127.0.0.1: i link contengono le chiavi del servizio debrid.
// - Dalla rete di casa si vede solo la pagina di configurazione, che non mostra mai gli indirizzi salvati.
// - Nel registro non finiscono mai indirizzi, solo numeri.
const http = require('http'), https = require('https'), url = require('url');
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const PassThrough = require('stream').PassThrough;

const PORT = +process.env.TVFAST_PORT || 7010;
const DATA = process.env.TVFAST_DATA || path.join(__dirname, 'data');
const TEST = process.env.TVFAST_TEST === '1'; // ammette add-on in http, solo per le prove
const BUFFER = 12 * 1024 * 1024;  // per lato: fino a circa 24 MB di anticipo per connessione
const IDLE = +process.env.TVFAST_IDLE || 20000, MAX_RETRY = 6;
const CONF = path.join(DATA, 'config.json');

let conf = { addons: [], key: '' };
try { conf = Object.assign(conf, JSON.parse(fs.readFileSync(CONF, 'utf8'))); } catch (e) {
  if (e.code !== 'ENOENT') { // file rovinato: si tiene da parte, non si sovrascrive
    console.log('configurazione non leggibile, va reinserita');
    try { fs.renameSync(CONF, CONF + '.rotta'); } catch (x) { /* si prosegue senza */ }
  }
}
function save() { // scritta per intero sul disco prima di sostituire quella vecchia: regge se manca la corrente
  const f = fs.openSync(CONF + '.tmp', 'w', 0o600);
  try { fs.writeSync(f, JSON.stringify(conf)); fs.fsyncSync(f); } finally { fs.closeSync(f); }
  fs.renameSync(CONF + '.tmp', CONF);
}
if (!conf.key) { conf.key = crypto.randomBytes(32).toString('hex'); save(); }

const stats = { open: 0, total: 0, bytes: 0, retries: 0, errors: 0 };
// i messaggi di errore di Node possono contenere il nome del server: si tiene solo il codice
function why(e) { return e.code || (/certificate|altnames/i.test(e.message) ? 'certificato non valido' : /^stato \d+$|^troppi|^richiesta|^risposta|^un add-on/.test(e.message) ? e.message : 'errore di rete'); }
function log(msg) { console.log(new Date().toISOString() + ' ' + msg); }

const CA = (() => { // il Node della TV e' del 2018: si usano i certificati di sistema, piu' recenti
  try { return fs.readFileSync('/etc/ssl/certs/ca-certificates.crt', 'utf8').match(/-----BEGIN[\s\S]+?-----END CERTIFICATE-----/g); }
  catch (e) { return undefined; }
})();
// 'auto': Node 8 di suo offre solo la curva P-256 e alcuni server la rifiutano (EPROTO)
const secure = require('tls').createSecureContext({ ca: CA, ecdhCurve: 'auto' });

function request(target, method, headers, cb, agents) {
  try { return send(target, method, headers, cb, agents); }
  catch (e) { process.nextTick(cb, new Error('richiesta non valida')); return { abort() {} }; }
}
function send(target, method, headers, cb, agents) {
  const u = url.parse(target), mod = u.protocol === 'https:' ? https : http;
  const o = { method, host: u.hostname, port: u.port, path: u.path, headers, agent: agents ? agents[u.protocol] : false };
  if (mod === https) o.secureContext = secure;
  const r = mod.request(o, res => cb(null, res));
  r.on('error', e => cb(e));
  if (!agents) r.setTimeout(IDLE, () => r.abort()); // con piu' connessioni ci pensa il controllo in multi()
  r.end();
  return r;
}

// ---- add-on ----
function getJson(target, hops) {
  return new Promise((ok, ko) => {
    let done = false;
    const end = (e, v) => { if (!done) { done = true; e ? ko(e) : ok(v); } };
    request(target, 'GET', { 'User-Agent': 'Stremio', Accept: 'application/json' }, (e, res) => {
      if (e) return end(e);
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && (hops || 0) < 5) {
        res.resume();
        return getJson(url.resolve(target, res.headers.location), (hops || 0) + 1).then(v => end(null, v), end);
      }
      if (res.statusCode !== 200) { res.resume(); return end(new Error('stato ' + res.statusCode)); }
      let s = ''; res.setEncoding('utf8');
      res.on('data', d => { s += d; if (s.length > 2e7) res.destroy(new Error('risposta troppo grande')); });
      res.on('aborted', () => end(new Error('risposta interrotta')));
      res.on('error', end);
      res.on('end', () => { try { end(null, JSON.parse(s)); } catch (x) { end(new Error('risposta non valida')); } });
    });
  });
}

function sign(s) { return crypto.createHmac('sha256', conf.key).update(s).digest('hex').slice(0, 32); }

function rewrite(st) {
  if (!st || typeof st.url !== 'string' || !/^https:\/\//i.test(st.url)) return null;
  const hints = Object.assign({}, st.behaviorHints);
  const h = (hints.proxyHeaders && hints.proxyHeaders.request) || {};
  delete hints.proxyHeaders;
  if (/\.m3u8(\?|$)/i.test(st.url)) return null; // le playlist hanno indirizzi interni: non passano dal proxy
  const token = Buffer.from(JSON.stringify({ u: st.url, h })).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  let base = String(hints.filename || path.basename(url.parse(st.url).pathname || '') || 'film.mkv');
  try { base = encodeURIComponent(Array.from(base).slice(-120).join('')); } catch (e) { base = 'film.mkv'; }
  const out = Object.assign({}, st, { behaviorHints: hints });
  out.url = 'http://127.0.0.1:' + PORT + '/p/' + sign(token) + '/' + token + '/' + base;
  out.name = (st.name ? st.name + '\n' : '') + 'Proxy TV';
  return out;
}

function safeRewrite(st) { try { return rewrite(st); } catch (e) { stats.errors++; return null; } } // una voce rovinata non toglie le altre

function streams(rest) {
  return Promise.all(conf.addons.map(a => getJson(a.base + '/stream/' + rest).then(d => (d && d.streams) || [], e => {
    stats.errors++; log('add-on non riuscito: ' + why(e)); return [];
  }))).then(all => ({ streams: [].concat.apply([], all).map(safeRewrite).filter(Boolean) }));
}

function manifest() {
  const uniq = k => Array.from(new Set([].concat.apply([], conf.addons.map(a => a[k] || []))));
  const types = uniq('types'), ids = uniq('idPrefixes');
  const m = {
    id: 'local.tvfast', version: '1.0.0', name: 'Proxy TV',
    description: 'Le stesse sorgenti degli add-on configurati, scaricate dal proxy locale della TV.',
    resources: ['stream'], types: types.length ? types : ['movie', 'series'], catalogs: []
  };
  if (ids.length && conf.addons.every(a => (a.idPrefixes || []).length)) m.idPrefixes = ids;
  else if (!conf.addons.length) m.idPrefixes = ['tt'];
  return m;
}

// ---- proxy ----
// Indirizzo finale di ogni film: { u, bad, fails, asked }. Finche' funziona non si cambia: il link dell'add-on puo'
// smettere di rispondere (404) a film iniziato, mentre l'indirizzo finale resta buono.
const finals = new Map();
const ASK_MS = 3000; // con piu' connessioni in errore, il link si richiede al massimo ogni 3 secondi

function suspect(link) { // chiamata quando una connessione si chiude senza aver dato niente
  const c = finals.get(link);
  if (c && ++c.fails >= 2) c.bad = true;
}
function healthy(link) { const c = finals.get(link); if (c) c.fails = 0; }

function openUp(link, method, headers, state, cb) { // segue i rimandi e riusa l'indirizzo finale
  const c = finals.get(link);
  let triedOld = false, triedLink = false;
  const mayAsk = () => !triedLink && (!c || Date.now() - c.asked > ASK_MS);
  const go = (target, old, hops) => {
    if (state.closed) return;
    if (old) triedOld = true; else triedLink = true;
    let answered = false;
    const failed = (e, res) => { // si prova l'altra strada, se resta
      if (state.closed) { if (res) res.destroy(); return; }
      const next = old ? (c.bad = true, mayAsk() && askLink) : (c && !triedOld && (() => {
        log('link del film non riuscito, si continua con l\'indirizzo precedente: ' + (e ? why(e) : 'stato ' + res.statusCode));
        go(c.u, true, 0);
      }));
      if (!next) return cb(e, res);
      if (res) res.resume();
      next();
    };
    state.req = request(target, method, headers, (e, res) => {
      if (answered) return; answered = true;
      if (e) return old ? cb(e) : failed(e);
      const s = res.statusCode;
      if (s >= 300 && s < 400 && res.headers.location) {
        res.resume();
        if (hops >= 6) return cb(new Error('troppi rimandi'));
        return go(url.resolve(target, res.headers.location), old, hops + 1);
      }
      if (s >= 400 && s !== 416) return failed(null, res);
      if (s < 300) {
        if (old) c.bad = false;
        else {
          if (finals.size > 200) finals.delete(finals.keys().next().value);
          if (c) log('indirizzo del film rinnovato');
          finals.set(link, { u: target, bad: false, fails: 0, asked: 0 });
        }
      }
      cb(null, res);
    }, state.agents);
  };
  const askLink = () => { if (c) c.asked = Date.now(); go(link, false, 0); };
  if (!c || (c.bad && mayAsk())) askLink(); else go(c.u, true, 0);
}

function proxy(req, res, item) {
  const extra = {};
  Object.keys(item.h || {}).forEach(k => { if (!/^(host|range|connection)$/i.test(k)) extra[k] = String(item.h[k]); });
  const base = Object.assign({ 'User-Agent': req.headers['user-agent'] || 'Stremio', Accept: '*/*' }, extra);
  const state = { closed: false, req: null, up: null };
  const buf = new PassThrough({ highWaterMark: BUFFER });
  let sent = 0, before = 0, expected = null, start = 0, etag = '', retries = 0, headed = false, timer = null;
  stats.open++; stats.total++;

  const finish = () => {
    if (state.closed) return;
    state.closed = true; stats.open--; clearTimeout(timer);
    if (state.up) state.up.destroy();
    if (state.req) state.req.abort();
    buf.unpipe(res); buf.destroy();
  };
  res.on('close', finish); res.on('finish', finish); res.on('error', finish);
  buf.on('error', () => {});
  buf.on('drain', () => { if (state.up) state.up.resume(); });

  const again = reason => {
    if (state.closed) return;
    if (sent === before) suspect(item.u); else healthy(item.u);
    before = sent;
    if (retries++ >= MAX_RETRY || reason === 'certificato non valido') {
      stats.errors++; log('sorgente persa: ' + reason);
      if (!headed) { res.writeHead(502); res.end(); } else res.destroy();
      return;
    }
    stats.retries++; log('nuovo tentativo ' + retries + ': ' + reason);
    timer = setTimeout(pull, Math.min(300 * retries, 1500));
  };

  function pull() {
    if (state.closed) return;
    const h = Object.assign({}, base);
    if (!headed) { if (req.headers.range) h.Range = req.headers.range; }
    else h.Range = 'bytes=' + (start + sent) + '-' + (start + expected - 1);
    openUp(item.u, req.method, h, state, (e, up) => {
      if (state.closed) { if (up) up.destroy(); return; }
      if (e) return again(why(e));
      const cr = /^bytes (\d+)-/.exec(up.headers['content-range'] || '');
      if (!headed) {
        if (up.statusCode >= 500) { up.resume(); return again('stato ' + up.statusCode); }
        headed = true; start = cr ? +cr[1] : 0; etag = up.headers.etag || '';
        expected = up.headers['content-length'] !== undefined ? +up.headers['content-length'] : null;
        const out = {};
        ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag'].forEach(k => { if (up.headers[k]) out[k] = up.headers[k]; });
        out['Access-Control-Allow-Origin'] = '*'; out.Connection = 'close';
        res.writeHead(up.statusCode, out);
        if (req.method === 'HEAD') { up.resume(); return res.end(); }
        buf.pipe(res);
      } else if (up.statusCode !== 206 || !cr || +cr[1] !== start + sent || (etag && up.headers.etag && up.headers.etag !== etag)) {
        up.destroy(); return again('ripresa rifiutata, stato ' + up.statusCode); // mai mescolare dati di un altro punto
      }
      state.up = up;
      let over = false;
      const lost = reason => {
        if (over) return; over = true;
        if (state.up === up) state.up = null;
        if (state.closed) return;
        if (expected === null) return reason === 'fine' ? buf.end() : res.destroy();
        if (sent >= expected) return buf.end();
        up.destroy(); again(reason);
      };
      up.on('data', d => {
        sent += d.length; stats.bytes += d.length;
        if (d.length && retries && sent > 0) retries = Math.max(0, retries - 0.01);
        if (!buf.write(d)) up.pause();
      });
      up.on('end', () => lost('fine'));
      up.on('aborted', () => lost('interrotta'));
      up.on('error', x => lost(why(x)));
      up.on('close', () => lost('chiusa'));
      // il tempo massimo di inattivita' vale solo se siamo noi ad aspettare la sorgente
      up.socket.removeAllListeners('timeout');
      up.socket.setTimeout(IDLE, () => { if (!up.isPaused()) up.destroy(); }); // su 'up' l'evento non arriva mai
    });
  }
  pull();
}

// ---- proxy a blocchi: piu' connessioni insieme e una scorta fissa ----
// Una connessione sola verso il debrid ogni tanto crolla per qualche secondo: qui il film si scarica a blocchi
// su piu' connessioni e quella che si ferma viene riaperta. I blocchi sono riusati, cosi' la memoria resta fissa.
const SEG = 4 * 1024 * 1024, POOL = +process.env.TVFAST_POOL || 24, CONNS = 3, PIECE = 256 * 1024;
const SLOW_MS = 2000, SLOW_BYTES = 512 * 1024, GIVE_UP_MS = 60000, RAISE = 8;
const pool = { free: [], used: 0 }, clients = new Set();
function take(held) {
  if (held >= 4 && pool.used >= POOL) return null; // ogni richiesta ha comunque 4 blocchi garantiti
  pool.used++;
  return pool.free.pop() || Buffer.allocUnsafeSlow(SEG);
}
function give(b) {
  pool.used--;
  if (pool.free.length + pool.used < POOL) pool.free.push(b);
}
setInterval(() => { if (!clients.size) pool.free = []; }, 60000).unref(); // a film chiuso la memoria torna alla TV

function multi(req, res, item) {
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || 'bytes=0-');
  if (req.method !== 'GET' || !range) return proxy(req, res, item);
  const base = { 'User-Agent': req.headers['user-agent'] || 'Stremio', Accept: '*/*' };
  Object.keys(item.h || {}).forEach(k => { if (!/^(host|range|connection)$/i.test(k)) base[k] = String(item.h[k]); });
  const opt = { keepAlive: true, maxSockets: CONNS + 2 };
  if (range[2] && +range[2] < +range[1]) { res.writeHead(416); return res.end(); }
  const agents = { 'http:': new http.Agent(opt), 'https:': new https.Agent(opt) };
  const segs = []; // blocchi in ordine; il primo e' quello che il lettore sta ricevendo
  let next = +range[1], end = range[2] ? +range[2] : Infinity, total = 0;
  let active = 0, conns = 1, held = 0, failSince = 0, good = 0, usual = 0, emptyAt = 0, waiting = 0, headed = false, closed = false;

  const drop = c => { c.closed = true; if (c.up) c.up.destroy(); if (c.req) c.req.abort(); };
  const cleanup = () => {
    if (closed) return; closed = true;
    clearInterval(watch); clients.delete(me);
    segs.concat(Array.from(leaving)).forEach(s => { if (s.conn) drop(s.conn); clearTimeout(s.timer); if (s.buf) { give(s.buf); s.buf = null; } });
    agents['http:'].destroy(); agents['https:'].destroy();
    if (headed) stats.open--;
    clients.forEach(c => c.schedule());
  };
  const leaving = new Set(); // blocchi gia' consegnati al socket ma non ancora spediti
  res.on('close', cleanup); res.on('finish', cleanup); res.on('error', cleanup);

  function schedule() {
    while (!closed && active < conns && next <= end) {
      const buf = take(held);
      if (!buf) return;
      held++;
      const s = { from: next, len: Math.min(SEG, end - next + 1), buf, got: 0, sent: 0, acked: 0, tries: 0, conn: null, timer: null };
      next += s.len; segs.push(s); active++;
      fetch(s);
    }
  }

  function retry(s, c, reason) {
    if (closed || s.conn !== c) return;
    s.conn = null; drop(c);
    if (!headed) { log('film su una sola connessione: ' + reason); cleanup(); return proxy(req, res, item); } // la strada a connessione singola gestisce anche gli errori
    if (s.got === c.start) suspect(item.u);
    if (!failSince) failSince = Date.now(); // ci si arrende solo dopo un minuto senza ricevere niente
    if (Date.now() - failSince > GIVE_UP_MS) { stats.errors++; log('sorgente persa: ' + reason); return res.destroy(); }
    if (reason === 'stato 429') { good = 0; if (conns > 1) conns--; } // il servizio non gradisce tante connessioni
    stats.retries++; s.tries++;
    log('blocco ripreso: ' + reason);
    s.timer = setTimeout(() => fetch(s), reason === 'lenta' ? 0 : Math.min(200 * s.tries, 1500));
  }

  function fetch(s) {
    if (closed) return;
    const c = { closed: false, req: null, up: null, agents, t: Date.now(), t0: Date.now(), mark: s.got, start: s.got };
    s.conn = c;
    const h = Object.assign({}, base, { Range: 'bytes=' + (s.from + s.got) + '-' + (s.from + s.len - 1) });
    openUp(item.u, 'GET', h, c, (e, up) => {
      if (closed || s.conn !== c) { if (up) up.destroy(); return; }
      if (e) return retry(s, c, why(e));
      c.up = up;
      const cr = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(up.headers['content-range'] || '');
      if (up.statusCode !== 206 || !cr || +cr[1] !== s.from + s.got) return retry(s, c, 'stato ' + up.statusCode);
      if (!headed) {
        total = +cr[3]; end = Math.min(end, total - 1);
        s.len = Math.min(s.len, +cr[2] - s.from + 1); next = s.from + s.len;
        headed = true; stats.open++; stats.total++;
        const out = { 'Content-Length': end - s.from + 1, 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*', Connection: 'close' };
        ['content-type', 'last-modified', 'etag'].forEach(k => { if (up.headers[k]) out[k] = up.headers[k]; });
        if (req.headers.range) out['Content-Range'] = 'bytes ' + s.from + '-' + end + '/' + total;
        res.writeHead(req.headers.range ? 206 : 200, out);
        conns = CONNS; schedule();
      } else if (+cr[3] !== total) return retry(s, c, 'file cambiato');
      up.on('data', d => {
        if (closed || s.conn !== c) return;
        const n = Math.min(d.length, s.len - s.got);
        d.copy(s.buf, s.got, 0, n);
        s.got += n; stats.bytes += n; failSince = 0;
        if (s.got >= s.len) {
          s.conn = null; active--; healthy(item.u);
          if (+cr[2] >= s.from + s.len) drop(c); // il server manda piu' del richiesto
          const speed = (s.got - c.start) / Math.max(1, Date.now() - c.t0);
          usual = usual ? usual * 0.8 + speed * 0.2 : speed;
          if (++good >= RAISE && conns < CONNS) { good = 0; conns++; }
          schedule();
        }
        pump();
      });
      const lost = reason => () => retry(s, c, reason);
      up.on('end', lost('interrotta')); up.on('aborted', lost('interrotta')); up.on('close', lost('interrotta')); up.on('error', lost('interrotta'));
    });
  }

  function pump() {
    while (!closed && segs.length && waiting < 4 * PIECE) {
      const s = segs[0], n = Math.min(s.got - s.sent, PIECE);
      if (n <= 0) { if (!waiting && !emptyAt) emptyAt = Date.now(); return; }
      if (emptyAt) { // resta traccia di quando il lettore ha dovuto aspettare
        const ms = Date.now() - emptyAt; emptyAt = 0;
        if (s.from + s.sent > +range[1] && ms > 1000) log('scorta finita per ' + (ms / 1000).toFixed(1) + ' s');
      }
      const last = s.sent + n >= s.len;
      const piece = s.buf.slice(s.sent, s.sent + n);
      s.sent += n; waiting += n;
      if (last) { segs.shift(); leaving.add(s); }
      res.write(piece, err => {
        if (err || closed) return; // alla chiusura ci pensa cleanup()
        waiting -= n; s.acked += n;
        if (s.acked >= s.len) { leaving.delete(s); give(s.buf); s.buf = null; held--; clients.forEach(x => x.schedule()); }
        // si chiude solo a dati spediti: Node 8 segnala 'finish' subito e i blocchi verrebbero riusati troppo presto
        if (!segs.length && !leaving.size && next > end) return res.end();
        pump();
      });
    }
  }

  const watch = setInterval(() => { // riapre le connessioni ferme o troppo lente
    const now = Date.now();
    segs.forEach(s => {
      const c = s.conn;
      if (c && !headed) { if (now - c.t > IDLE) retry(s, c, 'nessuna risposta'); return; } // all'avvio il link puo' essere lento
      // il blocco che il lettore aspetta non puo' andare molto piu' piano degli altri: si riapre prima
      if (c && s === segs[0] && s.tries < 4 && now - c.t0 > 1500 && (s.got - c.start) / (now - c.t0) < usual / 4) return retry(s, c, 'lenta');
      if (!c || now - c.t < SLOW_MS * Math.min(1 + s.tries, 5)) return;
      if (s.got - c.mark < SLOW_BYTES) return retry(s, c, 'lenta');
      c.t = now; c.mark = s.got;
    });
  }, 250);
  const me = { schedule };
  clients.add(me);
  schedule();
}

// ---- pagina di configurazione ----
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function page(msg) {
  return `<!doctype html><html lang="it"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Proxy TV</title>
<style>body{font:17px system-ui;max-width:640px;margin:32px auto;padding:0 16px;background:#17181c;color:#e8e8ea}textarea{width:100%;box-sizing:border-box;height:110px;background:#24262c;color:inherit;border:1px solid #555;border-radius:8px;padding:10px;font:15px monospace}button{font:inherit;padding:10px 18px;border-radius:8px;border:0;background:#7b5bf5;color:#fff;margin-top:10px}.m{background:#2b2e36;padding:12px;border-radius:8px}</style>
<h1>Proxy TV</h1>${msg ? '<p class="m" role="status">' + esc(msg) + '</p>' : ''}
<p>${conf.addons.length ? 'Add-on configurati: <b>' + conf.addons.map(a => esc(a.name)).join(', ') + '</b>' : 'Nessun add-on configurato.'}</p>
<form method="post" action="/config"><label for="u">Incollare l'indirizzo dell'add-on (finisce con manifest.json). Se sono più di uno, scriverne uno per riga. L'elenco sostituisce quello attuale.</label>
<textarea id="u" name="u" autocomplete="off" spellcheck="false"></textarea><button>Salva</button></form>
<p>Gli indirizzi restano sulla TV e non vengono mostrati qui.</p></html>`;
}

function configure(body) {
  const list = [].concat(require('querystring').parse(body).u || '').join('\n').split(/\s+/).filter(Boolean).slice(0, 5)
    .map(u => u.replace(/^stremio:\/\//i, 'https://'));
  if (!list.length) return Promise.resolve('Nessun indirizzo inserito: non è cambiato nulla.');
  if (list.some(u => !(TEST ? /^https?:\/\/\S+\/manifest\.json$/i : /^https:\/\/\S+\/manifest\.json$/i).test(u)))
    return Promise.resolve('Indirizzo non valido: deve iniziare con https:// e finire con manifest.json.');
  return Promise.all(list.map(u => getJson(u).then(m => {
    const r = (m.resources || []).map(x => typeof x === 'string' ? { name: x } : x).filter(x => x.name === 'stream')[0];
    if (!r) throw new Error('un add-on non fornisce sorgenti video');
    return { base: u.replace(/\/manifest\.json$/i, ''), name: String(m.name || 'add-on').slice(0, 60), types: r.types || m.types, idPrefixes: r.idPrefixes || m.idPrefixes };
  }))).then(a => { conf.addons = a; save(); log('configurazione salvata: ' + a.length); return 'Configurazione salvata.'; })
    .catch(e => 'Non salvato: ' + why(e) + '.');
}

function handle(req, res) {
  const p = url.parse(req.url).pathname, from = (req.socket.remoteAddress || '').replace('::ffff:', '');
  const host = (req.headers.host || '').replace(/:\d+$/, '');
  const local = from === '127.0.0.1' || from === '::1';
  const send = (code, type, body) => { res.writeHead(code, { 'Content-Type': type + '; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }); res.end(body); };
  const html = (code, m) => { res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' }); res.end(page(m)); };
  if (!/^(\d+\.){3}\d+$|^localhost$/.test(host)) return send(403, 'text/plain', 'Accesso non consentito');
  if (p === '/' && req.method === 'GET') return html(200);
  if (p === '/config' && req.method === 'POST') {
    if (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host) return send(403, 'text/plain', 'Accesso non consentito');
    let b = ''; req.setEncoding('utf8');
    req.on('data', d => { b += d; if (b.length > 65536) req.destroy(); });
    return req.on('end', () => Promise.resolve(b).then(configure).then(m => html(200, m)).catch(() => html(500, 'Non salvato: errore interno.')));
  }
  if (!local) return send(403, 'text/plain', 'Accesso consentito solo dalla TV');
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' }); return res.end(); }
  if (p === '/manifest.json') return send(200, 'application/json', JSON.stringify(manifest()));
  if (p === '/stats') return send(200, 'application/json', JSON.stringify(Object.assign({ rss_mb: Math.round(process.memoryUsage().rss / 1048576), scorta_mb: pool.used * 4 }, stats)));
  let m = /^\/stream\/(.+\.json)$/.exec(p);
  if (m) return streams(m[1]).then(d => send(200, 'application/json', JSON.stringify(d)));
  m = /^\/p\/([0-9a-f]{32})\/([\w-]+)\//.exec(p);
  if (m && /^(GET|HEAD)$/.test(req.method)) {
    if (!crypto.timingSafeEqual(Buffer.from(m[1]), Buffer.from(sign(m[2])))) return send(403, 'text/plain', 'Firma non valida');
    return multi(req, res, JSON.parse(Buffer.from(m[2], 'base64').toString()));
  }
  send(404, 'text/plain', 'Non trovato');
}
const server = http.createServer((req, res) => {
  try { handle(req, res); } catch (e) {
    stats.errors++; log('richiesta non valida');
    if (!res.headersSent) res.writeHead(400);
    res.end();
  }
});
process.on('uncaughtException', e => { // start.sh lo fa ripartire; niente messaggio, puo' contenere indirizzi
  log('chiuso per un errore: ' + (e.code || e.name) + ' ' + String(e.stack).split('\n').filter(x => /^\s+at /.test(x)).slice(0, 3).map(x => (/[\w-]+\.js:\d+/.exec(x) || [''])[0]).join(' '));
  process.exit(1);
});
server.timeout = 0; // una pausa lunga del film non deve chiudere la connessione
server.listen(PORT, '0.0.0.0', () => {
  if (process.getuid && process.getuid() === 0) { process.setgroups([]); process.setgid(99); process.setuid(99); } // da qui in poi senza privilegi
  log('in ascolto sulla porta ' + PORT);
});
