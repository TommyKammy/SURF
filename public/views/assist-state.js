// Shared AI Operations state determination for Home and Observation results.
// `ready` describes whether each configured feature would run in All tickets,
// independent of the current mode and limited scopes.
import { getLanguage } from '../ui.js';

const copy = {
  ja: {
    mode: { normal: '全対象', shadow: '観測のみ', limited: '限定運用', paused: '停止', unset: '未設定', inactive: '動作なし' },
    stage: { paused: '停止', shadow: '観測のみ', limited: '限定運用', normal: '全対象' },
    status: { stopped: '自動停止中' },
    effect: {
      paused: 'AI は依頼者への返信・転送を行いません。担当者の操作を含め、外部AIへの送信もすべて止めています。',
      stopped: 'AI は依頼者への返信・転送を行いません。',
      shadow: 'AI は判定だけを記録し、依頼者への返信・転送は行いません。',
      shadowPolicyOnly: 'AI は判定だけを記録し、規程による自動返信は観測対象外ですが、全対象にすると規程返信が動作します。',
      unset: '自動返信・自動転送が設定されていないため、AI は依頼者への返信・転送を行いません。',
      inactive: 'AI は依頼者への返信・転送を行いません。',
      limited: 'AI は承認された範囲の新規チケットにだけ返信・転送します。',
      normal: 'AI は設定に従って新規チケットに自動で返信・転送します。',
    },
    reason: {
      scopeMismatch: '設定はありますが、現在の限定運用の承認範囲に一致しないため動作していません。ホームで観測のみに切り替え、一致事例を集めてから再承認してください。',
      notRunning: '設定はありますが、現在のモードでは動作していません。ホームでモードと設定を確認してください。',
    },
  },
  en: {
    mode: { normal: 'All tickets', shadow: 'Observe only', limited: 'Limited', paused: 'Paused', unset: 'Not configured', inactive: 'Not running' },
    stage: { paused: 'Paused', shadow: 'Observe only', limited: 'Limited', normal: 'All tickets' },
    status: { stopped: 'Automatically stopped' },
    effect: {
      paused: 'AI does not reply to or transfer tickets for requesters. All requests to external AI, including those started by staff, are also stopped.',
      stopped: 'AI does not reply to or transfer tickets for requesters.',
      shadow: 'AI records decisions only and does not reply to or transfer tickets for requesters.',
      shadowPolicyOnly: 'AI records decisions only, and policy-based automatic replies are not observed; they run in All tickets.',
      unset: 'Automatic replies and transfers are not configured, so AI does not reply to or transfer tickets for requesters.',
      inactive: 'AI does not reply to or transfer tickets for requesters.',
      limited: 'AI replies to or transfers only new tickets in the approved scopes.',
      normal: 'AI automatically replies to and transfers new tickets according to the saved settings.',
    },
    reason: {
      scopeMismatch: 'Settings exist, but they do not match the current limited approval scope, so nothing is running. Switch to Observe only on Home, collect matching cases, then approve again.',
      notRunning: 'Settings exist, but they are not running in the current mode. Check the mode and settings on Home.',
    },
  },
};

export function assistCopy() {
  return copy[getLanguage() === 'en' ? 'en' : 'ja'];
}

export function assistState(mode, monitor = {}) {
  const rawMode = mode?.mode === 'limited' ? 'limited' : (mode?.mode ?? 'normal');
  const ready = {
    reply: Boolean(mode?.ready?.reply),
    routing: Boolean(mode?.ready?.routing),
    policy: Boolean(mode?.ready?.policy),
  };
  const activeReply = (mode?.effectiveReply ?? 'off') !== 'off';
  const activeRouting = (mode?.effectiveRouting ?? 'off') !== 'off';
  const activePolicy = Boolean(mode?.policyAutoReply);
  const activeFeatures = activeReply || activeRouting || activePolicy;
  const needsApproval = Boolean(mode?.needsApproval || monitor?.needsApproval);
  const readyAny = ready.reply || ready.routing || ready.policy;
  const policyOnlyShadow = rawMode === 'shadow' && ready.policy && !ready.reply && !ready.routing;
  let stage;
  if (rawMode === 'paused') stage = 'paused';
  else if (needsApproval) stage = 'shadow';
  else if (!readyAny) stage = 'unset';
  else if (!activeFeatures && !policyOnlyShadow) stage = 'inactive';
  else if (rawMode === 'shadow') stage = 'shadow';
  else if (rawMode === 'limited') stage = 'limited';
  else stage = 'normal';
  const currentStage = ['paused', 'shadow', 'limited', 'normal'].includes(stage) ? stage : null;
  let status;
  if (stage === 'paused') status = 'paused';
  else if (needsApproval) status = 'stopped';
  else if (stage === 'unset' || stage === 'inactive') status = 'inactive';
  else if (stage === 'shadow') status = 'shadow';
  else status = 'active';
  let effect;
  if (stage === 'paused') effect = 'paused';
  else if (needsApproval) effect = 'stopped';
  else if (stage === 'unset') effect = 'unset';
  else if (stage === 'inactive') effect = 'inactive';
  else if (stage === 'shadow') effect = policyOnlyShadow ? 'shadowPolicyOnly' : 'shadow';
  else effect = stage;
  const reason = stage === 'inactive' ? (rawMode === 'limited' ? 'scopeMismatch' : 'notRunning') : null;
  return {
    rawMode, ready, activeReply, activeRouting, activePolicy, activeFeatures, needsApproval,
    readyAny, policyOnlyShadow, stage, currentStage, status, effect, reason,
  };
}
