import { t as tr } from '../i18n.js';
import React, { forwardRef, useEffect, useId, useRef, useState } from 'react';
import { checkLabel, clampToStep, createLiveValueGather, formatDecimal, parseDecimal, readNumberDraft, reportContract, stepNumber, toggleInSet } from './contracts.js';
import { cx, UiIcon } from './icon.jsx';
import { useUiLocale } from './locale.jsx';
import { Menu } from './popover.jsx';

const LABEL_POSITIONS = new Set(['top', 'start', 'hidden']);
const labelPositionOf = value => (LABEL_POSITIONS.has(value) ? value : 'top');

/**
 * A labelled field: label above (panels), before (bars) or hidden (the control carries `aria-label`). An error shows
 * as a red frame and, with the label above, as one line under the control; otherwise as the control's tooltip.
 */
export function Field({ label, labelPosition = 'top', htmlFor, error, width, className, children, ...rest }) {
  const position = labelPositionOf(labelPosition);
  return <div {...rest} className={cx('oo-ui-field', `is-label-${position}`, width && `is-width-${width}`, className)}>
    {position !== 'hidden' && <label className="oo-ui-field-label" htmlFor={htmlFor}>{label}</label>}
    {children}
    {error && <span className="oo-ui-field-error" role="alert">{error}</span>}
  </div>;
}

/**
 * A checkbox with its label in a fixed grid (box, gap, text), never glued to the text (PDF-F13). `indeterminate`
 * shows the mixed state of a multi-selection.
 */
export function Checkbox({ checked = false, indeterminate = false, onChange, label, disabled = false, invalid = false,
  title, className, ...rest }) {
  checkLabel('Checkbox', typeof label === 'string' ? label : rest['aria-label'] || (label ? 'label' : ''));
  const input = useRef(null);
  useEffect(() => { if (input.current) input.current.indeterminate = Boolean(indeterminate); }, [indeterminate]);
  return <label className={cx('oo-ui-check', disabled && 'is-disabled', invalid && 'is-invalid', className)} title={title}>
    <input ref={input} type="checkbox" {...rest} className="oo-ui-check-input" checked={Boolean(checked)}
      disabled={disabled} aria-invalid={invalid || undefined} aria-checked={indeterminate ? 'mixed' : undefined}
      onChange={event => onChange?.(event.target.checked)} />
    <span className="oo-ui-check-box" aria-hidden="true">
      <UiIcon name={indeterminate ? 'minus' : 'check'} />
    </span>
    {label != null && <span className="oo-ui-check-label">{label}</span>}
  </label>;
}

/** An on/off setting that applies at once (a checkbox is for choices confirmed later). */
export function Switch({ checked = false, onChange, label, disabled = false, title, className, ...rest }) {
  checkLabel('Switch', typeof label === 'string' ? label : rest['aria-label'] || (label ? 'label' : ''));
  return <label className={cx('oo-ui-switch', disabled && 'is-disabled', className)} title={title}>
    <input type="checkbox" role="switch" {...rest} className="oo-ui-switch-input" checked={Boolean(checked)}
      disabled={disabled} onChange={event => onChange?.(event.target.checked)} />
    <span className="oo-ui-switch-track" aria-hidden="true"><span className="oo-ui-switch-thumb" /></span>
    {label != null && <span className="oo-ui-switch-label">{label}</span>}
  </label>;
}


const HOLD_DELAY_MS = 450;
const HOLD_REPEAT_MS = 70;

/** The step a key press or a click on an arrow asks for: Shift ×10, Alt ×0.1 (the same in every number field). */
const stepModifiers = event => ({ big: Boolean(event.shiftKey), fine: Boolean(event.altKey) && !event.shiftKey });

/**
 * The arrows inside a number field, as in every text program: ▲ above ▼ (on touch: the same, 32 px wide), each
 * half the field's height. A click steps once, holding repeats (after a short delay), Shift steps ten times, Alt a tenth.
 * They take no focus (the keyboard has ↑/↓ in the field) and do not move it away from the field either.
 */
