// The MCP surface defined once for both servers: the Node one (lib/mcp.mjs, zod schemas) and the app's
// `--mcp-stdio` (crates/agent-mcp reads `dist/mcp/tools.json`, written from here by scripts/build-frontend.mjs).
import { COMMANDS, toolName } from './commands.mjs';

/** What an agent needs to know before the first call (MCP `instructions`; long form: apps/bergwork-pdf/AGENTS-USAGE.md). */
export const INSTRUCTIONS = [
  'berg:work PDF: the PDF editor\'s own engine without its window. Every tool reads local PDF paths and writes a new file to `output`; inputs are never changed and existing outputs are only replaced with force: true.',
  'Common tasks: merge PDFs = pdf_merge; pages (rotate, delete, move, extract, split) = pdf_pages with action; black out text = pdf_redact (terms or regex, verified after saving); fill a form = pdf_form_fields, then pdf_fill_form; make a scan searchable = pdf_ocr with output; smaller file = pdf_optimize; page as image = pdf_render (inline: true shows it); password = pdf_protect / pdf_unlock; title, author = pdf_metadata.',
  'Start with pdf_info when you do not know the file (page count, text per page – 0 means a scan –, forms, encryption).',
  'Errors carry a code: refused/unsupported/no-match mean nothing was written; password-required needs password.',
  'Merging refuses PDFs with form fields: flatten them first with pdf_fill_form (values {}, flatten: true). A scan has no text: run pdf_ocr with output before pdf_redact.',
  'Not possible here: signing, watermarks, page numbers, placing new text or images, Office conversion. A bug in berg:work PDF: pdf_bug_report returns issue text and a link and sends nothing.',
].join(' ');

export const READ_ONLY = new Set(['info', 'text', 'form-fields', 'bug-report']);
const LOCAL = ' Local filesystem path; relative paths resolve against the server\'s working directory.';

function schemaFor(param) {
  const description = param.type === 'path' || param.type === 'paths' ? `${param.description}${LOCAL}` : param.description;
  switch (param.type) {
    case 'paths': return { type: 'array', items: { type: 'string' }, minItems: 1, description };
    case 'strings': return { type: 'array', items: { type: 'string' }, description };
    case 'number': return { type: 'number', description };
    case 'boolean': return { type: 'boolean', description };
    case 'enum': return { type: 'string', enum: param.values, description };
    case 'object': return { type: 'object', additionalProperties: { type: ['string', 'number', 'boolean'] }, description };
    case 'keyvalues': return { type: 'object', additionalProperties: { type: 'string' }, description };
    default: return { type: 'string', description };
  }
}

/** `tools/list` entries as plain JSON Schema (no zod: the app's server is Rust). */
export function toolList() {
  return COMMANDS.map((def) => {
    const properties = Object.fromEntries(def.params.map((param) => [param.name, schemaFor(param)]));
    if (def.name === 'render') properties.inline = { type: 'boolean', description: 'Also return the PNGs as image content (at most 4 pages).' };
    const required = def.params.filter((param) => param.required).map((param) => param.name);
    return {
      name: toolName(def),
      title: `berg:work PDF: ${def.name}`,
      description: `${def.summary} Uses the berg:work PDF editor engine headless; local paths only. Outputs are never overwritten unless force is true.`,
      inputSchema: { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false },
      annotations: { readOnlyHint: READ_ONLY.has(def.name), destructiveHint: false, idempotentHint: READ_ONLY.has(def.name), openWorldHint: false },
    };
  });
}

export const manifest = () => ({ instructions: INSTRUCTIONS, tools: toolList() });
