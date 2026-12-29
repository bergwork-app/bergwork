import { t as tr, locale as pdfLocale, fmt } from '../../../../packages/pdf-editor/src/pdf-editor/i18n.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
const section = (start, end) => src.slice(src.indexOf(start), src.indexOf(end, src.indexOf(start)));

for (const tool of ['batch', 'pageImages']) {
  test(tool + ' reports success only after Android confirms the export and clears progress on cancel', async () => {
    for (const confirmed of [false, true]) {
      const dialog = Promise.withResolvers(), opened = Promise.withResolvers();
      const notices = [], status = {};
      const activeDoc = { id: 'a', name: 'a.pdf', pages: [{}], editVersion: 2, savedEditVersion: 1 };
      const download = (blob, name) => { opened.resolve(name); return dialog.promise; };
      const scope = {
        tr, pdfLocale, fmt,
        shell: { download }, downloadBlob: download, activeDoc, activeDocId: 'a', docs: [activeDoc],
        useCallback: f => f, confirmCarriedContent: async () => true, materializeDocForUtility: async () => new Uint8Array([42]),
        getPdfZipConstructor: async () => class { file() {} async generateAsync() { return new Blob(['zip']); } },
        renderPageImages: async () => [{ name: 'a.png', blob: new Blob(['png']) }], stripExt: () => 'a',
        setUtilityStatus: (key, value) => { status[key] = value; }, showToast: (message, type) => notices.push(type),
        userFacingError: e => { throw e; },
      };
      const run = Function(...Object.keys(scope),
        section('function nativeSavePickerAvailable()', 'function nativeSaveWasCancelled(') +
        section('const runBatch = useCallback(', 'const rebasePendingZoomScroll =') +
        section('const exportPageImages = useCallback(', '// One compression per document') +
        'return { batch: runBatch, pageImages: exportPageImages };')(...Object.values(scope));
      const done = run[tool]({ ids: ['a'], operation: 'strip-meta', indices: [0], format: 'png' });
      assert.equal(await Promise.race([opened.promise, done]), tool === 'batch' ? 'pdf-batch.zip' : 'a.png');
      assert.deepEqual(notices, [], 'still in the Android dialog');
      assert.doesNotMatch(status[tool], /exported/i);
      dialog.resolve(confirmed);
      await done;
      assert.deepEqual(notices, confirmed ? ['success'] : []);
      if (!confirmed) assert.equal(status[tool], '');
      assert.equal(activeDoc.savedEditVersion, 1);
    }
  });
}
