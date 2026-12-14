// Single source of truth for Control Center navigation.
// Streamlined 6-item mission-control IA grouping runtime, permissions, MCP, tasks, providers, and audit.

export type TabId =
  | 'overview'
  | 'permissions'
  | 'mcp'
  | 'tasks'
  | 'providers'
  | 'activity';

export interface NavItem {
  id: TabId;
  label: string;
  subtitle: string;
}

export const PRIMARY_NAV_ITEMS: NavItem[] = [
  { id: 'overview', label: 'Overview', subtitle: 'Runtime health, lifecycle & adapters' },
  { id: 'permissions', label: 'Permissions & Grants', subtitle: 'Guided wizard, grants, rules & simulator' },
  { id: 'mcp', label: 'MCP & Integrations', subtitle: 'Inbound clients, outbound servers & tunnels' },
  { id: 'tasks', label: 'Tasks', subtitle: 'Live queue, timelines & reconciliation' },
  { id: 'providers', label: 'AI Providers', subtitle: 'Local-first models & cost policy' },
  { id: 'activity', label: 'Activity & Audit', subtitle: 'Authorization decisions & live ledger' }
];
