/* ============================================================
   Daybook — a private habit journal
   Vanilla JS. All data lives in localStorage on this device.
   ============================================================ */
(function () {
'use strict';

/* ---------- 1. tiny helpers ---------- */
const $  = (s, r) => (r || document).querySelector(s);
const esc = s => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const use = (id, cls) => `<svg class="${cls || ''}" aria-hidden="true"><use href="#${id}"/></svg>`;

/* ---------- 2. dates (all local, no UTC drift) ---------- */
const DAY_MS = 86400000;
function key(d) {
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}
function fromKey(k) {
  const [y, m, d] = k.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function today() { return key(new Date()); }
function addDays(k, n) {
  const d = fromKey(k); d.setDate(d.getDate() + n); return key(d);
}
function dow(k) { return fromKey(k).getDay(); }            // 0 Sun .. 6 Sat
function daysBetween(a, b) {                                // b - a, whole days
  return Math.round((fromKey(b) - fromKey(a)) / DAY_MS);
}
const MONTHS = ['january','february','march','april','may','june',
                'july','august','september','october','november','december'];
const WEEKDAYS = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
const DOW_INITIAL = ['s','m','t','w','t','f','s'];

/* week starts on the chosen day; returns array of 7 date keys */
function weekOf(k, weekStart) {
  const diff = (dow(k) - weekStart + 7) % 7;
  const start = addDays(k, -diff);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}
function orderedDows(weekStart) {
  return Array.from({ length: 7 }, (_, i) => (weekStart + i) % 7);
}

/* ---------- 3. state ---------- */
/* Three layers, so one failure is never the end of the record:
     1. localStorage  — written synchronously on every change
     2. IndexedDB     — a mirror of the same state, in a separate store
     3. snapshots     — the last state of each of the past 14 days,
                        plus a copy taken before any restore
     4. recovery code — optional: an encrypted copy kept online, which only
                        the code can open, for when the phone itself is gone
   Only "Erase everything" clears them all. */
const STORE = 'daybook.v1';
const RESCUE = 'daybook.rescue';
const DEFAULTS = () => ({
  v: 1,
  settings: { theme: 'ink', weekStart: 1 },
  habits: [],
  log: {},        // habitId -> { 'YYYY-MM-DD': 1 }
  mended: {},     // habitId -> { 'YYYY-MM-DD': 1 }
  journal: {},    // 'YYYY-MM-DD' -> { note, goals:[{id,text,done}] }
  created: today()
});
let S = DEFAULTS();
let lastWritten = null;      // the exact JSON last known to be in localStorage
let loadFailed = false;      // a save existed but could not be read
let persisted = null;        // has the browser promised not to evict us

const hasData = s => !!s && ((s.habits && s.habits.length > 0) ||
  Object.keys(s.journal || {}).some(k => {
    const j = s.journal[k] || {};
    return (j.note || '').trim() || (j.goals || []).length;
  }));
const countMarks = s => Object.keys(s.log || {}).reduce((n, id) => n + Object.keys(s.log[id] || {}).length, 0);

function load() {
  let raw = null;
  try { raw = localStorage.getItem(STORE); } catch (e) { loadFailed = true; return false; }
  if (!raw) { lastWritten = null; return false; }
  try {
    const d = JSON.parse(raw);
    if (!d || typeof d !== 'object' || !Array.isArray(d.habits)) throw new Error('unexpected shape');
    S = migrate(d);
    lastWritten = raw; loadFailed = false;
    return true;
  } catch (e) {
    // never throw a damaged save away: park it where it can't be overwritten
    loadFailed = true;
    try { localStorage.setItem(RESCUE, raw); } catch (e2) {}
    console.warn('save could not be read; kept a copy for rescue', e);
    return false;
  }
}
function migrate(d) {
  const base = DEFAULTS();
  const out = Object.assign(base, d);
  out.settings = Object.assign(base.settings, d.settings || {});
  out.habits = Array.isArray(d.habits) ? d.habits : [];
  out.log = d.log || {}; out.mended = d.mended || {}; out.journal = d.journal || {};
  out.habits.forEach(h => {
    if (!h.id) h.id = uid();
    if (!h.kind) h.kind = 'build';
    if (!Array.isArray(h.days)) h.days = [0,1,2,3,4,5,6];
    if (!Array.isArray(h.resets)) h.resets = [];
    if (!h.createdAt) h.createdAt = out.created || today();
    if (!h.sched) h.sched = 'days';                 // 'days' | 'weekly'
    if (!h.perWeek) h.perWeek = 1;                  // weekly target
    if (!h.when) h.when = 'any';                    // 'any' | 'morning' | 'evening'
  });
  return out;
}

/* Synchronous on purpose: the mark is on disk before the tap has finished,
   so closing the app a moment later cannot lose it. */
let saveTimer = null;
function save(opts) {
  clearTimeout(saveTimer); saveTimer = null;
  S.savedAt = opts && opts.stamp ? opts.stamp : Date.now();
  const json = JSON.stringify(S);
  try {
    localStorage.setItem(STORE, json);
    lastWritten = json; loadFailed = false;
  } catch (e) {
    toast('Could not save here — keeping a second copy instead');
  }
  vault.mirror(json);
  if (hasData(S)) askToPersist();
  if (!(opts && opts.quiet)) cloud.changed();
}
/* typing only: coalesce keystrokes, but never hold them longer than this */
function saveSoon() { if (!saveTimer) saveTimer = setTimeout(save, 250); }
function flush() { if (saveTimer) save(); vault.flush(); }

/* ask the browser to exempt this site from storage eviction */
function askToPersist() {
  if (persisted !== null || !navigator.storage || !navigator.storage.persist) return;
  persisted = false;
  navigator.storage.persisted()
    .then(p => p || navigator.storage.persist())
    .then(p => { persisted = !!p; })
    .catch(() => {});
}

/* ---------- 3b. the vault: IndexedDB mirror + snapshots ---------- */
const vault = (() => {
  const KEEP_DAYS = 14, KEEP_BEFORE = 5;
  let dbp = null, q = Promise.resolve(), timer = null, pending = null;
  const api = { ok: true };

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((res, rej) => {
      try {
        const rq = indexedDB.open('daybook', 1);
        rq.onupgradeneeded = () => {
          const db = rq.result;
          if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
          if (!db.objectStoreNames.contains('snaps')) db.createObjectStore('snaps');
        };
        rq.onsuccess = () => res(rq.result);
        rq.onerror = () => rej(rq.error);
        rq.onblocked = () => rej(new Error('blocked'));
      } catch (e) { rej(e); }
    });
    dbp.catch(() => { dbp = null; api.ok = false; });
    return dbp;
  }
  /* run fn inside one transaction; resolves with whatever fn's request yields */
  function tx(stores, mode, fn) {
    return open().then(db => new Promise((res, rej) => {
      const t = db.transaction(stores, mode);
      let rq;
      try { rq = fn(t); } catch (e) { rej(e); return; }
      t.oncomplete = () => res(rq && 'result' in rq ? rq.result : undefined);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error || new Error('aborted'));
    }));
  }
  /* everything goes through one queue so a wipe can't race a write */
  function enqueue(job) {
    q = q.then(job).catch(e => { api.ok = false; console.warn('vault', e); });
    return q;
  }
  function meta(json, label) {
    let s = null; try { s = JSON.parse(json); } catch (e) {}
    return { json, savedAt: Date.now(), label: label || null,
             habits: s && s.habits ? s.habits.length : 0, marks: s ? countMarks(s) : 0,
             data: hasData(s) };
  }
  function writeNow(json) {
    const rec = meta(json);
    return tx(['kv', 'snaps'], 'readwrite', t => {
      t.objectStore('kv').put(rec, 'state');
      // an empty page never replaces a day's snapshot — that is the safety net
      if (rec.data) t.objectStore('snaps').put(rec, today());
    }).then(prune);
  }
  function prune() {
    return tx('snaps', 'readwrite', t => {
      const st = t.objectStore('snaps');
      const rq = st.getAllKeys();
      rq.onsuccess = () => {
        const keys = rq.result.map(String);
        const days = keys.filter(k => /^\d{4}-\d\d-\d\d$/.test(k)).sort();
        const before = keys.filter(k => k.startsWith('before-')).sort();
        days.slice(0, Math.max(0, days.length - KEEP_DAYS)).forEach(k => st.delete(k));
        before.slice(0, Math.max(0, before.length - KEEP_BEFORE)).forEach(k => st.delete(k));
      };
    });
  }

  api.mirror = json => {
    pending = json;
    clearTimeout(timer);
    timer = setTimeout(api.flush, 300);
  };
  api.flush = () => {
    clearTimeout(timer); timer = null;
    if (pending === null) return q;
    const json = pending; pending = null;
    return enqueue(() => writeNow(json));
  };
  api.read = () => enqueue(() => tx('kv', 'readonly', t => t.objectStore('kv').get('state')));
  /* keep a copy of what is about to be replaced */
  api.keep = (json, label) => enqueue(() =>
    tx('snaps', 'readwrite', t => { t.objectStore('snaps').put(meta(json, label), 'before-' + Date.now()); }).then(prune));
  api.list = () => enqueue(() => tx('snaps', 'readonly', t => {
    const st = t.objectStore('snaps'), out = [];
    const rq = st.openCursor();
    rq.onsuccess = () => {
      const c = rq.result;
      if (c) { out.push(Object.assign({ key: String(c.key) }, c.value, { json: undefined })); c.continue(); }
    };
    return { result: out };
  })).then(list => (list || []).sort((a, b) => b.savedAt - a.savedAt));
  api.get = key => enqueue(() => tx('snaps', 'readonly', t => t.objectStore('snaps').get(key)));
  api.wipe = () => {
    pending = null; clearTimeout(timer); timer = null;
    return enqueue(() => tx(['kv', 'snaps'], 'readwrite', t => {
      t.objectStore('kv').clear(); t.objectStore('snaps').clear();
    }));
  };
  /* small named values kept beside the mirror (the recovery key) */
  api.put = (name, value) => enqueue(() => tx('kv', 'readwrite', t => { t.objectStore('kv').put(value, name); }));
  api.take = name => enqueue(() => tx('kv', 'readonly', t => t.objectStore('kv').get(name)));
  api.drop = name => enqueue(() => tx('kv', 'readwrite', t => { t.objectStore('kv').delete(name); }));
  api.idle = () => q;
  return api;
})();

/* ---------- 3c. the recovery code: a locked copy off the phone ---------- */
/* A code such as K7QM-2HXD-9RFT is made on this device and never leaves it.
   From it come three things: where the copy lives, the key that lets us
   write there, and the key that locks the book. The book is locked before it
   is sent, so the online store holds nothing anyone else can read — and with
   the code, any phone can fetch the copy and open it again. */
const APP_VERSION = 5;                               // keep in step with VERSION in sw.js
const VAULT_URL = 'https://daybook-vault.netlify.app/book/';
const KEYRING = 'daybook.key';
const CODE_LETTERS = '23456789ABCDEFGHJKMNPQRSTVWXYZ';   // nothing that reads two ways: no 0/O, 1/I/L, U
const CODE_LEN = 12;

const cloud = (() => {
  const api = {};
  const can = !!(window.crypto && crypto.subtle && crypto.getRandomValues && window.fetch && window.TextEncoder);
  let K = null;                 // { code, id, auth, key, pushed, seen, at }
  let aes = null;               // the imported encryption key for K
  let timer = null, running = null, again = false;
  let state = 'off';            // off | saved | saving | waiting | error
  let fails = 0, loaded = false, started = false, lastCheck = 0;

  /* --- bytes --- */
  const enc = new TextEncoder(), dec = new TextDecoder();
  const b64 = bytes => { let t = ''; for (let i = 0; i < bytes.length; i++) t += String.fromCharCode(bytes[i]); return btoa(t); };
  const unb64 = text => { const t = atob(text); const out = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) out[i] = t.charCodeAt(i); return out; };
  const b64url = bytes => b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const hex = bytes => Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
  async function pipe(bytes, stream) {
    const w = stream.writable.getWriter();
    w.write(bytes); w.close();
    return new Uint8Array(await new Response(stream.readable).arrayBuffer());
  }

  /* --- the code --- */
  function newCode() {
    // rejection sampling so every letter is equally likely
    const out = [], limit = 256 - (256 % CODE_LETTERS.length);
    while (out.length < CODE_LEN) {
      const buf = crypto.getRandomValues(new Uint8Array(32));
      for (let i = 0; i < buf.length && out.length < CODE_LEN; i++) {
        if (buf[i] < limit) out.push(CODE_LETTERS[buf[i] % CODE_LETTERS.length]);
      }
    }
    return out.join('');
  }
  api.clean = text => String(text || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  api.valid = text => {
    const c = api.clean(text);
    return c.length === CODE_LEN && Array.from(c).every(ch => CODE_LETTERS.includes(ch));
  };
  api.pretty = code => String(code || '').replace(/(.{4})(?=.)/g, '$1-');

  /* slow on purpose: guessing codes has to cost real time per guess */
  async function derive(code) {
    const base = await crypto.subtle.importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveBits']);
    const bits = new Uint8Array(await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('daybook.vault.v1'), iterations: 200000 }, base, 640));
    return { code, id: hex(bits.subarray(0, 16)), auth: b64url(bits.subarray(16, 48)), key: b64(bits.subarray(48, 80)) };
  }
  async function lockKey() {
    if (!aes) aes = await crypto.subtle.importKey('raw', unb64(K.key), 'AES-GCM', false, ['encrypt', 'decrypt']);
    return aes;
  }

  /* --- locking and unlocking a book: [1][flags][12-byte iv][ciphertext] --- */
  async function pack(json, key) {
    let body = enc.encode(json), flags = 0;
    if (window.CompressionStream && window.DecompressionStream) {
      try { body = await pipe(body, new CompressionStream('gzip')); flags = 1; } catch (e) { body = enc.encode(json); flags = 0; }
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, body));
    const out = new Uint8Array(14 + sealed.length);
    out[0] = 1; out[1] = flags; out.set(iv, 2); out.set(sealed, 14);
    return out;
  }
  async function unpack(bytes, key) {
    if (bytes.length < 30 || bytes[0] !== 1) throw new Error('unknown format');
    let body = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(2, 14) }, key, bytes.subarray(14)));
    if (bytes[1] & 1) {
      if (!window.DecompressionStream) throw new Error('this browser is too old to open the copy');
      body = await pipe(body, new DecompressionStream('gzip'));
    }
    const data = JSON.parse(dec.decode(body));
    if (!data || typeof data !== 'object' || !Array.isArray(data.habits)) throw new Error('not a Daybook book');
    return data;
  }

  /* --- talking to the store --- */
  function call(keys, method, opts) {
    opts = opts || {};
    const headers = Object.assign({ 'x-daybook-key': keys.auth }, opts.headers || {});
    const ctl = window.AbortController ? new AbortController() : null;
    const to = ctl ? setTimeout(() => ctl.abort(), opts.timeout || 20000) : null;
    return fetch(VAULT_URL + keys.id + (opts.query || ''), {
      method, headers, body: opts.body, cache: 'no-store', keepalive: !!opts.keepalive,
      signal: ctl ? ctl.signal : undefined
    }).finally(() => clearTimeout(to));
  }
  async function fetchBook(keys, key) {
    const r = await call(keys, 'GET');
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('store said ' + r.status);
    const t = Number(r.headers.get('x-daybook-saved')) || 0;
    const data = await unpack(new Uint8Array(await r.arrayBuffer()), key);
    return { data, t: t || data.savedAt || 0 };
  }

  /* --- remembering the key on this device (both stores, like the book) --- */
  function remember() {
    const json = JSON.stringify(K);
    try { localStorage.setItem(KEYRING, json); } catch (e) {}
    vault.put('key', json);
  }
  function forget() {
    K = null; aes = null; state = 'off'; fails = 0;
    clearTimeout(timer); timer = null;
    try { localStorage.removeItem(KEYRING); } catch (e) {}
    vault.drop('key');
  }
  async function recall() {
    if (loaded) return;
    loaded = true;
    let raw = null;
    try { raw = localStorage.getItem(KEYRING); } catch (e) {}
    if (!raw) { try { raw = await vault.take('key'); } catch (e) {} }
    if (!raw) return;
    try {
      const k = JSON.parse(raw);
      if (k && k.code && k.id && k.auth && k.key) { K = k; state = 'saved'; try { localStorage.setItem(KEYRING, raw); } catch (e) {} }
    } catch (e) {}
  }

  function setState(next) {
    if (state === next) return;
    state = next;
    paintStatus();
  }
  const dirty = () => !!K && (S.savedAt || 0) !== (K.pushed || 0);

  /* --- one round: look at what the store has, then send, take, or leave --- */
  async function round(leaving) {
    if (!K) return 'off';
    if (navigator.onLine === false) { setState('waiting'); return 'wait'; }
    if (saveTimer) save();                                   // typing still waiting to be written counts as ours
    setState('saving');
    const key = await lockKey();

    const m = await call(K, 'GET', { query: '?meta=1', keepalive: leaving });
    if (m.status !== 404 && !m.ok) throw new Error('store said ' + m.status);
    const remoteT = m.status === 404 ? null : Number((await m.json()).t) || 0;
    lastCheck = Date.now();
    // a blank page that has never been written to has nothing to say: the stored copy wins
    const blank = !S.savedAt && !hasData(S);

    if (remoteT !== null && (blank || remoteT !== (K.seen || 0))) {
      // the copy changed somewhere else (another phone, or Safari beside the Home Screen app)
      const book = await fetchBook(K, key);
      if (book) {
        const oursChanged = !blank && (S.savedAt || 0) !== (K.pushed || 0);
        if (!oursChanged || book.t > (S.savedAt || 0)) { takeIn(book.data, book.t); return 'took'; }
        // ours is the later one: carry on and send it
      }
    } else if (remoteT !== null && !dirty()) {
      K.at = Date.now(); setState('saved'); return 'same';   // already the same
    }
    if (blank) { setState('saved'); return 'same'; }         // nothing of ours to send yet

    const stamp = S.savedAt;
    const body = await pack(JSON.stringify(S), key);
    const r = await call(K, 'PUT', { body, keepalive: leaving && body.length < 60000,
      headers: { 'content-type': 'application/octet-stream', 'x-daybook-saved': String(stamp) } });
    if (!r.ok) throw new Error('store said ' + r.status);
    K.pushed = K.seen = stamp; K.at = Date.now(); K.n = body.length;
    remember();
    setState(dirty() ? 'saving' : 'saved');
    return 'sent';
  }
  function takeIn(data, t) {
    if (hasData(S)) vault.keep(JSON.stringify(S), 'before syncing');
    S = migrate(data);
    save({ stamp: t || data.savedAt || Date.now(), quiet: true });
    K.pushed = K.seen = S.savedAt; K.at = Date.now();
    remember();
    setState('saved');
    applyTheme(); rollDay(); render();
    if (started) toast('Brought up to date');
  }

  /* one round at a time; a change during a round earns exactly one more */
  function sync(leaving) {
    if (!K || !can) return Promise.resolve();
    if (running) { again = true; return running; }
    clearTimeout(timer); timer = null;
    again = false;
    running = round(leaving).then(result => {
      fails = 0;
      return result;
    }, e => {
      fails++;
      console.warn('recovery copy', e && e.message);
      setState(navigator.onLine === false ? 'waiting' : 'error');
      return 'failed';
    }).then(result => {
      running = null;
      if (!K) return;
      if (result === 'failed' || result === 'wait') {
        // try again by itself: soon at first, then less often. Never in a tight loop.
        const wait = result === 'wait' ? 60000 : [5000, 15000, 60000, 300000][Math.min(fails - 1, 3)];
        clearTimeout(timer); timer = setTimeout(() => sync(), wait);
        again = false;
        return;
      }
      // something changed while that round was in the air: one more, after a breath
      if (again || dirty()) { again = false; clearTimeout(timer); timer = setTimeout(() => sync(), 400); }
    });
    return running;
  }

  /* --- what the rest of the app uses --- */
  api.can = can;
  api.on = () => !!K;
  api.code = () => (K ? K.code : null);
  api.changed = () => {
    if (!K || !started) return;
    if (state !== 'error' && state !== 'waiting') setState('saving');
    clearTimeout(timer);
    timer = setTimeout(() => sync(), 1200);
  };
  api.sync = () => sync();
  /* leaving the app: send what is waiting now rather than after the pause */
  api.leaving = () => { if (K && started && dirty() && !running) { clearTimeout(timer); timer = null; sync(true); } };
  api.returning = () => {
    if (!K || !started) return;
    if (dirty() || state === 'error' || state === 'waiting' || Date.now() - lastCheck > 60000) sync();
  };
  api.start = async () => {
    await recall();
    started = true;
    if (!K) return;
    paintStatus();
    return sync();
  };
  /* make a code, claim its place, send the first copy */
  api.enable = async () => {
    if (!can) throw new Error('unsupported');
    await recall();
    if (K) return K.code;
    K = await derive(newCode());
    K.pushed = 0; K.seen = 0; K.at = 0; aes = null;
    remember();
    started = true;
    await sync();
    return K.code;
  };
  /* look a code up without changing anything here */
  api.find = async text => {
    if (!can) throw new Error('unsupported');
    const keys = await derive(api.clean(text));
    const key = await crypto.subtle.importKey('raw', unb64(keys.key), 'AES-GCM', false, ['encrypt', 'decrypt']);
    const book = await fetchBook(keys, key);
    return book ? { keys, book } : null;
  };
  /* take that book as this device's own, and keep saving to the same code */
  api.adopt = found => {
    K = found.keys; aes = null; loaded = true; started = true;
    K.pushed = 0; K.seen = 0;
    takeIn(found.book.data, found.book.t);
  };
  /* stop, and remove the online copy */
  api.disable = async () => {
    if (!K) return true;
    try {
      const r = await call(K, 'DELETE');
      if (!r.ok && r.status !== 404) return false;
    } catch (e) { return false; }
    forget(); paintStatus();
    return true;
  };
  /* erase: let go of the code at once, then remove the copy it pointed at */
  api.destroy = () => {
    if (!K) return Promise.resolve(true);
    const keys = K;
    forget();
    return call(keys, 'DELETE', { keepalive: true }).then(r => r.ok || r.status === 404, () => false);
  };
  api.status = () => {
    if (!K) return { state: 'off', text: 'not saved online' };
    const when = K.at ? ago(K.at) : null;
    if (state === 'saving') return { state, text: 'saving online…' };
    if (state === 'waiting') return { state, text: 'no signal · will save online when there is one' };
    if (state === 'error') return { state, text: 'could not reach the online copy · trying again' };
    return { state: 'saved', text: when ? `saved online · ${when}` : 'saved online' };
  };
  /* days the online copy has been behind, for the reminder on the habits page */
  api.behindDays = () => (K && dirty() && K.at ? Math.floor((Date.now() - K.at) / DAY_MS) : 0);
  api.idle = () => (running || Promise.resolve()).then(() => (running ? api.idle() : undefined));
  api.settled = () => !running && !dirty();
  api.debug = () => ({ K: K && Object.assign({}, K), state, fails, started });
  return api;
})();

