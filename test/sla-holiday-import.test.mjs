import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  decodeHolidayCsv,
  mergeHolidayText,
  normalizeHolidayDate,
  parseHolidayCsv,
} from '../public/holiday-csv.js';

// Real Shift_JIS bytes (no BOM) for:
//   国民の祝日・休日月日,国民の祝日・休日名称
//   2026/1/1,元日
//   2026/1/2,振替休日
const shiftJisHolidayCsv = Uint8Array.from([
  0x8d, 0x91, 0x96, 0xaf, 0x82, 0xcc, 0x8f, 0x6a, 0x93, 0xfa, 0x81, 0x45, 0x8b, 0x78, 0x93, 0xfa,
  0x8c, 0x8e, 0x93, 0xfa, 0x2c, 0x8d, 0x91, 0x96, 0xaf, 0x82, 0xcc, 0x8f, 0x6a, 0x93, 0xfa, 0x81,
  0x45, 0x8b, 0x78, 0x93, 0xfa, 0x96, 0xbc, 0x8f, 0xcc, 0x0d, 0x0a,
  0x32, 0x30, 0x32, 0x36, 0x2f, 0x31, 0x2f, 0x31, 0x2c, 0x8c, 0xb3, 0x93, 0xfa, 0x0d, 0x0a,
  0x32, 0x30, 0x32, 0x36, 0x2f, 0x31, 0x2f, 0x32, 0x2c, 0x90, 0x55, 0x91, 0xd6, 0x8b, 0x78, 0x93,
  0xfa, 0x0d, 0x0a,
]);

test('parses UTF-8 with a BOM, validates dates and counts duplicates', () => {
  const text = '\uFEFF国民の祝日・休日月日,国民の祝日・休日名称\r\n'
    + '2026/1/1,元日\r\n'
    + '2026/1/2,振替休日\r\n'
    + '2026/2/30,存在しない日\r\n'
    + '2026/1/1,重複\r\n';
  const parsed = parseHolidayCsv(new TextEncoder().encode(text));
  assert.deepEqual(parsed.dates, ['2026-01-01', '2026-01-02']);
  assert.deepEqual(parsed.invalid, [{ line: 4, value: '2026/2/30' }]);
  assert.equal(parsed.duplicates, 1);
});

test('parses UTF-8 without a BOM and quoted fields', () => {
  const text = 'date,name\n"2026-01-01","元日, 祝日"\n2026-01-02,"引用""符"\n';
  const parsed = parseHolidayCsv(text);
  assert.deepEqual(parsed.dates, ['2026-01-01', '2026-01-02']);
  assert.deepEqual(parsed.invalid, []);
});

test('normalizes slash and dash dates while rejecting impossible dates', () => {
  assert.equal(normalizeHolidayDate(' 2026/1/2 '), '2026-01-02');
  assert.equal(normalizeHolidayDate('2026-01-02'), '2026-01-02');
  assert.equal(normalizeHolidayDate('2026-02-29'), null);
  assert.equal(normalizeHolidayDate('1899-12-31'), null);
  assert.equal(normalizeHolidayDate('2026/13/1'), null);
  assert.equal(normalizeHolidayDate('2026年1月1日'), null);
});

test('merges with manual text and never duplicates a re-import', () => {
  const current = '2026-01-01\n手入力のメモ\n2026-01-02';
  const first = mergeHolidayText(current, ['2026-01-02', '2026-01-03', '2026-01-03']);
  assert.equal(first.added, 1);
  assert.equal(first.duplicates, 2);
  assert.equal(first.value, '2026-01-01\n手入力のメモ\n2026-01-02\n2026-01-03');

  const second = mergeHolidayText(first.value, ['2026-01-01', '2026-01-02', '2026-01-03']);
  assert.equal(second.added, 0);
  assert.equal(second.duplicates, 3);
  assert.equal(second.value, first.value);
});

test('decodes a real Shift_JIS CSV and merges without duplicating dates', () => {
  const text = decodeHolidayCsv(shiftJisHolidayCsv);
  assert.match(text, /^国民の祝日・休日月日,国民の祝日・休日名称\r\n/);
  assert.match(text, /元日/);
  assert.match(text, /振替休日/);

  const parsed = parseHolidayCsv(shiftJisHolidayCsv);
  assert.deepEqual(parsed.dates, ['2026-01-01', '2026-01-02']);
  assert.deepEqual(parsed.invalid, []);
  assert.equal(parsed.duplicates, 0);

  const existing = '2026-01-02\n手入力のメモ';
  const merged = mergeHolidayText(existing, parsed.dates);
  assert.equal(merged.added, 1);
  assert.equal(merged.duplicates, 1);
  assert.equal(merged.value, '2026-01-02\n手入力のメモ\n2026-01-01');

  const repeated = mergeHolidayText(merged.value, parsed.dates);
  assert.equal(repeated.added, 0);
  assert.equal(repeated.duplicates, 2);
  assert.equal(repeated.value, merged.value);
});
