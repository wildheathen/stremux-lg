'use strict';
// Stremio add-on that runs on an LG TV (Node 8, no dependencies).
// It forwards requests to the configured add-ons and rewrites the https links of the films to a local proxy:
// Node does the decryption (OpenSSL, fast) and the TV player gets plain http from 127.0.0.1.
// - Add-on and proxy only answer 127.0.0.1: the links contain the keys of the debrid service.
// - The home network only sees the status and settings page, which never shows the saved addresses.
// - Addresses never end up in the log, only numbers.
const http = require('http'), https = require('https'), url = require('url');
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const PassThrough = require('stream').PassThrough;

const NAME = 'Stremux', VERSION = '1.3.0';
const PORT = +process.env.STREMUX_PORT || 7010;
const DATA = process.env.STREMUX_DATA || path.join(__dirname, 'data');
const TEST = process.env.STREMUX_TEST === '1'; // allows http add-ons, for the tests only
const BUFFER = 12 * 1024 * 1024;  // per side: up to about 24 MB of read-ahead per connection
const IDLE = +process.env.STREMUX_IDLE || 20000, MAX_RETRY = 6;
const CONF = path.join(DATA, 'config.json');

let conf = { addons: [], key: '', code: '' };
try { conf = Object.assign(conf, JSON.parse(fs.readFileSync(CONF, 'utf8'))); } catch (e) {
  if (e.code !== 'ENOENT') { // damaged file: keep it aside, do not overwrite it
    console.log('settings not readable, please enter them again');
    try { fs.renameSync(CONF, CONF + '.broken'); } catch (x) { /* go on without it */ }
  }
}
function save() { // fully written to disk before replacing the old one: survives a power cut
  const f = fs.openSync(CONF + '.tmp', 'w', 0o600);
  try { fs.writeSync(f, JSON.stringify(conf)); fs.fsyncSync(f); } finally { fs.closeSync(f); }
  fs.renameSync(CONF + '.tmp', CONF);
}
if (!conf.key || !conf.code) { // key: signs the film links. code: asked to change the settings from the home network
  conf.key = conf.key || crypto.randomBytes(32).toString('hex');
  conf.code = String(crypto.randomBytes(4).readUInt32BE(0) % 1e8).padStart(8, '0');
  save();
}

const stats = { open: 0, total: 0, bytes: 0, out: 0, retries: 0, errors: 0 };
// Node error messages can contain the server name: keep the code only
function why(e) { return e.code || (/certificate|altnames/i.test(e.message) ? 'invalid certificate' : /^status \d+$|^too many|^invalid|^answer|^an add-on/.test(e.message) ? e.message : 'network error'); }
function log(msg) { console.log(new Date().toISOString() + ' ' + msg); }
const events = []; // latest problems, shown on the status page: never titles or addresses
function note(msg) { log(msg); events.unshift({ t: Date.now(), text: msg }); events.length = Math.min(events.length, 12); }

const CA = (() => { // the Node on older TVs dates from 2018: use the system certificates, which are newer
  try { return fs.readFileSync('/etc/ssl/certs/ca-certificates.crt', 'utf8').match(/-----BEGIN[\s\S]+?-----END CERTIFICATE-----/g); }
  catch (e) { return undefined; }
})();
// 'auto': Node 8 only offers the P-256 curve by default and some servers refuse it (EPROTO)
const secure = require('tls').createSecureContext({ ca: CA, ecdhCurve: 'auto' });

function request(target, method, headers, cb, agents) {
  try { return send(target, method, headers, cb, agents); }
  catch (e) { process.nextTick(cb, new Error('invalid request')); return { abort() {} }; }
}
function send(target, method, headers, cb, agents) {
  const u = url.parse(target), mod = u.protocol === 'https:' ? https : http;
  const o = { method, host: u.hostname, port: u.port, path: u.path, headers, agent: agents ? agents[u.protocol] : false };
  if (mod === https) o.secureContext = secure;
  const r = mod.request(o, res => cb(null, res));
  r.on('error', e => cb(e));
  if (!agents) r.setTimeout(IDLE, () => r.abort()); // with several connections the watchdog in multi() takes care of it
  r.end();
  return r;
}

// ---- details for the log: server names, never links, keys or titles ----
const serverName = link => { try { return (url.parse(link).hostname || '?').replace(/[^.]{24,}/g, '…'); } catch (e) { return '?'; } };
const mark = link => crypto.createHash('sha1').update(link).digest('hex').slice(0, 6); // tells whether the same address comes back
function excerpt(text, name) { // what an error page says
  let t = text.replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ')
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<link>').replace(/\S+\.(mkv|mp4|avi|m2ts|ts)\b/gi, '<file>')
    .replace(/((token|key|password|secret|auth)\w*["']?\s*[:=]\s*["']?)[^\s"',&}]+/gi, '$1<hidden>')
    .replace(/[\w.+-]+@[\w-]+\.\w+/g, '<mail>').replace(/\b\d{1,3}(\.\d{1,3}){3}\b|\b([0-9a-f]{1,4}:){4,}[0-9a-f:]+/gi, '<ip>')
    .replace(/[A-Za-z0-9_+=\/-]{20,}/g, '<…>');
  String(name || '').split(/[^A-Za-z\u00c0-\u00ff0-9]+/).forEach(w => { if (w.length > 2) t = t.replace(new RegExp(w, 'gi'), '…'); });
  return t.replace(/\s+/g, ' ').trim().slice(0, 160);
}
// Reads the start of an error answer, then hands over an identical one: it may still have to reach the player
function explain(res, ok) {
  const parts = []; let size = 0, done = false;
  const end = () => {
    if (done) return; done = true; clearTimeout(t);
    const body = Buffer.concat(parts), copy = new PassThrough();
    copy.statusCode = res.statusCode;
    copy.headers = Object.assign({}, res.headers, { 'content-length': String(body.length) });
    delete copy.headers['transfer-encoding'];
    copy.end(body); ok(copy, body.toString());
  };
  const t = setTimeout(() => { res.destroy(); end(); }, 1500);
  res.on('data', d => { parts.push(d); size += d.length; if (size > 4096) { res.destroy(); end(); } });
  res.on('end', end); res.on('aborted', end); res.on('error', end); res.on('close', end);
}

