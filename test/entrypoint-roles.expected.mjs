// Expected HTTP status codes for every HTTP entrypoint and every role.
//
// People (all synthetic local users):
// - none: no sign-in.
// - owner: the requester who owns the target ticket/request/personal data.
// - other: another requester, not the owner.
// - agent: a staff member of the target's assigned group (helpdesk).
// - outsider: a staff member of another group (platform).
// - approver: an approver-only user (manager) restricted to request approval.
// - admin: an administrator.
// - auditor: a staff user with no support group and an active read-only auditor grant.
//
// Values are decided by hand from docs/entrypoints.md and the permission
// checks in the source, never from observed responses or generated from the
// entrypoint list. A 404 hides a target; a 403 refuses an operation the actor
// cannot perform. `scope: true` marks a partial list whose response must not
// include other people's target IDs. `UNPROVEN` marks a successful role whose
// 2xx/3xx path needs a multi-step workflow fixture that this shared world does
// not build; UNPROVEN_REASONS gives the concrete missing prerequisite.

const PUBLIC_200 = Object.freeze({
  none: 200, owner: 200, other: 200, agent: 200, outsider: 200, approver: 200, admin: 200, auditor: 200,
});
const PUBLIC_302 = Object.freeze({
  none: 302, owner: 302, other: 302, agent: 302, outsider: 302, approver: 302, admin: 302, auditor: 302,
});
const PUBLIC_303 = Object.freeze({
  none: 303, owner: 303, other: 303, agent: 303, outsider: 303, approver: 303, admin: 303, auditor: 303,
});
const PUBLIC_404 = Object.freeze({
  none: 404, owner: 404, other: 404, agent: 404, outsider: 404, approver: 404, admin: 404, auditor: 404,
});
const PUBLIC_401 = Object.freeze({
  none: 401, owner: 401, other: 401, agent: 401, outsider: 401, approver: 401, admin: 401, auditor: 401,
});
const KEY_DENIED = Object.freeze({
  none: 401, owner: 401, other: 401, agent: 401, outsider: 401, approver: 401, admin: 401, auditor: 401,
});
const UNPROVEN = 'UNPROVEN';

const ADMIN_200 = Object.freeze({
  none: 401, owner: 403, other: 403, agent: 403, outsider: 403, approver: 403, admin: 200, auditor: 403,
});
const ADMIN_201 = Object.freeze({
  none: 401, owner: 403, other: 403, agent: 403, outsider: 403, approver: 403, admin: 201, auditor: 403,
});
const ADMIN_202 = Object.freeze({
  none: 401, owner: 403, other: 403, agent: 403, outsider: 403, approver: 403, admin: 202, auditor: 403,
});
const ADMIN_204 = Object.freeze({
  none: 401, owner: 403, other: 403, agent: 403, outsider: 403, approver: 403, admin: 204, auditor: 403,
});
const ADMIN_AUDITOR_200 = Object.freeze({
  none: 401, owner: 403, other: 403, agent: 403, outsider: 403, approver: 403, admin: 200, auditor: 200,
});

const LOGIN_READ_200 = Object.freeze({
  none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
});
const LOGIN_READ_APPROVER_200 = Object.freeze({
  none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 200, admin: 200, auditor: 200,
});
const LOGIN_WRITE_200 = Object.freeze({
  none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 403,
});
const LOGIN_WRITE_201 = Object.freeze({
  none: 401, owner: 201, other: 201, agent: 201, outsider: 201, approver: 403, admin: 201, auditor: 403,
});
const LOGIN_READ_200_SCOPE = Object.freeze({
  none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
  scope: true,
});

const TICKET_READ_200 = Object.freeze({
  none: 401, owner: 200, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 404,
});
const TICKET_LIST_200 = Object.freeze({
  none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
  scope: true,
});
const STAFF_READ_200 = Object.freeze({
  none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 403,
});
const STAFF_READ_AUDITOR_200 = Object.freeze({
  none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
});
const STAFF_WRITE_200 = Object.freeze({
  none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 403,
});
const STAFF_WRITE_201 = Object.freeze({
  none: 401, owner: 403, other: 403, agent: 201, outsider: 201, approver: 403, admin: 201, auditor: 403,
});
const HELPDESK_STAFF_READ_200 = Object.freeze({
  none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403,
});
const HELPDESK_STAFF_WRITE_200 = Object.freeze({
  none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403,
});
const HELPDESK_STAFF_WRITE_201 = Object.freeze({
  none: 401, owner: 403, other: 403, agent: 201, outsider: 404, approver: 403, admin: 201, auditor: 403,
});
const AUDITOR_READ_200 = Object.freeze({
  none: 401, owner: 403, other: 403, agent: 403, outsider: 403, approver: 403, admin: 200, auditor: 200,
});

export const PEOPLE = Object.freeze([
  'none', 'owner', 'other', 'agent', 'outsider', 'approver', 'admin', 'auditor',
]);

// Concrete reasons why some allowed roles cannot be driven to 2xx/3xx with
// the shared fixture world. These roles must still avoid 401/403/404 when the
// request input itself is valid.
// These operations read the target, the permission and the version in one
// query. When nothing matches they answer 409 without saying which one failed,
// so a hidden target and a missing target must look the same.
export const HIDDEN_AS_CONFLICT = Object.freeze([
  'POST /api/v1/policies/corrections',
  'POST /api/v1/tickets/{uuid}/assist/policy-question',
  'POST /api/v1/tickets/{uuid}/assist/feedback',
  'POST /api/v1/tickets/{uuid}/handover',
  'POST /api/v1/tickets/{uuid}/related',
]);

