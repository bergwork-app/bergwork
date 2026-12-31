import { t as tr } from '../i18n.js';
import React, { useLayoutEffect, useRef, useState } from 'react';
import { beginShapeWriting, changeWritingLook, finishShapeWriting, lookOfWriting, toggledLook, useShapeWriting } from '../interaction/shape-writing.js';
import { normalizedShapeText, SHAPE_TEXT_LINE_HEIGHT, shapeTextFrame, wrapShapeText } from '../model/shape-text.js';

const FAMILIES = { helvetica: 'Helvetica, Arial, "Liberation Sans", sans-serif', times: 'Times, "Times New Roman", "Liberation Serif", serif',
  courier: 'Courier, "Courier New", "Liberation Mono", monospace' };
const ANCHORS = { left: 'start', center: 'middle', right: 'end' };

let context = null;
function measureFor(text) {
  context ||= typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  if (!context) return value => value.length * text.fontSize * 0.5;
  const font = `${text.fontStyle} ${text.fontWeight} 100px ${FAMILIES[text.fontKey]}`;
  return value => { context.font = font; return context.measureText(value).width * text.fontSize / 100; };
}

/** The lines of a shape's text in the shape's box: `[{ text, x, y }]` (y: the baseline) and their look. */
export function shapeTextLayout(ann) {
  const text = normalizedShapeText(ann.shapeText, ann);
  if (!text) return null;
  const frame = shapeTextFrame(ann), step = text.fontSize * SHAPE_TEXT_LINE_HEIGHT;
  const lines = wrapShapeText(text.text, frame.w, measureFor(text));
  const top = frame.y + (frame.h - lines.length * step) / 2;
  const x = text.align === 'left' ? frame.x : text.align === 'right' ? frame.x + frame.w : frame.x + frame.w / 2;
  // The text writer sets the first baseline one ascent below the frame's top; Helvetica's is 0.8 of its size, in a line of 1.2.
  return { text, lines: lines.map((line, index) => ({ text: line, x, y: top + index * step + text.fontSize * 0.98 })) };
}

/** The text of a shape as SVG, in the shape's own box (points): the browser's picture while a gesture holds the shape. */
export function ShapeTextLines({ ann }) {
  const layout = shapeTextLayout(ann);
  if (!layout) return null;
  const { text, lines } = layout;
  return (
    <g data-shape-text="" fontFamily={FAMILIES[text.fontKey]} fontSize={text.fontSize} fontWeight={text.fontWeight}
      fontStyle={text.fontStyle} fill={text.color} fillOpacity={ann.opacity ?? 1} textAnchor={ANCHORS[text.align]}>
      {lines.map((line, index) => <text key={index} x={line.x} y={line.y} xmlSpace="preserve">{line.text}</text>)}
    </g>
  );
}

/** The lines of a shape that is being resized, without React (writeShapePicture). */
export function writeShapeTextLines(svg, ann) {
  const group = svg.querySelector(':scope > [data-shape-text]');
  const layout = group && shapeTextLayout(ann);
  if (!layout) return;
  while (group.childNodes.length > layout.lines.length) group.lastChild.remove();
  layout.lines.forEach((line, index) => {
    const node = group.childNodes[index] || group.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'text'));
    node.setAttribute('x', String(line.x));
    node.setAttribute('y', String(line.y));
    if (node.textContent !== line.text) node.textContent = line.text;
  });
}

/**
 * Writing in a shape: the text stands where the shape shows it, centred while it grows. Escape, Ctrl+Enter or a press
 * elsewhere end the writing and keep it (`onEnd(text, look)`). The bar changes the look meanwhile (interaction/shape-writing.js).
 */
export function ShapeTextEditor({ ann, zoom, look: startLook, typed = '', atEnd = false, onEnd }) {
  const field = useRef(null);
  const [value, setValue] = useState(() => (typed ? `${ann.shapeText?.text || ''}${typed}` : ann.shapeText?.text || ''));
  const ended = useRef(false);
  const written = useShapeWriting();
  const look = written?.id === ann.id ? written.look : startLook;
  const endRef = useRef(null);
  endRef.current = () => {
    if (ended.current) return;
    ended.current = true;
    onEnd(field.current?.value ?? value, lookOfWriting(ann.id) || startLook);
  };
  const writing = useRef(null);
  useLayoutEffect(() => {
    writing.current = beginShapeWriting({ id: ann.id, look: startLook, field: field.current, finish: () => endRef.current() });
    return () => writing.current.stop();
  }, [ann.id]);
  const frame = shapeTextFrame(ann);
  useLayoutEffect(() => {
    const node = field.current;
    if (!node) return;
    node.saveTextDraft = () => onEnd(node.value, lookOfWriting(ann.id) || startLook, true);
    node.openTextDraft = () => onEnd(node.value, lookOfWriting(ann.id) || startLook, true, true);
    node.style.height = '0px';
    const height = node.scrollHeight;
    node.style.height = `${height}px`;
    node.style.top = `${(frame.y + frame.h / 2) * zoom - height / 2}px`;
  });
  useLayoutEffect(() => {
    const node = field.current;
    node?.focus({ preventScroll: true });
    // Typed on the selected shape: the letter goes behind what is there; a double click takes all of it.
    if (typed || atEnd) node?.setSelectionRange(node.value.length, node.value.length);
    else node?.select();
  }, []);
  return (
    <textarea ref={field} className="oo-pdf-shape-text-editor" aria-label={tr("Text in the shape")} rows={1} wrap="soft" spellCheck={false} value={value}
      style={{ left: frame.x * zoom, width: frame.w * zoom, fontFamily: FAMILIES[look.fontKey], fontSize: look.fontSize * zoom, fontWeight: look.fontWeight,
        fontStyle: look.fontStyle, lineHeight: SHAPE_TEXT_LINE_HEIGHT, textAlign: look.align, color: look.color }}
      onChange={event => setValue(event.target.value)} onBlur={event => writing.current?.blurred(event)} onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return; // Escape and Enter are the input method's
        if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) { event.preventDefault(); finishShapeWriting(); }
        const style = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey ? { b: 'bold', i: 'italic' }[event.key.toLowerCase()] : '';
        if (style) { event.preventDefault(); changeWritingLook(toggledLook(look, style)); }
      }} />
  );
}
