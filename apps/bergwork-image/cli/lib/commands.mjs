// The operations of the Image CLI and MCP server, defined once: parameters (CLI flags and MCP schemas come from
// them), the steps they send to the engine page (cli/page/entry.ts) and where the output goes.
// File access goes through `io` (lib/io-node.mjs for the CLI; the app's MCP page brings its own over Tauri), so the
// same definitions run in Node and in berg:work Image's `--mcp-stdio` mode.
import * as path from '../../../../packages/ui-bergwork/schliff/agents/paths.mjs';
import { CliError } from './errors.mjs';
import { bugReport } from '../../../../packages/ui-bergwork/schliff/agents/report.ts';

let io = null;
/** Sets the file access of the command layer (call once before running a command). */
export function useIo(next) { io = next; }

export const FORMATS = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', webp: 'webp', avif: 'avif', tif: 'tiff', tiff: 'tiff' };
const EXT = { png: '.png', jpeg: '.jpg', webp: '.webp', avif: '.avif', tiff: '.tif' };

const file = { name: 'file', type: 'path', positional: true, required: true, description: 'Input image (PNG, JPEG, WebP, AVIF, TIFF, GIF, camera RAW, PSD or .fwimg; not HEIC).' };
const output = { name: 'output', type: 'path', short: 'o', required: true, description: 'Output image; its extension picks the format unless format is given (.png .jpg .webp .avif .tif).' };
const force = { name: 'force', type: 'boolean', short: 'f', description: 'Overwrite an existing output file.' };
const format = { name: 'format', type: 'enum', values: ['png', 'jpeg', 'webp', 'avif', 'tiff'], description: 'Output format (default: from the output extension).' };
const quality = { name: 'quality', type: 'number', description: 'JPEG, WebP, AVIF quality 0–100 (default 85, AVIF 75).' };
const lossless = { name: 'lossless', type: 'boolean', description: 'WebP: lossless.' };
const stripMetadata = { name: 'stripMetadata', type: 'boolean', description: 'Write no colour profile and no resolution (creator fields are never copied).' };
const matte = { name: 'matte', type: 'string', description: 'Colour under transparent pixels for JPEG, e.g. #ffffff (default white).' };
const exportParams = [format, quality, lossless, stripMetadata, matte, output, force];

const ratio = (value, name) => {
  const m = /^(\d+(?:\.\d+)?)\s*[:x/]\s*(\d+(?:\.\d+)?)$/.exec(String(value ?? ''));
  if (!m || !(Number(m[1]) > 0) || !(Number(m[2]) > 0)) throw new CliError('bad-argument', `${name} must look like 16:9`);
  return { width: Number(m[1]), height: Number(m[2]) };
};
const rect = (value) => {
  const parts = String(value ?? '').split(/[ ,]+/).map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n)) || parts[2] < 1 || parts[3] < 1) throw new CliError('bad-argument', 'rect must be x,y,width,height in pixels');
  return { x: parts[0], y: parts[1], width: parts[2], height: parts[3] };
};

function exportOptions(args) {
  const target = io.resolve(args.output);
  const fmt = args.format || FORMATS[path.extname(target).slice(1).toLowerCase()];
  if (!fmt) throw new CliError('bad-argument', `Cannot tell the format from ${path.basename(target)}: pass format (png, jpeg, webp, avif, tiff)`);
  if (args.quality != null && !(args.quality >= 0 && args.quality <= 100)) throw new CliError('bad-argument', 'quality must be 0–100');
  return { target, options: { format: fmt, ...(args.quality != null ? { quality: args.quality / 100 } : {}), ...(args.lossless ? { lossless: true } : {}), ...(args.stripMetadata ? { keepMetadata: false } : {}), ...(args.matte ? { matte: args.matte } : {}) } };
}

/** Runs steps on one image and writes the result (never over an existing file without force). */
async function processTo(engine, input, steps, args) {
  const { target, options } = exportOptions(args);
  if (!args.force && await io.exists(target)) throw new CliError('output-exists', `${target} exists (pass force to overwrite)`);
  if (io.resolve(input) === target) throw new CliError('bad-argument', 'The output must not be the input file');
  const result = await engine.run('process', { steps, export: options }, input);
  const { base64, ...meta } = result.output;
  await io.writeBase64(target, base64);
  return { input: { path: io.resolve(input), ...result.source }, output: { path: target, ...meta } };
}

const resizeStep = (args) => {
  const given = ['longEdge', 'width', 'height', 'scale'].filter((key) => args[key] != null);
  if (given.length !== 1) throw new CliError('bad-argument', 'resize needs exactly one of longEdge, width, height, scale');
  if (args.scale != null) {
    if (!(args.scale > 0 && args.scale <= 8)) throw new CliError('bad-argument', 'scale must be between 0 and 8');
    return { kind: 'scale', factor: args.scale };
  }
  const pixels = args[given[0]];
  if (!(pixels >= 1 && pixels <= 30000)) throw new CliError('bad-argument', `${given[0]} must be 1–30000 pixels`);
  return { kind: 'resize', mode: given[0], pixels: Math.round(pixels) };
};