function follow(from, to) { // address of a redirect, or null: url.resolve throws on a malformed one, and that would close Stremux
  try { return url.resolve(from, to); } catch (e) { return null; }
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
        const to = follow(target, res.headers.location);
        if (!to) return end(new Error('invalid request'));
        return getJson(to, (hops || 0) + 1).then(v => end(null, v), end);
      }
      if (res.statusCode !== 200) { res.resume(); return end(new Error('status ' + res.statusCode)); }
      let s = ''; res.setEncoding('utf8');
      res.on('data', d => { s += d; if (s.length > 2e7) res.destroy(new Error('answer too large')); });
      res.on('aborted', () => end(new Error('answer cut off')));
      res.on('error', end);
      res.on('end', () => { try { end(null, JSON.parse(s)); } catch (x) { end(new Error('invalid answer')); } });
    });
  });
}

function sign(s) { return crypto.createHmac('sha256', conf.key).update(s).digest('hex').slice(0, 32); }

const usable = st => !!st && typeof st.url === 'string' && (/^https:\/\//i.test(st.url) || (TEST && /^http:/.test(st.url)))
  && !/\.m3u8(\?|$)/i.test(st.url); // playlists contain further addresses: they do not go through the proxy
const headersOf = st => { const p = (st.behaviorHints || {}).proxyHeaders; return (p && p.request) || {}; };
const hostOf = link => url.parse(link).hostname || '';

function rewrite(st, rest) {
  if (!usable(st)) return null;
  const hints = Object.assign({}, st.behaviorHints);
  const h = headersOf(st);
  delete hints.proxyHeaders;
  const token = Buffer.from(JSON.stringify({ u: st.url, h, r: rest, n: hints.filename, z: hints.videoSize })).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  let base = String(hints.filename || path.basename(url.parse(st.url).pathname || '') || 'film.mkv');
  try { base = encodeURIComponent(Array.from(base).slice(-120).join('')); } catch (e) { base = 'film.mkv'; }
  const out = Object.assign({}, st, { behaviorHints: hints });
  out.url = 'http://127.0.0.1:' + PORT + '/p/' + sign(token) + '/' + token + '/' + base;
  out.name = (st.name ? st.name + '\n' : '') + NAME + (isCut(st.url) ? '\nIncomplete file' : unstable(st.url) ? '\nUnstable server' : '');
  return out;
}

function safeRewrite(st, rest) { try { return rewrite(st, rest); } catch (e) { stats.errors++; return null; } } // one broken entry must not remove the others

function upstream(rest) { // the sources of all add-ons, untouched
  return Promise.all(conf.addons.map(a => getJson(a.base + '/stream/' + rest).then(d => (d && d.streams) || [], e => {
    stats.errors++; note('add-on failed: ' + why(e)); return [];
  }))).then(all => [].concat.apply([], all));
}
function streams(rest) { // sources on servers that are failing, and films with a piece missing, go last, without changing the order of the others
  return upstream(rest).then(all => {
    const good = [], bad = [];
    all.forEach(st => { const x = safeRewrite(st, rest); if (x) (unstable(st.url) || isCut(st.url) ? bad : good).push(x); });
    return { streams: good.concat(bad) };
  });
}

// Outcome of the latest requests to the link servers. Learned from opened films only: probing every source
// could start downloads on the debrid service.
const servers = new Map(), MEMORY_MS = 15 * 60 * 1000;
function judge(link, ok) {
  const h = hostOf(link), l = servers.get(h) || [];
  l.push({ t: Date.now(), ok }); servers.set(h, l.slice(-10));
}
function unstable(link) {
  const l = (servers.get(hostOf(link)) || []).filter(x => Date.now() - x.t < MEMORY_MS);
  return l.filter(x => !x.ok).length >= Math.max(1, l.length * 0.3);
}

function manifest() {
  const uniq = k => Array.from(new Set([].concat.apply([], conf.addons.map(a => a[k] || []))));
  const types = uniq('types'), ids = uniq('idPrefixes');
  const m = {
    id: 'local.stremux', version: VERSION, name: NAME,
    description: 'The same sources as your add-ons, downloaded by a proxy running on the TV.',
    resources: ['stream'], types: types.length ? types : ['movie', 'series'], catalogs: []
  };
  if (ids.length && conf.addons.every(a => (a.idPrefixes || []).length)) m.idPrefixes = ids;
  else if (!conf.addons.length) m.idPrefixes = ['tt'];
  return m;
}

// ---- proxy ----
// Final address of each film: { u, bad, fails, asked, linkDown }. It is kept as long as it works: the add-on link may stop
// answering (404) halfway through a film while the final address is still good.
const finals = new Map();
const ASK_MS = 3000; // with several failing connections, the link is asked again at most every 3 seconds

// Requests sent to each address since Stremux started. Some services disable an address after a number of them (5000 on one of
// them), and give the same one to several add-ons: so they are counted by address, not by add-on link.
const tally = new Map();
function count(target) {
  const n = (tally.get(target) || 0) + 1;
  tally.delete(target); tally.set(target, n); // the ones in use stay, the oldest goes
  if (tally.size > 200) tally.delete(tally.keys().next().value);
}
const requestsTo = link => { const c = finals.get(link); return (c && tally.get(c.u)) || 0; };

function suspect(link) { // called when a connection closes without having delivered anything
  const c = finals.get(link);
  if (c && ++c.fails >= 2) c.bad = true;
}
function healthy(link) { const c = finals.get(link); if (c) c.fails = 0; }

function openUp(link, method, headers, state, cb, name) { // follows redirects and reuses the final address
  const c = finals.get(link), chain = [];
  let triedOld = false, triedLink = false;
  const mayAsk = () => !triedLink && (!c || Date.now() - c.asked > ASK_MS);
  const go = (target, old, hops) => {
    if (state.closed) return;
    if (old) triedOld = true; else triedLink = true;
    if (!hops) chain.length = 0;
    chain.push(serverName(target));
    const refused = what => log('link failed: ' + (old ? 'address used before' : 'add-on link') + ', ' + chain.join(' -> ')
      + ' (address #' + mark(target) + '), ' + what + ', requests so far ' + tally.get(target));
    count(target);
    let answered = false;
    const failed = (e, res) => { // try the other way, if there is one left
      if (state.closed) { if (res) res.destroy(); return; }
      if (!old) {
        if (c) c.linkDown = true;
        // a 404 is about the single file, not the server; without a network the server is not to blame
        if (e ? !/^(EAI_AGAIN|ENETUNREACH|ENETDOWN|EHOSTUNREACH)$/.test(e.code) : res.statusCode >= 500) judge(link, false);
      }
      const next = old ? (c.bad = true, mayAsk() && askLink) : (c && !triedOld && (() => {
        note('film link failed, going on with the previous address: ' + (e ? why(e) : 'status ' + res.statusCode));
        go(c.u, true, 0);
      }));
      if (!next) return cb(e, res);
      if (res) res.resume();
      next();
    };
    state.req = request(target, method, headers, (e, res) => {
      if (answered) return; answered = true;
      if (e) { if (!state.closed) refused(why(e)); return old ? cb(e) : failed(e); }
      const s = res.statusCode;
      if (s >= 300 && s < 400 && res.headers.location) {
        res.resume();
        if (hops >= 6) return cb(new Error('too many redirects'));
        const to = follow(target, res.headers.location), bad = new Error('invalid request');
        return to ? go(to, old, hops + 1) : old ? cb(bad) : failed(bad);
      }
      if (s >= 400 && s !== 416) return explain(res, (copy, body) => {
        if (!state.closed) refused('status ' + s + ': ' + excerpt(body, name));
        failed(null, copy);
      });
      if (s < 300) {
        if (old) { c.bad = false; c.u = target; }
        else {
          judge(link, true);
          if (finals.size > 200) finals.delete(finals.keys().next().value);
          if (c) note('film address renewed');
          finals.set(link, { u: target, bad: false, fails: 0, asked: 0 });
        }
      }
      cb(null, res);
    }, state.agents);
  };
  const askLink = () => { if (c) c.asked = Date.now(); go(link, false, 0); };
  if (!c || (c.bad && mayAsk())) askLink(); else go(c.u, true, 0);
}

// Neither link nor address work any more: ask the add-ons for the list again and look for the same file (same name and
// same size), on another server too. If found, it replaces the broken one without stopping the film.
const rescues = new Map(), RESCUE_MS = 30000;
function rescue(item, total) {
  const old = rescues.get(item.u);
  if (old && Date.now() - old.t < RESCUE_MS) return old.p;
  if (!item.r || !item.n) return Promise.resolve(false);
  const size = total || item.z || 0, bad = hostOf(item.u), mine = JSON.stringify(item.h || {});
  const p = upstream(item.r).then(all => {
    const same = all.filter(st => {
      const b = (st && st.behaviorHints) || {};
      return usable(st) && st.url !== item.u && b.filename === item.n && (!size || !b.videoSize || b.videoSize === size) && JSON.stringify(headersOf(st)) === mine;
    });
    const list = same.filter(st => hostOf(st.url) !== bad).concat(same.filter(st => hostOf(st.url) === bad)).slice(0, 4);
    const named = all.filter(st => { const b = (st && st.behaviorHints) || {}; return b.filename === item.n && (!size || !b.videoSize || b.videoSize === size); }).length;
    log('same file: ' + all.length + ' sources listed, ' + named + ' with the same name and size, ' + same.length + ' on another link');
    const tryNext = i => i >= list.length ? false : probe(list[i].url, item.h, size, item.n).then(u => {
      if (!u) { log('copy ' + (i + 1) + ' of ' + list.length + ' on ' + serverName(list[i].url) + ' does not answer with the same file'); return tryNext(i + 1); }
      finals.set(item.u, { u, bad: false, fails: 0, asked: 0 });
      note('broken source replaced with the same file from another link');
      return true;
    });
    return tryNext(0);
  }).then(ok => { if (!ok) note('broken source: no other link for the same file'); return ok; }, () => false);
  if (rescues.size > 50) rescues.clear();
  rescues.set(item.u, { t: Date.now(), p });
  return p;
}
function probe(link, h, size, name) { // returns the final address if the file answers and has the same size
  return new Promise(ok => {
    const state = { closed: false, req: null };
    const end = v => { clearTimeout(t); state.closed = true; if (state.req) state.req.abort(); ok(v); };
    const t = setTimeout(() => { judge(link, false); end(null); }, 8000);
    openUp(link, 'GET', Object.assign({ 'User-Agent': 'Stremio', Accept: '*/*' }, h, { Range: 'bytes=0-0' }), state, (e, up) => {
      if (state.closed) { if (up) up.destroy(); return; }
      const cr = !e && up.statusCode === 206 && /\/(\d+)$/.exec(up.headers['content-range'] || '');
      if (up) up.destroy();
      end(cr && (!size || +cr[1] === size) ? finals.get(link).u : null);
    }, name);
  });
}

// A server may only have the beginning of a film: it plays, then stops after a few minutes, and it cannot jump because the
// index is at the end. A size smaller than the one given by the add-on raises the doubt, but that can also be the size of a
// whole season. The answer comes from the film: an MKV says in its first bytes how long it is.
const cuts = new Map(); // by link: { t, p, done, cut }
const checked = link => { const c = cuts.get(link); return c && Date.now() - c.t < MEMORY_MS ? c : null; };
const isCut = link => { const c = checked(link); return !!c && c.done && c.cut; };
function mkvSize(b) { // size of the whole file, 0 if it does not say
  const read = p => { // a number, and where it ends
    const n = Math.clz32(b[p]) - 23, top = 255 >> n; let v = b[p] & top, known = v !== top;
    for (let i = 1; i < n; i++) { v = v * 256 + b[p + i]; known = known || b[p + i] !== 255; }
    return n < 9 && p + n <= b.length && known ? [v, p + n] : null;
  };
  const head = b.length > 4 && b.readUInt32BE(0) === 0x1a45dfa3 && read(4), at = head ? head[0] + head[1] : b.length;
  const film = at + 4 < b.length && b.readUInt32BE(at) === 0x18538067 && read(at + 4);
  return film ? film[0] + film[1] : 0;
}
function firstBytes(item) {
  return new Promise(ok => {
    const state = { closed: false, req: null }, parts = [];
    const end = () => { if (state.closed) return; state.closed = true; clearTimeout(t); if (state.req) state.req.abort(); ok(Buffer.concat(parts)); };
    const t = setTimeout(end, 8000);
    openUp(item.u, 'GET', Object.assign({ 'User-Agent': 'Stremio', Accept: '*/*' }, item.h, { Range: 'bytes=0-255' }), state, (e, up) => {
      if (state.closed || e || up.statusCode !== 206) { if (up) up.destroy(); return end(); }
      up.on('data', d => { if (!state.closed) parts.push(d); });
      up.on('end', end); up.on('aborted', end); up.on('error', end); up.on('close', end);
    }, item.n);
  });
}
function complete(item, total) { // if the film is cut, looks for the whole one on another link
  const old = checked(item.u);
  if (old) return old.p;
  const c = { t: Date.now(), p: null, done: false, cut: false };
  c.p = firstBytes(item).then(b => {
    const whole = mkvSize(b);
    if (whole <= total) return false;
    c.cut = true;
    note('incomplete file: the source has ' + Math.round(total / 1e6) + ' of ' + Math.round(whole / 1e6) + ' MB');
    return rescue(item, whole);
  }).then(ok => { c.done = true; if (ok) cuts.delete(item.u); });
  if (cuts.size > 50) cuts.clear();
  cuts.set(item.u, c);
  return c.p;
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
    if (retries++ >= MAX_RETRY || reason === 'invalid certificate') {
      stats.errors++; note('source lost: ' + reason);
      if (!headed) { res.writeHead(502); res.end(); } else res.destroy();
      return;
    }
    stats.retries++; log('retry ' + retries + ': ' + reason);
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
        if (up.statusCode >= 500) { up.resume(); return again('status ' + up.statusCode); }
        headed = true; start = cr ? +cr[1] : 0; etag = up.headers.etag || '';
        expected = up.headers['content-length'] !== undefined ? +up.headers['content-length'] : null;
        const out = {};
        ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag'].forEach(k => { if (up.headers[k]) out[k] = up.headers[k]; });
        out['Access-Control-Allow-Origin'] = '*'; out.Connection = 'close';
        res.writeHead(up.statusCode, out);
        if (req.method === 'HEAD') { up.resume(); return res.end(); }
        buf.pipe(res);
      } else if (up.statusCode !== 206 || !cr || +cr[1] !== start + sent || (etag && up.headers.etag && up.headers.etag !== etag)) {
        up.destroy(); return again('resume refused, status ' + up.statusCode); // never mix data from another position
      }
      state.up = up;
      let over = false;
      const lost = reason => {
        if (over) return; over = true;
        if (state.up === up) state.up = null;
        if (state.closed) return;
        if (expected === null) return reason === 'end' ? buf.end() : res.destroy();
        if (sent >= expected) return buf.end();
        up.destroy(); again(reason);
      };
      up.on('data', d => {
        sent += d.length; stats.bytes += d.length;
        if (d.length && retries && sent > 0) retries = Math.max(0, retries - 0.01);
        if (!buf.write(d)) up.pause();
      });
      up.on('end', () => lost('end'));
      up.on('aborted', () => lost('cut off'));
      up.on('error', x => lost(why(x)));
      up.on('close', () => lost('closed'));
      // the idle timeout only counts when we are the ones waiting for the source
      if (up.socket) { // an error answer rebuilt by explain() has none: it is all here already
        up.socket.removeAllListeners('timeout');
        up.socket.setTimeout(IDLE, () => { if (!up.isPaused()) up.destroy(); }); // the event never reaches 'up'
      }
    }, item.n);
  }
  pull();
}

