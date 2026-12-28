import { afterEach, expect, it, vi } from 'vitest';
import { EditorController } from '../../src/ui/controller';
import { cachedMenus, shortcutMap } from '../../src/ui/menus';
import { installSelection } from '../../src/app/selectionFeature';
import { newLayer, type Layer } from '../../src/core/document';
import { makeTransform } from '../../src/core/geometry';
import { Raster } from '../../src/core/raster';
import { pixelClipboard } from '../../src/core/clipboard';
import { selectAll } from '../../src/core/selectionCommands';

const transform = makeTransform({ x: 7, y: 8 }, { width: 10, height: 12 });
const layer = (id: string, kind: Layer['kind'], parentId: string | null = null) =>
  newLayer({ id, name: id, kind, parentId, transform, text: 'Editable', content: {
    mode: 'embedded', mediaType: 'svg', sourceName: 'a.svg', assetId: 'logo' },
    raster: kind === 'pixel' ? Raster.fromPixels(1, 1, 4, Uint8Array.of(3, 5, 7, 255)) : null });
const editors: EditorController[] = [];
afterEach(() => { for (const editor of editors.splice(0)) editor.destroy(); pixelClipboard.clear(); });

function setup(layers: Layer[], changeCount?: () => Promise<number | null>) {
  const host = { chooseImages: async () => [], chooseProject: async () => null,
    capabilities: { clipboard: changeCount ? { version: 1, changeCount } : undefined },
    saveFile: async () => {}, reportError: vi.fn() };
  const editor = new EditorController(host, 'en', 'dark');
  editors.push(editor);
  installSelection(editor);
  editor.session.installProject({ id: 'a', width: 60, height: 60, resolution: 72, layers, selection: null,
    resources: [{ id: 'logo', role: 'embedded', mime: 'image/svg+xml', bytes: Uint8Array.of(42) }] }, layers[0]!.id, 'A');
  const press = async (key: string) => {
    const item = shortcutMap(cachedMenus(editor)).get('mod+' + key);
    expect(item?.enabled, key).toBe(true);
    item?.run?.();
    await editor.whenFullyResolved();
  };
  return { editor, press };
}

it.each(['vector', 'text', 'embedded', 'pixel'] as const)('pastes %s as an editable offset layer with a fresh id', async (kind) => {
  const original = layer('original', kind);
  const { editor, press } = setup([original]);
  await press('c');
  await press('v');
  const copy = editor.session.activeLayer!;
  expect(copy.id).not.toBe(original.id);
  expect(copy.kind).toBe(kind);
  expect(copy.transform.origin.x).toBeGreaterThan(original.transform.origin.x);
  expect(copy.transform.origin.y).toBeGreaterThan(original.transform.origin.y);
  if (copy.kind === 'text') expect(copy.text).toBe('Editable');
  if (copy.kind === 'pixel') expect(copy.raster?.pixel(0, 0)).toEqual([3, 5, 7, 255]);
  editor.session.undo();
  expect(editor.session.document!.layers).toEqual([original]);
});

it('cuts whole folders and selected siblings across tabs, preserving children, live masks and source bytes', async () => {
  const layers = [layer('folder', 'group'), layer('base', 'pixel', 'folder'),
    { ...layer('clip', 'text', 'folder'), maskSourceId: 'base' }, layer('icon', 'embedded')];
  const { editor, press } = setup(layers);
  const source = editor.session;
  source.selectLayers(['folder', 'base', 'icon'], 'folder');
  await press('x');
  expect(source.document!.layers).toHaveLength(0);
  source.undo();
  expect(source.document!.layers).toEqual(layers);
  editor.newCanvasTab(60, 60);
  const target = editor.session;
  target.replaceDocument({ ...target.document!, resources: [{ id: 'logo', role: 'embedded', mime: 'image/svg+xml', bytes: Uint8Array.of(99) }] });
  const before = target.document!;
  await press('v');
  const after = target.document!;
  expect(after.layers).toHaveLength(before.layers.length + 4);
  const [folder, base, clip, icon] = after.layers.slice(-4);
  expect(folder!.kind).toBe('group');
  expect(base!.parentId).toBe(folder!.id);
  expect(clip!.maskSourceId).toBe(base!.id);
  if (icon?.kind !== 'embedded') throw new Error('lost embedded layer');
  expect(after.resources!.find(r => r.id === icon.content.assetId)?.bytes[0]).toBe(42);
  expect(after.resources!.find(r => r.id === 'logo')?.bytes[0]).toBe(99);
  expect(target.activeLayerId).toBe(folder!.id);
  target.undo();
  expect(target.document).toEqual(before);
});

