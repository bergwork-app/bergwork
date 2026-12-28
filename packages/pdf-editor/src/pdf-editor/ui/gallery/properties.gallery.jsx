import React, { useState } from 'react';
import { GeometrySection } from '../../interaction/geometry-properties.jsx';
import { PageProperties, PropertiesSkeleton } from '../../interaction/page-properties.jsx';
import { SharedSelectionFields } from '../../interaction/shared-fields.jsx';
import {
  Button, Checkbox, ColorWell, FieldRow, IconButton, Input, ObjectHeader, PanelSection, Select, Slider, TextArea, ToggleButton, ToggleGroup,
  ToolOptionsStatus,
} from '../index.js';
import { defineGalleryEntry } from './registry.js';

// The Properties panel (PDF-A18, Variant A "Inspector") in every state of the design, built from the same blocks and
// composed sections as the live panel (pdf-tools-shell.jsx Inspector): text, shape, several objects (Mixed), locked,
// loading, an error at a field, and the page when nothing is selected.
const noop = () => {};
const FONTS = [{ value: 'helvetica', label: 'Helvetica Bold' }, { value: 'inter', label: 'Inter' }];
const STYLE = [
  { value: 'bold', label: 'Bold', icon: 'bold', iconOnly: true }, { value: 'italic', label: 'Italic', icon: 'italic', iconOnly: true },
  { value: 'underline', label: 'Underline', icon: 'underline', iconOnly: true }, { value: 'strike', label: 'Strikethrough', icon: 'strikethrough', iconOnly: true },
];
const ALIGN = ['left', 'center', 'right', 'justify'].map(value => ({ value, label: `Align ${value}`, icon: `align-${value}`, iconOnly: true }));
const ALIGN_PAGE = ['left', 'center', 'right', 'top', 'middle', 'bottom'].map(value => `objects-align-${value}`);
const TEXT_ENTRY = { key: 'a', x: 64.1, y: 58.4, w: 347.3, h: 19.9, angle: 0 };
const geometry = { item: TEXT_ENTRY, dimensions: TEXT_ENTRY, draftScope: 'gallery', keepRatio: false, canKeepRatio: true, canResize: true,
  canRotate: true, orientationDegrees: 0, onChange: noop, onRotate: noop, onKeepRatioChange: noop };
const rotate = <span className="oo-pdf-rotate-row" role="group" aria-label="Rotate by 90°">
  <IconButton variant="secondary" label="Rotate left" icon="rotate-ccw" /><IconButton variant="secondary" label="Rotate right" icon="rotate-cw" />
</span>;

function Panel({ children }) {
  return <aside className="oo-pdf-inspector is-tab-properties oo-ui-gallery-properties" aria-label="Properties">{children}</aside>;
}

function Head({ icon = 'type', title = 'Fernwork document review', subtitle = 'Text · page 1', locked = false, disabled = false }) {
  return <>
    <ObjectHeader icon={icon} title={title} subtitle={subtitle} />
    {/* Variant A: hide, lock and rename in sight, the rest (arrange, duplicate, delete) in „…“ (see the menu entry). */}
    <div className="oo-pdf-layer-toolbar" role="group" aria-label="Actions">
      <ToggleButton label="Hide layer in editor" icon="eye" pressed={false} onPressedChange={noop} />
      <ToggleButton label="Lock layer" icon={locked ? 'lock' : 'unlock'} pressed={locked} onPressedChange={noop} />
      <ToggleButton label="Rename layer" icon="pencil" pressed={false} onPressedChange={noop} disabled={disabled} />
      <span className="oo-pdf-layer-toolbar-gap" aria-hidden="true" />
      <IconButton label="More layer actions" icon="ellipsis" aria-haspopup="menu" aria-expanded={false} />
    </div>
    {locked && <div className="oo-pdf-lock-strip">
      <ToolOptionsStatus tone="info" icon="lock" title="Locked: nothing moves or changes by accident">Locked</ToolOptionsStatus>
      <Button size="sm">Unlock</Button>
    </div>}
  </>;
}

function TextSections({ disabled = false, mixed = false, size = 27, error = '' }) {
  const [text, setText] = useState('Fernwork document review');
  const [align, setAlign] = useState(['left']);
  const [style, setStyle] = useState(mixed ? [] : ['bold']);
  const [opacity, setOpacity] = useState(100);
  return <fieldset className="oo-pdf-layer-details" disabled={disabled}>
    <PanelSection title="Text">
      <TextArea label="Text" rows={3} value={text} onChange={event => setText(event.target.value)} disabled={disabled} />
      <ToggleGroup label="Text alignment" className="oo-pdf-text-align" value={align} options={ALIGN} onChange={next => setAlign(next.slice(-1))} />
      <Checkbox label="Wrap text in a box" checked={false} onChange={noop} />
    </PanelSection>
    <PanelSection title="Font">
      <div className="oo-rich-text-toolbar">
        <Select label="Font" labelPosition="hidden" value="helvetica" options={FONTS} onChange={noop} mixed={mixed} />
        <FieldRow className="oo-rich-text-style-row">
          <Input label="Size" unit="pt" numeric onStep={noop} value={mixed ? '' : String(size)} placeholder={mixed ? 'Mixed' : ''} onChange={noop}
            invalid={Boolean(error)} error={error || undefined} />
          <ToggleGroup label="Character style" className="oo-rich-text-face-toggles" value={style} onChange={setStyle}
            options={STYLE.map(option => ({ ...option, mixed: mixed && option.value === 'bold' }))} />
        </FieldRow>
        <ColorWell label="Color" showValue value="#142138" mixed={mixed} onChange={noop} />
      </div>
    </PanelSection>
    <PanelSection title="Appearance">
      <Slider label="Opacity" labelPosition="hidden" value={opacity} min={0} max={100} unit="%" onChange={setOpacity} />
    </PanelSection>
  </fieldset>;
}

