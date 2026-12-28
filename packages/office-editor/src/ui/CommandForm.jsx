import React, { useEffect, useRef, useState } from 'react';
import { formParams, initialValues } from '../commands/form.js';
import { Button, Checkbox, Field, Input, NumberField, Select } from '../../../pdf-editor/src/pdf-editor/ui/index.js';

/**
 * The input step of a command that needs parameters (Insert table: rows, columns; Find: text …), described by a form of
 * the curation: { title, submit, fields: [{ name, label, type: 'text'|'number'|'select'|'bool', options, required, default, min, max, unit, placeholder }] }.
 * Enter in a field submits. Required fields must be filled; the first missing one is marked and focused.
 * `onSubmit(params)` gets the values as the engine wants them: numbers as numbers, empty optional fields left out.
 */
export function CommandForm({ form, onSubmit, onCancel, cancelLabel = 'Cancel', autoFocus = true, idPrefix = 'form' }) {
  const [values, setValues] = useState(() => initialValues(form));
  const [invalid, setInvalid] = useState([]);
  const root = useRef(null);
  const set = (name, value) => { setValues(prev => ({ ...prev, [name]: value })); setInvalid(prev => prev.filter(other => other !== name)); };
  const submit = (override = {}) => {
    const { params, missing } = formParams(form, { ...values, ...override });
    if (missing.length) {
      setInvalid(missing);
      root.current?.querySelector(`[data-field="${missing[0]}"] input, [data-field="${missing[0]}"] select`)?.focus();
      return;
    }
    onSubmit(params);
  };
  const enter = event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); submit(); } };
  // The first field gets the keyboard once the popover is shown (autoFocus alone fires while it is still being placed,
  // and the typed comment went into the document).
  useEffect(() => {
    if (!autoFocus) return undefined;
    let frames = 0;
    let id = 0;
    const tryFocus = () => {
      const field = root.current?.querySelector('input:not([type="hidden"]), select');
      if (field && document.activeElement !== field) field.focus({ preventScroll: true });
      if (document.activeElement !== field && ++frames < 10) id = requestAnimationFrame(tryFocus);
    };
    id = requestAnimationFrame(tryFocus);
    return () => cancelAnimationFrame(id);
  }, [autoFocus]);
  return <div ref={root} className="oo-office-form" onKeyDown={event => { if (event.key === 'Enter' && event.target.tagName === 'SELECT') enter(event); }}>
    {form.fields.map((field, index) => {
      const error = invalid.includes(field.name) ? 'Required' : undefined;
      const focus = autoFocus && index === 0;
      let control;
      if (field.type === 'number') {
        control = <NumberField label={field.label} value={values[field.name] ?? null} unit={field.unit} min={field.min} max={field.max} error={error}
          autoFocus={focus} placeholder={field.placeholder} onCommit={value => set(field.name, value)} onSubmit={value => submit({ [field.name]: value })} />;
      } else if (field.type === 'select') {
        control = <Select label={field.label} value={values[field.name] ?? field.options[0]?.value} options={field.options} error={error}
          onChange={value => set(field.name, value)} />;
      } else if (field.type === 'bool') {
        control = <Checkbox label={field.label} checked={Boolean(values[field.name])} onChange={value => set(field.name, value)} />;
      } else {
        control = <Field label={field.label} htmlFor={`${idPrefix}-${field.name}`} error={error}>
          <Input id={`${idPrefix}-${field.name}`} label={field.label} value={values[field.name] ?? ''} invalid={Boolean(error)} autoFocus={focus}
            placeholder={field.placeholder} onChange={event => set(field.name, event.target.value)} onKeyDown={enter} />
        </Field>;
      }
      return <div key={field.name} data-field={field.name} className="oo-office-form-row">{control}</div>;
    })}
    <div className="oo-office-form-actions">
      {onCancel && <Button variant="quiet" onClick={onCancel}>{cancelLabel}</Button>}
      <Button variant="primary" onClick={() => submit()}>{form.submit || 'Apply'}</Button>
    </div>
  </div>;
}
