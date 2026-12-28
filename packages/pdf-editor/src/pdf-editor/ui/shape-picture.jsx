import React from 'react';
import { shapeDash, shapeParts } from '../model/shape-geometry.js';
import { hasShapeText } from '../model/shape-text.js';
import { ShapeTextLines, writeShapeTextLines } from './shape-text.jsx';

/** A drawn shape as the page draws it (model/shape-geometry.js). `writeShapePicture` moves it without React. */
export function ShapePicture({ ann, zoom, withoutText = false }) {
  const shape = shapeParts(ann);
  if (!shape) return null;
  const { width, parts, startTip, endTip } = shape;
  const w = Math.max(0.01, Number(ann.w) || 0.01), h = Math.max(0.01, Number(ann.h) || 0.01);
  const box = ann.type === 'rect' || ann.type === 'ellipse';
  const round = ann.type === 'draw' ? 'round' : undefined;
  const opacity = ann.opacity ?? 1;
  const paint = {
    fill: box && ann.fillEnabled ? ann.fill || 'none' : 'none', fillOpacity: opacity,
    stroke: width > 0 ? ann.stroke || '#000000' : 'none', strokeOpacity: opacity, strokeWidth: width,
    strokeLinecap: round, strokeLinejoin: round, strokeMiterlimit: 10,
    strokeDasharray: shapeDash(ann)?.join(' '),
  };
  return (
    <svg className={box ? 'oo-pdf-shape-picture' : 'oo-pdf-draw-svg oo-pdf-shape-picture'} data-arrow-start-tip={startTip} data-arrow-end-tip={endTip}
      viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" style={{ width: w * zoom, height: h * zoom }}>
      {parts.map(part => (part.line
        ? <line key={part.key} data-shape-part={part.key} {...part.line} {...paint} />
        : <path key={part.key} data-shape-part={part.key} data-tip={part.tip} d={part.d} {...paint} />))}
      {!withoutText && hasShapeText(ann) && <ShapeTextLines ann={ann} />}
    </svg>
  );
}

/** The picture in `node` takes the geometry of `ann` at once: a gesture writes no React state per move. */
export function writeShapePicture(node, ann, zoom) {
  const svg = node?.querySelector(':scope > .oo-pdf-shape-picture');
  const shape = svg && shapeParts(ann);
  if (!shape) return;
  const w = Math.max(0.01, Number(ann.w) || 0.01), h = Math.max(0.01, Number(ann.h) || 0.01);
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.style.width = `${w * zoom}px`;
  svg.style.height = `${h * zoom}px`;
  for (const part of shape.parts) {
    const target = svg.querySelector(`:scope > [data-shape-part="${part.key}"]`);
    if (!target) continue;
    for (const [name, value] of Object.entries(part.line || { d: part.d })) target.setAttribute(name, String(value));
  }
  if (hasShapeText(ann)) writeShapeTextLines(svg, ann);
}