function ShapeSections() {
  return <fieldset className="oo-pdf-layer-details">
    <PanelSection title="Appearance"><Slider label="Opacity" labelPosition="hidden" value={100} unit="%" onChange={noop} /></PanelSection>
    <PanelSection title="Fill & stroke">
      <FieldRow><ColorWell label="Fill" showValue value="#ED8C2E" onChange={noop} /><ColorWell label="Stroke" showValue value="#94400F" onChange={noop} /></FieldRow>
      <Input label="Stroke width" prefix="–" unit="pt" numeric onStep={noop} value="3" onChange={noop} />
      <FieldRow><Checkbox label="Fill shape" checked onChange={noop} /><Checkbox label="Stroke shape" checked onChange={noop} /></FieldRow>
    </PanelSection>
  </fieldset>;
}

function Position({ disabled = false }) {
  return <fieldset className="oo-pdf-layer-details" disabled={disabled}>
    <GeometrySection summary="X 64 · Y 58 · 347 × 20" fields={geometry} rotateButtons={rotate} />
    <PanelSection title="Align">
      <div className="oo-pdf-align-row" role="group" aria-label="Position on page">
        {ALIGN_PAGE.map(icon => <IconButton key={icon} label={icon.replace('objects-', '')} icon={icon} />)}
      </div>
    </PanelSection>
  </fieldset>;
}

const MIXED_ENTRIES = [
  { key: 'a', x: 64.1, y: 58.4, w: 347.3, h: 19.9, angle: 0 }, { key: 'b', x: 64.1, y: 112.8, w: 210.5, h: 15.2, angle: 0 },
];

const entry = (id, title, cells) => defineGalleryEntry({ id, title, kind: 'surface', cells: () => cells });

entry('properties-text', 'Properties panel: text', [
  { label: 'text', node: <Panel><Head /><TextSections /><Position /></Panel> },
]);
entry('properties-shape', 'Properties panel: shape', [
  { label: 'shape', node: <Panel><Head icon="shapes" title="Shape" subtitle="Shape · page 1" /><ShapeSections /><Position /></Panel> },
]);
entry('properties-mixed', 'Properties panel: several objects (Mixed)', [
  { label: 'Mixed', node: <Panel>
    <ObjectHeader icon="boxes" title="2 objects" subtitle="Selected · page 1" />
    <SharedSelectionFields entries={MIXED_ENTRIES} onCommit={noop} />
  </Panel> },
  { label: 'same values', node: <Panel>
    <ObjectHeader icon="boxes" title="2 objects" subtitle="Selected · page 1" />
    <SharedSelectionFields entries={[MIXED_ENTRIES[0], { ...MIXED_ENTRIES[0], key: 'c' }]} onCommit={noop} />
  </Panel> },
]);
entry('properties-locked', 'Properties panel: locked', [
  { label: 'locked', node: <Panel><Head locked disabled /><TextSections disabled /></Panel> },
]);
entry('properties-error', 'Properties panel: error at a field', [
  { label: 'error at a field', node: <Panel><Head /><TextSections size={0} error="Enter a number of at least 1." /></Panel> },
]);
entry('properties-page', 'Properties panel: loading, and the page when nothing is selected', [
  { label: 'loading', node: <Panel><PropertiesSkeleton /></Panel> },
  { label: 'nothing selected: the page', node: <Panel><PageProperties page={{ width: 841.89, height: 595.28, rotation: 0 }} pageNumber={1} scale="1:500" /></Panel> },
]);

defineGalleryEntry({
  id: 'input',
  title: 'Input, TextArea',
  cells: () => [
    { label: 'text', node: <div style={{ width: 200 }}><Input label="Layer name" value="Neubau" onChange={noop} /></div> },
    { label: 'tag', node: <div style={{ width: 200 }}><Input label="X" prefix="X" numeric onStep={noop} value="64.052" onChange={noop} /></div> },
    { label: 'tag and unit', node: <div style={{ width: 200 }}><Input label="Size" prefix="S" unit="pt" numeric onStep={noop} value="27" onChange={noop} /></div> },
    { label: 'unit', node: <div style={{ width: 120 }}><Input label="Size" unit="pt" numeric onStep={noop} value="27" onChange={noop} /></div> },
    { label: 'mixed', node: <div style={{ width: 200 }}><Input label="X" prefix="X" placeholder="Mixed" numeric onStep={noop} value="" onChange={noop} /></div> },
    { label: 'focus', node: <div style={{ width: 200 }}><Input label="X" prefix="X" data-ui-force="focus" value="64" onChange={noop} /></div> },
    { label: 'disabled', node: <div style={{ width: 200 }}><Input label="X" prefix="X" disabled value="64" onChange={noop} /></div> },
    { label: 'error', node: <div style={{ width: 200 }}><Input label="W" prefix="W" error="Enter a number of at least 1." value="0" onChange={noop} /></div> },
    { label: 'textarea', node: <div style={{ width: 240 }}><TextArea label="Text" rows={3} value="Fernwork document review" onChange={noop} /></div> },
    { label: 'textarea, disabled', node: <div style={{ width: 240 }}><TextArea label="Text" disabled value="Fernwork document review" onChange={noop} /></div> },
    { label: 'textarea, error', node: <div style={{ width: 240 }}><TextArea label="Text" error="The text cannot be empty." value="" onChange={noop} /></div> },
  ],
});
