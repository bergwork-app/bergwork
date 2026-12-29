import { t as tr } from '../../../../packages/pdf-editor/src/pdf-editor/i18n.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const shell = readFileSync(new URL('../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');
const start = shell.indexOf('const paste = event =>', shell.indexOf('const clipboardHandlersRef'));
const body = shell.slice(start, shell.indexOf('const duplicate = event =>', start));

test('only an empty trusted paste on the same writable page requests the desktop picture', async () => {
  const pasted = [], reads = [], text = [];
  const runtime = { ready: true }, livePdfRuntimeRef = { current: runtime };
  const page = { id: 'a' }, pic = new File(['picture'], 'clip.png', { type: 'image/png' });
  const deps = {
    livePdfRuntimeRef, fileList: Array.from, acceptsImage: f => f.type === 'image/png',
    relevant: event => !event.editing, mime: 'private', clipboardTokenRef: { current: null },
    placementInView: () => ({ page, at: { x: 10, y: 20 } }),
    shell: { desktop: { readClipboardImage: async () => { reads.push(1); return pic; } } },
    placeImageFiles: (p, at, files) => pasted.push([p, at, ...files]),
    pageDimensions: () => ({ width: 400, height: 600 }), clamp: v => v,
    appendAnnotation: (_, a) => text.push(a.text),
  };
  const paste = Function(...Object.keys(deps), body + 'return paste;')(...Object.values(deps));
  const event = { isTrusted: true, preventDefault() {}, clipboardData: { files: [], getData: () => '' } };
  paste({ ...event, isTrusted: false });
  paste({ ...event, editing: true });
  runtime.readOnly = true;
  paste(event);
  runtime.readOnly = false;
  paste({ ...event, clipboardData: { files: [], getData: type => type === 'text/plain' ? 'Text' : '' } });
  paste({ ...event, clipboardData: { files: [pic] } });
  assert.deepEqual(text, ['Text']);
  assert.equal(reads.length, 0);
  assert.equal(pasted.length, 1);
  paste(event);
  await new Promise(setImmediate);
  assert.deepEqual(pasted[1], [page, { x: 10, y: 20 }, pic]);
  paste(event);
  livePdfRuntimeRef.current = { ready: true };
  await new Promise(setImmediate);
  assert.equal(reads.length, 2);
  assert.equal(pasted.length, 2);
});

test('picture replacement never reads on selection, only on the explicit menu action', async () => {
  const calls = [], target = {}, file = new File(['image'], 'image.png');
  const scope = {
    tr, shell: { desktop: { readClipboardImage: async () => { calls.push('read'); return file; } } },
    navigator: { clipboard: { read: async () => { throw Error('web read'); } },
      permissions: { query: async () => ({ state: 'denied' }) } },
    selectedPictureId: 'selected', disposed: false, setClipboardPicture: value => calls.push(value),
    target, replaceImageFromFile: (t, f) => calls.push([t, f]), title: '', disabled: false, frameReason: '',
  };
  const make = code => Function(...Object.keys(scope), code)(...Object.values(scope));
  const checkAt = shell.indexOf('const check = async', shell.indexOf('const selectedPictureId ='));
  await make(shell.slice(checkAt, shell.indexOf('void check();', checkAt)) + 'return check()');
  assert.deepEqual(calls, [true]);
  const item = shell.indexOf("{ id: 'paste-clipboard-image'");
  const menu = make('return ' + shell.slice(item, shell.indexOf('] : []),', item)));
  assert.deepEqual(calls, [true]);
  await menu.run();
  assert.deepEqual(calls, [true, 'read', [target, file]]);
});
