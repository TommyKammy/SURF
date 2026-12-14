// Adjust the editable OCR suggestion only. Preserve line breaks and number boundaries.
export function joinJapanese(text) {
  const japanese = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}ー]/u;
  return text.replace(/[ \t]+/g, (space, i) => {
    const left = text[i - 1] ?? '', right = text[i + space.length] ?? '';
    if (/[、。]/.test(right) && (japanese.test(left) || /\d/.test(left))) return '';
    if (/[章節条]/.test(left)) return space;
    if (japanese.test(left) && (japanese.test(right) || /\d/.test(right))) return '';
    if (/\d/.test(left) && japanese.test(right)) return '';
    return space;
  });
}