function NumberStepper({ label, onStep, disabled = false }) {
  const stepRef = useRef(onStep);
  stepRef.current = onStep;
  const timers = useRef({ delay: 0, repeat: 0 });
  const stop = () => {
    window.clearTimeout(timers.current.delay);
    window.clearInterval(timers.current.repeat);
  };
  useEffect(() => stop, []);
  const press = direction => event => {
    if (disabled || event.button !== 0) return;
    event.preventDefault();
    const modifiers = stepModifiers(event);
    stepRef.current?.(direction, modifiers);
    stop();
    timers.current.delay = window.setTimeout(() => {
      timers.current.repeat = window.setInterval(() => stepRef.current?.(direction, modifiers), HOLD_REPEAT_MS);
    }, HOLD_DELAY_MS);
  };
  const button = (direction, name, icon) => <button type="button" tabIndex={-1} disabled={disabled}
    className={cx('oo-ui-stepper-button', direction > 0 ? 'is-up' : 'is-down')} aria-label={name}
    title={tr("{name} {label} (Shift: ×10, Alt: ×0.1)", { name, label })}
    onMouseDown={event => event.preventDefault()}
    onPointerDown={press(direction)} onPointerUp={stop} onPointerCancel={stop} onPointerLeave={stop}
    onClick={event => { if (event.detail === 0 && !disabled) stepRef.current?.(direction, stepModifiers(event)); }}>
    <UiIcon name={icon} />
  </button>;
  return <span className="oo-ui-stepper" data-ui-stepper="true">
    {button(1, tr("Increase"), 'chevron-up')}
    {button(-1, tr("Decrease"), 'chevron-down')}
  </span>;
}

/** The list button of a field with presets (the font sizes): opens a menu; the chosen preset goes to `onPreset`. */
function PresetButton({ label, presets, current, onPreset, disabled = false }) {
  const [open, setOpen] = useState(false);
  const button = useRef(null);
  const items = presets.map(preset => ({
    id: String(preset), label: String(preset), checked: Number.isFinite(current) && Math.abs(current - preset) < 1e-9,
    onSelect: () => onPreset?.(preset),
  }));
  return <>
    <button ref={button} type="button" tabIndex={-1} disabled={disabled} className="oo-ui-preset-button"
      aria-label={tr("Common values")} title={tr("{label}: common values", { label })} aria-haspopup="menu" aria-expanded={open ? 'true' : 'false'}
      onMouseDown={event => event.preventDefault()} onClick={() => setOpen(value => !value)}>
      <UiIcon name="chevron-down" />
    </button>
    {open && <Menu label={tr("Common values")} anchor={button} items={items} align="end" onClose={() => setOpen(false)} />}
  </>;
}

/**
 * A number field: takes "1,5" and "1.5", shows numbers with the separator of `UiLocale` (a point unless a translation
 * sets one), shows its unit (`unit`, after the value) or a short tag (`prefix`: "X", "Y", "W", "H", "°", before the
 * value) inside the frame, never monospace. Typing commits on Enter
 * or when the field loses focus; Escape restores the value; ↑/↓ and the arrows in the field step at once (Shift ×10, Alt ×0.1, holding an arrow repeats); a sum ("12+2") is calculated; `presets` (a list of numbers, e.g. FONT_SIZE_PRESETS) adds a list button. Out-of-range input is not
 * committed: the field turns red and says the allowed range. `onSubmit(value)` also runs after Enter (a dialog's "Apply"); `transform(text)` cleans a typed draft before it is read
 * ("M 1:500" → "500"); `onDraft(number | NaN)` follows every keystroke, for a
 * result shown while typing (so nothing moves when the field loses focus). `value` null (or `mixed`) shows "Mixed".
 */