export const UNPROVEN_REASONS = Object.freeze({
  'POST /api/v1/policies/impact': 'Requires an approved clause that conflicts with a published article and an admin/agent impact draft; building a conflicting policy/article pair needs a dedicated multi-step fixture beyond the shared world.',
  'POST /api/v1/policies/corrections': 'Requires an answered assist_reply_jobs row with a public surf-assist reply and a matching policy snapshot token generated from the pending list.',
  'GET /api/v1/reports/reply-effect': 'Requires an answered automatic reply case in assist_reply_queue with a live reply policy and publication snapshot; the shared fixture has no such queue row, so a valid replyId still returns 400.',
  'PUT /api/v1/assist/reply-evaluation': 'Requires an assist_reply_queue case plus the preview hash from its GET comparison; the shared world has no answered automatic reply case.',
  'PUT /api/v1/assist/reply-review': 'Requires an assist_reply_queue row created by the automatic reply pipeline and its current reply count/stage; the shared world has no such queue row.',
  'PUT /api/v1/assist/review-stop': 'Requires an assist_watch_stops row generated by limited-mode monitoring after a threshold breach, which the shared normal-mode world does not create.',
  'PUT /api/v1/assist/wrong-route': 'Requires an assist_watch_recent_cases transfer row generated by a scoped automatic escalation, which the shared world does not create.',
  'PUT /api/v1/assist/scope': 'Requires a limited-mode assist_modes generation with scopes and a matching shadow decision; the shared world stays in normal mode with null scopes.',
  'POST /api/v1/tickets/{uuid}/assist/knowledge': 'Requires a resolved or closed ticket with a staff public reply, an assist run with knowledge consent and the preview digest computed by the knowledge candidate view.',
  'POST /api/v1/tickets/{uuid}/assist/outcome': 'Requires an answered automatic reply job with matching reply id and follow-up eligibility; the shared fixture has no answered automatic reply job.',
  'POST /api/v1/tickets/{uuid}/assist/dialog': 'Requires an active asking assist_dialogs row and pending dialogue-enabled assist_reply_jobs row at the latest reply policy.',
  'POST /api/v1/tickets/{uuid}/assist': 'Requires an assigned/ready local assist run or portal intake state that can materialize a suggestion; the shared helpdesk ticket is not in that workflow state.',
});

