import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HostAdapter } from '../../../../packages/image-editor/contracts';
import { setProduct } from '../../../../packages/image-editor/src/product';
import { EditorController } from '../../../../packages/image-editor/src/ui/controller';
import { NewCanvasSheet } from '../../../../packages/image-editor/src/ui/Dialogs';
import { AboutDialog } from '../../../../packages/image-editor/src/ui/LicensesView';
import { BrandLine } from '../../src/brandLine';

const editor = () => new EditorController({ chooseImages: async () => [], chooseProject: async () => null, saveFile: async () => {}, reportError: vi.fn() } as HostAdapter, 'en', 'dark');
const start = (controller: EditorController) => renderToStaticMarkup(createElement(NewCanvasSheet, { controller, welcome: true }));
const about = (controller: EditorController) => renderToStaticMarkup(createElement(AboutDialog, { controller, close: () => undefined }));
const heading = (html: string) => /<h2[^>]*id="cmp-about-title"[^>]*>(.*?)<\/h2>/.exec(html)![1]!;

describe('the brand in the desktop app', () => {
  afterEach(() => setProduct(undefined));

  it('stands above the New Canvas card and heads the About window, read as "berg:work Image"', () => {
    const controller = editor();
    controller.brand = () => createElement(BrandLine);
    for (const html of [start(controller), heading(about(controller))]) {
      expect(html).toContain('role="img" aria-label="berg:work Image"');
      expect(html).toContain('class="bw-logo"');
      // The picture frame of Image, not another app's mark (packages/ui-bergwork/schliff/brand/brand.test.ts has all three).
      expect(html).toContain('d="M72 166L106 130L130 154L148 138L184 168"');
      expect(html).toMatch(/berg<i>:<\/i>work<\/strong>.*Image/);
    }
    // File › New shows the same card over an open picture: no brand there.
    expect(renderToStaticMarkup(createElement(NewCanvasSheet, { controller }))).not.toContain('bw-logo');
    controller.destroy();
  });

  it('is passed by the desktop app, with League Spartan from its own files', () => {
    const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
    expect(read('src-tauri/frontend/main.ts')).toContain('brand: () => createElement(BrandLine)');
    expect(read('src-tauri/frontend/main.ts')).toContain("import '@bergwork/ui/schliff/look.css'");
    expect(read('../../packages/ui-bergwork/schliff/look.css')).toContain("@import './fonts.css'");
    expect(read('../../packages/image-editor/src/ui/mountEditor.tsx')).toContain("options.product === 'fernwork' ? null : options.brand");
  });

  it('never shows in Fernwork, in neither place', () => {
    setProduct('fernwork');
    const controller = editor();
    for (const html of [start(controller), about(controller)]) {
      expect(html).not.toContain('bw-logo');
      expect(html.replace(/Compositor by[^<]*/, '')).not.toContain('berg:work');
    }
    controller.destroy();
  });
});
