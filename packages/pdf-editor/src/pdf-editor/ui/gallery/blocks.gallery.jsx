import React, { useState } from 'react';
import {
  Button, Checkbox, ColorWell, DialogSurface, editedElsewhereText, FieldRow, FONT_SIZE_PRESETS, IconButton, Input, MenuList, Note, NumberField, ObjectHeader, PanelSection,
  PopoverPanelSurface, PopoverSurface, ProgressBanner, Segmented, Select, SessionNotice, Skeleton, Slider, SplitButton, Switch, ToggleButton,
  ToggleGroup, ToolOptionsBar, ToolOptionsGroup, ToolOptionsStatus, UiLocale, ValueRow,
} from '../index.js';
import { defineGalleryEntry } from './registry.js';

// Every block in every state it can show. Hover and focus are forced with data-ui-force so they show without a mouse.
const noop = () => {};
const UNITS = [{ value: 'pt', label: 'Points (pt)' }, { value: 'mm', label: 'Millimeters (mm)' }, { value: 'in', label: 'Inches (in)' }];
const LENGTH_UNITS = [{ value: 'm', label: 'Meters (m)' }, { value: 'cm', label: 'Centimeters (cm)' }, { value: 'mm', label: 'Millimeters (mm)' }];
const SEGMENTS = [{ value: 'left', label: 'Left' }, { value: 'center', label: 'Center' }, { value: 'right', label: 'Right' }];
const ICON_SEGMENTS = [
  { value: 'left', label: 'Align left', icon: 'align-left', iconOnly: true },
  { value: 'center', label: 'Align center', icon: 'align-center', iconOnly: true },
  { value: 'right', label: 'Align right', icon: 'align-right', iconOnly: true },
];

function Live({ initial, children }) {
  const [value, setValue] = useState(initial);
  return children(value, setValue);
}

const buttonStates = variant => [
  { label: `${variant}`, node: <Button variant={variant} onClick={noop}>Save copy</Button> },
  { label: 'hover', node: <Button variant={variant} data-ui-force="hover">Save copy</Button> },
  { label: 'focus', node: <Button variant={variant} data-ui-force="focus">Save copy</Button> },
  { label: 'disabled', node: <Button variant={variant} disabled>Save copy</Button> },
  { label: 'busy', node: <Button variant={variant} busy>Saving</Button> },
];

defineGalleryEntry({
  id: 'button',
  title: 'Button',
  cells: () => [
    ...['primary', 'secondary', 'quiet', 'danger'].flatMap(buttonStates),
    { label: 'sm', node: <Button size="sm">Small</Button> },
    { label: 'md', node: <Button>Medium</Button> },
    { label: 'lg', node: <Button size="lg">Large</Button> },
    { label: 'icon + text', node: <Button icon="download">Export</Button> },
    { label: 'opens a popover: closed', node: <Button variant="quiet" icon="ruler" iconEnd="chevron-down" open={false}>1 : 500</Button> },
    { label: 'opens a popover: open (calm fill)', node: <Button variant="quiet" icon="ruler" iconEnd="chevron-down" open>1 : 500</Button> },
    { label: 'secondary, open', node: <Button iconEnd="chevron-down" open>3 measurements</Button> },
    { label: 'long text', node: <div style={{ width: 132 }}><Button block>Export all pages as images</Button></div> },
  ],
});

defineGalleryEntry({
  id: 'icon-button',
  title: 'IconButton',
  cells: () => ['quiet', 'secondary', 'primary', 'danger'].flatMap(variant => [
    { label: variant, node: <IconButton variant={variant} icon={variant === 'danger' ? 'x' : 'ruler'} label="Rulers" onClick={noop} /> },
    { label: 'hover', node: <IconButton variant={variant} icon="ruler" label="Rulers" data-ui-force="hover" /> },
    { label: 'focus', node: <IconButton variant={variant} icon="ruler" label="Rulers" data-ui-force="focus" /> },
    { label: 'disabled', node: <IconButton variant={variant} icon="ruler" label="Rulers" disabled /> },
    { label: 'busy', node: <IconButton variant={variant} icon="ruler" label="Rulers" busy /> },
  ]),
});

