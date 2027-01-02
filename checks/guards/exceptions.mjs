// Places whose removal changes nothing, and guards that back each other up.
// Every entry names one exact place ID (see `npm run check:guards -- --list`) and needs a reason.

/** Removing the condition does not change any result. */
export const except = [
  {
    id: "authz:src/attachments.ts:attachmentDownload:if:!token#1",
    reason: "空の値は、直後の署名の確認の各段階が同じ応答で断る。各段階は別の場所として確かめている",
  },
  {
    id: "stop:src/retention.ts:runRestoreRetentionDeletion:condition:kind === 'temporary'#1",
    reason: "一時データは直前の専用の処理で消し、業務データの削除はこの種類の期限を使わない",
  },
  {
    id: "stop:src/retention.ts:runRestoreRetentionDeletion:condition:deletedTemporary === 0#1",
    reason: "繰り返しを終える条件で、外すと起動が終わらない。先へ進むことはなく、試験も時間切れで止まる",
  },
  {
    id: "stop:src/retention.ts:runRestoreRetentionDeletion:condition:!changed#1",
    reason: "繰り返しを終える条件で、外すと起動が終わらない。先へ進むことはなく、試験も時間切れで止まる",
  },
  {
    id: "stop:local/restore-access.mjs:erasureTriggers:condition:String(row.sql).includes(ERASED_USER_ISSUER)#1",
    reason: "新しい定義がすでにある時に作り直しを省くだけで、作り直しても同じ定義になる",
  },
  {
    id: "stop:local/restore-access.mjs:readAccessParts:condition:operationPlan.index === null#1",
    reason: "読む表がない時に早く返すだけで、続けても同じ空の結果になる",
  },
  {
    id: "stop:local/restore-access.mjs:resolveRealTarget:condition:parent === current#1",
    reason: "親をたどる繰り返しの終わりの保険。ルートは必ず存在するので、ここまで来ない",
  },
  {
    id: "stop:local/restore-access.mjs:assertNoBackupChildren:condition:info.isSymbolicLink()#1",
    reason: "リンク自身の情報を読むので、直前の「フォルダでない」が先に同じ結果で返す",
  },
  {
    id: "stop:local/restore-access.mjs:assertTableLedger:condition:!ledgerTable#1",
    reason: "控えの形の確認が先に全部の表を確かめるので、表がない状態では届かない",
  },
  {
    id: "stop:local/restore-access.mjs:ledgerTracksIdentity:condition:!table#1",
    reason: "控えの形の確認が先に利用者の表を確かめるので、表がない状態では届かない",
  },
  {
    id: "stop:local/restore-access.mjs:sharedPurposes:condition:!restoredRow#1",
    reason: "呼び出し元は、読み取った行だけを渡す",
  },
  {
    id: "stop:local/restore-access.mjs:analyzeState:condition:!Number.isFinite(backupCreated)#1",
    reason: "復元の記録を読む時に、同じ日時の形を先に確かめている",
  },
  {
    id: "stop:local/restore-access.mjs:analyzeState:condition:!remainingAdmins.length#1",
    reason: "実行する人が有効な管理者であることを先に確かめるので、管理者が0人にはならない",
  },
  {
    id: "stop:local/restore-access.mjs:assertCompanyMatch:condition:expectedCompany !== undefined && expectedCompany !== null && String(expectedComp…abfcc37b#1",
    reason: "復元先を読む時に、同じ会社の一致を先に確かめている",
  },
  {
    id: "stop:local/restore-access.mjs:buildApplyStatements:condition:row.viaGroupRemoval#1",
    reason: "重なる削除を省くだけ。後のグループの削除が同じ行を消す",
  },
  {
    id: "stop:local/sql-statements.mjs:triggerImpossible:condition:leading[1] === 'TRIGGER'#1",
    reason: "呼び出し元が同じ並びを先に見つけるので、ここでは成り立たない",
  },
  {
    id: "stop:local/access-ledger-export.mjs:exportOnce:condition:!Number.isFinite(createdAt)#1",
    reason: "控えを作る処理が日時を必ず正しい形で書くので、成り立たない",
  },
  {
    id: "stop:local/backup-common.mjs:safeJoin:condition:resolved !== base && !resolved.startsWith(base + sep)#1",
    reason: "相対パスの確認が外へ出る形を先に断る。残るのは、保存先がルートの時だけ",
  },
  {
    id: "stop:local/backup-snapshot.mjs:listObjects:condition:!object#1",
    reason: "取得できなかったオブジェクトを一覧に記録して次へ進むだけ。外すと直後の arrayBuffer 呼び出しで TypeError になり、欠落は後段の inspectAttachments の照合で判定する",
  },
  {
    id: "stop:local/case-client.mjs:checkPurpose:condition:!grant#1",
    reason: "呼び出し元が同じ値の形を先に確かめている",
  },
  {
    id: "stop:local/case-client.mjs:checkPurpose:condition:typeof grant!=='object'#1",
    reason: "呼び出し元が同じ値の形を先に確かめている",
  },
  {
    id: "stop:local/case-client.mjs:checkPurpose:condition:Array.isArray(grant)#1",
    reason: "呼び出し元が同じ値の形を先に確かめている",
  },
  {
    id: "stop:local/company-vault.mjs:recover:condition:!reportIsVerified(report)#1",
    reason: "復元の処理が、照合できない時に先にエラーで止まる",
  },
  {
    id: "stop:local/company.mjs:oktaProvisioningBaseUrl:condition:!value#1",
    reason: "空の値は、直後のURLの解析が失敗して同じ結果になる",
  },
  {
    id: "stop:local/company.mjs:oktaProvisioningBaseUrl:condition:!url.hostname#1",
    reason: "ホスト名のないURLは、解析が先に失敗する",
  },
  {
    id: "stop:local/company.mjs:oktaProvisioningBaseUrl:condition:!Number.isInteger(port)#1",
    reason: "URLの解析が、ポートを空か整数にそろえる",
  },
  {
    id: "stop:local/company.mjs:oktaProvisioningBaseUrl:condition:port >= 65536#1",
    reason: "範囲を超えるポートは、URLの解析が先に失敗する",
  },
  {
    id: "stop:local/company.mjs:oidcEndpoint:condition:!value#1",
    reason: "空の値は、直後のURLの解析が失敗して同じ結果になる",
  },
  {
    id: "stop:local/delivery-runner.mjs:retentionSummary:condition:typeof entry !== 'object'#1",
    reason: "数えるだけの処理で、続けても0を足すだけになる",
  },
  {
    id: "stop:local/policy-embeddings.mjs:normalized:condition:!Array.isArray(row)#1",
    reason: "配列でない値は、直後の処理が失敗して同じ応答になる",
  },
  {
    id: "stop:local/first-admin.mjs:replayResult:condition:!ctx.confirm#1",
    reason: "呼び出し元が、確認の値の形を先に確かめている",
  },
  {
    id: "stop:local/start.mjs:deviceOf:condition:parent === current#1",
    reason: "親をたどる繰り返しの終わりの保険。ルートは必ず存在するので、ここまで来ない",
  },
  {
    id: "authz:src/catalog.ts:requestSnapshot:if:!('requester_id' in row)#1",
    reason: "列を決めて読むので、行があれば必ずこの列がある",
  },
  {
    id: "authz:src/changes.ts:changeDecision:if:row.created_by === ctx.actor.id#1",
    reason: "承認者だけが先に進め、承認者と作成者が同じ行はDBの制約で作れない",
  },
  {
    id: "authz:src/changes.ts:changeDecision:if:row.owner_id === ctx.actor.id#1",
    reason: "承認者だけが先に進め、承認者と担当者が同じ行はDBの制約で作れない",
  },
  {
    id: "authz:src/surveys.ts:retryMonthly:if:!ctx.company#1",
    reason: "会社の設定がある時だけ、この処理へ振り分ける",
  },
  {
    id: "authz:src/outages.ts:outageList:call:requireStaff(ctx)#1",
    reason: "依頼者は直前で別の応答を返す。残る役割は、必ずこの確認を通る",
  },
  {
    id: "authz:src/outages.ts:outageRead:call:requireStaff(ctx)#1",
    reason: "依頼者は直前で別の応答を返す。残る役割は、必ずこの確認を通る",
  },
  {
    id: "stop:local/company.mjs:oktaProvisioningBaseUrl:condition:!/^\\d+$/.test(url.port)#1",
    reason: "URLの解析がポートを空か数字にそろえ、空は直後の範囲の確認が止める",
  },
  {
    id: "stop:local/first-admin.mjs:assertNotBackup:condition:!await pathExists(manifest)#1",
    reason: "ファイルがない時に早く返すだけ。続けても、読めない時と同じ結果になる",
  },
  {
    id: "stop:local/restore-access.mjs:appliedOperation:condition:!row#1",
    reason: "行がない時に早く返すだけ。続けても、読めない時と同じ結果になる",
  },
  {
    id: "stop:local/sql-statements.mjs:nextKeyword:condition:!isIdentifierStart(ch.charCodeAt(0))#1",
    reason: "記号で始まる語は、比べるどのキーワードとも一致しない",
  },
  {
    id: "stop:local/sql-statements.mjs:triggerImpossible:condition:leading[1] !== 'TEMP' && leading[1] !== 'TEMPORARY'#1",
    reason: "早く終わるだけ。続けても、トリガーと判定する並びにならない",
  },
  {
    id: "stop:local/first-admin.mjs:parseCli:condition:typeof argument !== 'string'#1",
    reason: "コマンドの引数は、OSが必ず文字列で渡す",
  },
  {
    id: "stop:local/policy-embeddings.mjs:encode:condition:!Array.isArray(rows)#1",
    reason: "配列でない値は、直後の長さの確認か並べ替えが失敗し、同じ応答になる",
  },
  {
    id: "authz:src/assist-shadow.ts:shadowReport:if:!data#1",
    reason: "まとめて数える問い合わせは、対象が0件でも必ず1行を返す",
  },
  {
    id: "authz:src/tickets.ts:channelReply:if:!source.ticketId#1",
    reason: "受信の確認が、チケットの決まらない返信を先に断る",
  },
  {
    id: "authz:src/workflow-runtime.ts:checkMail:if:typeof mail!=='string'#1",
    reason: "呼び出し元は2か所とも、必ず文字列で渡す",
  },
];