it.each(['d', 'j'])('duplicates the selected group once with Ctrl+%s', async key => {
  const { editor, press } = setup([layer('folder', 'group'), layer('title', 'text', 'folder')]);
  await press(key);
  expect(editor.session.document!.layers).toHaveLength(4);
  expect(editor.session.document!.layers.at(-1)?.parentId).toBe(editor.session.activeLayerId);
  editor.session.undo();
  expect(editor.session.document!.layers).toHaveLength(2);
});

it('keeps pixel selection copy and Ctrl+D deselect distinct from copying a layer', async () => {
  const { editor, press } = setup([layer('pixels', 'pixel')]);
  selectAll(editor.session);
  await press('c');
  expect(pixelClipboard.entry?.raster.width).toBe(60);
  await press('d');
  expect(editor.session.selection).toBeNull();
  expect(editor.session.document!.layers).toHaveLength(1);
});

it('does not cut a fully locked layer', () => {
  const { editor } = setup([layer('title', 'text')]);
  editor.session.setLayerLocks(['title'], { all: true });
  expect(shortcutMap(cachedMenus(editor)).get('mod+x')?.enabled).toBe(false);
});

it('keeps a copied object visible on a smaller tab even after closing the source', async () => {
  const { editor, press } = setup([layer('title', 'text')]);
  const source = editor.workspace.current;
  await press('c');
  editor.newCanvasTab(4, 4);
  editor.workspace.removeTab(source.id);
  await press('v');
  const copy = editor.session.activeLayer!;
  expect(copy.kind).toBe('text');
  expect(copy.transform.origin.x).toBeLessThan(4);
  expect(copy.transform.origin.x + copy.transform.size.width).toBeGreaterThan(0);
});

it('keeps the entire cut star in view when changing from landscape to portrait', async () => {
  const { editor, press } = setup([{ ...layer('star', 'vector'),
    transform: makeTransform({ x: 281, y: 179 }, { width: 114, height: 118 }) }]);
  editor.session.replaceDocument({ ...editor.session.document!, width: 480, height: 320 });
  await press('c');
  await press('v');
  await press('x');
  editor.newCanvasTab(320, 480);
  await press('v');
  const { origin, size } = editor.session.activeLayer!.transform;
  expect(origin.x).toBeGreaterThanOrEqual(0);
  expect(origin.x + size.width).toBeLessThanOrEqual(320);
  expect(origin.y).toBe(199);
  expect(size).toEqual({ width: 114, height: 118 });
});

it.each(['c', 'x'])('ignores a stale system image after a dialog but accepts a new one (Ctrl+%s)', async key => {
  let generation = 21;
  const { editor, press } = setup([layer('star', 'vector'), layer('base', 'pixel')], async () => generation);
  const image = new File([Uint8Array.of(42)], 'old.png', { type: 'image/png' });
  const read = vi.fn(async () => [{ types: [image.type], getType: async () => image }]);
  vi.stubGlobal('navigator', { clipboard: { read } });
  const decode = vi.spyOn(editor, 'decodeImage').mockResolvedValue(Raster.fromPixels(1, 1, 4, Uint8Array.of(1, 2, 3, 255)));
  const event = { clipboardData: { files: [image] } } as unknown as ClipboardEvent;
  try {
    await press(key);
    editor.layerClipboard.preferSystem = true; // a native dialog took focus
    const before = editor.session.document!.layers.length;
    expect(editor.pasteEvent!(event)).toBe(true);
    await vi.waitFor(() => expect(editor.session.document!.layers.length).toBe(before + 1));
    expect(editor.session.activeLayer!.kind).toBe('vector');
    expect(editor.layerClipboard.available).toBe(true);
    editor.layerClipboard.preferSystem = true;
    await press('v'); // Edit > Paste
    expect(editor.session.document!.layers.length).toBe(before + 2);
    expect(editor.session.activeLayer!.kind).toBe('vector');
    expect(decode).not.toHaveBeenCalled();
    generation++; // another application copied an image, even if its file looks identical
    editor.layerClipboard.preferSystem = true;
    expect(editor.pasteEvent!(event)).toBe(true);
    await vi.waitFor(() => expect(editor.session.activeLayer!.kind).toBe('pixel'));
    expect(decode).toHaveBeenCalledOnce();
    expect(editor.layerClipboard.available).toBe(false);
  } finally { vi.unstubAllGlobals(); }
});

