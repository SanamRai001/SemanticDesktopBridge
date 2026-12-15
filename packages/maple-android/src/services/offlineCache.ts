import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';

const PAIRING_CONFIG_KEY = 'maple.android.pairing.v1';
const DEVICE_TOKEN_KEY = 'maple.android.device_token.v1';
const WORKSPACE_CACHE_KEY = 'maple.android.workspace_cache.v1';

export interface StoredPairingConfig {
  hostUrl: string;
  deviceId: string;
  label: string;
  transport: 'local-wifi' | 'remote-tunnel';
  pairedAt: string;
}

export interface MobileWorkspaceTask {
  id: string;
  title: string;
  status: 'todo' | 'in_progress' | 'done';
  priority: 'low' | 'medium' | 'high';
  dueDate: string | null;
  projectId: string | null;
  updatedAt: string;
}

export interface MobileWorkspaceHabit {
  id: string;
  title: string;
  streak: number;
  lastCompletedDate: string | null;
  updatedAt: string;
}

export interface MobileWorkspaceNote {
  id: string;
  title: string;
  body: string;
  tags: string[];
  updatedAt: string;
}

export interface MobileWorkspaceSnapshot {
  version: number;
  updatedAt: string;
  tasks: MobileWorkspaceTask[];
  goals: Array<{ id: string; title: string; progressPct: number; updatedAt: string }>;
  projects: Array<{ id: string; name: string; status: string; updatedAt: string }>;
  notes: MobileWorkspaceNote[];
  learning: Array<{ id: string; topic: string; status: string; updatedAt: string }>;
  habits: MobileWorkspaceHabit[];
  reminders: Array<{ id: string; title: string; dueAt: string; done: boolean; updatedAt: string }>;
  reviews: Array<{ id: string; period: string; summary: string; updatedAt: string }>;
}

export function createEmptyMobileWorkspace(): MobileWorkspaceSnapshot {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    tasks: [],
    goals: [],
    projects: [],
    notes: [],
    learning: [],
    habits: [],
    reminders: [],
    reviews: []
  };
}

export async function savePairingCredentials(config: StoredPairingConfig, rawDeviceToken: string): Promise<void> {
  await AsyncStorage.setItem(PAIRING_CONFIG_KEY, JSON.stringify(config));
  await SecureStore.setItemAsync(DEVICE_TOKEN_KEY, rawDeviceToken);
}

export async function loadPairingCredentials(): Promise<{
  config: StoredPairingConfig | null;
  token: string | null;
}> {
  const [rawCfg, token] = await Promise.all([
    AsyncStorage.getItem(PAIRING_CONFIG_KEY),
    SecureStore.getItemAsync(DEVICE_TOKEN_KEY)
  ]);
  if (!rawCfg) return { config: null, token: null };
  try {
    return { config: JSON.parse(rawCfg) as StoredPairingConfig, token };
  } catch {
    return { config: null, token: null };
  }
}

export async function clearPairingCredentials(): Promise<void> {
  await Promise.all([
    AsyncStorage.removeItem(PAIRING_CONFIG_KEY),
    SecureStore.deleteItemAsync(DEVICE_TOKEN_KEY)
  ]);
}

export async function saveCachedWorkspace(snapshot: MobileWorkspaceSnapshot): Promise<void> {
  await AsyncStorage.setItem(WORKSPACE_CACHE_KEY, JSON.stringify(snapshot));
}

export async function loadCachedWorkspace(): Promise<MobileWorkspaceSnapshot> {
  const raw = await AsyncStorage.getItem(WORKSPACE_CACHE_KEY);
  if (!raw) return createEmptyMobileWorkspace();
  try {
    const parsed = JSON.parse(raw) as Partial<MobileWorkspaceSnapshot>;
    return {
      ...createEmptyMobileWorkspace(),
      ...parsed
    };
  } catch {
    return createEmptyMobileWorkspace();
  }
}
