// The calendar (month grid), week view and day view, plus the side panel and day sheet. One component serves every role:
//   mode 'manager'  project manager / admin: sees everything, reviews entries, manages deadlines
//   mode 'member'   team member: logs own work, sees approved work of the team plus own pending/rejected
//   mode 'viewer'   stakeholder: read-only. Sees approved work and the team record (missed days, leave), never remarks or reasons
//   mode 'public'   shared link: read-only, approved summaries only, no record
//
// The point of the interface is accountability: every working day gets a status for every person, drawn the same way in the
// month, week and day views, and the totals ("the record") sit above the calendar where nobody can miss them.
import {
  h, icon, MONTHS, DAYS, WEEK, tagDefs, tagPillFor, keyOf, parseKey, todayKey, addDays, relDays, shortDate, fmtTime, toast, download,
  armedButton, memberStyle, field, empty, add,
} from './util.js';

// How a day is shown, everywhere. Colour is never the only cue: each status also has a glyph and a word.
const ST = {
  done: { glyph: '✓', label: 'Delivered' },
  review: { glyph: '…', label: 'In review' },
  changes: { glyph: '!', label: 'Changes requested', short: 'Changes' },
  missed: { glyph: '✕', label: 'Missed' },
  open: { glyph: '○', label: 'Not logged yet', short: 'Not yet' },
  leave: { glyph: 'L', label: 'On leave' },
  holiday: { glyph: 'H', label: 'Holiday' },
};
const ST_ORDER = Object.keys(ST);

function gridRange(y, m) {
  const first = new Date(y, m, 1);
  const off = (first.getDay() + 6) % 7;
  const dim = new Date(y, m + 1, 0).getDate();
  return { start: new Date(y, m, 1 - off), weeks: Math.ceil((off + dim) / 7) };
}

const VIEWS = [['month', 'Month'], ['week', 'Week'], ['day', 'Today']];
const startOfWeek = (d) => addDays(d, -((d.getDay() + 6) % 7)); // weeks run Monday to Sunday
function savedView() {
  try { const v = localStorage.getItem('push.view'); return VIEWS.some((x) => x[0] === v) ? v : 'week'; } catch (e) { return 'week'; }
}