defineGalleryEntry({
  id: 'toggle-button',
  title: 'ToggleButton',
  cells: () => [
    { label: 'off', node: <ToggleButton icon="magnet" label="Snap" pressed={false} onPressedChange={noop} /> },
    { label: 'on', node: <ToggleButton icon="magnet" label="Snap" pressed onPressedChange={noop} /> },
    { label: 'off, hover', node: <ToggleButton icon="magnet" label="Snap" pressed={false} onPressedChange={noop} data-ui-force="hover" /> },
    { label: 'on, focus', node: <ToggleButton icon="magnet" label="Snap" pressed onPressedChange={noop} data-ui-force="focus" /> },
    { label: 'disabled', node: <ToggleButton icon="magnet" label="Snap" pressed={false} onPressedChange={noop} disabled /> },
    { label: 'text, off', node: <ToggleButton icon="pencil" pressed={false} onPressedChange={noop}>Edit</ToggleButton> },
    { label: 'text, on', node: <ToggleButton icon="pencil" pressed onPressedChange={noop}>Edit</ToggleButton> },
    { label: 'secondary', node: <ToggleButton variant="secondary" icon="eye" label="Show guides" pressed={false} onPressedChange={noop} /> },
    { label: 'live', node: <Live initial={false}>{(pressed, set) => <ToggleButton icon="pencil" pressed={pressed} onPressedChange={set}>Edit</ToggleButton>}</Live> },
  ],
});

const SPLIT_ITEMS = [
  { id: 'line', label: 'Distance', checked: true }, { id: 'perimeter', label: 'Perimeter', checked: false },
  { id: 'area', label: 'Area', checked: false },
];

defineGalleryEntry({
  id: 'split-button',
  title: 'SplitButton',
  cells: () => [
    { label: 'normal', node: <SplitButton label="Measure" icon="measure-distance" items={SPLIT_ITEMS} onClick={noop}>Measure</SplitButton> },
    { label: 'pressed', node: <SplitButton label="Measure" icon="measure-distance" items={SPLIT_ITEMS} pressed onClick={noop}>Measure</SplitButton> },
    { label: 'icon only', node: <SplitButton label="Measure" icon="measure-distance" items={SPLIT_ITEMS} onClick={noop} /> },
    { label: 'quiet', node: <SplitButton variant="quiet" label="Measure" icon="measure-distance" items={SPLIT_ITEMS} onClick={noop}>Measure</SplitButton> },
    { label: 'disabled', node: <SplitButton label="Measure" icon="measure-distance" items={SPLIT_ITEMS} disabled onClick={noop}>Measure</SplitButton> },
  ],
});

defineGalleryEntry({
  id: 'checkbox',
  title: 'Checkbox and Switch',
  cells: () => [
    { label: 'off', node: <Checkbox label="Show rulers" onChange={noop} /> },
    { label: 'on', node: <Checkbox label="Show rulers" checked onChange={noop} /> },
    { label: 'mixed', node: <Checkbox label="Show rulers" indeterminate onChange={noop} /> },
    { label: 'hover', node: <Checkbox label="Show rulers" data-ui-force="hover" onChange={noop} /> },
    { label: 'focus', node: <Checkbox label="Show rulers" checked data-ui-force="focus" onChange={noop} /> },
    { label: 'disabled', node: <Checkbox label="Show rulers" disabled onChange={noop} /> },
    { label: 'disabled, on', node: <Checkbox label="Show rulers" checked disabled onChange={noop} /> },
    { label: 'error', node: <Checkbox label="Accept the terms" invalid onChange={noop} /> },
    { label: 'long label', node: <div style={{ width: 180 }}><Checkbox label="Snap moved and resized objects to page edges and centers" checked onChange={noop} /></div> },
    { label: 'switch off', node: <Switch label="Live preview" onChange={noop} /> },
    { label: 'switch on', node: <Switch label="Live preview" checked onChange={noop} /> },
    { label: 'switch focus', node: <Switch label="Live preview" checked data-ui-force="focus" onChange={noop} /> },
    { label: 'switch disabled', node: <Switch label="Live preview" disabled onChange={noop} /> },
  ],
});

