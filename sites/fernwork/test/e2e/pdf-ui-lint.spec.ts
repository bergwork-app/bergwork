// UI lint over the surface inventory (PDF-T8): each bar, panel, popover, menu and dialog of the editor is opened in
// the real editor with a PDF, on desktop (1440×900) and on a phone (iPhone 13, touch), and checked for browser
// defaults, uneven bars, loose text, covered controls and anything outside the window (rules: support/ui-lint.ts).
// Floating surfaces tied to the page are checked again at 56 %, 100 % and 584 % zoom.
//
// Every surface is one test; its findings are attached as a readable list and collected in
// test-results/ui-lint/<device>.md. A surface with a known, filed defect is marked `test.fail` with its TODO ID in
// LINT_KNOWN: it stays green while the defect is there and turns red once it is gone (then delete the entry).
import { test, expect, Browser, Page, BrowserContext } from '@playwright/test';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { deviceOptions, shippedDefaults, gotoEditor, openPdf, planFixture, denseFixture, embeddedFontFixture, resetChrome, zoomTo, Device, knownDefect } from './support/editor';
import { surfacesFor, UI_SURFACES, UiSurface } from './support/ui-surfaces';
import { lintSurface, formatFindings } from './support/ui-lint';

/** Known defects: `<device>|<surface>` (or `<device>|<surface>@<zoom>`) → TODO ID and what the lint reports. */
const INBOX_PALETTE = 'Inbox 2026-11-05 (UI lint): command palette search field in the site\'s monospace input font';
const LINT_KNOWN: Record<string, string> = {};
// Rect, Ellipse, Arrow, Draw and Line left the list when their number fields moved onto the Input block (PDF-A18);
// Text, Stamp and Text box when the bar fields got the editor's own font (5b review, PDF-F32); Highlight, Redact, Shape and
// Visual signature when they were rebuilt on ToolOptionsBar (PDF-F18, 2026-12-01), the other nine bars on 2026-12-03. The
// Comments panel when its buttons became the editor's (2026-12-26).
LINT_KNOWN['desktop|Command palette'] = INBOX_PALETTE;

// Known findings of one rule on one surface (the surface itself otherwise stays under all rules): `surfaces` are `<device>|<surface>`
// keys (each must still show the finding, or the entry is stale and the test says so) or a pattern (no such check). Surfaces in
// LINT_KNOWN are not filtered: they fail as a whole.
interface KnownFinding { surfaces: string[] | RegExp; rule: string; match?: RegExp; todo: string }
const FINDING_KNOWN: KnownFinding[] = [];
const known = (surfaces: string[] | RegExp, rule: string, todo: string, match?: RegExp) => { FINDING_KNOWN.push({ surfaces, rule, match, todo }); };
known(['desktop|Guides popover'], 'duplicate-entry', 'Inbox 2026-11-11 (t8): Guides menu: "Rulers" wears the icon of the Guides button (class of PDF-F48)', /icon of the button that opened the menu/);
known(['desktop|Context menu on an object'], 'duplicate-entry', 'Inbox 2026-11-11 (t8): object context menu: Copy and Duplicate, Bring forward and Bring to front, Send backward and Send to back share one icon each (class of PDF-F48)');
const INBOX_TOGGLE = 'Inbox 2026-11-06 (4d): B/I/U/S is a checkbox in the legacy font and annotation paths and a pressed button in the mini toolbar';
known(['desktop|Properties, text from the PDF'], 'toggle-role', INBOX_TOGGLE);
// Dark theme: the mini toolbar's text colour of created text is near black on the near black bar (session 7b, 2026-11-06). The
// tool option bars left this list when all thirteen were built on ToolOptionsBar with ColorWell (PDF-F18, 2026-12-03).
known(/^desktop\|Mini toolbar, created text$/, 'swatch-contrast',
  'PDF-F18: in the dark theme the black text colour field of the mini toolbar is hardly visible');

// Tier 1 (`@critical`): one surface per device at rest, a menu and the zoom popover; one anchored surface at the largest
// zoom. Everything else runs in the full suite.
const CRITICAL_LINT = new Set(['desktop|Top islands at rest', 'desktop|Zoom popover', 'phone|Top islands at rest', 'phone|Zoom popover',
  'desktop|Pages panel', 'desktop|Properties with a selection', 'desktop|Stack chip with its list', 'phone|Document tools › Pages', 'phone|Calibrate scale dialog']);

