import { translated } from './canvasOps';
import { isValidStructure, MAX_LAYERS, usedPixels, type CanvasDocument, type Layer } from './document';
import { boundingBox, rectUnion } from './geometry';
import { uuid } from './ids';
import type { EditorSession } from './session';

type Snapshot = Pick<CanvasDocument, 'width' | 'height' | 'resolution' | 'layers' | 'resources' | 'fonts'> & {
  primary: string;
  selected: ReadonlySet<string>;
};

export function targetsLayers(session: EditorSession): boolean {
  return !session.selection && !session.isMaskSelected;
}

/** Keep document order, even when both a folder and one of its children are selected. */
function selectedLayers(session: EditorSession): Layer[] {
  const layers = session.document!.layers;
  const byId = new Map(layers.map(l => [l.id, l]));
  return layers.filter(layer => {
    for (let item: Layer | undefined = layer; item; item = item.parentId ? byId.get(item.parentId) : undefined) {
      if (session.selectedLayerIds.has(item.id)) return true;
    }
    return false;
  });
}

export function canCopyLayers(session: EditorSession, cut = false): boolean {
  if (!session.canEditLayers || !session.activeLayer || !targetsLayers(session)) return false;
  if (!cut) return true;
  const layers = session.document!.layers;
  if (!layers.some(layer => layer.locks.all)) return true;
  const byId = new Map(layers.map(l => [l.id, l]));
  return !selectedLayers(session).some(layer => {
    for (let item: Layer | undefined = layer; item; item = item.parentId ? byId.get(item.parentId) : undefined) {
      if (item.locks.all) return true;
    }
    return false;
  });
}

// Only keep resources actually used by the copied subtree. Documents, layer payloads and
// rasters are immutable, so the clipboard can share them with undo without flattening.
function capture(session: EditorSession): Snapshot {
  return captureLayers(session.document!, selectedLayers(session), session.selectedLayerIds, session.activeLayerId!);
}

function captureLayers(document: CanvasDocument, layers: Layer[], selected: ReadonlySet<string>, primary: string): Snapshot {
  const { width, height, resolution, resources, fonts } = document;
  const families = new Set<string>(), ids = new Set<string>();
  for (const layer of layers) {
    if (layer.kind === 'embedded' && layer.content.assetId) ids.add(layer.content.assetId);
    if (layer.kind === 'fill' && layer.fill.kind === 'pattern') ids.add(layer.fill.assetId);
    if (layer.adjustment?.kind === 'Colour Lookup') ids.add(layer.adjustment.parameters.resourceId);
    for (const effect of layer.effects) if (effect.kind === 'patternOverlay') ids.add(effect.resourceId);
    if (layer.kind === 'text') for (const run of layer.runs) families.add(run.style.fontFamily);
  }
  const usedFonts = fonts?.filter(font => families.has(font.family));
  for (const font of usedFonts ?? []) if (font.resourceId) ids.add(font.resourceId);
  return { width, height, resolution, layers, selected, primary,
    resources: resources?.filter(r => ids.has(r.id)), fonts: usedFonts };
}

function remapResources(layer: Layer, map: (id: string) => string): Layer {
  if (layer.kind === 'embedded' && layer.content.assetId) {
    return { ...layer, content: { ...layer.content, assetId: map(layer.content.assetId) } };
  }
  if (layer.kind === 'fill' && layer.fill.kind === 'pattern') {
    return { ...layer, fill: { ...layer.fill, assetId: map(layer.fill.assetId) } };
  }
  if (layer.kind === 'adjustment' && layer.adjustment.kind === 'Colour Lookup') {
    const parameters = layer.adjustment.parameters;
    return { ...layer, adjustment: { ...layer.adjustment, parameters: { ...parameters, resourceId: map(parameters.resourceId) } } };
  }
  return layer;
}

export function dropLayers(session: EditorSession, document: CanvasDocument, layers: Layer[], primary: string,
  dx: number, dy: number): boolean {
  return insert(session, captureLayers(document, layers, new Set([primary]), primary), false, { dx, dy });
}

