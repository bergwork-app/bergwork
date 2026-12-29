import { t as tr } from '../i18n.js';
import React, { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import {
  formComboDisplayValue, formComboOptionIndex, formComboStoredValue, formWidgetFontSize,
} from '../model/form-fields.js';
import { formNativeStore, registerFormDraftFlusher } from '../model/form-native-values.js';

const LIST_MAX_HEIGHT = 240;
const LIST_MIN_HEIGHT = 56;
const VIEWPORT_GAP = 4;

function computeListStyle(wrapper, listNode) {
  if (!wrapper || typeof window === 'undefined') return null;
  const rect = wrapper.getBoundingClientRect();
  if (!(rect.width > 0) || !(rect.height > 0)) return null;
  const shell = wrapper.closest('.oo-pdf-shell');
  const accessory = shell?.querySelector('.oo-pdf-form-accessory')?.getBoundingClientRect();
  const visual = window.visualViewport;
  const viewTop = visual ? visual.offsetTop : 0;
  const viewLeft = visual ? visual.offsetLeft : 0;
  const viewWidth = visual ? visual.width : window.innerWidth;
  const viewBottom = Math.min(
    visual ? visual.offsetTop + visual.height : window.innerHeight,
    accessory?.height ? accessory.top : Infinity,
  );
  const spaceBelow = Math.max(0, viewBottom - rect.bottom - VIEWPORT_GAP);
  const spaceAbove = Math.max(0, rect.top - viewTop - VIEWPORT_GAP);
  const naturalHeight = listNode ? Math.min(LIST_MAX_HEIGHT, Math.max(LIST_MIN_HEIGHT, listNode.scrollHeight + 4)) : 160;
  const width = Math.min(Math.max(rect.width, 120), Math.max(80, viewWidth - VIEWPORT_GAP * 2));
  const maxWidth = Math.max(80, viewWidth - VIEWPORT_GAP * 2);

  // If a tall rotated field fills almost the entire viewport vertically (e.g. on a phone at 90 deg),
  // place the horizontal option list beside the field instead of clipping it above or below.
  if (Math.max(spaceBelow, spaceAbove) < Math.min(naturalHeight, 90)) {
    const spaceRight = Math.max(0, viewLeft + viewWidth - rect.right - VIEWPORT_GAP);
    const spaceLeft = Math.max(0, rect.left - viewLeft - VIEWPORT_GAP);
    const sideWidth = Math.min(width, Math.max(80, Math.max(spaceRight, spaceLeft)));
    const placeRight = spaceRight >= sideWidth || spaceRight >= spaceLeft;
    const left = placeRight
      ? Math.min(rect.right + VIEWPORT_GAP, viewLeft + viewWidth - sideWidth - VIEWPORT_GAP)
      : Math.max(viewLeft + VIEWPORT_GAP, rect.left - sideWidth - VIEWPORT_GAP);
    const availHeight = Math.max(LIST_MIN_HEIGHT, Math.min(LIST_MAX_HEIGHT, Math.floor(viewBottom - viewTop - VIEWPORT_GAP * 2)));
    const top = Math.max(viewTop + VIEWPORT_GAP, Math.min(rect.top, viewBottom - Math.min(naturalHeight, availHeight) - VIEWPORT_GAP));
    return {
      position: 'fixed',
      left,
      top,
      minWidth: sideWidth,
      maxWidth,
      maxHeight: availHeight,
    };
  }

  const openAbove = spaceBelow < Math.min(naturalHeight, 120) && spaceAbove > spaceBelow;
  const maxHeight = Math.max(LIST_MIN_HEIGHT, Math.min(LIST_MAX_HEIGHT, Math.floor(openAbove ? spaceAbove : spaceBelow)));
  const left = Math.max(viewLeft + VIEWPORT_GAP, Math.min(rect.left, viewLeft + viewWidth - width - VIEWPORT_GAP));
  return openAbove
    ? {
        position: 'fixed',
        left,
        bottom: Math.max(VIEWPORT_GAP, window.innerHeight - rect.top + 2),
        minWidth: width,
        maxWidth,
        maxHeight,
      }
    : {
        position: 'fixed',
        left,
        top: Math.max(viewTop + VIEWPORT_GAP, rect.bottom + 2),
        minWidth: width,
        maxWidth,
        maxHeight,
      };
}

/**
 * Editable PDF combo box (/FT /Ch with Combo + Edit flags, ISO 32000-1 §12.7.4.4):
 * single-line text input coupled with an expandable option list, connected to the
 * same draft timer, unload/document-switch flusher, Escape-revert and blur-to-PDFium
 * lifecycle as PdfFormTextField.
 */
export function PdfFormEditableCombo({
  widget, value, zoom, interactive, drawn, label, style, placement, onChange,
}) {
  const listId = useId();
  const wrapperRef = useRef(null);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const commitTimerRef = useRef(0);
  const entryValueRef = useRef(null);
  // Writes of this focus session; Escape passes the count so the document can tell whether it is saved again
  // (form-unsaved-mark-after-escape, as in the text field).
  const commitsRef = useRef(0);
  const commitValue = next => {
    // Back on the value the box had on focus (the browser's Ctrl+Z, retyping, picking it again) after own writes: a return
    // like Escape, so the document is saved again when nothing else changed it.
    if (commitsRef.current > 0 && entryValueRef.current !== null && next === entryValueRef.current) {
      onChange(widget, next, { escape: true, commits: commitsRef.current });
      commitsRef.current = 0;
      return;
    }
    const first = commitsRef.current === 0;
    commitsRef.current += 1;
    onChange(widget, next, first ? { sessionStart: true } : undefined);
  };
  const discardRef = useRef(false);

  const [draft, setDraft] = useState(null);
  const [focused, setFocused] = useState(false);
  const [hasRange, setHasRange] = useState(false);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [listStyle, setListStyle] = useState(null);
  const [portalRoot, setPortalRoot] = useState(null);

  const draftRef = useRef(draft);
  draftRef.current = draft;
  const valueRef = useRef(value);
  valueRef.current = value;

  const options = Array.isArray(widget.options) ? widget.options : [];
  const displayValue = formComboDisplayValue(options, value);
  const shown = draft ?? displayValue;

  useEffect(() => () => window.clearTimeout(commitTimerRef.current), []);

  useEffect(() => () => {
    if (formNativeStore.get().editing === widget.name) formNativeStore.editing(null);
  }, [widget.name]);

  useLayoutEffect(() => {
    if (!open) {
      setListStyle(null);
      return undefined;
    }
    const wrapper = wrapperRef.current;
    setPortalRoot(wrapper?.closest('.oo-pdf-shell') || document.body);
    const update = () => {
      const next = computeListStyle(wrapperRef.current, listRef.current);
      if (next) setListStyle(next);
    };
    update();
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    window.addEventListener('scroll', schedule, { capture: true, passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    window.visualViewport?.addEventListener('resize', schedule, { passive: true });
    window.visualViewport?.addEventListener('scroll', schedule, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule, { capture: true });
      window.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('scroll', schedule);
    };
  }, [open, zoom, options.length]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const node = listRef.current?.querySelector(`#${CSS.escape(`${listId}-opt-${activeIndex}`)}`);
    node?.scrollIntoView?.({ block: 'nearest' });
  }, [open, activeIndex, listId]);

  useEffect(() => {
    if (!focused && !open) return undefined;
    const field = inputRef.current;
    const outside = event => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (wrapperRef.current?.contains(target) || listRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest('.oo-pdf-form-accessory, .oo-pdf-topbar-save')) return;
      setOpen(false);
      setActiveIndex(-1);
      field?.blur();
    };
    const syncRange = () => {
      if (field) setHasRange(field.selectionStart !== field.selectionEnd);
    };
    syncRange();
    document.addEventListener('pointerdown', outside, true);
    field?.addEventListener('selectionchange', syncRange);
    return () => {
      field?.removeEventListener('selectionchange', syncRange);
      document.removeEventListener('pointerdown', outside, true);
    };
  }, [focused, open]);

  // Flush unsaved typing drafts synchronously on unload and document switch.
  useEffect(() => {
    if (!focused) return undefined;
    return registerFormDraftFlusher(checkpoint => {
      const next = draftRef.current;
      window.clearTimeout(commitTimerRef.current);
      const resolved = next === null ? valueRef.current : formComboStoredValue(options, next);
      if (resolved !== valueRef.current) flushSync(() => commitValue(resolved));
      if (checkpoint) {
        entryValueRef.current = resolved;
        commitsRef.current = 0;
      }
    });
  }, [focused, widget, options, onChange]);

  const scheduleChange = useCallback(nextText => {
    draftRef.current = nextText;
    setDraft(nextText);
    if (open) {
      setOpen(false);
      setActiveIndex(-1);
    }
    window.clearTimeout(commitTimerRef.current);
    const resolved = formComboStoredValue(options, nextText);
    commitTimerRef.current = window.setTimeout(() => commitValue(resolved), 350);
  }, [open, options, widget, onChange]);

  const pickOption = useCallback((option, { blurAfter = false } = {}) => {
    window.clearTimeout(commitTimerRef.current);
    setOpen(false);
    setActiveIndex(-1);
    if (blurAfter) {
      draftRef.current = null;
      setDraft(null);
      if (option.value !== valueRef.current) commitValue(option.value);
      inputRef.current?.blur();
      return;
    }
    draftRef.current = option.label;
    setDraft(option.label);
    if (option.value !== valueRef.current) commitValue(option.value);
    inputRef.current?.focus({ preventScroll: true });
  }, [widget, onChange]);

  const finish = () => {
    setFocused(false);
    setHasRange(false);
    setOpen(false);
    setActiveIndex(-1);
    window.clearTimeout(commitTimerRef.current);
    if (discardRef.current) {
      discardRef.current = false;
    } else if (draftRef.current !== null) {
      const resolved = formComboStoredValue(options, draftRef.current);
      if (resolved !== valueRef.current) commitValue(resolved);
    }
    entryValueRef.current = null;
    draftRef.current = null;
    setDraft(null);
    if (formNativeStore.get().editing === widget.name) formNativeStore.editing(null);
  };

  const toggleList = () => {
    if (!interactive) return;
    if (document.activeElement !== inputRef.current) {
      inputRef.current?.focus({ preventScroll: true });
    }
    if (open) {
      setOpen(false);
      setActiveIndex(-1);
      return;
    }
    const matched = formComboOptionIndex(options, formComboStoredValue(options, shown));
    setOpen(true);
    setActiveIndex(matched);
  };

  const rotation = widget.rotation === 90 || widget.rotation === 180 || widget.rotation === 270 ? widget.rotation : 0;
  const swapped = rotation === 90 || rotation === 270;
  const boxW = Number(style?.width) || widget.w * zoom;
  const boxH = Number(style?.height) || widget.h * zoom;
  const localW = swapped ? boxH : boxW;
  const localH = swapped ? boxW : boxH;
  const fontSize = formWidgetFontSize(widget) * zoom;
  const toggleWidth = Math.max(12, Math.min(Math.round(localH * 0.85), Math.round(localW * 0.25), Math.round(28 * Math.max(1, zoom))));
  const innerStyle = rotation === 0
    ? undefined
    : {
        width: localW,
        height: localH,
        transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
      };

  return (
    <div
      ref={wrapperRef}
      className={`oo-pdf-form-field is-combo-edit ${drawn && !open ? 'is-drawn' : ''} ${open ? 'is-open' : ''}`}
      data-field-rotation={rotation || undefined}
      style={style}
    >
      <div className={`oo-pdf-form-combo-inner ${rotation ? 'is-rotated' : ''}`} style={innerStyle}>
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open && activeIndex >= 0 ? `${listId}-opt-${activeIndex}` : undefined}
          aria-label={label}
          title={label}
          data-field-name={widget.name}
          data-original-picture={draft === null && !hasRange && !open ? '' : undefined}
          className="oo-pdf-form-input is-combo-edit"
          value={shown}
          maxLength={widget.maxLength || undefined}
          tabIndex={interactive ? 0 : -1}
          spellCheck={false}
          autoComplete="off"
          onFocus={() => {
            if (entryValueRef.current === null) {
              entryValueRef.current = valueRef.current;
              commitsRef.current = 0;
            }
            formNativeStore.editing(widget.name);
            setFocused(true);
          }}
          onSelect={event => setHasRange(event.currentTarget.selectionStart !== event.currentTarget.selectionEnd)}
          onChange={event => scheduleChange(event.target.value)}
          onBlur={finish}
          onPointerDown={event => event.stopPropagation()}
          onKeyDown={event => {
            event.stopPropagation();
            if (event.key === 'Escape') {
              event.preventDefault();
              window.clearTimeout(commitTimerRef.current);
              discardRef.current = true;
              setOpen(false);
              setActiveIndex(-1);
              const entry = entryValueRef.current;
              if (entry !== null && entry !== valueRef.current) {
                flushSync(() => onChange(widget, entry, { escape: true, commits: commitsRef.current }));
              }
              draftRef.current = null;
              setDraft(null);
              event.currentTarget.blur();
              return;
            }
            if ((event.altKey && event.key === 'ArrowDown') || event.key === 'F4') {
              event.preventDefault();
              if (open && event.key === 'F4') {
                setOpen(false);
                setActiveIndex(-1);
              } else {
                const matched = formComboOptionIndex(options, formComboStoredValue(options, shown));
                setOpen(true);
                setActiveIndex(matched >= 0 ? matched : (options.length ? 0 : -1));
              }
              return;
            }
            if (event.altKey && event.key === 'ArrowUp') {
              if (open) {
                event.preventDefault();
                setOpen(false);
                setActiveIndex(-1);
              }
              return;
            }
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              if (!options.length) return;
              if (!open) {
                const matched = formComboOptionIndex(options, formComboStoredValue(options, shown));
                setOpen(true);
                setActiveIndex(matched >= 0 ? Math.min(options.length - 1, matched + 1) : 0);
              } else {
                setActiveIndex(cur => (cur < 0 ? 0 : Math.min(options.length - 1, cur + 1)));
              }
              return;
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault();
              if (!options.length) return;
              if (!open) {
                const matched = formComboOptionIndex(options, formComboStoredValue(options, shown));
                setOpen(true);
                setActiveIndex(matched > 0 ? matched - 1 : matched === 0 ? 0 : options.length - 1);
              } else {
                setActiveIndex(cur => (cur <= 0 ? 0 : cur - 1));
              }
              return;
            }
            if (event.key === 'Enter') {
              event.preventDefault();
              if (open && activeIndex >= 0 && activeIndex < options.length) {
                pickOption(options[activeIndex], { blurAfter: true });
              } else {
                setOpen(false);
                setActiveIndex(-1);
                event.currentTarget.blur();
              }
            }
          }}
          style={{
            fontSize,
            ...placement,
            paddingRight: toggleWidth,
            textAlign: widget.align,
          }}
        />
        <button
          type="button"
          tabIndex={-1}
          className="oo-pdf-form-combo-toggle"
          aria-label={tr("Show options for {label}", { label })}
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          style={{ width: toggleWidth }}
          onPointerDown={event => event.stopPropagation()}
          onMouseDown={event => event.preventDefault()}
          onClick={event => {
            event.stopPropagation();
            toggleList();
          }}
        >
          <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
            <path d="M2.5 4.25L6 7.75L9.5 4.25" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      {open && portalRoot && options.length > 0 && createPortal(
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={label}
          data-form-combo-list={widget.key}
          className="oo-pdf-form-combo-list"
          style={listStyle || { position: 'fixed', left: -9999, top: -9999 }}
          onPointerDown={event => event.stopPropagation()}
          onMouseDown={event => event.preventDefault()}
        >
          {options.map((option, index) => (
            <div
              key={`${option.value}:${index}`}
              id={`${listId}-opt-${index}`}
              role="option"
              aria-selected={index === activeIndex}
              className={`oo-pdf-form-combo-option ${index === activeIndex ? 'is-active' : ''}`}
              onPointerEnter={() => setActiveIndex(index)}
              onPointerDown={event => event.stopPropagation()}
              onMouseDown={event => event.preventDefault()}
              onClick={event => {
                event.stopPropagation();
                pickOption(option);
              }}
            >
              {option.label}
            </div>
          ))}
        </div>,
        portalRoot,
      )}
    </div>
  );
}

PdfFormEditableCombo.displayName = 'PdfFormEditableCombo';
export const MemoPdfFormEditableCombo = memo(PdfFormEditableCombo);

/** Side-panel input for an editable combo box (free text plus datalist suggestions). */
export function PanelEditableCombo({ field, value, onFocus, onChange }) {
  const listId = useId();
  const options = Array.isArray(field?.options) ? field.options : [];
  const display = formComboDisplayValue(options, value);
  return (
    <>
      <input
        type="text"
        list={listId}
        data-field-name={field.name}
        value={display}
        onFocus={onFocus}
        onChange={event => onChange?.(field, formComboStoredValue(options, event.target.value))}
      />
      <datalist id={listId}>
        {options.map((option, index) => (
          <option key={`${option.value}:${index}`} value={option.label} />
        ))}
      </datalist>
    </>
  );
}