function ago(ms) {
  const mins = Math.floor((Date.now() - ms) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hour${hrs === 1 ? '' : 's'} ago`;
  const days = Math.floor(hrs / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}
function paintStatus() {
  const el = document.getElementById('cloud-status');
  if (el) el.textContent = cloud.status().text;
}

/* After boot: compare the two stores and heal whichever one is behind. */
let recoveredFrom = null;
async function reconcile() {
  let m = null;
  try { m = await vault.read(); } catch (e) {}
  const localOk = lastWritten !== null && !loadFailed;
  let ms = null;
  if (m && m.json) { try { ms = JSON.parse(m.json); } catch (e) {} }
  if (ms && !Array.isArray(ms.habits)) ms = null;

  const mirrorNewer = ms && (ms.savedAt || 0) > (localOk ? (S.savedAt || 0) : -1);
  if (ms && hasData(ms) && (!localOk || mirrorNewer)) {
    adoptRecovered(ms, 'mirror');
    return;
  }
  if (!localOk && !(ms && hasData(ms))) {
    // both primary copies are gone: fall back to the newest snapshot
    const snaps = await vault.list().catch(() => []);
    const best = (snaps || []).find(s => s.data);
    if (best) {
      const rec = await vault.get(best.key).catch(() => null);
      let ss = null; try { ss = rec && JSON.parse(rec.json); } catch (e) {}
      if (ss && Array.isArray(ss.habits)) { adoptRecovered(ss, 'snapshot'); return; }
    }
    // last resort: a parked damaged save that might still parse in part
    return;
  }
  if (localOk) vault.mirror(lastWritten);      // make sure the mirror exists and is current
}
function adoptRecovered(data, from) {
  S = migrate(data);
  recoveredFrom = from;
  save(data.savedAt ? { stamp: data.savedAt } : undefined);   // same book, same date: not a new change
  applyTheme(); render();
  toast('Your habits were recovered');
}

/* ---------- 4. habit model ---------- */
const activeHabits = () => S.habits.filter(h => !h.archived);

const isWeekly = h => h.sched === 'weekly' && h.kind === 'build';

/* marks this habit has in the week containing k, counting only days <= limit */
function weekMarks(h, k, limit) {
  const log = S.log[h.id] || {}, mend = S.mended[h.id] || {};
  return weekOf(k, S.settings.weekStart)
    .filter(d => (limit === undefined || d <= limit) && d >= h.createdAt && (log[d] || mend[d]))
    .length;
}
/* did the week containing k reach its target */
function weekMet(h, k) { return weekMarks(h, k) >= h.perWeek; }

function isScheduled(h, k) {
  if (h.kind === 'quit') return k >= h.createdAt;
  if (k < h.createdAt) return false;
  if (isWeekly(h)) {
    // still owed at the start of this day
    return weekMarks(h, k, addDays(k, -1)) < h.perWeek;
  }
  return h.days.includes(dow(k));
}
function isDone(h, k) {
  if (h.kind === 'quit') return isClean(h, k);
  return !!(S.log[h.id] && S.log[h.id][k]);
}
/* what the card's circle shows: the day's own mark, or the week already met */
function showsKept(h, k) {
  if (isDone(h, k)) return true;
  return isWeekly(h) && weekMarks(h, k, k) >= h.perWeek;
}
function isMended(h, k) { return !!(S.mended[h.id] && S.mended[h.id][k]); }
/* counts toward a streak: actually done, or patched with a mend */
function counts(h, k) {
  if (isWeekly(h)) return weekMarks(h, k, k) >= h.perWeek;
  return isDone(h, k) || isMended(h, k);
}

/* a quit habit is "clean" on day k if k is on/after the start and isn't a slip */
function isClean(h, k) {
  if (k < h.createdAt || k > today()) return false;
  return !h.resets.includes(k);
}
function lastSlip(h) {
  const past = h.resets.filter(r => r <= today()).sort();
  return past.length ? past[past.length - 1] : null;
}
function cleanSince(h) {
  const s = lastSlip(h);
  return s ? addDays(s, 1) : h.createdAt;
}
function daysClean(h) {
  const from = cleanSince(h);
  return Math.max(0, daysBetween(from, today()) + 1);
}
function bestClean(h) {
  const slips = h.resets.filter(r => r >= h.createdAt && r <= today()).sort();
  let best = 0, cursor = h.createdAt;
  for (const s of slips) {
    best = Math.max(best, daysBetween(cursor, s));   // days before the slip
    cursor = addDays(s, 1);
  }
  best = Math.max(best, daysBetween(cursor, today()) + 1);
  return Math.max(0, best);
}

function toggle(h, k) {
  if (h.kind === 'quit') return;
  S.log[h.id] = S.log[h.id] || {};
  if (S.log[h.id][k]) { delete S.log[h.id][k]; }
  else { S.log[h.id][k] = 1; if (S.mended[h.id]) delete S.mended[h.id][k]; }
  save();
}

/* current streak — only scheduled days count, today is a grace day */
function currentStreak(h) {
  const t = today();
  if (h.kind === 'quit') return daysClean(h);
  if (isWeekly(h)) {
    let wk = weekOf(t, S.settings.weekStart)[0], n = 0, guard = 0;
    if (!weekMet(h, wk)) wk = addDays(wk, -7);     // this week is still open
    while (wk >= weekOf(h.createdAt, S.settings.weekStart)[0] && guard++ < 600) {
      if (weekMet(h, wk)) n++; else break;
      wk = addDays(wk, -7);
    }
    return n;
  }
  let k = t, n = 0;
  if (isScheduled(h, t) && !counts(h, t)) k = addDays(t, -1); // not yet done today
  let guard = 0;
  while (k >= h.createdAt && guard++ < 4000) {
    if (isScheduled(h, k)) {
      if (counts(h, k)) n++;
      else break;
    }
    k = addDays(k, -1);
  }
  return n;
}
function bestStreak(h) {
  if (h.kind === 'quit') return bestClean(h);
  if (isWeekly(h)) {
    let wk = weekOf(h.createdAt, S.settings.weekStart)[0];
    const last = weekOf(today(), S.settings.weekStart)[0];
    let run = 0, best = 0, guard = 0;
    while (wk <= last && guard++ < 600) {
      if (weekMet(h, wk)) { run++; best = Math.max(best, run); }
      else if (wk !== last) run = 0;               // an open week doesn't break it
      wk = addDays(wk, 7);
    }
    return best;
  }
  let k = h.createdAt, run = 0, best = 0, guard = 0;
  const t = today();
  while (k <= t && guard++ < 4000) {
    if (isScheduled(h, k)) {
      if (counts(h, k)) { run++; best = Math.max(best, run); }
      else run = 0;
    }
    k = addDays(k, 1);
  }
  return best;
}
function totalDone(h) {
  if (h.kind === 'quit') return daysClean(h);
  return Object.keys(S.log[h.id] || {}).length;
}

/* ---------- 5. day + range maths ---------- */
/* What one habit asks of one day, as [due, kept].
   viewed = the live reading for the day on screen (is it still owed right now);
   otherwise the settled account stats use, where a weekly habit is judged by
   its week: each needed mark counts on the day it was made, and only an
   unmet week's shortfall is charged, once, on that week's last day. */
function habitDay(h, k, viewed) {
  if (h.createdAt > k) return [0, 0];
  if (!isWeekly(h)) {
    if (!isScheduled(h, k)) return [0, 0];
    return [1, counts(h, k) ? 1 : 0];
  }
  const marked = isDone(h, k) || isMended(h, k);
  const owed = weekMarks(h, k, addDays(k, -1)) < h.perWeek;
  if (marked) return owed ? [1, 1] : [0, 0];        // an extra mark is a bonus, not a debt
  if (!owed) return [0, 0];
  if (viewed || k === today()) return [1, 0];
  const wk = weekOf(k, S.settings.weekStart);
  if (k === wk[6] && wk[6] < today() && h.createdAt <= wk[0]) {
    return [Math.max(0, h.perWeek - weekMarks(h, k)), 0];
  }
  return [0, 0];
}
function dayStats(k, viewed) {
  let due = 0, kept = 0;
  for (const h of activeHabits()) {
    const r = habitDay(h, k, viewed);
    due += r[0]; kept += r[1];
  }
  return { due, kept, pct: due ? kept / due : 0 };
}
function rangeRate(from, to) {
  let due = 0, kept = 0;
  for (let k = from, g = 0; k <= to && g < 800; k = addDays(k, 1), g++) {
    const d = dayStats(k);
    due += d.due; kept += d.kept;
  }
  return { due, kept, pct: due ? kept / due : 0 };
}
function habitRate(h, from, to) {
  if (isWeekly(h)) {
    const ws = S.settings.weekStart;
    let wk = weekOf(from < h.createdAt ? h.createdAt : from, ws)[0];
    const last = weekOf(to, ws)[0];
    let due = 0, kept = 0, guard = 0;
    while (wk <= last && guard++ < 200) {
      due++; if (weekMet(h, wk)) kept++;
      wk = addDays(wk, 7);
    }
    return { due, kept, pct: due ? kept / due : 0 };
  }
  let due = 0, kept = 0;
  for (let k = from, g = 0; k <= to && g < 800; k = addDays(k, 1), g++) {
    if (k < h.createdAt || !isScheduled(h, k)) continue;
    due++; if (counts(h, k)) kept++;
  }
  return { due, kept, pct: due ? kept / due : 0 };
}

/* ---------- 6. mends ---------- */
/* Three to begin with. Each full week kept without help earns one back, and
   the pocket never holds more than three. Worked through week by week, in
   order, so a run of good weeks long ago cannot be saved up and spent later. */
function mendsUsed() {
  let n = 0;
  for (const id in S.mended) n += Object.keys(S.mended[id]).length;
  return n;
}
function mendsLeft() {
  const t = today();
  const ws = S.settings.weekStart;
  const spent = {};                                 // week (by its first day) → mends used in it
  let loose = 0;
  for (const id in S.mended) for (const k in S.mended[id]) {
    const w = weekOf(k, ws)[0];
    spent[w] = (spent[w] || 0) + 1; loose++;
  }
  let bank = 3;
  if (activeHabits().length) {
    let cursor = weekOf(S.created || t, ws)[0];
    let guard = 0;
    while (guard++ < 1200) {
      const week = weekOf(cursor, ws);
      if (week[6] >= t) break;                      // only weeks that are over
      const used = spent[week[0]] || 0;
      if (used) { bank -= used; loose -= used; }
      else {
        let due = 0, kept = 0;
        for (const k of week) { const d = dayStats(k); due += d.due; kept += d.kept; }
        if (due > 0 && kept === due) bank = Math.min(3, bank + 1);
      }
      cursor = addDays(week[0], 7);
    }
  }
  return clamp(bank - loose, 0, 3);                 // loose = this week's, or any outside the walk
}

function applyMend(h, k) {
  if (mendsLeft() <= 0) return toast('No mends left — keep a full week to earn one');
  S.mended[h.id] = S.mended[h.id] || {};
  S.mended[h.id][k] = 1;
  save(); toast('Mended — the miss still shows, the streak holds');
}
function removeMend(h, k) {
  if (S.mended[h.id]) delete S.mended[h.id][k];
  save();
}

/* ---------- 6b. the week in review ---------- */
/* Looks back over the last finished week: the overall score, each day, and
   the habits that slipped most — the ones worth attention in the new week. */
function weekReview() {
  const t = today(), ws = S.settings.weekStart;
  const here = weekOf(t, ws);
  const last = weekOf(addDays(here[0], -1), ws);
  const habits = activeHabits().filter(h => h.createdAt <= last[6]);
  if (!habits.length) return null;
  const all = rangeRate(last[0], last[6]);
  if (!all.due) return null;

  const rows = [];
  for (const h of habits) {
    if (h.kind === 'quit') {
      const slips = h.resets.filter(r => r >= last[0] && r <= last[6]).length;
      rows.push({ h, pct: slips ? 0 : 1, text: slips ? `${slips} reset${slips > 1 ? 's' : ''}` : 'clean all week' });
    } else if (isWeekly(h)) {
      const n = Math.min(weekMarks(h, last[6]), h.perWeek);
      rows.push({ h, pct: n / h.perWeek, text: `${n} of ${h.perWeek}` });
    } else {
      const r = habitRate(h, h.createdAt > last[0] ? h.createdAt : last[0], last[6]);
      if (r.due) rows.push({ h, pct: r.pct, text: `${r.kept} of ${r.due}` });
    }
  }
  const before = weekOf(addDays(last[0], -1), ws);
  const br = rangeRate(before[0], before[6]);
  const pct = Math.round(all.pct * 100);
  const bpct = br.due ? Math.round(br.pct * 100) : null;
  return {
    week: here[0], from: last[0], to: last[6], pct,
    delta: bpct === null ? null : pct - bpct,
    days: last.map(k => { const d = dayStats(k); return d.due ? d.pct : null; }),
    workOn: rows.filter(r => r.pct < 1).sort((a, b) => a.pct - b.pct).slice(0, 3),
    slipped: rows.filter(r => r.pct < 1).length,
    total: rows.length
  };
}
function spanLabel(from, to) {
  const a = fromKey(from), b = fromKey(to);
  return a.getMonth() === b.getMonth()
    ? `${a.getDate()} – ${b.getDate()} ${MONTHS[b.getMonth()]}`
    : `${a.getDate()} ${MONTHS[a.getMonth()].slice(0, 3)} – ${b.getDate()} ${MONTHS[b.getMonth()].slice(0, 3)}`;
}
function reviewHTML(r, withClose) {
  const ws = S.settings.weekStart;
  const delta = r.delta === null ? 'your first full week'
    : r.delta === 0 ? 'same as the week before'
    : r.delta > 0 ? `up ${r.delta} from the week before`
    : `down ${-r.delta} from the week before`;
  const bars = r.days.map((p, i) => `<div class="daybar">
      <i style="height:${p === null ? 0 : Math.max(8, Math.round(p * 100))}%" class="${p === null ? 'rest' : p === 1 ? 'full' : ''}"></i>
      <span>${DOW_INITIAL[orderedDows(ws)[i]]}</span></div>`).join('');
  const list = r.workOn.length
    ? r.workOn.map(w => `<button class="rrow" data-habit="${w.h.id}">
        <div class="icon-chip">${esc(w.h.icon || '◦')}</div>
        <div class="rrow-t">${esc(w.h.name)}</div>
        <div class="rrow-v">${esc(w.text)}</div>
      </button>`).join('') + (r.slipped > r.workOn.length
        ? `<div class="note" style="margin-top:8px">and ${r.slipped - r.workOn.length} more that slipped a little</div>` : '')
    : `<div class="note">Nothing slipped. Same again.</div>`;
  return `<section class="panel review">
    <div class="panel-head"><div class="eyebrow">last week</div><div class="note">${esc(spanLabel(r.from, r.to))}</div></div>
    <div class="weekrow">
      <div>
        <div class="bigstat"><div class="n">${r.pct}%</div><div class="u">average</div></div>
        <div class="note" style="margin-top:7px">→ ${esc(delta)}</div>
      </div>
      <div class="daybars" aria-hidden="true">${bars}</div>
    </div>
    <div class="eyebrow review-sub">to work on this week</div>
    ${list}
    ${withClose ? `<button class="btn ghost" data-act="review-done" style="margin-top:14px">Got it</button>` : ''}
  </section>`;
}
/* Shown on the first day of the week you open the app (Monday, by default),
   and for that day only. Which week was shown is this device's own business,
   so it is kept outside the book and never counts as a change to it. */
const REVIEW = 'daybook.review';
function reviewState() {
  try { return JSON.parse(localStorage.getItem(REVIEW)) || null; } catch (e) { return null; }
}
function reviewDue() {
  const t = today();
  const week = weekOf(t, S.settings.weekStart)[0];
  let st = reviewState();
  if (!st || st.week !== week) {
    if (!weekReview()) return false;
    st = { week, day: t, closed: false };
    try { localStorage.setItem(REVIEW, JSON.stringify(st)); } catch (e) {}
  }
  return !st.closed && st.day === t;
}
function closeReview() {
  const st = reviewState() || { week: weekOf(today(), S.settings.weekStart)[0], day: today() };
  st.closed = true;
  try { localStorage.setItem(REVIEW, JSON.stringify(st)); } catch (e) {}
}

/* ---------- 7. ink drawings ---------- */
/* hand-cut tally marks: four uprights and a cross for each five */
function tallyMarks(filled, total, h) {
  h = h || 22;
  filled = Number.isFinite(filled) ? Math.max(0, filled) : 0;
  total = Number.isFinite(total) && total > 0 ? total : 1;
  const GROUP = 5, SP = 5.2, GAP = 9;
  const groups = Math.ceil(Math.max(total, 1) / GROUP);
  const w = groups * (4 * SP + GAP);
  let out = `<svg class="tally" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true">`;
  for (let i = 0; i < total; i++) {
    const g = Math.floor(i / GROUP), pos = i % GROUP;
    const gx = g * (4 * SP + GAP);
    const on = i < filled;
    const op = on ? 1 : 0.2;
    // deterministic wobble so it reads as hand-drawn, not printed
    const j = ((i * 2654435761) % 1000) / 1000 - 0.5;
    if (pos < 4) {
      const x = gx + pos * SP + j * 0.7;
      out += `<path d="M${x.toFixed(2)} 2 L${(x + j * 1.4).toFixed(2)} ${h - 2}" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" opacity="${op}" fill="none"/>`;
    } else {
      const x0 = gx - 1.4, x1 = gx + 3 * SP + 1.8;
      out += `<path d="M${x0.toFixed(2)} ${h - 3.5} L${x1.toFixed(2)} 3.5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" opacity="${op}" fill="none"/>`;
    }
  }
  return out + '</svg>';
}

/* a wall of tallies for a total count */
function tallyWall(total) {
  const cap = Math.min(total, 400);
  const perRow = 6, GROUP = 5;
  const groups = Math.ceil(cap / GROUP);
  const rows = Math.ceil(groups / perRow);
  const GW = 46, RH = 44;
  let out = `<svg class="tallywall" viewBox="0 0 ${perRow * GW} ${rows * RH}" aria-hidden="true" style="color:var(--ink)">`;
  for (let g = 0; g < groups; g++) {
    const inGroup = Math.min(GROUP, cap - g * GROUP);
    const col = g % perRow, row = Math.floor(g / perRow);
    const ox = col * GW + 4, oy = row * RH + 7;
    for (let i = 0; i < inGroup; i++) {
      const j = (((g * 31 + i) * 2654435761) % 1000) / 1000 - 0.5;
      if (i < 4) {
        const x = ox + i * 6.6 + j * 0.9;
        out += `<path d="M${x.toFixed(2)} 0 L${(x + j * 1.8).toFixed(2)} 28" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" fill="none" transform="translate(0 ${oy})"/>`;
      } else {
        out += `<path d="M${(ox - 2.5).toFixed(2)} 25 L${(ox + 3 * 6.6 + 3).toFixed(2)} 3" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" fill="none" transform="translate(0 ${oy})"/>`;
      }
    }
  }
  return out + '</svg>';
}

/* rolling-consistency line with a hatched sill underneath */
let chartSeq = 0;
function consistencyChart(days) {
  const W = 300, H = 88, P = 4;
  const pid = 'hatch' + (++chartSeq);
  const n = days.length;
  if (!n) return '';
  const xs = i => P + (i * (W - P * 2)) / Math.max(n - 1, 1);
  const ys = v => H - 6 - v * (H - 18);
  const pts = days.map((v, i) => [xs(i), ys(v)]);
  const line = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
  const area = line + ` L${xs(n - 1).toFixed(1)} ${H - 2} L${xs(0).toFixed(1)} ${H - 2} Z`;
  const g1 = Math.floor(n * 0.42), g2 = Math.floor(n * 0.62);
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
    <defs><pattern id="${pid}" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <line x1="0" y1="0" x2="0" y2="5" stroke="currentColor" stroke-width="1.1" opacity="0.13"/>
    </pattern></defs>
    <path class="fill" d="${area}"/>
    <path d="${area}" fill="url(#${pid})"/>
    <line class="guide" x1="${xs(g1)}" y1="6" x2="${xs(g1)}" y2="${H - 2}"/>
    <line class="guide" x1="${xs(g2)}" y1="6" x2="${xs(g2)}" y2="${H - 2}"/>
    <path class="line" d="${line}"/>
    <circle class="pt-hollow" cx="${xs(g1).toFixed(1)}" cy="${pts[g1][1].toFixed(1)}" r="3"/>
    <circle class="pt-hollow" cx="${xs(g2).toFixed(1)}" cy="${pts[g2][1].toFixed(1)}" r="3"/>
    <circle class="pt" cx="${xs(n - 1).toFixed(1)}" cy="${pts[n - 1][1].toFixed(1)}" r="3.4"/>
  </svg>`;
}

/* the year, as a field of ink dots */
function yearGrid(habit) {
  const t = today();
  const end = t;
  const start = addDays(end, -363);
  const ws = S.settings.weekStart;
  const first = weekOf(start, ws)[0];
  const cols = Math.ceil((daysBetween(first, end) + 1) / 7);
  const R = 3.05, STEP = 8.4;
  const W = cols * STEP, H = 7 * STEP;
  let out = `<svg class="yeargrid" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" aria-hidden="true" style="color:var(--ink)">`;
  let marks = 0, filledDays = 0, blanks = 0;
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < 7; r++) {
      const k = addDays(first, c * 7 + r);
      const cx = (c * STEP + STEP / 2).toFixed(1), cy = (r * STEP + STEP / 2).toFixed(1);
      let op;
      if (k > t || k < (habit ? habit.createdAt : (S.created || start))) {
        op = 0.07;
        if (k <= t) blanks++;
      } else {
        let pct;
        if (habit) {
          if (isWeekly(habit)) {
            const r = habitDay(habit, k);
            pct = (isDone(habit, k) || isMended(habit, k)) ? 1 : (r[0] > 0 ? 0 : -1);
          } else {
            pct = isScheduled(habit, k) ? (counts(habit, k) ? 1 : 0) : -1;
          }
        } else {
          const d = dayStats(k); pct = d.due ? d.pct : -1;
        }
        if (pct < 0) op = 0.10;                       // a rest day
        else if (pct === 0) { op = 0.16; blanks++; }
        else {
          op = 0.34 + pct * 0.66;
          filledDays++;
          marks += habit ? 1 : dayStats(k).kept;
        }
      }
      out += `<circle cx="${cx}" cy="${cy}" r="${R}" fill="currentColor" opacity="${op.toFixed(2)}"/>`;
    }
  }
  out += '</svg>';
  return { svg: out, marks, filledDays, blanks };
}

