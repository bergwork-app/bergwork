// One native B/S/U stack is clipped to the vacated, current and superseded
// positions. The bitmaps are prepared outside the pointer loop; movement only
// updates the sprite transform and three clip rectangles.
let nextClipId = 0;

export function createDragCompositionOverlay(surface, pageSize, preview) {
  if (!surface || preview?.previewKind !== 'raster' || !preview.bounds || !preview.spriteBounds ||
      !preview.sourceBounds ||
      !preview.belowBitmap || !preview.spriteBitmap || !preview.upperBitmap) return null;
  const root = document.createElement('div');
  root.className = 'oo-pdf-drag-composition';
  root.dataset.previewKind = 'native-composition';
  root.dataset.targetKind = preview.targetKind || '';
  root.dataset.previewScale = String(Number(preview.scale || 1));
  let crop = preview.bounds, scale = Number(preview.scale || 1);
  const stack = document.createElement('div');
  stack.className = 'oo-pdf-drag-composition-stack';
  const clipId = `oo-pdf-drag-clip-${++nextClipId}`;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '0');
  svg.setAttribute('height', '0');
  svg.classList.add('oo-pdf-drag-composition-clip-defs');
  const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
  const clipFor = id => {
    const clip = document.createElementNS('http://www.w3.org/2000/svg', 'clipPath');
    clip.setAttribute('id', id);
    clip.setAttribute('clipPathUnits', 'userSpaceOnUse');
    const rects = Array.from({ length: 3 }, () => {
      const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      clip.appendChild(rect);
      return rect;
    });
    defs.appendChild(clip);
    return rects;
  };
  const clipRects = clipFor(clipId);
  svg.appendChild(defs);
  stack.style.clipPath = `url(#${clipId})`;
  const LAYERS = ['below', 'sprite', 'upper'];
  // Since PDF-F56 the worker renders only the target's own rectangle as the sprite, and the upper layer is one
  // transparent pixel when nothing paints above the target. A sprite inside the crop is still drawn into a
  // crop-sized canvas at its pixel offset: the three canvases share one origin and pixel grid, so the browser places
  // the moved ink exactly as before (an own, fractionally positioned canvas was resampled a tenth of a pixel off).
  // Only a sprite past the page keeps its own rectangle.
  const spriteInCrop = source => {
    const s = source.spriteBounds, c = source.bounds, slack = 0.5 / Math.max(0.01, Number(source.scale || 1));
    return s.x >= c.x - slack && s.y >= c.y - slack && s.x + s.width <= c.x + c.width + slack &&
      s.y + s.height <= c.y + c.height + slack;
  };
  const layerSize = (kind, source) => kind === 'sprite' && !spriteInCrop(source)
    ? [source.spriteWidth, source.spriteHeight]
    : kind === 'upper' ? [source.upperWidth ?? source.width, source.upperHeight ?? source.height]
      : [source.width, source.height];
  const layerBitmap = (kind, source) => kind === 'below' ? source.belowBitmap
    : kind === 'sprite' ? source.spriteBitmap : source.upperBitmap;
  const paint = (canvas, kind, source) => {
    const [width, height] = layerSize(kind, source);
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { alpha: kind !== 'below' });
    if (!context) return false;
    if (kind === 'sprite' && spriteInCrop(source)) {
      const perPointX = source.width / Math.max(1e-6, source.bounds.width);
      const perPointY = source.height / Math.max(1e-6, source.bounds.height);
      context.drawImage(layerBitmap(kind, source),
        Math.round((source.spriteBounds.x - source.bounds.x) * perPointX),
        Math.round((source.spriteBounds.y - source.bounds.y) * perPointY));
    } else context.drawImage(layerBitmap(kind, source), 0, 0);
    return true;
  };
  const canvasesFor = source => {
    const made = LAYERS.map(kind => {
      const canvas = document.createElement('canvas');
      canvas.className = `oo-pdf-drag-composition-layer is-${kind}`;
      // A bitmap closed by a newer stage of the same preparation cannot be drawn: no overlay, the caller outlines.
      try {
        if (!paint(canvas, kind, source)) return null;
      } catch {
        return null;
      }
      return canvas;
    });
    return made.some(canvas => !canvas) ? null : made;
  };
  const canvases = canvasesFor(preview);
  if (!canvases) return null;
  stack.append(...canvases);
  // The sprite canvas's rectangle in page points: the crop, or the sprite's own past the page.
  let spriteRect = spriteInCrop(preview) ? preview.bounds : preview.spriteBounds;
  // Transparent geometry probes preserve existing performance measurements.
  const frames = ['source', 'destination'].map(kind => {
    const frame = document.createElement('div');
    frame.className = `oo-pdf-drag-composition-window is-${kind}`;
    root.appendChild(frame);
    return frame;
  });
  root.append(svg, stack);
  const extra = 3 / Math.max(0.5, scale);
  const sourceBounds = { x: preview.sourceBounds.x - extra, y: preview.sourceBounds.y - extra,
    width: preview.sourceBounds.width + 2 * extra,
    height: preview.sourceBounds.height + 2 * extra };
  let dx = 0, dy = 0, staleUnion = null, parked = false, disposed = false, offPage = false;
  // clientWidth rounds, which leaves the last pixel column of an A4 page uncovered.
  const surfaceZoom = () => (parseFloat(surface.style.width) || surface.clientWidth) /
    Math.max(1, pageSize.width);
  let zoom = surfaceZoom();
  const inCrop = rect => rect.x >= crop.x - 0.5 && rect.y >= crop.y - 0.5 &&
    rect.x + rect.width <= crop.x + crop.width + 0.5 &&
    rect.y + rect.height <= crop.y + crop.height + 0.5;
  // The page clips everything it paints, so a rectangle only needs prepared
  // pixels for its part on the page.
  const preparedOnPage = rect => {
    const x = Math.max(0, rect.x), y = Math.max(0, rect.y);
    const width = Math.min(pageSize.width, rect.x + rect.width) - x;
    const height = Math.min(pageSize.height, rect.y + rect.height) - y;
    return width > 0 && height > 0 && inCrop({ x, y, width, height });
  };
  const intersect = (rect, within) => {
    const x = Math.max(within.x, rect.x), y = Math.max(within.y, rect.y);
    const right = Math.min(within.x + within.width, rect.x + rect.width);
    const bottom = Math.min(within.y + within.height, rect.y + rect.height);
    return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
  };
  // A sharp inset of the view for an object much larger than it (PDF-F56): the full crop above must hold the whole
  // object, which the memory budget allows only at a fraction of the screen's pixels; the inset holds the view and a
  // margin at the tiles' resolution. Its below and upper layers are right anywhere in its crop, its sprite (clipped
  // to the crop) only where the moved pixels come from inside it: the inset paints only within crop ∩ (crop + d),
  // the full crop beneath shows the rest.
  let detail = null;
  const attachDetail = source => {
    if (detail || disposed || source?.previewKind !== 'raster' || !source.bounds || !source.spriteBounds ||
        !source.belowBitmap || !source.spriteBitmap || !source.upperBitmap) return false;
    const made = canvasesFor(source);
    if (!made) return false;
    const node = document.createElement('div');
    node.className = 'oo-pdf-drag-composition-stack is-detail';
    const id = `${clipId}-detail`;
    const rects = clipFor(id);
    node.style.clipPath = `url(#${id})`;
    node.append(...made);
    root.appendChild(node);
    detail = { node, canvases: made, rects, crop: source.bounds, scale: Number(source.scale || 1),
      spriteRect: spriteInCrop(source) ? source.bounds : source.spriteBounds };
    root.dataset.detailScale = String(detail.scale);
    return true;
  };
  // This stack is its own compositor layer and loses the surface's subpixel
  // offset, so on a fractional surface it ends a column before the page canvas.
  // Only a source hanging over the page has ink there. Such a drag keeps the
  // surface's clip, so the extra pixel never paints past the page.
  const source = preview.sourceBounds;
  const cover = source.x < 0 || source.y < 0 || source.x + source.width > pageSize.width ||
    source.y + source.height > pageSize.height ? 1 : 0;
  // `within`: where the stack's pixels are right; `origin`: the stack's top left (clip rectangles are in its units).
  const setClip = (rectNode, rect, grow = 0, within = crop, origin = crop) => {
    const clipped = rect ? intersect(rect, within) : { x: 0, y: 0, width: 0, height: 0 };
    rectNode.setAttribute('x', String((clipped.x - origin.x) * zoom));
    rectNode.setAttribute('y', String((clipped.y - origin.y) * zoom));
    rectNode.setAttribute('width', String(clipped.width * zoom + (clipped.width > 0 ? grow : 0)));
    rectNode.setAttribute('height', String(clipped.height * zoom + (clipped.height > 0 ? grow : 0)));
  };
  const setFrame = (frame, rect) => {
    frame.style.left = `${(rect.x - crop.x) * zoom}px`;
    frame.style.top = `${(rect.y - crop.y) * zoom}px`;
    frame.style.width = `${rect.width * zoom}px`;
    frame.style.height = `${rect.height * zoom}px`;
  };
  const layout = () => {
    if (disposed) return false;
    const dest = { ...sourceBounds, x: sourceBounds.x + dx, y: sourceBounds.y + dy };
    const destinationPrepared = !offPage && preparedOnPage(dest);
    root.style.left = `${crop.x * zoom}px`;
    root.style.top = `${crop.y * zoom}px`;
    root.style.width = `${crop.width * zoom}px`;
    root.style.height = `${crop.height * zoom}px`;
    stack.style.width = root.style.width;
    stack.style.height = root.style.height;
    canvases[0].style.width = canvases[2].style.width = `${crop.width * zoom + cover}px`;
    canvases[0].style.height = canvases[2].style.height = `${crop.height * zoom + cover}px`;
    canvases[1].style.left = `${(spriteRect.x - crop.x) * zoom}px`;
    canvases[1].style.top = `${(spriteRect.y - crop.y) * zoom}px`;
    canvases[1].style.width = spriteRect === crop ? canvases[0].style.width : `${spriteRect.width * zoom}px`;
    canvases[1].style.height = spriteRect === crop ? canvases[0].style.height : `${spriteRect.height * zoom}px`;
    canvases[1].style.transform = `translate(${dx * zoom}px, ${dy * zoom}px)`;
    setClip(clipRects[0], sourceBounds, cover);
    // A destination on another page is that page's (`showOn`); this page keeps only the vacated place.
    setClip(clipRects[1], parked || offPage ? null : dest);
    setClip(clipRects[2], staleUnion);
    setFrame(frames[0], sourceBounds);
    setFrame(frames[1], dest);
    frames[1].style.display = destinationPrepared && !parked ? '' : 'none';
    // A parked predecessor still supplies its below/upper source and stale
    // cleanup, but cannot paint a second destination beside its successor.
    canvases[1].style.visibility = parked ? 'hidden' : '';
    if (detail) {
      const at = detail.crop, own = detail.canvases;
      detail.node.style.left = `${(at.x - crop.x) * zoom}px`;
      detail.node.style.top = `${(at.y - crop.y) * zoom}px`;
      detail.node.style.width = `${at.width * zoom}px`;
      detail.node.style.height = `${at.height * zoom}px`;
      own[0].style.width = own[2].style.width = `${at.width * zoom}px`;
      own[0].style.height = own[2].style.height = `${at.height * zoom}px`;
      own[1].style.left = `${(detail.spriteRect.x - at.x) * zoom}px`;
      own[1].style.top = `${(detail.spriteRect.y - at.y) * zoom}px`;
      own[1].style.width = `${detail.spriteRect.width * zoom}px`;
      own[1].style.height = `${detail.spriteRect.height * zoom}px`;
      own[1].style.transform = `translate(${dx * zoom}px, ${dy * zoom}px)`;
      own[1].style.visibility = parked ? 'hidden' : '';
      const valid = intersect(at, { ...at, x: at.x + dx, y: at.y + dy });
      setClip(detail.rects[0], sourceBounds, 0, valid, at);
      setClip(detail.rects[1], parked || offPage ? null : dest, 0, valid, at);
      setClip(detail.rects[2], staleUnion, 0, valid, at);
    }
    placeElsewhere();
    return destinationPrepared;
  };
  // PDF-A12: a box the drop gives to another page is shown there with the moved pixels instead of an outline. The
  // sprite holds the object alone, so a copy of it over that page, cut by that page, is the picture after the drop
  // (the moved object is painted last). `shift` (page points) takes this page's coordinates to that page's.
  let elsewhere = null;
  const hideElsewhere = () => {
    if (!elsewhere) return;
    elsewhere.node.remove();
    elsewhere.canvas.width = 0;
    elsewhere.canvas.height = 0;
    elsewhere = null;
  };
  const showOn = (target, targetPageSize, shiftX, shiftY) => {
    if (disposed || parked || !target?.isConnected || target === surface || !(Number(targetPageSize?.width) > 0)) {
      hideElsewhere();
      return false;
    }
    if (elsewhere?.surface !== target) {
      hideElsewhere();
      const node = document.createElement('div');
      node.className = 'oo-pdf-drag-composition-elsewhere';
      node.dataset.previewKind = 'native-composition-elsewhere';
      const canvas = document.createElement('canvas');
      canvas.className = 'oo-pdf-drag-composition-layer is-sprite';
      canvas.width = canvases[1].width;
      canvas.height = canvases[1].height;
      try {
        canvas.getContext('2d')?.drawImage(canvases[1], 0, 0);
      } catch {
        return false;
      }
      node.appendChild(canvas);
      target.appendChild(node);
      elsewhere = { surface: target, node, canvas };
    }
    elsewhere.pageSize = targetPageSize;
    elsewhere.shift = { x: Number(shiftX) || 0, y: Number(shiftY) || 0 };
    placeElsewhere();
    return true;
  };
  // Also on zoom (the ResizeObserver's layout): both pages resize together.
  const placeElsewhere = () => {
    if (!elsewhere) return;
    const { surface: target, pageSize: targetPageSize, shift } = elsewhere;
    const targetZoom = (parseFloat(target.style.width) || target.clientWidth) / Math.max(1, targetPageSize.width);
    const style = elsewhere.node.style;
    style.left = `${(spriteRect.x + shift.x) * targetZoom}px`;
    style.top = `${(spriteRect.y + shift.y) * targetZoom}px`;
    style.width = `${spriteRect.width * targetZoom}px`;
    style.height = `${spriteRect.height * targetZoom}px`;
    elsewhere.canvas.style.width = style.width;
    elsewhere.canvas.style.height = style.height;
  };
  surface.appendChild(root);
  if (preview.detail) attachDetail(preview.detail);
  const observer = new ResizeObserver(() => {
    zoom = surfaceZoom();
    layout();
  });
  observer.observe(surface);
  layout();
  return Object.freeze({
    element: root,
    preview,
    hasRasterSourceCleanup: true,
    update(nextDx, nextDy, destinationOffPage = false) {
      dx = Number(nextDx) || 0;
      dy = Number(nextDy) || 0;
      offPage = destinationOffPage === true;
      return layout();
    },
    addStale(staleDx, staleDy) {
      if (disposed) return false;
      const rect = { ...sourceBounds, x: sourceBounds.x + (Number(staleDx) || 0),
        y: sourceBounds.y + (Number(staleDy) || 0) };
      const x = Math.min(staleUnion?.x ?? rect.x, rect.x);
      const y = Math.min(staleUnion?.y ?? rect.y, rect.y);
      const right = Math.max((staleUnion?.x ?? rect.x) + (staleUnion?.width ?? rect.width), rect.x + rect.width);
      const bottom = Math.max((staleUnion?.y ?? rect.y) + (staleUnion?.height ?? rect.height), rect.y + rect.height);
      const nextUnion = { x, y, width: right - x, height: bottom - y };
      if (!preparedOnPage(nextUnion)) return false;
      staleUnion = nextUnion;
      layout();
      return true;
    },
    snapshot() {
      return { dx, dy, staleUnion: staleUnion ? { ...staleUnion } : null, parked, offPage };
    },
    park() { parked = true; hideElsewhere(); layout(); },
    showOn,
    hideElsewhere,
    restore(state) {
      if (disposed || !state) return false;
      dx = Number(state.dx) || 0;
      dy = Number(state.dy) || 0;
      staleUnion = state.staleUnion ? { ...state.staleUnion } : null;
      parked = Boolean(state.parked);
      offPage = state.offPage === true;
      layout();
      return true;
    },
    layout,
    // The sharp stage of the same preparation (PDF-F56): same source and crop request, more pixels. Only the
    // bitmaps and their rounded crop/sprite rectangles change; position, stale area and parking stay.
    upgrade(next) {
      if (next?.detail) {
        if (!attachDetail(next.detail)) return false;
        layout();
        return true;
      }
      if (disposed || next?.previewKind !== 'raster' || !next.bounds || !next.spriteBounds ||
          !next.belowBitmap || !next.spriteBitmap || !next.upperBitmap ||
          Number(next.scale || 0) <= scale) return false;
      // Both crops contain the requested one; each may overhang it by one of its own pixels.
      const slack = 1 / scale + 0.01;
      const covers = next.bounds.x <= crop.x + slack && next.bounds.y <= crop.y + slack &&
        next.bounds.x + next.bounds.width >= crop.x + crop.width - slack &&
        next.bounds.y + next.bounds.height >= crop.y + crop.height - slack;
      if (!covers) return false;
      try {
        LAYERS.forEach((kind, index) => paint(canvases[index], kind, next));
      } catch {
        return false;
      }
      crop = next.bounds;
      spriteRect = spriteInCrop(next) ? crop : next.spriteBounds;
      scale = Number(next.scale);
      root.dataset.previewScale = String(scale);
      layout();
      return true;
    },
    destroy() {
      if (disposed) return;
      disposed = true;
      observer.disconnect();
      hideElsewhere();
      root.remove();
      for (const canvas of [...canvases, ...(detail?.canvases || [])]) {
        canvas.width = 0;
        canvas.height = 0;
      }
    },
  });
}
