// Version-pinned company knowledge is the only source of automatic replies.
import { escape as e, getLanguage } from '../ui.js';
import { escalationCopy } from './escalation.js';

const copy = {
  ja: {
    title: '一次回答の自動返信',
    saveQuestion: '自動返信の設定を保存しますか？',
    targetLabel: '対象記事',
    contradiction:'記事と根拠条文で数値や許可・禁止などの条件が異なります。', inspect:'記事を確認',
    broken:'根拠条文が変更されたか、参照できなくなりました。', links:'根拠を再確認',
    expiry:'参照規程の有効期限が切れています。記事の根拠を確認してください。', calendar:'期限と見直しを開く',
    suspended: '規程による停止', impact: '規程改訂のため自動返信を停止中です。記事を見直して別の担当者にレビューを依頼してください。',
    review: '修正版の公開には別の担当者によるレビューが必要です。', changed: '照合結果を再読み込みしてください。',
    reapprove: '修正版の照合が完了しました。旧版を削除し、公開中の版を追加して再承認してください。',
    impactLink: '記事への影響を確認', blocked: '停止中の記事は追加できません。見直し後に修正版を承認してください。',
    failed: '自動返信の設定を読み込めませんでした。',
    scope: 'Webで起票されたヘルプデスクのP4チケット（担当者未定、アカウント関連を除く）が対象です。依頼者が同意し、承認済みの記事が1件だけ強く一致した場合に、抜粋をそのまま1回返信します。自動返信だけでは解決扱いにならず、担当者の初回返信のSLAも満たしません。',
    scopeHeading: '自動返信の対象',
    scopeItems: [
      'Web から起票されたヘルプデスクの新規チケット',
      '優先度は P4、担当者は未定',
      'アカウント関連の分類は対象外',
      '依頼者が「自動返信」に同意した場合だけ',
      '全社公開の承認済み記事が1件だけ強く一致し、抜粋をそのまま1回返信',
      '起票時の自動化ルールが適用されたチケットは対象外',
      '自動返信だけでは解決扱いにならず、担当者の初回応答 SLA も満たしません',
    ],
    handoff: '依頼者は解決を報告するか、担当者の対応を依頼できます。未解決時の転送は「一次対応の自動エスカレーション」で設定します。',
    offNote: '記事の承認を残したまま、自動返信を停止できます。',
    localNote: 'SURF内で照合します。外部AIには送信しません。',
    externalNote: '外部AIにチケットと記事を送信して一致を再確認します。返信に使うのは承認した抜粋だけです。',
    saveEffect: {
      off: '保存後は自動返信が停止し、依頼者へ自動返信されません。',
      local: '保存後は現在のモードに従ってローカル判定し、観測のみ・停止中は依頼者へ送信されません。',
      external: '保存後は現在のモードに従って外部AIの確認を行い、観測のみ・停止中は依頼者へ送信されません。',
      unavailable: '保存後は、選択中の判定方法を利用できないため自動返信されません。',
      activeLocal: '保存後は全対象で、ローカル判定により条件を満たすと依頼者へ自動返信され得ます。',
      activeExternal: '保存後は全対象で、外部AIの確認により条件を満たすと依頼者へ自動返信され得ます。',
      shadow: '現在は観測のみのため、保存後も依頼者へ自動返信されません。',
      paused: '現在は停止中のため、保存後も依頼者へ自動返信されません。',
      limited: '保存後は限定運用の承認が外れるため、再承認するまで依頼者へ自動返信されません。',
      first: '初回の有効化は観測のみから始まるため、保存後は依頼者へ自動返信されません。',
    },
    search: '全社公開の記事を検索', searchButton: '検索', searching: '検索中…',
    searchFailed: '記事を検索できませんでした。もう一度検索してください。',
    searchLabel: '記事を検索',
    candidateListLabel: '候補記事',
    candidate: '記事と公開版', choose: '記事を選択', empty: '追加できる記事がありません', add: '記事を追加',
    addAction: '追加', checkExcerpt: '抜粋を確認', fixArticle: '記事を開いて直す', openArticle: '記事を開く',
    stateSelected: '選択中', stateAvailable: '選べる', stateUnavailable: '自動返信には使えません',
    selectedArticle: '選択中の記事', unavailableArticle: '自動返信に使えない記事',
    unavailableSummary: '自動返信に使えない記事（{n}件）',
    unavailableIntro: '記事そのものに問題があるわけではありません。文面をそのまま送ると安全でない内容を含むため、自動返信だけに使えません。',
    excludedCount: '{shown} / {total} 件を表示',
    excludedOverflow: '自動返信に使えない記事は最大10件まで表示します。検索で絞り込めます。',
    limitReached: '記事は8件までです。追加するには選択中の記事を削除してください。',
    emptyAvailable: '選べる記事がありません。',
    emptyHeading: '自動返信に使える記事がまだありません',
    emptyIntro: '自動返信は記事の文面をそのまま依頼者に送ります。認証・権限などに関わらない、短い手順の記事が必要です。',
    emptyTemplate: 'ひな形から記事を作る',
    emptyBlank: '空の記事を作る',
    searchEmpty: '『{query}』に一致する使える記事はありません',
    createArticleLink: 'ナレッジ記事を作成',
    focusMissing: '指定した記事は全社公開の公開済み記事ではないため、自動返信に使えません。',
    hint: '最大8件まで選べます。',
    excerpt: '返信に使う抜粋', stale: 'この版は利用できません。削除して公開中の版を追加してください。',
    required: '自動返信を有効にするには記事を追加してください。',
    invalidTerm: '記事タイトルに含まれる3〜48文字のキーワードを選んでください。文字を1つ以上含め、改行や数字・記号だけの語は使えません。',
    invalid: '記事は8件まで、キーワードは1記事につき1〜8件まで選択でき、重複はできません。',
    keywordsRequired: 'キーワードを1件以上追加してください。',
    keywordLimit: 'キーワードは1記事につき8件までです。追加するには不要なキーワードを削除してください。',
    addKeyword: '追加',
    selectedKeywordsLabel: '選択中のキーワード',
    removeKeyword: '「{keyword}」を削除',
    duplicateOwn: '「{keyword}」はこの記事ですでに選択されています。',
    keywordSeparator: '、',
    missing: '選択した判定方法は利用できません。別の方法に変更するか、自動返信を停止してください。',
    unapproved: '{provider}は、この目的ではまだ承認されていません。', unapprovedLink: '外部AI',
    discard: '自動返信の未保存の変更を破棄しますか？',
    confirm: '表示された版の抜粋を承認し、今後の起票時に依頼者への自動返信を有効にしますか？',
    approve: '表示された版の抜粋を承認して保存しますか？ 自動返信は停止したままです。',
    save: '自動返信の設定を保存', saved: '自動返信の設定を保存しました。',
    excludedSummary: '候補外になっている全社公開記事（{n} 件）— 選べない理由を確認',
    excludedGuide: '対象: 全社公開・1,200 文字以内・本文 6 行以内（見出し・箇条書き・太字は可）。認証・パスワード・URL・起票案内を含む記事は自動返信には使えません。',
    excludedNote: '1,200文字超の記事は文字数のみで候補外として表示します（本文内の他条件は短縮後に再確認されます）。候補外は最大10件表示します。',
    reason_too_long: '1,200 文字を超えています',
    reason_too_many_lines: '本文が 6 行を超えています',
    reason_restricted: '認証・パスワード・権限など機密語を含みます',
    reason_unsafe: 'URL・HTML・起票案内・不審な記述を含みます',
    reason_empty: '本文が空か、見出しだけです',
    reason_formatting: '見出し・箇条書き・太字の書式を確認してください',
    reason_unknown: '理由を確認してください',
    reasonSeparator: '・',
    stepArticles: '記事を選ぶ', stepKeywords: 'キーワードを決める', stepTrial: '試す', stepMethod: '判定方法と保存',
    keywordHint: 'タイトルに含まれる3〜48文字の語を、候補から選ぶか手入力します。1記事につき8件まで選べ、どれか1つが一致すれば十分です。件名と記事タイトルで、一致したキーワードを含む2語以上が共通すると返信候補になります。別の記事のキーワードにも一致する問い合わせには返信しません。更新した記事は再承認が必要です。',
    keywordCandidatesLabel: '候補キーワード', keywordCandidatesHint: '候補（押すと追加、もう一度押すと外れます）', keywordManual: '手入力で追加',
    keywordFew: 'タイトルに区別できる語が足りません。手入力でも追加できます。',
    noKeywords: '候補キーワードがありません。手入力で使える場合があります',
    cannotUse: 'この記事は自動返信には使えません',
    supportTopic: 'この話題は担当者の対応に残すことをおすすめします。自動返信は、別の話題の短い記事から始めてください。',
    competingArticle: '競合する記事',
    competingGuide: '同じ話題の記事が複数あると、どちらを送るべきか判断できないため返信しません。件名をより具体的にするか、別の話題の記事を選んでください。',
    limitedArticle: '閲覧範囲の限られた記事',
    stepAddFirst: '先に記事を追加してください',
    issueTitle: 'タイトル',
    issueBody: '本文',
    reviewTitle: '記事タイトルの見直し',
    duplicateKeyword: '「{keyword}」は「{title}」と重複しています。',
    trialHint: '件名・詳細・カテゴリ・優先度・種別を入力して、現在の編集中の記事で試します。試行は保存しません。',
    trialTitle: '件名', trialDescription: '詳細', trialCategory: 'カテゴリ', trialPriority: '優先度', trialKind: '種別',
    trialTitlePlaceholder: '例：プリンターが用紙切れで印刷できません',
    trialDescriptionPlaceholder: '例：対処手順を教えてください。',
    trialKindIncident: '障害', trialKindRequest: '依頼',
    trialCategories: { account: 'アカウント', device: '端末', network: 'ネットワーク', software: 'ソフトウェア', other: 'その他' },
    trialRun: '試す', trialRunning: '試行中…',
    trialValidation: '件名と詳細を入力してください。',
    trialFailed: '試行できませんでした。もう一度確認してください。',
    trialReady: 'この記事が使えそうです: {title}',
    trialAdd: 'この記事を追加',
    trialNoMatches: 'この問い合わせに合う記事が見つかりません',
    trialConclusionReady: '自動返信に使えそうな記事が見つかりました',
    trialConclusionNoReply: '似た記事はありますが、自動返信には使えません',
    trialTemplateLink: 'ひな形から記事を作る',
    resultReply: '返信候補になる', resultNoReply: '返信候補にならない',
    reasonLabel: '理由', resultExcerpt: '返信される文面',
    relatedArticle: '原因の記事',
    modeNotes: {
      normal: '全対象です。依頼者が同意した新規チケットでは、条件を満たすと実際に送信され得ます。',
      shadow: '観測のみのため、条件を満たしても依頼者には送信されません。',
      limited: '限定運用のため、承認された範囲の新規チケットにだけ送信され得ます。',
      paused: '停止中のため、条件を満たしても依頼者には送信されません。',
    },
    reasons: {
      matched: '承認済みの記事と一致しました。',
      priority_not_p4: '優先度がP4ではありません。',
      account_category: 'アカウント関連の分類は自動返信の対象外です。',
      restricted_reply: '機密・変更範囲・異議などの表現が含まれるため自動返信できません。',
      protected_human: '有人対応の希望や保護が必要な内容のため自動返信できません。',
      category_route: 'カテゴリ別のルートで他のグループへ割り当てられるため対象外です。',
      creation_rule: '起票時の自動化ルールが適用されるため対象外です。',
      policy_review: '社内規程に一致するため、担当者の確認が必要です。',
      policy_stopped: '規程改訂などにより根拠となる記事が停止しているため自動返信できません。',
      article_not_found: '問い合わせに一致する公開記事が見つかりません。',
      clarify_required: '適用できる手順を1つに絞れません。問い合わせ内容を具体的にしてください。',
      keyword_mismatch: '選択したキーワードが件名や詳細に含まれていません。',
      multiple_keywords: '別の記事のキーワードも一致しています。記事どうしで重ならないキーワードにしてください。',
      keyword_not_in_title: '一致したキーワードが件名に含まれていません。',
      top_article_mismatch: '検索結果の最上位の記事が、選択した記事と異なります。',
      other_title_term_missing: '記事タイトルの別の語が件名に含まれていません。',
      error_code_mismatch: '記事タイトルのエラーコードと問い合わせのエラーコードが一致しません。',
      competing_article: '競合する記事があるため自動返信できません。',
      excerpt_unavailable: '記事の抜粋を使えないため自動返信できません。',
      no_articles_selected: '記事を選ぶか、見つかった記事を追加してから試してください。',
      unknown: '判定結果を確認してください。',
    },
    fixKeywords: 'キーワードを直す', fixArticles: '記事を選び直す', fixTrial: '問い合わせ例を変える',
    fixMethod: '判定方法と保存へ',
    apiNotes: {
      consent_required: '実際には依頼者の同意が必要です。',
      department_scope: '部署限定記事は起票者の所属で結果が変わる（試行は操作中の管理者の閲覧範囲）',
      rules_exist: 'ルール適用時は自動返信の対象外です。',
      external_check: '設定した判定方法は外部AIです。試行ではローカルの事前判定のみを行い、実際は外部AIの確認が加わります。',
      provider_off: '判定方法が停止中のため、実際は自動返信されません。',
      embeddings_skipped: '本番では規程の埋め込み照合を使いますが、試行では外部送信を避けるため行いません。',
      policy_not_checked_in_shadow: '観測のみでは規程の照合をしないため、観測結果では返信候補として記録される場合があります',
    },
    noteUnknown: '補足情報があります。',
  },
  en: {
    title: 'Automatic first reply',
    saveQuestion: 'Save automatic reply settings?',
    targetLabel: 'Target articles',
    contradiction:'The article and its source differ on limits or permissions.', inspect:'Check article',
    broken:'A linked clause has changed or is unavailable.', links:'Check linked clauses',
    expiry:'The referenced policy has expired. Check the article sources.', calendar:'Review deadlines',
    suspended: 'Policy holds', impact: 'Replies suspended after a policy change. Revise the article and request independent review.',
    review: 'An independent reviewer must approve the revised article.', changed: 'Reload the policy check.',
    reapprove: 'Revised publication checked. Remove the old version and add the current version for approval.',
    impactLink: 'Review article impact', blocked: 'Suspended articles cannot be added. Approve the revised article after review.',
    failed: 'Unable to load automatic reply settings.',
    scope: 'For new unassigned P4 helpdesk tickets created on the web, SURF sends the exact excerpt once if the requester opts in and only one approved article is a strong match. Account issues are excluded. The reply leaves the ticket open and does not satisfy the first human response SLA.',
    scopeHeading: 'Automatic reply eligibility',
    scopeItems: [
      'New helpdesk tickets created on the web',
      'Priority P4 with no assignee',
      'Account-related categories are excluded',
      'Only when the requester opts in to an automatic reply',
      'One approved company-wide article must strongly match; its exact excerpt is sent once',
      'Tickets where a creation-time automation rule applies are excluded',
      'The reply does not resolve the ticket or satisfy the first human response SLA',
    ],
    handoff: 'The requester can mark the issue resolved or ask for human help. Configure transfers for unresolved issues under Automatic first-line escalation.',
    offNote: 'Turn off automatic replies while keeping article approvals.',
    localNote: 'Checks matches inside SURF without sending data to external AI.',
    externalNote: 'External AI checks the ticket and article for a match. Only the approved excerpt is sent to the requester.',
    saveEffect: {
      off: 'After saving, automatic replies are off and no replies are sent to requesters.',
      local: 'After saving, local matching follows the current mode; no replies are sent to requesters in Observe only or Paused.',
      external: 'After saving, external AI checking follows the current mode; no replies are sent to requesters in Observe only or Paused.',
      unavailable: 'After saving, the selected method is unavailable, so no automatic replies are sent.',
      activeLocal: 'After saving, local matching in All tickets may be answered to requesters when the conditions match.',
      activeExternal: 'After saving, external AI checking in All tickets may be answered to requesters when the conditions match.',
      shadow: 'Automatic replies are currently in Observe only, so no replies are sent to requesters after saving.',
      paused: 'Automatic replies are currently paused, so no replies are sent to requesters after saving.',
      limited: 'After saving, the limited approval is cleared, so no replies are sent until it is approved again.',
      first: 'First enablement starts in Observe only, so no replies are sent to requesters after saving.',
    },
    search: 'Search company-wide articles', searchButton: 'Search', searching: 'Searching…',
    searchFailed: 'Unable to find articles. Try the search again.',
    searchLabel: 'Search articles',
    candidateListLabel: 'Candidate articles',
    candidate: 'Article and published version', choose: 'Select an article', empty: 'No articles to add', add: 'Add article',
    addAction: 'Add', checkExcerpt: 'Check excerpt', fixArticle: 'Open article to fix', openArticle: 'Open article',
    stateSelected: 'Selected', stateAvailable: 'Available', stateUnavailable: 'Cannot be used for automatic replies',
    selectedArticle: 'Selected articles', unavailableArticle: 'Articles unavailable for automatic replies',
    unavailableSummary: 'Articles unavailable for automatic replies ({n})',
    unavailableIntro: 'The article itself is not the problem. Its text is not safe to send as-is, so it cannot be used for automatic replies.',
    excludedCount: 'Showing {shown} of {total}',
    excludedOverflow: 'Up to 10 unavailable articles are shown. Use search to narrow them down.',
    limitReached: 'Up to 8 articles can be selected. Remove a selected article before adding another.',
    emptyAvailable: 'No selectable articles.',
    emptyHeading: 'No articles are ready for automatic replies yet',
    emptyIntro: 'Automatic replies send the article text exactly as written to the requester. Add a short procedure article that does not involve authentication or permissions.',
    emptyTemplate: 'Create from a template',
    emptyBlank: 'Create a blank article',
    searchEmpty: 'No usable articles match “{query}”.',
    createArticleLink: 'Create a knowledge article',
    focusMissing: 'The specified article is not a published company-wide article, so automatic replies cannot use it.',
    hint: 'You can select up to 8 articles.',
    excerpt: 'Reply excerpt', stale: 'This version is unavailable. Remove it and add the published version to approve it again.',
    required: 'Add an article to enable automatic replies.',
    invalidTerm: 'Use 3–48 characters from the title, including at least one letter. Newlines and keywords with only numbers or symbols are not allowed.',
    invalid: 'Select up to 8 articles and 1–8 unique keywords per article; duplicates are not allowed.',
    keywordsRequired: 'Add at least one keyword.',
    keywordLimit: 'Up to 8 keywords per article. Remove one before adding another.',
    addKeyword: 'Add',
    selectedKeywordsLabel: 'Selected keywords',
    removeKeyword: 'Remove “{keyword}”',
    duplicateOwn: '“{keyword}” is already selected for this article.',
    keywordSeparator: ', ',
    missing: 'This method is unavailable. Change it or turn off automatic replies.',
    unapproved: '{provider} is not approved for this purpose yet.', unapprovedLink: 'External AI',
    discard: 'Discard unsaved automatic reply settings?',
    confirm: 'Approve the excerpts for these versions and enable automatic replies to requesters on new tickets?',
    approve: 'Approve and save the excerpts for these versions? Automatic replies will stay off.',
    save: 'Save reply settings', saved: 'Automatic reply settings saved.',
    excludedSummary: 'Company-wide published articles excluded from candidates ({n}) — check why they cannot be selected',
    excludedGuide: 'Eligible: company-wide, up to 1,200 characters, at most 6 content lines (headings, bullets and bold are allowed). Articles with authentication, password, URL or ticket-filing content cannot be used for automatic replies.',
    excludedNote: 'Articles over 1,200 characters are shown as excluded based on length only (other content checks are re-evaluated after shortening). At most 10 excluded articles are shown.',
    reason_too_long: 'Over 1,200 characters',
    reason_too_many_lines: 'More than 6 content lines',
    reason_restricted: 'Contains restricted terms such as authentication, password, permissions or deletion',
    reason_unsafe: 'Contains a URL, HTML, ticket-filing instructions or unsafe text',
    reason_empty: 'Empty body or headings only',
    reason_formatting: 'Check the heading, bullet or bold formatting',
    reason_unknown: 'Review the reason',
    reasonSeparator: ', ',
    stepArticles: 'Choose articles', stepKeywords: 'Choose keywords', stepTrial: 'Try an example', stepMethod: 'Method and save',
    keywordHint: 'Choose suggested keywords or type 3–48 characters from the title. You can select up to 8 per article, and any one of them is enough to match. The subject and article title must also share at least two distinct terms, including the matched keyword. No reply is sent if another article’s keyword matches too. Updated articles need approval again.',
    keywordCandidatesLabel: 'Suggested keywords', keywordCandidatesHint: 'Suggestions (press to add, press again to remove)', keywordManual: 'Add your own',
    keywordFew: 'The title does not have enough distinct terms. You can still add it and type a keyword manually.',
    noKeywords: 'No suggested keywords. You may be able to use it by typing a keyword manually.',
    cannotUse: 'This article cannot be used for automatic replies',
    supportTopic: 'It is best to leave this topic to staff. Start automatic replies with a short article about a different topic.',
    competingArticle: 'Competing article',
    competingGuide: 'Several articles cover the same topic, so SURF cannot tell which one to send and will not reply. Make the subject more specific or choose an article about a different topic.',
    limitedArticle: 'Article with limited visibility',
    stepAddFirst: 'Add an article first',
    issueTitle: 'Title',
    issueBody: 'Body',
    reviewTitle: 'Review the article title',
    duplicateKeyword: '“{keyword}” duplicates “{title}”.',
    trialHint: 'Enter a subject, details, category, priority and kind to try the current unsaved articles. The trial is not saved.',
    trialTitle: 'Subject', trialDescription: 'Details', trialCategory: 'Category', trialPriority: 'Priority', trialKind: 'Kind',
    trialTitlePlaceholder: 'e.g. Printer is out of paper and cannot print',
    trialDescriptionPlaceholder: 'e.g. Please tell me how to fix it.',
    trialKindIncident: 'Incident', trialKindRequest: 'Request',
    trialCategories: { account: 'Account', device: 'Device', network: 'Network', software: 'Software', other: 'Other' },
    trialRun: 'Try', trialRunning: 'Trying…',
    trialValidation: 'Enter a subject and details.',
    trialFailed: 'The trial failed. Check the input and try again.',
    trialReady: 'This article looks usable: {title}',
    trialAdd: 'Add this article',
    trialNoMatches: 'No articles match this inquiry',
    trialConclusionReady: 'Found an article that looks usable for automatic replies',
    trialConclusionNoReply: 'Similar articles exist, but they cannot be used for automatic replies',
    trialTemplateLink: 'Create from a template',
    resultReply: 'Eligible for an automatic reply', resultNoReply: 'Not eligible for an automatic reply',
    reasonLabel: 'Reason', resultExcerpt: 'Reply text',
    relatedArticle: 'Related article',
    modeNotes: {
      normal: 'All tickets. For new tickets where the requester opts in, a reply may be sent when the conditions match.',
      shadow: 'Observe only, so no reply is sent to the requester even when the conditions match.',
      limited: 'Limited operation, so only new tickets in the approved scope may receive a reply.',
      paused: 'Paused, so no reply is sent to the requester even when the conditions match.',
    },
    reasons: {
      matched: 'Matched an approved article.',
      priority_not_p4: 'The priority is not P4.',
      account_category: 'Account-related categories are excluded from automatic replies.',
      restricted_reply: 'The text contains restricted, scope-change or objection wording, so no automatic reply is sent.',
      protected_human: 'The ticket requests a person or needs protection, so no automatic reply is sent.',
      category_route: 'A category route assigns the ticket to another group, so it is excluded.',
      creation_rule: 'A creation-time automation rule applies, so automatic replies are excluded.',
      policy_review: 'An internal policy matches, so staff review is required.',
      policy_stopped: 'The source article is stopped after a policy change, so no automatic reply is sent.',
      article_not_found: 'No published article matched the inquiry.',
      clarify_required: 'The applicable procedure cannot be narrowed to one article. Make the inquiry more specific.',
      keyword_mismatch: 'None of the selected keywords appears in the subject or details.',
      multiple_keywords: 'Keywords from another article also match. Use keywords that do not overlap between articles.',
      keyword_not_in_title: 'The matched keyword is not in the subject.',
      top_article_mismatch: 'The top search result differs from the selected article.',
      other_title_term_missing: 'Another term from the article title is not in the subject.',
      error_code_mismatch: 'The error code in the article title and the inquiry do not match.',
      competing_article: 'A competing article exists, so no automatic reply is sent.',
      excerpt_unavailable: 'The article excerpt cannot be used, so no automatic reply is sent.',
      no_articles_selected: 'Add an article or one of the suggested articles before trying again.',
      unknown: 'Review the decision result.',
    },
    fixKeywords: 'Fix the keyword', fixArticles: 'Choose articles again', fixTrial: 'Change the example inquiry',
    fixMethod: 'Go to method and save',
    apiNotes: {
      consent_required: 'The requester must opt in for an actual reply.',
      department_scope: 'Department-limited articles depend on the requester’s department; this trial uses the signed-in administrator’s visibility.',
      rules_exist: 'Tickets where a creation-time rule applies are excluded from automatic replies.',
      external_check: 'The configured method uses external AI. The trial only performs the local precheck; the actual process also adds an external AI check.',
      provider_off: 'The decision method is off, so no automatic reply is actually sent.',
      embeddings_skipped: 'Production uses embedding checks for policies, but the trial skips them to avoid external transmission.',
      policy_not_checked_in_shadow: 'Observe only does not check policies, so observation results may still record this as a reply candidate.',
    },
    noteUnknown: 'Additional note.',
  },
};