defineGalleryEntry({
  id: 'number-field',
  title: 'NumberField',
  cells: () => [
    { label: 'value + unit', node: <NumberField label="Width" value={210} unit="mm" onCommit={noop} /> },
    { label: 'decimal point', node: <NumberField label="Scale 1 :" value={499.5} onCommit={noop} /> },
    { label: 'UiLocale with comma (a translation)', node: <UiLocale decimalSeparator=","><NumberField label="Maßstab 1 :" value={499.5} onCommit={noop} /></UiLocale> },
    { label: 'focus', node: <NumberField label="Width" value={210} unit="mm" data-ui-force="focus" onCommit={noop} /> },
    { label: 'mixed', node: <NumberField label="Width" value={null} mixed unit="mm" onCommit={noop} /> },
    { label: 'error', node: <NumberField label="Width" value={210} unit="mm" error="Enter a number from 1 to 5000." onCommit={noop} /> },
    { label: 'disabled', node: <NumberField label="Width" value={210} unit="mm" disabled onCommit={noop} /> },
    { label: 'label before', node: <NumberField label="Size" labelPosition="start" width="sm" value={12} unit="pt" onCommit={noop} /> },
    { label: 'prefix X', node: <NumberField label="X" labelPosition="hidden" prefix="X" width="md" value={36.5} unit="mm" onCommit={noop} /> },
    { label: 'prefix Y, focus', node: <NumberField label="Y" labelPosition="hidden" prefix="Y" width="md" value={120} unit="mm" data-ui-force="focus" onCommit={noop} /> },
    { label: 'prefix W / H', node: <div style={{ display: 'flex', gap: 8 }}>
      <NumberField label="Width" labelPosition="hidden" prefix="W" width="sm" value={210} onCommit={noop} />
      <NumberField label="Height" labelPosition="hidden" prefix="H" width="sm" value={297} onCommit={noop} /></div> },
    { label: 'prefix angle, mixed', node: <NumberField label="Rotation" labelPosition="hidden" prefix="°" width="sm" value={null} mixed onCommit={noop} /> },
    { label: 'prefix, error', node: <NumberField label="Width" labelPosition="hidden" prefix="W" width="sm" value={0} error="Enter a number from 1 to 5000." onCommit={noop} /> },
    { label: 'prefix, disabled', node: <NumberField label="X" labelPosition="hidden" prefix="X" width="sm" value={36.5} disabled onCommit={noop} /> },
    { label: 'label hidden, sm', node: <NumberField label="Opacity" labelPosition="hidden" width="xs" size="sm" value={80} unit="%" onCommit={noop} /> },
    { label: 'live', node: <Live initial={1.5}>{(value, set) => <NumberField label="Live (try 2,5)" value={value} min={0} max={10} step={0.5} onCommit={set} />}</Live> },
  ],
});

// The arrows of a number field and the font size list (PDF-F25): rest, hover over an arrow, focus, disabled, error,
// the list open. On touch the arrows are 32 px wide.
defineGalleryEntry({
  id: 'number-stepper',
  title: 'Number field arrows and font size list',
  cells: () => [
    { label: 'arrows at rest', node: <NumberField label="Width" value={210} unit="mm" onCommit={noop} /> },
    { label: 'hover over the up arrow', node: <NumberField label="Width" value={210} unit="mm" data-ui-force="hover-arrow" onCommit={noop} /> },
    { label: 'focus', node: <NumberField label="Width" value={210} unit="mm" data-ui-force="focus" onCommit={noop} /> },
    { label: 'disabled', node: <NumberField label="Width" value={210} unit="mm" disabled onCommit={noop} /> },
    { label: 'error', node: <NumberField label="Width" value={0} unit="mm" min={1} error="Enter at least 1." onCommit={noop} /> },
    { label: 'prefix, narrow (panel half row)', node: <div style={{ width: 140 }}><Input label="X" prefix="X" numeric onStep={noop} value="64.05" onChange={noop} /></div> },
  ],
});

