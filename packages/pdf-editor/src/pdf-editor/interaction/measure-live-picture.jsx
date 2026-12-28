import React, { useEffect, useRef, useState } from 'react';
import { CAPTION_FONTS, captionWidth } from '../engine/measure-annotations.js';
import { measurementWrite, shapeWrite } from '../engine/native-annotation-writes.js';
import { appearanceParts } from '../model/appearance-svg.js';
import { kindWithPoints } from '../model/dimension.js';

const FAMILIES = { helvetica: 'Helvetica, Arial, "Liberation Sans", sans-serif', times: 'Times, "Times New Roman", "Liberation Serif", serif',
  courier: 'Courier, "Courier New", "Liberation Mono", monospace' };
const familyOf = key => FAMILIES[Object.keys(CAPTION_FONTS).find(name => CAPTION_FONTS[name].key === key)] || FAMILIES.helvetica;
const fontOf = key => Object.keys(CAPTION_FONTS).find(name => CAPTION_FONTS[name].key === key) || 'helvetica';

/**
 * What the commit of a dragged measurement or markup will write (`edit`: the gesture's points, offset or dx/dy), drawn
 * by the browser meanwhile: `{ content, rect }`, or `{ bitmap: true, rect }` for one that keeps another look (a stamp,
 * another program's markup that is only moved).
 */
export function measureEditPicture(item, edit, { rotation = 0, locale, measurement = false } = {}) {
  if (!edit || item.kind === 'stamp' || (!item.own && edit.dx != null)) {
    const [dx, dy] = [Number(edit?.dx) || 0, Number(edit?.dy) || 0];
    // `from`: where it was when it was taken. Once the commit is in, the item itself stands at its new place already.
    const from = edit?.from || item.rect;
    return Array.isArray(from) ? { bitmap: true, rect: [from[0] + dx, from[1] + dy, from[2] + dx, from[3] + dy] } : null;
  }
  try {
    const style = { color: item.color, width: item.width };
    if (!measurement) return shapeWrite({ kind: item.kind, points: edit.points, style, existing: item }).picture;
    return measurementWrite({ kind: kindWithPoints(item.kind, edit.points.length), points: edit.points, scale: item.scale, existing: item, rotation, locale,
      style: { ...style, ...(edit.offset != null ? { offset: edit.offset } : {}) } }).picture;
  } catch {
    return null; // points that make no measurement yet
  }
}

function Bitmap({ load, box }) {
  const canvasRef = useRef(null);
  const [bitmap, setBitmap] = useState(null);
  useEffect(() => {
    let ended = false;
    let value = null;
    Promise.resolve(load()).then(next => {
      value = next || null;
      if (ended) value?.close?.(); else setBitmap(value);
    }, () => {});
    return () => { ended = true; value?.close?.(); };
  }, []);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !bitmap) return;
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
    canvas.dataset.painted = '';
  }, [bitmap]);
  return (
    <foreignObject x={box.x} y={box.y} width={Math.max(0.01, box.w)} height={Math.max(0.01, box.h)}>
      <canvas ref={canvasRef} style={{ display: 'block', width: '100%', height: '100%' }} />
    </foreignObject>
  );
}

/** The picture of a dragged measurement on its page: `matrix` puts PDF user space into the page as shown (points). */
export function MeasureLivePicture({ id, picture, matrix, box, zoom, loadBitmap }) {
  if (!picture) return null;
  if (picture.bitmap) {
    return <g data-measure-live={id} className="oo-pdf-measure-live" transform={`scale(${zoom})`}><Bitmap load={loadBitmap} box={box} /></g>;
  }
  return (
    <g data-measure-live={id} className="oo-pdf-measure-live" opacity={picture.look?.opacity} transform={`scale(${zoom}) matrix(${matrix.join(' ')})`}>
      {appearanceParts(picture.content).map((part, index) => (part.text != null
        ? <text key={index} transform={`matrix(${part.matrix.join(' ')}) scale(1 -1)`} fontFamily={familyOf(part.font)} fontSize={part.size}
          fill={part.fill} textLength={captionWidth(part.text, part.size, fontOf(part.font))} lengthAdjust="spacingAndGlyphs">{part.text}</text>
        : <path key={index} d={part.d} transform={part.matrix ? `matrix(${part.matrix.join(' ')})` : undefined} fill={picture.look?.fill || part.fill} fillOpacity={part.fillOpacity}
          strokeDasharray={picture.look?.dash?.join(' ')}
          stroke={part.stroke} strokeWidth={part.width} strokeLinecap={part.cap} strokeLinejoin={part.join} />))}
    </g>
  );
}