export const replyCopyFor = (language = 'ja') => copy[language === 'en' ? 'en' : 'ja'];
export const replyCopy = () => ({ ...escalationCopy(), ...replyCopyFor(getLanguage()) });

export function autoReplyPanel(open = false) {
  const c = replyCopy();
  return `<details class="card escalation" id="auto-reply"${open ? ' open' : ''}>
    <summary><strong>${c.title}</strong> <span class="muted" data-current aria-live="polite">${c.loading}</span></summary>
    <div data-policy></div>
  </details>`;
}

// Match both keys. A new publication must never silently replace an approval.
export function approvedVersion(article, data) {
  return data.candidates.find(a => a.id === article.id && a.version === article.version);
}

export function replyKeywordKey(value) {
  return String(value ?? '').normalize('NFKC').trim().toLowerCase();
}

// The API returns selected keywords under `keywords`; accept legacy test data
// and old preferences without making this the server storage normalizer.
export function articleKeywords(article) {
  if (Array.isArray(article?.keywords)) return article.keywords.filter(keyword => typeof keyword === 'string');
  return typeof article?.keyword === 'string' ? [article.keyword] : [];
}

export function replyKeywordSet(article) {
  return articleKeywords(article).map(replyKeywordKey).filter(Boolean).sort();
}

