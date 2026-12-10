// English labels for knowledge list, article and draft screens. Loaded on
// demand by ui.js only for an English session.
export default {
  // Stage 2/3 normal screens
  '返信に引用': 'Quote in reply',
  'レビューを依頼しました。': 'Review requested.',
  'レビュー結果を保存しました。': 'Review result saved.',
  '下書きを作成しました。': 'Draft created.',
  '記事を公開しました。': 'Article published.',
  '下書きはありません。': 'There are no drafts.',
  '未公開': 'Unpublished',
  '続きを表示': 'Show more',
  '該当する記事はありません。': 'No matching articles.',

  // Knowledge
  'リッチ編集を開く': 'Open rich editor',
  '保存形式は従来のMarkdownのままです。選択時だけ読み込みます。': 'Saved as Markdown as before; loaded only when selected.',
  'リッチ編集': 'Rich editor',
  'Markdown': 'Markdown',
  'Markdownに戻る': 'Back to Markdown',
  'Markdownへ反映': 'Apply to Markdown',
  'Markdownへ反映しました。下書きを保存すると確定します。': 'Applied to Markdown. Save the draft to keep it.',
  'Markdownに完全には戻せない変更があります。': 'Some changes cannot be represented exactly in Markdown.',
  '内容を確認し、正規化されたMarkdownとして保存してよい場合だけ反映してください。': 'Review the changes and apply only if normalized Markdown is acceptable.',
  '正規化して反映': 'Normalize and apply',
  'キャンセル': 'Cancel',
  '本文の編集モード': 'Body editing mode',
  '本文はリッチ編集で表示しています。保存される形式は従来どおりMarkdownです。': 'The body is shown with the rich editor. The saved format remains Markdown.',
  'この下書きにはMarkdownへ完全に戻せない記法が含まれます。無編集なら原文は変更されません。': 'This draft contains syntax that cannot round-trip exactly. Leaving it untouched keeps the original bytes.',
  'リッチ編集を読み込みました。無編集ならMarkdownは変更されません。': 'Rich editor loaded. Markdown is unchanged until you edit.',
  'リッチ編集を読み込みました。反映時に確認が必要です。': 'Rich editor loaded. Applying changes requires confirmation.',
  '未反映の本文変更があります。保存するとMarkdownへ変換されます。': 'The body has unapplied changes. Saving converts it to Markdown.',
  '未反映の本文変更があります。保存には「Markdownへ反映」が必要です。': 'The body has unapplied changes. Use Apply to Markdown before saving.',
  '未反映のタイトル変更があります。': 'The title has unapplied changes.',
  '未反映の変更があります。先に下書きを保存してください。': 'There are unapplied changes. Save the draft first.',
  '未保存の変更があります。先に下書きを保存してください。': 'There are unsaved changes. Save the draft first.',
  '未保存のリッチ編集があります。破棄して移動しますか？': 'There are unsaved rich edits. Discard them and leave?',
  '未反映のリッチ編集を破棄してMarkdownに戻りますか？': 'Discard the unapplied rich edits and return to Markdown?',
  '未反映のリッチ編集があります。「Markdownへ反映」で内容を確認してから保存してください。': 'There are unapplied rich edits. Use Apply to Markdown before saving.',
  'Markdownへ戻せない変更があるため、確認が必要です。': 'Some changes cannot be represented exactly in Markdown; confirmation is required.',
  'IMEの変換確定後に切り替えてください。': 'Switch after the IME composition is committed.',
  'IMEの変換確定後に反映してください。': 'Apply after the IME composition is committed.',
  'IMEの変換確定後に保存してください。': 'Save after the IME composition is committed.',
  '本文の変更はありません。': 'The body has not changed.',
  'タイトルを入力してください。': 'Enter a title.',
  '本文が10000文字を超えるため反映できません。': 'The body exceeds 10,000 characters and cannot be applied.',
  '下書きフォームを確認できませんでした。': 'The draft form could not be found.',
  'リッチ編集を読み込めませんでした。': 'The rich editor could not be loaded.',
  '改行コードを保持するため、Markdownのまま編集してください。': 'Keep editing in Markdown to preserve the original line endings.',
  '本文を入力…': 'Write something…',
  '外部URLの画像は読み込めません。': 'External image URLs cannot be loaded.',
  'フィードバックを保存しました。': 'Feedback saved.',
  '記事を保存しました。': 'Article saved.',
  'バージョン履歴': 'Version history',

  'この下書きは原文のMarkdownをそのまま保持するため、リッチ編集を開きません。': 'This draft keeps its original Markdown bytes, so the rich editor is not opened.',

  '本文はMarkdownのtextareaで編集・保存できます。無編集なら原文は変更されません。': 'Edit and save the body in the Markdown textarea. Leaving it untouched keeps the original bytes.',

  '原文の改行・空行は保存時に正規化されます。無編集なら原文は変更されません。': 'Original line breaks and blank lines are normalized when saving. Leaving it untouched keeps the original bytes.',

  '原文の改行・空行・記法がMarkdown再生成時に正規化されます。': 'Original line breaks, blank lines or syntax are normalized when Markdown is regenerated.',

  '生成したMarkdownが再解析で変化します。': 'The generated Markdown changes when parsed again.',

  // Workflow / reports / misc
  '編集履歴': 'Edit history',
};
