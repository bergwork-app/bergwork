import { expect, it, vi } from 'vitest';
import { EditorController } from '../../../../packages/image-editor/src/ui/controller';
import { guardDocuments } from '../../src-tauri/frontend/guardDocuments';

it('keeps the native close question when a second launch delivers a truncated project', async () => {
  const editor = new EditorController({ chooseImages: async () => [], chooseProject: async () => null,
    saveFile: async () => {}, reportError: vi.fn() }, 'en', 'dark');
  editor.session.createNewProject(8, 8);
  editor.session.addBlankLayer();
  const truncated = (await editor.archive()).slice(0, 97);
  Object.assign(editor.capabilities, { files: { readFile: async () => truncated, recordRecentFile: async () => {} } });
  let close!: (event: { preventDefault(): void }) => Promise<void>;
  const win = { label: 'main', onCloseRequested(handler: typeof close) { close = handler; } };
  const tauri = { window: { getCurrentWindow: () => win, getAllWindows: async () => [win] },
    event: { listen: async () => {} } } as unknown as Window['__TAURI__'];
  const guard = await guardDocuments(tauri, editor.handle(() => {}));
  const preventDefault = vi.fn();
  const closing = close({ preventDefault });
  const question = editor.ui.getState().dialog;
  if (question?.kind !== 'confirm') throw new Error('Missing close question');
  await editor.openHostFiles([{ id: 'bad', name: 'test.fwimg' }]);
  expect(editor.ui.getState().dialog).toBe(question);
  question.resolve('cancel');
  await closing;
  expect(preventDefault).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(editor.ui.getState().dialog?.kind).toBe('alert'));
  editor.showDialog(null);
  const retry = close({ preventDefault });
  expect(editor.ui.getState().dialog?.kind).toBe('confirm');
  editor.showDialog(null);
  await retry;
  expect(preventDefault).toHaveBeenCalledTimes(2);
  editor.session.history.markSaved();
  expect(await guard()).toBe(false);
  editor.destroy();
});
