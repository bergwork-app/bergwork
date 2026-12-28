import { expect, it, vi } from 'vitest';
import { EditorController } from '../../src/ui/controller';
import { installPainting } from '../../src/app/paintingFeature';
import { installRetouch } from '../../src/app/retouchFeature';
import { liveColorPick } from '../../src/app/vector/controls';
import { addShapeLayer, changeLayer } from '../../src/app/vector/edits';
import { contentFillState } from '../../src/core/contentFill';
import { Raster } from '../../src/core/raster';
import { rectangleSelection } from '../../src/core/selectionOps';

function setup() {
  const editor = new EditorController({ chooseImages: async () => [], chooseProject: async () => null,
    saveFile: async () => {}, reportError: vi.fn() }, 'en', 'dark');
  editor.session.createNewProject(8, 8);
  const lake = editor.workspace.current;
  editor.newCanvasTab(8, 8);
  return { editor, lake, map: editor.workspace.current };
}
const white = { red: 1, green: 1, blue: 1 };

it.each(['switch', 'open', 'close'] as const)('cancels the color picker of a project that is no longer shown (%s)', (way) => {
  const { editor, lake, map } = setup();
  installPainting(editor);
  const request = { title: 'Text Color', initial: white, commit: vi.fn(), cancel: vi.fn() };
  editor.pickColor!(request);
  // Changes of the same project leave the picker open.
  map.session.addBlankLayer();
  expect(request.cancel).not.toHaveBeenCalled();
  if (way === 'switch') editor.workspace.select(lake.id);
  else if (way === 'open') editor.workspace.adopt(editor.workspace.createTab('Third'));
  else editor.workspace.removeTab(map.id);
  expect(request.cancel).toHaveBeenCalledOnce();
  editor.workspace.select(map.id);
  expect(request.cancel).toHaveBeenCalledOnce();
  expect(request.commit).not.toHaveBeenCalled();
  editor.destroy();
});

it.each([false, true])('leaves the palette of a hidden project alone (background: %s)', (background) => {
  const { editor, lake, map } = setup();
  installPainting(editor);
  const before = map.session.paletteColor(background);
  const cancel = vi.fn(), pick = editor.pickColor!;
  editor.pickColor = (request) => pick({ ...request, cancel });
  editor.openColorPicker!(background);
  editor.workspace.select(lake.id);
  expect(cancel).toHaveBeenCalledOnce();
  expect(map.session.paletteColor(background)).toEqual(before);
  editor.destroy();
});

it('cancels the color picker when its tab is closed with its button', async () => {
  const { editor, lake, map } = setup();
  installPainting(editor);
  const request = { title: 'Text Color', initial: white, commit: vi.fn(), cancel: vi.fn() };
  editor.pickColor!(request);
  vi.spyOn(editor, 'confirm').mockResolvedValue('discard');
  await editor.closeTab(map.id);
  expect(editor.workspace.tabs).toEqual([lake]);
  expect(request.cancel).toHaveBeenCalledOnce();
  expect(request.commit).not.toHaveBeenCalled();
  editor.destroy();
});

it.each(['switch', 'cancel button'] as const)('takes a live color preview back without a trace (%s)', (way) => {
  const { editor, lake, map } = setup();
  installPainting(editor);
  const session = map.session, orange = { red: 1, green: 0.5, blue: 0 };
  const fill = (color: typeof orange) => ({ kind: 'solid' as const, schemaVersion: 1 as const, color });
  const id = addShapeLayer(session, { kind: 'rectangle', cornerRadii: [0, 0, 0, 0] } as never, { x: 1, y: 1, width: 4, height: 4 }, { fill: fill(white), stroke: null } as never, 'Shape')!;
  session.history.captureSavePoint()();
  expect(session.isModified).toBe(false);
  const shape = session.layer(id)!, style = () => (session.layer(id) as { style?: { fill?: unknown } }).style?.fill;
  const request = liveColorPick(session, 'Fill', white, (color, live) =>
    changeLayer(session, 'Set Fill', { ...shape, style: { fill: fill(color), stroke: null } } as never, live));
  editor.pickColor!(request);
  request.preview!(orange);
  expect(style()).toEqual(fill(orange));
  if (way === 'switch') editor.workspace.select(lake.id); else request.cancel!();
  expect(style()).toEqual(fill(white));
  expect(session.isModified).toBe(false);
  expect(lake.session.document!.layers).toHaveLength(1);
  editor.destroy();
});

it('drops a content fill that is still computing when a file from outside comes in', async () => {
  const { editor, lake, map } = setup();
  installRetouch(editor);
  const session = map.session;
  session.insertRaster(Raster.fromPixels(8, 8, 4, new Uint8Array(256).fill(200)), 'Object');
  session.replaceDocument({ ...session.document!, selection: rectangleSelection({ x: 2, y: 2, width: 3, height: 3 }, session.document!, false) });
  session.history.captureSavePoint()();
  const layers = session.document!.layers, other = lake.session.document;
  editor.features.contentAwareFill!.run();
  await vi.waitFor(() => expect(contentFillState(session)?.phase).toBe('preparing'), { interval: 1 });
  expect(editor.ui.getState().dialog).toMatchObject({ name: 'contentFill' });
  const incoming = editor.workspace.createTab('From outside');
  incoming.session.createNewProject(8, 8);
  const untouched = incoming.session.document;
  editor.workspace.adopt(incoming);
  expect(editor.ui.getState().dialog).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(contentFillState(session)).toBeNull();
  expect(session.rasterOverrides.size).toBe(0);
  expect(session.document!.layers).toBe(layers);
  expect(session.isModified).toBe(false);
  expect(session.canEditLayers).toBe(true);
  expect(incoming.session.document).toBe(untouched);
  expect(lake.session.document).toBe(other);
  editor.destroy();
});

it.each([{ kind: 'imageSize' }, { kind: 'canvasSize' }, { kind: 'proofSetup' }, { kind: 'custom', name: 'trim' }, { kind: 'custom', name: 'newGuide' },
  { kind: 'custom', name: 'contentFill' }, { kind: 'custom', name: 'upscale' }] as const)('closes $kind $name when a file from outside brings up another project', (dialog) => {
  const { editor } = setup();
  const onDismiss = vi.fn();
  editor.showDialog(dialog.kind === 'custom' ? { ...dialog, onDismiss } : dialog);
  editor.workspace.adopt(editor.workspace.createTab('From outside'));
  expect(editor.ui.getState().dialog).toBeNull();
  if (dialog.kind === 'custom') expect(onDismiss).toHaveBeenCalledOnce();
  editor.destroy();
});

it('keeps questions, messages and work that does not depend on the shown project', () => {
  const { editor, lake } = setup();
  void editor.confirm('Save changes?', '', [{ label: 'Cancel', value: 'cancel', role: 'cancel' }]);
  editor.showDialog({ kind: 'custom', name: 'batch' });
  editor.showDialog({ kind: 'export' });
  editor.workspace.select(lake.id);
  for (const expected of [{ kind: 'confirm' }, { name: 'batch' }, { kind: 'export' }]) {
    expect(editor.ui.getState().dialog).toMatchObject(expected);
    editor.showDialog(null);
  }
  editor.destroy();
});
