import test from 'node:test';
import assert from 'node:assert/strict';

import { officeSignatureError } from '../../tools/js/viewers/file-validation.js';
import { insertArrowIpc, isArrowFileContainer } from '../../tools/js/viewers/database-formats.js';
import * as arrow from '../../tools/vendor/apache-arrow/apache-arrow-13.0.0.esm.js';
import { initializeIfcApi } from '../../tools/js/viewers/ifc-runtime.js';
import { findMarkdownAsset, normalizeMarkdownAssetPath } from '../../tools/js/viewers/markdown-assets.js';

test('Office packages reject bytes that do not match their container', () => {
  assert.match(officeSignatureError('xlsx', new Uint8Array([1, 2, 3, 4])), /not a valid Office package/);
  assert.equal(officeSignatureError('ods', new Uint8Array([0x50, 0x4b, 0x03, 0x04])), '');
  assert.match(officeSignatureError('xls', new Uint8Array([0x50, 0x4b])), /not a valid Excel workbook/);
});

test('Arrow IPC uses DuckDB-WASM native insertion instead of a missing SQL function', async () => {
  let call;
  const connection = {
    async insertArrowFromIPCStream(bytes, options) { call = { bytes, options }; },
  };
  await insertArrowIpc(connection, new Uint8Array([1, 2, 3]).buffer, 'measurements');
  assert.deepEqual([...call.bytes], [1, 2, 3]);
  assert.deepEqual(call.options, { name: 'measurements', create: true });
});

test('Arrow IPC file containers are converted to streams before DuckDB insertion', async () => {
  const table = arrow.tableFromArrays({ id: [1, 2], city: ['Köln', 'Berlin'] });
  const fileBytes = arrow.tableToIPC(table, 'file');
  assert.equal(isArrowFileContainer(fileBytes), true);
  let inserted;
  const connection = {
    async insertArrowFromIPCStream(bytes) { inserted = arrow.tableFromIPC(bytes); },
  };
  await insertArrowIpc(connection, fileBytes, 'cities');
  assert.deepEqual(inserted.toArray().map(row => row.toJSON()), [
    { id: 1, city: 'Köln' },
    { id: 2, city: 'Berlin' },
  ]);
});

test('IFC initializes the static single-thread runtime', async () => {
  const calls = [];
  const api = {
    SetWasmPath(...args) { calls.push(['path', ...args]); },
    async Init(...args) { calls.push(['init', ...args]); },
  };
  await initializeIfcApi(api, 'https://cdn.example/web-ifc/');
  assert.deepEqual(calls, [
    ['path', 'https://cdn.example/web-ifc/', true],
    ['init', undefined, true],
  ]);
});

test('Markdown resolves relative image paths without treating remote URLs as local', () => {
  const files = [
    { name: 'diagram one.png', webkitRelativePath: 'notes/images/diagram one.png' },
    { name: 'logo.svg', webkitRelativePath: '' },
  ];
  assert.equal(normalizeMarkdownAssetPath('./images/diagram%20one.png?raw=1'), 'images/diagram one.png');
  assert.equal(findMarkdownAsset('./images/diagram%20one.png?raw=1', files), files[0]);
  assert.equal(findMarkdownAsset('assets/logo.svg', files), files[1]);
  assert.equal(findMarkdownAsset('https://example.test/logo.svg', files), null);
});