/* a month of capsules */
function monthGrid(year, month, habit, onTapMissed) {
  const ws = S.settings.weekStart;
  const t = today();
  const first = new Date(year, month, 1);
  const lastDay = new Date(year, month + 1, 0).getDate();
  const lead = (first.getDay() - ws + 7) % 7;
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push(null);
  for (let d = 1; d <= lastDay; d++) cells.push(key(new Date(year, month, d)));
  while (cells.length % 7) cells.push(null);

  let html = '<div class="monthgrid">';
  for (const d of orderedDows(ws)) html += `<div class="mh">${DOW_INITIAL[d]}</div>`;
  for (const k of cells) {
    if (!k) { html += '<div class="cap blank"></div>'; continue; }
    let cls = 'cap';
    if (k > t) cls += ' blank';
    else if (habit) {
      if (k < habit.createdAt) cls += ' blank';
      else if (isDone(habit, k)) cls += ' full';
      else if (isMended(habit, k)) cls += ' partial';
      else if (!isScheduled(habit, k) || (isWeekly(habit) && weekMet(habit, k))) cls += ' blank';
    } else {
      const s = dayStats(k);
      if (!s.due) cls += ' blank';
      else if (s.pct === 1) cls += ' full';
      else if (s.pct > 0) cls += ' partial';
    }
    if (k === t) cls += ' today';
    // a miss worth mending: a build habit, owed that day, in a week not already made good
    const tappable = onTapMissed && habit && habit.kind !== 'quit' && k <= t && k >= habit.createdAt &&
      isScheduled(habit, k) && !isDone(habit, k) && !(isWeekly(habit) && weekMet(habit, k) && !isMended(habit, k));
    html += `<div class="${cls}" ${tappable ? `data-mendday="${k}"` : ''} title="${k}"></div>`;
  }
  return html + '</div>';
}

