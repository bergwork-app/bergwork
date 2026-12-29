import { t as tr } from '../i18n.js';
import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { displayGeometryNumber, displayRestingNumber, existingDimensionMinimum } from './geometry-number.js';
import { PropSection } from './inspector-controls.jsx';
import { evaluateNumberInput, FONT_SIZE_PRESETS, stepNumber, stepNumberText, stepPreset } from '../ui/contracts.js';
import { Button, Field, FieldRow, Input, Select, ToggleButton, UiIcon, useFontSizeShortcut } from '../ui/index.js';

const UNITS = { pt: 1, mm: 72 / 25.4, in: 72 };
const displayNumber = displayGeometryNumber;
const pendingGeometryDrafts = new Map();
// Umbau U2c0: fields whose draft came from arrow steps and still waits for its commit. A field replaced meanwhile
// (the panel re-keyed while a change ran) commits it from the new instance; it was lost before.
const pendingStepCommits = new Set();
export const STEP_COMMIT_DELAY_MS = 250;
// Steps in their pause, by their timer. A key pressed in the text ends the pause (`commitWaitingSteps`): typed first, the
// letter took the mark away and the size went to the whole line.
const waitingSteps = new Map();
export function commitStepLater(timer, finish) {
  window.clearTimeout(timer.current);
  const run = () => { dropWaitingStep(timer); finish(); };
  waitingSteps.set(timer, run);
  timer.current = window.setTimeout(run, STEP_COMMIT_DELAY_MS);
}
export function dropWaitingStep(timer) {
  window.clearTimeout(timer.current);
  waitingSteps.delete(timer);
}
export const commitWaitingSteps = () => { for (const run of [...waitingSteps.values()]) run(); };

export { evaluateNumberInput };

