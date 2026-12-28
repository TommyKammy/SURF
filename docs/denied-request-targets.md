# 拒否された要求で残す対象ID

`access_events.request_targets` に残す対象IDの一覧です。`field` は固定の対応表のキーだけで、`request_targets` は `[{"field":"targetId","id":"..."}]` の配列です。URLの先頭のIDは従来どおり `access_events.target_id` に残し、2つ目以降のUUIDは `field = "path"` として `request_targets` に残します。

種類が表名の項目は、その表に行が存在する時だけ残します。`uuid` はUUIDの形式なら存在しなくても残します。`departments_or_support_groups` は部署または担当グループのどちらかに存在する時だけ残します。値は文字列で、形式に合わない値・80文字を超える値はその値だけ捨てます。

## 操作と項目

| Method | Path | Target fields (source.field (kind)) |
| --- | --- | --- |
| POST | /api/v1/requests | body.itemId (catalog_items); body.onBehalfOf (users) |
| POST | /api/v1/requests/:id/route | body.approverId (users) |
| POST | /api/v1/tickets | body.onBehalfOf (users) |
| GET | /api/v1/automation/draflow | query.id (uuid) |
| POST | /api/v1/automation/draflow/:action | body.id (uuid) |
| GET | /api/v1/assets | query.groupId (support_groups); query.assigneeId (users) |
| GET | /api/v1/desk/article-drafts | query.articleId (uuid) |
| PATCH | /api/v1/tickets/:id | body.groupId (support_groups); body.assigneeId (users) |
| PATCH | /api/v1/tickets/:id/labels | body.labelIds (ticket_labels); body.addLabelIds (ticket_labels) |
| POST | /api/v1/tickets/:id/replies | body.articleId (uuid); body.templateId (uuid); body.assistId (uuid) |
| GET | /api/v1/tickets | query.groupId (support_groups); query.label (ticket_labels) |
| GET | /api/v1/tickets/views | query.groupId (support_groups) |
| GET | /api/v1/tickets/revision | query.groupId (support_groups); query.label (ticket_labels) |
| GET | /api/v1/tickets/:id/merge | query.targetId (uuid) |
| POST | /api/v1/tickets/:id/merge | body.targetId (uuid) |
| POST | /api/v1/tickets/:id/handover | body.groupId (support_groups); body.assigneeId (users) |
| POST | /api/v1/tickets/:id/related | body.ticketId (uuid) |
| DELETE | /api/v1/tickets/:id/related | body.ticketId (uuid); body.linkId (uuid) |
| POST | /api/v1/articles | body.policyLinks[].id (uuid) |
| PATCH | /api/v1/articles/:id | body.policyLinks[].id (uuid) |
| POST | /api/v1/users | body.department_id (departments); body.manager (users); body.manager_id (users); body.managerId (users); body.group_ids (support_groups); body.groupIds (support_groups) |
| PATCH | /api/v1/users/:id | body.department_id (departments); body.manager (users); body.manager_id (users); body.managerId (users); body.group_ids (support_groups); body.groupIds (support_groups); body.successor_id (users); body.successorId (users) |
| POST | /api/v1/groups | body.member_ids (users); body.memberIds (users); body.members (users) |
| PATCH | /api/v1/groups/:id | body.member_ids (users); body.memberIds (users); body.members (users); body.add_member_ids (users); body.remove_member_ids (users); body.successor_id (users); body.successorId (users) |
| POST | /api/v1/departments | body.parent (departments); body.parent_id (departments); body.parentId (departments); body.head (users); body.head_user_id (users); body.headId (users) |
| PATCH | /api/v1/departments/:id | body.parent (departments); body.parent_id (departments); body.parentId (departments); body.head (users); body.head_user_id (users); body.headId (users) |
| POST | /api/v1/assets | body.groupId (support_groups); body.assignedUserId (users); body.businessOwnerId (users) |
| PATCH | /api/v1/assets/:id | body.groupId (support_groups); body.assignedUserId (users); body.businessOwnerId (users) |
| POST | /api/v1/assets/:id/assign | body.userId (users) |
| POST | /api/v1/assets/:id/assignment | body.userId (users) |
| POST | /api/v1/assets/:id/tickets | body.ticketId (uuid) |
| POST | /api/v1/assets/:id/tickets/unlink | body.ticketId (uuid) |
| POST | /api/v1/assets/:id/unlink | body.ticketId (uuid) |
| POST | /api/v1/assets/:id/relations | body.targetId (uuid) |
| POST | /api/v1/assets/:id/relations/unlink | body.targetId (uuid) |
| GET | /api/v1/assets/renewals | query.groupId (support_groups) |
| GET | /api/v1/assets/suggest | query.ticketId (uuid) |
| POST | /api/v1/assets/import | body.defaultGroupId (support_groups) |
| POST | /api/v1/assets/import/preview | body.defaultGroupId (support_groups) |
| POST | /api/v1/asset-review/close | body.campaign (uuid) |
| POST | /api/v1/asset-review/check | body.campaign (uuid); body.asset (uuid) |
| GET | /api/v1/asset-review/export | query.campaign (uuid) |
| POST | /api/v1/asset-review/import | body.campaign (uuid) |
| POST | /api/v1/asset-review/propose | body.holder (users); body.group (support_groups) |
| POST | /api/v1/catalog-designer | body.itemId (catalog_items); body.item_id (catalog_items); body.fulfillmentGroupId (support_groups); body.fulfillment_group_id (support_groups); body.workflow.steps[].approver_id (users); body.workflow.steps[].group_id (support_groups) |
| PUT | /api/v1/catalog-designer/:itemId/draft | body.fulfillmentGroupId (support_groups); body.fulfillment_group_id (support_groups); body.workflow.steps[].approver_id (users); body.workflow.steps[].group_id (support_groups) |
| POST | /api/v1/catalog-designer/:itemId/preview | body.requesterId (users); body.requester_id (users) |
| POST | /api/v1/workflows | body.item (catalog_items); body.owner (users); body.group (support_groups) |
| PUT | /api/v1/fulfillment-templates/:itemId | body.tasks[].groupId (support_groups) |
| POST | /api/v1/external/request-drafts | body.itemId (catalog_items) |
| POST | /api/v1/request-drafts/:id/submit | body.reviewId (uuid) |
| POST | /api/v1/incident-proposals/:id/review | body.onBehalfOf (users) |
| POST | /api/v1/incident-proposals/:id/accept | body.reviewId (uuid) |
| POST | /api/v1/incident-proposals/:id/reject | body.reviewId (uuid) |
| POST | /api/v1/changes | body.ticketId (uuid); body.assetIds (uuid); body.ownerId (users); body.approverId (users); body.reviewerId (users) |
| PATCH | /api/v1/changes/:id | body.ticketId (uuid); body.assetIds (uuid); body.ownerId (users); body.approverId (users); body.reviewerId (users) |
| POST | /api/v1/changes/:id/decision | body.approvalId (uuid) |
| POST | /api/v1/changes/:id/schedule | body.approvalId (uuid); body.conflictIds (uuid) |
| POST | /api/v1/changes/:id/start | body.approvalId (uuid) |
| POST | /api/v1/changes/:id/result | body.approvalId (uuid) |
| GET | /api/v1/changes | query.ownerId (users); query.approverId (users); query.reviewerId (users); query.assetId (uuid); query.ticketId (uuid) |
| GET | /api/v1/changes/conflicts | query.assetIds (uuid); query.excludeId (uuid) |
| GET | /api/v1/changes/inbox | query.assignee (users) |
| PATCH | /api/v1/sla/settings | body.escalationGroupId (support_groups) |
| PATCH | /api/v1/sla/routes/:category | body.groupId (support_groups) |
| GET | /api/v1/sla/alerts | query.ticketId (uuid) |
| POST | /api/v1/absences | body.userId (users); body.standInId (users) |
| PUT | /api/v1/oncall/:groupId | body.memberIds (users) |
| POST | /api/v1/outages | body.groupId (support_groups); body.sourceTicketId (uuid) |
| PATCH | /api/v1/outages/:id | body.groupId (support_groups) |
| POST | /api/v1/outages/:id/tickets | body.ticketId (uuid) |
| POST | /api/v1/schedules | body.groupId (support_groups); body.assigneeId (users) |
| PATCH | /api/v1/schedules/:id | body.groupId (support_groups); body.assigneeId (users) |
| POST | /api/v1/licenses | body.groupId (support_groups) |
| PATCH | /api/v1/licenses/:id | body.groupId (support_groups) |
| POST | /api/v1/reply-templates | body.groupId (support_groups); body.articleId (uuid) |
| PATCH | /api/v1/reply-templates/:id | body.articleId (uuid) |
| GET | /api/v1/reply-templates/:id/insert | query.ticketId (uuid) |
| GET | /api/v1/deliveries | query.targetId (uuid) |
| GET | /api/v1/work-jobs | query.ticketId (uuid) |
| POST | /api/v1/inbox/read | body.targetId (uuid) |
| POST | /api/v1/approval-delegations | body.delegateId (users); body.delegate_id (users) |
| GET | /api/v1/approval-delegations | query.userId (users) |
| PUT | /api/v1/automation/draft | body.rules[].id (uuid); body.rules[].conditions.groupIds (support_groups); body.rules[].actions.groupId (support_groups); body.rules[].actions.assigneeId (users); body.rules[].actions.labelIds (ticket_labels) |
| POST | /api/v1/policies | body.previousId (uuid); body.scope (departments_or_support_groups); body.reviewer (users) |
| POST | /api/v1/policies/impact | body.id (uuid) |
| POST | /api/v1/policies/corrections | body.id (uuid) |
| POST | /api/v1/policies/reviews | body.id (uuid); body.assignee (users) |
| GET | /api/v1/policies/reviews | query.focus (uuid) |
| POST | /api/v1/governance/auditors | body.userId (users); body.user_id (users) |
| POST | /api/v1/governance/reviews | body.supervisorId (users); body.supervisor_id (users) |
| POST | /api/v1/governance/reviews/:id/snapshot | body.userIds (users); body.user_ids (users) |
| POST | /api/v1/governance/reviews/:id/decisions | body.subjectId (uuid); body.subject_id (uuid) |
| POST | /api/v1/governance/restore/verify | body.reportId (uuid); body.report_id (uuid) |
| GET | /api/v1/governance/external-returns | query.target (uuid) |
| GET | /api/v1/reports | query.groupId (support_groups); query.group_id (support_groups); query.assigneeId (users); query.assignee_id (users) |
| GET | /api/v1/audit | query.id (uuid) |
| POST | /api/v1/tickets/:id/assist | body.policyRunId (uuid) |
| POST | /api/v1/tickets/:id/assist/feedback | body.suggestionId (uuid) |
| POST | /api/v1/tickets/:id/assist/outcome | body.replyId (uuid) |
| POST | /api/v1/tickets/:id/assist/knowledge | body.replyId (uuid) |
| PUT | /api/v1/assist/reply-review | body.ticketId (uuid); body.replyId (uuid) |
| PUT | /api/v1/assist/reply-evaluation | body.replyId (uuid) |
| GET | /api/v1/reports/reply-effect | query.replyId (uuid) |
| GET | /api/v1/reports/reply-quality | query.focus (uuid) |
| PUT | /api/v1/assist/wrong-route | body.ticketId (uuid) |
| PUT | /api/v1/assist/scope | body.caseId (uuid) |
| PUT | /api/v1/assist/escalation | body.routes[].groupId (support_groups) |
| POST | /api/v1/assist/auto-reply-trial | body.articles[].id (uuid) |
| PUT | /api/v1/assist/auto-reply | body.articles[].id (uuid) |
| GET | /api/v1/assist/auto-reply | query.article (uuid) |
| POST | /api/v1/desk/article-drafts | body.articleId (uuid); body.sourceTicketId (uuid); body.policyLinks[].id (uuid) |
| PATCH | /api/v1/desk/article-drafts/:id | body.policyLinks[].id (uuid) |
| POST | /api/v1/desk/article-drafts/:id/submit | body.reviewerId (users) |
| GET | /api/v1/integrations/chat/threads | query.user (users) |
| POST | /api/v1/scim/v2/Groups | body.members[].value → members (uuid) |
| PATCH | /api/v1/scim/v2/Users/:id | body.manager.value → manager (uuid) |
| PATCH | /api/v1/scim/v2/Groups/:id | body.members[].value → members (uuid); body.Operations[].path → members (uuid); body.Operations[].value[].value → members (uuid) |