/* ---------- 8. chrome ---------- */
let view = 'habits';
let cursorDate = today();      // the day being looked at on the habits tab

const TABS = [
  { id: 'habits',   label: 'habits',   icon: 'i-habits' },
  { id: 'journal',  label: 'journal',  icon: 'i-journal' },
  { id: 'stats',    label: 'stats',    icon: 'i-stats' },
  { id: 'settings', label: 'settings', icon: 'i-settings' }
];

function renderTabs() {
  $('#tabbar').innerHTML = TABS.map(t =>
    `<button class="tab ${view === t.id ? 'on' : ''}" data-tab="${t.id}" aria-label="${t.label}">
       ${use(t.icon)}<span>${t.label}</span>
     </button>`).join('');
}

function toast(msg) {
  const old = $('.toast'); if (old) old.remove();
  const el = document.createElement('div');
  el.className = 'toast'; el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; }, 2000);
  setTimeout(() => el.remove(), 2400);
}

function applyTheme() {
  const t = S.settings.theme || 'ink';
  document.documentElement.setAttribute('data-theme', t);
  const bg = { ink: '#f4f1ea', oxblood: '#f7f0ef', indigo: '#eff1f7', night: '#141310' }[t];
  let m = document.querySelector('meta[name="theme-color"]');
  if (m) m.setAttribute('content', bg);
  const sb = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
  if (sb) sb.setAttribute('content', t === 'night' ? 'black' : 'default');
}

/* ---------- 9. view: habits ---------- */
function mastheadHTML(opts) {
  opts = opts || {};
  return `<header class="masthead">
    <div class="wordmark">${use('i-mark', 'glyph')}<span>daybook</span></div>
    <div class="masthead-spacer"></div>
    ${opts.mends ? `<button class="mends" data-act="about-mends">mends · <b>${mendsLeft()}</b></button>` : ''}
    ${opts.add ? `<button class="pill" data-act="manage">edit</button>` : ''}
    ${opts.add ? `<button class="round solid" data-act="new-habit" aria-label="New habit">${use('i-plus')}</button>` : ''}
  </header>`;
}

function viewHabits() {
  const t = today();
  const k = cursorDate;
  const d = fromKey(k);
  const list = activeHabits().filter(h => h.createdAt <= k);
  const stats = dayStats(k, true);
  const pct = Math.round(stats.pct * 100);

  const relative = k === t ? '' : (k === addDays(t, -1) ? 'yesterday' : '');
  const verdict = stats.due === 0 ? 'a rest day'
    : stats.kept === stats.due ? 'all kept'
    : `${stats.kept} of ${stats.due}`;

  // which card gets the inverted ink treatment: first one still open today
  const focusId = (() => {
    if (k !== t) return null;
    const order = { morning: 0, any: 1, evening: 2 };
    const sorted = list.slice().sort((a, b) =>
      (order[a.when] ?? 1) - (order[b.when] ?? 1));
    const open = sorted.find(h => h.kind !== 'build' ? false : isScheduled(h, k) && !showsKept(h, k));
    return open ? open.id : null;
  })();

  let html = mastheadHTML({ mends: true, add: true });

  html += `<section class="datehead">
    <div class="datehead-top">
      <div class="eyebrow">${esc(relative || WEEKDAYS[d.getDay()])}</div>
      ${k !== t ? `<button class="note linkish" data-act="go-today">back to today</button>`
        : `<div class="note">${list.length ? `showing up · ${showingUp().text}` : 'a clean page'}</div>`}
    </div>
    <div class="datehead-top">
      <div class="datehead-main">
        <button class="datenav" data-act="prev-day" aria-label="Previous day">${use('i-left')}</button>
        <h1 class="display">${d.getDate()} ${MONTHS[d.getMonth()]}</h1>
        <button class="datenav" data-act="next-day" aria-label="Next day" ${k >= t ? 'disabled' : ''}>${use('i-right')}</button>
      </div>
      ${list.length ? `<div class="verdict">${esc(verdict)}</div>` : ''}
    </div>
  </section>`;

  html += '<hr class="rule">';

  if (k === t && list.length && reviewDue()) {
    const rv = weekReview();
    if (rv) html += reviewHTML(rv, true);
  }

  if (!list.length) {
    if (activeHabits().length) {
      html += `<div class="empty">
        <div class="display-sm">Nothing on this page.</div>
        <p class="note">Your habits began after this day.</p>
        <div style="height:22px"></div>
        <button class="btn ghost" data-act="go-today" style="max-width:220px;margin:0 auto">Back to today</button>
      </div>`;
    } else if (S.habits.length) {
      html += `<div class="empty">
        <div class="display-sm">Everything is archived.</div>
        <p class="note">Bring one back, or start another.</p>
        <div style="height:22px"></div>
        <button class="btn ghost" data-act="manage" style="max-width:220px;margin:0 auto">Your habits</button>
      </div>`;
    } else {
      html += `<div class="empty">
        <div class="display-sm">Start with one habit.</div>
        <p class="note">Make the first mark.</p>
        <div style="height:22px"></div>
        <button class="btn" data-act="new-habit" style="max-width:220px;margin:0 auto">Add a habit</button>
        ${cloud.can && !cloud.on() ? `<div style="height:20px"></div>
        <button class="note linkish" data-act="join" style="padding-left:0">have a recovery code? get your habits back</button>` : ''}
      </div>`;
    }
    return html;
  }

  html += `<div class="progress">
    <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
    <div class="progress-pct">${pct}%</div>
  </div>`;

  const GROUPS = [
    { id: 'morning', label: 'morning' },
    { id: 'any',     label: 'anytime' },
    { id: 'evening', label: 'night' }
  ];
  const bucket = h => (h.when === 'morning' || h.when === 'evening') ? h.when : 'any';
  const used = GROUPS.filter(g => list.some(h => bucket(h) === g.id));
  const showHeadings = used.length > 1;

  for (const g of used) {
    if (showHeadings) html += `<div class="group-head eyebrow">${g.label}</div>`;
    html += '<div class="cards">';
    for (const h of list.filter(x => bucket(x) === g.id)) {
      html += habitCard(h, k, h.id === focusId);
    }
    html += '</div>';
  }
  if (k === t && cloud.can && !cloud.on() && !S.settings.codeAsked) {
    html += `<section class="notice">
      <div class="notice-t">Keep these safe</div>
      <div class="note">Turn on a recovery code and a locked copy is saved online after every change.
        Lose the phone, and the code brings everything back.</div>
      <button class="btn" data-act="code-on">Turn on a recovery code</button>
      <button class="note linkish" data-act="code-later">not now</button>
    </section>`;
  } else if (k === t && cloud.on() && cloud.behindDays() >= 2) {
    html += `<button class="nudge" data-act="code-sync">online copy is ${cloud.behindDays()} days behind · try now</button>`;
  } else if (k === t && backupDue()) {
    const age = backupAge();
    html += `<button class="nudge" data-act="backup-now">${age === null ? 'no backup saved yet' : `no backup in ${age} days`} · save one</button>`;
  }
  return html;
}

function showingUp() {
  const top = list => list.reduce((m, h) => Math.max(m, currentStreak(h)), 0);
  const daily = activeHabits().filter(h => !isWeekly(h));
  const r = daily.length ? { n: top(daily), unit: 'day' } : { n: top(activeHabits()), unit: 'week' };
  r.text = `${r.n} ${r.unit}${r.n === 1 ? '' : 's'}`;
  return r;
}