// ---- block proxy: several connections at once and a fixed buffer ----
// A single connection to the debrid service sometimes collapses for a few seconds: here the film is downloaded in blocks
// over several connections, and one that stalls is reopened. Blocks are reused, so memory use stays fixed.
// One request covers up to LONG blocks in a row: links have been seen to die after about 5000 requests, and a request for
// every block makes 14000 of them in a 59 GB film.
// Number of blocks from the text of /proc/meminfo: 24 (about 100 MB) between 1.2 and 2 GB of RAM, in proportion below and
// above, never fewer than 12 or more than 48. Only 24, on a TV with about 1.6 GB, was tried with real films.
function poolSize(meminfo) {
  const m = /^MemTotal:\s*(\d+) kB/m.exec(meminfo), gb = m ? +m[1] / 1048576 : 0;
  if (!gb) return 24;
  return Math.max(12, Math.min(48, Math.floor(24 * (gb < 1.2 ? gb / 1.2 : Math.max(1, gb / 2)))));
}
function meminfo() { try { return fs.readFileSync(process.env.STREMUX_MEMINFO || '/proc/meminfo', 'utf8'); } catch (e) { return ''; } }
const SEG = 4 * 1024 * 1024, POOL = +process.env.STREMUX_POOL || poolSize(meminfo()), CONNS = 3, LONG = Math.min(8, Math.floor(POOL / 3)), PIECE = 256 * 1024;
const SLOW_MS = 2000, SLOW_BYTES = 512 * 1024, HEAD_MS = 1500, GIVE_UP_MS = +process.env.STREMUX_GIVEUP || 60000, RAISE = 8, START_MS = Math.min(IDLE, 10000);
const pool = { free: [], used: 0 }, clients = new Set();
let requests = 0;
function take() {
  pool.used++;
  return pool.free.pop() || Buffer.allocUnsafeSlow(SEG);
}
function give(b) {
  pool.used--;
  if (pool.free.length + pool.used < POOL) pool.free.push(b);
}
setInterval(() => { if (!clients.size) pool.free = []; }, 60000).unref(); // with no film open the memory goes back to the TV

