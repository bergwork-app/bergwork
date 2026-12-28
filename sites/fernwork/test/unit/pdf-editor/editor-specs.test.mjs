// No spec of the PDF editor may be missing from the full PDF set (test/support/editor-specs.mjs).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { editorSpecs, isEditorSpec, NOT_THE_EDITOR } from '../../support/editor-specs.mjs';

const site = path.resolve(import.meta.dirname, '../../..'), dir = path.join(site, 'test', 'e2e');
const all = readdirSync(dir).filter(name => name.endsWith('.spec.ts')), set = new Set(editorSpecs(site));

test('every spec that mentions a PDF is in the full PDF set or says why it is not one of the editor', () => {
  const open = all.filter(name => /pdf/i.test(readFileSync(path.join(dir, name), 'utf8')) && !set.has(name) && !NOT_THE_EDITOR[name.replace('.spec.ts', '')]);
  assert.deepEqual(open, [], 'decide: open the editor the usual way (openPdfTools), or name the spec with a reason in NOT_THE_EDITOR');
  const stale = Object.keys(NOT_THE_EDITOR).filter(name => !all.includes(`${name}.spec.ts`) || set.has(`${name}.spec.ts`));
  assert.deepEqual(stale, [], 'gone, or the editor uses it now: take it out of NOT_THE_EDITOR');
});

test('the set goes by content, not by name', () => {
  for (const name of ['live-edit-operation-matrix', 'true-edit-diagnostics', 'forms', 'pages', 'usability-navigation', 'pdf-everyday-text']) assert.ok(set.has(`${name}.spec.ts`), name);
  assert.ok(all.filter(name => /pdf/i.test(name)).every(name => set.has(name)), 'nothing of the old set is lost');
  assert.equal(isEditorSpec('new.spec.ts', "import { openPdfTools } from './util';"), true);
  assert.equal(isEditorSpec('new.spec.ts', "await page.locator('.oo-pdf-sheet').click();"), true);
  assert.equal(isEditorSpec('new.spec.ts', "import { start } from './support/start';", name => (name === 'support/start' ? 'await openPdfTools(page)' : '')), true);
  assert.equal(isEditorSpec('calc.spec.ts', "await page.goto('/tools/calculator');"), false);
});