function rememberGeometryDraft(key, value) {
  if (!key) return;
  pendingGeometryDrafts.delete(key);
  pendingGeometryDrafts.set(key, value);
  while (pendingGeometryDrafts.size > 32) {
    pendingGeometryDrafts.delete(pendingGeometryDrafts.keys().next().value);
  }
}
// `prefix` ('X', 'W', '°') is the short tag inside the frame and replaces the visible label (the name stays on the input);
// `unit` ('pt', '%') closes the frame. Neither changes what is committed.
export function GeometryNumber({ label, value, min, max, step = 1, onCommit, disabled, draftKey = '', prefix, unit, width, hideLabel = false, labelPosition = 'top', presets, sizeShortcut = false }) {
  const pendingDraft = pendingGeometryDrafts.get(draftKey);
  const initialDraft = pendingDraft ?? displayNumber(value);
  const [draft, setDraft] = useState(initialDraft);
  const draftRef = useRef(initialDraft);
  const [invalid, setInvalid] = useState(false);
  const [focused, setFocused] = useState(false);
  const inputRef = useRef(null);
  // The full value replaces the short one when the field takes focus; select it again once it is there.
  useLayoutEffect(() => { if (focused) inputRef.current?.select(); }, [focused]);
  const inputId = useId();
  const changed = useRef(pendingDraft != null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const activeDraftKey = useRef(draftKey);
  // Spinner clicks and arrow keys apply on their own (after a short pause so
  // several quick steps become one change); typed values wait for Enter/blur.
  const stepTimer = useRef(0);
  const finishRef = useRef(null);
  const scheduleStepCommit = () => {
    if (draftKey) pendingStepCommits.add(draftKey);
    commitStepLater(stepTimer, () => finishRef.current?.());
  };
  // A field taken away with a step still waiting for its pause (the bar changed form because the text became a
  // frame meanwhile) commits it now instead of dropping it (Umbau U2c0); the owner decides on what it lands.
  useEffect(() => () => {
    dropWaitingStep(stepTimer);
    if (changed.current && draftKey && pendingStepCommits.has(draftKey)) finishRef.current?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on unmount, with the latest finish
  }, []);
  // A step draft inherited from a replaced instance of this field commits after the same pause.
  useEffect(() => {
    if (!draftKey || !pendingStepCommits.has(draftKey) || pendingDraft == null) return;
    if (typeof window !== 'undefined' && window.__fernworkPdfDebug) {
      (window.__fernworkStyleTrace ||= []).push({ at: Math.round(performance.now()), step: 'field-inherited-step', name: draftKey, value: pendingDraft });
    }
    scheduleStepCommit();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, for the draft this instance inherited
  }, []);
  useEffect(() => {
    if (activeDraftKey.current === draftKey) {
      // If React replaced the inspector node, keep the inherited draft alive
      // for further inspection refreshes until submit or cancel.
      if (changed.current) rememberGeometryDraft(draftKey, draftRef.current);
      return;
    }
    // A reused component must never carry a draft into another document,
    // object or property field.
    activeDraftKey.current = draftKey;
    const inherited = pendingGeometryDrafts.get(draftKey);
    const next = inherited ?? displayNumber(value);
    changed.current = inherited != null;
    draftRef.current = next;
    setInvalid(false);
    setDraft(next);
  }, [draftKey, value]);
  useEffect(() => {
    // A live commit or undo is authoritative once this field is submitted.
    if (!changed.current) {
      const next = displayNumber(value);
      draftRef.current = next;
      setDraft(next);
    }
  }, [value]);
  const finish = () => {
    dropWaitingStep(stepTimer);
    if (!changed.current) return;
    const nextDraft = draftRef.current;
    const next = evaluateNumberInput(nextDraft);
    if (!nextDraft.trim() || !Number.isFinite(next) || (min != null && next < min) || (max != null && next > max)) {
      setInvalid(true);
      return;
    }
    changed.current = false;
    pendingGeometryDrafts.delete(draftKey);
    pendingStepCommits.delete(draftKey);
    setInvalid(false);
    setDraft(displayNumber(next));
    if (Math.abs(next - value) > 0.0005) {
      // An owner that refuses the value (`false`, also from a promise) gets the field back to its real value, which
      // did not change: the refused one must not stay shown nor be stepped from (quick-size-clicks-on-pdf-text-lose-steps).
      const result = onCommit(next);
      const refused = () => {
        if (changed.current) return;
        const real = displayNumber(valueRef.current);
        draftRef.current = real;
        setDraft(real);
      };
      if (result === false) refused();
      else if (result && typeof result.then === 'function') result.then(ok => { if (ok === false) refused(); });
    }
  };
  finishRef.current = finish;
  // Dragging the label sideways changes the value (Figma's scrubbing): one step per 2 px, ten with Shift;
  // the change commits once, on release.
  const scrubRef = useRef(null);
  const scrubDown = event => {
    if (disabled || event.button !== 0 || event.target?.closest?.('input, button')) return;
    const start = Number.isFinite(evaluateNumberInput(draftRef.current)) ? evaluateNumberInput(draftRef.current) : value;
    scrubRef.current = { id: event.pointerId, x: event.clientX, start, moved: false };
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* synthetic */ }
    event.preventDefault();
  };
  const scrubMove = event => {
    const scrub = scrubRef.current;
    if (!scrub || scrub.id !== event.pointerId) return;
    const steps = Math.trunc((event.clientX - scrub.x) / 2);
    if (!steps && !scrub.moved) return;
    scrub.moved = true;
    const precision = step >= 1 ? 0 : String(step).split('.')[1]?.length || 2;
    const next = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, scrub.start + steps * step * (event.shiftKey ? 10 : 1)));
    const text = displayNumber(Number(next.toFixed(precision)));
    changed.current = true;
    setInvalid(false);
    draftRef.current = text;
    rememberGeometryDraft(draftKey, text);
    setDraft(text);
  };
  const scrubUp = event => {
    const scrub = scrubRef.current;
    if (!scrub || scrub.id !== event.pointerId) return;
    scrubRef.current = null;
    if (scrub.moved) finish();
    else event.currentTarget.querySelector('input')?.focus();
  };
  // The arrows in the field and ↑/↓ (Shift ×10, Alt ×0.1): the draft changes at once, the value follows after a pause.
  const stepBy = (direction, modifiers = {}) => {
    const currentDraft = draftRef.current;
    const current = currentDraft.trim() && Number.isFinite(evaluateNumberInput(currentDraft)) ? evaluateNumberInput(currentDraft) : value;
    changed.current = true;
    setInvalid(false);
    const next = displayNumber(stepNumber(current, direction, { step, min, max, ...modifiers }));
    draftRef.current = next;
    rememberGeometryDraft(draftKey, next);
    setDraft(next);
    scheduleStepCommit();
  };
  // Ctrl+Shift+> / < (a font size field of the selection): the next size of the list, committed at once.
  useFontSizeShortcut(direction => {
    const next = stepPreset(Number.isFinite(value) ? value : 12, direction, presets || FONT_SIZE_PRESETS);
    changed.current = true;
    draftRef.current = displayNumber(Math.max(min ?? 0, next));
    setDraft(draftRef.current);
    finish();
  }, sizeShortcut && !disabled);
  const rangeMessage = invalid ? (min != null && max != null ? tr("Enter a number between {min} and {max}.", { min, max }) : min != null ? tr("Enter a number of at least {min}.", { min }) : tr("Enter a valid number.")) : null;
  return (
    <Field label={label} labelPosition={prefix || hideLabel ? 'hidden' : labelPosition} htmlFor={inputId} width={width}>
      <Input ref={inputRef} id={inputId} label={label} prefix={prefix} unit={unit} numeric size="md" onStep={stepBy}
        presets={presets} onPreset={preset => { changed.current = true; draftRef.current = displayNumber(preset); setDraft(draftRef.current); finish(); }}
        value={focused || changed.current || invalid ? draft : displayRestingNumber(draft)} onFocus={() => setFocused(true)}
        disabled={disabled} required data-pdf-property-input="true" inputMode="decimal"
        invalid={invalid} error={rangeMessage}
        frameProps={disabled || !prefix ? undefined : { onPointerDown: scrubDown, onPointerMove: scrubMove, onPointerUp: scrubUp, onPointerCancel: scrubUp, className: 'oo-pdf-scrub-label' }}
        onChange={event => {
          changed.current = true;
          draftRef.current = event.target.value;
          rememberGeometryDraft(draftKey, event.target.value);
          setInvalid(false);
          setDraft(event.target.value);
          if (!event.nativeEvent?.inputType) scheduleStepCommit();
        }}
        onBlur={() => { setFocused(false); finish(); }}
        onKeyDown={event => {
          event.stopPropagation();
          if (event.key === 'Enter') { event.preventDefault(); finish(); }
          if (event.key === 'Escape') {
            event.preventDefault();
            dropWaitingStep(stepTimer);
            changed.current = false;
            pendingGeometryDrafts.delete(draftKey);
            pendingStepCommits.delete(draftKey);
            setInvalid(false);
            draftRef.current = displayNumber(value);
            setDraft(draftRef.current);
          }
        }} />
    </Field>
  );
}