function multi(req, res, item) {
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || 'bytes=0-');
  if (req.method !== 'GET' || !range) return proxy(req, res, item);
  const base = { 'User-Agent': req.headers['user-agent'] || 'Stremio', Accept: '*/*' };
  Object.keys(item.h || {}).forEach(k => { if (!/^(host|range|connection)$/i.test(k)) base[k] = String(item.h[k]); });
  const opt = { keepAlive: true, maxSockets: CONNS + 2 };
  if (range[2] && +range[2] < +range[1]) { res.writeHead(416); return res.end(); }
  const agents = { 'http:': new http.Agent(opt), 'https:': new https.Agent(opt) };
  const segs = []; // blocks in order; the first one is being sent to the player
  let next = +range[1], end = range[2] ? +range[2] : Infinity, total = 0;
  let active = 0, conns = 1, held = 0, failSince = 0, good = 0, usual = 0, emptyAt = 0, waiting = 0, moved = 0, headed = false, closed = false, rescued = false, doubted = false;

  const id = ++requests, opened = Date.now(), inMB = n => Math.round(n / 1e6);
  let delivered = 0, lost = false;
  const trace = s => { if (s && s.held > 1000) note('one block held up the film for ' + (s.held / 1000).toFixed(1) + ' s'); };
  const drop = c => { c.closed = true; if (c.up) c.up.destroy(); if (c.req) c.req.abort(); };
  const cleanup = () => {
    if (closed) return; closed = true;
    clearInterval(watch); clients.delete(me); trace(segs[0]);
    if (headed) log('request ' + id + ' closed after ' + ((Date.now() - opened) / 1000).toFixed(1) + ' s: ' + inMB(delivered) + ' MB sent, '
      + (lost ? 'source lost' : next > end && !segs.length ? 'complete' : 'closed by the player'));
    segs.concat(Array.from(leaving)).forEach(s => { if (s.conn) drop(s.conn); clearTimeout(s.timer); if (s.buf) { give(s.buf); s.buf = null; } });
    agents['http:'].destroy(); agents['https:'].destroy();
    if (headed) stats.open--;
    clients.forEach(c => c.schedule());
  };
  const leaving = new Set(); // blocks already handed to the socket but not sent yet
  res.on('close', cleanup); res.on('finish', cleanup); res.on('error', cleanup);

  // A block belongs ('by') to the connection that has requested it, even before its turn comes; 'conn' is only set on the
  // one arriving now.
  function append() {
    const s = { from: next, len: Math.min(SEG, end - next + 1), buf: null, got: 0, sent: 0, acked: 0, tries: 0, held: 0, by: null, conn: null, timer: null };
    next += s.len; segs.push(s);
    return s;
  }
  // How many more blocks can be kept in memory: every request is guaranteed 4, and the one the player waits for always fits
  const room = () => Math.max(POOL - pool.used, 4 - held, segs.length && !segs[0].buf ? 1 : 0);
  const keep = s => { if (!s.buf) { s.buf = take(); held++; } };
  // How many blocks to request at once: at most half of what the player already has, so that even a connection three times
  // slower than the film finishes in time, and a third of the memory. With little data ready it goes back to one block.
  const span = () => Math.max(1, Math.min(LONG, Math.floor(ready() / 2 / SEG)));
  function schedule() {
    while (!closed && active < conns) {
      let i = segs.findIndex(x => !x.by && x.got < x.len), need = 0;
      if (i < 0) { if (next > end) return; append(); i = segs.length - 1; }
      const s = segs[i];
      for (let n = span(); n > 0; n--, i++) {
        const x = segs[i] || (next <= end && append());
        if (!x || x.by || (x !== s && x.got)) break;
        if (!x.buf) need++;
      }
      // Ask only for what fits in memory now. A connection left waiting keeps up to 6 MB in the network memory of the TV: its
      // network card runs out of it and loses packets.
      if (need > room()) return;
      active++;
      fetch(s);
    }
  }
  const release = c => segs.forEach(x => { if (x.by === c) x.by = null; }); // its blocks can go to another connection
  function leave(c) { // the source has given all it promised, which was less than requested: not a fault
    const s = c.s;
    if (closed || s.conn !== c) return;
    s.conn = null; drop(c); release(c); active--;
    schedule();
  }

  function retry(s, c, reason) {
    if (closed || s.conn !== c) return;
    s.conn = null; drop(c); release(c); s.by = s; // this block will be requested again here, the ones after it by anyone
    if (!headed) {
      const single = () => { if (closed) return; note('film on a single connection: ' + reason); cleanup(); proxy(req, res, item); };
      if (!s.tries++ && /^status 5|^E/.test(reason)) { s.timer = setTimeout(() => fetch(s), 400); return; } // often temporary
      if (rescued || /^status (2|416)/.test(reason)) return single(); // the single connection path also handles errors
      rescued = true;
      if (reason === 'no answer') judge(item.u, false);
      return rescue(item, 0).then(ok => { if (!closed) ok ? fetch(s) : single(); });
    }
    if (!c.got) {
      suspect(item.u);
      const f = finals.get(item.u);
      // a source that hangs or sends error pages never counts as down: after a while without data look elsewhere all the same
      if ((f && f.bad && f.linkDown) || (failSince && Date.now() - failSince > START_MS)) rescue(item, total).then(ok => {
        if (ok && !closed && s.conn && !s.conn.up) { drop(s.conn); release(s.conn); fetch(s); } // still waiting for the old source: move to the new one
      });
    }
    if (!failSince) failSince = Date.now(); // give up only after a minute without receiving anything
    if (Date.now() - failSince > GIVE_UP_MS) { stats.errors++; note('source lost: ' + reason); lost = true; return res.destroy(); }
    if (reason === 'status 429') { good = 0; if (conns > 1) conns--; } // the service does not like this many connections
    stats.retries++; s.tries++;
    const f = finals.get(item.u);
    log('block resumed: ' + reason + ' (block at ' + inMB(s.from) + ' MB' + (s === segs[0] ? ', the one the player waits for' : '') + ', attempt ' + s.tries
      + ', ' + (s.got >> 10) + ' of ' + (s.len >> 10) + ' KB, ' + ((Date.now() - c.t0) / 1000).toFixed(1) + ' s, server ' + serverName(f ? f.u : item.u) + ')');
    s.timer = setTimeout(() => fetch(s), reason === 'slow' || reason === 'holding up the film' ? 0 : Math.min(200 * s.tries, 1500));
    schedule();
  }

  function fetch(s) {
    if (closed) return;
    // s: block arriving now; got: bytes received; t and mark: last speed check; t1 and got1: start of the current block
    const c = { closed: false, req: null, up: null, agents, s, got: 0, t: Date.now(), t0: Date.now(), mark: 0, t1: Date.now(), got1: 0, slow: 0 };
    s.conn = s.by = c; keep(s);
    let last = s;
    if (headed) for (let i = segs.indexOf(s) + 1, n = span(); n > 1; i++, n--) {
      const x = segs[i] || (next <= end && append());
      if (!x || x.by || x.got || (!x.buf && room() < 1)) break;
      x.by = c; keep(x); last = x;
    }
    const h = Object.assign({}, base, { Range: 'bytes=' + (s.from + s.got) + '-' + (last.from + last.len - 1) });
    openUp(item.u, 'GET', h, c, (e, up) => {
      if (closed || s.conn !== c) { if (up) up.destroy(); return; }
      if (e) return retry(s, c, why(e));
      c.up = up;
      const cr = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(up.headers['content-range'] || '');
      if (up.statusCode !== 206 || !cr || +cr[1] !== s.from + s.got) return retry(s, c, 'status ' + up.statusCode);
      if (!headed && +cr[3] < item.z && !doubted && !(checked(item.u) || {}).done) {
        doubted = true; s.conn = null; drop(c); release(c); s.by = s; // the player waits: it must get the size of the whole film
        return complete(item, +cr[3]).then(() => fetch(s));
      }
      if (!headed) {
        total = +cr[3]; end = Math.min(end, total - 1);
        s.len = Math.min(s.len, +cr[2] - s.from + 1); next = s.from + s.len;
        headed = true; stats.open++; stats.total++;
        const out = { 'Content-Length': end - s.from + 1, 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*', Connection: 'close' };
        ['content-type', 'last-modified', 'etag'].forEach(k => { if (up.headers[k]) out[k] = up.headers[k]; });
        if (req.headers.range) out['Content-Range'] = 'bytes ' + s.from + '-' + end + '/' + total;
        res.writeHead(req.headers.range ? 206 : 200, out);
        log('request ' + id + ': from ' + inMB(s.from) + ' MB of ' + inMB(total) + ' MB');
        conns = CONNS; schedule(); calibrate();
      } else if (+cr[3] !== total) return retry(s, c, 'file changed');
      up.on('data', d => {
        while (d.length && !closed && c.s.conn === c) {
          const s = c.s, n = Math.min(d.length, s.len - s.got);
          d.copy(s.buf, s.got, 0, n); d = d.slice(n);
          s.got += n; c.got += n; stats.bytes += n; failSince = 0;
          if (s.got < s.len) break;
          healthy(item.u);
          const speed = (c.got - c.got1) / Math.max(1, Date.now() - c.t1);
          usual = usual ? usual * 0.8 + speed * 0.2 : speed;
          if (++good >= RAISE && conns < CONNS) { good = 0; conns++; }
          s.conn = null;
          const x = segs[segs.indexOf(s) + 1];
          if (!x || x.by !== c) { // that was the last one
            active--;
            if (+cr[2] >= s.from + s.len) drop(c); // the server sends more than requested
            schedule();
            break;
          }
          c.s = x; x.conn = c; c.t1 = Date.now(); c.got1 = c.got;
        }
        pump();
      });
      const cut = () => c.s.from + c.s.got > +cr[2] ? leave(c) : retry(c.s, c, 'cut off');
      up.on('end', cut); up.on('aborted', cut); up.on('close', cut); up.on('error', cut);
    }, item.n);
  }

  function pump() {
    while (!closed && segs.length && waiting < 4 * PIECE) {
      const s = segs[0], n = Math.min(s.got - s.sent, PIECE);
      if (n <= 0) { if (!waiting && !emptyAt) emptyAt = Date.now(); return; }
      if (emptyAt) { // leave a trace of when the player had to wait
        const ms = Date.now() - emptyAt; emptyAt = 0;
        if (s.from + s.sent > +range[1] && ms > 1000) note('buffer empty for ' + (ms / 1000).toFixed(1) + ' s');
      }
      const last = s.sent + n >= s.len;
      const piece = s.buf.slice(s.sent, s.sent + n);
      s.sent += n; waiting += n; moved = Date.now();
      if (last) { segs.shift(); leaving.add(s); trace(s); }
      res.write(piece, err => {
        if (err || closed) return; // cleanup() takes care of closing
        waiting -= n; s.acked += n; stats.out += n; delivered += n;
        if (s.acked >= s.len) { leaving.delete(s); give(s.buf); s.buf = null; held--; clients.forEach(x => x.schedule()); }
        // end only once the data is sent: Node 8 emits 'finish' at once and the blocks would be reused too early
        if (!segs.length && !leaving.size && next > end) return res.end();
        pump();
      });
    }
  }

  // Current speed of a connection, in bytes per millisecond; undefined if it is too early to tell
  const rate = (c, now) => now - c.t > 500 ? (c.got - c.mark) / (now - c.t) : c.rate;
  // The player is waiting for the first block while at least a whole block is already downloaded behind it
  const heldUp = () => segs.length > 1 && segs[0].got === segs[0].sent && waiting < PIECE && segs.reduce((n, s) => n + s.got - s.sent, 0) >= SEG;
  let ticked = Date.now();
  const watch = setInterval(() => { // reopens connections that stalled or are much slower than the others
    const now = Date.now(), min = SLOW_BYTES / SLOW_MS, held = headed && heldUp();
    if (held) segs[0].held += now - ticked;
    ticked = now;
    if (emptyAt && headed && now - emptyAt > 1000) diagnose('buffer empty');
    segs.forEach(s => {
      const c = s.conn;
      if (!c) return;
      if (!headed) { if (now - c.t > START_MS) retry(s, c, 'no answer'); return; } // at the start the link may be slow
      // A block that holds up the film gets little patience, however many times it has been reopened already. Only once the
      // source has answered: a slow answer is left to the rule below, which waits longer every time.
      if (s === segs[0] && held && c.up) {
        if (!c.since) { c.since = now; c.from = c.got; }
        else if (now - c.since >= HEAD_MS) {
          if ((c.got - c.from) / (now - c.since) <= usual / 2) return retry(s, c, 'holding up the film');
          c.since = now; c.from = c.got;
        }
      } else c.since = 0;
      // if all of them slow down together the problem is upstream: reopening them at once would only waste time
      const others = segs.filter(x => x !== s && x.conn && rate(x.conn, now) !== undefined).map(x => rate(x.conn, now));
      const allSlow = others.length > 0 && others.every(v => v < min);
      // the block the player is waiting for cannot be much slower than the others: reopen it earlier
      if (!allSlow && s === segs[0] && s.tries < 4 && now - c.t1 > 1500 && (c.got - c.got1) / (now - c.t1) < usual / 4) return retry(s, c, 'slow');
      if (now - c.t < SLOW_MS * Math.min(1 + s.tries, 5)) return;
      c.rate = (c.got - c.mark) / (now - c.t); c.t = now; c.mark = c.got;
      if (c.rate >= min) { c.slow = 0; return; }
      if (allSlow) diagnose('slowdown');
      if (!allSlow || ++c.slow >= 3) retry(s, c, 'slow');
    });
  }, 250);
  const ready = () => { // what the player can get right now: the blocks in a row, up to the first incomplete one
    let n = waiting;
    for (const s of segs) { n += s.got - s.sent; if (s.got < s.len) break; }
    return n;
  };
  const me = { schedule, ready,
    info: () => headed ? { total, pos: segs.length ? segs[0].from + segs[0].sent : next, moved, link: item.u } : null };
  clients.add(me);
  schedule();
}

