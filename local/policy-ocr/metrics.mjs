// Count Unicode code points. Keep punctuation, case and digits significant.
const normalize = text => text.normalize('NFKC').replace(/\s/gu, '');

function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (const [i, char] of a.entries()) {
    let diagonal = row[0];
    row[0] = i + 1;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j];
      row[j] = Math.min(above + 1, row[j - 1] + 1, diagonal + Number(char !== b[j - 1]));
      diagonal = above;
    }
  }
  return row[b.length];
}

export function score({ lines, footer = '', terms = [] }, text) {
  const expected = [...normalize(lines.join('') + footer)];
  const actual = normalize(text);
  const missing = terms.filter(term => {
    const key = normalize(term);
    // A suffix of a different number must not count as a match (e.g. 130日 vs 30日).
    for (let i = actual.indexOf(key); i >= 0; i = actual.indexOf(key, i + 1)) {
      if (/^\d/.test(key) && /\d/.test(actual[i - 1])) continue;
      if (/\d$/.test(key) && /\d/.test(actual[i + key.length])) continue;
      return false;
    }
    return true;
  });
  return { errors: distance(expected, [...actual]), chars: expected.length, missing, terms: terms.length };
}

export { joinJapanese } from '../../public/policy-spacing.js';
