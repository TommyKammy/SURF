import { escape as e, t } from './ui.js';
import { extract, renderOriginal } from './policy-pdf.js';
import { joinJapanese } from './policy-spacing.js';
import { reviewTerms } from './policy-ocr-checks.js';

const label = key => e(t(key));
const suggestion = page => page.method === 'ocr' ? joinJapanese(page.text) : page.text;

function template() {
  return `<div class="pdf-toolbar">
    <div class="tools">
      <button type="button" class="button secondary" data-back>${label('前へ')}</button>
      <select data-page aria-label="${label('表示ページ')}"></select>
      <button type="button" class="button secondary" data-forward>${label('次へ')}</button>
    </div>
    <div class="tools">
      <select data-dpi aria-label="${label('再OCRの解像度')}">
        <option value="180">180 dpi</option><option value="260">260 dpi</option><option value="300" selected>300 dpi</option>
      </select>
      <button type="button" class="button secondary" data-retry>${label('このページを再OCR')}</button>
    </div>
  </div>
  <div class="pdf-panes">
    <div class="pdf-source">
      <div class="pdf-toolbar">
        <strong>${label('PDF原本')}</strong>
        <button type="button" class="pdf-toggle" data-zoom aria-pressed="false">${label('拡大')}</button>
      </div>
      <div class="pdf-frame" tabindex="0" role="region" aria-label="${label('PDF原本')}"><div data-sheet></div></div>
      <p class="muted" data-confidence></p>
    </div>
    <div class="pdf-edit">
      <div class="pdf-toolbar"><strong data-method></strong><span class="muted" data-edited></span></div>
      <div data-editor></div>
      <div data-checks><strong>${label('数値・禁止・否定表現')}</strong>
        <div class="pdf-terms"></div>
      </div>
    </div>
  </div>
  <div class="pdf-proposal" hidden>
    <strong role="status"></strong>
    <pre hidden></pre>
    <div class="tools">
      <button type="button" class="button primary" data-apply hidden>${label('このページに反映')}</button>
      <button type="button" class="button secondary" data-dismiss></button>
    </div>
  </div>
  <details data-combined><summary>${label('承認を依頼する全文（400 KB以内）')}</summary><pre></pre></details>`;
}

// The canvas is rendered from the source PDF. Use a separate overlay so the
// original remains unmodified and its coordinates scale with the zoom level.
function markWords(sheet, words) {
  sheet.querySelector('svg')?.remove();
  if (!words.length || !sheet.querySelector('canvas')) return;
  const ns = 'http://www.w3.org/2000/svg';
  const layer = document.createElementNS(ns, 'svg');
  layer.setAttribute('viewBox', '0 0 1000 1000');
  layer.setAttribute('preserveAspectRatio', 'none');
  layer.setAttribute('aria-hidden', 'true');
  for (const word of words) {
    const rect = document.createElementNS(ns, 'rect');
    for (const [key,value] of Object.entries({x:word.x,y:word.y,width:word.w,height:word.h})) {
      rect.setAttribute(key, value * 1000);
    }
    const title = document.createElementNS(ns, 'title');
    title.textContent = word.text + ' · ' + word.confidence;
    rect.append(title);
    layer.append(rect);
  }
  sheet.append(layer);
}

