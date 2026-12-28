/** The visible picture as a source for tools whose result goes on a new layer ("Remove"): what to read and where the result belongs. */

import type { CanvasDocument, Layer } from './document';
import type { EditorSession } from './session';

/** Reads the document (straight-alpha RGBA8) through `viewToDoc`, the matrix from output pixels to document points. */
export type VisiblePictureReader = (document: CanvasDocument, width: number, height: number,
  viewToDoc: import('./geometry').Affine, scale: number) => Uint8Array | Promise<Uint8Array>;

/**
 * The layer the result is put above. Normally the active one. A clipping stack stays together, and a folder with
 * its own opacity, blending, mask or effects is left as a whole: inside it those would apply to the result twice.
 */
export function resultAnchor(layers: readonly Layer[], active: Layer): Layer {
  const byId = new Map(layers.map((layer) => [layer.id, layer]));
  let anchor = active;
  for (let folder = parentOf(byId, active); folder; folder = parentOf(byId, folder)) if (!isPlainFolder(folder)) anchor = folder;
  const base = anchor.maskSourceId ?? anchor.id;
  const siblings = layers.filter((layer) => layer.parentId === anchor.parentId);
  let index = siblings.indexOf(anchor);
  while (siblings[index + 1]?.maskSourceId === base) index++;
  return siblings[index] ?? anchor;
}

/** The document with everything above `anchor` left out; the folders around it stay. */
export function pictureUpTo(document: CanvasDocument, anchor: Layer): CanvasDocument {
  const byId = new Map(document.layers.map((layer) => [layer.id, layer]));
  const position = new Map(document.layers.map((layer, index) => [layer.id, index]));
  const chain = (layer: Layer): Layer[] => {
    const result = [layer];
    for (let folder = parentOf(byId, layer); folder; folder = parentOf(byId, folder)) result.unshift(folder);
    return result;
  };
  const target = chain(anchor);
  return { ...document, layers: document.layers.filter((layer) => {
    const path = chain(layer);
    const split = path.findIndex((step, index) => step !== target[index]);
    return split < 0 || split >= target.length || position.get(path[split]!.id)! < position.get(target[split]!.id)!;
  }) };
}

interface PreviewLayer { readonly documentId: string; readonly anchorId: string; readonly layer: Layer }
const previews = new WeakMap<EditorSession, PreviewLayer>();

/** Shows `layer` above `anchorId` on the canvas only; the document and its history do not change. */
export function setPreviewLayer(session: EditorSession, preview: PreviewLayer | null): void {
  if (preview) previews.set(session, preview); else previews.delete(session);
}

export function documentWithPreviewLayer(session: EditorSession, document: CanvasDocument): CanvasDocument {
  const preview = previews.get(session);
  const index = preview?.documentId === document.id ? document.layers.findIndex((layer) => layer.id === preview.anchorId) : -1;
  if (!preview || index < 0) return document;
  const layers = document.layers.slice();
  layers.splice(index + 1, 0, preview.layer);
  return { ...document, layers };
}

function parentOf(byId: ReadonlyMap<string, Layer>, layer: Layer): Layer | undefined {
  return layer.parentId ? byId.get(layer.parentId) : undefined;
}

function isPlainFolder(folder: Layer): boolean {
  return folder.opacity === 1 && folder.fillOpacity === 1 && folder.blendMode === 'normal' && !folder.mask?.enabled
    && !folder.vectorMask?.enabled && !folder.maskSourceId && !folder.blendIf && folder.effects.length === 0 && folder.filters.length === 0;
}