export function mountDashboard(root, { mode, me, load, actions = {}, onLoaded, title }) {
  const now = new Date();
  // S.day is the day the week and day views are showing; S.y/S.m is always its month, and that month is what gets loaded.
  const S = { defs: new Map(), y: now.getFullYear(), m: now.getMonth(), day: todayKey(), view: savedView(), report: 'view', downloading: false, loaded: '', data: null, maps: { entries: new Map(), off: new Map(), marks: new Map(), dl: new Map() }, filter: 'all', open: null, dirty: false, flash: null, error: '', seq: 0 };
  const isManager = mode === 'manager', isMember = mode === 'member';
  const showUnlogged = isManager || isMember;
  const pill = (slug) => tagPillFor(S.defs)(slug);
  const activeTags = () => (S.data ? S.data.tags : []).filter((t) => t.active);

  /* ----- static frame ----- */
  const monthTitle = h('h2', { class: 'month-title' });
  const filterBox = h('div', { class: 'seg', role: 'group', 'aria-label': 'Show team members' });
  const grid = h('div', { class: 'grid' });
  const weekBox = h('div', { class: 'weekview' });
  const dayBox = h('div', { class: 'dayview' });
  const rail = h('aside', { class: 'rail' });
  const banner = h('p', { class: 'banner', role: 'status' });
  const recordBox = h('section', { class: 'record', 'aria-label': 'Team record' });
  const layer = h('div');
  const viewBox = h('div', { class: 'seg', role: 'group', 'aria-label': 'Calendar view' });
  const viewBtns = new Map(VIEWS.map(([v, label]) => [v, h('button', { type: 'button', text: label, onclick: () => { if (v === 'day') setView('day', todayKey()); else if (S.view !== v) setView(v); } })]));
  viewBtns.forEach((b) => viewBox.append(b));
  const prevBtn = h('button', { class: 'btn icon', type: 'button', text: '←', onclick: () => step(-1) });
  const nextBtn = h('button', { class: 'btn icon', type: 'button', text: '→', onclick: () => step(1) });
  // The "Today" view tab already jumps to today, so this button only shows in the other two views.
  const jumpBtn = h('button', { class: 'btn', type: 'button', onclick: () => go(todayKey()) });
  const nav = h('div', { class: 'row' }, prevBtn, jumpBtn, nextBtn);
  root.textContent = '';
  root.append(
    h('div', { class: 'dash-head' }, h('div', {}, title ? h('p', { class: 'eyebrow', text: title }) : null, monthTitle),
      h('div', { class: 'row wrap' }, viewBox, filterBox, nav,
        isMember ? h('button', { class: 'btn primary', type: 'button', text: 'Log today', onclick: logToday }) : null)),
    banner,
    recordBox,
    h('div', { class: 'layout' }, h('div', { class: 'cal' }, grid, weekBox, dayBox), rail),
    layer);

  /* ----- which day / which view ----- */
  const monthKey = () => S.y + '-' + S.m;
  function setAnchor(k) { const d = parseKey(k); S.day = k; S.y = d.getFullYear(); S.m = d.getMonth(); }
  // Move to a day. Reloads only when that day falls in a month that isn't loaded yet. Leaving a day discards unsaved edits, as the day sheet does.
  function go(k) {
    setAnchor(k); S.dirty = false;
    if (S.data && S.loaded === monthKey()) render(); else refresh();
  }
  function setView(v, k) {
    if (S.open) closeDay();
    S.view = v;
    try { localStorage.setItem('push.view', v); } catch (e) { /* private mode: the choice just isn't remembered */ }
    if (k) go(k); else { S.dirty = false; render(); }
  }
  function step(n) {
    if (S.view === 'week') go(keyOf(addDays(parseKey(S.day), 7 * n)));
    else if (S.view === 'day') go(keyOf(addDays(parseKey(S.day), n)));
    else {
      const d = new Date(S.y, S.m + n, 1), t = new Date();
      go(d.getFullYear() === t.getFullYear() && d.getMonth() === t.getMonth() ? todayKey() : keyOf(d));
    }
  }
  function logToday() {
    if (S.view === 'month') openDay(todayKey());
    else setView('day', todayKey());
  }
  // Jump to a day from the side panel: the month view opens its sheet, the week and day views just move there.
  function focusDay(k) {
    setAnchor(k); S.dirty = false;
    const done = () => { if (S.view === 'month') openDay(k); };
    if (S.data && S.loaded === monthKey()) { render(); done(); } else refresh().then(done);
  }

  /* ----- data ----- */
  async function refresh() {
    const seq = ++S.seq;
    const { start, weeks } = gridRange(S.y, S.m);
    const ym = monthKey();
    try {
      const data = await load(keyOf(start), keyOf(addDays(start, weeks * 7 - 1)));
      if (seq !== S.seq) return;
      S.data = data; S.defs = tagDefs(data.tags); S.error = ''; S.loaded = ym; index();
    } catch (e) {
      if (seq !== S.seq) return;
      S.error = e.message;
    }
    render();
    if (S.data && onLoaded) onLoaded(S.data);
  }
  // Everything below reads these lookups, which are rebuilt each time data arrives.
  function index() {
    const d = S.data, entries = new Map(), off = new Map(), marks = new Map(), dl = new Map();
    if (d) {
      d.entries.forEach((e) => entries.set(e.date + '_' + e.user_id, e));
      (d.time_off || []).forEach((t) => off.set(t.date + '_' + t.user_id, t));
      (d.marks || []).forEach((x) => marks.set(x.date + '_' + x.user_id, x));
      d.deadlines.forEach((x) => { if (!dl.has(x.date)) dl.set(x.date, []); dl.get(x.date).push(x); });
    }
    S.maps = { entries, off, marks, dl };
  }
  const entryMap = () => S.maps.entries;
  const deadlinesByDate = () => S.maps.dl;
  const offMap = () => S.maps.off;
  // A person's status on a day. Public links carry no record, so there a day with an approved entry is simply delivered.
  const markOf = (k, uid) => S.maps.marks.get(k + '_' + uid) || (S.maps.entries.has(k + '_' + uid) ? { status: 'done' } : null);
  const visibleMembers = () => (S.data ? S.data.members : []).filter((m) => S.filter === 'all' || String(m.id) === S.filter);

  /* ----- calendar ----- */
  function renderTitle() {
    const d = parseKey(S.day);
    monthTitle.textContent = '';
    if (S.view === 'month') monthTitle.append(MONTHS[S.m], h('span', { class: 'yr', text: String(S.y) }));
    else if (S.view === 'day') monthTitle.append(DAYS[d.getDay()].slice(0, 3) + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()], h('span', { class: 'yr', text: String(d.getFullYear()) }));
    else {
      const a = startOfWeek(d), z = addDays(a, 6), mon = (x) => MONTHS[x.getMonth()].slice(0, 3);
      if (a.getFullYear() !== z.getFullYear()) monthTitle.append(a.getDate() + ' ' + mon(a) + ' ' + a.getFullYear() + ' – ' + z.getDate() + ' ' + mon(z) + ' ' + z.getFullYear());
      else monthTitle.append(a.getMonth() === z.getMonth() ? a.getDate() + '–' + z.getDate() + ' ' + mon(z) : a.getDate() + ' ' + mon(a) + ' – ' + z.getDate() + ' ' + mon(z), h('span', { class: 'yr', text: String(z.getFullYear()) }));
    }
    const unit = S.view === 'month' ? 'month' : S.view;
    jumpBtn.hidden = S.view === 'day';
    jumpBtn.textContent = S.view === 'week' ? 'This week' : 'This month';
    prevBtn.setAttribute('aria-label', 'Previous ' + unit);
    nextBtn.setAttribute('aria-label', 'Next ' + unit);
  }

  function render() {
    banner.textContent = S.error;
    banner.classList.toggle('show', !!S.error);
    renderTitle();
    renderViews();
    renderFilter();
    grid.hidden = S.view !== 'month'; weekBox.hidden = S.view !== 'week'; dayBox.hidden = S.view !== 'day';
    if (S.view === 'month') renderGrid();
    else if (S.view === 'week') renderWeek();
    else {
      const a = document.activeElement;
      const typing = a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && dayBox.contains(a);
      if (!S.dirty && !typing) renderDay();
    }
    renderRecord();
    renderRail();
    if (S.open) {
      const a = document.activeElement;
      const typing = a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && layer.contains(a);
      if (!S.dirty && !typing) renderSheet(false);
    }
  }

  function renderViews() { viewBtns.forEach((b, v) => b.setAttribute('aria-pressed', String(S.view === v))); }

  function renderFilter() {
    filterBox.textContent = '';
    const members = S.data ? S.data.members : [];
    if (members.length < 2 || S.view === 'day') return; // the day view always lists everyone
    [{ id: 'all', name: 'Everyone' }, ...members].forEach((m) => {
      filterBox.append(h('button', {
        type: 'button', 'aria-pressed': String(S.filter === String(m.id)), text: m.name,
        onclick: () => { S.filter = String(m.id); render(); },
      }));
    });
  }

  function renderGrid() {
    grid.textContent = '';
    WEEK.forEach((d) => grid.append(h('div', { class: 'dow', text: d })));
    const { start, weeks } = gridRange(S.y, S.m);
    const today = todayKey(), dls = deadlinesByDate(), members = visibleMembers();
    for (let i = 0; i < weeks * 7; i++) {
      const dt = addDays(start, i), k = keyOf(dt);
      const inMonth = dt.getMonth() === S.m, weekend = dt.getDay() === 0 || dt.getDay() === 6;
      const list = dls.get(k) || [];
      const cell = h('div', {
        class: 'cell' + (weekend ? ' wk' : '') + (inMonth ? '' : ' out') + (k === today ? ' today' : ''),
        role: 'button', tabindex: '0', 'data-date': k,
        'aria-label': DAYS[dt.getDay()] + ' ' + dt.getDate() + ' ' + MONTHS[dt.getMonth()] + (list.length ? ', ' + list.length + ' deadline' + (list.length > 1 ? 's' : '') : ''),
        onclick: () => openDay(k),
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDay(k); } },
      });
      cell.append(h('span', { class: 'num', text: String(dt.getDate()) }));
      list.slice(0, 2).forEach((d) => cell.append(h('div', { class: 'dl' + (d.done ? ' done' : ''), title: d.title }, icon('flag'), h('span', { class: 't', text: d.title }))));
      if (list.length > 2) cell.append(h('span', { class: 'more', text: '+' + (list.length - 2) + ' more' }));
      members.forEach((m) => { const t = tile(m, k, false); if (t) cell.append(t); });
      grid.append(cell);
    }
  }

  /* ----- status tiles: one person on one day, drawn the same way in every view ----- */
  function tile(m, k, full) {
    const mk = markOf(k, m.id);
    if (!mk) return null;
    const e = S.maps.entries.get(k + '_' + m.id), off = S.maps.off.get(k + '_' + m.id);
    const st = ST[mk.status];
    const text = e && e.summary ? e.summary : (full && off && off.note ? off.note : '');
    const label = st.label + (mk.late ? ', logged late' : '');
    return h('div', { class: 'tile s-' + mk.status + (full ? ' full' : ''), style: memberStyle(m.id), title: m.name + ' · ' + label + (text ? ': ' + text : '') },
      h('div', { class: 't-top' },
        h('span', { class: 't-ic', 'aria-hidden': 'true', text: st.glyph }),
        h('span', { class: 't-name', text: m.name }), h('span', { class: 't-init', 'aria-hidden': 'true', text: m.name.slice(0, 1) }),
        full || mk.status !== 'done' ? h('span', { class: 't-state', text: full ? st.label : st.short || st.label }) : h('span', { class: 'sr', text: st.label }),
        mk.late ? h('span', { class: 't-late', text: full ? 'Logged late' : 'late', title: 'Logged after the day had ended' }) : null),
      e && e.tags.length ? h('div', { class: 't-modes' }, e.tags.map((t) => pill(t))) : null,
      text ? h('p', { class: 't-sum', text }) : null);
  }
  const countsFor = (k, members) => {
    const c = {};
    members.forEach((m) => { const mk = markOf(k, m.id); if (mk) c[mk.status] = (c[mk.status] || 0) + 1; });
    return c;
  };
  const countChips = (c) => ST_ORDER.filter((x) => c[x]).map((x) => h('span', { class: 'cnt s-' + x, title: c[x] + ' ' + ST[x].label.toLowerCase(), text: ST[x].glyph + c[x] }));

  /* ----- the team record: the totals that do not go away ----- */
  function periodDays() {
    if (S.view === 'month') return Array.from({ length: new Date(S.y, S.m + 1, 0).getDate() }, (_, i) => keyOf(new Date(S.y, S.m, i + 1)));
    const a = startOfWeek(parseKey(S.day));
    return Array.from({ length: 7 }, (_, i) => keyOf(addDays(a, i)));
  }
  // PDF reports (project managers only). The period is what is on screen, or the last 30 or 90 days.
  function reportPeriod() {
    const today = todayKey();
    if (S.report === 'last30') return { from: keyOf(addDays(parseKey(today), -29)), to: today };
    if (S.report === 'last90') return { from: keyOf(addDays(parseKey(today), -89)), to: today };
    const days = periodDays();
    return { from: days[0], to: days[days.length - 1] };
  }
  async function getReport(memberId, btn) {
    if (S.downloading) return;
    S.downloading = true; btn.disabled = true;
    const { from, to } = reportPeriod();
    try {
      await download('/api/projects/' + S.data.project.id + '/report?from=' + from + '&to=' + to + '&today=' + todayKey() +
        '&tzo=' + new Date().getTimezoneOffset() + (memberId ? '&member=' + memberId : ''));
      toast('Report downloaded.');
    } catch (e) { toast(e.message, 'error'); }
    S.downloading = false; btn.disabled = false;
  }
  function reportControls() {
    const weekly = S.view !== 'month';
    const sel = h('select', { id: 'rep-period', 'aria-label': 'Report period' },
      h('option', { value: 'view', text: weekly ? 'The week shown' : MONTHS[S.m] + ' ' + S.y }),
      h('option', { value: 'last30', text: 'Last 30 days' }),
      h('option', { value: 'last90', text: 'Last 90 days' }));
    sel.value = S.report;
    sel.addEventListener('change', () => { S.report = sel.value; });
    const btn = h('button', { class: 'btn', type: 'button', text: 'Download team report (PDF)' });
    btn.addEventListener('click', () => getReport(0, btn));
    return h('div', { class: 'rep-ctl' }, h('label', { for: 'rep-period', text: 'Report period' }), sel, btn);
  }

  function memberReportButton(m) {
    const b = h('button', { class: 'linkbtn', type: 'button', text: 'PDF report', 'aria-label': 'Download PDF report for ' + m.name });
    b.addEventListener('click', () => getReport(m.id, b));
    return b;
  }

  function renderRecord() {
    recordBox.textContent = '';
    const recs = S.data && S.data.record ? S.data.record : [];
    recordBox.hidden = !recs.length;
    if (!recs.length) return;
    const by = new Map(recs.map((r) => [r.user_id, r]));
    const today = todayKey(), days = periodDays(), weekly = S.view !== 'month';
    const plabel = weekly ? 'Week of ' + shortDate(days[0]) : MONTHS[S.m];
    recordBox.append(h('div', { class: 'rec-head' },
      h('div', {}, h('h3', { text: 'Team record' }),
        h('p', { class: 'hint', text: 'Every working day counts. Missed days and time away stay on this record, and project managers and stakeholders can see it.' })),
      isManager ? reportControls() : null,
      h('ul', { class: 'legend2', 'aria-label': 'What each mark means' }, ST_ORDER.map((x) => h('li', { class: 's-' + x }, h('span', { class: 'lg-sq', 'aria-hidden': 'true', text: ST[x].glyph }), ST[x].label)))));
    const list = h('div', { class: 'rec-list' });
    visibleMembers().forEach((m) => {
      const r = by.get(m.id);
      if (!r) return;
      const num = (v, cls) => h('b', { class: 'rn ' + (cls || ''), text: String(v) });
      const stat = (node, label, title) => h('div', { class: 'rs', title: title || null }, node, h('small', { text: label }));
      const you = isMember && me && m.id === me.id;
      const stats = [
        stat(r.score == null ? num('New', 'muted') : num(r.score + '%', r.score >= 90 ? 'good' : r.score >= 70 ? 'mid' : 'low'), 'consistency', 'Working days with an update, out of working days that count. Leave and holidays are not counted.'),
        stat(num(r.done + r.review), 'delivered', r.done + ' approved, ' + r.review + ' in review'),
        stat(num(r.streak, r.streak ? 'good' : 'muted'), 'day streak', 'Best run so far: ' + r.best + ' working days'),
        stat(num(r.missed, r.missed ? 'low' : 'muted'), 'missed', 'Working days with no update. These stay on the record.'),
        stat(num(r.leave + r.holiday, 'muted'), 'days away', r.leave + ' leave, ' + r.holiday + ' holiday'),
      ];
      const strip = h('div', { class: 'strip' + (weekly ? ' wk' : ''), role: 'group', 'aria-label': m.name + ', ' + plabel });
      let grp = null;
      days.forEach((k) => {
        const dt = parseKey(k), dow = (dt.getDay() + 6) % 7, mk = markOf(k, m.id), st = mk ? ST[mk.status] : null;
        if (!grp || dow === 0) { grp = h('span', { class: 'wkgrp' }); strip.append(grp); }
        const label = DAYS[dt.getDay()].slice(0, 3) + ' ' + dt.getDate() + ' ' + MONTHS[dt.getMonth()].slice(0, 3) + ': ' +
          (st ? st.label + (mk.late ? ' (logged late)' : '') : dow >= 5 ? 'weekend' : k > today ? 'not yet' : 'not tracked');
        const sq = h('button', { class: 'sq' + (mk ? ' s-' + mk.status : '') + (dow >= 5 ? ' we' : '') + (k === today ? ' today' : '') + (weekly && k === S.day ? ' sel' : ''),
          type: 'button', title: label, 'aria-label': label, onclick: () => focusDay(k), text: st ? st.glyph : '' });
        grp.append(weekly ? h('span', { class: 'sqw' }, sq, h('small', { text: WEEK[dow].slice(0, 1) })) : sq);
      });
      const inPeriod = new Set(days), counts = new Map();
      S.data.entries.forEach((e) => {
        if (e.user_id !== m.id || !inPeriod.has(e.date) || e.status === 'rejected') return;
        e.tags.forEach((t) => counts.set(t, (counts.get(t) || 0) + 1));
      });
      const known = [...S.defs.keys()].filter((t) => counts.has(t));
      list.append(h('div', { class: 'rec-row' + (you ? ' me' : ''), style: memberStyle(m.id) },
        h('div', { class: 'rec-id' }, h('span', { class: 'av', 'aria-hidden': 'true', text: m.name.slice(0, 1).toUpperCase() }),
          h('div', {}, h('b', { text: m.name + (you ? ' (you)' : '') }), h('small', { text: 'On the record since ' + shortDate(m.since) }),
            isManager ? memberReportButton(m) : null)),
        h('div', { class: 'rec-stats' }, stats),
        h('div', { class: 'rec-strip' }, strip,
          known.length ? h('div', { class: 'rec-modes' }, h('small', { text: plabel + ':' }), known.map((t) => h('span', { class: 'tot-tag' }, pill(t), h('b', { text: String(counts.get(t)) })))) : null)));
    });
    recordBox.append(list);
  }

  /* ----- side panel ----- */
  function renderRail() {
    rail.textContent = '';
    if (!S.data) { rail.append(h('section', { class: 'panel' }, empty('Loading…'))); return; }
    const d = S.data;

    // attention for members: rejected entries
    if (isMember) {
      const mine = d.entries.filter((e) => e.user_id === me.id && e.status === 'rejected');
      if (mine.length) {
        rail.append(h('section', { class: 'panel attn' }, h('h3', { text: 'Needs your attention' }),
          h('ul', { class: 'upl' }, mine.map((e) => {
            const last = (e.reviews || []).filter((r) => r.action === 'reject').pop();
            return h('li', {}, h('button', { type: 'button', onclick: () => focusDay(e.date) },
              h('span', { class: 'd', text: shortDate(e.date) }), h('span', { class: 'n', text: e.summary || 'Day tag' }), h('span', { class: 'r late', text: last ? last.remark : 'Changes requested' })));
          }))));
      }
    }

    // upcoming deadlines
    const open = d.deadlines.filter((x) => !x.done).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).slice(0, 8);
    rail.append(h('section', { class: 'panel' }, h('h3', { text: 'Upcoming deadlines' }),
      open.length ? h('ul', { class: 'upl' }, open.map((x) => {
        const n = relDays(x.date);
        const rel = n < 0 ? (-n) + ' day' + (n === -1 ? '' : 's') + ' overdue' : n === 0 ? 'Due today' : n === 1 ? 'Due tomorrow' : 'In ' + n + ' days';
        return h('li', {}, h('button', { type: 'button', onclick: () => focusDay(x.date) },
          h('span', { class: 'd', text: shortDate(x.date) }), h('span', { class: 'n', text: x.title }), h('span', { class: 'r' + (n < 0 ? ' late' : ''), text: rel })));
      })) : empty(isManager ? 'No open deadlines. Open a day to add one.' : 'No open deadlines.')));

    rail.append(h('section', { class: 'panel' }, h('h3', { text: 'Work mode tags' }), h('div', { class: 'legend' }, activeTags().map((t) => pill(t.slug))),
      h('p', { class: 'hint', text: 'Chosen by the team member for each day they log.' })));
  }

  /* ----- day sheet ----- */
  function openDay(k) { S.open = k; S.dirty = false; renderSheet(true); }
  function closeDay() {
    const k = S.open; S.open = null; S.dirty = false; layer.textContent = '';
    document.removeEventListener('keydown', onKey);
    const c = k && grid.querySelector('.cell[data-date="' + k + '"]');
    if (c) c.focus();
  }
  function onKey(e) { if (e.key === 'Escape' && S.open) closeDay(); }
  function shiftDay(n) {
    const d = addDays(parseKey(S.open), n);
    S.open = keyOf(d); S.dirty = false;
    const moved = d.getMonth() !== S.m || d.getFullYear() !== S.y;
    setAnchor(S.open);
    if (moved) refresh(); else { renderTitle(); renderSheet(false); }
  }
  async function run(fn, okMsg) {
    try {
      await fn(); S.dirty = false; await refresh();
      if (S.open) { S.flash = okMsg || null; renderSheet(false); }
      else if (S.view === 'day') { S.flash = okMsg || null; renderDay(); }
      return true;
    } catch (e) { toast(e.message, 'error'); return false; }
  }

  function renderSheet(focus) {
    const k = S.open; if (!k) return;
    const dt = parseKey(k), prev = layer.querySelector('.scrim'), keep = prev ? prev.scrollTop : 0;
    const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'sheetTitle', tabindex: '-1' });
    sheet.append(h('div', { class: 'shead' },
      h('button', { class: 'btn icon', type: 'button', 'aria-label': 'Previous day', text: '←', onclick: () => shiftDay(-1) }),
      h('h2', { id: 'sheetTitle' }, h('small', { text: DAYS[dt.getDay()] }), dt.getDate() + ' ' + MONTHS[dt.getMonth()] + ' ' + dt.getFullYear()),
      h('button', { class: 'btn icon', type: 'button', 'aria-label': 'Next day', text: '→', onclick: () => shiftDay(1) }),
      h('button', { class: 'btn', type: 'button', text: 'Close', onclick: closeDay })));
    sheet.append(...dayBody(k));
    const scrim = h('div', { class: 'scrim', onmousedown: (e) => { if (e.target === scrim) closeDay(); } }, sheet);
    layer.textContent = ''; layer.append(scrim); scrim.scrollTop = keep;
    document.removeEventListener('keydown', onKey); document.addEventListener('keydown', onKey);
    S.flash = null;
    if (focus) sheet.focus();
  }

  // Everything about one day: its deadlines and each member's update. Shared by the day sheet and the day view.
  function dayBody(k) {
    const sec = h('div', { class: 'sec' }, h('h3', { text: 'Daily updates' }));
    let members = (S.data ? S.data.members : []).slice().sort((a, b) => (me && b.id === me.id) - (me && a.id === me.id));
    // Public links have no record, so they only list people with approved work that day.
    if (!isManager && !isMember && !(S.data && S.data.marks && S.data.marks.length)) members = members.filter((m) => S.maps.entries.has(k + '_' + m.id));
    if (!members.length) sec.append(empty(isManager || isMember ? 'No team members on this project yet.' : 'No approved updates on this day.'));
    members.forEach((m) => sec.append(memberCard(m, k)));
    return [deadlineSection(k), sec];
  }

  function renderDay() {
    dayBox.textContent = '';
    if (!S.data) { dayBox.append(h('div', { class: 'sec' }, empty('Loading…'))); return; }
    const chips = countChips(countsFor(S.day, S.data.members));
    dayBox.append(h('div', { class: 'dv-head' }, h('p', { class: 'dv-rel', text: relLabel(S.day) }), chips.length ? h('div', { class: 'dv-counts', 'aria-label': 'Summary for this day' }, chips) : null), ...dayBody(S.day));
    S.flash = null;
  }

  function renderWeek() {
    weekBox.textContent = '';
    const start = startOfWeek(parseKey(S.day));
    const today = todayKey(), dls = deadlinesByDate(), members = visibleMembers();
    for (let i = 0; i < 7; i++) {
      const dt = addDays(start, i), k = keyOf(dt), weekend = i >= 5, list = dls.get(k) || [];
      const body = h('div', { class: 'wbody' });
      if (list.length) body.append(h('div', { class: 'wdl' }, list.map((d) => h('div', { class: 'dl' + (d.done ? ' done' : ''), title: d.title }, icon('flag'), h('span', { class: 't', text: d.title })))));
      const tiles = members.map((m) => tile(m, k, true)).filter(Boolean);
      if (tiles.length) body.append(h('div', { class: 'wtiles' }, tiles));
      if (!list.length && !tiles.length) body.append(h('span', { class: 'wnone', text: weekend ? '' : k > today ? 'Nothing yet' : 'No records' }));
      const label = DAYS[dt.getDay()] + ' ' + dt.getDate() + ' ' + MONTHS[dt.getMonth()];
      weekBox.append(h('div', { class: 'wrow' + (weekend ? ' wk' : '') + (k === today ? ' today' : ''), 'data-date': k, onclick: () => setView('day', k) },
        h('button', { class: 'wdate', type: 'button', 'aria-label': 'Open ' + label, onclick: (ev) => { ev.stopPropagation(); setView('day', k); } },
          h('span', { class: 'wd', text: WEEK[i] }), h('span', { class: 'num', text: String(dt.getDate()) }), h('span', { class: 'wm', text: MONTHS[dt.getMonth()].slice(0, 3) }),
          h('span', { class: 'wc' }, countChips(countsFor(k, members)))),
        body));
    }
  }

  function relLabel(k) {
    const n = relDays(k);
    return n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : n === -1 ? 'Yesterday' : n > 0 ? 'In ' + n + ' days' : (-n) + ' days ago';
  }

  function deadlineSection(k) {
    const list = (deadlinesByDate().get(k) || []);
    const sec = h('div', { class: 'sec' }, h('h3', { text: 'Deadlines' }));
    if (!list.length) sec.append(h('p', { class: 'empty tight', text: 'No deadlines on this day.' }));
    list.forEach((d) => {
      const body = h('div', { class: 'body' }, h('div', { class: 'dt', text: d.title }), d.note ? h('div', { class: 'dn', text: d.note }) : null);
      const row = h('div', { class: 'dli' + (d.done ? ' done' : '') });
      if (isManager) {
        row.append(
          h('button', { class: 'chk', type: 'button', 'aria-pressed': String(d.done), 'aria-label': 'Mark ' + d.title + (d.done ? ' not done' : ' done'),
            onclick: () => run(() => actions.patchDeadline(d.id, { done: !d.done })) }, d.done ? icon('tick', 12) : null),
          body, armedButton('Delete', 'Click again to delete', () => run(() => actions.deleteDeadline(d.id))));
      } else row.append(h('span', { class: 'dstate', text: d.done ? 'Done' : 'Open' }), body);
      sec.append(row);
    });
    if (isManager) {
      const t = h('input', { type: 'text', id: 'dlTitle', maxlength: '80', placeholder: 'Deadline, e.g. Submit design review', 'aria-label': 'Deadline title' });
      const n = h('input', { type: 'text', id: 'dlNote', maxlength: '300', placeholder: 'Note (optional)', 'aria-label': 'Deadline note' });
      const go = async () => {
        if (!t.value.trim()) { t.focus(); return; }
        const ok = await run(() => actions.addDeadline(k, t.value.trim(), n.value.trim()));
        const nt = document.getElementById('dlTitle'); if (ok && nt) nt.focus();
      };
      [t, n].forEach((i) => { i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } }); i.addEventListener('input', () => { S.dirty = true; }); });
      sec.append(h('div', { class: 'addrow' }, t, n, h('button', { class: 'btn', type: 'button', text: 'Add deadline', onclick: go })));
    }
    return sec;
  }

  function thread(reviews) {
    if (!reviews || !reviews.length) return null;
    return h('ul', { class: 'thread', 'aria-label': 'Review history' }, reviews.map((r) =>
      h('li', { class: 'r-' + r.action },
        h('span', { class: 'who2', text: r.reviewer + ' · ' + ({ approve: 'Approved', reject: 'Asked for changes', remark: 'Remark' })[r.action] + ' · ' + fmtTime(r.created_at) }),
        r.remark ? h('span', { class: 'rem', text: r.remark }) : null)));
  }

  function readBody(e) {
    return [
      e.tags.length ? h('div', { class: 'rowtags' }, e.tags.map((t) => pill(t))) : null,
      e.summary ? h('p', { class: 'read-sum', text: e.summary }) : null,
      e.description ? h('p', { class: 'read-desc', text: e.description }) : null,
    ];
  }

  function memberCard(m, k) {
    const e = entryMap().get(k + '_' + m.id);
    const own = isMember && m.id === me.id;
    const off = offMap().get(k + '_' + m.id), mk = markOf(k, m.id), status = mk ? mk.status : null;
    const card = h('section', { class: 'card' + (status ? ' s-' + status : ''), style: memberStyle(m.id) });
    const head = h('div', { class: 'who-line' }, h('i', { class: 'dot' }), h('span', { class: 'nm', text: m.name + (own ? ' (you)' : '') }),
      status ? h('span', { class: 'stat s-' + status }, h('i', { 'aria-hidden': 'true', text: ST[status].glyph }), ST[status].label) : null,
      mk && mk.late ? h('span', { class: 'late-chip', title: 'Logged after the day had ended', text: 'Logged late' }) : null);
    if (e && (isManager || own)) head.append(h('span', { class: 'meta', text: 'Submitted ' + fmtTime(e.submitted_at) }));
    card.append(head);

    if (own) return ownForm(card, m, k, e);
    if (off && off.note) card.append(h('p', { class: 'off-note', text: off.note }));
    if (!e) {
      if (!off) card.append(h('p', { class: 'read-none', text: status === 'missed' ? 'No update was submitted. This day stays on the record.' : status === 'open' ? 'Nothing logged yet today.' : status === 'review' || status === 'changes' || status === 'done' ? 'An update was submitted. Its details show once the project manager approves it.' : 'No update.' }));
      return card;
    }
    add(card, readBody(e));
    if (isManager) add(card, thread(e.reviews), reviewControls(e));
    return card;
  }

  function reviewControls(e) {
    const rem = h('textarea', { id: 'rv-' + e.id, rows: '2', maxlength: '1000', placeholder: 'Remark for the team member (required when asking for changes)', 'aria-label': 'Remark' });
    rem.addEventListener('input', () => { S.dirty = true; });
    const act = (action, msg) => () => run(() => actions.review(e.id, action, rem.value.trim()), msg);
    return h('div', { class: 'review' }, rem, h('div', { class: 'acts' },
      e.status !== 'approved' ? h('button', { class: 'btn primary', type: 'button', text: 'Approve', onclick: act('approve', 'Approved.') }) : null,
      e.status !== 'rejected' ? h('button', { class: 'btn', type: 'button', text: 'Request changes', onclick: () => {
        if (!rem.value.trim()) { rem.focus(); toast('Add a remark so the team member knows what to change.', 'error'); return; }
        act('reject', 'Sent back with your remark.')();
      } }) : null,
      h('button', { class: 'btn ghost', type: 'button', text: 'Add remark only', onclick: () => {
        if (!rem.value.trim()) { rem.focus(); return; }
        act('remark', 'Remark added.')();
      } })));
  }

  function ownForm(card, m, k, e) {
    const on = new Set(e ? e.tags : []);
    const msg = h('span', { class: 'msg', text: S.flash || '' });
    const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Day tags' });
    activeTags().forEach((t) => {
      const b = h('button', { type: 'button', class: 'chip tg-' + t.color, 'aria-pressed': String(on.has(t.slug)), 'data-tag': t.slug, text: t.label,
        onclick: () => { b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true')); S.dirty = true; msg.textContent = ''; msg.className = 'msg'; chips.classList.remove('invalid'); } });
      chips.append(b);
    });
    const sum = h('input', { type: 'text', id: 'sum', maxlength: '80', value: e ? e.summary : '', placeholder: 'e.g. Finished login screen and fixed 3 bugs' });
    const desc = h('textarea', { id: 'desc', rows: '5', maxlength: '4000', placeholder: 'What you did, blockers, what is next. Only shown when this day is opened.' });
    desc.value = e ? e.description || '' : '';
    const cnt = h('span', { text: sum.value.length + '/80' });
    [sum, desc].forEach((i) => i.addEventListener('input', () => { S.dirty = true; cnt.textContent = sum.value.length + '/80'; msg.textContent = ''; msg.className = 'msg'; }));
    const label = !e ? 'Submit for approval' : e.status === 'rejected' ? 'Resubmit for approval' : 'Save and resubmit';
    const save = h('button', { class: 'btn primary', type: 'button', text: label });
    save.addEventListener('click', async () => {
      const tags = [...chips.querySelectorAll('.chip[aria-pressed="true"]')].map((b) => b.dataset.tag);
      if (!sum.value.trim() && desc.value.trim()) { msg.className = 'msg err'; msg.textContent = 'Add a one-line summary so this day shows on the calendar.'; sum.focus(); return; }
      if (!tags.length) { msg.className = 'msg err'; msg.textContent = 'Pick at least one day tag before submitting.'; chips.classList.add('invalid'); const first = chips.querySelector('.chip'); if (first) first.focus(); return; }
      save.disabled = true;
      const ok = await run(() => actions.saveEntry(k, { summary: sum.value.trim(), description: desc.value.trim(), tags }), 'Submitted. Your project manager will review it.');
      if (!ok) save.disabled = false;
    });
    const mine = markOf(k, m.id);
    if (mine && mine.status === 'missed') card.append(h('p', { class: 'notice bad-note', text: 'This day was missed, and that stays on your record. You can still log it now, but it will show as logged late.' }));
    if (e && e.status === 'rejected') card.append(h('p', { class: 'notice bad-note', text: 'Your project manager asked for changes. Update the entry below and resubmit.' }));
    if (e && e.status === 'approved') card.append(h('p', { class: 'hint', text: 'Editing an approved entry sends it back for approval and hides it until then.' }));
    add(card, thread(e && e.reviews),
      field('Day tag (required)', chips, 'Pick at least one.'), field('One-line summary', sum), h('div', { class: 'count' }, cnt),
      field('Details', desc),
      h('div', { class: 'acts' }, save,
        e && e.status !== 'approved' ? armedButton('Delete entry', 'Click again to delete', () => run(() => actions.deleteEntry(k), 'Deleted.')) : null, msg));
    card.append(offBox(k));
    return card;
  }

  // Lets a team member mark themself away. Separate from the day tag above, and needs no approval.
  function offBox(k) {
    const off = offMap().get(k + '_' + me.id);
    const kind = h('select', { id: 'offKind' }, h('option', { value: 'leave', text: 'Leave' }), h('option', { value: 'holiday', text: 'Holiday' }));
    if (off) kind.value = off.kind;
    const until = h('input', { type: 'date', id: 'offUntil', min: k });
    const note = h('input', { type: 'text', id: 'offNote', maxlength: '200', value: off ? off.note : '', placeholder: 'e.g. Family event' });
    [kind, until, note].forEach((i) => i.addEventListener('input', () => { S.dirty = true; }));
    // An end date after this day turns it into a range; weekends inside a range are skipped.
    const range = () => (until.value && until.value > k ? until.value : '');
    const bad = () => { if (until.value && until.value < k) { toast('The end date is before this day.', 'error'); until.focus(); return true; } return false; };
    const mark = h('button', { class: 'btn', type: 'button', text: off ? 'Update' : 'Mark as away', onclick: () => {
      if (bad()) return;
      run(() => actions.setTimeOff({ kind: kind.value, from: k, to: range(), note: note.value.trim() }), (kind.value === 'leave' ? 'Leave' : 'Holiday') + ' marked.');
    } });
    return h('div', { class: 'offbox' },
      h('h4', { text: 'Leave or holiday' }),
      h('p', { class: 'hint', text: (off ? 'You are marked as away on this day.' : 'Away on this day? Mark it here instead of submitting an update. This needs no approval.') +
        (k < todayKey() ? ' This day has passed, so it will show as marked late, and once marked it cannot be cleared.' : '') }),
      h('div', { class: 'offform' }, field('Type', kind), field('Until (optional)', until, 'For several days. Weekends are skipped.'), field('Note', note, 'Only you and your project manager see this.')),
      h('div', { class: 'acts' }, mark,
        off && k >= todayKey() ? armedButton('Clear', 'Click again to clear', () => { if (!bad()) run(() => actions.clearTimeOff(k, range()), 'Cleared.'); }) : null));
  }

  render();
  refresh();
  return { refresh, destroy() { document.removeEventListener('keydown', onKey); S.seq++; root.textContent = ''; } };
}
