// The style of a measurement: caption, line ends, extension lines. One panel for the measure bar (the default for new
// measurements) and for a selected measurement (which can become the default).
import React from 'react';
import { MEASURE_UNIT_IDS, MEASURE_UNITS } from '../model/pdf-measure.js';
import { Button, ColorWell, FieldRow, NumberField, PanelSection, PopoverPanel, Select } from '../ui/index.js';

const FONTS = [{ value: 'helvetica', label: 'Helvetica' }, { value: 'times', label: 'Times' }, { value: 'courier', label: 'Courier' }];
const ENDS = [{ value: 'bar', label: 'Line' }, { value: 'slash', label: 'Slash' }, { value: 'arrow', label: 'Arrow' }, { value: 'dot', label: 'Dot' }, { value: 'none', label: 'None' }];
const POSITIONS = [{ value: 'above', label: 'Above the line' }, { value: 'inline', label: 'On the line' }, { value: 'below', label: 'Below the line' }];
const DECIMALS = [{ value: '', label: 'Automatic' }, ...[0, 1, 2, 3, 4].map(count => ({ value: String(count), label: String(count) }))];

export function DimensionStylePanel({ anchor, kind = 'distance', value, scaleUnit = '', ratio, onChange, onClose, onDefault }) {
  const dimension = kind === 'distance' || kind === 'chain';
  const units = [{ value: '', label: scaleUnit && MEASURE_UNITS[scaleUnit] && !value.unit ? `Page scale (${MEASURE_UNITS[scaleUnit].label})` : 'Page scale' },
    ...MEASURE_UNIT_IDS.map(id => ({ value: id, label: MEASURE_UNITS[id].label }))];
  return <PopoverPanel anchor={anchor} align="start" title="Measurement style" label="Measurement style" onClose={onClose}
    footer={onDefault ? <Button onClick={onDefault}>Use for new measurements</Button> : undefined}>
    {ratio > 0 && MEASURE_UNITS[scaleUnit] && <NumberField label={document.documentElement.lang.startsWith('de') ? 'Maßstab 1 :' : 'Scale 1 :'}
      labelPosition="start" value={Number(ratio.toPrecision(6))} min={0.01} onCommit={next => onChange({ ratio: next })} />}
    <PanelSection flush title="Text">
      <FieldRow>
        <Select label="Font" value={value.font} options={FONTS} onChange={font => onChange({ font })} />
        <NumberField label="Size" value={value.fontSize} unit="pt" min={4} max={144} step={1} onCommit={fontSize => onChange({ fontSize })} />
      </FieldRow>
      <FieldRow>
        <Select label="Unit" value={value.unit || ''} options={units} onChange={unit => onChange({ unit })} />
        <Select label="Decimals" value={value.precision == null ? '' : String(value.precision)} options={DECIMALS}
          onChange={text => onChange({ precision: text === '' ? null : Number(text) })} />
      </FieldRow>
      {dimension && <Select label="Position" value={value.textPosition} options={POSITIONS} onChange={textPosition => onChange({ textPosition })} />}
    </PanelSection>
    <PanelSection flush title="Line">
      <FieldRow>
        <ColorWell label="Color" value={value.color} onChoose={color => onChange({ color })} />
        <NumberField label="Width" value={value.width} unit="pt" min={0.25} max={20} step={0.25} onCommit={width => onChange({ width })} />
      </FieldRow>
      {dimension && <Select label="Ends" value={value.ends} options={ENDS} onChange={ends => onChange({ ends })} />}
    </PanelSection>
    {dimension && <PanelSection flush title="Extension lines">
      <FieldRow>
        <NumberField label="Gap" value={value.gap} unit="pt" min={0} max={200} step={1} onCommit={gap => onChange({ gap })} />
        <NumberField label="Overshoot" value={value.overshoot} unit="pt" min={0} max={200} step={1} onCommit={overshoot => onChange({ overshoot })} />
      </FieldRow>
    </PanelSection>}
  </PopoverPanel>;
}
