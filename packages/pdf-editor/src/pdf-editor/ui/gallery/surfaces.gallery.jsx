import React, { useState } from 'react';
import { ZoomControl } from '../../interaction/workbench-chrome.jsx';
import { PlacementSettings } from '../../interaction/placement-guides.jsx';
import { GeometryNumber } from '../../interaction/geometry-properties.jsx';
import { CommentOptionsBar } from '../../interaction/comment-tools.jsx';
import { FONT_SIZE_PRESETS, Input } from '../index.js';
import { defineGalleryEntry } from './registry.js';

// Real editor surfaces (bars, panels, dialogs) with fixed sample data, one cell per state. Add a surface here when it
// moves onto the blocks; the inventory of the live editor (test/e2e/support/ui-surfaces*.ts) opens the same surfaces in
// the running app.

const PAGE = { id: 'page-1', width: 612, height: 792, rotation: 0 };

function GuidesPanel({ guides = [], unit = 'pt', disabled = false, initial = {} }) {
  const [state, setState] = useState({ snap: false, rulers: true, guides: true, unit, list: guides, ...initial });
  return <div className="oo-ui-gallery-drawer oo-pdf-drawer-panel">
    <PlacementSettings className="oo-pdf-placement-panel" docId="gallery" page={PAGE} guides={state.list} disabled={disabled}
      snapEnabled={state.snap} onSnapEnabledChange={snap => setState(prev => ({ ...prev, snap }))}
      rulersVisible={state.rulers} onRulersVisibleChange={rulers => setState(prev => ({ ...prev, rulers }))}
      guidesVisible={state.guides} onGuidesVisibleChange={value => setState(prev => ({ ...prev, guides: value }))}
      unit={state.unit} onUnitChange={value => setState(prev => ({ ...prev, unit: value }))}
      onChange={(docId, pageId, list) => setState(prev => ({ ...prev, list }))} />
  </div>;
}

defineGalleryEntry({
  id: 'guides-panel',
  title: 'Guides & rulers panel (tools drawer)',
  kind: 'surface',
  cells: () => [
    { label: 'no guides', node: <GuidesPanel /> },
    { label: 'two guides, mm', node: <GuidesPanel unit="mm" initial={{ snap: true }}
      guides={[{ id: 'g1', axis: 'x', position: 306 }, { id: 'g2', axis: 'y', position: 120.5 }]} /> },
    { label: 'locked document', node: <GuidesPanel disabled guides={[{ id: 'g1', axis: 'x', position: 306 }]} /> },
  ],
});


// The zoom popover opens upwards from its button, so the cell leaves room above it.
function ZoomPopover({ zoom = 1 }) {
  return <div style={{ position: 'relative', width: 200, height: 520, display: 'flex', alignItems: 'flex-end' }}>
    <ZoomControl zoom={zoom} open onOpenChange={() => {}} onZoomIn={() => {}} onZoomOut={() => {}} onFitWidth={() => {}} onFitPage={() => {}}
      onSetZoom={() => {}} wheelMode="scroll" onWheelModeChange={() => {}} />
  </div>;
}

defineGalleryEntry({
  id: 'zoom-popover',
  title: 'Zoom popover (levels and typed percentage)',
  kind: 'surface',
  cells: () => [
    { label: '100 %', node: <ZoomPopover /> },
    { label: '250 %', node: <ZoomPopover zoom={2.5} /> },
  ],
});

// The mini toolbar next to a selected text, in the three ways it is built, with the font size field IN it (PDF-F32: the
// size field once tore the toolbar into two rows). The markup is the editor's (classes of pdf-tools-theme.css); the
// live editor's surfaces of the same names are checked by UI lint (rule toolbar-row), this entry shows them at rest.
// On a phone the editor puts the toolbar into the selection card's tool row (wrapping onto a second row, never scrolling sideways, PDF-F33): `is-in-card`.
const Mini = ({ children, label = 'Format' }) => <div style={{ maxWidth: '100%' }}>
  <div className={`oo-pdf-mini-toolbar${window.matchMedia('(pointer: coarse)').matches ? ' is-in-card' : ''}`} role="toolbar" aria-label={label}
    style={{ position: 'static' }}><div className="oo-pdf-mini-toolbar-body">{children}</div></div></div>;
// The closed font field names the font only and is fixed at 150 px; a long name is cut and named whole in the tooltip (PDF-F42).
const FontTrigger = ({ name }) => <div className="oo-pdf-font-field"><div className="oo-pdf-select">
  <button type="button" className="oo-pdf-select-trigger" aria-label="Font" title={name}><span className="oo-pdf-select-value">{name}</span></button></div></div>;
const ALIGN = ['Align text left', 'Center text', 'Align text right', 'Justify text'];

function LegacyMini({ size = 18.44, name = 'Arial Bold' }) {
  const [value, setValue] = useState(size);
  return <Mini><div className="oo-pdf-mini-legacy-text">
    <FontTrigger name={name} />
    {['Bold', 'Italic', 'Underline', 'Strikethrough'].map((label, index) => <button key={label} type="button" aria-label={label}
      aria-pressed={index === 0}>{'BIUS'[index]}</button>)}
    <span className="oo-pdf-mini-width" title="Font size">
      <GeometryNumber label="Size" hideLabel width="sm" presets={FONT_SIZE_PRESETS} min={4} value={value} onCommit={setValue} />
    </span>
    <span className="oo-pdf-color-menu"><button type="button" className="oo-pdf-color-well" aria-label="Text colour" style={{ '--oo-pdf-swatch': '#111111' }}>
      <span className="oo-pdf-color-well-dot" /><span>Text</span></button></span>
    <div className="oo-pdf-mini-align">{ALIGN.map(label => <button key={label} type="button" aria-label={label}>{label[0]}</button>)}</div>
  </div></Mini>;
}

function RichMini({ size = 18 }) {
  const [value, setValue] = useState(String(size));
  return <Mini><div className="oo-rich-text-inspector is-compact"><div className="oo-rich-text-toolbar">
    <FontTrigger name="Helvetica" />
    <div className="oo-rich-text-face-toggles">
      {['Bold', 'Italic', 'Underline', 'Strikethrough'].map((label, index) => <button key={label} type="button" aria-label={label}
        aria-pressed={index === 0}>{'BIUS'[index]}</button>)}
    </div>
    <label className="oo-rich-text-size">Size <Input label="Rich text size" numeric inputMode="decimal" value={value}
      onChange={event => setValue(event.target.value)} onStep={direction => setValue(String(Math.max(1, Number(value) + direction)))}
      presets={FONT_SIZE_PRESETS} onPreset={preset => setValue(String(preset))} /></label>
    <label>Color <input aria-label="Rich text color" type="color" defaultValue="#111111" /></label>
  </div></div></Mini>;
}

defineGalleryEntry({
  id: 'mini-toolbar',
  title: 'Mini toolbar of a text (with the font size field)',
  kind: 'surface',
  wide: true,
  cells: () => [
    { label: 'text from the PDF (legacy route), embedded font', node: <LegacyMini /> },
    { label: 'long font name: cut, the bar keeps its width', node: <LegacyMini name="Source Serif Pro Semibold Italic" /> },
    { label: 'text made in the editor (rich route)', node: <RichMini /> },
    { label: 'text box (comment tool options)', node: <div className="oo-pdf-shell has-floating-toolbar oo-ui-gallery-inline-bar" style={{ width: '100%' }}>
      <CommentOptionsBar tool="textbox" /></div> },
  ],
});
