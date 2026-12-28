import React, { useEffect, useState } from 'react';
import { GeometryProperties } from './geometry-properties.jsx';
import { FORM_FIELD_FONTS, FORM_BORDER_STYLES } from '../model/form-designer.js';
import { Checkbox, ColorWell, Field, FieldRow, Input, NumberField, Select } from '../ui/index.js';

const typeOf = field => field.kind === 'choice' ? 'dropdown' : field.multiLine ? 'multiline' : field.kind;
const optionsOf = field => (field.options || []).map(option => option.label).join('\n');
// PDF-XChange's „Form field is“ from the widget's /F (hidden 2, print 4, no view 32).
const visibilityOf = flags => (flags & 2) ? 'hidden' : (flags & 32) ? 'hiddenprint' : (flags & 4) ? 'visible' : 'noprint';
const fontKeyOf = name => String(name || '').replace(/^\//u, '');
// The look and options a field has (formular3): what the Appearance and Options sections show and send when changed.
const lookFor = field => ({
  font: fontKeyOf(field.look?.fontName) || 'Helv', fontSize: Number(field.fontSize) || 0,
  textColor: field.look?.textColor || '#000000', align: field.align || 'left',
  borderColor: field.look?.borderColor || '', borderWidth: Number(field.look?.borderWidth ?? 1),
  borderStyle: field.borderStyle || 'solid', fillColor: field.look?.backgroundColor || '',
  visibility: visibilityOf(field.annotationFlags ?? 4), readOnly: field.readOnly === true,
  maxLength: Number(field.maxLength) || 0, comb: field.comb === true, defaultValue: field.defaultValue || '',
});
const NEW_FIELD_LOOK = Object.freeze({ font: 'Helv', fontSize: 12, textColor: '#1a1f26', align: 'left', borderColor: '#737a85',
  borderWidth: 1, borderStyle: 'solid', fillColor: '#ffffff', visibility: 'visible', readOnly: false, maxLength: 0, comb: false,
  defaultValue: '' });
const LOOK_KEYS = Object.keys(NEW_FIELD_LOOK);
const draftFor = field => ({ name: field.name, tooltip: field.alternativeText, kind: typeOf(field), required: field.required,
  multiline: field.multiLine, options: optionsOf(field), x: field.x, y: field.y, w: field.w, h: field.h, ...lookFor(field) });
const emptyDraft = page => {
  const rotated = Number(page?.rotation || 0) % 180 !== 0;
  const width = Number((rotated ? page?.height : page?.width) || 595);
  const height = Number((rotated ? page?.width : page?.height) || 842);
  const w = Math.max(2, Math.min(180, width - 24));
  const h = Math.max(2, Math.min(28, height - 24));
  return { name: '', tooltip: '', kind: 'text', required: false, multiline: false,
    options: 'Yes\nNo', x: Math.max(0, Math.min(72, width - w - 12)),
    y: Math.max(0, Math.min(96, height - h - 12)), w, h, ...NEW_FIELD_LOOK };
};

export function FormDesigner({ fields, doc, activePage, disabled, unavailable, needsCopy, prepareBusy, onPrepare, onApply, onShow }) {
  const newDraft = () => emptyDraft(doc?.pages?.[activePage]);
  const [selected, setSelected] = useState('');
  const [draft, setDraft] = useState(newDraft);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const field = fields.find(item => item.key === selected);
  useEffect(() => { setSelected(''); setDraft(newDraft()); setMessage(''); }, [doc?.id]);
  useEffect(() => {
    if (!selected) return;
    const current = fields.find(item => item.key === selected) || fields.find(item => item.name === draft.name);
    if (current) { setSelected(current.key); setDraft(draftFor(current)); }
    else { setSelected(''); setDraft(newDraft()); }
  }, [fields]);
  const patch = (key, value) => { setDraft(current => ({ ...current, [key]: value })); setMessage(''); };
  const choose = key => {
    setSelected(key); setMessage('');
    const next = fields.find(item => item.key === key);
    setDraft(next ? draftFor(next) : newDraft());
    if (next) onShow?.(next);
  };
  const submit = async action => {
    setBusy(true); setMessage('');
    try {
      // Only what changed is written: an untouched property keeps what the PDF has (a font the list does not offer).
      const initial = field ? lookFor(field) : null;
      const changed = LOOK_KEYS.filter(key => !initial || draft[key] !== initial[key]);
      const appearance = changed.length ? Object.fromEntries(changed.map(key => [key, draft[key]])) : null;
      // /DA carries font, size and colour together; Border width and style go together as /BS.
      if (appearance && ['font', 'fontSize', 'textColor'].some(key => key in appearance)) {
        Object.assign(appearance, { font: draft.font, fontSize: draft.fontSize, textColor: draft.textColor });
      }
      if (appearance && ['borderWidth', 'borderStyle'].some(key => key in appearance)) {
        Object.assign(appearance, { borderWidth: draft.borderWidth, borderStyle: draft.borderStyle });
      }
      const result = await onApply?.({ ...draft, action, pageId: field?.pageId || doc?.pages?.[activePage]?.id,
        originalName: field?.name, annotationId: field?.annotationId,
        optionsChanged: field ? draft.options !== optionsOf(field) : true, appearance });
      if (result) {
        setMessage(action === 'delete' ? 'Field deleted. Undo restores it.' : action === 'create' ? 'Field added. Switch to Fill to enter a value.' : 'Field updated.');
        if (action === 'delete') { setSelected(''); setDraft(newDraft()); }
        if (action === 'create') setDraft(current => ({ ...current, name: '', y: current.y + current.h + 12 }));
      }
    } finally { setBusy(false); }
  };
  const locked = disabled || busy || !doc;
  const textual = ['text', 'multiline', 'dropdown'].includes(draft.kind);
  const kindNames = { text: 'Text', multiline: 'Multiline text', checkbox: 'Checkbox', dropdown: 'Choice list', radio: 'Radio group' };
  return <div className="oo-pdf-control-group oo-pdf-form-designer" aria-label="Form designer">
    {unavailable && <div className="oo-pdf-mini-stat" role="status">{needsCopy
      ? 'The page structure has changed. Open an editable copy to continue designing fields; your original and its history stay in their tab.'
      : 'Preparing the editing session…'}</div>}
    {needsCopy && <button type="button" disabled={prepareBusy} onClick={() => void onPrepare?.()}>Open editable copy</button>}
    <label>Field
      <select aria-label="Design field" value={selected} onChange={event => choose(event.target.value)} disabled={locked}>
        <option value="">New field</option>
        {fields.map(item => <option key={item.key} value={item.key}>{item.name}{item.kind === 'radio' ? ` · ${item.onValue}` : ''} · Page {item.pageIndex + 1}</option>)}
      </select>
    </label>
    <div className="oo-pdf-mini-stat">{field ? `Editing on page ${field.pageIndex + 1}. Name, label and required apply to the whole field.` : `Add a fillable field to page ${(activePage || 0) + 1}. Position is measured from the page’s top left.`}</div>
    <label>Field type
      <select value={draft.kind} disabled={locked || Boolean(field)} onChange={event => {
        const kind = event.target.value;
        setDraft(current => ({ ...current, kind, multiline: kind === 'multiline', w: ['checkbox', 'radio'].includes(kind) ? 20 : 180, h: kind === 'multiline' ? 72 : ['checkbox', 'radio'].includes(kind) ? 20 : 28 }));
      }}>{Object.entries(kindNames).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
    </label>
    <label>Field name<input value={draft.name} maxLength={200} disabled={locked} onChange={event => patch('name', event.target.value)} placeholder="e.g. customer_name" /></label>
    <label>Accessible label<input value={draft.tooltip || ''} disabled={locked} onChange={event => patch('tooltip', event.target.value)} placeholder="e.g. Customer name" /></label>
    {(draft.kind === 'dropdown' || (draft.kind === 'radio' && !field)) && <label>Choices · one per line<textarea rows={3} value={draft.options} disabled={locked} onChange={event => patch('options', event.target.value)} /></label>}
    {draft.kind === 'radio' && !field && <div className="oo-pdf-mini-stat">Choices are placed below each other with a 12 pt gap. Edit their positions individually afterwards.</div>}
    <label className="oo-pdf-check"><input type="checkbox" checked={Boolean(draft.required)} disabled={locked} onChange={event => patch('required', event.target.checked)} /> Required field</label>
    <fieldset className="oo-pdf-form-designer-look" disabled={locked} aria-label="Field appearance">
      <legend>Appearance</legend>
      {textual && <>
        <Select label="Font" value={draft.font} disabled={locked} onChange={value => patch('font', value)}
          options={[...(FORM_FIELD_FONTS.some(item => item.key === draft.font) ? [] : [{ value: draft.font, label: `Document font (${draft.font})` }]),
            ...FORM_FIELD_FONTS.map(item => ({ value: item.key, label: item.label }))]} />
        <FieldRow className="oo-pdf-form-designer-row">
          <NumberField label="Font size" value={draft.fontSize || null} placeholder="Auto" min={1} max={300} step={1} decimals={1}
            disabled={locked || !draft.fontSize} onCommit={value => patch('fontSize', Math.max(1, Math.min(300, Number(value) || 12)))} />
          <Checkbox label="Auto size" checked={!draft.fontSize} disabled={locked}
            onChange={checked => patch('fontSize', checked ? 0 : 12)} />
        </FieldRow>
        <Select label="Alignment" value={draft.align} disabled={locked} onChange={value => patch('align', value)}
          options={[{ value: 'left', label: 'Left' }, { value: 'center', label: 'Centre' }, { value: 'right', label: 'Right' }]} />
      </>}
      <Field label={textual ? 'Text colour' : 'Mark colour'}>
        <ColorWell label={textual ? 'Text colour' : 'Mark colour'} value={draft.textColor} showValue disabled={locked}
          onChange={value => patch('textColor', value)} />
      </Field>
      <FieldRow className="oo-pdf-form-designer-row">
        <Field label="Border colour">
          <ColorWell label="Border colour" value={draft.borderColor || '#000000'} showValue disabled={locked || !draft.borderColor}
            onChange={value => patch('borderColor', value)} />
        </Field>
        <Checkbox label="No border" checked={!draft.borderColor} disabled={locked}
          onChange={checked => patch('borderColor', checked ? '' : '#000000')} />
      </FieldRow>
      <FieldRow className="oo-pdf-form-designer-row">
        <NumberField label="Border width" value={draft.borderWidth} unit="pt" min={0} max={12} step={0.5} decimals={1} disabled={locked}
          onCommit={value => patch('borderWidth', Math.max(0, Math.min(12, Number(value) || 0)))} />
        <Select label="Border style" value={draft.borderStyle} disabled={locked} onChange={value => patch('borderStyle', value)}
          options={Object.keys(FORM_BORDER_STYLES).map(key => ({ value: key, label: key[0].toUpperCase() + key.slice(1) }))} />
      </FieldRow>
      <FieldRow className="oo-pdf-form-designer-row">
        <Field label="Fill colour">
          <ColorWell label="Fill colour" value={draft.fillColor || '#ffffff'} showValue disabled={locked || !draft.fillColor}
            onChange={value => patch('fillColor', value)} />
        </Field>
        <Checkbox label="No fill" checked={!draft.fillColor} disabled={locked}
          onChange={checked => patch('fillColor', checked ? '' : '#ffffff')} />
      </FieldRow>
    </fieldset>
    <fieldset className="oo-pdf-form-designer-look" disabled={locked} aria-label="Field options">
      <legend>Options</legend>
      <Select label="Form field is" value={draft.visibility} disabled={locked} onChange={value => patch('visibility', value)}
        options={[{ value: 'visible', label: 'Visible' }, { value: 'hidden', label: 'Hidden' },
          { value: 'noprint', label: 'Visible but doesn’t print' }, { value: 'hiddenprint', label: 'Hidden but printable' }]} />
      <Checkbox label="Read only" checked={draft.readOnly} disabled={locked} onChange={checked => patch('readOnly', checked)} />
      {draft.kind === 'text' || draft.kind === 'multiline' ? <>
        <Field label="Default value">
          <Input label="Default value" value={draft.defaultValue} disabled={locked} onChange={event => patch('defaultValue', event.target.value)} />
        </Field>
        <NumberField label="Maximum length" value={draft.maxLength || null} placeholder="No limit" min={0} max={10000} step={1} decimals={0}
          disabled={locked} onCommit={value => patch('maxLength', Math.max(0, Math.round(Number(value) || 0)))} />
        <Checkbox label="Comb of characters" checked={draft.comb} disabled={locked || !draft.maxLength || draft.kind === 'multiline'}
          onChange={checked => patch('comb', checked)} />
      </> : null}
    </fieldset>
    <fieldset className="oo-pdf-form-designer-geometry" disabled={locked}>
      <GeometryProperties item={draft} canRotate={false} onChange={patch} draftScope={`form:${doc?.id}:${selected || 'new'}`} />
    </fieldset>
    <button type="button" className="oo-pdf-primary" disabled={locked || !draft.name.trim()} onClick={() => void submit(field ? 'update' : 'create')}>{busy ? 'Saving field…' : field ? 'Apply field changes' : 'Add form field'}</button>
    {field && <div className="oo-pdf-action-grid">
      <button type="button" disabled={locked} onClick={() => onShow?.(field)}>Show on page</button>
      <button type="button" disabled={locked} onClick={() => void submit('delete')}>Delete field</button>
    </div>}
    {field?.kind === 'radio' && <div className="oo-pdf-mini-stat">Delete removes the whole radio group.</div>}
    {message && <div className="oo-pdf-mini-stat" role="status">{message}</div>}
  </div>;
}
