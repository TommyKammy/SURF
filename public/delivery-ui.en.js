// English labels for the lazy-loaded delivery/work-job UI. Keeping this
// dictionary beside the module avoids coupling stage 3 to changes in the
// shared locale file. It is imported only when English is selected.
export default {
  '処理できませんでした': 'Request failed',

  // Notification kinds returned by the API.
  '公開返信': 'Public replies',
  '状態変更・割当': 'Status changes & assignment',
  '承認依頼・判断': 'Approval requests & decisions',
  '支援提案': 'Support proposals',
  '作業実行結果': 'Work results',
  'SLAアラート': 'SLA alerts',

  // Notification preferences.
  '通知設定を読み込んでいます…': 'Loading notification settings…',
  '通知設定': 'Notification settings',
  '通知の種類ごとに、ローカル模擬のメール・Slack・Teams を受け取るかを選べます。外部送信は行いません。': 'Choose whether to receive local mock email, Slack and Teams messages for each notification type. Nothing is sent externally.',
  '通知の種類': 'Notification type',
  'メール': 'Email',
  '受け取る': 'Receive',
  '通知設定を保存': 'Save notification settings',
  '模擬宛先': 'Mock destinations',

  // Delivery history.
  '担当部門のご案内': 'Department contact',
  '満足度の低評価通知': 'Low satisfaction alerts',
  '1〜2点の回答を直近10件まで表示します。コメントはチケットで確認できます。': 'Up to 10 recent ratings of 1 or 2. Open a ticket to read the comment.',
  '配送履歴を読み込んでいます…': 'Loading delivery history…',
  '通知・作業キュー': 'Notifications & work queue',
  '状態': 'Status',
  'すべて': 'All',
  '再読み込み': 'Reload',
  'キューを処理': 'Process queue',
  '失敗した配送は対象のチケット・申請へ戻り、内容を確認して再配信できます。メール・Slack・Teams は localhost の模擬配送のみです。': 'Failed deliveries can be traced back to the target ticket or request, reviewed and retried. Email, Slack and Teams are mock deliveries on localhost only.',
  '種類・宛先': 'Type & recipient',
  '対象': 'Target',
  '試行': 'Attempts',
  '日時': 'Date/time',
  '操作': 'Actions',
  '再配信': 'Retry delivery',
  '該当する配送はありません。': 'No matching deliveries.',
  '監査ログを確認 ↗': 'View audit log ↗',

  // Support proposals and work jobs.
  '支援提案と作業を読み込んでいます…': 'Loading support proposals and work jobs…',
  '固定提案を人が採用／見送りし、採用時だけ本人以外の有資格判断を経てローカル模擬実行します。': 'People adopt or skip fixed proposals. Only adopted proposals go through an eligible approver other than the requester, then run as a local simulation.',
  '提案はありません。': 'No proposals.',
  '作業実行': 'Work jobs',
  '作業は別の有資格担当の承認後にだけ実行されます。再送・再起動しても結果は1件に保たれます。': 'Work runs only after another eligible assignee approves it. Retries and restarts keep exactly one result.',
  '作業の種類': 'Work type',
  'アカウント発行（ローカル模擬）': 'Account provisioning (local simulation)',
  '端末準備（ローカル模擬）': 'Device preparation (local simulation)',
  '権限付与（ローカル模擬）': 'Access grant (local simulation)',
  '通知確認（ローカル模擬）': 'Notification check (local simulation)',
  '作業内容': 'Work description',
  '例: アカウント発行条件を確認': 'e.g. Confirm account provisioning requirements',
  '初回だけ失敗を模擬': 'Simulate a failure on the first attempt only',
  '承認依頼を作成': 'Create approval request',
  '作業はありません。': 'No work jobs.',

  // Proposal card.
  '支援提案:': 'Support proposal:',
  '採用後の承認者': 'Approver after adoption',
  '未判断': 'Not decided',
  '実行者': 'Executed by',
  '未実行': 'Not run',
  '外部実行なし': 'No external execution',
  '模擬結果': 'Simulated result',
  '実行監査': 'Execution audit',
  '元チケット': 'Source ticket',
  '監査イベント': 'Audit event',
  '採用': 'Adopt',
  '見送り': 'Skip',
  '別担当として承認': 'Approve as another assignee',
  '模擬実行': 'Run simulation',

  // Work job card.
  '承認済み作業': 'Approved work',
  '作成': 'Created by',
  '承認': 'Approved by',
  '未承認': 'Not approved',
  '結果': 'Result',
  '元チケットを開く ↗': 'Open source ticket ↗',
  '監査を確認 ↗': 'View audit ↗',
  '却下': 'Reject',
  '再処理': 'Retry processing',
};