const UNIT_OPTIONS = [{ value: 'pt', label: 'pt' }, { value: 'mm', label: 'mm' }, { value: 'in', label: 'in' }];

/**
 * The "Position & size" section: the unit (one place, in the head), X and Y, Width and Height with the proportions
 * lock, the angle with the two 90° buttons; `children` are the rows below (fit height, align on the page). The values
 * and every commit are those of `GeometryProperties`.
 */
export function GeometrySection({ summary, fields, rotateButtons, children, className }) {
  const [unit, setUnit] = useState('pt');
  return <PropSection sectionKey="geometry" title={tr("Position & size")} summary={summary} className={className}
    actions={fields ? <Select label={tr("Position units")} labelPosition="hidden" size="sm" width="xs" value={unit} onChange={setUnit}
      options={UNIT_OPTIONS} className="oo-pdf-geometry-unit" title={tr("Measured from the page's top left corner")} /> : null}>
    {fields && <GeometryProperties {...fields} unit={unit} rotateButtons={rotateButtons} />}
    {!fields && rotateButtons}
    {children}
  </PropSection>;
}

export function GeometryProperties({ item, dimensions = item, text = false, keepRatio = false, canKeepRatio = false, keepRatioDisabled = false, canResize = true, onKeepRatioChange, canRotate = true, orientationDegrees, onChange, onRotate, draftScope = '', unit = 'pt', rotateButtons }) {
  const [rotation, setRotation] = useState('0');
  // The lock answers at once; the shell confirms it a moment later (it keeps the setting per object).
  const [lock, setLock] = useState(keepRatio);
  useEffect(() => setLock(keepRatio), [keepRatio]);
  const factor = UNITS[unit];
  const applyRotation = event => {
    event.preventDefault();
    const degrees = Number(rotation);
    if (!rotation.trim() || !Number.isFinite(degrees)) return;
    if (degrees % 360) onRotate(degrees % 360);
    setRotation('0');
  };
  const field = (key, index) => (
    <GeometryNumber key={key} label={['X', 'Y', tr("Width"), tr("Height")][index]} prefix={['X', 'Y', 'W', 'H'][index]}
      draftKey={`${draftScope}:${unit}:${key}`}
      value={Number(dimensions[key] || 0) / factor}
      step={unit === 'in' ? 0.01 : unit === 'mm' ? 0.1 : 1}
      min={index > 1 ? existingDimensionMinimum(Number(dimensions[key] || 0) / factor, 1 / factor) : undefined}
      disabled={index > 1 && !canResize}
      onCommit={value => onChange(key, value * factor, keepRatio)} />
  );
  const hasAngle = canRotate && Number.isFinite(orientationDegrees);
  return (
    <fieldset className="oo-pdf-geometry" aria-label={tr("Position and size")} key={unit}>
      <FieldRow>{field('x', 0)}{field('y', 1)}</FieldRow>
      <FieldRow className="oo-pdf-geometry-size">
        {field('w', 2)}{field('h', 3)}
        {canKeepRatio && <ToggleButton setting label={tr("Keep proportions")} icon={lock ? 'link' : 'unlink'} pressed={lock}
          disabled={keepRatioDisabled} onPressedChange={value => { setLock(value); onKeepRatioChange?.(value); }} />}
      </FieldRow>
      {hasAngle && <span className="oo-ui-sr-only" data-pdf-action="Selection angle" aria-label={tr("Selection angle")}>
        {tr("Angle:")} {displayNumber((orientationDegrees % 360 + 360) % 360)}°
      </span>}
      {hasAngle && <FieldRow>
        <GeometryNumber
          draftKey={`${draftScope}:angle`} prefix={<UiIcon name="rotate-cw" />} unit="°"
          label={tr("Angle (°)")} value={(orientationDegrees % 360 + 360) % 360}
          onCommit={value => {
            const next = (value % 360 + 360) % 360;
            const current = (orientationDegrees % 360 + 360) % 360;
            const delta = ((next - current + 540) % 360) - 180;
            if (Math.abs(delta) > 0.0005) onRotate(delta);
          }} />
        {rotateButtons}
      </FieldRow>}
      {!hasAngle && rotateButtons}
      {/* "Rotate by" only where there is no Angle field to type into (e.g. a mixed selection). */}
      {canRotate && !Number.isFinite(orientationDegrees) && <form className="oo-pdf-geometry-rotation" onSubmit={applyRotation}>
        <FieldRow>
          <Input label={tr("Rotate by (°)")} prefix={<UiIcon name="rotate-cw" />} unit="°" inputMode="decimal" numeric value={rotation}
            onStep={(direction, modifiers) => setRotation(stepNumberText(rotation, direction, modifiers))}
            title={tr("Positive angles rotate clockwise")} onChange={event => setRotation(event.target.value)}
            onKeyDown={event => {
              event.stopPropagation();
              if (event.key === 'Escape') {
                event.preventDefault();
                setRotation('0');
              }
            }} />
          <Button type="submit" disabled={!rotation.trim() || !Number.isFinite(Number(rotation)) || Number(rotation) % 360 === 0}>{tr("Rotate")}</Button>
        </FieldRow>
      </form>}
    </fieldset>
  );
}