function habitCard(h, k, focus) {
  const t = today();
  const scheduled = isScheduled(h, k);
  const done = showsKept(h, k);
  const mended = isMended(h, k);
  const quit = h.kind === 'quit';
  const weeklyFlag = isWeekly(h);
  const ws = S.settings.weekStart;
  const week = weekOf(k, ws);

  // week dots
  let dots = '<div class="dow">';
  for (const wk of week) {
    const isToday = wk === t;
    let cls = 'dot';
    if (wk > t || wk < h.createdAt) cls += ' skip';
    else if (isDone(h, wk)) cls += ' on';
    else if (isMended(h, wk)) cls += ' mend';
    else if (!weeklyFlag && !isScheduled(h, wk)) cls += ' skip';
    dots += `<div class="dow-cell ${isToday ? 'today' : ''}">
      <div class="dow-mark"><div class="${cls}"></div>${use('i-hex', 'hex')}</div>
      <div class="dow-label">${DOW_INITIAL[dow(wk)]}</div>
    </div>`;
  }
  dots += '</div>';

  // tally: this week's marks for a weekly habit, otherwise the last seven due days
  let keptThisWeek, dueThisWeek;
  if (weeklyFlag) {
    keptThisWeek = Math.min(weekMarks(h, k, k), h.perWeek);
    dueThisWeek = h.perWeek;
  } else {
    const last7 = Array.from({ length: 7 }, (_, i) => addDays(k, i - 6));
    const due7 = last7.filter(wk => wk >= h.createdAt && isScheduled(h, wk));
    keptThisWeek = due7.filter(wk => wk <= t && counts(h, wk)).length;
    dueThisWeek = Math.max(due7.length, 1);
  }

  const streak = quit ? daysClean(h) : currentStreak(h);
  const weekly = isWeekly(h);
  const marks = weekly ? weekMarks(h, k, k) : 0;
  const sub = quit ? 'quitting'
    : weekly ? `${Math.min(marks, h.perWeek)} of ${h.perWeek} this week${h.note ? ' \u00b7 ' + h.note : ''}`
    : (h.note || '');

  const cls = ['card'];
  if (focus) cls.push('focus');
  if (!scheduled) cls.push('rest');

  return `<article class="${cls.join(' ')}" data-habit="${h.id}">
    <div class="card-head">
      <div class="icon-chip">${esc(h.icon || '◦')}</div>
      <div class="card-head-text">
        <div class="habit-title">${esc(h.name)}</div>
        ${sub ? `<div class="habit-sub">${esc(sub)}</div>` : ''}
      </div>
      ${quit
        ? `<button class="check ${isClean(h, k) ? 'on' : ''}" data-slip="${h.id}" aria-label="Record a slip">${use('i-check')}</button>`
        : `<button class="check ${done ? 'on' : ''} ${mended ? 'mend' : ''}" data-check="${h.id}" data-date="${k}" aria-label="${done ? 'Kept' : 'Mark kept'}">${use('i-check')}</button>`}
    </div>
    ${dots}
    <div class="card-foot">
      ${dueThisWeek >= 3
        ? tallyMarks(keptThisWeek, Math.max(dueThisWeek, keptThisWeek))
        : '<span></span>'}
      <div class="streak">
        <div class="streak-num">${streak}</div>
        <div class="streak-unit">${quit ? 'days clean' : weekly ? (streak === 1 ? 'week' : 'weeks') : 'days'}</div>
      </div>
    </div>
  </article>`;
}

/* ---------- 10. view: journal ---------- */
function wordCount(text) {
  const n = (text || '').trim() ? text.trim().split(/\s+/).length : 0;
  return n ? `${n} word${n === 1 ? '' : 's'}` : 'a few lines';
}
function viewJournal() {
  const k = cursorDate;
  const d = fromKey(k);
  const t = today();
  const j = S.journal[k] || { note: '', goals: [] };
  const goals = j.goals || [];
  const doneGoals = goals.filter(g => g.done).length;

  let html = mastheadHTML({});
  html += `<section class="datehead">
    <div class="datehead-top">
      <div class="eyebrow">the day in words</div>
      ${k === t ? '<div class="note">today</div>'
        : `<button class="note linkish" data-act="go-today">${esc(WEEKDAYS[d.getDay()])} · back to today</button>`}
    </div>
    <div class="datehead-main">
      <button class="datenav" data-act="prev-day" aria-label="Previous day">${use('i-left')}</button>
      <h1 class="display">${d.getDate()} ${MONTHS[d.getMonth()]}</h1>
      <button class="datenav" data-act="next-day" aria-label="Next day" ${k >= t ? 'disabled' : ''}>${use('i-right')}</button>
    </div>
  </section>`;
  html += '<hr class="rule">';

  html += `<section class="panel">
    <div class="panel-head">
      <div class="eyebrow">today's goals</div>
      <div class="note">${goals.length ? `${doneGoals} of ${goals.length}` : 'none yet'}</div>
    </div>
    ${goals.map(g => `
      <div class="goal ${g.done ? 'done' : ''}">
        <button class="goal-box ${g.done ? 'on' : ''}" data-goal="${g.id}" aria-label="Toggle goal">${use('i-check')}</button>
        <div class="goal-text" contenteditable="true" data-goaltext="${g.id}" spellcheck="false">${esc(g.text)}</div>
        <button class="goal-del" data-goaldel="${g.id}" aria-label="Delete goal">${use('i-x')}</button>
      </div>`).join('')}
    <div class="add-goal">
      ${use('i-plus', '')}
      <input type="text" id="new-goal" placeholder="add a goal for the day" enterkeyhint="done" autocomplete="off">
    </div>
  </section>`;

  html += `<section class="panel">
    <div class="panel-head">
      <div class="eyebrow">journal</div>
      <div class="note" id="word-count">${esc(wordCount(j.note))}</div>
    </div>
    <textarea class="journal-text" id="journal-note" placeholder="How did it go?">${esc(j.note)}</textarea>
  </section>`;

  const recent = Object.keys(S.journal).filter(x => x !== k && (S.journal[x].note || '').trim()).sort().reverse().slice(0, 5);
  if (recent.length) {
    html += `<section class="panel">
      <div class="panel-head"><div class="eyebrow">earlier pages</div></div>
      ${recent.map(x => {
        const dd = fromKey(x);
        const txt = S.journal[x].note.trim().replace(/\s+/g, ' ');
        return `<button class="srow" data-jump="${x}">
          <div class="srow-t">${dd.getDate()} ${MONTHS[dd.getMonth()]}
            <small>${esc(txt.slice(0, 64))}${txt.length > 64 ? '…' : ''}</small></div>
          ${use('i-right', 'srow-chev')}
        </button>`;
      }).join('')}
    </section>`;
  }
  return html;
}

/* ---------- 11. view: stats ---------- */
function viewStats() {
  const t = today();
  const ws = S.settings.weekStart;
  const habits = activeHabits();

  let html = `<header class="masthead">
    <div>
      <div class="eyebrow">the record</div>
      <h1 class="display-sm" style="color:var(--accent)">stats</h1>
    </div>
    <div class="masthead-spacer"></div>
    <button class="pill" data-act="share">${use('i-share', 'glyph')}&nbsp; share</button>
  </header>`;

  if (!habits.length) {
    return html + `<div class="empty"><div class="display-sm">Nothing kept yet.</div>
      <p class="note">Add a habit and the page starts filling.</p></div>`;
  }

  // this week
  const week = weekOf(t, ws);
  const wr = (() => { let due = 0, kept = 0; for (const k of week) { if (k > t) continue; const d = dayStats(k); due += d.due; kept += d.kept; } return { due, kept }; })();
  const wpct = wr.due ? Math.round((wr.kept / wr.due) * 100) : 0;
  const prev = weekOf(addDays(week[0], -1), ws);
  const pr = (() => { let due = 0, kept = 0; for (const k of prev) { const d = dayStats(k); due += d.due; kept += d.kept; } return { due, kept }; })();
  const ppct = pr.due ? Math.round((pr.kept / pr.due) * 100) : null;
  const delta = ppct === null ? 'your first week'
    : wpct === ppct ? 'same as last week'
    : wpct > ppct ? `up ${wpct - ppct} from last week`
    : `down ${ppct - wpct} from last week`;

  const keptDays = week.filter(k => k <= t && dayStats(k).due > 0 && dayStats(k).pct === 1).length;
  const weekDue = Math.max(week.filter(k => dayStats(k).due > 0).length, 1);

  html += `<section class="panel">
    <div class="weekrow">
      <div>
        <div class="note" style="margin-bottom:2px">this week</div>
        <div class="bigstat"><div class="n">${wpct}%</div><div class="u">kept</div></div>
        <div class="note" style="margin-top:7px">→ ${esc(delta)}</div>
      </div>
      <div class="weektally">
        ${tallyMarks(keptDays, weekDue, 38)}
        <div class="weektally-labels">${orderedDows(ws).map(d => `<span>${DOW_INITIAL[d]}</span>`).join('')}</div>
      </div>
    </div>
  </section>`;

  const rv = weekReview();
  if (rv) html += reviewHTML(rv, false);

  // consistency: rolling 7-day rate across the last 30 days
  const series = [];
  for (let i = 29; i >= 0; i--) {
    const end = addDays(t, -i);
    const start = addDays(end, -6);
    series.push(rangeRate(start, end).pct);
  }
  const r30 = rangeRate(addDays(t, -29), t);
  html += `<section class="panel">
    <div class="panel-head">
      <div class="eyebrow">consistency</div>
      <div class="note">${Math.round(r30.pct * 100)}% · past 30 days</div>
    </div>
    ${consistencyChart(series)}
    <div class="chart-axis"><span>30d</span><span>now</span></div>
  </section>`;

  // the year
  const yg = yearGrid(null);
  html += `<section class="panel">
    <div class="panel-head">
      <div class="note">this is your year:</div>
    </div>
    ${yg.svg}
    <div class="year-foot">
      <span>${yg.filledDays} days · ${yg.marks} marks</span>
      <span>${yg.blanks} still blank — yours</span>
    </div>
  </section>`;

  // this month
  const now = new Date();
  const mr = (() => {
    const first = key(new Date(now.getFullYear(), now.getMonth(), 1));
    return rangeRate(first, t);
  })();
  html += `<section class="panel">
    <div class="panel-head">
      <div class="display-sm">${MONTHS[now.getMonth()]}</div>
      <div style="text-align:right">
        <div class="note">${mr.kept} kept</div>
        <div class="note">${showingUp().n} ${showingUp().unit} streak</div>
      </div>
    </div>
    ${monthGrid(now.getFullYear(), now.getMonth(), null)}
  </section>`;

  // per habit
  html += `<section class="panel">
    <div class="panel-head"><div class="eyebrow">each habit</div><div class="note">past 30 days</div></div>
    ${habits.map(h => {
      const r = h.kind === 'quit'
        ? { pct: 1, kept: daysClean(h) }
        : habitRate(h, addDays(t, -29), t);
      const pc = Math.round(r.pct * 100);
      return `<button class="hrow" data-habit="${h.id}">
        <div class="icon-chip">${esc(h.icon || '◦')}</div>
        <div class="hrow-name">
          <div class="t">${esc(h.name)}</div>
          <div class="hrow-bar"><i style="width:${pc}%"></i></div>
        </div>
        <div class="hrow-val">${h.kind === 'quit' ? daysClean(h) : pc + '%'}
          <small>${h.kind === 'quit' ? 'days clean' : currentStreak(h) + ' day streak'}</small>
        </div>
      </button>`;
    }).join('')}
  </section>`;

  // a sentence about the week
  html += `<section class="panel">
    <div class="panel-head"><div class="eyebrow">your week, in words</div></div>
    <div class="display-sm">${esc(weekSentence(wpct, keptDays))}</div>
  </section>`;

  return html;
}

function weekSentence(pct, keptDays) {
  if (pct >= 100) return 'the page held steady.';
  if (pct >= 85)  return 'nearly every mark, made.';
  if (pct >= 60)  return 'more kept than missed.';
  if (pct >= 30)  return 'a few marks on the page.';
  if (keptDays)   return 'the page is still open.';
  return 'a blank week — begin again.';
}

/* ---------- 12. view: settings ---------- */
const INKS = [
  { id: 'ink',     label: 'ink',     swatch: '#1b1a17' },
  { id: 'oxblood', label: 'oxblood', swatch: '#6e1f28' },
  { id: 'indigo',  label: 'indigo',  swatch: '#243057' },
  { id: 'night',   label: 'night',   swatch: '#f1ece1' }
];