export function NumberField({ label, labelPosition = 'top', value, onCommit, unit, prefix, min, max, step = 1, decimals = 3,
  disabled = false, mixed = false, placeholder, error, width, size = 'md', title, className, id, onSubmit, onDraft, transform,
  presets, ...rest }) {
  checkLabel('NumberField', label);
  const autoId = useId();
  const { decimalSeparator: separator } = useUiLocale();
  const inputId = id || `oo-ui-number-${autoId}`;
  const [draft, setDraft] = useState(null);
  const [localError, setLocalError] = useState(null);
  const shownError = localError || error || null;
  const position = labelPositionOf(labelPosition);
  const showsMixed = mixed || value == null || !Number.isFinite(value);
  const text = draft ?? (showsMixed ? '' : formatDecimal(value, { decimals, separator }));
  const reset = () => { setDraft(null); setLocalError(null); };
  const commit = () => {
    if (draft == null) return { ok: true, value };
    if (!draft.trim() && showsMixed) { reset(); return { ok: true, value }; }
    const read = readNumberDraft(transform ? transform(draft) : draft, { min, max });
    if (read.error) { setLocalError(read.error); return { ok: false }; }
    reset();
    if (showsMixed || Math.abs(read.value - value) > 1e-9) onCommit?.(read.value);
    return { ok: true, value: read.value };
  };
  // An arrow, the arrow keys and a preset commit at once (a typed draft counts as the value to step from).
  const stepBy = (direction, modifiers = {}) => {
    const typed = draft != null ? readNumberDraft(transform ? transform(draft) : draft).value : value;
    const next = stepNumber(Number.isFinite(typed) ? typed : (min ?? 0), direction, { step, min, max, ...modifiers });
    reset();
    if (!Number.isFinite(value) || Math.abs(next - value) > 1e-9) onCommit?.(next);
  };
  const pickPreset = preset => { reset(); if (!Number.isFinite(value) || Math.abs(preset - value) > 1e-9) onCommit?.(preset); };
  return <Field label={label} labelPosition={position} htmlFor={inputId} error={shownError} width={width} className={className}>
    <span className={cx('oo-ui-input', `is-${size === 'sm' ? 'sm' : 'md'}`, 'has-stepper', presets && 'has-presets', shownError && 'is-invalid', disabled && 'is-disabled')}
      title={shownError && position !== 'top' ? shownError : title}>
      {prefix && <span className="oo-ui-input-prefix" aria-hidden="true">{prefix}</span>}
      <input {...rest} id={inputId} type="text" inputMode="decimal" autoComplete="off" spellCheck={false}
        className="oo-ui-input-native" value={text} disabled={disabled}
        placeholder={showsMixed && draft == null ? (mixed ? tr("Mixed") : placeholder) : placeholder}
        aria-label={position === 'hidden' ? label : undefined} aria-invalid={shownError ? 'true' : undefined}
        data-ui-number="true" data-ui-draft={draft != null || localError ? 'true' : undefined}
        onChange={event => { setDraft(event.target.value); setLocalError(null); onDraft?.(parseDecimal(transform ? transform(event.target.value) : event.target.value)); }}
        onFocus={event => event.target.select()}
        onBlur={commit}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            if (draft == null && !localError) return; // nothing to undo: let the bar or dialog close
            event.preventDefault();
            event.stopPropagation();
            reset();
            return;
          }
          if (event.key !== 'Tab') event.stopPropagation();
          if (event.key === 'Enter') {
            event.preventDefault();
            const result = commit();
            if (result.ok && Number.isFinite(result.value)) onSubmit?.(result.value);
            return;
          }
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            stepBy(event.key === 'ArrowUp' ? 1 : -1, stepModifiers(event));
          }
        }} />
      {unit && <span className="oo-ui-input-unit" aria-hidden="true">{unit}</span>}
      <NumberStepper label={label} onStep={stepBy} disabled={disabled} />
      {presets && <PresetButton label={label} presets={presets} current={value} onPreset={pickPreset} disabled={disabled} />}
    </span>
  </Field>;
}