defineGalleryEntry({
  id: 'number-presets',
  title: 'Font size list',
  cells: () => [
    { label: 'size 12 with the list button', node: <NumberField label="Size" value={12} unit="pt" presets={FONT_SIZE_PRESETS} onCommit={noop} /> },
    { label: 'list button, focus', node: <NumberField label="Size" value={12} unit="pt" presets={FONT_SIZE_PRESETS} data-ui-force="focus" onCommit={noop} /> },
    { label: 'list button, disabled', node: <NumberField label="Size" value={12} unit="pt" presets={FONT_SIZE_PRESETS} disabled onCommit={noop} /> },
    { label: 'list button, mixed', node: <NumberField label="Size" value={null} mixed unit="pt" presets={FONT_SIZE_PRESETS} onCommit={noop} /> },
    { label: 'size in a bar', node: <ToolOptionsBar label="Text options" onClose={noop}>
      <ToolOptionsGroup label="Font"><NumberField label="Size" labelPosition="hidden" width="sm" value={12} unit="pt" presets={FONT_SIZE_PRESETS} onCommit={noop} /></ToolOptionsGroup>
    </ToolOptionsBar> },
    { label: 'the list open (12 is chosen)', node: <PopoverSurface className="is-menu" style={{ width: 96 }} role="menu" aria-label="Size: common values">
      <MenuList items={FONT_SIZE_PRESETS.map(size => ({ id: String(size), label: String(size), checked: size === 12 }))} />
    </PopoverSurface> },
    { label: 'live (↑/↓, the arrows, 12+2, a size from the list)', node: <Live initial={12}>{(value, set) =>
      <NumberField label="Size" value={value} min={1} max={400} presets={FONT_SIZE_PRESETS} unit="pt" onCommit={set} />}</Live> },
  ],
});

defineGalleryEntry({
  id: 'select',
  title: 'Select',
  cells: () => [
    { label: 'normal', node: <Select label="Ruler units" value="mm" options={UNITS} onChange={noop} /> },
    { label: 'focus', node: <Select label="Ruler units" value="mm" options={UNITS} data-ui-force="focus" onChange={noop} /> },
    { label: 'mixed', node: <Select label="Ruler units" value="" mixed options={UNITS} onChange={noop} /> },
    { label: 'error', node: <Select label="Ruler units" value="pt" options={UNITS} error="Choose a unit." onChange={noop} /> },
    { label: 'disabled', node: <Select label="Ruler units" value="mm" options={UNITS} disabled onChange={noop} /> },
    { label: 'label before', node: <Select label="Units" labelPosition="start" value="pt" options={UNITS} onChange={noop} /> },
    { label: 'long option', node: <div style={{ width: 150 }}><Select label="Font" value="a" options={[{ value: 'a', label: 'Helvetica Neue Condensed Bold' }]} onChange={noop} /></div> },
  ],
});

defineGalleryEntry({
  id: 'segmented',
  title: 'Segmented',
  cells: () => [
    { label: 'text', node: <Segmented label="Alignment" value="center" options={SEGMENTS} onChange={noop} /> },
    { label: 'icons', node: <Segmented label="Alignment" value="left" options={ICON_SEGMENTS} onChange={noop} /> },
    { label: 'mixed (none)', node: <Segmented label="Alignment" value={null} options={SEGMENTS} onChange={noop} /> },
    { label: 'disabled', node: <Segmented label="Alignment" value="center" options={SEGMENTS} disabled onChange={noop} /> },
    { label: 'live', node: <Live initial="left">{(value, set) => <Segmented label="Alignment" value={value} options={ICON_SEGMENTS} onChange={set} />}</Live> },
  ],
});

const STYLE_TOGGLES = [
  { value: 'bold', label: 'Bold', icon: 'bold', iconOnly: true },
  { value: 'italic', label: 'Italic', icon: 'italic', iconOnly: true },
  { value: 'underline', label: 'Underline', icon: 'underline', iconOnly: true },
];

defineGalleryEntry({
  id: 'toggle-group',
  title: 'ToggleGroup (several can be on)',
  cells: () => [
    { label: 'none on', node: <ToggleGroup label="Text style" value={[]} options={STYLE_TOGGLES} onChange={noop} /> },
    { label: 'two on', node: <ToggleGroup label="Text style" value={['bold', 'underline']} options={STYLE_TOGGLES} onChange={noop} /> },
    { label: 'hover, focus', node: <ToggleGroup label="Text style" value={['italic']} options={[{ ...STYLE_TOGGLES[0], force: 'hover' }, STYLE_TOGGLES[1], { ...STYLE_TOGGLES[2], force: 'focus' }]} onChange={noop} /> },
    { label: 'text labels', node: <div style={{ minWidth: 260 }}><ToggleGroup label="Show" value={['guides']} options={[{ value: 'guides', label: 'Guides' }, { value: 'grid', label: 'Grid' }, { value: 'rulers', label: 'Rulers' }]} onChange={noop} /></div> },
    { label: 'disabled', node: <ToggleGroup label="Text style" value={['bold']} options={STYLE_TOGGLES} disabled onChange={noop} /> },
    { label: 'live', node: <Live initial={['bold']}>{(value, set) => <ToggleGroup label="Text style" value={value} options={STYLE_TOGGLES} onChange={set} />}</Live> },
  ],
});