function viewSettings() {
  const habits = S.habits;
  const totalMarks = habits.reduce((n, h) => n + Object.keys(S.log[h.id] || {}).length, 0);
  const pages = Object.keys(S.journal).filter(k => (S.journal[k].note || '').trim()).length;

  let html = `<header class="masthead">
    <div>
      <div class="eyebrow">the desk</div>
      <h1 class="display-sm">settings</h1>
    </div>
  </header><hr class="rule">`;

  html += `<section class="panel">
    <div class="panel-head"><div class="eyebrow">the pen you choose</div></div>
    <div class="inkpick">
      ${INKS.map(i => `<button class="inkswatch ${S.settings.theme === i.id ? 'on' : ''}" data-ink="${i.id}">
        <i style="background:${i.swatch};${i.id === 'night' ? 'box-shadow:0 0 0 1px var(--ink-22), inset 0 0 0 6px #141310' : ''}"></i>
        <span>${i.label}</span></button>`).join('')}
    </div>
  </section>`;

  html += `<section class="panel">
    <div class="panel-head"><div class="eyebrow">the week</div></div>
    <div class="seg">
      <button data-ws="1" class="${S.settings.weekStart === 1 ? 'on' : ''}">starts monday</button>
      <button data-ws="0" class="${S.settings.weekStart === 0 ? 'on' : ''}">starts sunday</button>
    </div>
  </section>`;

  if (habits.length) {
    html += `<section class="panel">
      <div class="panel-head"><div class="eyebrow">your habits</div><div class="note">${habits.length}</div></div>
      ${habits.map(h => `<button class="srow" data-edit="${h.id}">
        <div class="icon-chip">${esc(h.icon || '◦')}</div>
        <div class="srow-t">${esc(h.name)}
          <small>${schedLabel(h)}${h.archived ? ' · archived' : ''}</small></div>
        ${use('i-right', 'srow-chev')}
      </button>`).join('')}
    </section>`;
  }

  if (cloud.can) {
    html += `<section class="panel">
      <div class="panel-head"><div class="eyebrow">recovery code</div><div class="note" id="cloud-status">${esc(cloud.status().text)}</div></div>
      ${cloud.on() ? `
        <div class="note" style="margin-bottom:12px;line-height:1.55">
          With this code your habits come back on any phone. Keep it somewhere that is not this phone.
        </div>
        <button class="codeplate" data-act="code-copy" aria-label="Copy your recovery code">
          <span class="code" id="code-text">${esc(cloud.pretty(cloud.code()))}</span>
          <small>tap to copy</small>
        </button>
        <button class="btn ghost" data-act="code-manage" style="margin-top:8px">Recovery code options</button>`
      : `
        <div class="note" style="margin-bottom:12px;line-height:1.55">
          Turn this on and a locked copy of your habits is kept online, saved again after every
          change. If the phone is lost or the app is removed, the code brings everything back.
          Only the code can open the copy.
        </div>
        <button class="btn" data-act="code-on" style="margin-bottom:8px">Turn on a recovery code</button>
        <button class="btn ghost" data-act="join">I already have a code</button>`}
    </section>`;
  }

  html += `<section class="panel">
    <div class="panel-head"><div class="eyebrow">on this phone</div><div class="note" id="backup-status">${esc(backupStatus())}</div></div>
    <div class="note" style="margin-bottom:12px;line-height:1.55">
      Every mark is written to this phone the instant you make it, in two separate
      places, with a copy of each of the last fourteen days.
      ${cloud.on() ? 'A backup file is a second way to keep a copy yourself.'
        : 'Nothing is sent anywhere. A backup file or a recovery code is what survives losing the phone or removing the app.'}
    </div>
    <button class="btn ${cloud.can ? 'ghost' : ''}" data-act="export" style="margin-bottom:8px">Save a backup file</button>
    <button class="btn ghost" data-act="copy" style="margin-bottom:8px">Copy backup to clipboard</button>
    <button class="btn ghost" data-act="import" style="margin-bottom:8px">Restore from a file</button>
    <button class="btn ghost" data-act="paste" style="margin-bottom:8px">Restore from pasted text</button>
    <button class="btn ghost" data-act="snapshots">Go back to an earlier copy</button>
    <input type="file" id="import-file" accept=".json,application/json,text/plain,.txt" class="hidden">
    <div class="note" id="storage-status" style="margin-top:11px">${persisted ? 'storage · protected from clean-up' : vault.ok ? 'storage · two copies on this device' : 'storage · one copy on this device'}</div>
  </section>`;

  html += `<section class="panel">
    <div class="panel-head"><div class="eyebrow">add to home screen</div></div>
    <div class="note" style="line-height:1.6">
      In Safari, tap the Share button, then <b>Add to Home Screen</b>.
      Daybook then opens full-screen and works with no signal at all.
    </div>
  </section>`;

  html += `<section class="panel">
    <div class="trio">
      <div><span class="n">${habits.length}</span><span class="l">habits</span></div>
      <div><span class="n">${totalMarks}</span><span class="l">marks</span></div>
      <div><span class="n">${pages}</span><span class="l">pages</span></div>
    </div>
  </section>`;

  html += `<section class="panel">
    <button class="btn danger" data-act="wipe">Erase everything</button>
  </section>`;

  html += `<p class="note" style="text-align:center;padding:4px 0 10px">
daybook · no account, no ads, no paywall<br>your habits, readable only by you<br><span id="app-version">version ${APP_VERSION}</span>
  </p>`;
  return html;
}

function schedLabel(h) {
  if (h.kind === 'quit') return 'quitting';
  if (isWeekly(h)) return h.perWeek === 1 ? 'once a week' : `${h.perWeek}\u00d7 a week`;
  return daysLabel(h.days);
}
function daysLabel(days) {
  if (!days || days.length === 7) return 'every day';
  if (days.length === 0) return 'no days';
  const set = new Set(days);
  if (days.length === 5 && [1,2,3,4,5].every(d => set.has(d))) return 'weekdays';
  if (days.length === 2 && set.has(0) && set.has(6)) return 'weekends';
  return orderedDows(S.settings.weekStart).filter(d => set.has(d))
    .map(d => WEEKDAYS[d].slice(0, 3)).join(' · ');
}

/* ---------- 13. sheets ---------- */
let sheetEl = null, scrimEl = null;
function openSheet(html) {
  closeSheet();
  scrimEl = document.createElement('div');
  scrimEl.className = 'scrim';
  scrimEl.addEventListener('click', closeSheet);
  sheetEl = document.createElement('div');
  sheetEl.className = 'sheet';
  sheetEl.innerHTML = `<div class="grabber"></div>` + html;
  document.body.appendChild(scrimEl);
  document.body.appendChild(sheetEl);
  document.body.style.overflow = 'hidden';
}
/* swap a sheet's contents without re-opening it */
function updateSheet(html) {
  if (!sheetEl) return openSheet(html);
  const el = sheetEl, top = el.scrollTop;
  // hold the sheet's height while its contents are swapped, so the scroll
  // position has nowhere to fall to, then put it back exactly where it was
  el.style.minHeight = el.offsetHeight + 'px';
  el.innerHTML = `<div class="grabber"></div>` + html;
  el.scrollTop = top;
  requestAnimationFrame(() => {
    if (sheetEl !== el) return;
    el.style.minHeight = '';
    if (Math.abs(el.scrollTop - top) > 1) el.scrollTop = top;
  });
}
function closeSheet() {
  if (sheetEl) sheetEl.remove();
  if (scrimEl) scrimEl.remove();
  sheetEl = scrimEl = null;
  document.body.style.overflow = '';
}

const ICONS = ['◦','✓︎','☾︎','☀︎','✚','✦','❖','♢','✎︎','✿','☘︎','♫','⚑︎','⌂','☂︎','⚘','◈','⟡','✱','❉','△','⬡','✤','✧'];

let draft = null;
function openHabitEditor(id) {
  const existing = id ? S.habits.find(h => h.id === id) : null;
  draft = existing
    ? JSON.parse(JSON.stringify(existing))
    : { id: null, name: '', note: '', icon: '◦', kind: 'build', days: [0,1,2,3,4,5,6],
        sched: 'days', perWeek: 1, when: 'any', resets: [], createdAt: today(), archived: false };
  renderEditor();
}

function renderEditor(inPlace) {
  const isNew = !draft.id;
  const quit = draft.kind === 'quit';
  let html = `<div class="sheet-head">
    <h2 class="display-sm">${isNew ? 'a new habit' : 'edit habit'}</h2>
    <button class="round" data-act="close-sheet" aria-label="Close">${use('i-x')}</button>
  </div>`;

  html += `<div class="field">
    <div class="seg">
      <button data-kind="build" class="${!quit ? 'on' : ''}">build</button>
      <button data-kind="quit" class="${quit ? 'on' : ''}">quit</button>
    </div>
  </div>`;

  html += `<div class="field">
    <label class="eyebrow">what is it</label>
    <input class="input" id="h-name" value="${esc(draft.name)}" placeholder="${quit ? 'less scrolling' : 'read a little'}" enterkeyhint="done" autocomplete="off">
  </div>`;

  if (!quit) {
    html += `<div class="field">
      <label class="eyebrow">a detail, if you like</label>
      <input class="input" id="h-note" value="${esc(draft.note || '')}" placeholder="20 pages" autocomplete="off">
    </div>`;
  }

  html += `<div class="field">
    <label class="eyebrow">mark</label>
    <div class="iconpick">
      ${ICONS.map(i => `<button data-icon="${esc(i)}" class="${draft.icon === i ? 'on' : ''}">${esc(i)}</button>`).join('')}
    </div>
  </div>`;

  if (!quit) {
    const weekly = draft.sched === 'weekly';
    html += `<div class="field">
      <label class="eyebrow">how often</label>
      <div class="seg" style="margin-bottom:11px">
        <button data-sched="days" class="${!weekly ? 'on' : ''}">certain days</button>
        <button data-sched="weekly" class="${weekly ? 'on' : ''}">times a week</button>
      </div>`;
    if (weekly) {
      html += `<div class="stepper">
          <button data-per="-1" aria-label="Fewer">${use('i-minus')}</button>
          <div class="stepper-read">
            <span class="n">${draft.perWeek}</span>
            <span class="u">${draft.perWeek === 1 ? 'time a week' : 'times a week'}</span>
          </div>
          <button data-per="1" aria-label="More">${use('i-plus')}</button>
        </div>
        <div class="note" style="margin-top:9px">Any days you like — it asks until the week's marks are in, then rests.</div>`;
    } else {
      html += `<div class="daypick">
          ${orderedDows(S.settings.weekStart).map(d =>
            `<button data-day="${d}" class="${draft.days.includes(d) ? 'on' : ''}">${DOW_INITIAL[d]}</button>`).join('')}
        </div>
        <div class="quickdays">
          <button data-preset="all">every day</button>
          <button data-preset="week">weekdays</button>
          <button data-preset="end">weekends</button>
        </div>`;
    }
    html += `</div>`;

    html += `<div class="field">
      <label class="eyebrow">when in the day</label>
      <div class="seg">
        <button data-when="morning" class="${draft.when === 'morning' ? 'on' : ''}">morning</button>
        <button data-when="any" class="${draft.when === 'any' || !draft.when ? 'on' : ''}">anytime</button>
        <button data-when="evening" class="${draft.when === 'evening' ? 'on' : ''}">night</button>
      </div>
    </div>`;
  } else {
    html += `<div class="field">
      <label class="eyebrow">clean since</label>
      <input class="input" type="date" id="h-since" value="${esc(draft.createdAt)}" max="${today()}">
      <div class="note" style="margin-top:7px">Every clean day gets crossed off. If you slip, reset the count — the record keeps the whole story.</div>
    </div>`;
  }

  html += `<button class="btn" data-act="save-habit">${isNew ? 'Start keeping it' : 'Save'}</button>`;
  if (!isNew) {
    html += `<div style="height:9px"></div>
      <button class="btn ghost" data-act="archive-habit">${draft.archived ? 'Unarchive' : 'Archive (keeps the record)'}</button>
      <div style="height:9px"></div>
      <button class="btn danger" data-act="delete-habit">Delete and forget it</button>`;
  }
  inPlace ? updateSheet(html) : openSheet(html);
}

function openHabitDetail(id, inPlace) {
  const h = S.habits.find(x => x.id === id);
  if (!h) return;
  const t = today();
  const quit = h.kind === 'quit';
  const now = new Date();

  const total = totalDone(h);
  const cur = currentStreak(h);
  const best = bestStreak(h);

  let html = `<div class="sheet-head">
    <div style="display:flex;align-items:center;gap:10px;min-width:0">
      <div class="icon-chip">${esc(h.icon || '◦')}</div>
      <h2 class="display-sm" style="overflow-wrap:anywhere">${esc(h.name)}</h2>
    </div>
    <button class="pill" data-edit="${h.id}">edit</button>
  </div>`;

  html += `<section class="panel"><div class="trio">
    <div><span class="n">${cur}</span><span class="l">${quit ? 'days clean' : 'day streak'}</span></div>
    <div><span class="n">${best}</span><span class="l">best</span></div>
    <div><span class="n">${total}</span><span class="l">done</span></div>
  </div></section>`;

  html += `<section class="panel">
    <div class="panel-head">
      <div class="eyebrow">total</div>
      <div class="note">all time</div>
    </div>
    <div class="bigstat" style="margin-bottom:12px"><div class="n">${total}</div><div class="u">days</div></div>
    ${total ? tallyWall(total) : '<div class="note">No marks yet.</div>'}
    ${total > 400 ? '<div class="note" style="margin-top:8px">showing the first 400</div>' : ''}
  </section>`;

  if (quit) {
    html += `<section class="panel">
      <div class="panel-head"><div class="eyebrow">clean since</div><div class="note">${esc(cleanSince(h))}</div></div>
      <div class="note" style="margin-bottom:12px">${h.resets.length ? `${h.resets.length} reset${h.resets.length > 1 ? 's' : ''} on the record · best run ${bestClean(h)} days` : 'No slips on the record.'}</div>
      <button class="btn ghost" data-act="reset-quit" data-id="${h.id}">I slipped — reset the count</button>
    </section>`;
  }

  const yg = yearGrid(h);
  html += `<section class="panel">
    <div class="panel-head"><div class="note">this habit, this year:</div></div>
    ${yg.svg}
    <div class="year-foot"><span>${yg.filledDays} days kept</span><span>${yg.blanks} blank</span></div>
  </section>`;

  html += `<section class="panel">
    <div class="panel-head">
      <div class="display-sm">${MONTHS[now.getMonth()]}</div>
      <div class="note">${mendsLeft()} mend${mendsLeft() === 1 ? '' : 's'} left</div>
    </div>
    ${monthGrid(now.getFullYear(), now.getMonth(), h, true)}
    ${!quit ? '<div class="note" style="margin-top:10px">Tap a missed day to mend it.</div>' : ''}
  </section>`;

  const r30 = quit ? null : habitRate(h, addDays(t, -29), t);
  if (r30 && r30.due) {
    html += `<section class="panel">
      <div class="panel-head"><div class="eyebrow">consistency</div><div class="note">${Math.round(r30.pct * 100)}% · past 30 days</div></div>
      ${consistencyChart(Array.from({ length: 30 }, (_, i) => {
        const end = addDays(t, -(29 - i));
        return habitRate(h, addDays(end, -6), end).pct;
      }))}
      <div class="chart-axis"><span>30d</span><span>now</span></div>
    </section>`;
  }

  inPlace ? updateSheet(html) : openSheet(html);
  sheetEl.dataset.detail = h.id;
}

