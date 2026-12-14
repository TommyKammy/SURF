// Only this synthetic content is printed and passed to the OCR experiment.
export const cases = [
  {
    name: '文字層', method: 'text',
    lines: ['第1条 適用範囲', '本規程はすべての従業員と業務委託先に適用する。', '情報管理責任者は毎年4月に規程の内容を確認する。'],
  },
  {
    name: '日本語', method: 'ocr', resolution: 300,
    lines: ['第12条 外部への持ち出し', '機密情報を個人の端末に保存してはならない。',
      '私物の記録媒体への複製を禁止する。', '例外には情報管理責任者の事前承認を必要とする。',
      '承認の有効期間は最長30日とする。', '利用終了後は24時間以内に削除すること。'],
    terms: ['第12条', 'してはならない', '禁止する', '30日', '24時間'],
  },
  {
    name: '日英混在＋文字の頁番号', method: 'ocr', resolution: 200, footer: '3',
    lines: ['第18条 社外からの接続', '社外からの接続にはVPNと多要素認証を使用する。',
      '利用者は認証コードを第三者に教えてはならない。', '有効期限は15分とする。',
      '端末を紛失した場合は1時間以内に報告する。'],
    terms: ['第18条', 'VPN', '教えてはならない', '15分', '1時間'],
  },
  {
    name: '英語', method: 'ocr', resolution: 240,
    lines: ['Section 21 Access logs', 'Keep all access logs for 180 days.',
      'Do not share passwords or security codes.', 'Report lost devices within 24 hours.'],
    terms: ['Section 21', '180 days', 'Do not', '24 hours'],
  },
  {
    name: '低解像度', method: 'ocr', resolution: 85,
    lines: ['第25条 記録の保管', '監査記録は90日以上保管する。', '無断で記録を削除してはならない。',
      '保管期間の延長には管理者の承認が必要である。', '申請は期限の7日前までに行う。'],
    terms: ['第25条', '90日以上', 'してはならない', '7日前'],
  },
  {
    name: '傾き＋小さい文字', method: 'ocr', resolution: 100, tilt: 2,
    lines: ['第31条 外部サービスの利用', '事前承認なく社外のクラウドに保存してはならない。',
      '外部共有の期限は14日以内とし、無期限の設定を禁止する。',
      '管理者は利用状況を毎月確認し、記録を365日保管する。'],
    terms: ['第31条', 'してはならない', '14日以内', '禁止する', '365日'],
  },
  { name: '白紙', method: 'ocr', lines: [] },
];

export async function prepare(samples = cases) {
  await document.fonts.load('16px "Noto Sans JP"', samples.flatMap(c => c.lines).join(''));
  for (const { lines, resolution, footer, tilt } of samples) {
    const section = document.createElement('section');
    document.body.append(section);
    if (!resolution) {
      section.innerText = lines.join('\n');
      continue;
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(8.27 * resolution);
    canvas.height = Math.round(11.69 * resolution);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.scale(resolution / 72, resolution / 72);
    if (tilt) ctx.rotate(tilt * Math.PI / 180);
    ctx.fillStyle = '#161616';
    lines.forEach((line, i) => {
      ctx.font = (i ? (tilt ? 9 : 13) : 17) + 'px "Noto Sans JP"';
      ctx.fillText(line, 55, i ? 88 + 25 * i : 72);
    });
    const image = new Image();
    image.src = canvas.toDataURL('image/jpeg', resolution < 100 ? 0.55 : 0.92);
    await image.decode();
    section.append(image);
    if (footer) {
      const label = document.createElement('footer');
      label.innerText = footer;
      section.append(label);
    }
  }
  await document.fonts.ready;
}
