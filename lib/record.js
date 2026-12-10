'use strict';
// The rules behind the team record: what each person's day counts as, and the running totals that follow.
// Dates are plain YYYY-MM-DD strings. Nothing here touches the database, so the rules are easy to test.
//
// Status of a person on a day:
//   done      an update was submitted and approved
//   review    an update was submitted and is waiting for the project manager
//   changes   the project manager sent it back
//   missed    a working day (Mon-Fri) that passed with no update and no leave. This stays on the record.
//   open      today, nothing logged yet (not counted against anyone until the day is over)
//   leave / holiday   marked by the person; excluded from the score

const dayShift = (date, n) => { const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const isWeekend = (date) => { const w = new Date(date + 'T00:00:00Z').getUTCDay(); return w === 0 || w === 6; };
const dateOfMs = (ms) => new Date(ms).toISOString().slice(0, 10);

/** The status of one person on one day, or null when nothing is expected and nothing was recorded. */
function dayStatus({ date, today, since, entry, off }) {
  if (off) return off; // 'leave' | 'holiday'
  if (entry) return entry === 'approved' ? 'done' : entry === 'rejected' ? 'changes' : 'review';
  if (isWeekend(date) || date < since || date > today) return null;
  return date === today ? 'open' : 'missed';
}

/**
 * Whether something was logged after its day had ended. `tzo` is the viewer's getTimezoneOffset() in minutes,
 * so "the end of the day" means their midnight rather than the server's.
 */
function isLate(date, atMs, tzo = 0) {
  if (atMs == null) return false; // older records do not know when they were first logged
  return atMs >= Date.parse(date + 'T00:00:00Z') + 864e5 + tzo * 60000;
}

/**
 * Running totals for one person, from the day they started until today.
 *   entries: Map date -> entry status ('approved' | 'pending' | 'rejected')
 *   offs:    Map date -> 'leave' | 'holiday'
 * Weekends never count. Leave and holidays are neither credit nor blame: they leave the score and the streak alone.
 * Submitted-but-unreviewed days count as delivered, so a slow reviewer never costs anyone points.
 */
function buildRecord({ since, today, entries, offs }) {
  const r = { done: 0, review: 0, changes: 0, missed: 0, leave: 0, holiday: 0, streak: 0, best: 0 };
  let run = 0;
  const first = since < dayShift(today, -1100) ? dayShift(today, -1100) : since;
  for (let d = first; d <= today; d = dayShift(d, 1)) {
    if (isWeekend(d)) continue;
    const s = dayStatus({ date: d, today, since, entry: entries.get(d), off: offs.get(d) });
    if (s === null || s === 'open') continue;
    r[s]++;
    if (s === 'leave' || s === 'holiday') continue;
    if (s === 'done' || s === 'review') { run++; if (run > r.best) r.best = run; } else run = 0;
  }
  r.streak = run;
  r.tracked = r.done + r.review + r.changes + r.missed;
  r.score = r.tracked ? Math.round((100 * (r.done + r.review)) / r.tracked) : null;
  return r;
}

module.exports = { dayStatus, isLate, buildRecord, dayShift, isWeekend, dateOfMs };
