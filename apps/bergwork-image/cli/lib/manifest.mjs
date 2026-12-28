// The MCP surface defined once for both servers: the Node one (lib/mcp.mjs) and the app's `--mcp-stdio`
// (crates/agent-mcp reads `mcp/tools.json`, written from here by src-tauri/frontend/vite.config.ts).
import { COMMANDS, toolName } from './commands.mjs';

/** What an agent needs before the first call (long form: apps/bergwork-image/AGENTS-USAGE.md). */
export const INSTRUCTIONS = [
  'berg:work Image: the image editor\'s own engine without its window (same decoders and Export As).',
  'Every tool reads a local image path and writes a new file to `output` (or `outDir`); inputs are never changed and existing outputs are only replaced with force: true.',
  'Common tasks: what is this image = image_info; other format or smaller file = image_convert (quality, stripMetadata); smaller or larger = image_resize (longEdge, width, height or scale); cut out = image_crop (rect x,y,width,height or aspect 16:9); turn = image_rotate; many images at once = image_batch; a look saved in the editor = image_apply_recipe.',
  'Reads PNG, JPEG, WebP, AVIF, TIFF, GIF, camera RAW, PSD (not HEIC: convert it first); writes PNG, JPEG, WebP, AVIF, TIFF.',
  'Not possible here: HEIC input, removing backgrounds, retouching, text, filters without a recipe. A bug in berg:work Image: image_bug_report returns issue text and a link and sends nothing.',
].join(' ');

export const READ_ONLY = new Set(['info', 'bug-report']);
const LOCAL = ' Local path; relative paths resolve against the server\'s working directory.';

export function schemaFor(param) {
  const description = param.type === 'path' || param.type === 'paths' ? `${param.description}${LOCAL}` : param.description;
  switch (param.type) {
    case 'paths': return { type: 'array', items: { type: 'string' }, minItems: 1, description };
    case 'number': return { type: 'number', description };
    case 'boolean': return { type: 'boolean', description };
    case 'enum': return { type: 'string', enum: param.values, description };
    default: return { type: 'string', description };
  }
}

export function toolList() {
  return COMMANDS.map((def) => {
    const required = def.params.filter((param) => param.required).map((param) => param.name);
    return {
      name: toolName(def),
      title: `berg:work Image: ${def.name}`,
      description: `${def.summary} Local paths only; outputs are never overwritten unless force is true.`,
      inputSchema: { type: 'object', properties: Object.fromEntries(def.params.map((param) => [param.name, schemaFor(param)])), ...(required.length ? { required } : {}), additionalProperties: false },
      annotations: { readOnlyHint: READ_ONLY.has(def.name), destructiveHint: false, idempotentHint: READ_ONLY.has(def.name), openWorldHint: false },
    };
  });
}

export const manifest = () => ({ instructions: INSTRUCTIONS, tools: toolList() });
