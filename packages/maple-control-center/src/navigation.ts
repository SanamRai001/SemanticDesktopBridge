// Single source of truth for Control Center navigation.
// Feature views stay independent; this module only describes the shell.

export type TabId =
  | 'runtime'
  | 'mcp'
  | 'effective'
  | 'folders'
  | 'blocks'
  | 'features'
  | 'autonomy'
  | 'grants'
  | 'tasks'
  | 'providers'
  | 'activity';

export interface NavItem {
  id: TabId;
  label: string;
}

export const PRIMARY_NAV_ITEMS: NavItem[] = [
  { id: 'runtime', label: 'Overview' },
  { id: 'mcp', label: 'MCP' },
  { id: 'providers', label: 'AI Providers' },
  { id: 'tasks', label: 'Tasks' },
  { id: 'activity', label: 'Activity' }
];

export const ADVANCED_NAV_ITEMS: NavItem[] = [
  { id: 'effective', label: 'Effective Inspector' },
  { id: 'folders', label: 'Folder Permissions' },
  { id: 'blocks', label: 'Blocked Resources' },
  { id: 'features', label: 'Feature Permissions' },
  { id: 'autonomy', label: 'Autonomy Profiles' },
  { id: 'grants', label: 'Grants & Clients' }
];