## サーバーが決める対象

利用者が送った本文やクエリから集める対象とは別に、サーバーが決めた対象を `request_targets` に足します。

- `delegatedFrom`（利用者ID）：承認の判断を断った時、操作した人に任せた人（代理元）が分かる場合に `{"field":"delegatedFrom","id":"<利用者ID>"}` として残します。利用者表にそのIDがある時だけ残し、同じ `field` と `id` は1件にまとめます。要求の本文やクエリに `delegatedFrom` を入れても、この対象としては集めません。

## 残さない項目と理由

- メールアドレス（`email`、`from`）：利用者をメールで指定する操作（例: `POST /api/v1/licenses/:id/seats` の `email`）は、メールアドレス自体を対象IDとして残せません。利用者IDではありません。
- 資産番号（`assetTag`）、`serialNumber`：資産の業務キーですが、`assets.id` のUUIDではありません。
- `externalRef`、`externalId`、`external_id`、`messageId`、`inReplyTo`、`threadId`、`mail`、`token`、`nonce`、`assertion`：外部システムやメッセージ、認証用の識別子で、SURFの対象IDではありません。
- `version`、`revision`、`seq`、`ordinal`、`approvalId` 以外の承認番号、`sha256`、`bodySha256`、`snapshotHash`、`sha`、ハッシュ類：版・ハッシュ・状態の比較用で、対象IDではありません。
- 件名・詳細・本文・理由・コメント・氏名・部署名・メモ・検索語 `q` などの自由な文字列、および `email` をメール保管に使う値：対象IDではありません。
- `answers`、`payload`、`definition`、`mapping`、`fields`、`users`（外部同期の一覧）、`items`（外部AIの送信項目）、`preferences`、`equipment`、`newLabels`、`canvas`：利用者が決めるキーを持つ、または固定の非ID項目だけを持つ入れ物です。その中にある同名のID風キーは拾いません。
- `csv` の中の行（資産取込）や `mapping` の列対応：CSVの行値は本文の対象IDとして残しません。取込の `defaultGroupId` は残します。
- `POST /api/v1/asset-review/decide` の `id` は行番号の数値で、文字列IDではないため残しません。
- 添付の実ファイル、チャットの署名付きイベント本文（読み取った生の本文）、規程原本の `bytes`：既存の読み取り経路を変えず、再読込もしません。チャット連携が内部で作る `Request` はサーバー側で作ったイベント処理用の本文で、外側の拒否監査に渡されません。外側の拒否では、既に消費された署名付き本文を読み直さず対象IDも取り出しません。
- `client`（外部クライアント設定ID）、`operationKey`、`eventKey`、`code`（規程番号・OIDCコード）、`filename`、`path`（分類パス）など：対象の表のIDではありません。

