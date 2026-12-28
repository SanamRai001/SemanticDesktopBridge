// Single source of truth for Control Center navigation.
// Streamlined 5-tab IA: Home (daily cockpit), Connect, Permissions, Agent, and System.

export type TabId =
  | 'home'
  | 'connect'
  | 'permissions'
  | 'agent'
  | 'system';

export interface NavItem {
  id: TabId;
  label: string;
  subtitle: string;
}

export const PRIMARY_NAV_ITEMS: NavItem[] = [
  { id: 'home', label: 'Home', subtitle: 'Tunnel, desktop control, active access & recent receipts' },
  { id: 'connect', label: 'Connect', subtitle: 'AI connections, desktop inspector & models' },
  { id: 'permissions', label: 'Permissions', subtitle: 'Active grants, safety rules & audit ledger' },
  { id: 'agent', label: 'Agent', subtitle: 'Coding & personal AI workbench + Git diff' },
  { id: 'system', label: 'System', subtitle: 'Runtime health, workflows & skills' }
];

export function normalizeTabId(raw: string): TabId {
  if (raw === 'home' || raw === '') return 'home';
  if (raw === 'agent') return 'agent';
  if (raw === 'permissions' || raw === 'activity') return 'permissions';
  if (raw === 'connect' || raw === 'mcp' || raw === 'providers') return 'connect';
  return 'system';
}
