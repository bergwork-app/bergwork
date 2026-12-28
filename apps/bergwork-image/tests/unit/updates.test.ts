import { afterEach, expect, it, vi } from 'vitest';
import { EditorController } from '../../../../packages/image-editor/src/ui/controller';
import { startUpdates } from '../../src-tauri/frontend/updates';
import type { UpdateQuestion } from '../../src-tauri/frontend/updateWindow';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

async function ready(check?: () => boolean, editor?: ReturnType<EditorController['handle']>, start = startUpdates) {
  vi.useFakeTimers();
  let click!: () => Promise<void>;
  const button = { style: {}, textContent: '', disabled: false, remove() {}, setAttribute() {},
    addEventListener(_type: string, handler: typeof click) { click = handler; } };
  const stage = { inert: false };
  vi.stubGlobal('document', { body: { append() {}, children: [stage, button] }, createElement: () => button,
    addEventListener() {}, removeEventListener() {} });
  let modified = false;
  const invoke = vi.fn(async (_command: string): Promise<unknown> => ({ supported: true, ready: { version: '2', notes: { en: '', de: '' } } }));
  const ask = vi.fn(async (_question: UpdateQuestion) => true);
  const tell = vi.fn(async (_text: string) => 'Ok');
  const dialog = { ask, tell, message: tell };
  // The window with a choice asks, the one without tells.
  const show = async (question: UpdateQuestion) => question.later ? ask(question) : Boolean(await tell(question.text ?? question.notes));
  const tauri = { core: { invoke }, dialog } as unknown as Window['__TAURI__'];
  await start(tauri, check ?? (() => modified), editor, show);
  return { invoke, dialog, button, stage, click, edit: () => { modified = true; } };
}

it('rechecks all documents after the restart question', async () => {
  const { invoke, dialog, click, edit } = await ready();
  dialog.ask.mockImplementationOnce(async () => { edit(); return true; });
  await click();
  expect(invoke).not.toHaveBeenCalledWith('update_install');
  expect(dialog.tell).toHaveBeenCalledOnce();
});

it('allows the confirmed restart when all documents remain safe', async () => {
  const { invoke, click } = await ready();
  await click();
  expect(invoke).toHaveBeenCalledWith('update_install');
});

it('blocks restart when only a background project has unsaved changes', async () => {
  const editor = new EditorController({
    chooseImages: async () => [], chooseProject: async () => null, saveFile: async () => {}, reportError() {},
  }, 'en', 'dark');
  editor.session.createNewProject(6, 6);
  editor.session.addBlankLayer();
  editor.newCanvasTab(3, 3);
  editor.session.history.markSaved();
  expect(editor.session.isModified).toBe(false);
  const { invoke, dialog, click } = await ready(editor.handle(() => {}).hasUnsavedChanges);
  await click();
  expect(invoke).not.toHaveBeenCalledWith('update_install');
  expect(dialog.ask).not.toHaveBeenCalled();
  expect(dialog.tell).toHaveBeenCalledOnce();
});

it.each([true, false])('keeps a second launch out of the restart dialog (accepted %s)', async (accept) => {
  const editor = new EditorController({ chooseImages: async () => [], chooseProject: async () => null,
    saveFile: async () => {}, reportError: vi.fn() }, 'en', 'dark');
  editor.session.createNewProject(4, 4, 'ALPHA');
  editor.session.history.markSaved();
  const archive = await editor.archive();
  const readFile = vi.fn(async () => archive);
  Object.assign(editor.capabilities, { files: { readFile, recordRecentFile: async () => {} } });
  const handle = editor.handle(() => {});
  const { dialog, click, invoke } = await ready(handle.hasUnsavedChanges, handle);
  dialog.ask.mockImplementationOnce(async () => {
    await editor.openHostFiles([{ id: 'b', name: 'BETA.fwimg' }]);
    expect(readFile).not.toHaveBeenCalled();
    return accept;
  });
  await click();
  expect(readFile).toHaveBeenCalledTimes(accept ? 0 : 1);
  expect(invoke).toHaveBeenCalledTimes(accept ? 2 : 1);
  editor.destroy();
});

