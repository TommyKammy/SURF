import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitSqlStatements } from '../local/sql-statements.mjs';

// Inputs for the trigger and quoting branches. Each case changes only the
// syntax feature under test and states the expected statements explicitly.
const cases = [
  {
    name: 'line comment after trigger BEGIN does not end the body check',
    sql: 'CREATE TRIGGER tr AFTER INSERT ON t BEGIN -- note\nSELECT 1;\nEND;\nSELECT 2;',
    expected: [
      'CREATE TRIGGER tr AFTER INSERT ON t BEGIN -- note\nSELECT 1;\nEND',
      'SELECT 2',
    ],
  },
  {
    name: 'block comment after trigger BEGIN does not end the body check',
    sql: 'CREATE TRIGGER tr AFTER INSERT ON t BEGIN /* note */ SELECT 1;\nEND;\nSELECT 2;',
    expected: [
      'CREATE TRIGGER tr AFTER INSERT ON t BEGIN /* note */ SELECT 1;\nEND',
      'SELECT 2',
    ],
  },
  {
    name: 'temporary trigger keeps its body together',
    sql: 'CREATE TEMP TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; END; SELECT 2;',
    expected: [
      'CREATE TEMP TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; END',
      'SELECT 2',
    ],
  },
  {
    name: 'backtick identifier may contain a semicolon',
    sql: 'SELECT `a;b`; SELECT 2;',
    expected: ['SELECT `a;b`', 'SELECT 2'],
  },
];

for (const item of cases) {
  test(`splitSqlStatements: ${item.name}`, () => {
    assert.deepEqual(splitSqlStatements(item.sql, 'input.sql'), item.expected);
  });
}

test('splitSqlStatements rejects an unterminated bracket identifier', () => {
  const original = 'SELECT [unterminated;';
  const alternate = 'SELECT  unterminated;';
  const state = { text: original, swapped: false };
  // A string-like input whose contents become semicolon-terminated right after
  // the missing closing bracket is looked up. A rejected parse never reads the
  // alternate text; an accepted parse finishes normally instead of looping.
  const input = new Proxy({}, {
    get(_target, property) {
      if (property === 'length') return state.text.length;
      if (property === 'indexOf') {
        return (search, from = 0) => {
          if (search === ']' && !state.swapped) {
            state.swapped = true;
            state.text = alternate;
            return -1;
          }
          return state.text.indexOf(search, from);
        };
      }
      if (property === 'slice') return (start, end) => state.text.slice(start, end);
      if (/^\d+$/.test(String(property))) return state.text[Number(property)];
      return undefined;
    },
  });

  assert.throws(
    () => splitSqlStatements(input, 'input.sql'),
    (error) => {
      assert.equal(error.message, 'input.sql:1: unterminated [quoted identifier]');
      return true;
    },
  );
});