## 補足

- クエリの `assetIds` と `label` はカンマ区切りの値に分けて確認します。検索語 `q` は残しません。
- SCIMの本文は `members[].value`、`manager.value`、PatchOpの `value` 内の `value`、および `members[value eq "<UUID>"]` 形式のパスだけをUUIDとして拾います。`userName`、`externalId`、メールなどは残しません。
- SCIM認証失敗と外部クライアント認証失敗（`scim.auth` と `external` の認証エラー行）は、従来どおりUUIDだけを残し、表の存在確認はしません。認証失敗の記録は60秒以内に最大11件（10件の認証失敗と最初の上限到達1件）で、それ以降は429のまま追記しません。
- 本文をまだ読んでいない拒否では、`application/json`（SCIMは `application/scim+json` も）の本文だけを、ログイン済みは8 MiB、未ログイン・認証失敗時は48 KiBまで、全体で約2秒以内に読みます。時間切れや上限超過では本文を読まずに対象なしとして処理し、読取をキャンセルします。
- 1件の拒否に残す対象は2,000件までです。通常の操作で受け付ける本文の上限（48 KiB）では、この数に届きません。対象を書き込めない時は、対象なしで拒否の記録だけを残します。
- 移行前の `access_events` 行の `request_targets` はNULLのままです。
