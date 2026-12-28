import { expect, it, vi } from 'vitest';
import { EditorController } from '../../src/ui/controller';
import { installRaw } from '../../src/app/rawFeature';

function setup() {
  const editor = new EditorController({ chooseImages: async () => [], chooseProject: async () => null,
    saveFile: async () => {}, reportError: vi.fn() }, 'en', 'dark');
  editor.session.createNewProject(8, 8);
  return editor;
}

const later = [{ label: 'Later', value: 'later', role: 'cancel' as const }];

it('presents dialogs in order, ignores repeated answers and uses the safe option on dismissal', async () => {
  const editor = setup();
  const one = editor.confirm('First', '', later);
  const first = editor.ui.getState().dialog;
  if (first?.kind !== 'confirm') throw new Error('Missing question');
  editor.alert('Second', '');
  const three = editor.confirm('Third', '', later);
  expect(editor.ui.getState().dialog).toBe(first);
  first.resolve('ok');
  expect(await one).toBe('ok');
  first.resolve('later');
  expect(editor.ui.getState().dialog).toMatchObject({ title: 'Second' });
  editor.showDialog(null);
  expect(editor.ui.getState().dialog).toMatchObject({ title: 'Third' });
  editor.showDialog(null);
  expect(await three).toBe('later');
  editor.destroy();
});

it('cancels active and queued questions for a removed tab and drops all remaining requests on teardown', async () => {
  const editor = setup();
  const id = editor.workspace.current.id;
  const first = editor.confirm('Original', '', later);
  const second = editor.confirm('Original too', '', later);
  editor.newCanvasTab(3, 3);
  const other = editor.confirm('Other', '', later);
  editor.workspace.removeTab(id);
  expect(editor.ui.getState().dialog).toMatchObject({ title: 'Other' });
  const last = editor.confirm('Last', '', later);
  editor.destroy();
  expect(editor.ui.getState().dialog).toBeNull();
  expect(await Promise.all([first, second, other, last, editor.confirm('Late', '', later)])).toEqual(Array(5).fill('later'));
});

it('settles each RAW import independently, including a queued import at teardown', async () => {
  const editor = setup();
  installRaw(editor);
  const one = editor.requestRawImportOptions!([]);
  const first = editor.ui.getState().dialog;
  const two = editor.requestRawImportOptions!([]);
  expect(editor.ui.getState().dialog).toBe(first);
  editor.showDialog(null);
  expect(editor.ui.getState().dialog).toMatchObject({ name: 'rawImport' });
  const three = editor.requestRawImportOptions!([]);
  editor.destroy();
  expect(await Promise.all([one, two, three])).toEqual([null, null, null]);
});