/** A restart that stays open until `end` is called: the installer waits for a virus scanner, or never starts. */
function hangingInstall(invoke: Awaited<ReturnType<typeof ready>>['invoke']) {
  let end!: { resolve: (value?: unknown) => void; reject: (reason: Error) => void };
  invoke.mockImplementation((command) => command === 'update_install'
    ? new Promise((resolve, reject) => { end = { resolve, reject }; }) : Promise.resolve(null));
  return () => end;
}

it('says that it restarts, then that it takes long, and takes no input meanwhile', async () => {
  const { invoke, button, stage, click } = await ready();
  hangingInstall(invoke);
  void click();
  await vi.advanceTimersByTimeAsync(0);
  expect(button).toMatchObject({ textContent: 'Restarting …', disabled: true });
  expect(stage.inert).toBe(true);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(button.textContent).toBe('The restart is taking unusually long. Close Image and open it again.');
  await click();
  expect(invoke.mock.calls.filter(([command]) => command === 'update_install')).toHaveLength(1);
});

it.each(['resolve', 'reject'] as const)('frees the button when a hanging restart comes back (%s)', async (way) => {
  const { invoke, dialog, button, stage, click } = await ready();
  const end = hangingInstall(invoke);
  const done = click();
  await vi.advanceTimersByTimeAsync(25_000);
  end()[way](new Error('os error 5'));
  await done;
  expect(button).toMatchObject({ disabled: false, textContent: way === 'reject' ? 'Update ready – restart' : 'That did not work. Please click again.' });
  expect(stage.inert).toBe(false);
  expect(dialog.tell).toHaveBeenCalledTimes(way === 'reject' ? 1 : 0);
  void click();
  await vi.advanceTimersByTimeAsync(0);
  expect(button.textContent).toBe('Restarting …');
});

it('asks about unsaved work again before a second attempt', async () => {
  const { invoke, dialog, click, edit } = await ready();
  invoke.mockImplementationOnce(async () => { throw new Error('os error 5'); });
  await click();
  edit();
  await click();
  expect(invoke.mock.calls.filter(([command]) => command === 'update_install')).toHaveLength(1);
  expect(dialog.tell).toHaveBeenLastCalledWith(expect.stringContaining('save your changes'));
});

it('lets the window close once the restart takes long, as the notice asks for', async () => {
  const editor = new EditorController({ chooseImages: async () => [], chooseProject: async () => null,
    saveFile: async () => {}, reportError: vi.fn() }, 'en', 'dark');
  const handle = editor.handle(() => {});
  const { invoke, click } = await ready(handle.hasUnsavedChanges, handle);
  hangingInstall(invoke);
  void click();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(await handle.requestClose?.()).toBe(true);
  editor.destroy();
});

it('stays as it is after Later', async () => {
  const { invoke, dialog, button, click } = await ready();
  dialog.ask.mockResolvedValueOnce(false);
  await click();
  expect(invoke).not.toHaveBeenCalledWith('update_install');
  expect(button.textContent).toBe('Update ready – restart');
});

it('says so after a window that fails', async () => {
  const { invoke, dialog, button, click } = await ready();
  dialog.ask.mockRejectedValueOnce(new Error('no window'));
  await click();
  expect(invoke).not.toHaveBeenCalledWith('update_install');
  expect(button).toMatchObject({ textContent: 'That did not work. Please click again.', disabled: false });
});

it('says that it is busy while files are opening', async () => {
  const { dialog, button, click } = await ready(undefined, { deferFileOpens: () => null } as never);
  await click();
  expect(dialog.ask).not.toHaveBeenCalled();
  expect(button.textContent).toBe('Image is busy right now. Please click again in a moment.');
  await vi.advanceTimersByTimeAsync(5000);
  expect(button.textContent).toBe('Update ready – restart');
});

it('asks in German on a German system', async () => {
  const language = Object.getOwnPropertyDescriptor(navigator, 'language')!;
  Object.defineProperty(navigator, 'language', { value: 'de-DE', configurable: true });
  vi.resetModules();
  try {
    const german = await import('../../src-tauri/frontend/updates');
    const { invoke, dialog, click } = await ready(undefined, undefined, german.startUpdates);
    await click();
    expect(dialog.ask).toHaveBeenCalledWith(expect.objectContaining({ confirm: 'Jetzt neu starten', later: 'Später' }));
    expect(invoke).toHaveBeenCalledWith('update_install');
  } finally { Object.defineProperty(navigator, 'language', language); vi.resetModules(); }
});