defineGalleryEntry({
  id: 'slider',
  title: 'Slider',
  cells: () => [
    { label: 'opacity', node: <Slider label="Opacity" value={80} unit="%" onChange={noop} /> },
    { label: 'min', node: <Slider label="Opacity" value={0} unit="%" onChange={noop} /> },
    { label: 'max', node: <Slider label="Opacity" value={100} unit="%" onChange={noop} /> },
    { label: 'focus', node: <Slider label="Opacity" value={45} unit="%" data-ui-force="focus" onChange={noop} /> },
    { label: 'disabled', node: <Slider label="Opacity" value={45} unit="%" disabled onChange={noop} /> },
    { label: 'decimals, label before', node: <Slider label="Width" labelPosition="start" value={1.5} min={0.25} max={8} step={0.25} decimals={2} unit="pt" onChange={noop} /> },
    { label: 'live', node: <Live initial={60}>{(value, set) => <Slider label="Live" value={value} unit="%" onChange={set} />}</Live> },
  ],
});

defineGalleryEntry({
  id: 'color-well',
  title: 'ColorWell',
  cells: () => [
    { label: 'swatch', node: <ColorWell label="Line colour" value="#dc2626" onChange={noop} /> },
    { label: 'with value', node: <ColorWell label="Line colour" value="#2563eb" showValue onChange={noop} /> },
    { label: 'hover', node: <ColorWell label="Line colour" value="#16a34a" data-ui-force="hover" onChange={noop} /> },
    { label: 'focus', node: <ColorWell label="Line colour" value="#16a34a" showValue data-ui-force="focus" onChange={noop} /> },
    { label: 'mixed', node: <ColorWell label="Line colour" value={null} mixed showValue onChange={noop} /> },
    { label: 'disabled', node: <ColorWell label="Line colour" value="#dc2626" disabled onChange={noop} /> },
  ],
});

defineGalleryEntry({
  id: 'tool-options-bar',
  title: 'ToolOptionsBar',
  wide: true,
  cells: () => [
    { label: 'measure: scale not set', node: <ToolOptionsBar label="Distance options" onClose={noop}>
      <ToolOptionsGroup label="Scale">
        <ToolOptionsStatus tone="warning" icon="triangle-alert" onClick={noop}>Scale not set</ToolOptionsStatus>
        <Button variant="quiet" icon="ruler" onClick={noop}>Calibrate</Button>
      </ToolOptionsGroup>
      <ToolOptionsGroup label="Line">
        <ColorWell label="Line colour" value="#dc2626" onChange={noop} />
        <NumberField label="Line width" labelPosition="hidden" width="xs" value={1.5} unit="pt" onCommit={noop} />
      </ToolOptionsGroup>
      <ToolOptionsGroup label="Units">
        <Select label="Units" labelPosition="hidden" value="mm" options={UNITS} onChange={noop} />
      </ToolOptionsGroup>
      <ToolOptionsGroup label="Results">
        <ToolOptionsStatus>3 measurements</ToolOptionsStatus>
        <IconButton icon="download" label="Export as CSV" onClick={noop} />
      </ToolOptionsGroup>
    </ToolOptionsBar> },
    { label: 'scale set, with confirm', node: <ToolOptionsBar label="Area options" onClose={noop} onConfirm={noop} confirmLabel="Done">
      <ToolOptionsGroup label="Scale">
        <NumberField label="Scale 1 :" labelPosition="start" width="sm" value={500} onCommit={noop} />
        <ToolOptionsStatus tone="success" icon="check">Calibrated</ToolOptionsStatus>
      </ToolOptionsGroup>
      <ToolOptionsGroup label="Mode">
        <Segmented label="Mode" value="left" options={ICON_SEGMENTS} onChange={noop} />
        <ToggleButton icon="magnet" label="Snap to lines" pressed onPressedChange={noop} />
      </ToolOptionsGroup>
    </ToolOptionsBar> },
    { label: 'narrow: groups scroll, Close stays', node: <div style={{ width: 300 }}><ToolOptionsBar label="Text options" onClose={noop}>
      <ToolOptionsGroup label="Font">
        <Select label="Font" labelPosition="hidden" value="h" options={[{ value: 'h', label: 'Helvetica' }]} onChange={noop} />
        <NumberField label="Size" labelPosition="hidden" width="xs" value={12} unit="pt" onCommit={noop} />
      </ToolOptionsGroup>
      <ToolOptionsGroup label="Colour"><ColorWell label="Text colour" value="#111111" onChange={noop} /></ToolOptionsGroup>
    </ToolOptionsBar></div> },
  ],
});