/**
 * A framed single-line text input for a value the caller reads itself (a name, a number with its own draft and commit
 * rules, such as the Properties geometry fields): the frame, the `prefix` tag ("X", "W", "°") and the `unit` inside it,
 * the editor's type, never monospace. `label` is the accessible name and the tooltip; every other prop goes to the
 * native input (`value`, `onChange`, `onBlur`, `onKeyDown`, `inputMode`). A `numeric` input needs `onStep(direction, { big, fine })`: it gets the arrows in the field, ↑/↓ and the Shift/Alt steps; `presets` + `onPreset(number)` add a list button. `frameProps` go to the frame (a pointer
 * handler that scrubs the value from the tag). `invalid` paints the red frame; the message belongs on the field
 * (`error`, one line under it) or in the tooltip. For a number with the usual rules use `NumberField`.
 */
export const Input = forwardRef(function Input({ label, prefix, unit, error, invalid = false, disabled = false, size = 'md', title, className,
  frameProps, numeric = false, onStep, presets, onPreset, onKeyDown, ...rest }, ref) {
  checkLabel('Input', label);
  if (numeric && typeof onStep !== 'function') reportContract('Input', 'a numeric Input needs onStep (the arrows in the field and the arrow keys).');
  const failed = invalid || Boolean(error);
  return <span className={cx('oo-ui-input-wrap', className)}>
    <span {...frameProps} className={cx('oo-ui-input', `is-${size === 'sm' ? 'sm' : 'md'}`, failed && 'is-invalid',
      disabled && 'is-disabled', prefix && 'has-prefix', numeric && onStep && 'has-stepper', presets && 'has-presets',
      frameProps?.className)} title={failed && error ? error : title}>
      {prefix && <span className="oo-ui-input-prefix" aria-hidden="true">{prefix}</span>}
      <input ref={ref} type="text" spellCheck={false} autoComplete="off" {...rest} className="oo-ui-input-native" disabled={disabled}
        aria-label={label} aria-invalid={failed ? 'true' : undefined} data-ui-number={numeric ? 'true' : undefined}
        onKeyDown={event => {
          // ↑/↓ step a number (Shift ×10, Alt ×0.1); with a list, Alt+↓ opens it. Every other key is the caller's.
          if (numeric && onStep && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.ctrlKey && !event.metaKey) {
            event.preventDefault();
            event.stopPropagation();
            onStep(event.key === 'ArrowUp' ? 1 : -1, stepModifiers(event));
            return;
          }
          onKeyDown?.(event);
        }} />
      {unit && <span className="oo-ui-input-unit" aria-hidden="true">{unit}</span>}
      {numeric && onStep && <NumberStepper label={label} onStep={onStep} disabled={disabled} />}
      {presets && <PresetButton label={label} presets={presets} current={parseDecimal(rest.value)} onPreset={onPreset} disabled={disabled} />}
    </span>
    {error && <span className="oo-ui-field-error" role="alert">{error}</span>}
  </span>;
});

/** A framed multi-line text field (a text object's content, a comment). Grows by `rows`; `label` is the accessible name. */
export const TextArea = forwardRef(function TextArea({ label, rows = 3, error, invalid = false, disabled = false, className, ...rest }, ref) {
  checkLabel('TextArea', label);
  const failed = invalid || Boolean(error);
  return <span className={cx('oo-ui-input-wrap', className)}>
    <textarea ref={ref} {...rest} rows={rows} disabled={disabled} aria-label={label} aria-invalid={failed ? 'true' : undefined}
      className={cx('oo-ui-textarea', failed && 'is-invalid')} />
    {error && <span className="oo-ui-field-error" role="alert">{error}</span>}
  </span>;
});

/**
 * A choice from a short fixed list: the browser's own list opens (best on touch and with a keyboard), the closed
 * field has the editor's look. Options: `{ value, label, disabled }`, or a group `{ group, options }` (a heading in the
 * list, e.g. the font families). `mixed` shows "Mixed" until something is chosen.
 */
