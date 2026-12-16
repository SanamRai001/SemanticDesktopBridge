// Single source of truth for Control Center navigation.
// Consolidated 4-tab IA: Agent (+ Git Diff), Permissions (+ Audit), Connect, and System.

export type TabId =
  | 'agent'
  | 'permissions'
  | 'connect'
  | 'system';

export interface NavItem {
  id: TabId;
  label: string;
  subtitle: string;
}

export const PRIMARY_NAV_ITEMS: NavItem[] = [
  { id: 'agent', label: 'Agent', subtitle: 'Coding & personal AI workbench + Git diff' },
  { id: 'permissions', label: 'Permissions', subtitle: 'Grants, folder guard, blocklist & audit ledger' },
  { id: 'connect', label: 'Connect', subtitle: 'AI providers, MCP, browser extension, plugins & mobile' },
  { id: 'system', label: 'System', subtitle: 'Skills, workflows, packages & host runtime' }
];

export function normalizeTabId(raw: string): TabId {
  if (raw === 'agent') return 'agent';
  if (raw === 'permissions' || raw === 'activity') return 'permissions';
  if (raw === 'connect' || raw === 'mcp' || raw === 'providers') return 'connect';
  return 'system';
}
