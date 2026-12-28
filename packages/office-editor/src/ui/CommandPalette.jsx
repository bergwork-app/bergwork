import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Dialog, DialogSurface, IconButton, Input, Note } from '../../../pdf-editor/src/pdf-editor/ui/index.js';
import { ribbonIds } from '../commands/model.js';
import { createRecent, searchCommands } from '../commands/search.js';
import { CommandForm } from './CommandForm.jsx';

/**
 * The Office command palette: every command of the app, searched by label, place and id.
 *
 *   <CommandPalette model open onClose onRun state />
 *
 * Opens on Ctrl/Cmd+K (useOfficeShortcuts). Type to search (forgiving: "wrdcnt" finds Word Count); ↑/↓ move, Enter runs,
 * Esc closes (from a form: back to the list). Recently used commands come first. A command the document cannot run now
 * (`state.disabled[id]` = the reason) is greyed out with its reason. A command that needs input opens its form as a
 * second step. `onRun(id, params)` runs after the palette closed, so focus is back in the editor first.
 */

const LIMIT_EMPTY = 60;

function useRows(model, query, recentKeys) {
  return useMemo(() => {
    const byKey = new Map(model.palette.map(item => [item.key, item]));
    if (query.trim()) return { rows: searchCommands(model.palette, query, { recent: recentKeys }).map(item => ({ item })), total: null };
    const rows = [];
    const seen = new Set();
    const add = (item, section) => { if (!item || seen.has(item.key)) return; seen.add(item.key); rows.push({ item, section }); };
    recentKeys.forEach(key => add(byKey.get(key), 'Recent'));
    const ribbon = ribbonIds(model);
    // Ribbon order: the commands Florian sees in the ribbon first, then the rest alphabetically.
    const order = [];
    for (const tab of model.tabs) for (const group of tab.groups) {
      const visit = item => { if (item === 'separator') return; if (item.kind === 'stack') item.rows.flat().forEach(visit); else { if (item.id) order.push(item.id); item.items?.forEach(visit); } };
      group.items.forEach(visit);
    }
    for (const id of order) add(model.palette.find(item => item.id === id && !item.preset), 'Ribbon');
    for (const item of model.palette) if (!ribbon.has(item.id)) add(item, 'All commands');
    let section = '';
    const shown = rows.slice(0, LIMIT_EMPTY).map(row => { const first = row.section !== section; section = row.section; return { ...row, heading: first ? row.section : null }; });
    return { rows: shown, total: model.palette.length };
  }, [model, query, recentKeys]);
}