export function Select({ label, labelPosition = 'top', value, options = [], onChange, disabled = false, mixed = false,
  error, width, size = 'md', title, className, id, ...rest }) {
  checkLabel('Select', label);
  const autoId = useId();
  const selectId = id || `oo-ui-select-${autoId}`;
  const position = labelPositionOf(labelPosition);
  const flat = options.flatMap(option => (Array.isArray(option?.options) ? option.options : [option]));
  const chosen = mixed ? null : flat.find(option => String(option.value) === String(value ?? ''));
  // The chosen label is drawn by its own element, so a long name ends in "…" (a native select cuts it off) and the
  // full name is the tooltip.
  return <Field label={label} labelPosition={position} htmlFor={selectId} error={error} width={width} className={className}>
    <span className={cx('oo-ui-input', 'is-select', `is-${size === 'sm' ? 'sm' : 'md'}`, error && 'is-invalid', disabled && 'is-disabled')}
      title={error && position !== 'top' ? error : (title || chosen?.label)}>
      <span className={cx('oo-ui-select-value', !chosen && 'is-placeholder')} aria-hidden="true">{chosen ? chosen.label : tr("Mixed")}</span>
      <select {...rest} id={selectId} className="oo-ui-input-native" value={mixed ? '' : String(value ?? '')}
        disabled={disabled} aria-label={position === 'hidden' ? label : undefined} aria-invalid={error ? 'true' : undefined}
        onChange={event => onChange?.(event.target.value)}>
        {mixed && <option value="" disabled>{tr("Mixed")}</option>}
        {options.map(option => (Array.isArray(option?.options)
          ? <optgroup key={`group:${option.group}`} label={option.group}>
            {option.options.map(item => <option key={String(item.value)} value={String(item.value)} disabled={item.disabled}>{item.label}</option>)}
          </optgroup>
          : <option key={String(option.value)} value={String(option.value)} disabled={option.disabled}>
            {option.label}
          </option>))}
      </select>
      <UiIcon name="chevron-down" className="oo-ui-select-chevron" />
    </span>
  </Field>;
}

/**
 * Two to five exclusive choices side by side. Options: `{ value, label, icon, iconOnly }`; an icon-only option still
 * needs its label (tooltip and name). Arrow keys move the choice. `value` that matches nothing shows the mixed state.
 */
export function Segmented({ label, value, options = [], onChange, disabled = false, size = 'md', className, ...rest }) {
  checkLabel('Segmented', label);
  const group = useRef(null);
  const index = options.findIndex(option => option.value === value);
  const choose = next => {
    const option = options[(next + options.length) % options.length];
    if (!option || option.disabled) return;
    onChange?.(option.value);
    group.current?.querySelectorAll('[role="radio"]')[(next + options.length) % options.length]?.focus();
  };
  return <div ref={group} {...rest} role="radiogroup" aria-label={label} aria-disabled={disabled || undefined}
    className={cx('oo-ui-segmented', `is-${size === 'sm' ? 'sm' : 'md'}`, disabled && 'is-disabled', className)}
    onKeyDown={event => {
      if (disabled) return;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') { event.preventDefault(); choose(Math.max(index, 0) + 1); }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') { event.preventDefault(); choose((index < 0 ? 0 : index) - 1); }
    }}>
    {options.map((option, position) => {
      const checked = position === index;
      return <button key={String(option.value)} type="button" role="radio" aria-checked={checked ? 'true' : 'false'}
        tabIndex={checked || (index < 0 && position === 0) ? 0 : -1} disabled={disabled || option.disabled}
        data-pdf-action={{ bold: "Bold", italic: "Italic", underline: "Underline", strike: "Strikethrough" }[option.value]} aria-label={option.iconOnly ? option.label : undefined} title={option.iconOnly ? option.label : option.title}
        className={cx('oo-ui-segment', checked && 'is-checked', option.iconOnly && 'is-icon')}
        onClick={() => { if (!checked) onChange?.(option.value); }}>
        <UiIcon name={option.icon} />
        {!option.iconOnly && <span className="oo-ui-button-label">{option.label}</span>}
      </button>;
    })}
  </div>;
}