// ---- status and diagnosis ----
// When the film slows down, check whether the router and the Internet answer, to tell where the problem is.
let routerSeen = false, lastDiagnosis = 0;
const NET = (process.env.STREMUX_NET || '1.1.1.1:443').split(':');
function router() { // router address from the routing table; with two networks, the preferred one
  if (process.env.STREMUX_GW) return process.env.STREMUX_GW;
  try {
    const l = fs.readFileSync('/proc/net/route', 'utf8').split('\n').map(x => x.split('\t')).filter(x => x[1] === '00000000' && x[2] !== '00000000');
    l.sort((a, b) => a[6] - b[6]);
    return l.length ? l[0][2].match(/../g).reverse().map(x => parseInt(x, 16)).join('.') : null;
  } catch (e) { return null; }
}
function reach(host, port) { // milliseconds, or null if there is no answer; a refusal is an answer too
  return new Promise(ok => {
    const t0 = Date.now(), k = require('net').connect(port, host), end = v => { k.destroy(); ok(v); };
    k.setTimeout(1500, () => end(null));
    k.on('connect', () => end(Date.now() - t0));
    k.on('error', e => end(e.code === 'ECONNREFUSED' ? Date.now() - t0 : null));
  });
}
function reachRouter() {
  const g = router();
  return g ? Promise.all([53, 80].map(p => reach(g, p))).then(l => { const v = l.filter(x => x !== null); return v.length ? Math.min.apply(0, v) : null; }) : Promise.resolve(null);
}
function calibrate() { if (!routerSeen) reachRouter().then(v => { if (v !== null) routerSeen = true; }); } // some routers never answer
function diagnose(what) {
  if (Date.now() - lastDiagnosis < 30000) return;
  lastDiagnosis = Date.now();
  // when the TV is very busy an answer can get lost: try again before blaming the home network
  const twice = f => f().then(v => v !== null ? v : new Promise(ok => setTimeout(ok, 1000)).then(f));
  Promise.all([twice(reachRouter), twice(() => reach(NET[0], +NET[1]))]).then(v => note(what + ': ' + (
    routerSeen && v[0] === null ? 'the router does not answer, problem in the home network'
      : v[1] === null ? 'the Internet does not answer, problem on the line'
        : v[1] > 400 ? 'the Internet line is very slow to answer'
          : 'the line answers well, the source is slow')));
}
// The current film and its history, for the status page. One sample every 2 seconds, 10 minutes at most:
// [time, buffer MB, download Mbps, film Mbps]. All in memory: it starts over with another film.
const TICK_MS = 2000, SAMPLES = 300, MB = 1e6, NOTE_MS = 10000;
const now = { t: Date.now(), bytes: 0, out: 0, down: 0, play: 0, ready: 0 };
let film = null, series = [], filmCount = 0, noted = 0;
function sample() {
  const t = Date.now(), ms = Math.max(1, t - now.t), mbps = n => n * 8 / 1000 / ms;
  const smooth = (old, v, k) => old < 1 ? v : old * k + v * (1 - k); // moving average, starting from the first real value
  now.down = smooth(now.down, mbps(stats.bytes - now.bytes), 0.5);
  now.play = smooth(now.play, mbps(stats.out - now.out), 0.8);
  // the player also opens short requests, for the file index: the one that moved last counts
  let main = null;
  clients.forEach(c => { const i = c.info(); if (i && (!main || i.moved > main.i.moved)) main = { c, i }; });
  now.ready = main ? main.c.ready() : 0;
  if (main) {
    if (!film || film.total !== main.i.total) {
      film = { total: main.i.total, bytes0: now.bytes, retries0: stats.retries, peak: 0, low: null, full: false }; series = []; filmCount++; noted = 0;
    }
    film.link = main.i.link; film.pos = main.i.pos; film.bytes = stats.bytes - film.bytes0; film.retries = stats.retries - film.retries0;
    film.peak = Math.max(film.peak, now.down);
    if (isFull()) film.full = true;
    if (film.full) film.low = film.low === null ? now.ready : Math.min(film.low, now.ready); // the initial filling does not count
    series.push([t, Math.round(now.ready / MB), Math.round(now.down), Math.round(now.play)]);
    if (t - noted >= NOTE_MS) { // the page only keeps 10 minutes: the log keeps the whole film
      noted = t;
      log('film at ' + Math.round(film.pos / MB) + ' of ' + Math.round(film.total / MB) + ' MB: buffer ' + Math.round(now.ready / MB) + ' MB, download '
        + Math.round(now.down) + ' Mbps, player ' + Math.round(now.play) + ' Mbps, reopened ' + film.retries + ', requests to this link ' + requestsTo(film.link));
    }
    if (series.length > SAMPLES) series.shift();
  }
  now.t = t; now.bytes = stats.bytes; now.out = stats.out;
}
setInterval(sample, TICK_MS).unref();
function isFull() { return now.ready > (POOL - LONG - 3) * SEG; } // it is topped up LONG blocks at a time
function status(query) { // the page only asks for the samples it does not have yet
  const mb = n => Math.round(n / MB), since = +query.film === filmCount ? +query.since || 0 : 0;
  return {
    playing: stats.open > 0, now: Date.now(), number: filmCount, download_mbps: Math.round(now.down), film_mbps: Math.round(now.play),
    buffer_mb: mb(now.ready), buffer_max_mb: mb(POOL * SEG), buffer_s: now.play > 1 ? Math.round(now.ready * 8 / 1e6 / now.play) : null,
    full: isFull(), reopened: stats.retries, version: VERSION, events,
    film: film && {
      total_mb: mb(film.total), position_mb: mb(film.pos), downloaded_mb: mb(film.bytes), peak_mbps: Math.round(film.peak),
      lowest_buffer_mb: film.low === null ? null : mb(film.low), reopened: film.retries, requests: requestsTo(film.link)
    },
    samples: series.filter(x => x[0] > since)
  };
}

