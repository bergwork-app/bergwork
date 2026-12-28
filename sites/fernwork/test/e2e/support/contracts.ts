// Interaction contracts (PDF-T8): rules every control of a kind must keep, as tables. pdf-interaction-contracts.spec.ts
// runs one generic test per row. `known` names the note (old TODO ID or row text) of a defect the check finds today; the test is then marked
// `test.fail` and turns red once the defect is fixed (delete `known` then).
import type { Page } from '@playwright/test';
import type { Device } from './editor';

export interface ModeToggle {
  name: string;
  devices: Device[];
  /** The button that switches the mode on and, clicked again, off. */
  button: string;
  /** Whether the mode is on. */
  isOn(page: Page): Promise<boolean>;
  known?: string;
}

const tool = (page: Page) => page.evaluate(() => (globalThis as any).__fernworkDebugLog?.snapshot?.()?.pdf?.tool);
const pressed = (selector: string) => async (page: Page) =>
  (await page.locator(selector).filter({ visible: true }).first().getAttribute('aria-pressed')) === 'true';

/** A mode button switches back with a second click (PDF-F8). */
export const MODE_TOGGLES: ModeToggle[] = [
  { name: 'Edit PDF', devices: ['desktop', 'phone'],
    button: '.oo-pdf-tool-group-select > .oo-pdf-split-main, .oo-pdf-tool-group-select > .oo-pdf-chrome-button[aria-label="Edit PDF"]',
    isOn: async page => (await tool(page)) === 'select' },
  { name: 'Pan (stays on, it is the rest state)', devices: ['desktop', 'phone'], button: '.oo-pdf-shell button[aria-label="Pan"]',
    isOn: async page => (await tool(page)) === 'pan' },
  { name: 'Pages', devices: ['desktop'], button: '.oo-pdf-topbar-pages-control', isOn: pressed('.oo-pdf-topbar-pages-control') },
  { name: 'Properties', devices: ['desktop', 'phone'], button: '[data-pdf-layers-trigger="true"]', isOn: pressed('[data-pdf-layers-trigger="true"]') },
  { name: 'Comments visible', devices: ['desktop'], button: 'button[aria-label="Hide comments"], button[aria-label="Show comments"]',
    isOn: pressed('button[aria-label="Hide comments"], button[aria-label="Show comments"]') },
  { name: 'Link outlines', devices: ['desktop'], button: 'button[aria-label="Show link outlines"], button[aria-label="Hide link outlines"]',
    isOn: pressed('button[aria-label="Show link outlines"], button[aria-label="Hide link outlines"]') },
];

/** Choosing the active tool again from its menu puts it down (back to Pan). */
export const MENU_TOOLS: { group: 'add' | 'markup'; label: string; id: string; known?: string }[] = [
  { group: 'markup', label: 'Distance', id: 'measure-distance' },
  { group: 'markup', label: 'Highlight', id: 'highlight' },
  { group: 'add', label: 'Rect', id: 'rect' },
  { group: 'add', label: 'Text', id: 'text' },
];

/** Tool option bars: each has a close control and closes with Escape (PDF-F10, PDF-F18). */
export const TOOL_BARS: { group: 'add' | 'markup'; label: string; knownClose?: string; knownEscape?: string }[] = [
  { group: 'markup', label: 'Distance' },
  { group: 'markup', label: 'Area' },
  { group: 'markup', label: 'Calibrate scale' },
  { group: 'markup', label: 'Stamp' },
  { group: 'markup', label: 'Highlight' },
  { group: 'add', label: 'Text' },
  { group: 'add', label: 'Rect' },
  // Every other tool of the Insert and Markup menus (Inbox 2026-11-05: Escape never put a drawing, markup or measure tool down).
  { group: 'markup', label: 'Perimeter' },
  { group: 'markup', label: 'Underline' },
  { group: 'markup', label: 'Strikethrough' },
  { group: 'markup', label: 'Redact' },
  { group: 'markup', label: 'Text box' },
  { group: 'markup', label: 'Line' },
  { group: 'markup', label: 'Shape' },
  { group: 'add', label: 'Ellipse' },
  { group: 'add', label: 'Arrow' },
  { group: 'add', label: 'Draw' },
];

/** Values typed in come back unchanged (PDF-F10). */
export const ROUND_TRIPS: { name: string; fixture: 'plan' | 'cad'; ratio: string; expected: string; known?: string }[] = [
  { name: 'scale 1:500 on a plain page', fixture: 'plan', ratio: '500', expected: '1:500' },
  { name: 'scale 1:500 on a CAD plan with its own viewport', fixture: 'cad', ratio: '500', expected: '1:500' },
  { name: 'scale 1:250 on a plain page', fixture: 'plan', ratio: '250', expected: '1:250' },
];

/** Reference limits from PDF-XChange Editor / Acrobat that the editor must reach (PDF-A15). */
export const REFERENCE_LIMITS = {
  /** PDF-XChange Editor: 6400 %; Acrobat: 6400 %. */
  maxZoom: { value: 64, source: 'PDF-XChange Editor and Acrobat zoom up to 6400 %' },
  /** Both go down to about 1–8 %; we require at least 10 %. */
  minZoom: { value: 0.1, source: 'PDF-XChange Editor: 1 %, Acrobat: 8,33 %' },
};

/** Split buttons: the main part acts, the arrow opens the menu (PDF-A21). */
export const SPLIT_BUTTONS: { name: string; host: string; known?: string }[] = [
  { name: 'Edit PDF', host: '.oo-pdf-tool-group-select' },
  { name: 'Save', host: '.oo-pdf-topbar-save' },
  { name: 'Document tools', host: '.oo-pdf-topbar-tools' },
];

/**
 * Resizing holds at every zoom (PDF-F55): the same on-screen handle gesture at each level, on objects that are the same
 * size on screen (so their size in PDF points is `screenWidth / zoom`). Minimums that are pixels on screen must not act
 * as PDF points: at 6400 % an 8 pt floor is 512 px. The last level is the editor's maximum zoom.
 */
export const RESIZE_ZOOMS = {
  levels: [1, 4, 16, 32, 64],
  /** Object width on screen in CSS pixels (height = 3/4 of it). */
  screenWidth: 300,
  /** Shrink at the bottom-right handle, then grow at the top-left one, in CSS pixels. */
  shrinkSouthEast: { dx: -120, dy: -90 },
  growNorthWest: { dx: -60, dy: -45 },
  /** Committed box against the expected PDF box, in PDF points (at most 4 CSS pixels at high zoom). */
  tolerancePt: 0.5,
  tolerancePx: 4,
};