/**
 * One value per drag of a native picker (`<input type="color">`) that sends an input event per value while it moves:
 * `input(value)` from the field's onChange, the field's own change event (on `inputRef`) or the quiet time hands the
 * last value to `onChoose`, once (`createLiveValueGather`). `draft` is the value that waits, for the field to show
 * meanwhile. A value still waiting when the field goes away is handed over then. Without `onChoose` it does nothing.
 */
export function useLiveValueGather(onChoose) {
  const chooseRef = useRef(onChoose);
  chooseRef.current = onChoose;
  const inputRef = useRef(null);
  const [draft, setDraft] = useState(undefined);
  const gatherRef = useRef(null);
  gatherRef.current ||= createLiveValueGather({
    commit: value => { setDraft(undefined); chooseRef.current?.(value); },
  });
  useEffect(() => {
    const gather = gatherRef.current;
    const node = inputRef.current;
    const change = () => { if (chooseRef.current) gather.release(); };
    node?.addEventListener('change', change);
    return () => { node?.removeEventListener('change', change); gather.release(); };
  }, []);
  const input = value => {
    if (!chooseRef.current) return false;
    gatherRef.current.input(value);
    setDraft(value);
    return true;
  };
  return { draft, input, inputRef };
}

/**
 * A colour well: a swatch that opens the system colour picker. `onChange` follows the picker live, `onCommit` gets the
 * value once the picker closes. `onChoose` gets one value per drag of the picker (its last, when the picker closes or
 * rests for `LIVE_VALUE_QUIET_MS`): for a value that is a document change, so that a drag is one Undo step.
 * `value` null (or `mixed`) shows the mixed pattern.
 */
export function ColorWell({ label, value, onChange, onCommit, onChoose, disabled = false, mixed = false, showValue = false,
  size = 'md', title, className, ...rest }) {
  checkLabel('ColorWell', label);
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;
  const gathered = useLiveValueGather(onChoose);
  const input = gathered.inputRef;
  useEffect(() => {
    const node = input.current;
    if (!node) return undefined;
    const change = event => commitRef.current?.(event.target.value);
    node.addEventListener('change', change);
    return () => node.removeEventListener('change', change);
  }, []);
  const shown = gathered.draft ?? value;
  const isMixed = gathered.draft === undefined && (mixed || !value);
  const hex = isMixed ? '#000000' : String(shown).slice(0, 7);
  return <label className={cx('oo-ui-color', `is-${size === 'sm' ? 'sm' : 'md'}`, showValue && 'has-value', isMixed && 'is-mixed',
    disabled && 'is-disabled', className)} title={title || label}>
    <span className="oo-ui-color-swatch" aria-hidden="true" style={isMixed ? undefined : { '--oo-ui-swatch': hex }} />
    {showValue && <span className="oo-ui-color-value">{isMixed ? tr("Mixed") : hex.toUpperCase()}</span>}
    <input ref={input} type="color" {...rest} className="oo-ui-color-native" value={hex} disabled={disabled}
      aria-label={isMixed ? tr("{label} (mixed)", { label }) : label}
      onChange={event => { gathered.input(event.target.value); onChange?.(event.target.value); }} />
  </label>;
}

/**
 * Several choices that can be on at the same time (bold, italic, underline), side by side in the look of `Segmented`.
 * `value` is the array of chosen values; a click adds or removes one and `onChange` gets the new array (in the order of
 * `options`). Options: `{ value, label, icon, iconOnly, title, mixed, setting }` (`setting`: a checkbox for assistive technology, not a pressed button); an icon-only option still needs its label (`title` replaces the
 * tooltip, e.g. to say why it is disabled; `mixed` marks a style that only some of the selection has). For exclusive
 * choices use `Segmented`.
 */
