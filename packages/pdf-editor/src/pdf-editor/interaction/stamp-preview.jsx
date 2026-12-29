// The Watermark panel's preview: the current page (painted by the shell) with the watermark on top. The watermark
// layer is drawn from the PDF the stamp writer makes for a blank page of the same size, so angle, size and opacity look
// as they will in the file (W1: a CSS imitation was turned and clipped while the file got it upright and whole).
import { t as tr } from '../i18n.js';
import React, { useEffect, useRef, useState } from 'react';
import { stampPdfPages } from '../model/page-stamps.js';
import { Field, Segmented, Slider } from '../ui/index.js';

const MAX_W = 220;
const MAX_H = 240;

export const WATERMARK_ANGLES = [
  { value: 0, label: '0°', get title() { return tr("Upright"); } },
  { value: 45, label: '45°', get title() { return tr("Diagonal, rising"); } },
  { value: -45, label: '−45°', get title() { return tr("Diagonal, falling"); } },
  { value: 90, label: '90°', get title() { return tr("Vertical"); } },
];

/** Angle and size of a watermark; `scale` is 0.2–1 of the most that fits the page at that angle. */
export function WatermarkLayoutFields({ angle, onAngle, scale, onScale, disabled = false }) {
  return <>
    <Field label={tr("Angle")}>
      <Segmented label={tr("Angle")} value={angle} options={WATERMARK_ANGLES} onChange={onAngle} disabled={disabled} size="sm" />
    </Field>
    <Slider label={tr("Size")} value={Math.round(scale * 100)} min={20} max={100} step={5} unit="%" disabled={disabled}
      onChange={value => onScale(value / 100)} />
  </>;
}

/**
 * Draws `stamp` as the stamp writer places it on a blank page of `pageSize` (points, as shown) into `canvas`,
 * `cssWidth` wide, on a transparent background. `openPdf(bytes)` returns a PDF.js document.
 */
export async function drawStampLayer({ PDFLib, openPdf, canvas, cssWidth, pageSize, stamp, deviceScale = 1 }) {
  const blank = await PDFLib.PDFDocument.create();
  blank.addPage([pageSize.width, pageSize.height]);
  const stamped = await stampPdfPages(PDFLib, await blank.save(), stamp);
  const source = await openPdf(stamped.bytes);
  try {
    const page = await source.getPage(1);
    const viewport = page.getViewport({ scale: (cssWidth / Math.max(1, pageSize.width)) * deviceScale });
    const width = Math.max(1, Math.round(viewport.width));
    const height = Math.max(1, Math.round(viewport.height));
    // Drawn off screen first, so the old layer stays until the new one is complete.
    const scratch = document.createElement('canvas');
    scratch.width = width;
    scratch.height = height;
    await page.render({ canvasContext: scratch.getContext('2d'), viewport, background: 'rgba(0,0,0,0)' }).promise;
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d').drawImage(scratch, 0, 0);
  } finally {
    await source.destroy?.();
  }
}

function fitSize(width, height) {
  const scale = Math.min(MAX_W / Math.max(1, width), MAX_H / Math.max(1, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * pageSize: the current page as shown, in points. paint(canvas, cssWidth) draws the page; renderStamp(canvas, cssWidth)
 * draws the watermark layer (null: nothing to show yet). Both repaint when their key changes.
 */
export function StampPreview({ pageSize, paint, paintKey = '', renderStamp, stampKey = '', hint = '' }) {
  const pageRef = useRef(null);
  const stampRef = useRef(null);
  const [painted, setPainted] = useState(false);
  const [stampState, setStampState] = useState('empty');
  const size = fitSize(pageSize.width, pageSize.height);

  useEffect(() => {
    let cancelled = false;
    setPainted(false);
    Promise.resolve(paint?.(pageRef.current, size.width)).then(ok => { if (!cancelled) setPainted(ok !== false); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [paintKey, size.width]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let cancelled = false;
    const canvas = stampRef.current;
    if (!renderStamp) {
      canvas?.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
      setStampState('empty');
      return undefined;
    }
    setStampState('drawing');
    // A short pause lets a dragged slider settle before the PDF is written again.
    const timer = setTimeout(() => {
      Promise.resolve(renderStamp(canvas, size.width))
        .then(() => { if (!cancelled) setStampState('ready'); })
        .catch(() => { if (!cancelled) setStampState('failed'); });
    }, 60);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [stampKey, size.width]); // eslint-disable-line react-hooks/exhaustive-deps

  return <figure className="oo-pdf-stamp-preview" aria-label={tr("Watermark preview")}>
    <span className="oo-pdf-watermark-stage" style={{ width: size.width, height: size.height }}>
      <canvas ref={pageRef} className="oo-pdf-watermark-page" aria-hidden="true" style={{ opacity: painted ? 1 : 0 }} />
      <canvas ref={stampRef} className="oo-pdf-watermark-layer" aria-hidden="true" data-stamp-state={stampState}
        data-stamp-key={stampKey} />
    </span>
    {(hint || stampState === 'failed') && <figcaption>{stampState === 'failed' ? tr("No preview for this text.") : hint}</figcaption>}
  </figure>;
}
