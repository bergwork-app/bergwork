// The style of a measurement: caption, line ends, extension lines. One panel for the measure bar (the default for new
// measurements) and for a selected measurement (which can become the default).
import { t as tr, locale as pdfLocale } from '../i18n.js';
import React from 'react';
import { MEASURE_UNIT_IDS, MEASURE_UNITS } from '../model/pdf-measure.js';
import { Button, ColorWell, FieldRow, NumberField, PanelSection, PopoverPanel, Select } from '../ui/index.js';

const FONTS = [{ value: 'helvetica', label: 'Helvetica' }, { value: 'times', label: 'Times' }, { value: 'courier', label: 'Courier' }];
const ENDS = [{ value: 'bar', get label() { return pdfLocale() === 'de' ? tr("Crossbar") : tr("Line"); } }, { value: 'slash', get label() { return tr("Slash"); } }, { value: 'arrow', get label() { return tr("Arrow"); } }, { value: 'dot', get label() { return tr("Dot"); } }, { value: 'none', get label() { return tr("None"); } }];
const POSITIONS = [{ value: 'above', get label() { return tr("Above the line"); } }, { value: 'inline', get label() { return tr("On the line"); } }, { value: 'below', get label() { return tr("Below the line"); } }];
const DECIMALS = [{ value: '', get label() { return tr("Automatic"); } }, ...[0, 1, 2, 3, 4].map(count => ({ value: String(count), label: String(count) }))];

export function DimensionStylePanel({ anchor, kind = 'distance', value, scaleUnit = '', ratio, onChange, onClose, onDefault }) {
  const dimension = kind === 'distance' || kind === 'chain';
  // German distinguishes a dimension line from a drawing line and its text from ordinary text.
  const useDimensionTerms = dimension && pdfLocale() === 'de';
  const units = [{ value: '', label: scaleUnit && MEASURE_UNITS[scaleUnit] && !value.unit ? tr("Page scale ({v1})", { v1: MEASURE_UNITS[scaleUnit].label }) : tr("Page scale") },
    ...MEASURE_UNIT_IDS.map(id => ({ value: id, label: MEASURE_UNITS[id].label }))];
  return <PopoverPanel anchor={anchor} align="start" title={tr("Measurement style")} label={tr("Measurement style")} onClose={onClose}
    footer={onDefault ? <Button onClick={onDefault}>{tr("Use for new measurements")}</Button> : undefined}>
    {ratio > 0 && MEASURE_UNITS[scaleUnit] && <NumberField label={tr("Scale 1 :")}
      labelPosition="start" value={Number(ratio.toPrecision(6))} min={0.01} onCommit={next => onChange({ ratio: next })} />}
    <PanelSection flush title={useDimensionTerms ? tr("Dimension text") : tr("Text")}>
      <FieldRow>
        <Select data-pdf-action="Font" label={tr("Font")} value={value.font} options={FONTS} onChange={font => onChange({ font })} />
        <NumberField label={tr("Size")} value={value.fontSize} unit="pt" min={4} max={144} step={1} onCommit={fontSize => onChange({ fontSize })} />
      </FieldRow>
      <FieldRow>
        <Select label={tr("Unit")} value={value.unit || ''} options={units} onChange={unit => onChange({ unit })} />
        <Select label={tr("Decimals")} value={value.precision == null ? '' : String(value.precision)} options={DECIMALS}
          onChange={text => onChange({ precision: text === '' ? null : Number(text) })} />
      </FieldRow>
      {dimension && <Select label={tr("Position")} value={value.textPosition} options={POSITIONS} onChange={textPosition => onChange({ textPosition })} />}
    </PanelSection>
    <PanelSection flush title={useDimensionTerms ? tr("Dimension line") : tr("Line")}>
      <FieldRow>
        <ColorWell label={tr("Color")} value={value.color} onChoose={color => onChange({ color })} />
        <NumberField label={tr("Width")} value={value.width} unit="pt" min={0.25} max={20} step={0.25} onCommit={width => onChange({ width })} />
      </FieldRow>
      {dimension && <Select label={tr("Ends")} value={value.ends} options={ENDS} onChange={ends => onChange({ ends })} />}
    </PanelSection>
    {dimension && <PanelSection flush title={tr("Extension lines")}>
      <FieldRow>
        <NumberField label={tr("Gap")} value={value.gap} unit="pt" min={0} max={200} step={1} onCommit={gap => onChange({ gap })} />
        <NumberField label={tr("Overshoot")} value={value.overshoot} unit="pt" min={0} max={200} step={1} onCommit={overshoot => onChange({ overshoot })} />
      </FieldRow>
    </PanelSection>}
  </PopoverPanel>;
}