defineGalleryEntry({
  id: 'popover',
  title: 'AnchoredPopover and Menu (surface)',
  cells: () => [
    { label: 'popover', node: <PopoverSurface style={{ width: 240 }} role="dialog" aria-label="Scale">
      <div style={{ display: 'grid', gap: 12 }}>
        <NumberField label="Scale 1 :" value={500} onCommit={noop} />
        <Select label="Units" value="mm" options={UNITS} onChange={noop} />
      </div>
    </PopoverSurface> },
    { label: 'menu', node: <PopoverSurface className="is-menu" style={{ width: 240 }} role="menu" aria-label="Measure">
      <MenuList items={[...SPLIT_ITEMS.slice(0, 2), { id: 'area', label: 'Area', checked: false, force: 'hover' }, 'separator',
        { id: 'csv', label: 'Export as CSV…', icon: 'download' }, { id: 'clear', label: 'Delete all measurements', danger: true },
        { id: 'off', label: 'Not available', disabled: true }]} />
    </PopoverSurface> },
  ],
});

defineGalleryEntry({
  id: 'status-chip',
  title: 'ToolOptionsStatus (chip)',
  cells: () => [
    { label: 'neutral', node: <ToolOptionsStatus>3 measurements</ToolOptionsStatus> },
    { label: 'warning, opens popover', node: <ToolOptionsStatus tone="warning" icon="triangle-alert" iconEnd="chevron-down" open={false} onClick={noop}>Scale not set</ToolOptionsStatus> },
    { label: 'warning, popover open', node: <ToolOptionsStatus tone="warning" icon="triangle-alert" iconEnd="chevron-down" open onClick={noop}>Scale not set</ToolOptionsStatus> },
    { label: 'success with ✕', node: <ToolOptionsStatus tone="success" icon="check" onDismiss={noop} dismissLabel="Reset calibration">×1.002</ToolOptionsStatus> },
    { label: 'step 1', node: <ToolOptionsStatus tone="info" step={1}>Draw a line of known length</ToolOptionsStatus> },
    { label: 'step 2, with ✕', node: <ToolOptionsStatus tone="info" step={2} onDismiss={noop} dismissLabel="Cancel calibration">Measured 24.82 m</ToolOptionsStatus> },
    { label: 'danger', node: <ToolOptionsStatus tone="danger" icon="circle-x">Length must be above 0</ToolOptionsStatus> },
    { label: 'action, hover', node: <div style={{ minWidth: 150 }}><ToolOptionsStatus tone="warning" icon="triangle-alert" data-ui-force="hover" onClick={noop}>Set scale…</ToolOptionsStatus></div> },
    { label: 'long text', node: <div style={{ width: 160 }}><ToolOptionsStatus tone="warning" icon="triangle-alert">Deviates 12 % from the scale</ToolOptionsStatus></div> },
  ],
});

