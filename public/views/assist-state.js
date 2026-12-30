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
      paused: '自動返信・自動転送は停止中です。担当者が頼んだ外部AIの送信も止めています。',
      stopped: '自動返信・自動転送は止まっています。',
      shadow: '観測のみのため、依頼者への返信・転送は行いません。',
      shadowPolicyOnly: '観測のみのため、依頼者への返信・転送は行いません。規程による自動返信は全対象にすると動作します。',
      unset: '自動返信・自動転送が設定されていないため、依頼者への返信・転送は行いません。',
      inactive: '依頼者への返信・転送は行いません。',
      limited: '承認された範囲の新規チケットにだけ、ローカル判定で返信・転送します。',
      normal: 'ローカル判定で、設定に従って新規チケットに返信・転送します。',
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
      paused: 'Automatic replies and transfers are paused. External AI requests started by staff are also stopped.',
      stopped: 'Automatic replies and transfers are stopped.',
      shadow: 'Observe only records decisions and does not reply to or transfer tickets for requesters.',
      shadowPolicyOnly: 'Observe only records decisions and does not reply to or transfer tickets for requesters. Policy-based automatic replies run in All tickets.',
      unset: 'Automatic replies and transfers are not configured, so nothing replies to or transfers tickets for requesters.',
      inactive: 'Nothing replies to or transfers tickets for requesters.',
      limited: 'Local rules reply to or transfer only new tickets in the approved scopes.',
      normal: 'Local rules reply to and transfer new tickets according to the saved settings.',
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
