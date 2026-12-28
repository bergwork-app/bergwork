import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTauriHost } from '../../src-tauri/frontend/host';
import { EditorController } from '../../../../packages/image-editor/src/ui/controller';
import { encodePng } from '../../../../packages/image-editor/src/io/png';

describe('native file association', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps launches queued until the native open listener has finished registering', async () => {
    const startup = [{ id: '/a.png', name: 'a.png' }, { id: '/b.png', name: 'b.png' }];
    let registered!: () => void;
    const ready = new Promise<void>(resolve => { registered = resolve; });
    const listen = async (event: string) => {
      if (event === 'fernwork-open-files') await ready;
      return () => {};
    };
    const invoke = vi.fn(async () => startup);
    vi.stubGlobal('window', { __TAURI__: { core: { invoke }, event: { listen } } });
    const onFiles = vi.fn();
    const off = createTauriHost().capabilities!.files!.onOpenFiles(onFiles);
    await Promise.resolve();
    expect(invoke).not.toHaveBeenCalledWith('startup_files');
    registered();
    await vi.waitFor(() => expect(onFiles).toHaveBeenCalledWith(startup));
    expect(onFiles).toHaveBeenCalledOnce();
    off();
  });

  it('forwards startup and native drops with the full path and removes both listeners', async () => {
    const startup = [{ id: '/home/example/start.fwimg', name: 'start.fwimg' }];
    const handlers = new Map<string, (event: { payload: unknown }) => void>();
    const listen = async (event: string, handler: (event: { payload: unknown }) => void) => {
      handlers.set(event, handler);
      return () => handlers.delete(event);
    };
    vi.stubGlobal('window', { __TAURI__: { core: { invoke: async () => startup }, event: { listen } } });
    const onFiles = vi.fn();
    const off = createTauriHost().capabilities!.files!.onOpenFiles(onFiles);
    await vi.waitFor(() => expect(onFiles).toHaveBeenCalledWith(startup));
    const id = 'C:\\Bilder\\Bild.tiff';
    handlers.get('tauri://drag-drop')!({ payload: { paths: [id] } });
    expect(onFiles).toHaveBeenLastCalledWith([{ id, name: 'Bild.tiff' }]);
    handlers.get('fernwork-open-files')!({ payload: startup });
    expect(onFiles).toHaveBeenCalledTimes(3);
    off();
    expect(handlers.size).toBe(0);
  });

  it('uses the original PNG bytes exactly once and suggests a sibling project without touching the picture', async () => {
    const source = { name: 'Photo.PNG', id: '/pictures/Photo.PNG' };
    const png = encodePng(Uint8Array.of(234, 93, 25, 255), 1, 1, 4);
    const save = vi.fn(async () => null), reportError = vi.fn();
    const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
      switch (command) {
        case 'file_size': return png.byteLength;
        case 'project_file_state': return { key: args?.path, stamp: '1' };
        case 'claim_project': return true;
        case 'record_recent_file': case 'release_project': return;
        case 'read_file_chunk': return png.slice(Number(args?.offset), Number(args?.offset) + Number(args?.length)).buffer;
        default: throw new Error(`Unexpected command ${command}`);
      }
    });
    vi.stubGlobal('window', { __TAURI__: { core: { invoke }, dialog: { save }, event: { listen: async () => () => {} } } });
    const host = createTauriHost({ reportError });
    const editor = new EditorController(host, 'en', 'dark');
    editor.session.createNewProject(6, 3);
    const previous = editor.workspace.current;
    await editor.openHostFiles([source]);
    expect(reportError).not.toHaveBeenCalled();
    expect(previous.session.document?.layers).toHaveLength(1);
    expect(editor.workspace.tabs).toHaveLength(2);
    expect(editor.session.projectName).toBe('Photo');
    const layer = editor.session.document!.layers[0]!;
    expect(layer.name).toBe('Photo');
    expect(layer.raster?.pixel(0, 0)).toEqual([234, 93, 25, 255]);
    expect(layer.raster?.source?.mime).toBe('image/png');
    expect(layer.raster?.source?.bytes).toEqual(png);
    await editor.openHostFiles([source]);
    expect(invoke.mock.calls.filter(([cmd]) => cmd === 'read_file_chunk')).toHaveLength(1);
    expect(invoke.mock.calls.filter(([cmd]) => cmd === 'record_recent_file')).toHaveLength(1);
    editor.session.addBlankLayer();
    await editor.save();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: '/pictures/Photo.fwimg' }));
    expect(editor.session.isModified).toBe(true);
    png[0] = 0;
    await editor.openHostFiles([{ id: '/pictures/broken.png', name: 'broken.png' }]);
    expect(reportError).toHaveBeenCalledOnce();
    expect(invoke.mock.calls.filter(([cmd]) => cmd === 'record_recent_file')).toHaveLength(1);
    expect(editor.workspace.tabs).toHaveLength(2);
    editor.destroy();
  });

  it.each(['open', 'import'] as const)('names the project after a photo chosen with %s and refuses to save over it', async (way) => {
    const png = encodePng(Uint8Array.of(12, 80, 160, 255), 1, 1, 4), photo = '/pictures/Strand.png';
    // Any command that could write throws: the photo is only ever read.
    const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
      switch (command) {
        case 'file_size': return png.byteLength;
        case 'project_file_state': return { key: args?.path, stamp: '1' };
        case 'claim_project': return true;
        case 'record_recent_file': case 'release_project': return;
        case 'read_file_chunk': return png.slice(Number(args?.offset), Number(args?.offset) + Number(args?.length)).buffer;
        default: throw new Error(`Unexpected command ${command}`);
      }
    });
    const open = vi.fn(async () => photo), save = vi.fn(async () => photo), reportError = vi.fn();
    vi.stubGlobal('window', { __TAURI__: { core: { invoke }, dialog: { open, save }, event: { listen: async () => () => {} } } });
    const editor = new EditorController(createTauriHost({ reportError }), 'en', 'dark');
    await (way === 'open' ? editor.chooseAndOpen() : editor.chooseAndImport());
    expect(reportError).not.toHaveBeenCalled();
    expect(editor.workspace.tabs.map((tab) => tab.title)).toEqual(['Strand']);
    expect(editor.session.document?.layers).toHaveLength(1);
    editor.session.addBlankLayer();
    await editor.save();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: expect.stringMatching(/Strand\.fwimg$/) }));
    expect(editor.ui.getState().dialog).toBeTruthy();
    expect(reportError).not.toHaveBeenCalled();
    expect(editor.session.isModified).toBe(true);
    editor.destroy();
  });

  it('keeps the name of a project that a photo is imported into', async () => {
    const png = encodePng(Uint8Array.of(12, 80, 160, 255), 1, 1, 4);
    const host = { chooseImages: async () => [new File([png as BlobPart], 'Strand.png')], chooseProject: async () => null, saveFile: vi.fn(), reportError: vi.fn() };
    const editor = new EditorController(host, 'en', 'dark');
    editor.session.createNewProject(6, 3);
    const title = editor.workspace.current.title;
    await editor.chooseAndImport();
    expect(editor.session.document?.layers).toHaveLength(2);
    expect(editor.workspace.current.title).toBe(title);
    editor.destroy();
  });

  it('opens a photo without the file capability, as in Firefox and Safari', async () => {
    const png = encodePng(Uint8Array.of(12, 80, 160, 255), 1, 1, 4);
    const host = { chooseImages: async () => [], chooseProject: async () => new File([png as BlobPart], 'Strand.png'), saveFile: vi.fn(), reportError: vi.fn() };
    const editor = new EditorController(host, 'en', 'dark');
    await editor.chooseAndOpen();
    expect(host.reportError).not.toHaveBeenCalled();
    expect(editor.workspace.tabs.map((tab) => tab.title)).toEqual(['Strand']);
    expect(editor.session.isModified).toBe(false);
    editor.destroy();
  });
});