export const COMMANDS = [
  {
    name: 'info',
    summary: 'Format, size in pixels, resolution, layers of an image.',
    params: [file],
    run: (engine, args) => engine.run('info', {}, args.file),
  },
  {
    name: 'convert',
    summary: 'Save as another format (PNG, JPEG, WebP, AVIF, TIFF) through the editor\'s Export As.',
    params: [file, ...exportParams],
    run: (engine, args) => processTo(engine, args.file, [], args),
  },
  {
    name: 'resize',
    summary: 'Make an image smaller or larger: long edge, width or height in pixels (aspect kept), or a scale factor.',
    params: [file, { name: 'longEdge', type: 'number', description: 'Long edge in pixels.' }, { name: 'width', type: 'number', description: 'Width in pixels.' },
      { name: 'height', type: 'number', description: 'Height in pixels.' }, { name: 'scale', type: 'number', description: 'Factor, e.g. 0.5.' }, ...exportParams],
    run: (engine, args) => processTo(engine, args.file, [resizeStep(args)], args),
  },
  {
    name: 'crop',
    summary: 'Crop to a rectangle (x,y,width,height) or, centred, to an aspect ratio such as 16:9 or 1:1.',
    params: [file, { name: 'rect', type: 'string', description: 'x,y,width,height in pixels from the top left.' },
      { name: 'aspect', type: 'string', description: 'Centred crop to this ratio, e.g. 16:9, 4:5, 1:1.' }, ...exportParams],
    run(engine, args) {
      if ((args.rect == null) === (args.aspect == null)) throw new CliError('bad-argument', 'crop needs either rect or aspect');
      const step = args.rect != null ? { kind: 'crop', ...rect(args.rect) } : { kind: 'aspect', ...ratio(args.aspect, 'aspect') };
      return processTo(engine, args.file, [step], args);
    },
  },
  {
    name: 'rotate',
    summary: 'Rotate the whole image by 90, 180 or 270 degrees clockwise.',
    params: [file, { name: 'angle', type: 'enum', values: ['90', '180', '270'], required: true, description: 'Degrees clockwise.' }, ...exportParams],
    run: (engine, args) => processTo(engine, args.file, [{ kind: 'rotate', angle: Number(args.angle) }], args),
  },
  {
    name: 'apply-recipe',
    tool: 'image_apply_recipe',
    summary: 'Apply a recipe saved in the editor (.fwrecipe: filters, adjustments, crop, size) and export.',
    params: [file, { name: 'recipe', type: 'path', required: true, description: 'Recipe file (.fwrecipe) from File › Recipes in berg:work Image.' }, ...exportParams],
    async run(engine, args) {
      const text = await io.readText(io.resolve(args.recipe)).catch((error) => { throw new CliError('input-unreadable', `Cannot read the recipe: ${error.message ?? error}`); });
      return processTo(engine, args.file, [{ kind: 'recipe', text }], args);
    },
  },
  {
    name: 'batch',
    summary: 'The same steps for many images: optional crop to an aspect, resize, recipe; one output per input in a folder.',
    params: [{ name: 'files', type: 'paths', positional: true, required: true, description: 'Input images.' },
      { name: 'outDir', type: 'path', required: true, description: 'Folder for the outputs (created if missing).' },
      { name: 'format', type: 'enum', values: ['png', 'jpeg', 'webp', 'avif', 'tiff'], required: true, description: 'Output format.' },
      { name: 'aspect', type: 'string', description: 'Centred crop to this ratio first, e.g. 1:1.' },
      { name: 'longEdge', type: 'number', description: 'Then resize: long edge in pixels.' },
      { name: 'recipe', type: 'path', description: 'Then apply this recipe (.fwrecipe).' },
      { name: 'suffix', type: 'string', description: 'Added to each file name before the extension, e.g. -web.' },
      quality, stripMetadata, force],
    async run(engine, args) {
      const steps = [];
      if (args.aspect) steps.push({ kind: 'aspect', ...ratio(args.aspect, 'aspect') });
      if (args.longEdge != null) steps.push(resizeStep({ longEdge: args.longEdge }));
      if (args.recipe) steps.push({ kind: 'recipe', text: await io.readText(io.resolve(args.recipe)) });
      const results = [];
      for (const input of args.files) {
        const name = `${path.basename(input).replace(/\.[^.]+$/, '')}${args.suffix ?? ''}${EXT[args.format]}`;
        try {
          results.push({ ok: true, ...(await processTo(engine, input, steps, { ...args, output: path.join(args.outDir, name) })) });
        } catch (error) {
          results.push({ ok: false, input: io.resolve(input), error: { code: error.code || 'engine-error', message: error.message } });
        }
      }
      return { done: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
    },
  },
  {
    name: 'bug-report',
    tool: 'image_bug_report',
    summary: 'Issue text and a link to the prefilled issue form of the public repository (version, commit, platform; with a file only its format and size). Sends nothing.',
    params: [{ name: 'summary', type: 'string', description: 'What happened, in one sentence, without names of customers or files.' },
      { name: 'steps', type: 'string', description: 'Steps (CLI commands) that reproduce it.' },
      { name: 'file', type: 'path', description: 'The image that shows the bug: only its format, size and layer count go in.' }],
    async run(engine, args) {
      let image;
      if (args.file) {
        try {
          const info = await engine.run('info', {}, args.file);
          image = { format: info.format, bytes: info.bytes, width: info.width, height: info.height, layers: info.layers };
        } catch (error) {
          image = { openError: error?.code || 'engine-error' };
        }
      }
      const report = bugReport({
        product: 'Image', version: await io.version(), commit: io.commit(), platform: io.platform(), surface: io.surface(),
        summary: args.summary, steps: args.steps, settings: io.settings(),
        ...(image ? { extra: { image } } : {}),
      });
      return { ...report, sent: false, next: 'Nothing was sent. Show the user the text and issueUrl; search searchUrl for an existing issue first.' };
    },
  },
];

export const commandByName = new Map(COMMANDS.map((item) => [item.name, item]));
export const toolName = (def) => def.tool || `image_${def.name.replace(/-/g, '_')}`;
