import { describe, expect, it, vi } from 'vitest';
import { writeArchive } from '../../src/io/project';
import type { CapabilityHost, FileSaveTarget, FileSystemHost, HostFileReference } from '../../src/platform/hosts';
import { EditorController } from '../../src/ui/controller';

const original = { name: 'map.fwimg', id: '/maps/map.fwimg' };
const alias = { ...original, id: '/maps/./map.fwimg' };
const copy = { name: 'copy.fwimg', id: '/maps/copy.fwimg' };

function setup() {
  const versions = new Map<string, number>([[original.id, 1]]);
  const key = (item: FileSaveTarget) => (item as HostFileReference).id.replace('/./', '/');
  const readFile = vi.fn(async () => writeArchive({ id: 'map', width: 7, height: 5, resolution: 72,
    layers: [], selection: null }, 'map', null).blob);
  const writeFile = vi.fn(async (target: FileSaveTarget, _blob: Blob) => {
    versions.set(key(target), (versions.get(key(target)) ?? 0) + 1);
  });
  const chooseSaveTarget = vi.fn(async (): Promise<HostFileReference | null> => copy);
  const hostFiles = {
    version: 1 as const, readFile, writeFile, chooseSaveTarget, saveTargetFor: (file: HostFileReference) => file,
    async fileState(target: FileSaveTarget) { return { key: key(target), stamp: versions.get(key(target))?.toString() ?? null }; },
    chooseFiles: async () => [alias], recentFiles: async () => [], recordRecentFile: async () => {},
    onOpenFiles: () => () => {},
  };
  const host: CapabilityHost = { capabilities: { files: hostFiles as FileSystemHost },
    chooseImages: async () => [], chooseProject: async () => null, saveFile: vi.fn(), reportError: vi.fn() };
  const editor = new EditorController(host, 'en', 'dark');
  const confirm = vi.spyOn(editor, 'confirm').mockResolvedValue('cancel');
  return { editor, confirm, readFile, writeFile, chooseSaveTarget, versions, hostFiles };
}

describe('open project files', () => {
  it('selects one tab for simultaneous opens, other spellings and the project picker', async () => {
    const { editor, readFile } = setup();
    await Promise.all([editor.openHostFiles([original]), editor.openHostFiles([alias])]);
    expect(readFile).toHaveBeenCalledOnce();
    expect(editor.workspace.tabs).toHaveLength(1);
    const first = editor.workspace.current;
    first.session.addBlankLayer();
    editor.newCanvasTab(2, 2);
    await editor.chooseAndOpen();
    expect(editor.workspace.current).toBe(first);
    expect(editor.session.isModified).toBe(true);
    expect(readFile).toHaveBeenCalledOnce();
  });

  it('keeps both placeholders for two different files that start opening together', async () => {
    const { editor, readFile } = setup();
    await Promise.all([editor.openHostFiles([original]), editor.openHostFiles([copy])]);
    expect(readFile).toHaveBeenCalledTimes(2);
    expect(editor.workspace.tabs.map((tab) => tab.title).sort()).toEqual(['copy', 'map']);
  });

  it('checks for external writes at open, after each successful save and on Save As to the same path', async () => {
    const { editor, confirm, versions, writeFile, chooseSaveTarget } = setup();
    await editor.openHostFiles([original]);
    editor.session.addBlankLayer();
    versions.set(original.id, 2);
    await editor.save();
    expect(confirm).toHaveBeenCalledOnce();
    expect(editor.session.isModified).toBe(true);
    expect(writeFile).not.toHaveBeenCalled();
    confirm.mockResolvedValueOnce('overwrite');
    await editor.save();
    expect(editor.session.isModified).toBe(false);
    editor.session.addBlankLayer();
    await editor.save();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(writeFile).toHaveBeenCalledTimes(2);
    versions.set(original.id, 12);
    editor.session.addBlankLayer();
    chooseSaveTarget.mockResolvedValueOnce(alias);
    await editor.save(true);
    expect(confirm).toHaveBeenCalledTimes(3);
    expect(writeFile).toHaveBeenCalledTimes(2);
    expect(editor.session.isModified).toBe(true);
  });

  it('keeps the original and a dirty tab on cancelled copy, then remembers only a successful copy', async () => {
    const { editor, confirm, chooseSaveTarget, versions, writeFile } = setup();
    await editor.openHostFiles([original]);
    editor.session.addBlankLayer();
    versions.delete(original.id);
    confirm.mockResolvedValue('copy');
    chooseSaveTarget.mockResolvedValueOnce(null).mockResolvedValueOnce(alias);
    await editor.save();
    expect(editor.session.isModified).toBe(true);
    await editor.save();
    expect(writeFile).not.toHaveBeenCalled();
    await editor.save();
    editor.session.addBlankLayer();
    await editor.save();
    expect(writeFile.mock.calls.map(([target]) => target)).toEqual([copy, copy]);
    await editor.openHostFiles([copy, original]);
    expect(editor.workspace.tabs).toHaveLength(2);
  });

  it('cannot save as the file of another open tab', async () => {
    const { editor, chooseSaveTarget, writeFile } = setup();
    await editor.openHostFiles([original]);
    editor.newCanvasTab(2, 2);
    editor.session.addBlankLayer();
    chooseSaveTarget.mockResolvedValueOnce(alias);
    await editor.save(true);
    expect(writeFile).not.toHaveBeenCalled();
    expect(editor.session.isModified).toBe(true);
  });

  it('switches to the owner in another window and releases the path on close or open failure', async () => {
    const first = setup(), second = setup();
    const owners = new Map<string, EditorController>();
    for (const { hostFiles, editor } of [first, second]) {
      Object.assign(hostFiles, {
        async claimFile(key: string, activate?: HostFileReference) {
          const owner = owners.get(key);
          if (!owner) { owners.set(key, editor); return true; }
          if (activate) await owner.openHostFiles([activate]);
          return false;
        },
        async releaseFile(key: string) { if (owners.get(key) === editor) owners.delete(key); },
      });
    }
    await first.editor.openHostFiles([original]);
    const tab = first.editor.workspace.current;
    first.editor.newCanvasTab(3, 3);
    await second.editor.openHostFiles([alias]);
    expect(second.readFile).not.toHaveBeenCalled();
    expect(first.editor.workspace.current).toBe(tab);
    await first.editor.closeTab(tab.id);
    second.readFile.mockRejectedValueOnce(new Error('Unavailable'));
    await second.editor.openHostFiles([alias]);
    expect(owners.size).toBe(0);
    await first.editor.openHostFiles([original]);
    expect(first.readFile).toHaveBeenCalledTimes(2);
  });
});

it('routes a duplicate open during an outstanding save to the original tab', async () => {
  const { editor, readFile, writeFile, confirm } = setup();
  await editor.openHostFiles([original]);
  const first = editor.workspace.current;
  first.session.addBlankLayer();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  writeFile.mockImplementationOnce(async () => pending);
  const saving = editor.save();
  await vi.waitFor(() => expect(writeFile).toHaveBeenCalledOnce());
  editor.newCanvasTab(2, 2);
  await editor.openHostFiles([alias]);
  expect(editor.workspace.current).toBe(first);
  expect(first.session.isModified).toBe(true);
  expect(readFile).toHaveBeenCalledOnce();
  release();
  await saving;
  expect(first.session.isModified).toBe(false);
  await editor.closeTab(first.id);
  expect(confirm).not.toHaveBeenCalled();
  expect(editor.workspace.tabs).not.toContain(first);
});