defineGalleryEntry({
  id: 'popover-panel',
  title: 'Popover panel (head, body, foot) and sheet',
  cells: () => [
    { label: 'one step', node: <PopoverPanelSurface title="Scale" onClose={noop} width={320}>
      <FieldRow>
        <NumberField label="Scale 1 :" labelPosition="start" width="sm" value={500} onCommit={noop} />
        <Select label="Unit" labelPosition="hidden" value="m" options={LENGTH_UNITS} onChange={noop} />
      </FieldRow>
      <Button icon="ruler" block onClick={noop}>Calibrate</Button>
    </PopoverPanelSurface> },
    { label: 'with actions, error', node: <PopoverPanelSurface title="Calibrate · step 2 of 2" onClose={noop} width={320}
      footer={<><Button onClick={noop}>Cancel</Button><Button variant="primary" disabled onClick={noop}>Apply</Button></>}>
      <ValueRow label="Measured" actions={<Button variant="quiet" size="sm" icon="rotate-ccw" onClick={noop}>Draw again</Button>}>24.82 m</ValueRow>
      <FieldRow>
        <NumberField label="Real length" value={0} error="Enter a length above 0." onCommit={noop} />
        <Select label="Unit" width="sm" value="m" options={[{ value: 'm', label: 'm' }, { value: 'cm', label: 'cm' }]} onChange={noop} />
      </FieldRow>
      <Note tone="warning">Deviates 12 % from 1 : 500. Change the scale instead?</Note>
      <Button block onClick={noop}>Set scale 1 : 560</Button>
    </PopoverPanelSurface> },
    { label: 'sheet (phone width)', node: <PopoverPanelSurface sheet title="Calibrate · step 2 of 2" onClose={noop}
      footer={<><Button onClick={noop}>Cancel</Button><Button variant="primary" onClick={noop}>Apply</Button></>}>
      <NumberField label="Real length" value={24.8} unit="m" onCommit={noop} />
    </PopoverPanelSurface> },
  ],
});

defineGalleryEntry({
  id: 'panel-section',
  title: 'PanelSection and ObjectHeader',
  cells: () => [
    { label: 'object header', node: <div style={{ width: 280 }}><ObjectHeader icon="type" title="Text box" subtitle="Page 2 · 1 object"
      actions={<IconButton icon="lock" label="Lock" size="sm" onClick={noop} />} /></div> },
    { label: 'long name, selection', node: <div style={{ width: 280 }}><ObjectHeader icon="layers" title="Fassade Nord Ansicht Bestand mit sehr langem Namen.dwg"
      subtitle="3 objects selected" actions={<IconButton icon="trash-2" label="Delete" size="sm" onClick={noop} />} /></div> },
    { label: 'sections: position, appearance', node: <div style={{ width: 280 }}>
      <PanelSection title="Position">
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <NumberField label="X" labelPosition="hidden" prefix="X" value={36.5} unit="mm" onCommit={noop} />
          <NumberField label="Y" labelPosition="hidden" prefix="Y" value={120} unit="mm" onCommit={noop} />
          <NumberField label="Width" labelPosition="hidden" prefix="W" value={210} unit="mm" onCommit={noop} />
          <NumberField label="Height" labelPosition="hidden" prefix="H" value={297} unit="mm" onCommit={noop} />
          <NumberField label="Rotation" labelPosition="hidden" prefix="°" value={0} onCommit={noop} />
        </div>
      </PanelSection>
      <PanelSection title="Appearance" actions={<IconButton icon="eye" label="Show" size="sm" onClick={noop} />}>
        <Slider label="Opacity" value={80} unit="%" onChange={noop} />
        <ToggleGroup label="Text style" value={['bold']} options={STYLE_TOGGLES} onChange={noop} />
      </PanelSection>
      <PanelSection title="Stroke" collapsible defaultOpen={false}>Hidden content</PanelSection>
    </div> },
    { label: 'collapsible, open (live)', node: <div style={{ width: 280 }}><PanelSection title="Stroke" collapsible>
      <ColorWell label="Colour" value="#dc2626" showValue onChange={noop} /></PanelSection></div> },
  ],
});

defineGalleryEntry({
  id: 'note',
  title: 'Note and ValueRow',
  cells: () => [
    { label: 'muted', node: <div style={{ width: 280 }}><Note>Corrects distortion of scans and prints: draw a line of known length.</Note></div> },
    { label: 'warning', node: <div style={{ width: 280 }}><Note tone="warning">Without a scale the tool measures 1 : 1 in paper units.</Note></div> },
    { label: 'danger', node: <div style={{ width: 280 }}><Note tone="danger">Enter a length above 0.</Note></div> },
    { label: 'success', node: <div style={{ width: 280 }}><Note tone="success">Correction ×1.002 on 1 : 500.</Note></div> },
    { label: 'value rows', node: <div style={{ width: 280 }}>
      <ValueRow label="Measured">24.82 m</ValueRow>
      <ValueRow label="Correction" actions={<Button variant="quiet" size="sm" icon="rotate-ccw" onClick={noop}>Reset</Button>}>×1.002</ValueRow></div> },
  ],
});

