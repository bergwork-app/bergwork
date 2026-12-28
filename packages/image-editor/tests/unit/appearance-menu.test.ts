import { expect, it, vi } from 'vitest';
import { EditorController } from '../../src/ui/controller';
import { translator } from '../../src/ui/i18n';
import { buildMenus, type MenuItem } from '../../src/ui/menus';

it.each([['de', 'Darstellung', ['System', 'Hell', 'Dunkel']], ['en', 'Appearance', ['System', 'Light', 'Dark']]] as const)(
  'names the appearance in %s without touching the words of the adjustments', (locale, title, choices) => {
    const editor = new EditorController({ chooseImages: async () => [], chooseProject: async () => null, saveFile: async () => {}, reportError: vi.fn() }, locale, 'dark');
    const setTheme = vi.fn();
    editor.appearance = { theme: () => 'light', setTheme };
    const menu = buildMenus(editor, editor.features).flatMap((entry) => entry.items).find((item): item is MenuItem => typeof item === 'object' && item.testId === 'menu-appearance')!;
    const items = menu.submenu as MenuItem[];
    expect(menu.label).toBe(title); expect(items.map((item) => item.label)).toEqual(choices);
    expect(items.map((item) => !!item.checked)).toEqual([false, true, false]);
    items[2]!.run!(); expect(setTheme).toHaveBeenCalledWith('dark');
    expect(translator('de')('Light')).toBe('Licht'); // a section of the Basic adjustment
    editor.destroy();
  });
