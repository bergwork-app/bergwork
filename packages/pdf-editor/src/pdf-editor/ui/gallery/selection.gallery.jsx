import React, { useLayoutEffect, useRef, useState } from 'react';
import { Button, ContextCard, IconButton, NumberField, ObjectPreview, PointerChip, PopoverSurface, StackList, StackSwitcher } from '../index.js';
import { updateSelectionGrips } from '../text-selection-grips.js';
import { TextRangeGrips } from '../text-range-grips.jsx';
import { defineGalleryEntry } from './registry.js';

// Selection chrome (PDF-A16, PDF-A17, PDF-F14) with the data the editor shows for the selection fixture
// (test/e2e/support/selection-fixtures.mjs): the label "GA" on a garage on a parking area, a line, a scanned plan.
// Names, details and previews are what `stackEntries` reads from the page (selection-stack.js).
const noop = () => {};
const rect = (w, h) => `M 0 ${h} L 0 0 L ${w} 0 L ${w} ${h} L 0 ${h} Z`;
const STACK = [
  { key: 'text:ga', label: '“GA”', type: 'Text · Helvetica Bold 16 pt', icon: 'type', note: 'first hit', position: 'top' },
  { key: 'path:garage', label: 'Rectangle', type: '24.7 × 17.6 mm · 1.2 pt', icon: 'shapes', swatch: '#1a1a1a',
    preview: { d: rect(70, 50), w: 70, h: 50, stroke: '#1a1a1a', fill: '#d9d9e0' } },
  { key: 'path:area', label: 'Rectangle', type: '42.3 × 28.2 mm', icon: 'shapes', swatch: '#f9d95a',
    preview: { d: rect(120, 80), w: 120, h: 80, stroke: '', fill: '#f9d95a' } },
  { key: 'path:road', label: 'Polyline', type: '91.7 mm · 0.5 pt', icon: 'shapes', swatch: '#664d33',
    preview: { d: 'M 0 60 L 40 40 L 90 28 L 140 0', w: 140, h: 60, stroke: '#664d33', fill: '' } },
  { key: 'image:scan', label: 'Image', type: '297 × 210 mm', icon: 'image', note: 'page image', position: 'bottom' },
];
const LONG = STACK.map((item, index) => index === 0
  ? { ...item, label: '“Garage mit Carport und Abstellraum Nord-West”', type: 'Text · Helvetica 9 pt' } : item);

function LiveStack({ initial = 1, items = STACK, ...rest }) {
  const [index, setIndex] = useState(initial);
  return <StackSwitcher items={items} index={index} onPick={setIndex} onPreview={noop} {...rest} />;
}

defineGalleryEntry({
  id: 'stack-switcher',
  title: 'StackSwitcher (objects at one point)',
  cells: () => [
    { label: 'top object (↑ off)', node: <LiveStack initial={0} /> },
    { label: 'second of five', node: <LiveStack initial={1} /> },
    { label: 'bottom object (↓ off)', node: <LiveStack initial={4} /> },
    { label: 'long name', node: <LiveStack items={LONG} initial={0} /> },
    { label: 'compact (phone card, Properties)', node: <LiveStack compact shortcuts={false} /> },
    { label: 'name hover', node: <StackSwitcher items={STACK} index={1} onPick={noop} data-ui-force="hover" /> },
    { label: 'list', node: <PopoverSurface className="is-menu oo-ui-stack-list">
      <StackList items={STACK} index={1} title="At this point (5)" hint="Alt+click" onPick={noop} />
    </PopoverSurface> },
    { label: 'list, touch (no shortcut), long name', node: <PopoverSurface className="is-menu oo-ui-stack-list">
      <StackList items={LONG} index={0} title="At this point (5)" onPick={noop} />
    </PopoverSurface> },
  ],
});

defineGalleryEntry({
  id: 'pointer-chip',
  title: 'PointerChip (at the pointer)',
  cells: () => [
    { label: 'turning', node: <PointerChip static>28.0°</PointerChip> },
    { label: 'turning, Shift', node: <PointerChip static>-45.0°</PointerChip> },
    { label: 'Alt held: next object', node: <PointerChip static>Alt+click: Rectangle</PointerChip> },
    { label: 'accent', node: <PointerChip static tone="accent">2 / 5</PointerChip> },
    { label: 'long text', node: <PointerChip static>Alt+click: “Garage mit Carport und Abstellraum Nord-West”</PointerChip> },
  ],
});

// The card's tool row as the editor fills it for a selected path: fill and stroke wells, the stroke width, Edit points,
// opacity, duplicate, delete (phone-selection-card.jsx; the wells and the width come from the Properties panel).
const dot = color => <span style={{ width: 14, height: 14, borderRadius: '50%', background: color,
  boxShadow: 'inset 0 0 0 1px var(--pdf-accent)', display: 'inline-block' }} />;
const pathTools = <>
  <Button variant="quiet" icon={dot('#d9d9e0')}>Fill</Button>
  <Button variant="quiet" icon={dot('#1a1a1a')}>Stroke</Button>
  <NumberField label="Width" labelPosition="start" value={1.2} unit="pt" width={92} onCommit={noop} />
  <Button variant="quiet" icon="pen-tool">Edit points</Button>
  <Button variant="quiet" icon="circle">{'100 %'}</Button>
  <IconButton icon="copy" label="Duplicate" />
  <IconButton icon="trash-2" label="Delete" />
</>;

