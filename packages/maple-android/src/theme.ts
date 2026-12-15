export interface MapleTheme {
  mode: 'light' | 'dark';
  bg: string;
  surface: string;
  surfaceAlt: string;
  border: string;
  text: string;
  textMuted: string;
  accent: string;
  accentInk: string;
  allow: string;
  ask: string;
  deny: string;
}

export const MAPLE_LIGHT: MapleTheme = {
  mode: 'light',
  bg: '#FAF7F2',
  surface: '#FFFFFF',
  surfaceAlt: '#F3EDE3',
  border: '#E5DDD0',
  text: '#1C1917',
  textMuted: '#6B6258',
  accent: '#D94E1F',
  accentInk: '#FFFFFF',
  allow: '#1F7A4C',
  ask: '#B45309',
  deny: '#B91C1C'
};

export const MAPLE_DARK: MapleTheme = {
  mode: 'dark',
  bg: '#141210',
  surface: '#1D1A17',
  surfaceAlt: '#26221E',
  border: '#342E28',
  text: '#F5EFE6',
  textMuted: '#A89F94',
  accent: '#F06A35',
  accentInk: '#141210',
  allow: '#34D399',
  ask: '#FBBF24',
  deny: '#F87171'
};
