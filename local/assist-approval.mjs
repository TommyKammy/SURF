// Approve only the requested purposes through the administrator API.
// Tests and disposable synthetic environments share this helper instead of
// inserting approval rows directly.
async function unwrap(value, label) {
  if (value && typeof value === 'object' && typeof value.json === 'function' && typeof value.ok === 'boolean') {
    if (!value.ok) {
      const text = await value.clone().text().catch(() => '');
      throw new Error(`${label} ${value.status} ${text}`);
    }
    return value.json();
  }
  return value;
}

export async function approveAssist(api, provider, purposes, options = {}) {
  const { who = 'admin', keyFirst = false } = options;
  const state = await unwrap(await api(who, 'assist/external'), 'assist/external');
  const wanted = [...new Set(purposes)];
  const destination = state.destinations?.find(item => item.provider === provider);
  const current = destination?.current;
  if (current && !current.outdated.length && wanted.every(purpose => current.purposes.includes(purpose))) {
    return state;
  }
  const selected = [...new Set([...(current?.outdated.length ? [] : current?.purposes ?? []), ...wanted])];
  const items = Object.fromEntries(state.purposes
    .filter(item => selected.includes(item.id))
    .map(item => [item.id, [...item.items]]));
  const payload = { version: state.version, provider, purposes: selected, items };
  const operation = crypto.randomUUID();
  const result = keyFirst
    ? api(who, 'assist/external', payload, operation, 'PUT')
    : api(who, 'assist/external', payload, 'PUT', operation);
  return unwrap(await result, 'assist/external');
}