function Card({ entry = STACK[1], stack = true, row = pathTools, detent: initial = 'peek', ...rest }) {
  const [detent, setDetent] = useState(initial);
  const [index, setIndex] = useState(STACK.indexOf(entry) >= 0 ? STACK.indexOf(entry) : 1);
  return <div style={{ width: 358 }}>
    <ContextCard inline label="Selection" title={entry.label} icon={entry.preview ? <ObjectPreview entry={entry} size={16} /> : entry.icon}
      onDetentChange={setDetent} detent={detent} row={row}
      stack={stack ? <StackSwitcher compact shortcuts={false} items={STACK} index={index} onPick={setIndex} /> : null} {...rest}>
      <div style={{ padding: 12, display: 'grid', gap: 8 }}>
        <NumberField label="X" labelPosition="start" value={67.1} unit="mm" onCommit={noop} />
        <NumberField label="Y" labelPosition="start" value={145.2} unit="mm" onCommit={noop} />
      </div>
    </ContextCard>
  </div>;
}

defineGalleryEntry({
  id: 'context-card',
  title: 'ContextCard (phone selection card)',
  cells: () => [
    { label: 'peek, stacked', node: <Card /> },
    { label: 'peek, one object', node: <Card entry={STACK[3]} stack={false} /> },
    { label: 'opacity drilled in', node: <Card drill={{ id: 'opacity', title: 'Opacity', onBack: noop }}
      row={<>
        <input type="range" aria-label="Opacity" min="0" max="100" defaultValue="80" style={{ flex: '1 1 auto', width: 0, minWidth: 0 }} />
        <span style={{ flex: 'none', paddingRight: 8 }}>{'80 %'}</span>
      </>} /> },
    { label: 'text, long name', node: <Card entry={LONG[0]} row={<>
      <Button variant="quiet" iconEnd="chevron-down">Helvetica</Button>
      <IconButton icon="type" label="Bold" />
      <Button variant="quiet" icon="circle">{'100 %'}</Button>
    </>} /> },
    { label: 'pulled up (half)', node: <Card detent="half" /> },
    // A phone held sideways: one row at rest, the name beside the tools, ✕ ends the selection (the card is in the dock's place).
    { label: 'sideways (one row)', node: <Card entry={LONG[0]} stack={false} oneRow onClose={noop} row={<>
      <Button variant="quiet" iconEnd="chevron-down">Helvetica Bold</Button>
      <IconButton icon="bold" label="Bold" />
      <IconButton icon="italic" label="Italic" />
      <NumberField label="Size" value={22} unit="pt" width={84} onCommit={noop} />
      <IconButton icon="align-left" label="Align left" />
    </>} /> },
    // Several objects at the point: the count opens the list, no arrows in one row; the head never runs into the tools.
    { label: 'sideways, stacked', node: <Card oneRow onClose={noop} row={<>
      <NumberField label="Text size" labelPosition="hidden" value={14} unit="pt" width={84} onCommit={noop} />
      <IconButton icon="bold" label="Bold" />
      <IconButton icon="italic" label="Italic" />
    </>} /> },
    // Writing (mobile concept group C): one row on the keyboard, the tools scroll sideways, Done stays at the end.
    { label: 'typing bar (Done)', node: <Card entry={LONG[0]} stack={false} onDone={noop} row={<>
      <Button variant="quiet" iconEnd="chevron-down">Helvetica Bold</Button>
      <IconButton icon="bold" label="Bold" />
      <IconButton icon="italic" label="Italic" />
      <IconButton icon="underline" label="Underline" />
      <NumberField label="Size" value={22} unit="pt" width={84} onCommit={noop} />
      <IconButton icon="align-left" label="Align left" />
    </>} /> },
  ],
});

function WordSelection() {
  const layer = useRef(null);
  useLayoutEffect(() => {
    updateSelectionGrips(layer.current, null, null, {
      start: { x: 32, y: 54 }, end: { x: 108, y: 54 },
      caret: { up: { x: 0, y: -20 }, down: { x: 0, y: 6 } }, css: { x: 1, y: 1 },
    });
  }, []);
  return <svg ref={layer} className="oo-pdf-positioned-text" style={{ position: 'relative', background: 'white' }}
    width="140" height="96" aria-hidden="true">
    <rect className="oo-pdf-positioned-selection" x="32" y="34" width="76" height="26" />
    <text x="32" y="54" fontSize="20" textLength="76" fill="black">Garage</text>
  </svg>;
}

defineGalleryEntry({
  id: 'text-selection-grips',
  title: 'Text selection grips',
  cells: () => [{ label: 'Selected word on paper', node: <WordSelection /> }],
});

// Two marked lines on paper; `turned` is a page turned by 90°.
const MarkedText = ({ turned = false }) => <div style={{ position: 'relative', width: 200, height: 150, background: '#fff' }}>
  <span style={{ position: 'absolute', background: '#ffe066', ...(turned ? { left: 90, top: 30, width: 20, height: 80 } : { left: 60, top: 50, width: 110, height: 20 }) }} />
  <span style={{ position: 'absolute', background: '#ffe066', ...(turned ? { left: 64, top: 30, width: 20, height: 60 } : { left: 30, top: 76, width: 90, height: 20 }) }} />
  <TextRangeGrips onDrag={() => {}} places={turned
    ? [{ side: 'start', x: 110, y: 30, out: [1, 0] }, { side: 'end', x: 64, y: 90, out: [-1, 0] }]
    : [{ side: 'start', x: 60, y: 50, out: [0, -1] }, { side: 'end', x: 120, y: 96, out: [0, 1] }]} />
</div>;

defineGalleryEntry({
  id: 'text-range-grips',
  title: 'Grips of a text mark (touch)',
  cells: () => [
    { label: 'two lines', node: <MarkedText /> },
    { label: 'on a turned page', node: <MarkedText turned /> },
  ],
});