// PDF_LINT_DISCOVER=1 lists the findings without failing (to fill LINT_KNOWN after a change of rules).
const DISCOVER = !!process.env.PDF_LINT_DISCOVER;
// The checks write their own readable report; traces and videos of the shared context would only cost time.
test.use({ trace: 'off', video: 'off', screenshot: 'off' });

const REPORT_DIR = join(process.cwd(), 'test-results', 'ui-lint');
mkdirSync(REPORT_DIR, { recursive: true });

type Theme = 'light' | 'dark';

async function editorPage(browser: Browser, baseURL: string, device: Device, fixture: string, theme: Theme = 'light'): Promise<{ context: BrowserContext; page: Page }> {
  const storage = shippedDefaults(baseURL);
  if (theme === 'dark') storage.origins[0].localStorage.push({ name: 'oo-theme', value: 'dark' });
  const context = await browser.newContext({ ...deviceOptions(device), baseURL, storageState: storage });
  const page = await context.newPage();
  await gotoEditor(page);
  await openPdf(page, fixture);
  return { context, page };
}

const DARK_KNOWN = new Set(['Command palette']);
/** The rules that depend on the colours of a theme; the others do not change with it and are checked in the light theme only. */
const THEME_RULES = new Set(['swatch-contrast', 'text-contrast', 'browser-button', 'browser-font', 'native-control', 'covered', 'overlap', 'off-window',
  'faint', 'scrim-split', 'checkbox-gap', 'missing', 'unnamed']);

async function lintOne(page: Page, device: Device, surface: UiSurface, label = surface.name, theme: Theme = 'light') {
  const key = `${device}|${label}`;
  // In the dark theme only the surfaces known for a theme-dependent rule stay known as a whole (their other findings are not looked at).
  const wholeKnown = theme === 'dark' && !DARK_KNOWN.has(label) ? undefined : LINT_KNOWN[key];
  if (wholeKnown && !DISCOVER) knownDefect(wholeKnown);
  await resetChrome(page);
  await surface.open(page);
  let findings = await lintSurface(page, surface.root, surface.kind);
  if (theme === 'dark') findings = findings.filter(finding => THEME_RULES.has(finding.rule));
  await test.info().attach(`lint ${label}.png`, { body: await page.screenshot(), contentType: 'image/png' });
  await surface.close(page).catch(() => {});
  // Known findings of single rules leave the list (not on a surface that is known as a whole).
  const stale: string[] = [];
  const notes: string[] = [];
  if (!wholeKnown && !DISCOVER) {
    for (const entry of FINDING_KNOWN) {
      const applies = Array.isArray(entry.surfaces) ? entry.surfaces.includes(key) : entry.surfaces.test(key);
      if (!applies) continue;
      const hits = findings.filter(finding => finding.rule === entry.rule && (!entry.match || entry.match.test(`${finding.target} ${finding.detail}`)));
      if (!hits.length && Array.isArray(entry.surfaces) && theme === 'light') stale.push(`${entry.todo} (${entry.rule}) no longer shows on ${key}: delete the entry`);
      for (const hit of hits) notes.push(`known [${entry.rule}] ${entry.todo}: ${hit.detail}`);
      findings = findings.filter(finding => !hits.includes(finding));
    }
  }
  const name = `${theme === 'dark' ? 'dark ' : ''}${device} · ${label}`;
  const text = formatFindings(name, findings) + (notes.length ? `\n${notes.map(line => `  (${line.slice(0, 200)})`).join('\n')}` : '');
  appendFileSync(join(REPORT_DIR, `${theme === 'dark' ? 'dark-' : ''}${device}.md`), `${text}\n`);
  await test.info().attach(`lint ${label}.txt`, { body: text, contentType: 'text/plain' });
  if (!DISCOVER) {
    expect(stale, stale.join('\n')).toEqual([]);
    expect(findings, text).toEqual([]);
  }
}

/** The rule `toolbar-row` alone, with no known-defect exemption: a bar is one row of equally high controls on one centre line,
 * nothing overlaps, no label above a field (PDF-F32). A surface with another known defect must still pass this. */