function openManage() {
  const habits = S.habits;
  let html = `<div class="sheet-head">
    <h2 class="display-sm">your habits</h2>
    <button class="round" data-act="close-sheet" aria-label="Close">${use('i-x')}</button>
  </div>`;
  html += habits.length
    ? `<section class="panel">${habits.map(h => `<button class="srow" data-edit="${h.id}">
        <div class="icon-chip">${esc(h.icon || '\u25e6')}</div>
        <div class="srow-t">${esc(h.name)}
          <small>${schedLabel(h)}${h.archived ? ' \u00b7 archived' : ''}</small></div>
        ${use('i-right', 'srow-chev')}
      </button>`).join('')}</section>`
    : '<div class="note" style="padding:6px 0 18px">Nothing on the page yet.</div>';
  html += `<button class="btn" data-act="new-habit">Add a habit</button>`;
  openSheet(html);
}

function openMendsInfo() {
  openSheet(`<div class="sheet-head">
    <h2 class="display-sm">mends</h2>
    <button class="round" data-act="close-sheet" aria-label="Close">${use('i-x')}</button>
  </div>
  <div class="note" style="font-size:15px;line-height:1.65">
    <p>A mend protects a streak after a missed day — without pretending the day never happened. The miss still shows on the page, drawn hollow.</p>
    <p>You start with three. Each full week you keep everything earns another, up to three at a time.</p>
    <p style="margin-bottom:0">You have <b style="font-style:normal">${mendsLeft()}</b> right now. Open a habit and tap a missed day to use one.</p>
  </div>`);
}

/* ---------- 14. backup ---------- */
function markBackedUp() {
  S.settings.lastBackup = today();
  save();
  if (view === 'settings' || view === 'habits') render();
}
function backupAge() {
  const lb = S.settings.lastBackup;
  return lb ? Math.max(0, daysBetween(lb, today())) : null;
}
function backupStatus() {
  const age = backupAge();
  if (age === null) return 'no backup saved yet';
  if (age === 0) return 'last backup · today';
  if (age === 1) return 'last backup · yesterday';
  return `last backup · ${age} days ago`;
}
/* quiet reminder: a copy off this phone is the one thing storage can't give you */
function backupDue() {
  if (!S.habits.length || cloud.on()) return false;
  const age = backupAge();
  if (age === null) return daysBetween(S.created || today(), today()) >= 7;
  return age >= 30;
}
function downloadFile(text, name) {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
async function exportData() {
  flush();
  const text = JSON.stringify(S, null, 2);
  const name = `daybook-backup-${today()}.json`;
  // on a phone, hand the file to the share sheet so it can go to Files / iCloud
  try {
    if (navigator.canShare && typeof File === 'function') {
      const file = new File([text], name, { type: 'application/json' });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: 'Daybook backup' });
        markBackedUp(); toast('Backup saved');
        return;
      }
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return;        // they closed the sheet
  }
  downloadFile(text, name);
  markBackedUp(); toast('Backup saved');
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch (e) {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e2) {}
    ta.remove();
    return ok;
  }
}
async function copyData() {
  flush();
  if (await copyText(JSON.stringify(S))) { markBackedUp(); toast('Backup copied — paste it somewhere safe'); }
  else toast('Could not copy');
}

/* ---------- 14b. recovery code screens ---------- */
let codeBusy = false;
async function turnOnCode(btn) {
  if (codeBusy) return;
  codeBusy = true;
  const label = btn ? btn.textContent : '';
  if (btn) { btn.textContent = 'Making your code…'; btn.disabled = true; }
  try {
    if (!S.settings.codeAsked) { S.settings.codeAsked = true; save(); }
    await cloud.enable();
    render();
    openCodeSheet(true);
  } catch (e) {
    if (btn) { btn.textContent = label; btn.disabled = false; }
    toast('This browser cannot make a recovery code');
  }
  codeBusy = false;
}
function openCodeSheet(fresh) {
  if (!cloud.on()) return;
  const st = cloud.status();
  openSheet(`<div class="sheet-head">
    <h2 class="display-sm">your recovery code</h2>
    <button class="round" data-act="close-sheet" aria-label="Close">${use('i-x')}</button>
  </div>
  <button class="codeplate big" data-act="code-copy" aria-label="Copy your recovery code">
    <span class="code">${esc(cloud.pretty(cloud.code()))}</span>
    <small>tap to copy</small>
  </button>
  <div class="note" style="margin:14px 0;line-height:1.55">
    Screenshot this or write it down, and keep it somewhere that is not this phone.
    It is the only way back in. Nobody else can read your habits, so nobody can look the code up or reset it for you.
  </div>
  ${st.state === 'saved' ? '' : `<div class="note" style="margin-bottom:14px">${esc(st.state === 'saving' ? 'Saving the first copy…' : 'Not saved online yet — it will be as soon as there is a signal.')}</div>`}
  ${fresh ? `<button class="btn" data-act="close-sheet">I have saved it</button>` : `
    <button class="btn ghost" data-act="code-sync" style="margin-bottom:8px">Save online now</button>
    <button class="btn ghost" data-act="join" style="margin-bottom:8px">Use a different code</button>
    <button class="btn danger" data-act="code-off">Turn off and delete the online copy</button>`}`);
}
function openJoin() {
  openSheet(`<div class="sheet-head">
    <h2 class="display-sm">get your habits back</h2>
    <button class="round" data-act="close-sheet" aria-label="Close">${use('i-x')}</button>
  </div>
  <div class="note" style="margin-bottom:11px">Type your recovery code. Capitals and dashes do not matter.</div>
  <input class="input code-input" id="join-code" placeholder="XXXX-XXXX-XXXX" maxlength="24"
    autocapitalize="characters" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="go">
  <div class="note" id="join-msg" style="min-height:20px;margin:9px 0 11px"></div>
  <button class="btn" data-act="join-go">Get my habits back</button>`);
  const inp = $('#join-code'); if (inp) inp.focus();
}
async function joinGo() {
  if (codeBusy) return;
  const inp = $('#join-code'), msg = $('#join-msg'), btn = $('[data-act="join-go"]');
  const say = t => { if (msg) msg.textContent = t; };
  const text = inp ? inp.value : '';
  if (!cloud.valid(text)) {
    say(cloud.clean(text).length < CODE_LEN ? 'The code is twelve letters and numbers.' : 'That does not look like a recovery code — check each letter.');
    return;
  }
  if (cloud.on() && cloud.clean(text) === cloud.code()) { say('That is the code this phone already uses.'); return; }
  codeBusy = true;
  if (btn) { btn.textContent = 'Looking…'; btn.disabled = true; }
  say('');
  let found = null, failed = false;
  try { found = await cloud.find(text); } catch (e) { failed = true; }
  codeBusy = false;
  if (btn && btn.isConnected) { btn.textContent = 'Get my habits back'; btn.disabled = false; }
  if (failed) { say(navigator.onLine === false ? 'No signal — try again when you are online.' : 'Could not open a copy with that code. Check each letter, and your signal.'); return; }
  if (!found) { say('Nothing is saved under that code. Check each letter.'); return; }
  const n = found.book.data.habits.length;
  if (hasData(S) && !confirm(`Replace what is on this phone with the saved copy (${n} habit${n === 1 ? '' : 's'})? What is here now is kept as an earlier copy.`)) return;
  cloud.adopt(found);
  closeSheet(); view = 'habits'; cursorDate = today(); render();
  toast(`Welcome back — ${n} habit${n === 1 ? '' : 's'}`);
}
async function turnOffCode() {
  if (!confirm('Stop saving online and delete the online copy? Your habits stay on this phone.')) return;
  const ok = await cloud.disable();
  if (!ok) { toast('Could not reach the online copy — try again with a signal'); return; }
  closeSheet(); render(); toast('Recovery code turned off');
}

/* replace what is here with a backup, keeping a copy of what it replaces */
function parseBackup(text) {
  const data = JSON.parse(String(text).trim());
  if (!data || typeof data !== 'object' || !Array.isArray(data.habits)) throw new Error('not a Daybook backup');
  return data;
}
function adopt(data, label) {
  if (hasData(S)) vault.keep(JSON.stringify(S), label || 'before a restore');
  S = migrate(data);
  save(); applyTheme(); closeSheet(); render();
  toast(`Restored — ${S.habits.length} habit${S.habits.length === 1 ? '' : 's'}`);
}
function importData(file) {
  const fr = new FileReader();
  fr.onload = () => {
    let data;
    try { data = parseBackup(fr.result); }
    catch (e) { toast('That file is not a Daybook backup'); return; }
    if (hasData(S) && !confirm('Replace everything on this device with the backup?')) return;
    adopt(data, 'before restoring a file');
  };
  fr.onerror = () => toast('Could not read that file');
  fr.readAsText(file);
}
function openPasteRestore() {
  openSheet(`<div class="sheet-head">
    <h2 class="display-sm">paste a backup</h2>
    <button class="round" data-act="close-sheet" aria-label="Close">${use('i-x')}</button>
  </div>
  <div class="note" style="margin-bottom:11px">Paste the text you got from “Copy backup to clipboard”.</div>
  <textarea class="input paste-box" id="paste-box" placeholder="{ &quot;v&quot;: 1, … }" spellcheck="false" autocapitalize="off" autocomplete="off"></textarea>
  <div style="height:11px"></div>
  <button class="btn" data-act="paste-go">Restore from this</button>`);
}
function pasteRestore() {
  const box = $('#paste-box');
  const text = box ? box.value : '';
  if (!text.trim()) { toast('Paste the backup text first'); return; }
  let data;
  try { data = parseBackup(text); }
  catch (e) { toast('That is not a Daybook backup'); return; }
  if (hasData(S) && !confirm('Replace everything on this device with the backup?')) return;
  adopt(data, 'before restoring pasted text');
}
async function openSnapshots() {
  openSheet(`<div class="sheet-head">
    <h2 class="display-sm">earlier copies</h2>
    <button class="round" data-act="close-sheet" aria-label="Close">${use('i-x')}</button>
  </div><div class="note">Looking…</div>`);
  flush();
  let list = [];
  try { await vault.idle(); list = await vault.list(); } catch (e) {}
  list = (list || []).filter(s => s.data);
  if (!sheetEl) return;
  const fmt = s => {
    const d = new Date(s.savedAt);
    let time;                                       // the phone's own clock style: 9:41 pm or 21:41
    try { time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).toLowerCase(); }
    catch (e) { time = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
    return `${d.getDate()} ${MONTHS[d.getMonth()]} · ${time}`;
  };
  const rows = list.map(s => `<button class="srow" data-snap="${esc(s.key)}">
      <div class="srow-t">${esc(s.label || fmt(s))}
        <small>${s.label ? esc(fmt(s)) + ' · ' : ''}${s.habits} habit${s.habits === 1 ? '' : 's'} · ${s.marks} mark${s.marks === 1 ? '' : 's'}</small></div>
      ${use('i-right', 'srow-chev')}
    </button>`).join('');
  updateSheet(`<div class="sheet-head">
    <h2 class="display-sm">earlier copies</h2>
    <button class="round" data-act="close-sheet" aria-label="Close">${use('i-x')}</button>
  </div>
  <div class="note" style="margin-bottom:10px">Daybook keeps the last state of each of the past fourteen days on this device, and a copy from before any restore. Tap one to go back to it.</div>
  ${rows ? `<section class="panel">${rows}</section>` : '<div class="note">Nothing kept yet — copies appear once you have habits.</div>'}`);
}
async function restoreSnapshot(key) {
  let rec = null;
  try { rec = await vault.get(key); } catch (e) {}
  let data = null;
  try { data = rec && parseBackup(rec.json); } catch (e) {}
  if (!data) { toast('That copy could not be read'); return; }
  if (!confirm('Go back to this copy? What is here now is kept as an earlier copy too.')) return;
  adopt(data, 'before going back');
}
function eraseEverything() {
  cloud.destroy();                                  // the online copy goes too
  S = DEFAULTS();
  try { localStorage.removeItem(RESCUE); localStorage.removeItem(REVIEW); } catch (e) {}
  vault.wipe();
  save(); applyTheme(); render();
}

/* ---------- 15. render ---------- */
let shownView = null;
function render() {
  const app = $('#app');
  // the page itself is what scrolls: redrawing the same screen must leave it
  // exactly where it was, and a different screen starts from its top
  const sameView = shownView === view;
  const y = window.scrollY;
  app.innerHTML =
      view === 'habits'   ? viewHabits()
    : view === 'journal'  ? viewJournal()
    : view === 'stats'    ? viewStats()
    :                       viewSettings();
  renderTabs();
  shownView = view;
  if (!sameView) window.scrollTo(0, 0);
  else if (Math.abs(window.scrollY - y) > 1) window.scrollTo(0, y);
}