defineGalleryEntry({
  id: 'skeleton',
  title: 'Skeleton',
  cells: () => [
    { label: 'panel loading', node: <div style={{ width: 280, display: 'grid', gap: 12 }} aria-busy="true">
      <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}><Skeleton shape="circle" /><div style={{ flex: 1, display: 'grid', gap: 8 }}><Skeleton width="60%" /><Skeleton width="40%" /></div></div>
      <Skeleton shape="box" /><Skeleton shape="box" /><Skeleton width="80%" />
    </div> },
  ],
});

defineGalleryEntry({
  id: 'dialog',
  title: 'Dialog (surface)',
  cells: () => [
    { label: 'form', node: <DialogSurface title="Set scale" onClose={noop}
      description="Enter the real length of the line you drew."
      actions={<><Button onClick={noop}>Cancel</Button><Button variant="primary" onClick={noop}>Set scale</Button></>}>
      <NumberField label="Real length" value={12.5} unit="m" onCommit={noop} />
      <Select label="Length unit" value="m" options={LENGTH_UNITS} onChange={noop} />
    </DialogSurface> },
    { label: 'confirm, danger', node: <DialogSurface size="sm" title="Delete 3 pages?" onClose={noop}
      description="This cannot be undone after you save."
      actions={<><Button onClick={noop}>Cancel</Button><Button variant="danger" onClick={noop}>Delete pages</Button></>} /> },
    { label: 'long title', node: <DialogSurface size="sm" title="A very long dialog title that does not fit on one line" onClose={noop}
      actions={<Button variant="primary" onClick={noop}>OK</Button>}>Text in the body wraps normally and the body scrolls when it is too tall for the window.</DialogSurface> },
  ],
});

// The notice lies over the page (a negative margin below): a box of its own height for each.
const noticeBox = width => ({ width, maxWidth: '100%', height: 144, overflow: 'hidden' });
const elsewhere = (move, width) => <div style={noticeBox(width)}>
  <SessionNotice row title="Open in another tab"
    actions={<Button variant="primary" size="sm" busy={move.phase === 'waiting'} onClick={noop}>Continue here</Button>}>
    {editedElsewhereText(move)}
  </SessionNotice>
</div>;

defineGalleryEntry({
  id: 'session-notice',
  title: 'SessionNotice',
  wide: true,
  cells: () => [
    { label: 'in another tab', node: elsewhere({}, 460) },
    { label: 'the other tab finishes', node: elsewhere({ phase: 'waiting' }, 460) },
    { label: 'the other tab is busy', node: elsewhere({ phase: 'busy' }, 460) },
    { label: 'changes only here', node: elsewhere({ unsaved: true }, 460) },
    { label: 'phone width', node: elsewhere({}, 336) },
    { label: 'info, action below', node: <div style={noticeBox(460)}><SessionNotice tone="info" title="This PDF was repaired"
      actions={<Button size="sm" onClick={noop}>Dismiss</Button>}>Check the pages before relying on this copy.</SessionNotice></div> },
  ],
});

defineGalleryEntry({
  id: 'progress-banner',
  title: 'ProgressBanner',
  wide: true,
  cells: () => [
    { label: 'progress', node: <ProgressBanner label="Opening Lageplan.pdf" detail="Page 12 of 30" value={12} max={30} onCancel={noop} /> },
    { label: 'indeterminate', node: <ProgressBanner label="Recognising text (OCR)" onCancel={noop} /> },
    { label: 'warning', node: <ProgressBanner tone="warning" label="Large file: this can take a minute" value={0.2} onCancel={noop} /> },
    { label: 'done (no Cancel)', node: <ProgressBanner label="Saved" value={1} done onCancel={noop} /> },
    { label: 'long name', node: <div style={{ width: 320 }}><ProgressBanner label="Opening Bestandsplan-Musterhof-Flurstueck-1234-final-v3.pdf" value={0.6} onCancel={noop} /></div> },
  ],
});