// ---- settings page ----
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const PAGE = fs.readFileSync(path.join(__dirname, 'page.html'), 'utf8');
function page(msg, local) { // local: opened on the TV or through an SSH tunnel, so by someone who already controls the TV
  const p = (cls, text) => '<p class="' + cls + '">' + text + '</p>';
  const v = {
    NAME, VERSION, OPEN: msg || !conf.addons.length ? ' open' : '',
    MESSAGE: msg ? '<p class="c x" role="status">' + esc(msg) + '</p>' : '',
    ADDONS: conf.addons.length ? 'Add-ons in use: <b>' + conf.addons.map(a => esc(a.name)).join(', ') + '</b>' : 'No add-on set up yet.',
    STREMIO: local && conf.addons.length ? '<a class="a" target="_blank" rel="noreferrer" href="https://web.stremio.com/#/addons?addon='
      + encodeURIComponent('http://127.0.0.1:' + PORT + '/manifest.json') + '">Add to Stremio</a>' : '',
    CODE: local ? p('p', 'Code for changing these settings from another device: <b>' + conf.code + '</b>')
      : '<label for="k">Access code</label><input id="k" name="k" inputmode="numeric" autocomplete="off" maxlength="12" required>'
        + p('p', 'The installer shows it at the end. To see it again, run the installer once more.')
  };
  return PAGE.replace(/\{\{([A-Z]+)\}\}/g, (x, k) => v[k]);
}