function insert(session: EditorSession, source: Snapshot, duplicate: boolean, drop?: { dx: number; dy: number }): boolean {
  if (session.document ? !session.canEditLayers : !session.canStartProjectOperation) return false;
  const target = session.document;
  if ((target?.layers.length ?? 0) + source.layers.length > MAX_LAYERS
      || usedPixels(source.layers) > session.remainingPixelBudget()) {
    session.errorMessage = session.label('The copied layers exceed the project size limit.');
    session.notify('ui');
    return false;
  }
  const resources = [...target?.resources ?? []], fonts = [...target?.fonts ?? []];
  const resourceIds = new Map<string, string>();
  for (const resource of source.resources ?? []) {
    const existing = resources.find(r => r.id === resource.id);
    if (existing === resource || (existing?.role === resource.role && existing.mime === resource.mime
        && existing.bytes.length === resource.bytes.length && existing.bytes.every((b, i) => b === resource.bytes[i]))) continue;
    const id = existing ? uuid() : resource.id;
    resourceIds.set(resource.id, id);
    resources.push(existing ? { ...resource, id } : resource);
  }
  const resourceId = (id: string) => resourceIds.get(id) ?? id;
  for (const font of source.fonts ?? []) {
    if (fonts.includes(font)) continue;
    fonts.push({ ...font, id: fonts.some(f => f.id === font.id) ? uuid() : font.id,
      resourceId: font.resourceId ? resourceId(font.resourceId) : undefined });
  }
  const ids = new Map(source.layers.map(layer => [layer.id, uuid()]));
  const width = target?.width ?? source.width, height = target?.height ?? source.height;
  const offset = Math.min(10, Math.max(1, Math.floor(Math.min(width, height) / 10)));
  const objects = source.layers.filter(layer => layer.kind !== 'group');
  const bounds = (objects.length ? objects : source.layers).map(layer => boundingBox(layer.transform)).reduce(rectUnion);
  // Keep the usual offset where it fits. On a narrower or shorter tab, avoid
  // leaving only a sliver of the selection visible. Move the entire group together.
  const shift = (origin: number, size: number, extent: number, previous: number) => {
    if (duplicate) return 0;
    const start = origin + offset, end = start + size;
    const cropped = extent < previous && (start < 0 || end > extent);
    return cropped || start >= extent || end <= 0 ? Math.round((extent - size) / 2 - origin) : offset;
  };
  const dx = drop?.dx ?? shift(bounds.x, bounds.width, width, source.width);
  const dy = drop?.dy ?? shift(bounds.y, bounds.height, height, source.height);
  const copies = source.layers.map((original): Layer => {
    const layer = translated(original, dx, dy);
    return remapResources({ ...layer, id: ids.get(layer.id)!,
      name: duplicate && source.selected.has(layer.id) ? `${layer.name} ${session.label('copy')}` : layer.name,
      parentId: layer.parentId ? ids.get(layer.parentId) ?? (duplicate ? layer.parentId : null) : null,
      maskSourceId: layer.maskSourceId ? ids.get(layer.maskSourceId) ?? null : null,
      effects: layer.effects.map(effect => effect.kind === 'patternOverlay'
        ? { ...effect, resourceId: resourceId(effect.resourceId) } : effect),
    }, resourceId);
  });
  const layers = [...target?.layers ?? [], ...copies];
  if (!isValidStructure(layers)) return false;
  session.edit(drop ? 'Copy Layers from Project' : duplicate ? 'Duplicate Layer' : 'Paste', () => {
    if (!session.document) session.createDocument(source.width, source.height, false, { resolution: source.resolution });
    session.replaceDocument({ ...session.document!, layers,
      ...(resources.length ? { resources } : {}), ...(fonts.length ? { fonts } : {}) });
    session.selectLayers([...source.selected].map(id => ids.get(id)!), ids.get(source.primary)!);
  });
  return true;
}

export function duplicateSelectedLayers(session: EditorSession): void {
  if (!session.canEditLayers || !session.activeLayer) return;
  if (session.selectedLayerIds.size === 1 && session.activeLayer.kind !== 'group') session.duplicateActiveLayer();
  else insert(session, capture(session), true);
}

/** One clipboard per editor, shared between its tabs. Never expose source bytes to other pages. */
export class LayerClipboard {
  private snapshot: Snapshot | null = null;
  private copiedAt: Promise<number | null> | null = null;
  constructor(private readonly changeCount?: () => Promise<number | null>) {}
  /** A hint for keydown only. Native dialogs also take focus and need not change the clipboard. */
  preferSystem = false;
  get available(): boolean { return !!this.snapshot; }
  clear(): void { this.snapshot = null; this.copiedAt = null; }
  async unchanged(): Promise<boolean> {
    const snapshot = this.snapshot;
    if (!snapshot) return false;
    if (!this.copiedAt || !this.changeCount) return !this.preferSystem;
    const [before, now] = await Promise.all([this.copiedAt, this.changeCount().catch(() => null)]);
    // A failed native query is not evidence that the copied (possibly cut) layers were replaced.
    return this.snapshot === snapshot && (before === null || now === null || before === now);
  }
  async copy(session: EditorSession, cut = false): Promise<void> {
    if (!canCopyLayers(session, cut)) return;
    this.snapshot = capture(session);
    this.copiedAt = this.changeCount?.().catch(() => null) ?? null;
    this.preferSystem = false;
    if (cut) await session.deleteSelectedLayers();
  }
  paste(session: EditorSession): boolean { return !!this.snapshot && insert(session, this.snapshot, false); }
}
