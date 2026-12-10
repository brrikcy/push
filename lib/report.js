'use strict';
// PDF reports for project managers: the whole team, or one person, for a date range.
// The data is what buildCalendar returns for a manager (marks, record, entries, time off), so the PDF always agrees
// with the screen.
const { Doc, W, H } = require('./pdf');

const M = 42, CW = W - 2 * M, TOP = 64, BOTTOM = H - 46;
const INK = [0.1, 0.1, 0.12], MUTED = [0.4, 0.4, 0.45], FAINT = [0.85, 0.85, 0.88];
const COL = {
  done: [0.16, 0.6, 0.33], review: [0.85, 0.6, 0.05], changes: [0.9, 0.4, 0.1], missed: [0.8, 0.12, 0.14],
  open: [0.25, 0.5, 0.85], leave: [0.5, 0.35, 0.8], holiday: [0.1, 0.58, 0.58],
};
const LABEL = { done: 'Delivered', review: 'In review', changes: 'Changes requested', missed: 'Missed', open: 'Not logged yet', leave: 'On leave', holiday: 'Holiday' };
const CODE = { done: 'D', review: 'R', changes: 'C', missed: 'M', open: 'o', leave: 'L', holiday: 'H' };
const ORDER = ['done', 'review', 'changes', 'missed', 'open', 'leave', 'holiday'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const parse = (k) => new Date(k + 'T00:00:00Z');
const dow = (k) => parse(k).getUTCDay();
const longDate = (k) => `${parse(k).getUTCDate()} ${MONTHS[parse(k).getUTCMonth()]} ${parse(k).getUTCFullYear()}`;
const shortDay = (k) => `${DAYS[dow(k)]} ${parse(k).getUTCDate()} ${MONTHS[parse(k).getUTCMonth()]}`;
const next = (k) => { const d = parse(k); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
const pct = (a, b) => (b ? Math.round((100 * a) / b) : null);

/** Per-person totals for the report period, from the day marks. */
function periodStats(marks) {
  const c = { done: 0, review: 0, changes: 0, missed: 0, open: 0, leave: 0, holiday: 0, late: 0 };
  marks.forEach((m) => { c[m.status]++; if (m.late) c.late++; });
  const counted = c.done + c.review + c.changes + c.missed;
  return { ...c, delivered: c.done + c.review, counted, score: pct(c.done + c.review, counted) };
}
const scoreColor = (s) => (s == null ? MUTED : s >= 90 ? COL.done : s >= 70 ? COL.review : COL.missed);

function buildReport({ data, from, to, memberId, generatedBy, today }) {
  const doc = new Doc({ title: (memberId ? 'Member report' : 'Team report') + ' - ' + data.project.name });
  let y = TOP;
  const tagLabel = new Map((data.tags || []).map((t) => [t.slug, t.label]));
  const entryBy = new Map(data.entries.map((e) => [e.user_id + '_' + e.date, e]));
  const offBy = new Map(data.time_off.map((t) => [t.user_id + '_' + t.date, t]));
  const markBy = new Map(data.marks.map((m) => [m.user_id + '_' + m.date, m]));
  const recordBy = new Map(data.record.map((r) => [r.user_id, r]));
  let people = data.members.slice();
  if (memberId) people = people.filter((m) => m.id === memberId);
  const marksOf = (uid) => data.marks.filter((m) => m.user_id === uid);
  const stats = new Map(people.map((m) => [m.id, periodStats(marksOf(m.id))]));
  const workdays = [];
  for (let d = from; d <= to; d = next(d)) if (dow(d) !== 0 && dow(d) !== 6) workdays.push(d);

  /* ----- page furniture ----- */
  function page() {
    doc.addPage();
    doc.text(M, 34, 'Push', { size: 11, bold: true });
    doc.text(M + doc.width('Push', 11, true) + 5, 34, 'Daily task tracker', { size: 9, color: MUTED });
    doc.text(W - M, 34, data.project.name, { size: 9, color: MUTED, align: 'right' });
    doc.line(M, 42, W - M, 42, { color: FAINT });
    y = TOP;
  }
  const room = (h) => { if (y + h > BOTTOM) page(); };
  const heading = (s, gap = 18) => { room(40); y += gap; doc.text(M, y, s, { size: 12.5, bold: true }); y += 8; };
  const note = (s, o = {}) => {
    const size = o.size || 8.5;
    doc.wrap(s, o.width || CW, size).forEach((ln) => { room(size + 4); y += size + 3; doc.text(o.x || M, y, ln, { size, color: o.color || MUTED }); });
  };

  /* ----- a row of day squares ----- */
  function square(x, yy, size, m, withCode) {
    if (!m) { doc.rect(x, yy, size, size, { stroke: FAINT, lineWidth: 0.5 }); return; }
    const c = COL[m.status];
    if (m.status === 'open') doc.rect(x, yy, size, size, { stroke: c, lineWidth: 0.9 });
    else doc.rect(x, yy, size, size, { fill: c });
    if (m.status === 'leave' || m.status === 'holiday') doc.hatch(x, yy, size, size, [1, 1, 1]);
    if (withCode) doc.text(x + size / 2, yy + size / 2 + size * 0.17, CODE[m.status], { size: size * 0.5, bold: true, color: m.status === 'open' ? c : [1, 1, 1], align: 'center' });
    if (m.late) doc.rect(x + size - 4.2, yy, 4.2, 4.2, { fill: [0.08, 0.08, 0.1] });
  }
  /** Rows of people against the working days, in blocks that fit the page width. */
  function grid(rows, cell, nameW) {
    const per = Math.max(5, Math.floor((CW - nameW) / cell));
    for (let i = 0; i < workdays.length; i += per) {
      const chunk = workdays.slice(i, i + per);
      room(30 + rows.length * (cell + 3));
      y += 4;
      chunk.forEach((d, j) => {
        const x = M + nameW + j * cell + cell / 2;
        doc.text(x, y + 6, String(parse(d).getUTCDate()), { size: 6.5, color: MUTED, align: 'center' });
        doc.text(x, y + 13, DAYS[dow(d)].slice(0, 1), { size: 6, color: [0.6, 0.6, 0.64], align: 'center' });
      });
      doc.text(M + nameW, y - 1, MONTHS[parse(chunk[0]).getUTCMonth()] + ' ' + parse(chunk[0]).getUTCFullYear(), { size: 6.5, bold: true, color: MUTED });
      y += 17;
      rows.forEach((p) => {
        if (y + cell > BOTTOM) { page(); }
        if (nameW) doc.text(M, y + cell * 0.7, doc.fit(p.name, nameW - 6, 8.5, true), { size: 8.5, bold: true });
        chunk.forEach((d, j) => square(M + nameW + j * cell + 1, y, cell - 2, markBy.get(p.id + '_' + d), cell >= 15));
        y += cell + 3;
      });
      y += 6;
    }
  }
  function legend() {
    room(26);
    let x = M;
    ORDER.forEach((s) => {
      square(x, y + 2, 9, { status: s }, false);
      doc.text(x + 12, y + 10, LABEL[s], { size: 7.5, color: MUTED });
      x += 12 + doc.width(LABEL[s], 7.5) + 12;
    });
    doc.rect(x, y + 2, 9, 9, { stroke: FAINT, lineWidth: 0.5 });
    doc.rect(x + 4.8, y + 2, 4.2, 4.2, { fill: [0.08, 0.08, 0.1] });
    doc.text(x + 12, y + 10, 'Logged late', { size: 7.5, color: MUTED });
    y += 18;
  }

  /* ----- a log of days, one row each ----- */
  function logRows(p, detailed) {
    const dates = new Set();
    data.marks.forEach((m) => { if (m.user_id === p.id) dates.add(m.date); });
    data.entries.forEach((e) => { if (e.user_id === p.id) dates.add(e.date); });
    const sorted = [...dates].sort();
    const colX = { date: M + 8, status: M + 74, tags: M + 170, text: M + 250 };
    const textW = W - M - colX.text;
    if (!sorted.length) { note('Nothing is on record for this period.', { x: M }); return; }
    sorted.forEach((d) => {
      const m = markBy.get(p.id + '_' + d), e = entryBy.get(p.id + '_' + d), off = offBy.get(p.id + '_' + d);
      const status = m ? m.status : e ? 'done' : 'open';
      const lines = [];
      if (e && e.summary) doc.wrap(e.summary, textW, 8.5, true).forEach((t) => lines.push({ t, bold: true }));
      if (detailed && e && e.description) {
        const desc = e.description.length > 360 ? e.description.slice(0, 360) + '…' : e.description;
        doc.wrap(desc, textW, 8).forEach((t) => lines.push({ t, color: MUTED, size: 8 }));
      }
      if (e && e.status === 'rejected') {
        const rv = [...(e.reviews || [])].reverse().find((x) => x.action === 'reject');
        if (rv && rv.remark) doc.wrap('Manager remark: ' + rv.remark, textW, 8).forEach((t) => lines.push({ t, color: COL.changes, size: 8 }));
      }
      if (off && off.note) doc.wrap('Reason: ' + off.note, textW, 8).forEach((t) => lines.push({ t, color: MUTED, size: 8 }));
      if (status === 'missed') lines.push({ t: 'No update was submitted.', color: COL.missed, bold: true });
      if (m && m.late) lines.push({ t: 'Logged late (after the day had ended).', color: [0.5, 0.1, 0.1], size: 8 });
      const tags = e ? e.tags.map((t) => tagLabel.get(t) || t).join(', ') : '';
      const tagLines = doc.wrap(tags, 74, 8);
      const h = Math.max(lines.length * 11, tagLines.length * 10, 11) + 8;
      room(h);
      doc.rect(M, y, 3, h - 2, { fill: COL[status] });
      doc.text(colX.date, y + 10, shortDay(d), { size: 8.5 });
      doc.text(colX.status, y + 10, LABEL[status], { size: 8.5, bold: true, color: COL[status] });
      tagLines.forEach((t, i) => doc.text(colX.tags, y + 10 + i * 10, t, { size: 8, color: MUTED }));
      lines.forEach((l, i) => doc.text(colX.text, y + 10 + i * 11, l.t, { size: l.size || 8.5, bold: !!l.bold, color: l.color || INK }));
      y += h;
      doc.line(M, y - 3, W - M, y - 3, { color: [0.93, 0.93, 0.95], width: 0.5 });
    });
  }

  /* ----- title block ----- */
  page();
  const who = memberId && people[0] ? people[0] : null;
  doc.text(M, y + 14, who ? who.name : 'Team report', { size: 22, bold: true });
  y += 14;
  doc.text(M, y + 18, who ? 'Individual report' : 'Whole team', { size: 10.5, bold: true, color: MUTED });
  doc.text(M, y + 33, data.project.name + (data.project.workspace_name ? ' · ' + data.project.workspace_name : ''), { size: 10.5 });
  doc.text(M, y + 48, longDate(from) + ' to ' + longDate(to) + (who ? '   ·   on the record since ' + longDate(who.since) : ''), { size: 10.5 });
  y += 56;
  doc.line(M, y, W - M, y, { color: INK, width: 1 });
  y += 4;

  if (!people.length) {
    note('There are no team members on this project yet.', { size: 10 });
  } else if (!who) {
    /* ----- team: summary table ----- */
    heading('Summary for the period');
    const cols = [['Member', 110, 'left'], ['Consistency', 62], ['Delivered', 58], ['Changes', 52], ['Missed', 50], ['Late', 40], ['Leave', 40], ['Holiday', 46], ['Streak', 53]];
    const xs = []; let acc = M; cols.forEach(([, w]) => { xs.push(acc); acc += w; });
    const head = () => {
      doc.rect(M, y, CW, 17, { fill: [0.94, 0.94, 0.96] });
      cols.forEach(([n, w, a], i) => doc.text(a === 'left' ? xs[i] + 6 : xs[i] + w / 2, y + 12, n, { size: 8, bold: true, color: MUTED, align: a === 'left' ? undefined : 'center' }));
      y += 17;
    };
    head();
    const tot = { delivered: 0, changes: 0, missed: 0, late: 0, leave: 0, holiday: 0, counted: 0 };
    people.forEach((p) => {
      const s = stats.get(p.id), r = recordBy.get(p.id) || { streak: 0 };
      if (y + 20 > BOTTOM) { page(); head(); }
      Object.keys(tot).forEach((k) => { tot[k] += s[k]; });
      const cells = [p.name, s.score == null ? 'New' : s.score + '%', s.delivered, s.changes, s.missed, s.late, s.leave, s.holiday, r.streak];
      cols.forEach(([, w, a], i) => {
        const o = { size: 9.5, bold: i === 0 || i === 1 || (i === 4 && s.missed > 0), align: a === 'left' ? undefined : 'center' };
        if (i === 0) o.size = 9.5;
        if (i === 1) o.color = scoreColor(s.score);
        if (i === 4 && s.missed > 0) o.color = COL.missed;
        if (i === 5 && s.late > 0) o.color = [0.5, 0.1, 0.1];
        const txt = i === 0 ? doc.fit(String(cells[i]), w - 10, 9.5, true) : String(cells[i]);
        doc.text(a === 'left' ? xs[i] + 6 : xs[i] + w / 2, y + 13, txt, o);
      });
      y += 20;
      doc.line(M, y, W - M, y, { color: [0.92, 0.92, 0.94], width: 0.5 });
    });
    if (people.length > 1) {
      room(22);
      const ts = pct(tot.delivered, tot.counted);
      const cells = ['Whole team', ts == null ? 'New' : ts + '%', tot.delivered, tot.changes, tot.missed, tot.late, tot.leave, tot.holiday, ''];
      doc.rect(M, y, CW, 20, { fill: [0.97, 0.97, 0.98] });
      cols.forEach(([, w, a], i) => doc.text(a === 'left' ? xs[i] + 6 : xs[i] + w / 2, y + 13, String(cells[i]), { size: 9.5, bold: true, align: a === 'left' ? undefined : 'center', color: i === 1 ? scoreColor(ts) : INK }));
      y += 22;
    }
    note('Consistency is delivered days out of the working days that count in this period (delivered, changes requested and missed). Leave and holidays are not counted, and updates still waiting for review count as delivered. Streak is the current run of working days with an update, up to today.', { size: 8 });

    /* ----- team: day by day ----- */
    heading('Day by day', 22);
    grid(people, 17, 100);
    legend();

    /* ----- team: missed and late ----- */
    const missed = [], late = [];
    people.forEach((p) => data.marks.forEach((m) => {
      if (m.user_id !== p.id) return;
      if (m.status === 'missed') missed.push({ p, d: m.date });
      if (m.late) late.push({ p, d: m.date, status: m.status });
    }));
    heading('Missed days', 14);
    if (!missed.length) note('No missed days in this period.', { size: 9, color: COL.done });
    else people.forEach((p) => {
      const mine = missed.filter((x) => x.p.id === p.id);
      if (!mine.length) return;
      const text = mine.map((x) => shortDay(x.d)).join(', ');
      doc.wrap(text, CW - 118, 9).forEach((ln, i) => {
        room(14); y += 13;
        if (!i) doc.text(M, y, doc.fit(p.name + ' (' + mine.length + ')', 112, 9, true), { size: 9, bold: true, color: COL.missed });
        doc.text(M + 118, y, ln, { size: 9 });
      });
      y += 2;
    });
    heading('Logged late', 14);
    if (!late.length) note('Nothing was logged late in this period.', { size: 9, color: COL.done });
    else people.forEach((p) => {
      const mine = late.filter((x) => x.p.id === p.id);
      if (!mine.length) return;
      const text = mine.map((x) => shortDay(x.d)).join(', ');
      doc.wrap(text, CW - 118, 9).forEach((ln, i) => {
        room(14); y += 13;
        if (!i) doc.text(M, y, doc.fit(p.name + ' (' + mine.length + ')', 112, 9, true), { size: 9, bold: true });
        doc.text(M + 118, y, ln, { size: 9 });
      });
      y += 2;
    });

    /* ----- team: work log ----- */
    people.forEach((p) => {
      page();
      doc.text(M, y + 14, p.name, { size: 15, bold: true });
      const s = stats.get(p.id);
      doc.text(W - M, y + 14, (s.score == null ? 'New' : s.score + '% consistency') + '  ·  ' + s.delivered + ' delivered  ·  ' + s.missed + ' missed', { size: 9, color: scoreColor(s.score), bold: true, align: 'right' });
      y += 22;
      doc.line(M, y, W - M, y, { color: INK, width: 0.8 });
      y += 5;
      logRows(p, false);
    });
  } else {
    /* ----- individual ----- */
    const s = stats.get(who.id), r = recordBy.get(who.id) || { streak: 0, best: 0, score: null, tracked: 0 };
    heading('This period', 14);
    const tiles = [
      [s.score == null ? 'New' : s.score + '%', 'Consistency', scoreColor(s.score)],
      [String(s.delivered), 'Delivered', COL.done],
      [String(s.changes), 'Changes requested', s.changes ? COL.changes : MUTED],
      [String(s.missed), 'Missed', s.missed ? COL.missed : MUTED],
      [String(s.late), 'Logged late', s.late ? [0.5, 0.1, 0.1] : MUTED],
      [String(s.leave + s.holiday), 'Days away', MUTED],
    ];
    const tw = (CW - 5 * 8) / 6;
    tiles.forEach(([v, l, c], i) => {
      const x = M + i * (tw + 8);
      doc.rect(x, y + 4, tw, 46, { stroke: FAINT });
      doc.rect(x, y + 4, 3, 46, { fill: c });
      doc.text(x + 11, y + 28, v, { size: 18, bold: true, color: c });
      doc.text(x + 11, y + 42, l, { size: 7.5, color: MUTED });
    });
    y += 56;
    note('Away: ' + s.leave + ' leave, ' + s.holiday + ' holiday.   Current streak: ' + r.streak + ' working days (best ' + r.best + ').   All time: ' +
      (r.score == null ? 'no counted days yet' : r.score + '% consistency over ' + r.tracked + ' counted days') + '.', { size: 8.5 });
    heading('Day by day', 14);
    grid([who], 21, 0);
    legend();
    heading('Daily log', 10);
    logRows(who, true);
  }

  /* ----- footer on every page ----- */
  const total = doc.pages.length;
  doc.pages.forEach((_, i) => {
    doc.cur = doc.pages[i];
    doc.line(M, H - 40, W - M, H - 40, { color: FAINT });
    doc.text(M, H - 27, 'Generated ' + longDate(today) + (generatedBy ? ' by ' + generatedBy : '') + '. Confidential: includes leave reasons and manager remarks.', { size: 7.5, color: MUTED });
    doc.text(W - M, H - 27, 'Page ' + (i + 1) + ' of ' + total, { size: 7.5, color: MUTED, align: 'right' });
  });
  return doc.build();
}

module.exports = { buildReport };
