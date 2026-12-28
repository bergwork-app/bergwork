import { describe, expect, it, vi } from 'vitest';
import { DocumentHistory, type HistorySnapshot } from '../../src/core/history';
import { EditorController } from '../../src/ui/controller';

function snapshot(width: number, revision: number): HistorySnapshot {
  return { document: { id: 'test', width, height: 8, resolution: 72, layers: [], selection: null },
    revision, activeLayerId: null };
}

function historyAt(width: number, revisions: number[], limit = 100) {
  const states = revisions.map((revision, i) => snapshot(i + 1, revision));
  const commands = states.slice(1).map((after, i) => ({ name: 'Resize', before: states[i]!, after }));
  const history = new DocumentHistory(limit);
  history.importState({ schemaVersion: 1, enabled: true, retainedByteLimit: 1024,
    past: commands.slice(0, width - 1), future: commands.slice(width - 1).reverse() }, states[width - 1]!.document);
  return history;
}

describe('the saved position of a project', () => {
  it('distinguishes repeated archive revisions on both sides of the cursor and in other tabs', () => {
    const first = historyAt(4, [1, 2, 3, 4, 3, 4]);
    const second = historyAt(6, [1, 2, 3, 4, 3, 4]);
    expect(first.isModified).toBe(false);
    expect(second.isModified).toBe(false);
    for (const width of [5, 6]) {
      expect(first.redo()?.document?.width).toBe(width);
      expect(first.isModified).toBe(true);
    }
    for (const width of [5, 4, 3]) {
      expect(first.undo()?.document?.width).toBe(width);
      expect(first.isModified).toBe(width !== 4);
    }
    expect(first.redo()?.document?.width).toBe(4);
    expect(first.isModified).toBe(false);
    second.undo();
    second.undo();
    expect(second.isModified).toBe(true);
    second.begin('New branch', snapshot(4, 4).document, null);
    second.end(snapshot(9, 0).document, null);
    expect(second.canRedo).toBe(false);
    second.undo();
    expect(second.isModified).toBe(true);
  });

  it('retains the steps nearest the saved state when the history limit shrinks', () => {
    const history = historyAt(4, [1, 2, 3, 4], 1);
    expect(history.undo()?.document?.width).toBe(3);
    expect(history.isModified).toBe(true);
    expect(history.redo()?.document?.width).toBe(4);
    expect(history.isModified).toBe(false);
    const redo = historyAt(1, [1, 2, 3, 4], 1);
    expect(redo.redo()?.document?.width).toBe(2);
    expect(redo.undo()?.document?.width).toBe(1);
    expect(redo.isModified).toBe(false);
    const none = historyAt(2, [1, 2, 3], 0);
    expect(none.canRedo || none.canUndo).toBe(false);
  });

  it('keeps an uncertain state dirty even with a missing step or disabled history', () => {
    const history = new DocumentHistory();
    history.importState({ schemaVersion: 1, enabled: true, retainedByteLimit: 1024,
      past: [{ name: 'Resize', before: snapshot(1, 1), after: snapshot(2, 2) }],
      future: [{ name: 'Resize', before: snapshot(4, 2), after: snapshot(5, 3) }] }, snapshot(2, 2).document);
    history.redo();
    expect(history.undo()?.document?.width).toBe(4);
    expect(history.isModified).toBe(true);
    history.setEnabled(false);
    history.markSaved();
    history.begin('Resize', snapshot(4, 2).document, null);
    history.end(snapshot(5, 3).document, null);
    expect(history.canUndo).toBe(false);
    expect(history.isModified).toBe(true);
  });

  it('moves the save point to the written version when Undo ran during the write', async () => {
    const controller = new EditorController({
      chooseImages: async () => [], chooseProject: async () => null, reportError: vi.fn(),
      saveFile: async () => { controller.session.undo(); },
    }, 'en', 'dark');
    const session = controller.session;
    session.createNewProject(8, 8);
    session.addBlankLayer();
    await controller.save();
    expect(session.document?.layers).toHaveLength(1);
    expect(session.isModified).toBe(true);
    const confirm = vi.spyOn(controller, 'confirm').mockResolvedValue('cancel');
    await controller.closeTab(controller.workspace.selectedId);
    expect(confirm).toHaveBeenCalledOnce();
    expect(session.redo()).toBe(true);
    expect(session.isModified).toBe(false);
  });
});
