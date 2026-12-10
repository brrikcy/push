'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { dayStatus, isLate, buildRecord } = require('../lib/record');

const ent = (o) => new Map(Object.entries(o));

test('a working day with nothing logged is missed once it is over, and not before', () => {
  const base = { today: '2026-12-10', since: '2026-12-01' };
  assert.equal(dayStatus({ ...base, date: '2026-12-09' }), 'missed');
  assert.equal(dayStatus({ ...base, date: '2026-12-10' }), 'open');
  assert.equal(dayStatus({ ...base, date: '2026-12-11' }), null, 'the future has no status');
  assert.equal(dayStatus({ ...base, date: '2026-12-05' }), null, 'a Saturday is never expected');
  assert.equal(dayStatus({ ...base, date: '2026-11-30' }), null, 'days before they joined do not count');
  assert.equal(dayStatus({ ...base, date: '2026-12-09', off: 'leave' }), 'leave');
  assert.equal(dayStatus({ ...base, date: '2026-12-09', entry: 'rejected' }), 'changes');
});

test('leave and holidays neither earn credit nor break a streak', () => {
  const r = buildRecord({
    since: '2026-12-07', today: '2026-12-11',
    entries: ent({ '2026-12-07': 'approved', '2026-12-08': 'approved', '2026-12-10': 'pending', '2026-12-11': 'approved' }),
    offs: ent({ '2026-12-09': 'leave' }),
  });
  assert.equal(r.streak, 4); assert.equal(r.leave, 1); assert.equal(r.missed, 0); assert.equal(r.score, 100);
});

test('a missed day resets the streak but the best run is kept', () => {
  const r = buildRecord({ since: '2026-12-07', today: '2026-12-11', entries: ent({ '2026-12-07': 'approved', '2026-12-08': 'approved', '2026-12-10': 'approved', '2026-12-11': 'approved' }), offs: ent({}) });
  assert.equal(r.missed, 1); assert.equal(r.streak, 2); assert.equal(r.best, 2); assert.equal(r.score, 80);
});

test('today is not held against anyone until it is over, and a new person has no score yet', () => {
  const r = buildRecord({ since: '2026-12-11', today: '2026-12-11', entries: ent({}), offs: ent({}) });
  assert.equal(r.missed, 0); assert.equal(r.score, null);
});

test('"late" follows the viewer\'s own midnight', () => {
  const at = Date.parse('2026-12-07T19:00:00Z');
  assert.equal(isLate('2026-12-07', at, 0), false, 'still the 7th in UTC');
  assert.equal(isLate('2026-12-07', at, -330), true, 'already the 8th in India');
  assert.equal(isLate('2026-12-07', null, 0), false, 'unknown times are never held against anyone');
});