it('keeps Delete inside the selection and asks only once before removing a mask source', async () => {
  const { editor } = setup([layer('folder', 'group'), layer('title', 'text', 'folder'), layer('shape', 'vector'),
    layer('base', 'pixel'), { ...layer('clip', 'pixel'), maskSourceId: 'base' }]);
  const s = editor.session;
  s.setLayerLocks(['base'], { pixels: true });
  selectAll(s);
  for (const id of ['folder', 'title', 'shape', 'base']) {
    s.selectLayer(id);
    const before = s.document;
    editor.features.deleteKey!.run();
    await editor.whenFullyResolved();
    expect(s.document === before, id).toBe(true);
    expect(s.lastEditBlocker?.layerId).toBe(id);
  }
  editor.features.deselect!.run();
  await editor.whenFullyResolved();
  let cancel!: () => void;
  const answer = new Promise<string>(resolve => { cancel = () => resolve('cancel'); });
  const confirm = vi.spyOn(editor, 'confirm').mockReturnValue(answer);
  editor.features.deleteKey!.run();
  editor.features.deleteKey!.run();
  await editor.whenFullyResolved();
  expect(confirm).toHaveBeenCalledTimes(1);
  cancel();
  expect(s.document!.layers).toHaveLength(5);
});

it('drags a folder with embedded bytes and fonts onto a tab with a conflicting asset id', async () => {
  const title = layer('title', 'text', 'folder');
  if (title.kind !== 'text') throw new Error('expected text');
  const { editor } = setup([layer('folder', 'group'), layer('icon', 'embedded', 'folder'), title]);
  const source = editor.session.document!;
  editor.session.replaceDocument({ ...source,
    resources: [...source.resources!, { id: 'font', role: 'font', mime: 'font/woff2', bytes: Uint8Array.of(7) }],
    fonts: [{ id: 'face', family: title.runs[0]!.style.fontFamily, style: 'normal', weight: 400,
      source: 'embedded', resourceId: 'font', embeddingAllowed: true }] });
  editor.newCanvasTab(60, 60);
  const target = editor.session;
  target.replaceDocument({ ...target.document!, resources: [{ ...source.resources![0]!, bytes: Uint8Array.of(99) }] });
  const before = target.document!;
  await editor.workspace.copyLayer('folder', editor.workspace.current.id);
  const icon = target.document!.layers.find(l => l.kind === 'embedded');
  expect(target.document!.resources!.find(r => r.id === icon?.content.assetId)?.bytes[0]).toBe(42);
  expect(target.document!.resources!.find(r => r.id === 'logo')?.bytes[0]).toBe(99);
  expect(target.document!.fonts?.[0]?.resourceId).toBe('font');
  expect(target.document!.resources!.find(r => r.id === 'font')?.bytes[0]).toBe(7);
  target.undo();
  expect(target.document).toEqual(before);
});

it('does not spend an undo step clearing the same hole twice', async () => {
  const { editor } = setup([layer('ink', 'pixel')]);
  const s = editor.session;
  selectAll(s);
  for (let n = 0; n < 2; n++) {
    editor.features.deleteKey!.run();
    await editor.whenFullyResolved();
    expect(s.activeLayer?.raster?.pixel(0, 0)[3]).toBe(0);
  }
  s.undo();
  expect(s.activeLayer?.raster?.pixel(0, 0)[3]).toBe(255);
});

it.each(['menu', 'event'])('never revives layers or pixels after the clipboard was emptied via %s', async via => {
  let generation = 10;
  const { editor, press } = setup([layer('photo', 'pixel')], async () => generation);
  const session = editor.session;
  vi.stubGlobal('navigator', { clipboard: { read: async () => [] } });
  try {
    for (const kind of ['layer', 'pixels']) {
      if (kind === 'pixels') selectAll(session);
      await press('c');
      expect(kind === 'pixels' ? !!pixelClipboard.entry : editor.layerClipboard.available).toBe(true);
      const before = session.document!.layers.length;
      generation++;
      if (via === 'menu') await editor.features.paste!.run();
      else editor.pasteEvent!({ clipboardData: { files: [] } } as unknown as ClipboardEvent);
      await editor.whenFullyResolved();
      await new Promise(resolve => setTimeout(resolve, 0));
      expect.soft(session.document!.layers.length, kind).toBe(before);
    }
  } finally { vi.unstubAllGlobals(); }
});