export function sameReplyKeywords(a, b) {
  const left = replyKeywordSet(a), right = replyKeywordSet(b);
  return left.length === right.length && left.every((term, index) => term === right[index]);
}

export function replyKeywordPressed(value, keyword) {
  const key = replyKeywordKey(keyword);
  const values = Array.isArray(value) ? value : [value];
  return values.some(item => replyKeywordKey(item) === key);
}

export function replyKeywordValid(raw, title = '') {
  if (typeof raw !== 'string') return false;
  const keyword = raw.normalize('NFKC').trim();
  const key = keyword.toLowerCase();
  if (keyword.length < 3 || keyword.length > 48 || [...key].length < 3 || key.length > 48
    || !/\p{L}/u.test(key) || /[\r\n\0]/.test(key)) return false;
  return !title || titleMatches(title, key);
}

export function replyKeywordChips(keywords = [], editable = true, c = replyCopy()) {
  return `${keywords.length ? `<span class="muted" aria-hidden="true">${e(c.selectedKeywordsLabel)}</span>` : ''}<ul class="reply-keyword-chips" data-keyword-chips aria-label="${e(c.selectedKeywordsLabel)}">${keywords.map(keyword => {
    const label = c.removeKeyword.replace('{keyword}', keyword);
    return `<li class="reply-keyword-chip" data-keyword-chip="${e(keyword)}"><span data-no-i18n>${e(keyword)}</span>${editable
      ? `<button type="button" class="reply-keyword-remove" data-remove-keyword="${e(keyword)}" aria-label="${e(label)}">×</button>`
      : ''}</li>`;
  }).join('')}</ul>`;
}

