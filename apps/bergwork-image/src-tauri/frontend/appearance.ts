/**
 * Light, dark or like the system in the desktop app: the same stored choice as berg:work's web windows
 * (@bergwork/ui appearance.ts), switched in View › Appearance because the window has no title bar of ours. The
 * system draws the window's frame, so it is told as well.
 */
import { applyAppearance, changeAppearance, followSystemAppearance, storedAppearance } from '@bergwork/ui';
import type { EditorAppearanceV2, EditorThemeChoiceV2 } from '../../../../packages/image-editor/contracts-v2';

export function startAppearance(tauri: Window['__TAURI__']): EditorAppearanceV2 {
  const frame = (theme: EditorThemeChoiceV2) => {
    // null: the frame follows the system again.
    void Promise.resolve(tauri.window.getCurrentWindow().setTheme?.(theme === 'system' ? null : theme))
      .catch((error: unknown) => console.warn('[bergwork] window theme', error));
  };
  applyAppearance();
  followSystemAppearance();
  if (storedAppearance().theme !== 'system') frame(storedAppearance().theme);
  return {
    theme: () => storedAppearance().theme,
    setTheme(theme) { changeAppearance({ theme }); frame(theme); },
  };
}
