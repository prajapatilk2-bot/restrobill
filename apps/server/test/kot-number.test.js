// Item 9: the KOT number is a running number that starts again at 1 each day (restaurant's own timezone).
// Plain Node test on the compiled server – no browser, no clock tricks needed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { kotDayKey, takeNextKotNumber } = require('../dist/modules/kot/kot.service');

const freshDb = () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE sequences (key TEXT PRIMARY KEY, current_value INTEGER NOT NULL)');
  return db;
};

test('numbers run 1, 2, 3 … within one day', () => {
  const db = freshDb();
  const key = kotDayKey('2026-03-10T08:00:00.000Z', 'Asia/Kolkata');
  assert.deepEqual([1, 2, 3, 4].map(() => takeNextKotNumber(db, key)), [1, 2, 3, 4]);
});

test('the number starts again at 1 on the next day', () => {
  const db = freshDb();
  const day1 = kotDayKey('2026-03-10T08:00:00.000Z', 'Asia/Kolkata');
  const day2 = kotDayKey('2026-03-11T08:00:00.000Z', 'Asia/Kolkata');
  assert.notEqual(day1, day2);
  assert.equal(takeNextKotNumber(db, day1), 1);
  assert.equal(takeNextKotNumber(db, day1), 2);
  assert.equal(takeNextKotNumber(db, day2), 1);   // new day → 1
  assert.equal(takeNextKotNumber(db, day2), 2);
  assert.equal(takeNextKotNumber(db, day1), 3);   // an old day carries on from where it was
});

test('the day changes at midnight in the restaurant\'s timezone, not UTC', () => {
  // 18:29 UTC = 23:59 in India (same day); 18:31 UTC = 00:01 the next day in India
  assert.equal(kotDayKey('2026-03-10T18:29:00.000Z', 'Asia/Kolkata'), '2026-03-10');
  assert.equal(kotDayKey('2026-03-10T18:31:00.000Z', 'Asia/Kolkata'), '2026-03-11');
  assert.equal(kotDayKey('2026-03-10T18:31:00.000Z', 'UTC'), '2026-03-10');
});

test('a bad timezone setting does not break printing', () => {
  assert.match(kotDayKey('2026-03-10T08:00:00.000Z', 'Not/AZone'), /^2026-03-10$/);
});
