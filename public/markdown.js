import { escape } from './ui.js';

export function markdown(source) {
  const output = [];
  let list = '';
  let fenceLength = 0;
  let code = [];
  const closeList = () => {
    if (list) output.push(`</${list}>`);
    list = '';
  };
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (fenceLength) {
      if (trimmed.length >= fenceLength && /^`+$/.test(trimmed)) {
        output.push(`<pre><code>${escape(code.join('\n'))}</code></pre>`);
        code = [];
        fenceLength = 0;
      } else {
        code.push(line);
      }
      continue;
    }
    // An info string cannot contain backticks: a long inline span can start a line.
    const opening = /^(`{3,})[^`]*$/.exec(trimmed);
    if (opening) {
      closeList();
      fenceLength = opening[1].length;
      continue;
    }
    const item = /^(?:([-*])|(\d+\.))\s+(.+)$/.exec(line);
    if (item) {
      const type = item[1] ? 'ul' : 'ol';
      if (list !== type) {
        closeList();
        list = type;
        output.push(`<${list}>`);
      }
      output.push(`<li>${inline(item[3])}</li>`);
      continue;
    }
    closeList();
    const heading = /^(#{1,5})\s+(.+)$/.exec(line);
    if (heading) {
      const level = heading[1].length + 1;
      output.push(`<h${level}>${inline(heading[2])}</h${level}>`);
    } else if (trimmed) {
      output.push(`<p>${inline(line)}</p>`);
    }
  }
  closeList();
  if (fenceLength) output.push(`<pre><code>${escape(code.join('\n'))}</code></pre>`);
  return output.join('');
}

function inline(content) {
  // Keep each run intact. A shorter or longer run inside a span is literal.
  const parts = content.split(/(`+|\*+)/);
  const output = [];
  let strong = -1;
  for (let i = 0; i < parts.length; i++) {
    let part = parts[i];
    // Preserve **[^*]+** outside code. A run can close one span and open the next.
    if (part.startsWith('*')) {
      if (strong >= 0 && part.length >= 2) {
        output[strong] = '<strong>';
        output.push('</strong>');
        part = part.slice(2);
      }
      output.push(part.slice(0, -2));
      strong = part.length >= 2 ? output.length : -1;
      output.push(part.slice(-2));
      continue;
    }
    const end = part.startsWith('`') ? parts.indexOf(part, i + 1) : -1;
    if (end < 0) {
      output.push(escape(part));
      continue;
    }
    let code = parts.slice(i + 1, end).join('');
    // Nobita pads both ends to protect edge backticks or significant spaces.
    if (code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code)) {
      code = code.slice(1, -1);
    }
    output.push(`<code>${escape(code)}</code>`);
    i = end;
  }
  return output.join('');
}
