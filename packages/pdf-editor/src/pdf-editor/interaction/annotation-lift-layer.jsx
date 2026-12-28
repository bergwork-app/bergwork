import React, { useLayoutEffect, useRef } from 'react';
import { createPdfiumTextEditPreview } from '../text/pdfium-text-edit-preview.js';

/**
 * Over the page's tiles: the page without the shapes a gesture holds (annotation-lift.js). The page surface hands it out
 * as `pdfAnnotationLift({ boxes, annotations })` → `{ show, redraw, clear }`; `renderScale(zoom)` is the tiles' scale
 * where none is up. Drawn once per gesture, again when the page is zoomed or another commit changed it.
 */
export function AnnotationLiftLayer({ page, zoom, request, renderScale }) {
  const layerRef = useRef(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const picturesRef = useRef(new Set());
  const open = ({ boxes, annotations }) => {
    const layer = layerRef.current;
    if (!layer || typeof request !== 'function') return null;
    const sheet = layer.closest('.oo-pdf-sheet');
    const surface = sheet?.querySelector('.oo-pdf-page-surface');
    const rasters = () => [...(sheet?.querySelectorAll('canvas[data-render-scale]') || [])]
      .filter(node => node.width > 0 && node.style.visibility !== 'hidden' && !node.classList.contains('is-stage') &&
        !node.classList.contains('is-retained'));
    const state = { shown: false, closed: false, current: null };
    const draw = () => {
      if (state.closed) return;
      const host = document.createElement('div');
      host.className = 'oo-pdf-annotation-lift-picture';
      host.style.opacity = '0';
      const target = document.createElement('div');
      target.className = 'oo-pdf-annotation-lift-picture';
      host.append(target);
      layer.append(host);
      const entry = { host, painted: false };
      const previous = state.current;
      state.current = entry;
      const drop = old => { old?.preview.close({ worker: false }); old?.preview.clear(); old?.host.remove(); };
      entry.preview = createPdfiumTextEditPreview({
        editId: `committed:lift:${page.id}:${Math.random().toString(36).slice(2)}`,
        request: payload => request({}, payload),
        layer: target,
        rasters,
        anchor: () => ({ getBoundingClientRect: () => {
          const origin = (surface || layer).getBoundingClientRect();
          const z = zoomRef.current;
          return { left: origin.left + Math.min(...boxes.map(box => box.x)) * z, top: origin.top + Math.min(...boxes.map(box => box.y)) * z,
            right: origin.left + Math.max(...boxes.map(box => box.x + box.w)) * z,
            bottom: origin.top + Math.max(...boxes.map(box => box.y + box.h)) * z };
        } }),
        reach: 64,
        scale: () => {
          const scales = rasters().map(node => Number(node.dataset.renderScale)).filter(value => value > 0);
          return scales.length ? Math.max(...scales) : renderScale(zoomRef.current);
        },
        zoom: () => zoomRef.current,
        // Drawn here, in the task that has the answer: the worker's own canvases wait until it is free again.
        offscreen: false,
        slowKeyMs: Infinity,
        onFirstPaint: () => {
          drop(previous);
          if (state.current !== entry || state.closed) return;
          entry.painted = true;
          host.style.opacity = state.shown ? '1' : '0';
        },
        // An older picture stays; without one the tiles do (the shape is seen at both places, as before).
        onUnsupported: () => {
          if (state.current !== entry) return;
          state.current = previous;
          host.remove();
        },
        log: entryLog => (window.__fernworkTextEditPreviewLog ||= []).push({ ...entryLog, annotationLift: true }),
      });
      const runtime = surface?.pdfReleaseRuntime;
      entry.preview.showCommitted({ rects: boxes, revision: Number(runtime?.engine?.revision), pageIndex: page.sourceIndex,
        hideAnnotations: annotations.filter(item => !item.contentId), hiddenNativeStableIds: annotations.map(item => item.contentId).filter(Boolean),
        displayRects: true });
      state.drop = () => { drop(entry); if (previous?.host.isConnected) drop(previous); };
    };
    const picture = {
      show(shown = true) {
        state.shown = shown;
        if (state.current?.painted) state.current.host.style.opacity = shown ? '1' : '0';
      },
      redraw: draw,
      clear() {
        if (state.closed) return;
        state.closed = true;
        picturesRef.current.delete(picture);
        state.drop?.();
      },
    };
    picturesRef.current.add(picture);
    draw();
    return picture;
  };
  const openRef = useRef(open);
  openRef.current = open;
  useLayoutEffect(() => {
    const surface = layerRef.current?.closest('.oo-pdf-sheet')?.querySelector('.oo-pdf-page-surface');
    if (!surface) return undefined;
    const lift = options => openRef.current(options);
    surface.pdfAnnotationLift = lift;
    return () => { if (surface.pdfAnnotationLift === lift) surface.pdfAnnotationLift = null; };
  });
  // A zoom puts up other tiles: the page without the shapes is cut for the old ones.
  useLayoutEffect(() => { for (const picture of [...picturesRef.current]) picture.redraw(); }, [zoom]);
  useLayoutEffect(() => () => { for (const picture of [...picturesRef.current]) picture.clear(); }, []);
  return <div ref={layerRef} aria-hidden="true" className="oo-pdf-annotation-lift-layer" />;
}
