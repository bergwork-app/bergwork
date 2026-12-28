// The in-page side of the berg:work Image CLI: one EditorController mounted in a headless page (as mountEditor does
// in the app), so every operation goes through the editor's own code: opening through the batch/import decoders
// (`openBatchFile`: images, HEIC, RAW, PSD, .fwimg), canvas commands of the Image menu (`cropDocument`,
// `rotateCanvasDocument`, `resizeImage`), recipes (`applyRecipeToLayers`, `cropToAspect`) and the one export entry point
// Export As uses (`editorBatchServices(...).export` → `controller.exportFiles`). Node (cli/lib/engine-host.mjs) calls
// `window.BW.run(op, params)`; inputs come from the local server, outputs go back as base64.

import '@bergwork/ui/styles.css';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { createElement } from 'react';
import { EditorController } from '../../../../packages/image-editor/src/ui/controller';
import { EditorRoot } from '../../../../packages/image-editor/src/ui/EditorRoot';
import { installFeatures } from '../../../../packages/image-editor/src/app/features';
import { profileFor } from '../../../../packages/image-editor/src/app/profiles';
import { createBrowserHost } from '../../../../packages/image-editor/src/platform/browserHost';
import { editorBatchServices, openBatchFile } from '../../../../packages/image-editor/src/app/batch/services';
import { fileBaseName, sniffImage } from '../../../../packages/image-editor/src/io/imageImport';
import { cropDocument, resizeImage } from '../../../../packages/image-editor/src/core/canvasOps';
import { rotateCanvasDocument } from '../../../../packages/image-editor/src/core/imageCommands';
import { applyRecipeToLayers, cropToAspect, parseRecipe, resizedSize, acceptsRecipe } from '../../../../packages/image-editor/src/core/recipes';
import { flattenTarget } from '../../../../packages/image-editor/src/io/batch';
import type { CanvasDocument } from '../../../../packages/image-editor/src/core/document';
import type { ExportFormat } from '../../../../packages/image-editor/src/io/exportEncode';
import type { ExportRequest } from '../../../../packages/image-editor/src/io/exportPlan';

interface Input { url: string; name: string }
type Step =
  | { kind: 'crop'; x: number; y: number; width: number; height: number }
  | { kind: 'aspect'; width: number; height: number }
  | { kind: 'rotate'; angle: 90 | 180 | 270 }
  | { kind: 'resize'; mode: 'longEdge' | 'width' | 'height'; pixels: number }
  | { kind: 'scale'; factor: number }
  | { kind: 'recipe'; text: string };
interface ExportOptions { format: ExportFormat; quality?: number; lossless?: boolean; keepMetadata?: boolean; matte?: string }

class OpError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

let controller: EditorController | null = null;
async function editor(): Promise<EditorController> {
  if (controller) return controller;
  const next = new EditorController(createBrowserHost(), 'en', 'dark', profileFor('pro'));
  installFeatures(next, next.profile);
  // Mounted like mountEditor does: the export renderer is the canvas compositor, which needs a drawn canvas.
  const container = document.createElement('div');
  container.style.cssText = 'width:1000px;height:800px;position:relative;overflow:hidden';
  document.body.append(container);
  flushSync(() => createRoot(container).render(createElement(EditorRoot, { controller: next })));
  void next.startRecovery();
  await next.whenRecoveryReady();
  controller = next;
  return next;
}

