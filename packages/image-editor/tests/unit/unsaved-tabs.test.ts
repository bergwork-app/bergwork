import { expect, it, vi } from 'vitest';
import { EditorController } from '../../src/ui/controller';

it('protects an inactive modified tab while the selected document remains clean', () => {
  const controller = new EditorController({
    chooseImages: async () => [], chooseProject: async () => null, saveFile: async () => {}, reportError() {},
  }, 'en', 'dark');
  const handle = controller.handle(() => {});
  const first = controller.session;
  first.createNewProject(8, 8);
  first.addBlankLayer();
  controller.workspace.newCanvas()!.session.createNewProject(5, 5);
  controller.session.history.markSaved();
  expect(controller.session.isModified).toBe(false);
  expect(handle.hasUnsavedChanges?.()).toBe(true);
  first.history.markSaved();
  expect(handle.hasUnsavedChanges?.()).toBe(false);
  first.addBlankLayer();
  expect(handle.hasUnsavedChanges?.()).toBe(true);
});

it('routes a window close through Save, Cancel and Don’t Save on the affected tab', async () => {
  const controller = new EditorController({
    chooseImages: async () => [], chooseProject: async () => null,
    saveFile: async () => { throw new Error('disk full'); }, reportError() {},
  }, 'en', 'dark');
  const handle = controller.handle(() => {});
  const first = controller.workspace.current;
  first.session.createNewProject(8, 8);
  first.session.addBlankLayer();
  controller.workspace.newCanvas();
  const close = async (choice: string) => {
    const closing = handle.requestClose!();
    expect(controller.workspace.current).toBe(first);
    const dialog = controller.ui.getState().dialog;
    if (dialog?.kind !== 'confirm') throw new Error('Missing close confirmation');
    dialog.resolve(choice);
    return closing;
  };
  expect(await close('cancel')).toBe(false);
  expect(await close('save')).toBe(false);
  expect(controller.ui.getState().dialog?.kind).toBe('alert');
  controller.showDialog(null);
  expect(await close('discard')).toBe(true);
  expect(controller.workspace.tabs).not.toContain(first);
});

it('blocks restart and close while a clean tab has an active edit or save', async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  const controller = new EditorController({
    chooseImages: async () => [], chooseProject: async () => null, saveFile: async () => pending, reportError() {},
  }, 'en', 'dark');
  const handle = controller.handle(() => {});
  controller.session.createNewProject(8, 8);
  controller.session.history.markSaved();
  controller.session.beginEdit('Layer');
  expect(handle.hasUnsavedChanges!()).toBe(true);
  controller.session.endEdit();
  expect(handle.hasUnsavedChanges!()).toBe(false);
  const saving = controller.save();
  expect(handle.hasUnsavedChanges!()).toBe(true);
  let closed = false;
  const closing = handle.requestClose!().then((result) => { closed = result; });
  await Promise.resolve();
  expect(closed).toBe(false);
  finish();
  await Promise.all([saving, closing]);
  expect(closed).toBe(true);
  expect(handle.hasUnsavedChanges!()).toBe(false);
});

it('waits for a normal Ctrl+S followed by Close without a second question', async () => {
  const controller = new EditorController({
    chooseImages: async () => [], chooseProject: async () => null, saveFile: async () => {}, reportError() {},
  }, 'en', 'dark');
  controller.session.createNewProject(8, 8);
  controller.session.addBlankLayer();
  const writing = controller.save();
  const closing = controller.handle(() => {}).requestClose!();
  await writing;
  expect(await closing).toBe(true);
  expect(controller.ui.getState().dialog).toBeNull();
});

it('can leave a stuck Save on Close without a late close or a second write', async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const saveFile = vi.fn(async () => pending);
  const controller = new EditorController({
    chooseImages: async () => [], chooseProject: async () => null, saveFile, reportError() {},
  }, 'en', 'dark');
  const tab = controller.workspace.current;
  controller.session.createNewProject(8, 8);
  controller.session.addBlankLayer();
  const handle = controller.handle(() => {});
  vi.useFakeTimers();
  try {
    const closing = handle.requestClose!();
    const question = controller.ui.getState().dialog;
    if (question?.kind !== 'confirm') throw new Error('Missing close question');
    question.resolve('save');
    await vi.advanceTimersByTimeAsync(5100);
    expect(saveFile).toHaveBeenCalledOnce();
    const slow = controller.ui.getState().dialog;
    expect(slow).toMatchObject({ kind: 'confirm', title: 'Saving is still in progress' });
    if (slow?.kind !== 'confirm') throw new Error('Missing keep working option');
    slow.resolve('wait');
    await vi.advanceTimersByTimeAsync(5100);
    const stillBusy = controller.ui.getState().dialog;
    if (stillBusy?.kind !== 'confirm') throw new Error('Missing repeated reminder');
    stillBusy.resolve('cancel');
    expect(await closing).toBe(false);
    expect(handle.hasUnsavedChanges!()).toBe(true);
    release();
    await vi.advanceTimersByTimeAsync(1);
    expect(controller.workspace.current).toBe(tab);
    expect(controller.session.isModified).toBe(false);
    expect(saveFile).toHaveBeenCalledOnce();
    expect(await handle.requestClose!()).toBe(true);
  } finally { release(); vi.useRealTimers(); }
});