describe('the folder a file dialog starts in', () => {
  afterEach(() => vi.unstubAllGlobals());
  const png = { name: 'PNG image', extensions: ['png'] };

  /** `usable`: what the native side answers from the wanted folders; undefined where the system remembers itself. */
  function dialogs(usable?: (wanted: string[]) => string) {
    const asked: { wanted: string[]; writing: boolean }[] = [];
    const invoke = async (command: string, args?: Record<string, unknown>) => {
      if (command !== 'start_folder') return [];
      asked.push(args as typeof asked[number]);
      return usable?.(args!.wanted as string[]) ?? null;
    };
    const save = vi.fn(async (_: { defaultPath?: string }): Promise<string | null> => null);
    const open = vi.fn(async (_: { defaultPath?: string }): Promise<string | null> => null);
    vi.stubGlobal('window', { __TAURI__: { core: { invoke }, dialog: { save, open }, event: { listen: async () => () => {} } } });
    return { asked, save, open, files: createTauriHost().capabilities!.files! };
  }

  it('Linux: every dialog that writes starts in the folder the native side names, next to the source if that is usable', async () => {
    const { asked, save, open, files } = dialogs(([first]) => (!first || first.startsWith('/tmp/') ? '/home/a/Documents' : first));
    await files.chooseSaveTarget('New.png', 'png', { name: 'a.png', path: '/tmp/appimage_extracted_1/usr/a.png' } as never);
    expect(save).toHaveBeenLastCalledWith({ title: 'Save As', defaultPath: '/home/a/Documents/New.png', filters: [png] });
    save.mockResolvedValueOnce('/home/a/out/New.png');
    await files.chooseSaveTarget('New.png', 'png');
    await files.chooseSaveTarget('Again.png', 'png');
    expect(save).toHaveBeenLastCalledWith({ title: 'Save As', defaultPath: '/home/a/out/Again.png', filters: [png] });
    await files.chooseSaveTarget('Photo.png', 'png', { name: 'Photo.fwimg', path: '/home/a/photos/Photo.fwimg' } as never);
    expect(save).toHaveBeenLastCalledWith({ title: 'Save As', defaultPath: '/home/a/photos/Photo.png', filters: [png] });
    expect(asked.at(-1)).toEqual({ wanted: ['/home/a/photos/', '/home/a/out/'], writing: true });
    await files.chooseFolder!();
    expect(open).toHaveBeenLastCalledWith({ title: 'Choose Folder', multiple: false, directory: true, defaultPath: '/home/a/out/', filters: [] });
    expect(asked.at(-1)!.writing).toBe(true);
    await files.chooseFiles('images');
    expect(open).toHaveBeenLastCalledWith(expect.objectContaining({ directory: false, defaultPath: '/home/a/out/' }));
    expect(asked.at(-1)!.writing).toBe(false);
  });

  it('elsewhere: only the project dialog names a folder, as before', async () => {
    const { save, open, files } = dialogs();
    const source = { name: 'Bild.fwimg', path: 'C:\\Bilder\\Bild.fwimg' } as never;
    await files.chooseSaveTarget('Bild.png', 'png', source);
    expect(save).toHaveBeenLastCalledWith({ title: 'Save As', defaultPath: 'Bild.png', filters: [png] });
    await files.chooseSaveTarget('Kopie.fwimg', 'project', source);
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ defaultPath: 'C:\\Bilder\\Kopie.fwimg' }));
    await files.chooseFiles('images');
    expect(open.mock.calls[0]![0]).not.toHaveProperty('defaultPath');
  });
});