export function mountPageReview(form, bytes, pages, signal) {
  const f = form.elements;
  const editor = f.preview;
  const field = editor.closest('label');
  const root = document.createElement('section');
  root.className = 'pdf-review';
  root.innerHTML = template();
  field.before(root);
  const find = selector => root.querySelector(selector);
  find('[data-editor]').append(field);
  const sheet = find('[data-sheet]');
  const selector = find('[data-page]');
  const proposal = find('.pdf-proposal');
  const retry = find('[data-retry]');
  const dismiss = find('[data-dismiss]');
  const apply = find('[data-apply]');
  const zoom = find('[data-zoom]');
  const dpi = find('[data-dpi]');
  const submit = form.querySelector('[type=submit]');
  const initial = pages.map(suggestion);
  const edits = initial.slice();
  const body = () => edits.join('\n\n');
  let index = 0, drawing, recognizing, candidate;

  function updateText() {
    edits[index] = editor.value;
    find('[data-edited]').textContent = edits[index] === initial[index] ? '' : t('編集済み');
    if (find('[data-combined]').open) find('[data-combined] pre').textContent = body();
    const terms = reviewTerms(editor.value);
    find('[data-checks]').hidden = !terms.length;
    // Avoid building thousands of buttons for long numeric tables.
    const container = find('.pdf-terms');
    container.replaceChildren();
    let shown = 0;
    function more() {
      for (const item of terms.slice(shown, shown + 40)) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = item.text;
        button.addEventListener('click', () => {
          editor.focus();
          editor.setSelectionRange(item.start, item.end);
        });
        container.append(button);
      }
      shown += 40;
      if (shown < terms.length) {
        const next = document.createElement('button');
        next.type = 'button';
        next.textContent = t('さらに表示');
        next.onclick = () => { next.remove(); more(); };
        container.append(next);
      }
    }
    more();
  }

  function showSourceInfo() {
    const page = pages[index];
    const words = page.uncertain;
    find('[data-method]').textContent = page.method === 'ocr' ? 'OCR · ' + (page.dpi ?? 260) + ' dpi' : t('文字抽出');
    const info = find('[data-confidence]');
    info.textContent = page.empty ? t('このページから文字を読み取れませんでした。')
      : words.length ? t('枠内はOCR信頼度80未満') + ' · ' + words.map(w => w.text + ' (' + w.confidence + ')').join('、')
      : page.method === 'ocr' ? t('信頼度80未満の語はありません。') : t('PDFの文字層を使用しています。');
    info.classList.toggle('policy-unreadable', page.empty || !!words.length);
    markWords(sheet, words);
  }

  async function display(next) {
    if (next < 0 || next >= pages.length || recognizing || candidate) return;
    proposal.hidden = true;
    drawing?.abort();
    drawing = new AbortController();
    const active = drawing.signal;
    index = next;
    selector.selectedIndex = index;
    find('[data-back]').disabled = index === 0;
    find('[data-forward]').disabled = index === pages.length-1;
    editor.value = edits[index];
    editor.scrollTop = 0;
    updateText();
    sheet.textContent = t('PDFを読み込んでいます…');
    sheet.parentElement.scrollTo(0,0);
    showSourceInfo();
    try {
      const canvas = await renderOriginal(bytes.slice(), index + 1, active);
      if (active.aborted) return;
      canvas.setAttribute('aria-label', t('PDF原本') + ' ' + (index + 1));
      sheet.replaceChildren(canvas);
      markWords(sheet, pages[index].uncertain);
    } catch {
      if (!active.aborted) sheet.textContent = t('原本を表示できません。元のPDFを開いて照合してください。');
    }
  }

  function lock(value) {
    editor.readOnly = selector.disabled = dpi.disabled = retry.disabled = submit.disabled = value;
    find('[data-back]').disabled = value || index === 0;
    find('[data-forward]').disabled = value || index === pages.length-1;
  }
  function closeProposal() {
    recognizing?.abort();
    recognizing = candidate = null;
    proposal.hidden = true;
    proposal.querySelector('pre').textContent = '';
    lock(false);
  }
  function changed() {
    f.pdfChecked.checked = false;
    form.querySelector('.form-error').hidden = true;
    updateText();
  }
  retry.onclick = async () => {
    if (recognizing || candidate) return;
    recognizing = new AbortController();
    const active = recognizing.signal;
    const resolution = Number(dpi.value);
    const summary = proposal.querySelector('strong');
    const preview = proposal.querySelector('pre');
    proposal.hidden = false;
    apply.hidden = preview.hidden = true;
    summary.textContent = t('画像をOCRで読み取り中') + ' · ' + (index+1) + ' / ' + pages.length;
    dismiss.textContent = t('抽出を中止');
    lock(true);
    dismiss.focus({preventScroll:true});
    proposal.scrollIntoView({block:'nearest'});
    try {
      const result = await extract(bytes.slice(), resolution, {signal:active, onlyPage:index+1});
      if (active.aborted) return;
      const page = result.pages[0];
      if (page.empty) {
        summary.textContent = t('文字を読み取れませんでした。本文は変更していません。');
        return;
      }
      candidate = {...page,dpi:resolution};
      preview.textContent = suggestion(candidate);
      summary.textContent = t('再OCRの候補') + ' · ' + resolution + ' dpi · ' + t('反映すると、このページの編集内容を置き換えます。');
      apply.hidden = preview.hidden = false;
      proposal.scrollIntoView({block:'nearest'});
    } catch {
      if (!active.aborted) summary.textContent = t('再OCRに失敗しました。解像度を下げて再試行できます。');
    } finally {
      if (!active.aborted) {
        recognizing = null;
        dismiss.textContent = t(candidate ? '候補を破棄' : '閉じる');
        if (!candidate) lock(false);
      }
    }
  };
  dismiss.onclick = () => { closeProposal(); retry.focus(); };
  apply.onclick = () => {
    if (!candidate) return;
    pages[index] = candidate;
    initial[index] = suggestion(candidate);
    editor.value = initial[index];
    closeProposal();
    changed();
    showSourceInfo();
    editor.focus();
  };
  zoom.onclick = () => {
    const large = sheet.classList.toggle('pdf-large');
    zoom.setAttribute('aria-pressed', String(large));
    zoom.textContent = t(large ? '幅に合わせる' : '拡大');
  };
  for (const page of pages) selector.add(new Option(page.number + ' / ' + pages.length, page.number));
  selector.onchange = () => display(selector.selectedIndex);
  find('[data-back]').onclick = () => display(index-1);
  find('[data-forward]').onclick = () => display(index+1);
  find('[data-combined]').ontoggle = () => { find('[data-combined] pre').textContent = body(); };
  editor.addEventListener('input', changed, {signal});
  signal.addEventListener('abort', () => {
    drawing?.abort();
    recognizing?.abort();
    root.before(field);
    root.remove();
  }, {once:true});
  display(0);
  return { body, pending:() => !!(recognizing || candidate) };
}
