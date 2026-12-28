import { expect, test } from '@playwright/test';
import { mountForTest } from './helpers';

for (const command of ['upscale', 'removeBackground', 'selectSubject', 'objectSelect']) {
  test(`${command} reads the correct pixels even after the initial command releases its tiles`, async ({ page }) => {
    await mountForTest(page, { profile: 'pro', tileBudgetBytes: 16_384 });
    await page.evaluate(async () => {
      const w = window as any, editor = w.__editorForTests, { session } = editor;
      const load = (path: string) => import(/* @vite-ignore */ '/src/' + path);
      const { Raster } = await load('core/raster.ts');
      const width = 512, height = 32;
      session.createNewProject(width, height);
      const layer = Raster.fromPixels(width, height, 4, new Uint8Array(width * height * 4).fill(83));
      session.insertRaster(layer, 'Paint');
      session.zoomTo(.1);
      await editor.loadAllFeatures();
      await editor.whenFullyResolved();
      await editor.residency.manage(layer);
      await editor.residency.cache.trim();
      if (!layer.hasSwappedTiles) throw new Error('Expected swapped input');
      // Stop at the worker boundary. Ask for the same pixels again, as on a worker restart.
      const check = (rgba: Uint8Array) => {
        if (rgba.length !== width * height * 4 || !rgba.every(value => value === 83)) throw new Error('Wrong source pixels');
      };
      const turn = () => new Promise(resolve => setTimeout(resolve, 50));
      editor.capabilities.models.availableMemoryBytes = async () => { await turn(); return 12e9; };
      editor.capabilities.models.resolveModel = async () => ({ bytes: new Uint8Array(4), cacheHit: true });
      const { genAiInference } = await load('workers/genAiClient.ts');
      genAiInference.upscale = async (_: string, rgba: Uint8Array) => {
        check(rgba);
        return { width: width * 2, height: height * 2, rgba: new Uint8Array(width * height * 16) };
      };
      const mask = new Uint8Array(width * height).fill(255);
      const { subjectInference } = await load('workers/subjectClient.ts');
      subjectInference.infer = async (...args: any[]) => {
        check(args[1]); await turn(); check((await args.at(-1)()).rgba);
        return { mask, componentCount: 1 };
      };
      const { objectSelectInference } = await load('workers/objectSelectClient.ts');
      objectSelectInference.select = async (...args: any[]) => {
        check(args[1]); await turn(); check(args.at(-1)());
        return { mask, width, height };
      };
      const { modelState, objectToolState } = await load('app/objsel/objectSelect.tsx');
      Object.assign(modelState(editor), { phase: 'ready', urls: { encoder: 'x', decoder: 'y' } });
      w.__objectState = objectToolState(session);
    });
    await page.evaluate((name) => {
      const editor = (window as any).__editorForTests;
      if (name !== 'objectSelect') return editor.features[name].run();
      const session = editor.session, tool = editor.canvasView.tools.objectSelect, point = { x: 150, y: 10 };
      session.selectTool(name);
      const event = { session, point, pixel: point, modifiers: { shift: false, option: false } };
      tool.down(event); tool.up(event);
    }, command);
    if (command === 'upscale') await page.getByTestId('upscale-run').click();
    await expect.poll(() => page.evaluate(async (name) => {
      const w = window as any, session = w.__editorForTests.session;
      if (name === 'upscale') return session.activeLayer.raster.width === 1024 || document.querySelector('[role=alert]')?.textContent;
      if (name === 'removeBackground') {
        const { subjectRemovalState } = await import(/* @vite-ignore */ '/src/core/subject/commands.ts' as string);
        const state = subjectRemovalState(session);
        return state.phase === 'ready' || state.error;
      }
      return !!session.selection || w.__objectState.error;
    }, command)).toBe(true);
  });
}
