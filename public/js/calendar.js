// The month calendar, side panel and day sheet. One component serves every role:
//   mode 'manager'  project manager / admin: sees everything, reviews entries, manages deadlines
//   mode 'member'   team member: logs own work, sees approved work of the team plus own pending/rejected
//   mode 'viewer'   stakeholder: read-only, approved work only
//   mode 'public'   shared link: read-only, approved summaries only
import {
  h, icon, MONTHS, DAYS, WEEK, tagDefs, tagPillFor, keyOf, parseKey, todayKey, addDays, relDays, shortDate, fmtTime, toast,
  armedButton, badge, memberStyle, field, empty, add,
} from './util.js';

const STATUS_TEXT = { pending: 'Waiting for approval', approved: 'Approved', rejected: 'Changes requested' };
const STATUS_CLS = { pending: 'warn', approved: 'ok', rejected: 'bad' };

function gridRange(y, m) {
  const first = new Date(y, m, 1);
  const off = (first.getDay() + 6) % 7;
  const dim = new Date(y, m + 1, 0).getDate();
  return { start: new Date(y, m, 1 - off), weeks: Math.ceil((off + dim) / 7) };
}

export function mountDashboard(root, { mode, me, load, actions = {}, onLoaded, title }) {
  const now = new Date();
  const S = { defs: new Map(), y: now.getFullYear(), m: now.getMonth(), data: null, filter: 'all', open: null, dirty: false, flash: null, error: '', seq: 0 };
  const isManager = mode === 'manager', isMember = mode === 'member';
  const showUnlogged = isManager || isMember;
  const pill = (slug) => tagPillFor(S.defs)(slug);
  const activeTags = () => (S.data ? S.data.tags : []).filter((t) => t.active);

  /* ----- static frame ----- */
  const monthTitle = h('h2', { class: 'month-title' });
  const filterBox = h('div', { class: 'seg', role: 'group', 'aria-label': 'Show team members' });
  const grid = h('div', { class: 'grid' });
  const rail = h('aside', { class: 'rail' });
  const banner = h('p', { class: 'banner', role: 'status' });
  const layer = h('div');
  const nav = h('div', { class: 'row' },
    h('button', { class: 'btn icon', type: 'button', 'aria-label': 'Previous month', text: '←', onclick: () => step(-1) }),
    h('button', { class: 'btn', type: 'button', text: 'Today', onclick: () => { const t = new Date(); S.y = t.getFullYear(); S.m = t.getMonth(); refresh(); } }),
    h('button', { class: 'btn icon', type: 'button', 'aria-label': 'Next month', text: '→', onclick: () => step(1) }));
  root.textContent = '';
  root.append(
    h('div', { class: 'dash-head' }, h('div', {}, title ? h('p', { class: 'eyebrow', text: title }) : null, monthTitle),
      h('div', { class: 'row wrap' }, filterBox, nav,
        isMember ? h('button', { class: 'btn primary', type: 'button', text: 'Log today', onclick: () => openDay(todayKey()) }) : null)),
    banner,
    h('div', { class: 'layout' }, h('div', { class: 'cal' }, grid), rail),
    layer);

  function step(n) {
    const d = new Date(S.y, S.m + n, 1);
    S.y = d.getFullYear(); S.m = d.getMonth(); refresh();
  }

  /* ----- data ----- */
  async function refresh() {
    const seq = ++S.seq;
    const { start, weeks } = gridRange(S.y, S.m);
    try {
      const data = await load(keyOf(start), keyOf(addDays(start, weeks * 7 - 1)));
      if (seq !== S.seq) return;
      S.data = data; S.defs = tagDefs(data.tags); S.error = '';
    } catch (e) {
      if (seq !== S.seq) return;
      S.error = e.message;
    }
    render();
    if (S.data && onLoaded) onLoaded(S.data);
  }
  const entryMap = () => {
    const m = new Map();
    (S.data ? S.data.entries : []).forEach((e) => m.set(e.date + '_' + e.user_id, e));
    return m;
  };
  const deadlinesByDate = () => {
    const m = new Map();
    (S.data ? S.data.deadlines : []).forEach((d) => { if (!m.has(d.date)) m.set(d.date, []); m.get(d.date).push(d); });
    return m;
  };
  const visibleMembers = () => (S.data ? S.data.members : []).filter((m) => S.filter === 'all' || String(m.id) === S.filter);

  /* ----- calendar ----- */
  function render() {
    banner.textContent = S.error;
    banner.classList.toggle('show', !!S.error);
    monthTitle.textContent = '';
    monthTitle.append(MONTHS[S.m], h('span', { class: 'yr', text: String(S.y) }));
    renderFilter();
    renderGrid();
    renderRail();
    if (S.open) {
      const a = document.activeElement;
      const typing = a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && layer.contains(a);
      if (!S.dirty && !typing) renderSheet(false);
    }
  }

  function renderFilter() {
    filterBox.textContent = '';
    const members = S.data ? S.data.members : [];
    if (members.length < 2) return;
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
    const today = todayKey(), entries = entryMap(), dls = deadlinesByDate(), members = visibleMembers();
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
      members.forEach((m) => {
        const e = entries.get(k + '_' + m.id);
        if (e) {
          const st = isManager || isMember ? e.status : 'approved';
          cell.append(h('div', { class: 'mrow st-' + st, style: memberStyle(m.id), title: m.name + (e.summary ? ': ' + e.summary : '') + (st !== 'approved' ? ' (' + STATUS_TEXT[st].toLowerCase() + ')' : '') },
            h('i', { class: 'dot' }), e.tags.map((t) => pill(t)), e.summary ? h('span', { class: 'sum', text: e.summary }) : null,
            st !== 'approved' ? h('span', { class: 'stlabel', text: st === 'pending' ? 'pending' : 'changes' }) : null));
        } else if (showUnlogged && inMonth && !weekend && k <= today && (isManager || m.id === me.id)) {
          cell.append(h('div', { class: 'mrow none', style: memberStyle(m.id), title: m.name + ' has not logged this day' }, h('i', { class: 'dot' }), h('span', { class: 'sum', text: 'no update' })));
        }
      });
      grid.append(cell);
    }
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
            return h('li', {}, h('button', { type: 'button', onclick: () => openDay(e.date) },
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
        return h('li', {}, h('button', { type: 'button', onclick: () => { const dt = parseKey(x.date); S.y = dt.getFullYear(); S.m = dt.getMonth(); refresh().then(() => openDay(x.date)); } },
          h('span', { class: 'd', text: shortDate(x.date) }), h('span', { class: 'n', text: x.title }), h('span', { class: 'r' + (n < 0 ? ' late' : ''), text: rel })));
      })) : empty(isManager ? 'No open deadlines. Open a day to add one.' : 'No open deadlines.')));

    // month totals (approved work only, plus pending for managers)
    const pre = S.y + '-' + String(S.m + 1).padStart(2, '0') + '-';
    const today = new Date(); today.setHours(0, 0, 0, 0);
    let work = 0;
    for (let day = 1; day <= new Date(S.y, S.m + 1, 0).getDate(); day++) {
      const dt = new Date(S.y, S.m, day);
      if (dt <= today && dt.getDay() !== 0 && dt.getDay() !== 6) work++;
    }
    const rows = d.members.map((m) => {
      let logged = 0, pend = 0;
      const counts = new Map();
      d.entries.forEach((e) => {
        if (e.user_id !== m.id || e.date.indexOf(pre) !== 0) return;
        if (e.status === 'pending') pend++;
        if (e.status !== 'approved') return;
        if (e.summary) logged++;
        e.tags.forEach((t) => counts.set(t, (counts.get(t) || 0) + 1));
      });
      const known = [...S.defs.keys()].filter((t) => counts.has(t));
      return h('div', { class: 'tot' },
        h('div', { class: 'tot-line' }, h('span', { class: 'who', style: memberStyle(m.id) }, h('i', { class: 'dot' }), m.name),
          h('span', { class: 'tot-n', text: logged + (work ? ' / ' + work : '') + ' logged' }),
          isManager && pend ? badge(pend + ' pending', 'warn') : null),
        known.length ? h('div', { class: 'tot-tags' }, known.map((t) => h('span', { class: 'tot-tag' }, pill(t), h('b', { text: String(counts.get(t)) })))) : null);
    });
    rail.append(h('section', { class: 'panel' }, h('h3', { text: MONTHS[S.m] + ' totals' }),
      rows.length ? h('div', { class: 'stack' }, rows) : empty('No team members yet.'),
      h('p', { class: 'hint', text: 'Counts include approved updates only.' })));

    rail.append(h('section', { class: 'panel' }, h('h3', { text: 'Day tags' }), h('div', { class: 'legend' }, activeTags().map((t) => pill(t.slug)))));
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
    if (d.getMonth() !== S.m || d.getFullYear() !== S.y) { S.y = d.getFullYear(); S.m = d.getMonth(); refresh(); } else renderSheet(false);
  }
  async function run(fn, okMsg) {
    try { await fn(); S.dirty = false; await refresh(); if (S.open) { S.flash = okMsg || null; renderSheet(false); } return true; }
    catch (e) { toast(e.message, 'error'); return false; }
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
    sheet.append(deadlineSection(k));
    const sec = h('div', { class: 'sec' }, h('h3', { text: 'Daily updates' }));
    const map = entryMap();
    let members = (S.data ? S.data.members : []).slice().sort((a, b) => (b.id === me.id) - (a.id === me.id));
    // Read-only viewers only see people who have an approved update that day.
    if (!isManager && !isMember) members = members.filter((m) => map.has(k + '_' + m.id));
    if (!members.length) sec.append(empty(isManager || isMember ? 'No team members on this project yet.' : 'No approved updates on this day.'));
    members.forEach((m) => sec.append(memberCard(m, k)));
    sheet.append(sec);
    const scrim = h('div', { class: 'scrim', onmousedown: (e) => { if (e.target === scrim) closeDay(); } }, sheet);
    layer.textContent = ''; layer.append(scrim); scrim.scrollTop = keep;
    document.removeEventListener('keydown', onKey); document.addEventListener('keydown', onKey);
    S.flash = null;
    if (focus) sheet.focus();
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
    const card = h('section', { class: 'card', style: memberStyle(m.id) });
    const head = h('div', { class: 'who-line' }, h('i', { class: 'dot' }), h('span', { class: 'nm', text: m.name + (own ? ' (you)' : '') }));
    if (e && (isManager || own)) head.append(badge(STATUS_TEXT[e.status], STATUS_CLS[e.status]));
    if (e && (isManager || own)) head.append(h('span', { class: 'meta', text: 'Submitted ' + fmtTime(e.submitted_at) }));
    card.append(head);

    if (own) return ownForm(card, m, k, e);
    if (!e) { card.append(h('p', { class: 'read-none', text: 'No update.' })); return card; }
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
    if (e && e.status === 'rejected') card.append(h('p', { class: 'notice bad-note', text: 'Your project manager asked for changes. Update the entry below and resubmit.' }));
    if (e && e.status === 'approved') card.append(h('p', { class: 'hint', text: 'Editing an approved entry sends it back for approval and hides it until then.' }));
    add(card, thread(e && e.reviews),
      field('Day tag (required)', chips, 'Pick at least one.'), field('One-line summary', sum), h('div', { class: 'count' }, cnt),
      field('Details', desc),
      h('div', { class: 'acts' }, save,
        e && e.status !== 'approved' ? armedButton('Delete entry', 'Click again to delete', () => run(() => actions.deleteEntry(k), 'Deleted.')) : null, msg));
    return card;
  }

  render();
  refresh();
  return { refresh, destroy() { document.removeEventListener('keydown', onKey); S.seq++; root.textContent = ''; } };
}