export const EXPECTED = Object.freeze({
  // No authentication.
  'GET /': PUBLIC_200,
  'HEAD /': PUBLIC_200,
  'GET /{staticFile}': PUBLIC_200,
  'HEAD /{staticFile}': PUBLIC_200,
  'GET /policy-ocr/{rest}': PUBLIC_404,
  'HEAD /policy-ocr/{rest}': PUBLIC_404,
  'GET /company/{company}': PUBLIC_303,
  'GET /api/v1/health': PUBLIC_200,

  // Development login before a session exists.
  'POST /api/v1/local/login': PUBLIC_200,
  'GET /api/v1/local/accounts': PUBLIC_200,

  // OIDC login before a session exists.
  'GET /api/v1/auth/sso/status': PUBLIC_200,
  'GET /api/v1/auth/sso/start': PUBLIC_302,
  'GET /api/v1/auth/sso/callback': PUBLIC_401,

  // Signed Slack / Teams mock events.
  'POST /api/v1/integrations/{chatSource}/events': KEY_DENIED,

  // Mock identity provider integration.
  'POST /api/v1/integrations/idp/exchange': KEY_DENIED,
  'GET /api/v1/integrations/idp/session': KEY_DENIED,
  'POST /api/v1/integrations/idp/revoke': KEY_DENIED,

  // SCIM 2.0.
  'GET /api/v1/scim/v2/ServiceProviderConfig': KEY_DENIED,
  'GET /api/v1/scim/v2/ResourceTypes': KEY_DENIED,
  'GET /api/v1/scim/v2/ResourceTypes/{scimRest}': KEY_DENIED,
  'GET /api/v1/scim/v2/Schemas': KEY_DENIED,
  'GET /api/v1/scim/v2/Schemas/{scimRest}': KEY_DENIED,
  'GET /api/v1/scim/v2/Users': KEY_DENIED,
  'POST /api/v1/scim/v2/Users': KEY_DENIED,
  'GET /api/v1/scim/v2/Users/{scim}': KEY_DENIED,
  'PUT /api/v1/scim/v2/Users/{scim}': KEY_DENIED,
  'PATCH /api/v1/scim/v2/Users/{scim}': KEY_DENIED,
  'DELETE /api/v1/scim/v2/Users/{scim}': KEY_DENIED,
  'GET /api/v1/scim/v2/Groups': KEY_DENIED,
  'POST /api/v1/scim/v2/Groups': KEY_DENIED,
  'GET /api/v1/scim/v2/Groups/{scim}': KEY_DENIED,
  'PUT /api/v1/scim/v2/Groups/{scim}': KEY_DENIED,
  'PATCH /api/v1/scim/v2/Groups/{scim}': KEY_DENIED,
  'DELETE /api/v1/scim/v2/Groups/{scim}': KEY_DENIED,

  // Scheduled work with a dedicated company key.
  'POST /api/v1/scheduled/sla-alerts': KEY_DENIED,
  'POST /api/v1/scheduled/automation': KEY_DENIED,
  'POST /api/v1/scheduled/draflow': KEY_DENIED,
  'POST /api/v1/scheduled/schedules': KEY_DENIED,
  'POST /api/v1/scheduled/absences': KEY_DENIED,
  'POST /api/v1/scheduled/monthly-report': KEY_DENIED,
  'POST /api/v1/scheduled/deliveries': KEY_DENIED,
  'POST /api/v1/scheduled/retention': KEY_DENIED,

  // Monitoring status with a dedicated company key.
  'GET /api/v1/monitoring/status': KEY_DENIED,

  // Outbound summary API key.
  'GET /api/v1/external/summary': KEY_DENIED,

  // External clients.
  'GET /api/v1/external/incidents': KEY_DENIED,
  'GET /api/v1/external/incidents/{uuid}': KEY_DENIED,
  'GET /api/v1/external/requests': KEY_DENIED,
  'GET /api/v1/external/requests/{uuid}': KEY_DENIED,
  'POST /api/v1/external/incident-proposals': KEY_DENIED,
  'GET /api/v1/external/incident-proposals': KEY_DENIED,
  'GET /api/v1/external/incident-proposals/{uuid}': KEY_DENIED,
  'GET /api/v1/external/catalog-items/{item}': KEY_DENIED,
  'POST /api/v1/external/request-drafts': KEY_DENIED,
  'GET /api/v1/external/request-drafts': KEY_DENIED,
  'GET /api/v1/external/request-drafts/{uuid}': KEY_DENIED,

  // Screen session.
  'POST /api/v1/local/logout': Object.freeze({
    none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 200, admin: 200, auditor: 200,
  }),
  'POST /api/v1/auth/sso/logout': Object.freeze({
    none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 200, admin: 200, auditor: 200,
  }),
  'POST /api/v1/case-viewers': Object.freeze({
    none: 401, owner: 200, other: 403, agent: 403, outsider: 403, approver: 403, admin: 403, auditor: 403,
  }),
  'GET /api/v1/request-drafts': Object.freeze({
    none: 401, owner: 200, other: 200, agent: 403, outsider: 403, approver: 403, admin: 403, auditor: 403,
    scope: true,
  }),
  'GET /api/v1/request-drafts/{uuid}': Object.freeze({
    none: 401, owner: 200, other: 404, agent: 403, outsider: 403, approver: 403, admin: 403, auditor: 403,
  }),
  'POST /api/v1/request-drafts/{uuid}/discard': Object.freeze({
    none: 401, owner: 200, other: 404, agent: 403, outsider: 403, approver: 403, admin: 403, auditor: 403,
  }),
  'POST /api/v1/request-drafts/{uuid}/review': Object.freeze({
    none: 401, owner: 200, other: 404, agent: 403, outsider: 403, approver: 403, admin: 403, auditor: 403,
  }),
  'POST /api/v1/request-drafts/{uuid}/submit': Object.freeze({
    none: 401, owner: 201, other: 404, agent: 403, outsider: 403, approver: 403, admin: 403, auditor: 403,
  }),
  'GET /api/v1/incident-proposals': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
    scope: true,
  }),
  'GET /api/v1/incident-proposals/{uuid}': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 404,
  }),
  'POST /api/v1/incident-proposals/{uuid}/review': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403,
  }),
  'POST /api/v1/incident-proposals/{uuid}/accept': Object.freeze({ none: 401, owner: 403, other: 403, agent: 201, outsider: 404, approver: 403, admin: 201, auditor: 403 }),
  'POST /api/v1/incident-proposals/{uuid}/reject': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403,
  }),
  'GET /api/v1/asset-review': ADMIN_200,
  'GET /api/v1/asset-review/mine': Object.freeze({
    none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
    scope: true,
  }),
  'GET /api/v1/asset-review/export': ADMIN_200,
  'POST /api/v1/asset-review/check': Object.freeze({ none: 401, owner: 200, other: 403, agent: 403, outsider: 403, approver: 403, admin: 200, auditor: 403 }),
  'POST /api/v1/asset-review/open': ADMIN_200,
  'POST /api/v1/asset-review/close': ADMIN_200,
  'POST /api/v1/asset-review/import': ADMIN_200,
  'POST /api/v1/asset-review/propose': ADMIN_200,
  'POST /api/v1/asset-review/decide': ADMIN_200,
  'POST /api/v1/asset-review/collect': ADMIN_200,
  'POST /api/v1/directory-sync/entra': ADMIN_200,
  'GET /api/v1/policies': Object.freeze({
    none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 403,
  }),
  'POST /api/v1/policies': ADMIN_200,
  'GET /api/v1/policies/options': ADMIN_200,
  'GET /api/v1/policies/search': Object.freeze({
    none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 403,
  }),
  'GET /api/v1/policies/impact': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 403,
  }),
  'POST /api/v1/policies/impact': Object.freeze({ none: 401, owner: 403, other: 403, agent: UNPROVEN, outsider: UNPROVEN, approver: 403, admin: UNPROVEN, auditor: 403 }),
  'GET /api/v1/policies/corrections': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 403,
    scope: true,
  }),
  'POST /api/v1/policies/corrections': Object.freeze({ none: 401, owner: 403, other: 403, agent: UNPROVEN, outsider: 409, approver: 403, admin: UNPROVEN, auditor: 403 }),
  'GET /api/v1/policies/reviews': STAFF_READ_200,
  'POST /api/v1/policies/reviews': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 403 }),
  'GET /api/v1/policies/links': STAFF_READ_200,
  'POST /api/v1/policies/{uuid}/auto-reply': ADMIN_200,
  'GET /api/v1/policies/{uuid}/clauses/{clause}': Object.freeze({
    none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 403,
  }),
  'GET /api/v1/policies/{uuid}': Object.freeze({
    none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 403,
  }),
  'GET /api/v1/policies/{uuid}/original': Object.freeze({
    none: 401, owner: 404, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403,
  }),
  'POST /api/v1/policies/{uuid}/decision': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403 }),
  'GET /api/v1/reports/gaps': STAFF_READ_200,
  'GET /api/v1/reports/reply-effect': Object.freeze({ none: 401, owner: 403, other: 403, agent: 403, outsider: 403, approver: 403, admin: UNPROVEN, auditor: 403 }),
  'GET /api/v1/reports/reply-quality': ADMIN_200,
  'GET /api/v1/reports/monitor': ADMIN_200,
  'GET /api/v1/reports/improvement': ADMIN_200,
  'GET /api/v1/reports/shadow': ADMIN_200,
  'GET /api/v1/reports/assist-quality': ADMIN_200,
  'GET /api/v1/reports/assist': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
  }),
  'PUT /api/v1/assist/reply-evaluation': Object.freeze({ none: 401, owner: 403, other: 403, agent: 403, outsider: 403, approver: 403, admin: UNPROVEN, auditor: 403 }),
  'PUT /api/v1/assist/reply-review': Object.freeze({ none: 401, owner: 403, other: 403, agent: 403, outsider: 403, approver: 403, admin: UNPROVEN, auditor: 403 }),
  'PUT /api/v1/assist/review-stop': Object.freeze({ none: 401, owner: 403, other: 403, agent: 403, outsider: 403, approver: 403, admin: UNPROVEN, auditor: 403 }),
  'PUT /api/v1/assist/wrong-route': Object.freeze({ none: 401, owner: 403, other: 403, agent: 403, outsider: 403, approver: 403, admin: UNPROVEN, auditor: 403 }),
  'PUT /api/v1/assist/scope': Object.freeze({ none: 401, owner: 403, other: 403, agent: 403, outsider: 403, approver: 403, admin: UNPROVEN, auditor: 403 }),
  'GET /api/v1/assist/mode': ADMIN_200,
  'PUT /api/v1/assist/mode': ADMIN_200,
  'GET /api/v1/assist/providers': LOGIN_READ_200,
  'GET /api/v1/assist/external': ADMIN_200,
  'PUT /api/v1/assist/external': ADMIN_200,
  'POST /api/v1/assist/auto-reply-trial': ADMIN_200,
  'GET /api/v1/assist/auto-reply': ADMIN_200,
  'PUT /api/v1/assist/auto-reply': ADMIN_200,
  'GET /api/v1/assist/escalation': ADMIN_200,
  'PUT /api/v1/assist/escalation': ADMIN_200,
  'GET /api/v1/tickets/{anyId}/copilot': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403,
  }),
  'POST /api/v1/tickets/{uuid}/assist/policy-question': Object.freeze({ none: 401, owner: 200, other: 409, agent: 403, outsider: 403, approver: 403, admin: 403, auditor: 403 }),
  'GET /api/v1/tickets/{uuid}/assist/knowledge': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 404,
  }),
  'POST /api/v1/tickets/{uuid}/assist/knowledge': Object.freeze({ none: 401, owner: 403, other: 403, agent: UNPROVEN, outsider: 404, approver: 403, admin: UNPROVEN, auditor: 403 }),
  'POST /api/v1/tickets/{uuid}/assist/outcome': Object.freeze({ none: 401, owner: UNPROVEN, other: 404, agent: 403, outsider: 403, approver: 403, admin: 403, auditor: 403 }),
  'POST /api/v1/tickets/{uuid}/assist/dialog': Object.freeze({ none: 401, owner: UNPROVEN, other: 404, agent: 403, outsider: 403, approver: 403, admin: 403, auditor: 403 }),
  'GET /api/v1/tickets/{uuid}/assist': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 404,
  }),
  'POST /api/v1/tickets/{uuid}/assist': Object.freeze({ none: 401, owner: 403, other: 403, agent: UNPROVEN, outsider: 404, approver: 403, admin: UNPROVEN, auditor: 403 }),
  'POST /api/v1/tickets/{uuid}/assist/accept': Object.freeze({ none: 401, owner: 403, other: 403, agent: 404, outsider: 200, approver: 403, admin: 403, auditor: 403 }),
  'POST /api/v1/tickets/{uuid}/assist/feedback': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 409, approver: 403, admin: 200, auditor: 403 }),
  'GET /api/v1/me': LOGIN_READ_APPROVER_200,
  'PATCH /api/v1/me': LOGIN_WRITE_200,
  'PATCH /api/v1/me/profile': LOGIN_WRITE_200,
  'PATCH /api/v1/me/language': LOGIN_WRITE_200,
  'GET /api/v1/incident-options': LOGIN_READ_200,
  'GET /api/v1/assignment-options': Object.freeze({
    none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
    scope: true,
  }),
  'GET /api/v1/reports': Object.freeze({
    none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
    scope: true,
  }),
  'GET /api/v1/home': LOGIN_READ_200_SCOPE,
  'GET /api/v1/home/metrics': LOGIN_READ_200_SCOPE,
  'GET /api/v1/home/recent': LOGIN_READ_200_SCOPE,
  'GET /api/v1/home/today': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
  }),
  'GET /api/v1/home/portal': LOGIN_READ_200_SCOPE,
  'GET /api/v1/catalog': LOGIN_READ_200,
  'GET /api/v1/catalog/{item}': LOGIN_READ_200,
  'GET /api/v1/requests': Object.freeze({
    none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 200, admin: 200, auditor: 200,
    scope: true,
  }),
  'POST /api/v1/requests': Object.freeze({
    none: 401, owner: 201, other: 201, agent: 201, outsider: 201, approver: 403, admin: 201, auditor: 403,
  }),
  'GET /api/v1/requests/{uuid}': Object.freeze({
    none: 401, owner: 200, other: 404, agent: 404, outsider: 404, approver: 200, admin: 200, auditor: 404,
  }),
  'POST /api/v1/requests/{uuid}/decision': Object.freeze({
    none: 401, owner: 403, other: 404, agent: 404, outsider: 404, approver: 200, admin: 403, auditor: 403,
  }),
  'POST /api/v1/requests/{uuid}/resubmit': Object.freeze({ none: 401, owner: 200, other: 404, agent: 404, outsider: 404, approver: 403, admin: 403, auditor: 403 }),
  'POST /api/v1/requests/{uuid}/cancel': Object.freeze({ none: 401, owner: 200, other: 404, agent: 404, outsider: 404, approver: 403, admin: 403, auditor: 403 }),
  'POST /api/v1/requests/{uuid}/route': Object.freeze({
    none: 401, owner: 403, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403,
  }),
  'POST /api/v1/requests/{uuid}/read-review': Object.freeze({ none: 401, owner: 403, other: 403, agent: 403, outsider: 403, approver: 403, admin: 200, auditor: 403 }),
  'GET /api/v1/workflows': ADMIN_200,
  'POST /api/v1/workflows': ADMIN_200,
  'GET /api/v1/audit': ADMIN_AUDITOR_200,
  'GET /api/v1/tickets': TICKET_LIST_200,
  'POST /api/v1/tickets': Object.freeze({
    none: 401, owner: 201, other: 201, agent: 201, outsider: 201, approver: 403, admin: 201, auditor: 403,
  }),
  'GET /api/v1/tickets/revision': TICKET_LIST_200,
  'GET /api/v1/tickets/views': TICKET_LIST_200,
  'GET /api/v1/tickets/{uuid}': TICKET_READ_200,
  'PATCH /api/v1/tickets/{uuid}': Object.freeze({
    none: 401, owner: 403, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403,
  }),
  'GET /api/v1/tickets/{uuid}/replies': TICKET_READ_200,
  'POST /api/v1/tickets/{uuid}/replies': Object.freeze({
    none: 401, owner: 201, other: 404, agent: 201, outsider: 404, approver: 403, admin: 201, auditor: 403,
  }),
  'GET /api/v1/tickets/{uuid}/attachments': TICKET_READ_200,
  'POST /api/v1/tickets/{uuid}/attachments': Object.freeze({
    none: 401, owner: 201, other: 404, agent: 201, outsider: 404, approver: 403, admin: 201, auditor: 403,
  }),
  'POST /api/v1/tickets/{uuid}/attachments/{uuid}/inspect': Object.freeze({
    none: 401, owner: 200, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403,
  }),
  'POST /api/v1/tickets/{uuid}/attachments/{uuid}/download': Object.freeze({ none: 401, owner: 200, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403 }),
  'GET /api/v1/tickets/{uuid}/attachments/{uuid}/download': Object.freeze({
    none: 401, owner: 200, other: 403, agent: 200, outsider: 403, approver: 403, admin: 200, auditor: 403,
  }),
  'GET /api/v1/requests/{uuid}/attachments': Object.freeze({
    none: 401, owner: 200, other: 404, agent: 404, outsider: 404, approver: 200, admin: 200, auditor: 404,
  }),
  'POST /api/v1/requests/{uuid}/attachments': Object.freeze({
    none: 401, owner: 201, other: 404, agent: 404, outsider: 404, approver: 403, admin: 201, auditor: 403,
  }),
  'POST /api/v1/requests/{uuid}/attachments/{uuid}/inspect': Object.freeze({
    none: 401, owner: 200, other: 404, agent: 404, outsider: 404, approver: 403, admin: 200, auditor: 403,
  }),
  'POST /api/v1/requests/{uuid}/attachments/{uuid}/download': Object.freeze({ none: 401, owner: 200, other: 404, agent: 404, outsider: 404, approver: 200, admin: 200, auditor: 403 }),
  'GET /api/v1/requests/{uuid}/attachments/{uuid}/download': Object.freeze({
    none: 401, owner: 200, other: 403, agent: 403, outsider: 403, approver: 200, admin: 200, auditor: 403,
  }),
  'GET /api/v1/teams-cases': Object.freeze({
    none: 401, owner: 200, other: 200, agent: 403, outsider: 403, approver: 403, admin: 403, auditor: 403,
    scope: true,
  }),
  'POST /api/v1/channel-replies': Object.freeze({ none: 401, owner: 201, other: 404, agent: 403, outsider: 403, approver: 403, admin: 403, auditor: 403 }),
  'GET /api/v1/articles': Object.freeze({
    none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
  }),
  'POST /api/v1/articles': ADMIN_201,
  'GET /api/v1/articles/{uuid}': Object.freeze({
    none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
  }),
  'PATCH /api/v1/articles/{uuid}': ADMIN_200,
  'POST /api/v1/articles/{uuid}/feedback': Object.freeze({
    none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 403,
  }),
  'GET /api/v1/users': ADMIN_200,
  'POST /api/v1/users': ADMIN_201,
  'GET /api/v1/users/{directory}': ADMIN_200,
  'PATCH /api/v1/users/{directory}': ADMIN_200,
  'GET /api/v1/users/{directory}/impact': ADMIN_200,
  'PUT /api/v1/users/{directory}/identity': ADMIN_200,
  'GET /api/v1/groups': ADMIN_200,
  'POST /api/v1/groups': ADMIN_201,
  'GET /api/v1/groups/{directory}': ADMIN_200,
  'PATCH /api/v1/groups/{directory}': ADMIN_200,
  'GET /api/v1/groups/{directory}/impact': ADMIN_200,
  'GET /api/v1/departments': ADMIN_200,
  'POST /api/v1/departments': ADMIN_201,
  'GET /api/v1/departments/{directory}': ADMIN_200,
  'PATCH /api/v1/departments/{directory}': ADMIN_200,
  'POST /api/v1/assets/{uuid}/lifecycle': HELPDESK_STAFF_WRITE_200,
  'POST /api/v1/tickets/{uuid}/equipment': Object.freeze({ none: 401, owner: 200, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403 }),
  'POST /api/v1/tickets/{uuid}/device-work': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403 }),
  'POST /api/v1/tickets/{uuid}/contract-work': Object.freeze({ none: 401, owner: 403, other: 403, agent: 404, outsider: 200, approver: 403, admin: 200, auditor: 403 }),
  'GET /api/v1/desk/queues': Object.freeze({
    none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
    scope: true,
  }),
  'GET /api/v1/desk/labels': STAFF_READ_AUDITOR_200,
  'POST /api/v1/desk/labels': STAFF_WRITE_201,
  'GET /api/v1/desk/article-drafts': STAFF_READ_AUDITOR_200,
  'POST /api/v1/desk/article-drafts': STAFF_WRITE_201,
  'GET /api/v1/desk/article-drafts/{uuid}': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 404,
  }),
  'PATCH /api/v1/desk/article-drafts/{uuid}': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 404, auditor: 403,
  }),
  'POST /api/v1/desk/article-drafts/{uuid}/submit': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 404, auditor: 403,
  }),
  'POST /api/v1/desk/article-drafts/{uuid}/review': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 404, outsider: 404, approver: 403, admin: 200, auditor: 403,
  }),
  'GET /api/v1/desk/article-reviews': STAFF_READ_AUDITOR_200,
  'GET /api/v1/desk/reviewers': STAFF_READ_AUDITOR_200,
  'POST /api/v1/desk/article-reviews/{uuid}': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 404, outsider: 404, approver: 403, admin: 200, auditor: 403,
  }),
  'GET /api/v1/desk/articles/{anyId}/versions/{anyId}': LOGIN_READ_200,
  'GET /api/v1/tickets/{uuid}/handover': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 404,
  }),
  'POST /api/v1/tickets/{uuid}/handover': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 409, approver: 403, admin: 200, auditor: 403,
  }),
  'GET /api/v1/tickets/{uuid}/related': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 404,
  }),
  'POST /api/v1/tickets/{uuid}/related': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 409, approver: 403, admin: 200, auditor: 403,
  }),
  'DELETE /api/v1/tickets/{uuid}/related': Object.freeze({ none: 401, owner: 403, other: 403, agent: 403, outsider: 403, approver: 403, admin: 200, auditor: 403 }),
  'POST /api/v1/tickets/{uuid}/accept': Object.freeze({
    none: 401, owner: 403, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403,
  }),
  'POST /api/v1/tickets/{uuid}/resolution': Object.freeze({
    none: 401, owner: 200, other: 404, agent: 403, outsider: 404, approver: 403, admin: 403, auditor: 403,
  }),
  'PATCH /api/v1/tickets/{uuid}/labels': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 403, approver: 403, admin: 200, auditor: 403 }),
  'GET /api/v1/tickets/{uuid}/merge-records': TICKET_READ_200,
  'GET /api/v1/tickets/{uuid}/merge': Object.freeze({
    none: 401, owner: 403, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 404,
  }),
  'POST /api/v1/tickets/{uuid}/merge': Object.freeze({
    none: 401, owner: 403, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403,
  }),
  'POST /api/v1/tickets/{uuid}/article-draft': Object.freeze({ none: 401, owner: 403, other: 403, agent: 201, outsider: 404, approver: 403, admin: 201, auditor: 403 }),
  'GET /api/v1/notification-preferences': LOGIN_READ_200,
  'PATCH /api/v1/notification-preferences': LOGIN_WRITE_200,
  'POST /api/v1/notification-preferences': LOGIN_WRITE_200,
  'GET /api/v1/me/notification-preferences': LOGIN_READ_200,
  'PATCH /api/v1/me/notification-preferences': LOGIN_WRITE_200,
  'POST /api/v1/me/notification-preferences': LOGIN_WRITE_200,
  'GET /api/v1/notification-destinations': LOGIN_READ_200,
  'GET /api/v1/deliveries': Object.freeze({
    none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
    scope: true,
  }),
  'POST /api/v1/deliveries/process': ADMIN_200,
  'POST /api/v1/deliveries/events/{eventId}/retry': Object.freeze({
    none: 401, owner: 200, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403,
  }),
  'GET /api/v1/deliveries/{uuid}': Object.freeze({
    none: 401, owner: 200, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 404,
  }),
  'GET /api/v1/deliveries/{uuid}/attempts': Object.freeze({
    none: 401, owner: 200, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 404,
  }),
  'POST /api/v1/deliveries/{uuid}/retry': Object.freeze({
    none: 401, owner: 200, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403,
  }),
  'GET /api/v1/tickets/{uuid}/support-proposals': TICKET_READ_200,
  'POST /api/v1/support-proposals/{safeId}/adopt': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 403, approver: 403, admin: 200, auditor: 403 }),
  'POST /api/v1/support-proposals/{safeId}/skip': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 403, approver: 403, admin: 200, auditor: 403 }),
  'POST /api/v1/support-proposals/{safeId}/approve': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 403, approver: 403, admin: 200, auditor: 403 }),
  'POST /api/v1/support-proposals/{safeId}/execute': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 403, approver: 403, admin: 200, auditor: 403 }),
  'GET /api/v1/tickets/{uuid}/work-jobs': TICKET_READ_200,
  'POST /api/v1/tickets/{anyId}/work-jobs': Object.freeze({ none: 401, owner: 403, other: 404, agent: 201, outsider: 404, approver: 403, admin: 201, auditor: 403 }),
  'GET /api/v1/work-jobs': Object.freeze({
    none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
    scope: true,
  }),
  'GET /api/v1/work-jobs/{uuid}': Object.freeze({
    none: 401, owner: 200, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 404,
  }),
  'POST /api/v1/work-jobs/{uuid}/approve': Object.freeze({
    none: 401, owner: 403, other: 404, agent: 200, outsider: 404, approver: 403, admin: 403, auditor: 403,
  }),
  'POST /api/v1/work-jobs/{anyId}/execute': Object.freeze({
    none: 401, owner: 403, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403,
  }),
  'POST /api/v1/work-jobs/{uuid}/retry': Object.freeze({
    none: 401, owner: 403, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403,
  }),
  'GET /api/v1/changes': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
    scope: true,
  }),
  'POST /api/v1/changes': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 201, outsider: 201, approver: 403, admin: 201, auditor: 403,
  }),
  'GET /api/v1/changes/options': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
  }),
  'GET /api/v1/changes/inbox': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
  }),
  'GET /api/v1/changes/conflicts': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 404,
  }),
  'GET /api/v1/changes/{uuid}': Object.freeze({
    none: 401, owner: 404, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 404,
  }),
  'PATCH /api/v1/changes/{uuid}': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403 }),
  'GET /api/v1/changes/{uuid}/audit': Object.freeze({
    none: 401, owner: 404, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 404,
  }),
  'GET /api/v1/changes/{uuid}/impacts': Object.freeze({
    none: 401, owner: 404, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 404,
  }),
  'POST /api/v1/changes/{uuid}/submit': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403 }),
  'POST /api/v1/changes/{uuid}/decision': Object.freeze({ none: 401, owner: 403, other: 403, agent: 403, outsider: 404, approver: 403, admin: 200, auditor: 403 }),
  'POST /api/v1/changes/{uuid}/schedule': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403 }),
  'POST /api/v1/changes/{uuid}/start': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403 }),
  'POST /api/v1/changes/{uuid}/result': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403 }),
  'POST /api/v1/changes/{uuid}/backout': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403 }),
  'POST /api/v1/changes/{uuid}/review': Object.freeze({ none: 401, owner: 403, other: 403, agent: 403, outsider: 404, approver: 403, admin: 200, auditor: 403 }),
  'POST /api/v1/changes/{uuid}/cancel': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403 }),
  'GET /api/v1/tickets/{uuid}/changes': Object.freeze({
    none: 401, owner: 200, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 404,
  }),
  'GET /api/v1/assets/{uuid}/changes': Object.freeze({
    none: 401, owner: 200, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 404,
  }),
  'GET /api/v1/governance': ADMIN_AUDITOR_200,
  'GET /api/v1/governance/status': LOGIN_READ_APPROVER_200,
  'GET /api/v1/governance/auditors': ADMIN_AUDITOR_200,
  'POST /api/v1/governance/auditors': ADMIN_201,
  'POST /api/v1/governance/auditors/{anyId}/revoke': ADMIN_200,
  'GET /api/v1/governance/reviews': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
    scope: true,
  }),
  'POST /api/v1/governance/reviews': ADMIN_201,
  'GET /api/v1/governance/reviews/{uuid}': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 403, approver: 403, admin: 200, auditor: 200,
  }),
  'POST /api/v1/governance/reviews/{uuid}/snapshot': ADMIN_200,
  'POST /api/v1/governance/reviews/{uuid}/decisions': Object.freeze({ none: 401, owner: 403, other: 403, agent: 201, outsider: 403, approver: 403, admin: 403, auditor: 403 }),
  'POST /api/v1/governance/reviews/{uuid}/complete': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 403, approver: 403, admin: 403, auditor: 403,
  }),
  'POST /api/v1/governance/reviews/{uuid}/cancel': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 403, approver: 403, admin: 200, auditor: 403,
  }),
  'GET /api/v1/governance/retention': ADMIN_AUDITOR_200,
  'POST /api/v1/retention/scan': ADMIN_200,
  'GET /api/v1/governance/restore': ADMIN_AUDITOR_200,
  'POST /api/v1/governance/restore/verify': ADMIN_201,
  'GET /api/v1/governance/external-returns': ADMIN_AUDITOR_200,
  'GET /api/v1/restore-reports': ADMIN_200,
  'GET /api/v1/restore-reports/{uuid}': ADMIN_200,
  'GET /api/v1/catalog-designer': ADMIN_200,
  'POST /api/v1/catalog-designer': ADMIN_201,
  'GET /api/v1/catalog-designer/options': ADMIN_200,
  'GET /api/v1/catalog-designer/{item}': ADMIN_200,
  'PUT /api/v1/catalog-designer/{item}/draft': ADMIN_200,
  'DELETE /api/v1/catalog-designer/{item}/draft': ADMIN_200,
  'POST /api/v1/catalog-designer/{item}/preview': ADMIN_200,
  'POST /api/v1/catalog-designer/{item}/validate': ADMIN_200,
  'POST /api/v1/catalog-designer/{item}/publish': ADMIN_200,
  'POST /api/v1/catalog-designer/{item}/restore': ADMIN_200,
  'GET /api/v1/catalog-designer/{item}/revisions': ADMIN_200,
  'GET /api/v1/catalog-designer/{item}/diff': ADMIN_200,
  'GET /api/v1/catalog-designer/{item}/revisions/{number}': ADMIN_200,
  'GET /api/v1/inbox': LOGIN_READ_200,
  'POST /api/v1/inbox/read': LOGIN_WRITE_200,
  'GET /api/v1/approval-delegations': LOGIN_READ_200,
  'POST /api/v1/approval-delegations': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 201, outsider: 201, approver: 403, admin: 201, auditor: 403,
  }),
  'GET /api/v1/approval-delegations/options': LOGIN_READ_200,
  'POST /api/v1/approval-delegations/{uuid}/cancel': Object.freeze({
    none: 401, owner: 404, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403,
  }),
  'GET /api/v1/automation/draflow': ADMIN_200,
  'POST /api/v1/automation/draflow/scan': ADMIN_200,
  'POST /api/v1/automation/draflow/save': ADMIN_200,
  'POST /api/v1/automation/draflow/publish': ADMIN_200,
  'POST /api/v1/automation/draflow/restore': ADMIN_200,
  'POST /api/v1/automation/draflow/pause': ADMIN_200,
  'GET /api/v1/automation': ADMIN_200,
  'PUT /api/v1/automation/draft': ADMIN_200,
  'POST /api/v1/automation/publish': ADMIN_201,
  'GET /api/v1/automation/preview': ADMIN_200,
  'POST /api/v1/automation/scan': ADMIN_200,
  'GET /api/v1/reply-templates': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
  }),
  'POST /api/v1/reply-templates': STAFF_WRITE_201,
  'GET /api/v1/reply-templates/stale': ADMIN_200,
  'GET /api/v1/reply-templates/{uuid36}': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 404,
  }),
  'PATCH /api/v1/reply-templates/{uuid36}': STAFF_WRITE_200,
  'GET /api/v1/reply-templates/{uuid36}/insert': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 404,
  }),
  'GET /api/v1/fulfillment-templates': ADMIN_200,
  'GET /api/v1/fulfillment-templates/{item}': ADMIN_200,
  'PUT /api/v1/fulfillment-templates/{item}': ADMIN_201,
  'GET /api/v1/licenses': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
  }),
  'POST /api/v1/licenses': Object.freeze({ none: 401, owner: 403, other: 403, agent: 201, outsider: 201, approver: 403, admin: 201, auditor: 403 }),
  'GET /api/v1/licenses/{uuid36}': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
  }),
  'PATCH /api/v1/licenses/{uuid36}': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 403, approver: 403, admin: 200, auditor: 403 }),
  'POST /api/v1/licenses/{uuid36}/seats': Object.freeze({ none: 401, owner: 403, other: 403, agent: 201, outsider: 403, approver: 403, admin: 201, auditor: 403 }),
  'POST /api/v1/licenses/{uuid36}/seats/{uuid36}/release': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 403, approver: 403, admin: 200, auditor: 403 }),
  'GET /api/v1/outages': Object.freeze({
    none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
  }),
  'POST /api/v1/outages': Object.freeze({ none: 401, owner: 403, other: 403, agent: 201, outsider: 201, approver: 403, admin: 201, auditor: 403 }),
  'GET /api/v1/outages/{uuid36}': Object.freeze({
    none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
  }),
  'PATCH /api/v1/outages/{uuid36}': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 403, approver: 403, admin: 200, auditor: 403 }),
  'POST /api/v1/outages/{uuid36}/updates': Object.freeze({ none: 401, owner: 403, other: 403, agent: 201, outsider: 403, approver: 403, admin: 201, auditor: 403 }),
  'POST /api/v1/outages/{uuid36}/tickets': Object.freeze({ none: 401, owner: 403, other: 403, agent: 201, outsider: 403, approver: 403, admin: 201, auditor: 403 }),
  'POST /api/v1/outages/{uuid36}/report': Object.freeze({
    none: 401, owner: 201, other: 201, agent: 201, outsider: 201, approver: 403, admin: 201, auditor: 403,
  }),
  'POST /api/v1/outages/{uuid36}/tickets/{uuid36}/unlink': ADMIN_200,
  'GET /api/v1/schedules': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
  }),
  'POST /api/v1/schedules': Object.freeze({ none: 401, owner: 403, other: 403, agent: 201, outsider: 201, approver: 403, admin: 201, auditor: 403 }),
  'POST /api/v1/schedules/scan': ADMIN_200,
  'GET /api/v1/schedules/{uuid}': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
  }),
  'PATCH /api/v1/schedules/{anyId}': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 403, approver: 403, admin: 200, auditor: 403 }),
  'POST /api/v1/schedules/{anyId}/run': Object.freeze({ none: 401, owner: 403, other: 403, agent: 201, outsider: 403, approver: 403, admin: 201, auditor: 403 }),
  'GET /api/v1/absences': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
  }),
  'POST /api/v1/absences': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 201, outsider: 201, approver: 403, admin: 201, auditor: 403,
  }),
  'POST /api/v1/absences/scan': ADMIN_200,
  'GET /api/v1/absences/{uuid}': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
  }),
  'POST /api/v1/absences/{anyId}/cancel': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 403, approver: 403, admin: 200, auditor: 403 }),
  'GET /api/v1/oncall': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
  }),
  'PUT /api/v1/oncall/{directory}': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 403, approver: 403, admin: 200, auditor: 403 }),
  'POST /api/v1/tickets/{uuid}/survey': Object.freeze({ none: 401, owner: 201, other: 404, agent: 403, outsider: 404, approver: 403, admin: 403, auditor: 403 }),
  'GET /api/v1/reports/monthly': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 403,
    scope: true,
  }),
  'POST /api/v1/reports/monthly': ADMIN_201,
  'POST /api/v1/reports/monthly/retry': ADMIN_200,
  'POST /api/v1/reports/monthly/scan': ADMIN_200,
  'GET /api/v1/reports/monthly/recipients': ADMIN_200,
  'PUT /api/v1/reports/monthly/recipients/{directory}': ADMIN_200,
  'GET /api/v1/assets': Object.freeze({
    none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
    scope: true,
  }),
  'POST /api/v1/assets': Object.freeze({ none: 401, owner: 403, other: 403, agent: 201, outsider: 201, approver: 403, admin: 201, auditor: 403 }),
  'GET /api/v1/assets/summary': LOGIN_READ_200_SCOPE,
  'GET /api/v1/assets/options': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 200,
  }),
  'GET /api/v1/assets/suggest': LOGIN_READ_200,
  'GET /api/v1/assets/renewals': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 403,
  }),
  'POST /api/v1/assets/import': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 403 }),
  'POST /api/v1/assets/import/preview': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 403 }),
  'GET /api/v1/assets/{uuid}': Object.freeze({
    none: 401, owner: 200, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 404,
  }),
  'PATCH /api/v1/assets/{uuid}': Object.freeze({ none: 401, owner: 403, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403 }),
  'GET /api/v1/assets/{uuid}/contracts': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403,
  }),
  'POST /api/v1/assets/{uuid}/contracts': HELPDESK_STAFF_WRITE_201,
  'PATCH /api/v1/assets/{uuid}/contracts/{uuid}': HELPDESK_STAFF_WRITE_200,
  'GET /api/v1/assets/{uuid}/relations': Object.freeze({
    none: 401, owner: 200, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 404,
  }),
  'POST /api/v1/assets/{uuid}/relations': Object.freeze({ none: 401, owner: 403, other: 404, agent: 201, outsider: 404, approver: 403, admin: 201, auditor: 403 }),
  'DELETE /api/v1/assets/{uuid}/relations': ADMIN_200,
  'POST /api/v1/assets/{uuid}/relations/unlink': ADMIN_200,
  'POST /api/v1/assets/{uuid}/assign': Object.freeze({ none: 401, owner: 403, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403 }),
  'POST /api/v1/assets/{uuid}/assignment': Object.freeze({ none: 401, owner: 403, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403 }),
  'POST /api/v1/assets/{uuid}/tickets': Object.freeze({ none: 401, owner: 403, other: 404, agent: 201, outsider: 404, approver: 403, admin: 201, auditor: 403 }),
  'POST /api/v1/assets/{uuid}/tickets/unlink': ADMIN_200,
  'POST /api/v1/assets/{uuid}/unlink': ADMIN_200,
  'GET /api/v1/tickets/{uuid}/assets': Object.freeze({
    none: 401, owner: 200, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 404,
  }),
  'GET /api/v1/tickets/{uuid}/sla': TICKET_READ_200,
  'GET /api/v1/tickets/{uuid}/automation': Object.freeze({
    none: 401, owner: 404, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 404,
  }),
  'POST /api/v1/tickets/{uuid}/route': Object.freeze({
    none: 401, owner: 403, other: 404, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403,
  }),
  'POST /api/v1/tickets/{uuid}/sla': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403 }),
  'POST /api/v1/tickets/{uuid}/sla/alerts': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403 }),
  'POST /api/v1/tickets/{uuid}/sla/alerts/scan': Object.freeze({ none: 401, owner: 403, other: 403, agent: 200, outsider: 404, approver: 403, admin: 200, auditor: 403 }),
  'GET /api/v1/sla/alerts': TICKET_LIST_200,
  'POST /api/v1/sla/alerts/scan': Object.freeze({
    none: 401, owner: 403, other: 403, agent: 200, outsider: 200, approver: 403, admin: 200, auditor: 403,
  }),
  'GET /api/v1/sla/settings': LOGIN_READ_200,
  'PATCH /api/v1/sla/settings': ADMIN_200,
  'PATCH /api/v1/sla/policies/{slaPolicy}': ADMIN_200,
  'GET /api/v1/sla/routes/{category}': LOGIN_READ_200,
  'PATCH /api/v1/sla/routes/{category}': ADMIN_200,
  'GET /api/v1/integrations': ADMIN_200,
  'PATCH /api/v1/integrations/connections/{source}': ADMIN_200,
  'POST /api/v1/integrations/tests': ADMIN_201,
  'POST /api/v1/integrations/tests/{source}': ADMIN_201,
  'POST /api/v1/integrations/scim/{source}/sync': ADMIN_200,
  'POST /api/v1/integrations/email/inbound': ADMIN_201,
  'GET /api/v1/integrations/chat/threads': ADMIN_200,
  'GET /api/v1/integrations/deliveries': ADMIN_200,
  'POST /api/v1/integrations/deliveries/process': ADMIN_200,
  'POST /api/v1/integrations/deliveries/{uuid}/retry': ADMIN_200,
  'GET /api/v1/integrations/jobs': ADMIN_200,
  'POST /api/v1/integrations/jobs': ADMIN_200,
  'GET /api/v1/integrations/okta/jobs': ADMIN_200,
  'POST /api/v1/integrations/okta/jobs': ADMIN_201,
  'GET /api/v1/integrations/entra/jobs': ADMIN_200,
  'POST /api/v1/integrations/entra/jobs': ADMIN_201,
  'GET /api/v1/integrations/asset-sync/jobs': ADMIN_200,
  'POST /api/v1/integrations/asset-sync/jobs': ADMIN_201,
  'POST /api/v1/integrations/jobs/{uuid}/retry': ADMIN_200,
  'POST /api/v1/integrations/okta/jobs/process': ADMIN_200,
  'POST /api/v1/integrations/entra/jobs/process': ADMIN_200,
  'POST /api/v1/integrations/asset-sync/jobs/process': ADMIN_200,
  'POST /api/v1/integrations/jobs/process': ADMIN_200,
  'GET /api/v1/integrations/ai/preferences': LOGIN_READ_APPROVER_200,
  'PATCH /api/v1/integrations/ai/preferences': Object.freeze({
    none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 200, admin: 200, auditor: 403,
  }),
  'POST /api/v1/integrations/ai/search': Object.freeze({
    none: 401, owner: 200, other: 200, agent: 200, outsider: 200, approver: 200, admin: 200, auditor: 403,
  }),
  'POST /api/v1/integrations/idp/assertions': ADMIN_201,
});