function blockedLink(article, c) {
  const id = encodeURIComponent(article.id);
  const version = e(article.version);
  if (article.blocked === 'contradiction') return `<a href="#article/${id}?version=${version}">${e(c.inspect)}</a>`;
  if (article.blocked === 'broken') return `<a href="#policies?view=links&stale=1">${e(c.links)}</a>`;
  if (article.blocked === 'expiry') return `<a href="#policies?view=reviews">${e(c.calendar)}</a>`;
  return `<a href="#policies?view=impact">${e(c.impactLink)}</a>`;
}

function articleFixLink(article, c, label = c.fixArticle) {
  return `<a href="#article/${encodeURIComponent(article.id)}?version=${e(article.version)}">${e(label)}</a>`;
}

function relatedHtml(related, c, label = c.relatedArticle) {
  if (!related) return '';
  const limited = related.title === '閲覧範囲の限られた記事';
  const title = limited ? c.limitedArticle : related.title;
  const attrs = limited ? '' : ' data-no-i18n';
  const link = related.id && related.version != null
    ? `<a${attrs} href="#article/${encodeURIComponent(related.id)}?version=${e(related.version)}">${e(title)} v${e(related.version)}</a>`
    : `<span${attrs}>${e(title)}</span>`;
  return `<p data-trial-related>${e(label)}: ${link}</p>`;
}

