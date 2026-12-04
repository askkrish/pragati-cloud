// Each person's background and text size, kept on their own phone or computer. Until they choose,
// the site's default applies (an operator sets it for its sites; a self-run association for its own).
import { useSyncExternalStore } from 'react';

export const BACKGROUNDS = [
  { key: 'white', name: 'Clean white', swatch: '#FFFFFF' },
  { key: 'sky', name: 'Soft sky', swatch: '#EEF5FB' },
  { key: 'sand', name: 'Warm sand', swatch: '#F7F2EA' },
  { key: 'mint', name: 'Mint', swatch: '#EEF6F0' },
  { key: 'dark', name: 'Dark', swatch: '#0F1626' },
] as const;
export type Bg = typeof BACKGROUNDS[number]['key'];
export type TextSize = 'standard' | 'large';

const BG_KEY = 'pragati.background';
const SIZE_KEY = 'pragati.textSize';
const listeners = new Set<() => void>();
let siteDefault: Bg = 'white';

// Browser storage can be missing or blocked (private windows, some in-app browsers): then the choice
// lasts until the page is closed.
const memory: Record<string, string> = {};
const read = (k: string) => { try { return localStorage.getItem(k) ?? memory[k] ?? null; } catch { return memory[k] ?? null; } };
const write = (k: string, v: string | null) => {
  if (v === null) delete memory[k]; else memory[k] = v;
  try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* kept in memory */ }
};
const isBg = (v: unknown): v is Bg => BACKGROUNDS.some(b => b.key === v);

export function chosenBackground(): Bg | null { const v = read(BG_KEY); return isBg(v) ? v : null; }
export function currentBackground(): Bg { return chosenBackground() ?? siteDefault; }
export function currentSize(): TextSize { return read(SIZE_KEY) === 'large' ? 'large' : 'standard'; }

function apply() {
  const root = document.documentElement;
  root.dataset.bg = currentBackground();
  root.dataset.size = currentSize();
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', currentBackground() === 'dark' ? '#0F1626' : '#16213A');
  listeners.forEach(f => f());
}

export function setSiteDefault(bg: string | null | undefined) { siteDefault = isBg(bg) ? bg : 'white'; apply(); }
export function setBackground(bg: Bg | null) { write(BG_KEY, bg); apply(); }
export function setTextSize(size: TextSize) { write(SIZE_KEY, size === 'large' ? 'large' : null); apply(); }
export function setActionColor(hex: string | null | undefined) {
  const root = document.documentElement.style;
  if (hex && /^#[0-9a-f]{6}$/i.test(hex) && hex.toUpperCase() !== '#3346C7') root.setProperty('--action', hex);
  else root.removeProperty('--action');
}

export function useTheme() {
  const bg = useSyncExternalStore(f => { listeners.add(f); return () => listeners.delete(f); }, currentBackground);
  const size = useSyncExternalStore(f => { listeners.add(f); return () => listeners.delete(f); }, currentSize);
  return { bg, size, chosen: chosenBackground(), siteDefault };
}

apply();
