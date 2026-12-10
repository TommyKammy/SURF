// Cabinet Office holiday CSV import for the SLA calendar.
//
// The official CSV is published as Shift_JIS without a BOM, but locally saved
// copies can be UTF-8 with or without a BOM. This module is dependency-free and
// deliberately has no DOM or network access so the parsing rules can be tested
// directly in Node as well as used by the browser form.

export const HOLIDAY_CSV_URL = 'https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html';
export const HOLIDAY_CSV_DOWNLOAD_URL = 'https://www8.cao.go.jp/chosei/shukujitsu/syukujitsu.csv';

const UTF8_BOM = [0xef, 0xbb, 0xbf];
const DATE_PATTERN = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/;

function bytesOf(input) {
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (typeof input === 'string') return new TextEncoder().encode(input);
  throw new TypeError('CSV data must be an ArrayBuffer, a byte view, or text.');
}

function hasUtf8Bom(bytes) {
  return bytes.length >= 3 && bytes[0] === UTF8_BOM[0] && bytes[1] === UTF8_BOM[1] && bytes[2] === UTF8_BOM[2];
}

/** Decode UTF-8 (with or without a BOM), then fall back to Shift_JIS. */
export function decodeHolidayCsv(input) {
  const bytes = bytesOf(input);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    if (hasUtf8Bom(bytes)) throw new Error('UTF-8 CSV is not valid.');
  }
  try {
    return new TextDecoder('shift_jis', { fatal: true }).decode(bytes);
  } catch {
    // The non-fatal decoder keeps the valid rows usable and lets the date
    // validation report the remaining lines instead of rejecting the file.
    return new TextDecoder('shift_jis').decode(bytes);
  }
}

function pad(value) {
  return String(value).padStart(2, '0');
}

/** Normalize `YYYY/M/D` or `YYYY-MM-DD` to a real `YYYY-MM-DD` date. */
export function normalizeHolidayDate(value) {
  const text = String(value ?? '').replace(/^\uFEFF/, '').trim();
  const match = DATE_PATTERN.exec(text);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 2200) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null;
  }
  return `${year}-${pad(month)}-${pad(day)}`;
}

/**
 * Small RFC 4180-style reader. It understands quoted fields, escaped quotes and
 * newlines inside quotes, which keeps the importer safe for spreadsheets that
 * add a comma to a holiday name.
 */
export function parseCsvRows(text) {
  const rows = [];
  let cells = [];
  let field = '';
  let quoted = false;
  let line = 1;
  let rowLine = 1;

  const finishRow = () => {
    cells.push(field);
    rows.push({ line: rowLine, cells });
    cells = [];
    field = '';
  };

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        if (character === '\n') line += 1;
        field += character;
      }
      continue;
    }
    if (character === '"' && field === '') {
      quoted = true;
    } else if (character === ',') {
      cells.push(field);
      field = '';
    } else if (character === '\r' || character === '\n') {
      if (character === '\r' && text[index + 1] === '\n') index += 1;
      finishRow();
      line += 1;
      rowLine = line;
    } else {
      field += character;
    }
  }
  if (field !== '' || cells.length > 0) finishRow();
  return rows;
}

function isHeaderRow(cells) {
  const first = String(cells[0] ?? '').trim().toLowerCase();
  return first.includes('月日') || first === 'date' || first.includes('holiday date');
}

/**
 * Parse a holiday CSV. Invalid dates are reported with their source line and
 * never stop valid rows from being imported. Duplicate dates inside one file
 * are counted once.
 */
export function parseHolidayCsv(input) {
  const text = typeof input === 'string' ? input : decodeHolidayCsv(input);
  const dates = [];
  const invalid = [];
  const seen = new Set();
  let duplicates = 0;
  let sawDate = false;

  for (const row of parseCsvRows(text)) {
    if (row.cells.every((cell) => String(cell).trim() === '')) continue;
    const raw = String(row.cells[0] ?? '').trim();
    const date = normalizeHolidayDate(raw);
    if (date !== null) {
      sawDate = true;
      if (seen.has(date)) duplicates += 1;
      else {
        seen.add(date);
        dates.push(date);
      }
      continue;
    }
    if (!sawDate && isHeaderRow(row.cells)) continue;
    invalid.push({ line: row.line, value: raw });
  }
  return { dates, invalid, duplicates };
}

/**
 * Union imported dates with the dates already present in the form. Existing
 * text (including manual comments) is preserved verbatim; only missing dates
 * are appended. Re-importing the same file therefore adds nothing.
 */
export function mergeHolidayText(currentText, importedDates) {
  const current = String(currentText ?? '');
  const present = new Set();
  for (const line of current.split(/\r?\n/)) {
    const date = normalizeHolidayDate(line);
    if (date !== null) present.add(date);
  }
  const added = [];
  let duplicates = 0;
  for (const value of importedDates) {
    const date = normalizeHolidayDate(value);
    if (date === null) continue;
    if (present.has(date)) {
      duplicates += 1;
      continue;
    }
    present.add(date);
    added.push(date);
  }
  let value = current;
  if (added.length > 0) {
    if (value !== '' && !value.endsWith('\n')) value += '\n';
    value += added.join('\n');
  }
  return { value, added: added.length, duplicates };
}

/** Read a File selected in the browser and return parsed holiday dates. */
export async function readHolidayCsvFile(file) {
  return parseHolidayCsv(await file.arrayBuffer());
}
