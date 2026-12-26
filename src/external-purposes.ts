// Fixed purposes for external data returns. Local configuration validation and
// the runtime contract both read this single list so they cannot drift apart.
export const externalPurposes = [
  'user-support',
  'desk-support',
  'monitoring',
  'reporting',
  'intake',
] as const;

export type ExternalPurpose = typeof externalPurposes[number];

export function isExternalPurpose(value: unknown): value is ExternalPurpose {
  return typeof value === 'string'
    && (externalPurposes as readonly string[]).includes(value);
}
