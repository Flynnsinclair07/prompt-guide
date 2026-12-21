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
const STORE = 'daybook.v1';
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

function load() {
  try {
    const raw = localStorage.getItem(STORE);
    if (raw) S = migrate(JSON.parse(raw));
  } catch (e) { console.warn('could not read save', e); }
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
let saveTimer = null;
function save(immediate) {
  clearTimeout(saveTimer);
  const write = () => {
    try { localStorage.setItem(STORE, JSON.stringify(S)); }
    catch (e) { toast('Could not save — storage may be full'); }
  };
  immediate ? write() : (saveTimer = setTimeout(write, 180));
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
function dayStats(k) {
  let due = 0, kept = 0;
  for (const h of activeHabits()) {
    if (h.createdAt > k) continue;
    if (!isScheduled(h, k)) continue;
    due++;
    if (counts(h, k)) kept++;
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
/* three to begin with, one more for each clean full week, never more than three */
function mendsEarned() {
  if (!activeHabits().length) return 0;
  const t = today();
  const ws = S.settings.weekStart;
  let earned = 0;
  let cursor = weekOf(S.created || t, ws)[0];
  let guard = 0;
  while (guard++ < 400) {
    const week = weekOf(cursor, ws);
    if (week[6] >= t) break;                       // only complete past weeks
    const r = (() => {
      let due = 0, kept = 0;
      for (const k of week) { const d = dayStats(k); due += d.due; kept += d.kept; }
      return { due, kept };
    })();
    if (r.due > 0 && r.kept === r.due) earned++;
    cursor = addDays(week[0], 7);
  }
  return earned;
}
function mendsUsed() {
  let n = 0;
  for (const id in S.mended) n += Object.keys(S.mended[id]).length;
  return n;
}
function mendsLeft() { return clamp(3 + mendsEarned() - mendsUsed(), 0, 3); }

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
          pct = isScheduled(habit, k) ? (counts(habit, k) ? 1 : 0) : -1;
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
      if (!isScheduled(habit, k) || k < habit.createdAt) cls += ' blank';
      else if (isDone(habit, k)) cls += ' full';
      else if (isMended(habit, k)) cls += ' partial';
    } else {
      const s = dayStats(k);
      if (!s.due) cls += ' blank';
      else if (s.pct === 1) cls += ' full';
      else if (s.pct > 0) cls += ' partial';
    }
    if (k === t) cls += ' today';
    const tappable = onTapMissed && habit && k <= t && k >= habit.createdAt &&
      isScheduled(habit, k) && !isDone(habit, k);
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
  const stats = dayStats(k);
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
      <div class="note">${list.length ? `showing up · ${bestOverallStreak()} days` : 'a clean page'}</div>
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

  if (!list.length) {
    html += `<div class="empty">
      <div class="display-sm">Start with one habit.</div>
      <p class="note">Make the first mark.</p>
      <div style="height:22px"></div>
      <button class="btn" data-act="new-habit" style="max-width:220px;margin:0 auto">Add a habit</button>
    </div>`;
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
  return html;
}

function bestOverallStreak() {
  return activeHabits().reduce((m, h) => Math.max(m, currentStreak(h)), 0);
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
      <div class="note">${k === t ? 'today' : esc(WEEKDAYS[d.getDay()])}</div>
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
      <div class="note">${j.note ? `${j.note.trim().split(/\s+/).length} words` : 'a few lines'}</div>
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
        <div class="note">${bestOverallStreak()} day streak</div>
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

  html += `<section class="panel">
    <div class="panel-head"><div class="eyebrow">backup</div></div>
    <div class="note" style="margin-bottom:12px">
      Everything lives on this device only — nothing is sent anywhere.
      Keep a copy somewhere safe.
    </div>
    <button class="btn ghost" data-act="export" style="margin-bottom:8px">Export a backup file</button>
    <button class="btn ghost" data-act="copy" style="margin-bottom:8px">Copy backup to clipboard</button>
    <button class="btn ghost" data-act="import">Restore from a backup</button>
    <input type="file" id="import-file" accept="application/json,.json" class="hidden">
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
    daybook · no account, no ads, no paywall<br>made for one phone, yours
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

function renderEditor() {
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
  openSheet(html);
}

function openHabitDetail(id) {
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

  openSheet(html);
  sheetEl.dataset.habit = h.id;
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
function exportData() {
  const blob = new Blob([JSON.stringify(S, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `daybook-backup-${today()}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast('Backup saved');
}
async function copyData() {
  const text = JSON.stringify(S);
  try {
    await navigator.clipboard.writeText(text);
    toast('Backup copied to clipboard');
  } catch (e) {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast('Backup copied'); }
    catch (e2) { toast('Could not copy'); }
    ta.remove();
  }
}
function importData(file) {
  const fr = new FileReader();
  fr.onload = () => {
    try {
      const data = JSON.parse(String(fr.result));
      if (!data || typeof data !== 'object' || !Array.isArray(data.habits))
        throw new Error('not a Daybook backup');
      if (!confirm('Replace everything on this device with the backup?')) return;
      S = migrate(data);
      save(true); applyTheme(); render();
      toast(`Restored — ${S.habits.length} habits`);
    } catch (e) {
      toast('That file is not a Daybook backup');
    }
  };
  fr.onerror = () => toast('Could not read that file');
  fr.readAsText(file);
}

/* ---------- 15. render ---------- */
function render() {
  const app = $('#app');
  const scrollTop = app.scrollTop;
  app.innerHTML =
      view === 'habits'   ? viewHabits()
    : view === 'journal'  ? viewJournal()
    : view === 'stats'    ? viewStats()
    :                       viewSettings();
  renderTabs();
  app.scrollTop = scrollTop;
}

/* ---------- 16. events ---------- */
document.addEventListener('click', e => {
  const hit = sel => e.target.closest(sel);

  // tabs
  const tab = hit('[data-tab]');
  if (tab) { view = tab.dataset.tab; if (view === 'habits' || view === 'journal') {} render(); return; }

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
    save(true); closeSheet(); render();
    toast('Reset — the count starts again tomorrow');
    return;
  }

  // mend a missed day
  const mend = hit('[data-mendday]');
  if (mend && sheetEl && sheetEl.dataset.habit) {
    const h = S.habits.find(x => x.id === sheetEl.dataset.habit);
    const k = mend.dataset.mendday;
    if (!h) return;
    if (isMended(h, k)) {
      removeMend(h, k); toast('Mend taken back');
    } else {
      if (mendsLeft() <= 0) { toast('No mends left — keep a full week to earn one'); return; }
      if (!confirm(`Use a mend on ${k}? The miss still shows, but the streak holds.`)) return;
      applyMend(h, k);
    }
    openHabitDetail(h.id); render();
    return;
  }

  // open a habit
  const card = hit('[data-habit]');
  if (card) { openHabitDetail(card.dataset.habit); return; }

  const edit = hit('[data-edit]');
  if (edit) { openHabitEditor(edit.dataset.edit); return; }

  // day navigation
  if (hit('[data-act="prev-day"]')) { cursorDate = addDays(cursorDate, -1); render(); return; }
  if (hit('[data-act="next-day"]')) {
    if (cursorDate < today()) { cursorDate = addDays(cursorDate, 1); render(); }
    return;
  }
  const jump = hit('[data-jump]');
  if (jump) { cursorDate = jump.dataset.jump; render(); return; }

  if (hit('[data-act="new-habit"]'))  { openHabitEditor(null); return; }
  if (hit('[data-act="close-sheet"]')) { closeSheet(); return; }
  if (hit('[data-act="about-mends"]')) { openMendsInfo(); return; }
  if (hit('[data-act="manage"]')) { openManage(); return; }

  // editor controls
  const kind = hit('[data-kind]');
  if (kind && draft) { draft.kind = kind.dataset.kind; renderEditor(); return; }
  const icon = hit('[data-icon]');
  if (icon && draft) { draft.icon = icon.dataset.icon; captureEditor(); renderEditor(); return; }
  const day = hit('[data-day]');
  if (day && draft) {
    const d = Number(day.dataset.day);
    draft.days = draft.days.includes(d) ? draft.days.filter(x => x !== d) : draft.days.concat(d).sort();
    captureEditor(); renderEditor(); return;
  }
  const schedBtn = hit('[data-sched]');
  if (schedBtn && draft) { draft.sched = schedBtn.dataset.sched; captureEditor(); renderEditor(); return; }
  const per = hit('[data-per]');
  if (per && draft) {
    draft.perWeek = clamp(draft.perWeek + Number(per.dataset.per), 1, 6);
    captureEditor(); renderEditor(); return;
  }
  const whenBtn = hit('[data-when]');
  if (whenBtn && draft) { draft.when = whenBtn.dataset.when; captureEditor(); renderEditor(); return; }
  const preset = hit('[data-preset]');
  if (preset && draft) {
    draft.days = preset.dataset.preset === 'all' ? [0,1,2,3,4,5,6]
      : preset.dataset.preset === 'week' ? [1,2,3,4,5] : [0,6];
    captureEditor(); renderEditor(); return;
  }
  if (hit('[data-act="save-habit"]')) { saveHabit(); return; }
  if (hit('[data-act="archive-habit"]')) {
    const h = S.habits.find(x => x.id === draft.id);
    if (h) { h.archived = !h.archived; save(true); }
    closeSheet(); render(); return;
  }
  if (hit('[data-act="delete-habit"]')) {
    if (!confirm('Delete this habit and every mark on it? This cannot be undone.')) return;
    S.habits = S.habits.filter(x => x.id !== draft.id);
    delete S.log[draft.id]; delete S.mended[draft.id];
    save(true); closeSheet(); render(); toast('Deleted');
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
  if (ink) { S.settings.theme = ink.dataset.ink; save(true); applyTheme(); render(); return; }
  const ws = hit('[data-ws]');
  if (ws) { S.settings.weekStart = Number(ws.dataset.ws); save(true); render(); return; }

  if (hit('[data-act="export"]')) { exportData(); return; }
  if (hit('[data-act="copy"]'))   { copyData(); return; }
  if (hit('[data-act="import"]')) { $('#import-file').click(); return; }
  if (hit('[data-act="wipe"]')) {
    if (!confirm('Erase every habit, mark and journal page on this device?')) return;
    if (!confirm('Really erase everything? There is no undo.')) return;
    S = DEFAULTS(); save(true); applyTheme(); render(); toast('A clean page');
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
  save(true); closeSheet(); view = 'habits'; render();
  toast('Kept on the page');
}

/* journal typing */
document.addEventListener('input', e => {
  if (e.target.id === 'journal-note') {
    ensureJournal(cursorDate).note = e.target.value;
    save();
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
    const text = e.target.value.trim();
    if (!text) return;
    ensureJournal(cursorDate).goals.push({ id: uid(), text, done: false });
    save(true); render();
    const inp = $('#new-goal'); if (inp) inp.focus();
  }
  if (e.target.closest && e.target.closest('[data-goaltext]') && e.key === 'Enter') {
    e.preventDefault(); e.target.blur();
  }
  if (e.key === 'Escape' && sheetEl) closeSheet();
});
document.addEventListener('change', e => {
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
function boot() {
  load();
  applyTheme();
  cursorDate = today();
  render();

  // roll the page over at midnight
  setInterval(() => {
    if (cursorDate !== today() && document.visibilityState === 'visible') {
      const wasOnToday = true;
      cursorDate = today();
      render();
    }
  }, 60000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { load(); applyTheme(); render(); }
  });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    });
  }
}

/* expose a little surface for tests */
window.Daybook = {
  get state() { return S; },
  set state(v) { S = migrate(v); save(true); render(); },
  currentStreak, bestStreak, dayStats, rangeRate, daysClean, bestClean,
  mendsLeft, today, addDays, render,
  go(v) { view = v; render(); },
  reset() { S = DEFAULTS(); save(true); render(); }
};

boot();
})();