export function ToggleGroup({ label, value = [], options = [], onChange, disabled = false, size = 'md', className, ...rest }) {
  checkLabel('ToggleGroup', label);
  const order = options.map(option => option.value);
  return <div {...rest} role="group" aria-label={label} aria-disabled={disabled || undefined}
    className={cx('oo-ui-segmented', 'is-multi', `is-${size === 'sm' ? 'sm' : 'md'}`, disabled && 'is-disabled', className)}>
    {options.map(option => {
      const on = value.includes(option.value);
      return <button key={String(option.value)} type="button" role={option.setting ? 'checkbox' : undefined}
        aria-pressed={option.setting ? undefined : option.mixed && !on ? 'mixed' : on ? 'true' : 'false'}
        aria-checked={option.setting ? (on ? 'true' : 'false') : undefined}
        disabled={disabled || option.disabled} data-pdf-action={{ bold: "Bold", italic: "Italic", underline: "Underline", strike: "Strikethrough" }[option.value]} aria-label={option.iconOnly ? option.label : undefined}
        title={option.title ?? (option.iconOnly ? option.label : undefined)} data-ui-force={option.force}
        className={cx('oo-ui-segment', on && 'is-checked', option.mixed && !on && 'is-mixed', option.iconOnly && 'is-icon')}
        onClick={() => onChange?.(toggleInSet(value, option.value, order))}>
        <UiIcon name={option.icon} />
        {!option.iconOnly && <span className="oo-ui-button-label">{option.label}</span>}
      </button>;
    })}
  </div>;
}

/**
 * A slider for a value in a range (opacity, line width): `onChange` follows the thumb live, `onCommit` gets the value
 * when it is let go (or after a key press), so a caller can apply live and write to history once. The value shows
 * after the track (with `unit`, multiplied by `valueScale`: a 0..1 range shown as percent) unless `showValue` is false. Arrow keys step; Shift steps ten times.
 */
export function Slider({ label, labelPosition = 'top', value, onChange, onCommit, min = 0, max = 100, step = 1, unit,
  disabled = false, showValue = true, decimals = 0, valueScale = 1, width, title, className, id, onKeyDown,
  'aria-label': ariaLabel, ...rest }) {
  checkLabel('Slider', label);
  const autoId = useId();
  const { decimalSeparator: separator } = useUiLocale();
  const inputId = id || `oo-ui-slider-${autoId}`;
  const position = labelPositionOf(labelPosition);
  const input = useRef(null);
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;
  useEffect(() => {
    const node = input.current;
    if (!node) return undefined;
    const change = event => commitRef.current?.(clampToStep(Number(event.target.value), { min, max, step }));
    node.addEventListener('change', change);
    return () => node.removeEventListener('change', change);
  }, [min, max, step]);
  const current = clampToStep(Number(value), { min, max, step });
  const fraction = max > min ? (current - min) / (max - min) : 0;
  return <Field label={label} labelPosition={position} htmlFor={inputId} width={width} className={className}>
    <span className={cx('oo-ui-slider', disabled && 'is-disabled')} title={title} style={{ '--oo-ui-fill': `${Math.round(fraction * 1000) / 10}%` }}>
      <input ref={input} {...rest} id={inputId} type="range" className="oo-ui-slider-native" min={min} max={max} step={step}
        value={current} disabled={disabled} aria-label={ariaLabel ?? (position === 'hidden' ? label : undefined)}
        onChange={event => onChange?.(clampToStep(Number(event.target.value), { min, max, step }))}
        onKeyDown={event => { onKeyDown?.(event); if (event.key !== 'Tab' && event.key !== 'Escape') event.stopPropagation(); }} />
      {showValue && <span className="oo-ui-slider-value">{formatDecimal(current * valueScale, { decimals, separator })}{unit ? ` ${unit}` : ''}</span>}
    </span>
  </Field>;
}