/** The place is removed together with the guards in `with`, and a test must fail. */
export const together = [
  {
    ids: [
      "stop:local/restore-access.mjs:assertTableLedger:condition:typeof ledgerTable.present !== 'boolean'#1",
    ],
    with: [
      "stop:local/restore-access.mjs:ledgerEntry:condition:typeof value.present !== 'boolean'#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "stop:local/restore-access.mjs:ledgerTracksIdentity:condition:!Array.isArray(table.columns)#1",
    ],
    with: [
      "stop:local/restore-access.mjs:ledgerEntry:condition:!Array.isArray(value.columns)#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "stop:local/restore-access.mjs:ledgerTracksIdentity:condition:!Array.isArray(table.rows)#1",
    ],
    with: [
      "stop:local/restore-access.mjs:ledgerEntry:condition:!Array.isArray(value.rows)#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "stop:local/restore-access.mjs:applyAccessApply:condition:!confirm#1",
    ],
    with: [
      "stop:local/restore-access.mjs:applyAccessApply:condition:!/^[a-f0-9]{64}$/.test(confirm)#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "stop:local/restore-access.mjs:inspect:condition:!Number.isFinite(createdAt)#1",
    ],
    with: [
      "stop:local/restore-access.mjs:validateLedger:condition:!Number.isFinite(Date.parse(raw.created_at))#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "stop:local/restore-access.mjs:assertMarkerMatches:condition:!restored.aux.pendingTablePresent#1",
    ],
    with: [
      "stop:local/restore-access.mjs:assertMarkerMatches:condition:!restored.aux.pendingRow#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "stop:local/access-ledger-export.mjs:validateAccessLedgerDirectory:condition:!source#1",
    ],
    with: [
      "stop:local/restore-access.mjs:assertLedgerLocation:condition:!source#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "stop:local/access-ledger-export.mjs:pruneAutoAccessLedgers:condition:!Number.isFinite(createdAt)#1",
    ],
    with: [
      "stop:local/restore-access.mjs:validateLedger:condition:!Number.isFinite(Date.parse(raw.created_at))#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "stop:local/backup-common.mjs:readRestorePendingMarker:condition:typeof value !== 'object'#1",
    ],
    with: [
      "stop:local/backup-common.mjs:readRestorePendingMarker:condition:value.format !== RESTORE_PENDING_FORMAT#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "stop:local/backup-common.mjs:safeRelative:condition:isAbsolute(path)#1",
    ],
    with: [
      "stop:local/backup-common.mjs:safeRelative:condition:path.startsWith('/')#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "stop:local/backup-common.mjs:safeRelative:condition:path.startsWith('/')#1",
    ],
    with: [
      "stop:local/backup-common.mjs:safeRelative:condition:isAbsolute(path)#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "stop:local/backup.mjs:main:condition:!options.dir#1",
    ],
    with: [
      "stop:local/prune-common.mjs:validatePruneRoot:condition:!rawDir#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "stop:local/company-vault.mjs:<top>:condition:typeof options.kind !== 'string'#1",
    ],
    with: [
      "stop:local/company-vault.mjs:<top>:condition:!['audit', 'backup'].includes(options.kind)#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "stop:local/credential-key.mjs:issueCredentialKey:condition:typeof company !== 'string'#1",
    ],
    with: [
      "stop:local/company.mjs:companyOptions:condition:typeof id !== 'string'#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "stop:local/credential-key.mjs:parseExpirationArgument:condition:!Number.isFinite(expiresAt)#1",
    ],
    with: [
      "stop:local/credential-key.mjs:parseExpirationArgument:condition:iso !== expiry && iso.replace(/\\.000Z$/, 'Z') !== expiry#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "stop:local/first-admin.mjs:replayResult:condition:!op#1",
    ],
    with: [
      "stop:local/first-admin.mjs:replayResult:condition:!mode#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/attachments.ts:fromBase64Url:refusal:new HttpError(403, 'DOWNLOAD_TOKEN_INVALID', 'リンクが無効です。')#1",
    ],
    with: [
      "authz:src/attachments.ts:verifyToken:if:!valid#1",
      "authz:src/attachments.ts:verifyToken:refusal:new HttpError(403, 'DOWNLOAD_TOKEN_INVALID', 'ダウンロードリンクが無効です。')#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/attachments.ts:verifyToken:refusal:new HttpError(403, 'DOWNLOAD_TOKEN_INVALID', 'ダウンロードリンクが無効です。')#1",
    ],
    with: [
      "authz:src/attachments.ts:verifyToken:if:!payload#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/attachments.ts:verifyToken:if:typeof payload.a !== 'string'#1",
    ],
    with: [
      "authz:src/attachments.ts:attachmentDownload:if:payload.a !== attachmentId#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/attachments.ts:verifyToken:if:payload.t !== 'ticket' && payload.t !== 'request'#1",
    ],
    with: [
      "authz:src/attachments.ts:attachmentDownload:if:payload.t !== type#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/attachments.ts:verifyToken:if:typeof payload.i !== 'string'#1",
    ],
    with: [
      "authz:src/attachments.ts:attachmentDownload:if:payload.i !== targetId#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/attachments.ts:verifyToken:if:typeof payload.u !== 'string'#1",
    ],
    with: [
      "authz:src/attachments.ts:attachmentDownload:if:payload.u !== ctx.actor.id#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/attachments.ts:verifyToken:if:typeof payload.s !== 'string'#1",
    ],
    with: [
      "authz:src/attachments.ts:attachmentDownload:if:payload.s !== await sessionBinding(ctx)#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/oidc.ts:verifyIdToken:refusal:tokenFailure('OIDC_TOKEN_ERROR', 'ID トークンのヘッダーが不正です。')#1",
    ],
    with: [
      "authz:src/oidc.ts:verifyIdToken:if:!headerValue#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/oidc.ts:verifyIdToken:refusal:tokenFailure('OIDC_SIGNATURE_INVALID', 'ID トークンの署名を検証できません。')#1",
    ],
    with: [
      "authz:src/oidc.ts:verifyIdToken:if:!valid#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/oidc.ts:verifyIdToken:refusal:tokenFailure('OIDC_TOKEN_ERROR', 'ID トークンの内容が不正です。')#1",
    ],
    with: [
      "authz:src/oidc.ts:verifyIdToken:if:!payloadValue#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/oidc.ts:verifyIdToken:if:typeof exp !== 'number'#1",
    ],
    with: [
      "authz:src/oidc.ts:verifyIdToken:if:!Number.isFinite(exp)#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/oidc.ts:verifyIdToken:if:typeof nbf !== 'number'#1",
    ],
    with: [
      "authz:src/oidc.ts:verifyIdToken:if:!Number.isFinite(nbf)#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/oidc.ts:verifyIdToken:if:typeof iat !== 'number'#1",
    ],
    with: [
      "authz:src/oidc.ts:verifyIdToken:if:!Number.isFinite(iat)#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/oidc.ts:verifyIdToken:if:typeof claims.at_hash !== 'string'#1",
    ],
    with: [
      "authz:src/oidc.ts:verifyIdToken:if:claims.at_hash !== expected#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/oidc.ts:exchangeCode:if:typeof value !== 'object'#1",
    ],
    with: [
      "authz:src/oidc.ts:exchangeCode:if:typeof data.id_token !== 'string'#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/oidc.ts:exchangeCode:if:Array.isArray(value)#1",
    ],
    with: [
      "authz:src/oidc.ts:exchangeCode:if:typeof data.id_token !== 'string'#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/scim.ts:deleteUser:if:current.user_id === 'surf-assist'#1",
    ],
    with: [
      "authz:src/scim.ts:deleteUser:if:latest.user_id === 'surf-assist'#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/changes.ts:changeReview:if:ctx.actor.role !== 'agent' && ctx.actor.role !== 'admin'#1",
    ],
    with: [
      "authz:src/changes.ts:changeReview:if:ctx.actor.role === 'requester'#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/case-viewers.ts:boundViewer:if:!token#1",
    ],
    with: [
      "authz:src/case-viewers.ts:boundViewer:if:!/^surf_view_v1_[a-f0-9]{64}$/.test(token)#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/delivery.ts:workJobApprove:if:!current.can_manage#1",
    ],
    with: [
      "authz:src/delivery.ts:workJobApprove:if:current.ticket_requester_id === ctx.actor.id#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/directory.ts:userImpact:if:id === 'system-scheduler'#1",
    ],
    with: [
      { file: "src/directory.ts", from: "WHERE u.id = ? AND u.id NOT IN ('surf-assist','system-scheduler')", to: "WHERE u.id = ? AND 1=1" },
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/directory.ts:userRead:if:id === 'system-scheduler'#1",
    ],
    with: [
      { file: "src/directory.ts", from: "WHERE u.id = ? AND u.id NOT IN ('surf-assist','system-scheduler')", to: "WHERE u.id = ? AND 1=1" },
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/directory.ts:userUpdate:if:id === 'system-scheduler'#1",
    ],
    with: [
      { file: "src/directory.ts", from: "WHERE u.id = ? AND u.id NOT IN ('surf-assist','system-scheduler')", to: "WHERE u.id = ? AND 1=1" },
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/oidc.ts:verifyIdToken:if:!jwk#1",
    ],
    with: [
      "authz:src/oidc.ts:verifyIdToken:if:!key#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/oidc.ts:exchangeCode:refusal:new HttpError(401, 'OIDC_TOKEN_ERROR', '認証トークンを取得できません。')#1",
    ],
    with: [
      { file: "src/oidc.ts", from: "if (!value || typeof value !== 'object' || Array.isArray(value)) {", to: "if (false) {" },
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/ticket-sla.ts:scanTicketSlaAlerts:if:ctx.actor.role !== 'agent' && ctx.actor.role !== 'admin'#1",
    ],
    with: [
      { file: "src/ticket-sla.ts", from: "WHERE ${activeActor} AND u.role IN ('agent','admin') AND s.token = ?", to: "WHERE ${activeActor} AND 1=1 AND s.token = ?" },
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "stop:src/scheduled.ts:scheduledRoute:condition:!operation#1",
    ],
    with: [
      "stop:src/scheduled.ts:scheduledRoute:condition:!uuid.test(operation)#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "stop:local/sql-statements.mjs:detectTrigger:condition:leading[0] !== 'CREATE'#1",
    ],
    with: [
      "stop:local/sql-statements.mjs:triggerImpossible:condition:leading[0] !== 'CREATE'#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "stop:local/sql-statements.mjs:triggerImpossible:condition:leading[0] !== 'CREATE'#1",
    ],
    with: [
      "stop:local/sql-statements.mjs:detectTrigger:condition:leading[0] !== 'CREATE'#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "stop:local/first-admin.mjs:parseCli:condition:!argv.length#1",
    ],
    with: [
      "stop:local/first-admin.mjs:parseCli:condition:command !== 'plan' && command !== 'apply'#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "stop:local/policy-embeddings.mjs:service:condition:typeof query!=='string'#1",
    ],
    with: [
      "stop:local/policy-embeddings.mjs:service:condition:[query,...documents].some(s=>typeof s!=='string' || s.length>512)#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/personal-drafts.ts:personalDrafts:if:!id#1",
    ],
    with: [
      "authz:src/personal-drafts.ts:personalDrafts:if:!uuid.test(id)#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/index.ts:route:if:method !== 'GET'#1",
    ],
    with: [
      "authz:src/index.ts:route:if:!listedEntry#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/integrations/idp.ts:idpExchange:if:record.consumed_at !== null#1",
    ],
    with: [
      "authz:src/integrations/idp.ts:idpExchange:if:consumed.meta.changes !== 1#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/integrations/idp.ts:idpExchange:if:record.expires_at <= Math.floor(Date.now() / 1000)#1",
    ],
    with: [
      "authz:src/integrations/idp.ts:idpExchange:if:consumed.meta.changes !== 1#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/scim.ts:authenticate:if:!scim#1",
    ],
    with: [
      "authz:src/scim.ts:scimRoute:if:!scim#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/scim.ts:scimRoute:if:!scim#1",
    ],
    with: [
      "authz:src/scim.ts:authenticate:if:!scim#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/scim.ts:deleteGroup:if:!current#1",
    ],
    with: [
      "authz:src/scim.ts:deleteGroup:if:results[0]?.results?.length !== 1#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/desk-tickets.ts:mergeConfirm:if:!source#1",
    ],
    with: [
      "authz:src/desk-tickets.ts:mergeTicket:if:!ticket#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/desk-tickets.ts:mergeConfirm:if:!target#1",
    ],
    with: [
      "authz:src/desk-tickets.ts:mergeTicket:if:!ticket#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "authz:src/desk-tickets.ts:mergeConfirm:if:!currentTarget#1",
    ],
    with: [
      "authz:src/desk-tickets.ts:mergeTicket:if:!ticket#1",
    ],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "stop:local/access-ledger-export.mjs:schedule:condition:stopped#1",
    ],
    with: [
      { file: "local/access-ledger-export.mjs", from: "if (!stopped) schedule(ok ? interval : retryDelay);", to: "if (true) schedule(ok ? interval : retryDelay);" },
    ],
    tests: ["test/backup-guards-more.test.mjs"],
    reason: "同じ内容を確かめる別の守りが、同じ結果で止める",
  },
  {
    ids: [
      "stop:local/restore-access.mjs:verifyAppliedState:condition:fail('pending_table')#1",
    ],
    with: [
      "stop:local/restore-access.mjs:applyAccessApply:condition:restored.aux.pendingTablePresent#1",
    ],
    tests: ["test/restore-access-guards-verify.test.mjs"],
    reason: "最終の照合の直前にある applyAccessApply の確認が、同じ保留の印で先に止める",
  },
];