function PaletteBody({ model, state, onClose, onRun, recentStore, initialQuery = '', initialStep = null, focusForm = true }) {
  const id = useId();
  const [query, setQuery] = useState(initialQuery);
  const [active, setActive] = useState(0);
  const [step, setStep] = useState(() => (initialStep ? model.palette.find(item => item.id === initialStep) : null));
  const recentKeys = useMemo(() => recentStore.list(), [recentStore]);
  const { rows, total } = useRows(model, query, recentKeys);
  const list = useRef(null);
  const field = useRef(null);
  const reasonOf = item => state?.disabled?.[item.id] || (item.enabled === false ? 'Not available right now' : null);
  const index = Math.min(active, Math.max(rows.length - 1, 0));

  useEffect(() => { setActive(0); }, [query]);
  // The dialog opens after this mounts and puts focus on its Close button; the search field takes it back.
  useEffect(() => { if (!step) { const frame = requestAnimationFrame(() => field.current?.focus()); return () => cancelAnimationFrame(frame); } return undefined; }, [step]);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' }); }, [index, rows]);

  const finish = (item, params) => {
    recentStore.push(item.key);
    onClose('run');
    onRun?.(item.id, params);
  };
  const choose = item => {
    if (!item || reasonOf(item)) return;
    if (item.form && !item.params) { setStep(item); return; }
    finish(item, item.params ?? undefined);
  };
  const onKeyDown = event => {
    if (event.isComposing) return;
    const move = delta => { event.preventDefault(); if (rows.length) setActive((index + delta + rows.length) % rows.length); };
    if (event.key === 'ArrowDown') move(1);
    else if (event.key === 'ArrowUp') move(-1);
    else if (event.key === 'PageDown') move(Math.min(8, rows.length - 1 - index) || 1);
    else if (event.key === 'PageUp') move(-Math.min(8, index) || -1);
    else if (event.key === 'Enter') { event.preventDefault(); choose(rows[index]?.item); }
  };

  if (step) {
    return <div className="oo-office-palette-step" data-office-palette onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setStep(null); } }}>
      <div className="oo-office-palette-stephead">
        <IconButton icon="chevron-left" label="Back to commands" size="sm" onClick={() => setStep(null)} />
        <span className="oo-office-palette-steptitle">{step.form.title}<span className="oo-office-palette-where">{step.location}</span></span>
      </div>
      <CommandForm form={step.form} autoFocus={focusForm} idPrefix={`${id}-form`} onCancel={() => setStep(null)} cancelLabel="Back" onSubmit={params => finish(step, params)} />
    </div>;
  }
  const optionId = position => `${id}-option-${position}`;
  return <div className="oo-office-palette-body" data-office-palette data-step="list">
    <Input ref={field} label="Search commands" placeholder="Search commands" value={query} role="combobox" aria-expanded="true" aria-controls={`${id}-list`}
      aria-autocomplete="list" aria-activedescendant={rows.length ? optionId(index) : undefined}
      onChange={event => setQuery(event.target.value)} onKeyDown={onKeyDown} />
    <div ref={list} id={`${id}-list`} className="oo-office-palette-list" role="listbox" aria-label="Commands">
      {rows.map(({ item, heading }, position) => {
        const reason = reasonOf(item);
        return <React.Fragment key={item.key}>
          {heading && <div className="oo-office-palette-heading" role="presentation">{heading}</div>}
          <div id={optionId(position)} role="option" aria-selected={position === index ? 'true' : 'false'} aria-disabled={reason ? 'true' : undefined}
            className="oo-office-palette-row" data-command-id={item.id} onPointerMove={() => setActive(position)}
            onPointerDown={event => event.preventDefault()} onClick={() => choose(item)}>
            <span className="oo-office-palette-text">
              <span className="oo-office-palette-label">{item.label}</span>
              <span className="oo-office-palette-where">{reason ? `${item.location || 'Command'} · ${reason}` : item.location}</span>
            </span>
            {item.shortcut && <span className="oo-office-kbd">{item.shortcut}</span>}
          </div>
        </React.Fragment>;
      })}
      {!rows.length && <Note tone="muted" icon="search">No command matches "{query}".</Note>}
      {total && rows.length >= LIMIT_EMPTY && <Note tone="muted" icon={null}>{total} commands. Type to search them all.</Note>}
    </div>
  </div>;
}

export function CommandPalette({ model, open, onClose, onRun, state, recent, start }) {
  const recentStore = useMemo(() => recent || createRecent(model.app), [recent, model.app]);
  // `start` ({ step: id, nonce }) opens straight at a command's form (an engine dialog request such as Insert Link).
  return <Dialog open={open} title="Commands" size="md" className="oo-office-palette" onClose={onClose}>
    <PaletteBody key={start?.nonce ?? 'palette'} initialStep={start?.step ?? null} model={model} state={state} recentStore={recentStore} onRun={onRun}
      onClose={reason => onClose?.(reason)} />
  </Dialog>;
}

/** The palette's look without the modal, for the gallery (a fixed query, or a form step). */
export function CommandPaletteSurface({ model, state, query, step, recent, onRun, onClose }) {
  const recentStore = useMemo(() => recent || createRecent(model.app, null), [recent, model.app]);
  return <DialogSurface title="Commands" size="md" className="oo-office-palette" onClose={onClose || (() => {})}>
    <PaletteBody model={model} state={state} recentStore={recentStore} initialQuery={query} initialStep={step} focusForm={false} onRun={onRun} onClose={onClose || (() => {})} />
  </DialogSurface>;
}