async function open(input: Input): Promise<{ document: CanvasDocument; bytes: Uint8Array }> {
  const response = await fetch(input.url);
  if (!response.ok) throw new OpError('input-unreadable', `Cannot read ${input.name}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  // HEIC: the headless page has no decoder (the desktop app's codec host is missing here) – say so, not „not an image“
  if (sniffImage(bytes) === 'image/heic') throw new OpError('unsupported', 'HEIC cannot be opened here yet. Convert it to JPEG or PNG first (for example with heif-convert), then run the tool on that file.');
  try {
    const document = await openBatchFile(await editor(), input.name, new Blob([bytes]));
    return { document, bytes };
  } catch (error) {
    throw new OpError('not-image', error instanceof Error ? error.message : String(error));
  }
}

const formatOf = (name: string, bytes: Uint8Array) => sniffImage(bytes)
  ?? (/\.ps[db]$/i.test(name) ? 'image/vnd.adobe.photoshop' : /\.(fwimg|zip)$/i.test(name) ? 'application/x-fwimg' : 'unknown');

function rectWithin(document: CanvasDocument, step: Extract<Step, { kind: 'crop' }>) {
  const x = Math.max(0, Math.round(step.x)), y = Math.max(0, Math.round(step.y));
  const width = Math.min(document.width - x, Math.round(step.width)), height = Math.min(document.height - y, Math.round(step.height));
  if (width < 1 || height < 1) throw new OpError('bad-argument', `The crop rectangle lies outside the ${document.width} × ${document.height} image`);
  return { x, y, width, height };
}

async function applyStep(document: CanvasDocument, step: Step): Promise<CanvasDocument> {
  switch (step.kind) {
    case 'crop': return cropDocument(document, rectWithin(document, step));
    case 'aspect': return cropToAspect(document, { width: step.width, height: step.height });
    case 'rotate': {
      let out = document;
      for (let turns = step.angle / 90; turns > 0; turns--) out = rotateCanvasDocument(out, true);
      return out;
    }
    case 'resize': {
      const size = resizedSize(document.width, document.height, { mode: step.mode, pixels: step.pixels });
      return resizeImage(document, size.width, size.height, document.resolution);
    }
    case 'scale': {
      const width = Math.max(1, Math.round(document.width * step.factor)), height = Math.max(1, Math.round(document.height * step.factor));
      return resizeImage(document, width, height, document.resolution);
    }
    case 'recipe': {
      const recipe = parseRecipe(step.text);
      let out = document;
      if (recipe.steps.length) {
        // A recipe goes on the image layer; a layered file is flattened first, as the batch export does.
        let layer = out.layers.length === 1 && acceptsRecipe(out.layers[0]!) ? out.layers[0]! : null;
        if (!layer) {
          out = await flattenTarget(out, { kind: 'document' }, await (await editor()).exportRenderer(), false);
          layer = out.layers[0]!;
        }
        const applied = applyRecipeToLayers(out, [layer.id], recipe);
        if (!applied.applied.length) throw new OpError('refused', applied.skipped[0]?.reason ?? 'The recipe could not be applied.');
        out = applied.document;
      }
      if (recipe.crop) out = cropToAspect(out, recipe.crop);
      if (recipe.resize) {
        const size = resizedSize(out.width, out.height, recipe.resize);
        out = resizeImage(out, size.width, size.height, out.resolution);
      }
      return out;
    }
  }
}

function matteOf(value?: string) {
  if (!value) return undefined;
  const hex = /^#?([0-9a-f]{6})$/i.exec(value)?.[1];
  if (!hex) throw new OpError('bad-argument', `matte must be a colour like #ffffff, not ${value}`);
  const n = parseInt(hex, 16);
  return { red: ((n >> 16) & 255) / 255, green: ((n >> 8) & 255) / 255, blue: (n & 255) / 255 };
}

async function exportDocument(document: CanvasDocument, name: string, options: ExportOptions) {
  const c = await editor();
  const matte = matteOf(options.matte);
  const request: ExportRequest = {
    targets: [{ kind: 'document' }], format: options.format, baseName: name,
    ...(options.quality !== undefined ? { quality: options.quality } : {}),
    ...(options.lossless ? { lossless: true } : {}),
    ...(matte ? { matte } : {}),
    // Export As: colour profile and resolution stay, creator/copyright fields only on request (none by default)
    metadata: { colorProfile: options.keepMetadata === false ? 'strip' : 'embed', resolution: options.keepMetadata !== false, info: null },
  };
  const services = editorBatchServices(c, { write: async (name: string) => name } as never, null);
  const [file] = await services.export(document, request, new AbortController().signal);
  if (!file) throw new OpError('engine-error', 'The export produced no file');
  let binary = '';
  for (let at = 0; at < file.bytes.length; at += 0x8000) binary += String.fromCharCode(...file.bytes.subarray(at, at + 0x8000));
  return { mime: file.mime, width: file.width, height: file.height, bitDepth: file.bitDepth, bytes: file.bytes.length, base64: btoa(binary) };
}

const OPS = {
  async info({ input }: { input: Input }) {
    const { document, bytes } = await open(input);
    return {
      format: formatOf(input.name, bytes), bytes: bytes.length, width: document.width, height: document.height,
      resolution: document.resolution, layers: document.layers.length, artboards: document.artboards?.length ?? 0,
    };
  },
  async process({ input, steps, export: options }: { input: Input; steps: Step[]; export: ExportOptions }) {
    const { document: source } = await open(input);
    let document = source;
    for (const step of steps) document = await applyStep(document, step);
    const output = await exportDocument(document, fileBaseName(input.name), options);
    return { source: { width: source.width, height: source.height }, output };
  },
};

async function run(name: keyof typeof OPS, params: never) {
  try {
    const op = OPS[name];
    if (!op) throw new OpError('bad-argument', `Unknown operation ${String(name)}`);
    return { ok: true, result: await op(params) };
  } catch (error) {
    const code = error instanceof OpError ? error.code : 'engine-error';
    return { ok: false, error: { code, message: error instanceof Error ? error.message : String(error) } };
  }
}

(window as unknown as { BW: unknown }).BW = { run };

export { run };