/* ---------- 16. events ---------- */
document.addEventListener('click', e => {
  const hit = sel => e.target.closest(sel);

  // tabs
  const tab = hit('[data-tab]');
  if (tab) {
    const again = view === tab.dataset.tab;
    view = tab.dataset.tab; render();
    if (again) window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }

  // check off a habit
  const chk = hit('[data-check]');
  if (chk) {
    e.stopPropagation();
    const h = S.habits.find(x => x.id === chk.dataset.check);
    if (!h) return;
    const k = chk.dataset.date;
    const wasDone = isDone(h, k);
    toggle(h, k);
    if (!wasDone && navigator.vibrate) navigator.vibrate(8);
    render();
    const again = document.querySelector(`[data-check="${h.id}"]`);
    if (again && !wasDone) { again.classList.add('pop'); setTimeout(() => again.classList.remove('pop'), 360); }
    return;
  }

  // quit habit: tapping the circle offers a reset
  const slip = hit('[data-slip]');
  if (slip) {
    e.stopPropagation();
    const h = S.habits.find(x => x.id === slip.dataset.slip);
    if (h) openHabitDetail(h.id);
    return;
  }

  const resetBtn = hit('[data-act="reset-quit"]');
  if (resetBtn) {
    const h = S.habits.find(x => x.id === resetBtn.dataset.id);
    if (!h) return;
    if (!confirm('Reset the count to zero? The previous run stays on the record.')) return;
    if (!h.resets.includes(today())) h.resets.push(today());
    save(); closeSheet(); render();
    toast('Reset — the count starts again tomorrow');
    return;
  }

  // mend a missed day
  const mend = hit('[data-mendday]');
  if (mend && sheetEl && sheetEl.dataset.detail) {
    const h = S.habits.find(x => x.id === sheetEl.dataset.detail);
    const k = mend.dataset.mendday;
    if (!h) return;
    if (isMended(h, k)) {
      removeMend(h, k); toast('Mend taken back');
    } else {
      if (mendsLeft() <= 0) { toast('No mends left — keep a full week to earn one'); return; }
      if (!confirm(`Use a mend on ${k}? The miss still shows, but the streak holds.`)) return;
      applyMend(h, k);
    }
    render(); openHabitDetail(h.id, true);
    return;
  }

  const edit = hit('[data-edit]');
  if (edit) { openHabitEditor(edit.dataset.edit); return; }

  // open a habit
  const card = hit('[data-habit]');
  if (card) { openHabitDetail(card.dataset.habit); return; }

  // day navigation
  if (hit('[data-act="prev-day"]')) { cursorDate = addDays(cursorDate, -1); render(); return; }
  if (hit('[data-act="next-day"]')) {
    if (cursorDate < today()) { cursorDate = addDays(cursorDate, 1); render(); }
    return;
  }
  if (hit('[data-act="go-today"]')) { cursorDate = today(); render(); return; }
  const jump = hit('[data-jump]');
  if (jump) { cursorDate = jump.dataset.jump; render(); return; }

  if (hit('[data-act="new-habit"]'))  { openHabitEditor(null); return; }
  if (hit('[data-act="close-sheet"]')) { closeSheet(); return; }
  if (hit('[data-act="about-mends"]')) { openMendsInfo(); return; }
  if (hit('[data-act="manage"]')) { openManage(); return; }

  // editor controls
  const kind = hit('[data-kind]');
  if (kind && draft) { captureEditor(); draft.kind = kind.dataset.kind; renderEditor(true); return; }
  const icon = hit('[data-icon]');
  if (icon && draft) { draft.icon = icon.dataset.icon; captureEditor(); renderEditor(true); return; }
  const day = hit('[data-day]');
  if (day && draft) {
    const d = Number(day.dataset.day);
    draft.days = draft.days.includes(d) ? draft.days.filter(x => x !== d) : draft.days.concat(d).sort();
    captureEditor(); renderEditor(true); return;
  }
  const schedBtn = hit('[data-sched]');
  if (schedBtn && draft) { draft.sched = schedBtn.dataset.sched; captureEditor(); renderEditor(true); return; }
  const per = hit('[data-per]');
  if (per && draft) {
    draft.perWeek = clamp(draft.perWeek + Number(per.dataset.per), 1, 6);
    captureEditor(); renderEditor(true); return;
  }
  const whenBtn = hit('[data-when]');
  if (whenBtn && draft) { draft.when = whenBtn.dataset.when; captureEditor(); renderEditor(true); return; }
  const preset = hit('[data-preset]');
  if (preset && draft) {
    draft.days = preset.dataset.preset === 'all' ? [0,1,2,3,4,5,6]
      : preset.dataset.preset === 'week' ? [1,2,3,4,5] : [0,6];
    captureEditor(); renderEditor(true); return;
  }
  if (hit('[data-act="save-habit"]')) { saveHabit(); return; }
  if (hit('[data-act="archive-habit"]')) {
    const h = S.habits.find(x => x.id === draft.id);
    if (h) { h.archived = !h.archived; save(); }
    closeSheet(); render(); return;
  }
  if (hit('[data-act="delete-habit"]')) {
    if (!confirm('Delete this habit and every mark on it? This cannot be undone.')) return;
    S.habits = S.habits.filter(x => x.id !== draft.id);
    delete S.log[draft.id]; delete S.mended[draft.id];
    save(); closeSheet(); render(); toast('Deleted');
    return;
  }

  // journal
  const g = hit('[data-goal]');
  if (g) {
    const j = ensureJournal(cursorDate);
    const goal = j.goals.find(x => x.id === g.dataset.goal);
    if (goal) { goal.done = !goal.done; save(); render(); }
    return;
  }
  const gd = hit('[data-goaldel]');
  if (gd) {
    const j = ensureJournal(cursorDate);
    j.goals = j.goals.filter(x => x.id !== gd.dataset.goaldel);
    save(); render(); return;
  }

  // settings
  const ink = hit('[data-ink]');
  if (ink) { S.settings.theme = ink.dataset.ink; save(); applyTheme(); render(); return; }
  const ws = hit('[data-ws]');
  if (ws) { S.settings.weekStart = Number(ws.dataset.ws); save(); render(); return; }

  if (hit('[data-act="export"]')) { exportData(); return; }
  if (hit('[data-act="copy"]'))   { copyData(); return; }
  if (hit('[data-act="import"]')) { $('#import-file').click(); return; }
  if (hit('[data-act="paste"]')) { openPasteRestore(); return; }
  if (hit('[data-act="paste-go"]')) { pasteRestore(); return; }
  if (hit('[data-act="snapshots"]')) { openSnapshots(); return; }
  const snap = hit('[data-snap]');
  if (snap) { restoreSnapshot(snap.dataset.snap); return; }
  if (hit('[data-act="backup-now"]')) { exportData(); return; }
  const codeOn = hit('[data-act="code-on"]');
  if (codeOn) { turnOnCode(codeOn); return; }
  if (hit('[data-act="code-later"]')) { S.settings.codeAsked = true; save(); render(); return; }
  if (hit('[data-act="code-copy"]')) {
    copyText(cloud.pretty(cloud.code())).then(ok => toast(ok ? 'Code copied — keep it somewhere safe' : 'Could not copy — write it down instead'));
    return;
  }
  if (hit('[data-act="code-manage"]')) { openCodeSheet(false); return; }
  if (hit('[data-act="code-off"]')) { turnOffCode(); return; }
  if (hit('[data-act="code-sync"]')) {
    toast('Saving online…');
    cloud.sync().then(() => { render(); if (cloud.status().state === 'saved') toast('Saved online'); });
    return;
  }
  if (hit('[data-act="join"]')) { openJoin(); return; }
  if (hit('[data-act="join-go"]')) { joinGo(); return; }
  if (hit('[data-act="review-done"]')) { closeReview(); render(); return; }
  if (hit('[data-act="wipe"]')) {
    if (!confirm(cloud.on() ? 'Erase every habit, mark and journal page on this device, and the online copy?'
      : 'Erase every habit, mark and journal page on this device?')) return;
    if (!confirm('Really erase everything? There is no undo.')) return;
    eraseEverything(); toast('A clean page');
    return;
  }
  if (hit('[data-act="share"]')) { shareProgress(); return; }
});

function ensureJournal(k) {
  if (!S.journal[k]) S.journal[k] = { note: '', goals: [] };
  if (!Array.isArray(S.journal[k].goals)) S.journal[k].goals = [];
  return S.journal[k];
}

function captureEditor() {
  const n = $('#h-name'); if (n) draft.name = n.value;
  const d = $('#h-note'); if (d) draft.note = d.value;
  const s = $('#h-since'); if (s && s.value) draft.createdAt = s.value;
}

function saveHabit() {
  captureEditor();
  const name = (draft.name || '').trim();
  if (!name) { toast('Give it a name'); const n = $('#h-name'); if (n) n.focus(); return; }
  if (draft.kind === 'build' && draft.sched !== 'weekly' && !draft.days.length) {
    toast('Pick at least one day'); return;
  }
  if (draft.sched === 'weekly') draft.days = [0,1,2,3,4,5,6];
  draft.name = name;
  if (!draft.sched) draft.sched = 'days';
  if (!draft.perWeek) draft.perWeek = 1;
  if (!draft.when) draft.when = 'any';
  if (draft.id) {
    const i = S.habits.findIndex(x => x.id === draft.id);
    if (i > -1) S.habits[i] = Object.assign(S.habits[i], draft);
  } else {
    draft.id = uid();
    if (draft.kind === 'quit') draft.days = [0,1,2,3,4,5,6];
    S.habits.push(draft);
  }
  save(); closeSheet(); view = 'habits'; render();
  toast('Kept on the page');
}

/* journal typing */
document.addEventListener('input', e => {
  if (e.target.id === 'journal-note') {
    ensureJournal(cursorDate).note = e.target.value;
    saveSoon();
    const wc = $('#word-count'); if (wc) wc.textContent = wordCount(e.target.value);
  }
});
document.addEventListener('blur', e => {
  const gt = e.target.closest && e.target.closest('[data-goaltext]');
  if (gt) {
    const j = ensureJournal(cursorDate);
    const goal = j.goals.find(x => x.id === gt.dataset.goaltext);
    if (goal) { goal.text = gt.textContent.trim(); save(); }
  }
}, true);
document.addEventListener('keydown', e => {
  if (e.target.id === 'new-goal' && e.key === 'Enter') {
    e.preventDefault();
    if (!addGoalFrom(e.target)) return;
    const inp = $('#new-goal'); if (inp) inp.focus();
  }
  if (e.target.closest && e.target.closest('[data-goaltext]') && e.key === 'Enter') {
    e.preventDefault(); e.target.blur();
  }
  if (e.target.id === 'join-code' && e.key === 'Enter') { e.preventDefault(); joinGo(); }
  if (e.key === 'Escape' && sheetEl) closeSheet();
});
/* adding a goal must not depend on the keyboard sending Enter */
function addGoalFrom(input) {
  const text = (input.value || '').trim();
  if (!text) return false;
  ensureJournal(cursorDate).goals.push({ id: uid(), text, done: false });
  input.value = '';
  save(); render();
  return true;
}
document.addEventListener('change', e => {
  if (e.target.id === 'new-goal') { addGoalFrom(e.target); return; }
  if (e.target.id === 'import-file' && e.target.files && e.target.files[0]) {
    importData(e.target.files[0]);
    e.target.value = '';
  }
  if (e.target.id === 'h-since' && draft) draft.createdAt = e.target.value;
});

function shareProgress() {
  const t = today();
  const r = rangeRate(addDays(t, -29), t);
  const lines = [
    `daybook · ${t}`,
    `${Math.round(r.pct * 100)}% kept over 30 days`,
    ...activeHabits().map(h => `${h.icon || '◦'} ${h.name} — ${currentStreak(h)} days`)
  ];
  const text = lines.join('\n');
  if (navigator.share) navigator.share({ text }).catch(() => {});
  else { navigator.clipboard && navigator.clipboard.writeText(text); toast('Copied'); }
}

/* ---------- 17. boot ---------- */
let dayShown = today();          // the calendar day the app last drew as "today"
function rollDay() {
  const t = today();
  if (t === dayShown) return false;
  if (cursorDate === dayShown) cursorDate = t;   // follow midnight only if they were on today
  dayShown = t;
  return true;
}
function boot() {
  load();
  applyTheme();
  cursorDate = dayShown = today();
  render();
  if (hasData(S)) askToPersist();
  // heal the two on-device copies first, then compare with the online one
  reconcile().catch(() => {}).then(() => cloud.start()).catch(() => {}).then(() => {
    if (cloud.on() && view === 'settings') render();
  });
  window.addEventListener('online', () => cloud.returning());

  // roll the page over at midnight
  setInterval(() => {
    if (document.visibilityState === 'visible' && rollDay()) render();
  }, 30000);

  // leaving the app: nothing may still be waiting to be written
  const goingAway = () => { flush(); cloud.leaving(); };
  window.addEventListener('pagehide', goingAway);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') { goingAway(); return; }
    let raw = null;
    try { raw = localStorage.getItem(STORE); } catch (e) {}
    if (raw === null && hasData(S)) {
      save();                                    // the store was emptied behind our back: put it back
    } else if (raw !== null && raw !== lastWritten) {
      load(); applyTheme(); rollDay(); render(); // another tab changed things
    } else if (rollDay()) {
      render();
    }
    cloud.returning();
  });

  if ('serviceWorker' in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      // a new version took over: load it now rather than on the next launch
      if (!hadController || reloaded) return;
      reloaded = true; flush(); location.reload();
    });
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').then(reg => {
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') reg.update().catch(() => {});
        });
      }).catch(() => {});
    });
  }
}

/* expose a little surface for tests */
window.Daybook = {
  get state() { return S; },
  set state(v) { S = migrate(v); save(); render(); },
  version: APP_VERSION, vault, cloud, habitDay, showingUp, backupDue, weekReview, reviewDue,
  idle() { flush(); return vault.idle(); },
  get recoveredFrom() { return recoveredFrom; },
  currentStreak, bestStreak, dayStats, rangeRate, daysClean, bestClean,
  mendsLeft, today, addDays, render,
  go(v) { view = v; render(); },
  reset() { eraseEverything(); return vault.idle(); }
};

boot();
})();