function issueLineText(text) {
  return String(text ?? '').replace(/^\s*(?:#{1,5}\s+|[-*+]\s+)/, '').trim();
}

function issueReasonLabels(reasons, c) {
  return (Array.isArray(reasons) ? reasons : [])
    .map(code => c['reason_' + code] ?? c.reason_unknown).join(c.reasonSeparator ?? '・');
}

export function replyArticle(article, candidate, current = candidate) {
  const c = replyCopy();
  const held = Boolean(current?.blocked) || (!candidate && current?.stoppedVersion === article.version);
  const reason = current?.blocked
    ? (current.blocked === 'stopped' ? c.suspended : (c[current.blocked] ?? c.impact))
    : c.reapprove;
  const title = candidate?.title ?? (held ? current.title : article.id);
  const suggestions = Array.isArray(candidate?.keywords) ? candidate.keywords : null;
  const selected = articleKeywords(article);
  const editable = Boolean(candidate) && !held;
  const atLimit = selected.length >= 8;
  const keywordOptions = editable && suggestions?.length
    ? `<div><span class="muted">${e(c.keywordCandidatesHint)}</span><div class="reply-keyword-options" role="group" aria-label="${e(c.keywordCandidatesLabel)}">${suggestions.map(keyword => {
      const pressed = replyKeywordPressed(selected, keyword);
      return `<button type="button" class="button secondary reply-keyword" data-keyword="${e(keyword)}" aria-pressed="${pressed}"${atLimit && !pressed ? ' disabled' : ''}>${e(keyword)}</button>`;
    }).join('')}</div></div>`
    : '';
  const noKeywords = editable && suggestions !== null && suggestions.length === 0
    ? `<p class="muted reply-keyword-note">${e(c.noKeywords)} <a href="#article/${encodeURIComponent(article.id)}?version=${e(article.version)}">${e(c.reviewTitle)}</a></p>`
    : '';
  const keywordEntry = editable
    ? `<div class="reply-keyword-entry">
        <label>${e(c.keywordManual)}<input name="keyword" maxlength="48" autocomplete="off" aria-describedby="reply-hint"></label>
        <button type="button" class="button secondary" data-add-keyword${atLimit ? ' disabled' : ''}>${e(c.addKeyword)}</button>
      </div>
      <p class="form-error" data-keyword-error role="alert" hidden></p>
      <p class="muted reply-keyword-note" data-keyword-required${selected.length ? ' hidden' : ''}>${e(c.keywordsRequired)}</p>
      <p class="muted reply-keyword-note" data-keyword-limit${atLimit ? '' : ' hidden'}>${e(c.keywordLimit)}</p>`
    : '';
  return `<section class="reply-article" data-article="${e(article.id)}" data-version="${e(article.version)}" data-title="${e(candidate?.title ?? article.title ?? article.id)}">
    <div class="reply-article-heading">
      <strong data-no-i18n>${e(title)} (v${e(article.version)})</strong>
      <button class="button secondary" type="button" data-remove>${c.remove}</button>
    </div>
    ${held ? `<p class="reply-stale" data-policy-hold>${e(reason)}
      ${blockedLink(current, c)}</p>` : ''}
    ${candidate && !held
      ? (candidate.body ? `<div><span class="muted">${c.excerpt}</span><p class="reply-excerpt" data-no-i18n>${e(candidate.body)}</p></div>` : '')
      : held ? '' : `<p class="reply-stale">${c.stale}</p>`}
    <div data-keyword-chips-host>${replyKeywordChips(selected, editable, c)}</div>
    ${keywordOptions}
    ${noKeywords}
    ${keywordEntry}
    <p class="reply-stale reply-duplicate" data-duplicate hidden></p>
  </section>`;
}

function candidateRow(article, state, c, options = {}) {
  const blocked = Boolean(article.blocked);
  const reason = article.blocked
    ? (article.blocked === 'contradiction' ? c.contradiction : c.suspended)
    : '';
  const reasons = options.reasons ?? [];
  const issues = options.issues ?? [];
  const fixable = options.fixable ?? article.fixable;
  const keywordWarning = state === 'available' && Array.isArray(article.keywords) && article.keywords.length === 0
    ? `<p class="muted reply-keyword-note" data-keyword-warning>${e(c.keywordFew)}</p>`
    : '';
  const issueList = issues.length
    ? `<ul class="reply-issue-list" data-issues>${issues.map(issue => {
      const lineReasons = Array.isArray(issue.reasons) ? issue.reasons : [];
      return `<li data-issue-reasons="${e(lineReasons.join(' '))}" data-issue-where="${e(issue.where)}">
        ${issue.where === 'title' ? `<span class="muted">${e(c.issueTitle)}:</span>` : ''}
        <q data-no-i18n>${e(issueLineText(issue.text))}</q>
        <span class="auto-reply-excluded-reason">${e(issueReasonLabels(lineReasons, c))}</span>
      </li>`;
    }).join('')}</ul>`
    : '';
  const coveredReasons = new Set(issues.flatMap(issue => Array.isArray(issue.reasons) ? issue.reasons : []));
  const overallReasons = reasons.filter(reasonCode => !coveredReasons.has(reasonCode));
  const headerReasons = overallReasons.length
    ? `<div class="reply-candidate-reasons">${overallReasons.map(reasonCode =>
      `<span class="auto-reply-excluded-reason" data-reason="${e(reasonCode)}">${e(c['reason_' + reasonCode] ?? c.reason_unknown)}</span>`).join(' ')}</div>`
    : '';
  let actions;
  if (state === 'unavailable' && !blocked) {
    if (reasons.includes('restricted') || reasons.includes('unsafe')
      || coveredReasons.has('restricted') || coveredReasons.has('unsafe')) {
      actions = `<p class="reply-candidate-note" data-support-topic>${e(c.supportTopic)}</p>`;
    } else if (fixable === false) {
      actions = `<span class="muted" data-not-fixable>${e(c.cannotUse)}</span>`;
    } else {
      actions = articleFixLink(article, c);
    }
  } else {
    actions = articleFixLink(article, c, c.openArticle)
      + (state === 'available'
        ? ` <button type="button" class="button secondary" data-add data-id="${e(article.id)}" data-version="${e(article.version)}" aria-label="${e(c.addAction + ': ' + article.title)}">${e(c.addAction)}</button>`
        : '');
  }
  return `<li class="reply-candidate" data-candidate data-id="${e(article.id)}" data-version="${e(article.version)}"
      data-state="${state}"${options.focus ? ' data-focus="true"' : ''}>
    <div class="reply-candidate-main">
      <strong data-no-i18n>${e(article.title)} (v${e(article.version)})</strong>
      <span class="reply-state">${e(options.stateLabel ?? c.stateAvailable)}</span>
    </div>
    ${article.body ? `<details class="reply-candidate-excerpt"><summary>${e(c.checkExcerpt)}</summary><p class="reply-excerpt" data-no-i18n>${e(article.body)}</p></details>` : ''}
    ${keywordWarning}
    ${blocked ? `<p class="muted reply-candidate-reason">${e(reason)} ${blockedLink(article, c)}</p>` : ''}
    ${headerReasons}
    ${issueList}
    <div class="reply-candidate-actions">${actions}</div>
  </li>`;
}

export function replyEmptyState(candidates = [], selected = [], query = '') {
  const c = replyCopy();
  const selectedIds = new Set(selected.map(item => item.id));
  const hasAvailable = candidates.some(article => !article.blocked && !selectedIds.has(article.id));
  if (hasAvailable || selected.length) return '';
  const term = String(query ?? '').trim();
  if (term) {
    return `<p class="muted reply-empty" data-empty-available>${e(c.searchEmpty.replace('{query}', term))} <a href="#knowledge?mode=edit">${e(c.createArticleLink)}</a></p>`;
  }
  return `<div class="reply-empty-state" data-empty-state>
    <h4 data-empty-heading>${e(c.emptyHeading)}</h4>
    <p class="muted">${e(c.emptyIntro)}</p>
    <div class="reply-empty-actions">
      <a class="button primary" href="#knowledge?mode=edit&template=auto-reply" data-template-article>${e(c.emptyTemplate)}</a>
      <a href="#knowledge?mode=edit&new=1" data-blank-article>${e(c.emptyBlank)}</a>
    </div>
  </div>`;
}

export function replyCandidateList(candidates = [], selected = [], excluded = [], excludedTotal = excluded.length, focusArticle = '', missingFocus = false) {
  const c = replyCopy();
  const selectedIds = new Set(selected.map(item => item.id));
  const rows = [];
  for (const article of selected) {
    const candidate = candidates.find(a => a.id === article.id && a.version === article.version);
    const row = candidate ?? article;
    rows.push(candidateRow({ ...row, id: article.id, version: article.version, title: row.title ?? article.id },
      'selected', c, {
        stateLabel: c.stateSelected,
        focus: focusArticle === article.id,
      }));
  }
  const available = [];
  const blocked = [];
  for (const article of candidates) {
    if (selectedIds.has(article.id)) continue;
    if (article.blocked) blocked.push(article);
    else available.push(article);
  }
  for (const article of available) {
    rows.push(candidateRow(article, 'available', c, {
      stateLabel: c.stateAvailable, focus: focusArticle === article.id,
    }));
  }
  const unavailableRows = [
    ...blocked.map(article => candidateRow(article, 'unavailable', c, {
      stateLabel: c.stateUnavailable, focus: focusArticle === article.id,
    })),
    ...excluded.map(article => candidateRow(article, 'unavailable', c, {
      stateLabel: c.stateUnavailable, reasons: article.reasons ?? [], issues: article.issues ?? [],
      fixable: article.fixable, focus: focusArticle === article.id,
    })),
  ];
  const unavailableTotal = excludedTotal + blocked.length;
  const open = Boolean(focusArticle)
    && (blocked.some(article => article.id === focusArticle) || excluded.some(article => article.id === focusArticle));
  const unavailable = unavailableTotal
    ? `<details class="auto-reply-excluded reply-unavailable"${open ? ' open' : ''} data-unavailable>
      <summary>${e(c.unavailableSummary.replace('{n}', String(unavailableTotal)))}</summary>
      <p class="muted" data-unavailable-intro>${e(c.unavailableIntro)}</p>
      <ul class="reply-candidate-list" data-candidates-unavailable aria-label="${e(c.unavailableArticle)}">${unavailableRows.join('')}</ul>
    </details>`
    : '';
  const overflow = excluded.length < excludedTotal || excludedTotal > 10
    ? `<p class="muted" data-excluded-note>${e(c.excludedOverflow)} (${e(c.excludedCount.replace('{shown}', String(excluded.length)).replace('{total}', String(excludedTotal)))})</p>`
    : '';
  const limit = selected.length >= 8 ? `<p class="copilot-caution" data-limit-reached>${e(c.limitReached)}</p>` : '';
  const missing = focusArticle && missingFocus
    ? `<p class="muted" data-focus-missing>${e(c.focusMissing)}</p>`
    : '';
  return `<ul class="reply-candidate-list" data-candidates aria-label="${e(c.candidateListLabel)}">${rows.join('')}</ul>
    ${unavailable}${overflow}${limit}${missing}`;
}

export function replyOptions(candidates, selected) {
  const c = replyCopy();
  const available = candidates.filter(a => !selected.some(item => item.id === a.id));
  return `<option value="">${available.length ? c.choose : c.empty}</option>` + available.map(a =>
    `<option value="${e(a.id)}" data-no-i18n${a.blocked?' disabled':''}>${e(a.title)} (v${e(a.version)})${a.blocked?' — '+(a.blocked==='contradiction'?c.contradiction:c.suspended):''}</option>`).join('');
}

export function replyExcluded(excluded = [], total = excluded.length, open = false) {
  if (!excluded.length) return '';
  const c = replyCopy();
  const summary = c.excludedSummary.replace('{n}', String(total));
  const items = excluded.map(item => {
    const reasons = (item.reasons ?? []).map(reason =>
      `<span class="auto-reply-excluded-reason" data-reason="${e(reason)}">${e(c['reason_' + reason] ?? c.reason_unknown)}</span>`).join(' ');
    return `<li><a data-no-i18n href="#article/${encodeURIComponent(item.id)}?version=${e(item.version)}">${e(item.title)} (v${e(item.version)})</a>${reasons ? ' ' + reasons : ''}</li>`;
  }).join('');
  return `<details class="auto-reply-excluded"${open ? ' open' : ''}>
    <summary>${e(summary)}</summary>
    <p class="muted">${e(c.excludedGuide)}</p>
    <p class="muted" data-excluded-note>${e(c.excludedNote)}</p>
    <ul>${items}</ul>
  </details>`;
}

export function autoReplyEditor(data) {
  const c = replyCopy();
  const methods = ['off','local', ...data.providers];
  const options = methods.map(id => `<option value="${e(id)}"${id === data.provider ? ' selected' : ''}>${e(c[id])}</option>`);
  if (!methods.includes(data.provider)) options.push(`<option value="${e(data.provider)}" selected>${e(c[data.provider])} · ${c.unavailable}</option>`);
  const articles = data.articles ?? [];
  const candidates = data.candidates ?? [];
  const excluded = data.excluded ?? [];
  const excludedTotal = data.excludedTotal ?? excluded.length;
  const focusArticle = data.focusArticle ?? '';
  const focusMissing = data.focusMissing ?? (Boolean(focusArticle)
    && !articles.some(a => a.id === focusArticle)
    && !candidates.some(a => a.id === focusArticle)
    && !excluded.some(a => a.id === focusArticle));
  const categories = ['account','device','network','software','other'];
  const kinds = [['incident', c.trialKindIncident], ['request', c.trialKindRequest]];
  const methodVisible = articles.length > 0 || data.provider !== 'off' || (data.articles?.length ?? 0) > 0;
  const unapproved = (Array.isArray(data.unapproved) ? data.unapproved : []).map(id =>
    `<span data-unapproved="${e(id)}">${e(c.unapproved.replace('{provider}', c[id] ?? id))}</span>`).join(' ');
  const unapprovedNote = unapproved
    ? `<p class="copilot-caution" role="note" data-unapproved-note>${unapproved} <a href="#assist?view=external">${e(c.unapprovedLink)}</a></p>`
    : '';
  const emptyState = replyEmptyState(candidates, articles, '');
  const showGuides = emptyState === '';
  return `<form class="form-stack padded" id="auto-reply-policy">
    <section class="reply-step" data-step="articles" id="reply-articles">
      <h3><span class="reply-step-number">1</span> ${e(c.stepArticles)}</h3>
      <div data-article-empty-host>${emptyState}</div>
      <p class="muted" data-article-hint${showGuides ? '' : ' hidden'}>${e(c.hint)}</p>
      <div class="reply-chooser">
        <label>${e(c.search)}<input type="search" name="query" maxlength="100" aria-label="${e(c.searchLabel)}"></label>
        <button type="button" class="button secondary" data-search>${e(c.searchButton)}</button>
      </div>
      <p class="muted" data-article-guide${showGuides ? '' : ' hidden'}>${e(c.excludedGuide)}</p>
      <div data-candidate-host>${replyCandidateList(candidates, articles, excluded, excludedTotal, focusArticle, focusMissing)}</div>
    </section>
    <section class="reply-step" data-step="keywords" id="reply-keywords">
      <h3><span class="reply-step-number">2</span> ${e(c.stepKeywords)}</h3>
      <p class="muted" data-step-compact="keywords"${articles.length ? ' hidden' : ''}>${e(c.stepAddFirst)}</p>
      <div data-step-body="keywords"${articles.length ? '' : ' hidden'}>
        <p class="muted" id="reply-hint">${e(c.keywordHint)}</p>
        <div data-articles>${articles.map(a => replyArticle(a, approvedVersion(a, data), candidates.find(row => row.id === a.id))).join('')}</div>
      </div>
    </section>
    <section class="reply-step" data-step="trial" id="reply-trial">
      <h3><span class="reply-step-number">3</span> ${e(c.stepTrial)}</h3>
      <p class="muted">${e(c.trialHint)}</p>
      <div class="trial-fields" data-trial-fields>
        <label for="trial-title">${e(c.trialTitle)}<input id="trial-title" name="title" maxlength="140" autocomplete="off" placeholder="${e(c.trialTitlePlaceholder)}"></label>
        <label for="trial-description">${e(c.trialDescription)}<textarea id="trial-description" name="description" rows="3" maxlength="8000" placeholder="${e(c.trialDescriptionPlaceholder)}"></textarea></label>
        <p class="form-error" id="trial-field-error" data-trial-fields-error role="alert" hidden></p>
        <div class="form-grid">
          <label>${e(c.trialCategory)}<select name="category">${categories.map(id =>
            `<option value="${id}"${id === 'other' ? ' selected' : ''}>${e(c.trialCategories[id])}</option>`).join('')}</select></label>
          <label>${e(c.trialPriority)}<select name="priority">${[1,2,3,4].map(n =>
            `<option value="${n}"${n === 4 ? ' selected' : ''}>P${n}</option>`).join('')}</select></label>
          <label>${e(c.trialKind)}<select name="kind">${kinds.map(([id, label]) =>
            `<option value="${id}">${e(label)}</option>`).join('')}</select></label>
        </div>
      </div>
      <div class="form-actions">
        <button type="button" class="button secondary" data-trial>${e(c.trialRun)}</button>
      </div>
      <div class="trial-result" data-trial-result role="status" aria-live="polite" tabindex="-1" hidden></div>
    </section>
    <section class="reply-step" data-step="method" id="reply-method">
      <h3><span class="reply-step-number">4</span> ${e(c.stepMethod)}</h3>
      <p class="muted" data-step-compact="method"${methodVisible ? ' hidden' : ''}>${e(c.stepAddFirst)}</p>
      <div data-step-body="method"${methodVisible ? '' : ' hidden'}>
        <h4>${e(c.scopeHeading)}</h4>
        <ul class="reply-scope-list">${c.scopeItems.map(item => `<li>${e(item)}</li>`).join('')}</ul>
        <p class="muted">${e(c.handoff)}</p>
        <div class="escalation-mode"><label>${e(c.mode)}<select name="provider" aria-describedby="reply-method-hint">${options.join('')}</select></label>
          <p class="muted" id="reply-method-hint" data-method-note></p>
          <p class="muted" data-save-effect></p>
          ${unapprovedNote}</div>
        <p class="form-error" data-policy-error role="alert" hidden></p>
        <div class="form-actions">
          <button type="button" class="button secondary" data-reload hidden>${c.retry}</button>
          <button type="submit" class="button primary">${c.save}</button>
        </div>
      </div>
    </section>
  </form>`;
}

export function replyFrom(form) {
  return {
    provider: form.elements.provider.value,
    articles: [...form.querySelectorAll('[data-article]')].map(row => {
      const keywords = [...row.querySelectorAll('[data-keyword-chip]')]
        .map(chip => chip.dataset.keywordChip ?? '').filter(Boolean);
      const input = row.querySelector('input[name="keyword"]');
      // Text left in the field counts as selected. Invalid text is kept so that
      // replyIssue stops the save instead of silently discarding it.
      if (input && !input.readOnly) {
        const pending = input.value.normalize('NFKC').trim();
        if (pending && !keywords.some(keyword => replyKeywordKey(keyword) === replyKeywordKey(pending))) {
          keywords.push(pending);
        }
      }
      return { id: row.dataset.article, version: Number(row.dataset.version), keywords };
    }),
  };
}

export function replyModeCopy(provider, providerAvailable = true, mode = {}) {
  const c = replyCopy();
  if (provider === 'off') return { note: c.offNote, effect: c.saveEffect.off };
  const note = provider === 'local' ? c.localNote : c.externalNote;
  if (provider !== 'local' && !providerAvailable) return { note, effect: c.saveEffect.unavailable };
  const fallback = provider === 'local' ? c.saveEffect.local : c.saveEffect.external;
  if (typeof mode.mode !== 'string') return { note, effect: fallback };
  if (mode.mode === 'paused') return { note, effect: c.saveEffect.paused };
  if (mode.mode === 'shadow') return { note, effect: c.saveEffect.shadow };
  if (mode.mode === 'limited') return { note, effect: c.saveEffect.limited };
  if (mode.mode === 'normal') {
    return { note, effect: mode.active
      ? (provider === 'local' ? c.saveEffect.activeLocal : c.saveEffect.activeExternal)
      : c.saveEffect.first };
  }
  return { note, effect: fallback };
}

function trialSuggestionsHTML(result) {
  const c = replyCopy();
  const suggestions = result.suggestions ?? [];
  const ready = suggestions.some(item => item.status === 'ready');
  const conclusion = suggestions.length
    ? (ready ? c.trialConclusionReady : c.trialConclusionNoReply)
    : c.trialNoMatches;
  const templateLink = ready ? '' : `<p><a href="#knowledge?mode=edit&template=auto-reply" data-trial-template>${e(c.trialTemplateLink)}</a></p>`;
  if (!suggestions.length) {
    return `<div class="trial-outcome" data-trial-outcome="no_reply" data-trial-suggestions data-trial-suggestion-empty>
      <h4 data-trial-conclusion>${e(conclusion)}</h4>
      ${templateLink}
    </div>`;
  }
  const rows = suggestions.map(item => {
    const id = e(item.id);
    const version = e(item.version);
    if (item.status === 'ready') {
      const parts = c.trialReady.split('{title}');
      return `<li data-trial-suggestion data-status="ready" data-id="${id}">
        <p>${e(parts[0])}<strong data-no-i18n>${e(item.title)}</strong>${e(parts[1] ?? '')}</p>
        <div class="trial-suggestion-excerpt"><span class="muted">${e(c.excerpt)}</span>
          <p class="reply-excerpt" data-no-i18n data-trial-excerpt>${e(item.excerpt ?? '')}</p></div>
        <button type="button" class="button secondary" data-trial-add data-id="${id}" data-version="${version}" data-keyword="${e(item.keyword ?? '')}" data-title="${e(item.title)}" data-excerpt="${e(item.excerpt ?? '')}">${e(c.trialAdd)}</button>
      </li>`;
    }
    const reason = item.status === 'not_ready'
      ? (c.reasons[item.reason] ?? c.reasons.unknown)
      : ((item.reasons ?? []).map(code => c['reason_' + code] ?? c.reason_unknown).join(' / ') || c.reason_unknown);
    const competing = item.reason === 'competing_article';
    return `<li data-trial-suggestion data-status="${e(item.status)}" data-id="${id}">
      <strong data-no-i18n>${e(item.title)}</strong>
      <span data-trial-suggestion-reason>${e(reason)}</span>
      ${competing ? relatedHtml(item.related, c, c.competingArticle) : ''}
      ${competing ? `<p class="muted" data-competing-guide>${e(c.competingGuide)}</p>` : ''}
    </li>`;
  }).join('');
  return `<div class="trial-outcome" data-trial-outcome="no_reply" data-trial-suggestions>
    <h4 data-trial-conclusion>${e(conclusion)}</h4>
    <ul class="trial-suggestions" role="list">${rows}</ul>
    ${templateLink}
  </div>`;
}

export function trialResultHTML(result) {
  const c = replyCopy();
  if (Array.isArray(result.suggestions)) return trialSuggestionsHTML(result);
  const reply = result.outcome === 'reply';
  const reason = c.reasons[result.reason] ?? c.reasons.unknown;
  const codes = result.notes ?? [];
  const modeNote = codes.includes('provider_off') ? '' : (c.modeNotes[result.mode] ?? '');
  const notes = codes.map(code => c.apiNotes[code] ?? c.noteUnknown);
  const fix = () => {
    if (reply) return { focus: 'method', label: c.fixMethod };
    if (result.reason === 'priority_not_p4' || result.reason === 'account_category'
      || result.reason === 'restricted_reply' || result.reason === 'protected_human'
      || result.reason === 'category_route' || result.reason === 'creation_rule') {
      return { focus: 'trial', label: c.fixTrial };
    }
    if (result.reason?.startsWith?.('keyword') || result.reason === 'multiple_keywords'
      || result.reason === 'other_title_term_missing' || result.reason === 'error_code_mismatch') {
      return { focus: 'keywords', label: c.fixKeywords };
    }
    return { focus: 'articles', label: c.fixArticles };
  };
  const next = fix();
  const competing = result.reason === 'competing_article';
  const related = relatedHtml(result.related, c, competing ? c.competingArticle : c.relatedArticle);
  return `<div class="trial-outcome" data-trial-outcome="${result.outcome}">
    <h4>${e(reply ? c.resultReply : c.resultNoReply)}</h4>
    <p><strong>${e(c.reasonLabel)}:</strong> ${e(reason)}</p>
    ${related}
    ${competing ? `<p class="muted" data-competing-guide>${e(c.competingGuide)}</p>` : ''}
    ${modeNote ? `<p class="muted" data-trial-mode>${e(modeNote)}</p>` : ''}
    ${notes.length ? `<ul class="trial-notes" data-trial-notes>${notes.map(note => `<li>${e(note)}</li>`).join('')}</ul>` : ''}
    <p><a href="#assist?view=reply" data-trial-focus="${e(next.focus)}">${e(next.label)}</a></p>
    ${reply ? `<div class="trial-reply"><span class="muted">${e(c.resultExcerpt)}</span>
      <p class="reply-excerpt" data-no-i18n>${e(result.excerpt)}</p>
      <p class="muted" data-no-i18n>${e(result.article?.title ?? '')} v${e(result.article?.version ?? '')}
        <a href="#article/${encodeURIComponent(result.article?.id ?? '')}?version=${e(result.article?.version ?? '')}">${e(c.openArticle)}</a></p></div>` : ''}
  </div>`;
}

// Match the API's ASCII identifier boundaries. "Script" alone cannot
// authorize an article whose only occurrence is inside "TypeScript".
function titleMatches(title, key) {
  const text = title.normalize('NFKC').toLowerCase();
  for (let i = text.indexOf(key); i !== -1; i = text.indexOf(key, i + 1)) {
    if (/^[a-z0-9]/.test(key) && /[a-z0-9]/.test(text[i - 1] ?? '')) continue;
    if (/[a-z0-9]$/.test(key) && /[a-z0-9]/.test(text[i + key.length] ?? '')) continue;
    return true;
  }
  return false;
}

export function replyIssue({ provider, articles }, data) {
  const c = replyCopy();
  if (provider !== 'off' && provider !== 'local' && !data.providers.includes(provider)) return c.missing;
  if (provider !== 'off' && !articles.length) return c.required;
  if (articles.length > 8) return c.invalid;
  const ids = new Set(), terms = new Set();
  for (const article of articles) {
    const { id } = article;
    const keywords = articleKeywords(article);
    const candidate = approvedVersion(article, data);
    if (candidate?.blocked && provider !== 'off') return c.blocked;
    if (!candidate && (provider !== 'off' || !(data.articles ?? []).some(previous =>
      previous.id === id && previous.version === article.version
      && sameReplyKeywords(previous, article)))) return c.stale;
    if (!keywords.length) return c.keywordsRequired;
    if (keywords.length > 8) return c.keywordLimit;
    if (ids.has(id)) return c.invalid;
    ids.add(id);
    for (const keyword of keywords) {
      if (!replyKeywordValid(keyword, candidate?.title ?? '')) return c.invalidTerm;
      const key = replyKeywordKey(keyword);
      if (terms.has(key)) return c.invalid;
      terms.add(key);
    }
  }
  return '';
}
