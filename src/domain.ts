export const categories = ['account', 'device', 'network', 'software', 'other'] as const;
export const statuses = ['open', 'pending', 'resolved', 'closed'] as const;
export type Status = typeof statuses[number];

const transitions: Record<Status, readonly Status[]> = {
  open: ['pending', 'resolved'],
  pending: ['open', 'resolved'],
  resolved: ['open', 'closed'],
  closed: [],
};

export function previousStatuses(next: Status) {
  return statuses.filter((status) => status === next || transitions[status].includes(next));
}
