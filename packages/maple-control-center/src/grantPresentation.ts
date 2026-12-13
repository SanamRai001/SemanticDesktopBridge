// Pure grant-presentation helpers for the Control Center. Kept framework-free so
// they can be unit-tested with Node's built-in test runner (no DOM, no React).
//
// These helpers only affect how grants are grouped and labelled in the UI.
// Authorization stays entirely in the backend; a UI label is never enforcement.

export type GrantGroup = 'active' | 'expired' | 'history';

export interface GroupableGrant {
  status?: string | null;
  createdAt?: string | null;
}

/** Map a backend status to a UI group. Anything that is not currently active is history. */
export function grantGroup(status: string | null | undefined): GrantGroup {
  if (status === 'ACTIVE') return 'active';
  if (status === 'EXPIRED') return 'expired';
  return 'history';
}

function byNewestFirst(a: GroupableGrant, b: GroupableGrant): number {
  const ta = typeof a.createdAt === 'string' ? Date.parse(a.createdAt) : Number.NaN;
  const tb = typeof b.createdAt === 'string' ? Date.parse(b.createdAt) : Number.NaN;
  if (!Number.isFinite(ta) && !Number.isFinite(tb)) return 0;
  if (!Number.isFinite(ta)) return 1;
  if (!Number.isFinite(tb)) return -1;
  return tb - ta;
}

export interface GrantGroups<T extends GroupableGrant> {
  active: T[];
  expired: T[];
  history: T[];
}

/** Split records into active / expired / history, each sorted newest-first. */
export function groupGrants<T extends GroupableGrant>(grants: readonly T[]): GrantGroups<T> {
  const active: T[] = [];
  const expired: T[] = [];
  const history: T[] = [];
  for (const grant of grants) {
    const group = grantGroup(grant.status);
    if (group === 'active') active.push(grant);
    else if (group === 'expired') expired.push(grant);
    else history.push(grant);
  }
  active.sort(byNewestFirst);
  expired.sort(byNewestFirst);
  history.sort(byNewestFirst);
  return { active, expired, history };
}

/** A lifetime/persistent grant is one with no expiry timestamp (expiresAt === null). */
export function isLifetimeGrant(expiresAt: string | null | undefined): boolean {
  return expiresAt == null;
}

/**
 * Render a grant's lifetime column. Lifetime grants are never labelled "expired"
 * and never show a date; temporary grants show a fixed expiry date.
 */
export function lifetimeLabel(
  expiresAt: string | null | undefined,
  formatTime: (value: string | number | null | undefined) => string
): string {
  if (isLifetimeGrant(expiresAt)) return 'Persistent · no expiry';
  return 'Temporary · expires ' + formatTime(expiresAt);
}

export type WorkspaceGrantLoadState = 'loading' | 'ready' | 'unavailable';

export function workspaceGrantViewState(input: {
  loading: boolean;
  unavailable: boolean;
  count: number;
}): WorkspaceGrantLoadState {
  if (input.loading) return 'loading';
  if (input.unavailable) return 'unavailable';
  return 'ready';
}

export function workspaceGrantRemainingLabel(expiresInMs: number): string {
  if (!Number.isFinite(expiresInMs) || expiresInMs <= 0) return 'Expiring';
  const totalMinutes = Math.max(1, Math.ceil(expiresInMs / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `~${minutes} min`;
  return minutes === 0 ? `~${hours}h` : `~${hours}h ${minutes}m`;
}