async function lintRows(page: Page, device: Device, surface: UiSurface) {
  await resetChrome(page);
  await surface.open(page);
  const findings = (await lintSurface(page, surface.root, surface.kind)).filter(finding => finding.rule === 'toolbar-row' || finding.rule === 'field-fit' || finding.rule === 'missing');
  await test.info().attach(`rows ${surface.name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
  await surface.close(page).catch(() => {});
  const text = formatFindings(`${device} · ${surface.name} · toolbar row`, findings);
  appendFileSync(join(REPORT_DIR, `${device}-rows.md`), `${text}\n`);
  expect(findings, text).toEqual([]);
}
const rowSurfaces = (device: Device, fixture: 'plan' | 'embedded') => surfacesFor(device, fixture).filter(surface => surface.kind === 'bar');

for (const device of ['desktop', 'phone'] as Device[]) {
  test.describe(`UI lint, ${device}`, () => {
    let context: BrowserContext;
    let page: Page;
    test.beforeAll(async ({ browser, baseURL }) => {
      ({ context, page } = await editorPage(browser, baseURL!, device, await planFixture()));
    });
    test.afterAll(async () => { await context?.close(); });

    for (const surface of rowSurfaces(device, 'plan')) {
      test(`${surface.name} · toolbar row`, async () => {
        test.setTimeout(45_000);
        await lintRows(page, device, surface);
      });
    }
    for (const surface of surfacesFor(device)) {
      test(surface.name, CRITICAL_LINT.has(`${device}|${surface.name}`) ? { tag: '@critical' } : {}, async () => {
        test.setTimeout(45_000);
        await lintOne(page, device, surface);
      });
    }
  });

  test.describe(`UI lint, ${device}, text in an embedded font`, () => {
    for (const surface of surfacesFor(device, 'embedded')) {
      test(surface.name, async ({ browser, baseURL }) => {
        test.setTimeout(120_000);
        const { context, page } = await editorPage(browser, baseURL!, device, await embeddedFontFixture());
        try { await lintOne(page, device, surface); } finally { await context.close(); }
      });
      test(`${surface.name} · toolbar row`, { tag: '@critical' }, async ({ browser, baseURL }) => {
        test.setTimeout(120_000);
        const { context, page } = await editorPage(browser, baseURL!, device, await embeddedFontFixture());
        try { await lintRows(page, device, surface); } finally { await context.close(); }
      });
    }
  });

  test.describe(`UI lint, ${device}, dense page`, () => {
    for (const surface of surfacesFor(device, 'dense')) {
      test(surface.name, async ({ browser, baseURL }) => {
        test.setTimeout(120_000);
        const { context, page } = await editorPage(browser, baseURL!, device, await denseFixture());
        try { await lintOne(page, device, surface); } finally { await context.close(); }
      });
    }
  });
}

// The dark theme (PDF-F18: black colour swatches on the dark option bar): every surface of the desktop inventory again, the
// same rules (the contrast rules `swatch-contrast` and `text-contrast` matter most here).
test.describe('UI lint, desktop, dark theme', () => {
  let context: BrowserContext;
  let page: Page;
  test.beforeAll(async ({ browser, baseURL }) => {
    ({ context, page } = await editorPage(browser, baseURL!, 'desktop', await planFixture(), 'dark'));
  });
  test.afterAll(async () => { await context?.close(); });
  for (const surface of surfacesFor('desktop')) {
    test(`${surface.name} (dark)`, { tag: surface.name === 'Distance options bar' ? '@critical' : [] }, async () => {
      test.setTimeout(45_000);
      await lintOne(page, 'desktop', surface, surface.name, 'dark');
    });
  }
});

// Surfaces that hang off the page (bars over the page, the calibration dialog anchored to its line) at three zooms.
const ZOOMED = ['Top islands at rest', 'Distance options bar', 'Calibrate scale dialog'];
test.describe('UI lint at zoom levels, desktop', () => {
  let context: BrowserContext;
  let page: Page;
  test.beforeAll(async ({ browser, baseURL }) => {
    ({ context, page } = await editorPage(browser, baseURL!, 'desktop', await planFixture()));
  });
  test.afterAll(async () => { await context?.close(); });
  for (const zoom of [0.56, 1, 5.84]) {
    for (const name of ZOOMED) {
      const surface = UI_SURFACES.find(item => item.name === name)!;
      test(`${name} @${Math.round(zoom * 100)} %`, name === 'Calibrate scale dialog' && zoom === 5.84 ? { tag: '@critical' } : {}, async () => {
        test.setTimeout(60_000);
        await resetChrome(page);
        // The surface opens at 100 %, then the user zooms: anchored dialogs must follow or stay in the window.
        await zoomTo(page, 1);
        const zoomed: UiSurface = { ...surface, open: async p => { await surface.open(p); await zoomTo(p, zoom); } };
        await lintOne(page, 'desktop', zoomed, `${name}@${Math.round(zoom * 100)}`);
        await zoomTo(page, 1);
      });
    }
  }
});
