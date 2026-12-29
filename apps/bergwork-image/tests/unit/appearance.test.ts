import { afterEach, expect, it, vi } from 'vitest';
import { startAppearance } from '../../src-tauri/frontend/appearance';

afterEach(() => vi.unstubAllGlobals());

function page(stored: string | null, systemLight: boolean) {
  const storage = new Map(stored ? [['bergwork.appearance', stored]] : []), classes = new Set<string>();
  const root = { dataset: {} as Record<string, string>, classList: { toggle: (name: string, on: boolean) => { if (on) classes.add(name); else classes.delete(name); } } };
  const media = { matches: systemLight, change: () => {}, addEventListener(_type: string, listener: () => void) { this.change = listener; }, removeEventListener() {} };
  vi.stubGlobal('document', { documentElement: root });
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) });
  vi.stubGlobal('matchMedia', () => media);
  const setTheme = vi.fn(async () => {});
  const appearance = startAppearance({ window: { getCurrentWindow: () => ({ setTheme }) } } as unknown as Window['__TAURI__']);
  return { appearance, root, classes, media, setTheme };
}

it('follows the system by default, also while the app runs', () => {
  const { appearance, root, classes, media, setTheme } = page(null, true);
  expect(appearance.theme()).toBe('system');
  expect(root.dataset['theme']).toBe('light'); expect([...classes]).toEqual(['hc-theme-light']);
  expect(setTheme).not.toHaveBeenCalled();
  media.matches = false; media.change();
  expect(root.dataset['theme']).toBe('dark'); expect([...classes]).toEqual(['hc-theme-dark']);
});

it('keeps the choice, tells the window frame and ignores the system until "system" is chosen again', () => {
  const { appearance, root, media, setTheme } = page('{"theme":"dark"}', true);
  expect(root.dataset['theme']).toBe('dark'); expect(setTheme).toHaveBeenLastCalledWith('dark');
  media.change();
  expect(root.dataset['theme']).toBe('dark');
  appearance.setTheme('light');
  expect(appearance.theme()).toBe('light'); expect(root.dataset['theme']).toBe('light'); expect(setTheme).toHaveBeenLastCalledWith('light');
  media.matches = false;
  appearance.setTheme('system');
  expect(root.dataset['theme']).toBe('dark'); expect(setTheme).toHaveBeenLastCalledWith(null);
});

it('keeps the saved theme but discards a legacy corner preference', () => {
  const { root, appearance } = page('{"theme":"light","corners":"sharp"}', false);
  expect(root.dataset).toEqual({ theme: 'light' });
  appearance.setTheme('dark');
  expect(JSON.parse(localStorage.getItem('bergwork.appearance')!)).toEqual({ theme: 'dark' });
});
