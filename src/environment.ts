import type { Env } from './identity.js';

type EnvironmentBindings = Pick<
  Env,
  'SURF_ENVIRONMENT' | 'SURF_COMPANY' | 'SURF_MONITOR_DEMO' | 'SURF_DIALOG_COMPARISON'
>;

// Only an exact "development" enables development for the Worker. Every other
// value, including unset or invalid input, is checked as production.
export function developmentSettings(env: EnvironmentBindings): string[] {
  if (env.SURF_ENVIRONMENT === 'development') return [];
  const settings: string[] = [];
  const isHttps = (value: unknown) => {
    if (typeof value !== 'string') return false;
    try {
      return new URL(value).protocol === 'https:';
    } catch {
      return false;
    }
  };
  const companyText = env.SURF_COMPANY;
  if (!companyText) {
    // Without a company, development login is always available.
    settings.push('SURF_COMPANY_ID の指定なし');
  } else {
    let parsed: unknown;
    try {
      parsed = JSON.parse(companyText);
    } catch {
      settings.push('SURF_COMPANY');
      parsed = undefined;
    }
    if (parsed !== undefined) {
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        settings.push('SURF_COMPANY');
      } else {
        const company = parsed as Record<string, unknown>;
        if (company.mode !== 'locked') settings.push('mode');
        if (company.channelDemo === true) settings.push('channelDemo');
        if (company.contractorDemo === true) settings.push('contractorDemo');
        if (company.oidc !== undefined) {
          const oidc = company.oidc;
          if (!oidc || typeof oidc !== 'object' || Array.isArray(oidc) ||
              !isHttps((oidc as Record<string, unknown>).issuer)) settings.push('oidc.issuer');
        }
        if (company.oktaProvisioning !== undefined) {
          const okta = company.oktaProvisioning;
          if (!okta || typeof okta !== 'object' || Array.isArray(okta) ||
              !isHttps((okta as Record<string, unknown>).baseUrl)) {
            settings.push('oktaProvisioning.baseUrl');
          }
        }
      }
    }
  }
  if (env.SURF_MONITOR_DEMO) settings.push('SURF_MONITOR_DEMO');
  if (env.SURF_DIALOG_COMPARISON) settings.push('SURF_DIALOG_COMPARISON');
  return settings;
}