let wrong = 0, lockedUntil = 0;
function refuse(code) { // the reason for refusing a change from the home network, or null; five wrong codes lock it for 5 minutes
  if (Date.now() < lockedUntil) return 'Too many wrong codes: try again in 5 minutes.';
  if (sign('code' + String(code).trim()) === sign('code' + conf.code)) { wrong = 0; return null; }
  log('wrong access code');
  if (++wrong >= 5) { wrong = 0; lockedUntil = Date.now() + 5 * 60 * 1000; }
  return 'Wrong access code: nothing has changed.';
}

function addonAddress(u) { // also from the page Stremio opens to install an add-on (...?addon=<address>)
  const m = /[?&]addon=([^&]+)/.exec(u);
  if (m) try { u = decodeURIComponent(m[1]); } catch (e) {}
  return u.replace(/^stremio:\/\//i, 'https://');
}
function configure(body, local) {
  const form = require('querystring').parse(body), no = local ? null : refuse(form.k);
  if (no) return Promise.resolve(no);
  const list = [].concat(form.u || '').join('\n').split(/\s+/).filter(Boolean).slice(0, 5).map(addonAddress);
  if (!list.length) return Promise.resolve('No address entered: nothing has changed.');
  if (list.some(u => !(TEST ? /^https?:\/\/\S+\/manifest\.json$/i : /^https:\/\/\S+\/manifest\.json$/i).test(u)))
    return Promise.resolve('Invalid address: it must start with https:// and end with manifest.json.');
  return Promise.all(list.map(u => getJson(u).then(m => {
    const r = (m.resources || []).map(x => typeof x === 'string' ? { name: x } : x).filter(x => x.name === 'stream')[0];
    if (!r) throw new Error('an add-on has no video sources');
    return { base: u.replace(/\/manifest\.json$/i, ''), name: String(m.name || 'add-on').slice(0, 60), types: r.types || m.types, idPrefixes: r.idPrefixes || m.idPrefixes };
  }))).then(a => { conf.addons = a; save(); log('settings saved: ' + a.length); return 'Settings saved.'; })
    .catch(e => 'Not saved: ' + why(e) + '.');
}

function handle(req, res) {
  const p = url.parse(req.url).pathname, from = (req.socket.remoteAddress || '').replace('::ffff:', '');
  const host = (req.headers.host || '').replace(/:\d+$/, '');
  const local = from === '127.0.0.1' || from === '::1';
  const send = (code, type, body) => { res.writeHead(code, { 'Content-Type': type + '; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }); res.end(body); };
  const html = (code, m) => { res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' }); res.end(page(m, local)); };
  if (!/^(\d+\.){3}\d+$|^localhost$/.test(host)) return send(403, 'text/plain', 'Access denied');
  if (p === '/' && req.method === 'GET') return html(200);
  if (p === '/status') { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify(status(url.parse(req.url, true).query))); }
  if (p === '/config' && req.method === 'POST') {
    if (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host) return send(403, 'text/plain', 'Access denied');
    let b = ''; req.setEncoding('utf8');
    req.on('data', d => { b += d; if (b.length > 65536) req.destroy(); });
    return req.on('end', () => Promise.resolve(b).then(x => configure(x, local)).then(m => html(200, m)).catch(() => html(500, 'Not saved: internal error.')));
  }
  if (!local) return send(403, 'text/plain', 'Only the TV itself can use this');
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' }); return res.end(); }
  if (p === '/manifest.json') return send(200, 'application/json', JSON.stringify(manifest()));
  if (p === '/stats') return send(200, 'application/json', JSON.stringify(Object.assign({ rss_mb: Math.round(process.memoryUsage().rss / 1048576), buffer_mb: pool.used * 4 }, stats)));
  let m = /^\/stream\/(.+\.json)$/.exec(p);
  if (m) return streams(m[1]).then(d => send(200, 'application/json', JSON.stringify(d)));
  m = /^\/p\/([0-9a-f]{32})\/([\w-]+)\//.exec(p);
  if (m && /^(GET|HEAD)$/.test(req.method)) {
    if (!crypto.timingSafeEqual(Buffer.from(m[1]), Buffer.from(sign(m[2])))) return send(403, 'text/plain', 'Invalid signature');
    return multi(req, res, JSON.parse(Buffer.from(m[2], 'base64').toString()));
  }
  send(404, 'text/plain', 'Not found');
}
const server = http.createServer((req, res) => {
  try { handle(req, res); } catch (e) {
    stats.errors++; log('invalid request');
    if (!res.headersSent) res.writeHead(400);
    res.end();
  }
});
process.on('uncaughtException', e => { // start.sh restarts it; no message, it can contain addresses
  log('closed by an error: ' + (e.code || e.name) + ' ' + String(e.stack).split('\n').filter(x => /^\s+at /.test(x)).slice(0, 3).map(x => (/[\w-]+\.js:\d+/.exec(x) || [''])[0]).join(' '));
  process.exit(1);
});
server.timeout = 0; // a long pause must not close the connection
server.listen(PORT, '0.0.0.0', () => {
  if (process.getuid && process.getuid() === 0) { process.setgroups([]); process.setgid(99); process.setuid(99); } // no privileges from here on
  log('listening on port ' + PORT);
});
