import { expect, it, vi } from 'vitest';
import { EditorController } from '../../src/ui/controller';

async function setup() {
  const editor = new EditorController({ chooseImages: async () => [], chooseProject: async () => null,
    saveFile: async () => {}, reportError: vi.fn() }, 'en', 'dark');
  editor.session.createNewProject(6, 6, 'ALPHA');
  const archive = await editor.archive();
  editor.session.addBlankLayer();
  const readFile = vi.fn(async () => archive);
  Object.assign(editor.capabilities, { files: { readFile, recordRecentFile: async () => {} } });
  return { editor, alpha: editor.workspace.current, readFile };
}

const beta = [{ id: 'beta', name: 'BETA.fwimg' }];

it.each(['cancel', 'discard'])('keeps ALPHA visible and defers the second launch through window close (%s)', async (answer) => {
  const { editor, alpha, readFile } = await setup();
  const closing = editor.handle(() => {}).requestClose!();
  const question = editor.ui.getState().dialog;
  if (question?.kind !== 'confirm') throw new Error('Missing close question');
  await editor.openHostFiles(beta);
  expect(editor.workspace.current).toBe(alpha);
  expect(readFile).not.toHaveBeenCalled();
  expect(question.title).toContain('ALPHA');
  question.resolve(answer);
  expect(await closing).toBe(answer === 'discard');
  if (answer === 'cancel') {
    await vi.waitFor(() => expect(editor.session.projectName).toBe('BETA'));
    expect(alpha.session.isModified).toBe(true);
    expect(readFile).toHaveBeenCalledOnce();
  } else {
    expect(readFile).not.toHaveBeenCalled();
    expect(editor.workspace.tabs).not.toContain(alpha);
  }
  editor.destroy();
});

it('selects a background tab for its own close question and refuses a stale discard', async () => {
  const { editor, alpha } = await setup();
  editor.newCanvasTab(2, 2);
  const other = editor.workspace.current;
  const closing = editor.closeTab(alpha.id);
  const question = editor.ui.getState().dialog;
  if (question?.kind !== 'confirm') throw new Error('Missing close question');
  expect(editor.workspace.current).toBe(alpha);
  expect(question.title).toContain('ALPHA');
  editor.workspace.select(other.id);
  question.resolve('discard');
  expect(await closing).toBe(false);
  expect(editor.workspace.tabs).toContain(alpha);
  editor.destroy();
});

it('identifies all modified tabs on quit and keeps incoming files queued across questions', async () => {
  const { editor, alpha, readFile } = await setup();
  editor.newCanvasTab(2, 2);
  editor.session.projectName = 'GAMMA';
  editor.session.addBlankLayer();
  const closing = editor.handle(() => {}).requestClose!();
  const first = editor.ui.getState().dialog;
  if (first?.kind !== 'confirm') throw new Error('Missing first question');
  expect(editor.workspace.current).toBe(alpha);
  expect(first.message).toMatch(/2.*ALPHA.*GAMMA/s);
  await editor.openHostFiles(beta);
  first.resolve('discard');
  await vi.waitFor(() => expect(editor.ui.getState().dialog).toMatchObject({ title: expect.stringContaining('GAMMA') }));
  expect(readFile).not.toHaveBeenCalled();
  expect(editor.session.projectName).toBe('GAMMA');
  editor.showDialog(null);
  expect(await closing).toBe(false);
  await vi.waitFor(() => expect(editor.session.projectName).toBe('BETA'));
  editor.destroy();
});

it.each(['save', 'discard', 'cancel'])('opens a second launch after closing just one tab (%s)', async answer => {
  const { editor, alpha, readFile } = await setup();
  editor.newCanvasTab(2, 2);
  const other = editor.workspace.current;
  const save = vi.spyOn(editor, 'save').mockImplementation(async () => {
    expect(editor.workspace.current).toBe(alpha);
    alpha.session.history.markSaved();
  });
  const closing = editor.closeTab(alpha.id);
  const question = editor.ui.getState().dialog;
  if (question?.kind !== 'confirm') throw new Error('Missing close question');
  await editor.openHostFiles(beta);
  expect(readFile).not.toHaveBeenCalled();
  expect(editor.workspace.current).toBe(alpha);
  question.resolve(answer);
  expect(await closing).toBe(answer !== 'cancel');
  expect(save).toHaveBeenCalledTimes(answer === 'save' ? 1 : 0);
  expect(editor.workspace.tabs.includes(alpha)).toBe(answer === 'cancel');
  expect(editor.workspace.tabs).toContain(other);
  expect(readFile).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(editor.session.projectName).toBe('BETA'));
  editor.destroy();
});
