// TSV level 5 is a word. Coordinates are relative to the rendered page,
// so a preview at a different scale can show the same regions.
export function uncertainWords(tsv, width, height) {
  const words = [];
  for (const line of (tsv || '').split('\n')) {
    if (!line.startsWith('5\t')) continue;
    const cells = line.split('\t');
    const [x,y,w,h,confidence] = cells.slice(6,11).map(Number);
    const text = cells[11]?.trim();
    if (!text || !cells[10]?.trim() || !(confidence >= 0 && confidence < 80)
      || !(x >= 0 && y >= 0 && w > 0 && h > 0 && x+w <= width && y+h <= height)) continue;
    words.push({ text, confidence:Math.floor(confidence), x:x/width, y:y/height, w:w/width, h:h/height });
  }
  return words;
}

// Keep offsets in the editable string, including full-width characters.
// These are review cues, not a determination of compliance.
const terms = /(?:第[ \t]*)?[0-9０-９]+(?:[.,．，][0-9０-９]+)*(?:[ \t]*(?:時間|か月|ヶ月|営業日|日間?|年|月|分|秒|条|章|節|回|[%％]|[a-z]+\b))?|(?:第)?[〇零一二三四五六七八九十百千]+(?:時間|か月|ヶ月|営業日|日間?|年|月|分|秒|条|章|節|回)|(?:し|け|え|き|っ)?てはならない|しないこと|できません|できない|ならない|ありません|認めない|許可しない|禁止(?:する)?|不可|厳禁|ない|ずに|\b(?:must\s+not|do\s+not|not|never|cannot|prohibited|forbidden|no)\b/giu;

export function reviewTerms(text) {
  return Array.from(text.matchAll(terms), match => ({ text:match[0], start:match.index, end:match.index+match[0].length }));
}
