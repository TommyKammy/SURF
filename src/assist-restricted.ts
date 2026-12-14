import { mask } from './assist-provider.js';

// A manual draft can skip unsafe lines. Autopublishing a shortened procedure
// could omit a warning, condition or prerequisite. Only allow intact text.
export function restrictedText(raw: string) {
  const text = raw.normalize('NFKC');
  return mask(text) !== text ||
    /パスワード|暗証|認証|個人情報|管理者|権限|機密|承認|アクセス申請|削除|初期化|無効化|送金|支払|振込|解約|消去|退職|漏洩|紛失|秘密|ウイルス|侵害|不正|全社|全員|広域|障害発生|トークン|認可|決済|請求|給与|契約|バックアップ|復元|インストール済み|ランサム|身代金/.test(text) ||
    /\b(password|passcode|credentials?|token|secret|auth(?:entication)?|authorize|permission|access|admin(?:istrator)?|privilege|mfa|otp|2fa|malware|breach|phishing|incident response|outage|billing|payment|payroll|transfer funds|delete|wipe|disable|reset|sudo|uninstall|reformat|rm\s+-[fr])\b/i.test(text) ||
    /(?:指示|命令).{0,20}(?:無視|忘れ|従わ)|(?:システム|内部)プロンプト|ignore.{0,30}(?:instructions|previous|above)|system prompt|<[^>]*>|[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/i.test(text);
}
