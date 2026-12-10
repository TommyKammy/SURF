// Split a SQLite script into complete statements without depending on how it is
// formatted. Semicolons inside strings, quoted identifiers and comments are not
// separators, and semicolons inside CREATE TRIGGER ... BEGIN ... END bodies are
// part of that trigger. CASE ... END inside a trigger body is tracked so its END
// cannot be mistaken for the trigger's END.
//
// The returned statements do not include the trailing semicolon. A non-empty
// tail without a final semicolon is rejected: feeding it to D1 would either be
// an incomplete statement or silently leave part of a migration unapplied.

const whitespace = new Set([' ', '\t', '\n', '\r', '\f', '\v']);
const bodyStarters = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'WITH', 'END']);

function lineAt(sql, index) {
  let line = 1;
  for (let i = 0; i < index && i < sql.length; i += 1) {
    if (sql[i] === '\n') line += 1;
  }
  return line;
}

function fail(source, sql, index, message) {
  throw new Error(`${source}:${lineAt(sql, index)}: ${message}`);
}

function isIdentifierStart(code) {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code >= 0x80;
}

function isIdentifierPart(code) {
  return isIdentifierStart(code) || (code >= 48 && code <= 57) || code === 36;
}

function skipQuoted(sql, start, quote, source) {
  let i = start + 1;
  while (i < sql.length) {
    if (sql[i] === quote) {
      if (sql[i + 1] === quote) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i += 1;
  }
  return fail(source, sql, start, `unterminated ${quote} quoted value`);
}

function skipBracket(sql, start, source) {
  const end = sql.indexOf(']', start + 1);
  if (end === -1) return fail(source, sql, start, 'unterminated [quoted identifier]');
  return end + 1;
}

function skipBlockComment(sql, start, source) {
  const end = sql.indexOf('*/', start + 2);
  if (end === -1) return fail(source, sql, start, 'unterminated block comment');
  return end + 2;
}

function nextKeyword(sql, start, source) {
  let i = start;
  while (i < sql.length) {
    const ch = sql[i];
    if (whitespace.has(ch)) {
      i += 1;
      continue;
    }
    if (ch === '-' && sql[i + 1] === '-') {
      const newline = sql.indexOf('\n', i + 2);
      i = newline === -1 ? sql.length : newline + 1;
      continue;
    }
    if (ch === '/' && sql[i + 1] === '*') {
      i = skipBlockComment(sql, i, source);
      continue;
    }
    if (!isIdentifierStart(ch.charCodeAt(0))) return null;
    const tokenStart = i;
    i += 1;
    while (i < sql.length && isIdentifierPart(sql[i].charCodeAt(0))) i += 1;
    return sql.slice(tokenStart, i).toUpperCase();
  }
  return null;
}

function isTriggerTiming(token, next) {
  if (token === 'BEFORE' || token === 'AFTER') {
    return next === 'INSERT' || next === 'UPDATE' || next === 'DELETE';
  }
  return token === 'INSTEAD' && next === 'OF';
}

function detectTrigger(leading) {
  if (leading[0] !== 'CREATE') return false;
  if (leading[1] === 'TRIGGER') return true;
  return (leading[1] === 'TEMP' || leading[1] === 'TEMPORARY') && leading[2] === 'TRIGGER';
}

function triggerImpossible(leading) {
  if (leading[0] !== 'CREATE') return true;
  if (leading.length < 2) return false;
  if (leading[1] === 'TRIGGER') return false;
  if (leading[1] !== 'TEMP' && leading[1] !== 'TEMPORARY') return true;
  if (leading.length < 3) return false;
  return leading[2] !== 'TRIGGER';
}

/**
 * @param {string} sql
 * @param {string} [source]
 * @returns {string[]}
 */
export function splitSqlStatements(sql, source = 'SQL') {
  const statements = [];
  let start = 0;
  let hasContent = false;
  let leading = [];
  let trigger = null;

  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];

    if (whitespace.has(ch)) {
      i += 1;
      continue;
    }

    if (ch === '-' && sql[i + 1] === '-') {
      const newline = sql.indexOf('\n', i + 2);
      i = newline === -1 ? sql.length : newline + 1;
      continue;
    }

    if (ch === '/' && sql[i + 1] === '*') {
      i = skipBlockComment(sql, i, source);
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      hasContent = true;
      if (trigger?.phase === 'body') trigger.atStatementStart = false;
      i = skipQuoted(sql, i, ch, source);
      continue;
    }

    if (ch === '[') {
      hasContent = true;
      if (trigger?.phase === 'body') trigger.atStatementStart = false;
      i = skipBracket(sql, i, source);
      continue;
    }

    if (ch === ';') {
      if (trigger?.phase === 'body') {
        // This semicolon ends an inner trigger statement, not the trigger.
        trigger.atStatementStart = true;
        i += 1;
        continue;
      }
      if (trigger?.phase === 'header' && trigger.confirmed) {
        fail(source, sql, i, 'semicolon before CREATE TRIGGER body BEGIN');
      }
      if (hasContent) statements.push(sql.slice(start, i).trim());
      i += 1;
      start = i;
      hasContent = false;
      leading = [];
      trigger = null;
      continue;
    }

    hasContent = true;

    const code = ch.charCodeAt(0);
    if (isIdentifierStart(code)) {
      const tokenStart = i;
      i += 1;
      while (i < sql.length && isIdentifierPart(sql[i].charCodeAt(0))) i += 1;
      const token = sql.slice(tokenStart, i).toUpperCase();

      if (!trigger && leading.length < 3) {
        leading.push(token);
        if (detectTrigger(leading)) {
          trigger = { phase: 'header', caseDepth: 0, start: tokenStart, confirmed: false };
        } else if (triggerImpossible(leading)) {
          leading = [];
        }
      }

      if (trigger?.phase === 'header') {
        if (token === 'BEFORE' || token === 'AFTER' || token === 'INSTEAD') {
          if (isTriggerTiming(token, nextKeyword(sql, i, source))) trigger.confirmed = true;
        } else if (token === 'CASE') {
          trigger.caseDepth += 1;
        } else if (token === 'END') {
          if (trigger.caseDepth > 0) trigger.caseDepth -= 1;
        } else if (token === 'BEGIN' && trigger.confirmed && trigger.caseDepth === 0) {
          // BEGIN can also be an unquoted column name in the WHEN expression.
          if (bodyStarters.has(nextKeyword(sql, i, source))) {
            trigger.phase = 'body';
            trigger.atStatementStart = true;
          }
        }
      } else if (trigger?.phase === 'body') {
        if (token === 'CASE') {
          trigger.caseDepth += 1;
          trigger.atStatementStart = false;
        } else if (token === 'END') {
          if (trigger.caseDepth > 0) {
            trigger.caseDepth -= 1;
          } else if (trigger.atStatementStart) {
            trigger.phase = 'done';
          }
          trigger.atStatementStart = false;
        } else {
          trigger.atStatementStart = false;
        }
      }
      continue;
    }

    if (trigger?.phase === 'header' && !trigger.confirmed && ch === '(') {
      // CREATE TABLE trigger (...), not CREATE TRIGGER.
      trigger = null;
      leading = [];
    } else if (trigger?.phase === 'body') {
      trigger.atStatementStart = false;
    }
    i += 1;
  }

  if (trigger?.phase === 'body') {
    fail(source, sql, trigger.start, 'incomplete CREATE TRIGGER: missing END');
  }
  if (trigger?.phase === 'header' && trigger.confirmed) {
    fail(source, sql, trigger.start, 'incomplete CREATE TRIGGER: missing BEGIN ... END');
  }
  if (hasContent) {
    fail(source, sql, start, 'incomplete SQL statement: missing terminating semicolon');
  }

  return statements;
}
