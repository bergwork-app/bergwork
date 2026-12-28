import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Button, cx, FONT_SIZE_PRESETS, IconButton, Menu, MenuList, NumberField, PanelSection, PopoverPanel, Select, SplitButton, ToggleButton,
} from '../../../pdf-editor/src/pdf-editor/ui/index.js';
import { CommandForm } from './CommandForm.jsx';

/**
 * The Office ribbon, generated from the command model (src/commands/model.js):
 *
 *   <OfficeRibbon model state onRun onOpenPalette />
 *
 *  - `model`: buildCommandModel(...) of the app; its `tabs` are the curated ribbon.
 *  - `state`: what the document says now: { format: format.state, disabled: { [id]: 'reason' }, options: { [id]: [values] } }.
 *    Toggles read `format[stateKey]`; a disabled command is greyed out and its tooltip gives the reason.
 *  - `onRun(id, params)`: a command to run (`params` undefined when it takes none). A command that needs input opens its
 *    form first and runs with the typed values.
 *  - `onOpenPalette()`: the "More" menu on a phone ends with "All commands…".
 *  - `tab` / `onTabChange` control the active tab; `defaultTab` only sets the first one.
 *  - `layout`: 'auto' (phone below 640 px), 'phone' or 'desktop'.
 *  - `fold`: desktop groups that do not fit fold into one button each (default); false lets the row scroll (gallery).
 * Desktop: a tab strip (Undo and Redo first) and the groups of the active tab. Phone: one scrolling row (a tab picker, the
 * active tab's controls) and a "More" button that lists every ribbon command by tab.
 */

const PHONE_QUERY = '(max-width: 640px)';

export function usePhoneLayout(layout = 'auto') {
  const [phone, setPhone] = useState(() => layout === 'phone' || (layout === 'auto' && typeof window !== 'undefined' && Boolean(window.matchMedia?.(PHONE_QUERY).matches)));
  useEffect(() => {
    if (layout !== 'auto') { setPhone(layout === 'phone'); return undefined; }
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const query = window.matchMedia(PHONE_QUERY);
    const update = () => setPhone(query.matches);
    update();
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, [layout]);
  return phone;
}

/** Fades the side of a scrolling row that has more content, like the PDF editor's bars (data-overflow-start/end). */
function useOverflowFade(ref, deps) {
  const [overflow, setOverflow] = useState({ start: false, end: false });
  useEffect(() => {
    const node = ref.current;
    if (!node) return undefined;
    const update = () => {
      const start = node.scrollLeft > 1;
      const end = node.scrollLeft + node.clientWidth < node.scrollWidth - 1;
      setOverflow(prev => (prev.start === start && prev.end === end ? prev : { start, end }));
    };
    update();
    node.addEventListener('scroll', update, { passive: true });
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
    observer?.observe(node);
    for (const child of node.children) observer?.observe(child);
    return () => { node.removeEventListener('scroll', update); observer?.disconnect(); };
  }, deps);
  return overflow;
}

/** The grid of "Insert table": hover to size it, click to insert; a form for other sizes is one click away. */
function TableGrid({ anchor, item, onPick, onMore, onClose }) {
  const [hot, setHot] = useState({ rows: 0, cols: 0 });
  const rows = 8;
  const cols = 10;
  return <PopoverPanel anchor={anchor} title="Insert table" width={260} onClose={onClose}>
    <div className="oo-office-tablegrid" role="grid" aria-label="Table size" data-testid="office-tablegrid" onPointerLeave={() => setHot({ rows: 0, cols: 0 })}>
      {Array.from({ length: rows }, (_, r) => <div key={r} className="oo-office-tablegrid-row" role="row">
        {Array.from({ length: cols }, (_, c) => <Button key={c} variant="quiet" size="sm" role="gridcell" aria-label={`${r + 1} rows by ${c + 1} columns`}
          className={cx('oo-office-tablegrid-cell', r < hot.rows && c < hot.cols && 'is-hot')} data-rows={r + 1} data-cols={c + 1}
          onPointerEnter={() => setHot({ rows: r + 1, cols: c + 1 })} onFocus={() => setHot({ rows: r + 1, cols: c + 1 })}
          onClick={() => onPick({ rows: r + 1, cols: c + 1 })} />)}
      </div>)}
    </div>
    <div className="oo-office-tablegrid-foot" role="status">{hot.rows ? `${hot.rows} × ${hot.cols}` : 'Choose a size'}</div>
    {item.form && <Button variant="quiet" block onClick={onMore}>Other size…</Button>}
  </PopoverPanel>;
}

const reasonOf = (state, item) => state?.disabled?.[item.id] || (item.enabled === false ? 'Not available right now' : null);
const titleOf = (item, reason) => {
  const base = item.title && item.title !== item.label ? item.title : item.label;
  return [item.shortcut ? `${base} (${item.shortcut})` : base, reason].filter(Boolean).join(' – ');
};
const isPressed = (item, state) => {
  const value = state?.format?.[item.stateKey];
  return item.pressedWhen !== null && item.pressedWhen !== undefined ? value === item.pressedWhen : Boolean(value) && value !== 'none';
};

/** Swatches of a colour item plus Automatic and the system picker. Colour values are "RRGGBB". */
function ColorPopover({ item, anchor, current, onPick, onClose }) {
  return <PopoverPanel anchor={anchor} title={item.title} width={236} onClose={onClose}>
    <div className="oo-office-swatches" role="group" aria-label={`${item.title} swatches`}>
      {(item.colors || []).map(color => <IconButton key={color} label={`#${color}`} size="sm" className={cx('oo-office-swatch', String(current || '').replace('#', '').toUpperCase() === color && 'is-current')}
        icon={<span className="oo-office-swatch-dot" style={{ '--oo-office-swatch': `#${color}` }} />} onClick={() => onPick(color)} />)}
    </div>
    {item.autoLabel && <Button variant="quiet" block icon="eraser" onClick={() => onPick('auto')}>{item.autoLabel}</Button>}
  </PopoverPanel>;
}

function RibbonControls({ model, state, onRun, onOpenPalette, compact, tabs }) {
  // One layer at a time: a menu, a colour popover or a form, anchored to the control that opened it.
  const [layer, setLayer] = useState(null);
  const close = () => setLayer(null);
  const run = (item, params, anchor) => {
    const fixed = params ?? item.params ?? undefined;
    if (fixed === undefined && item.form) { setLayer({ type: 'form', item, anchor }); return; }
    onRun?.(item.id, fixed);
  };
  const menuItems = (items, anchor) => items.map((child, index) => (child === 'separator' ? 'separator' : {
    id: `${child.id}-${index}`, commandId: child.id, label: child.label, disabled: Boolean(reasonOf(state, child)),
    onSelect: () => run(child, undefined, anchor.current ?? anchor),
  }));
  const ctx = { model, state, run, setLayer, menuItems, compact };

  return <>
    {tabs(ctx)}
    {layer?.type === 'menu' && <Menu anchor={layer.anchor} label={layer.label} items={layer.items} onClose={close} />}
    {layer?.type === 'color' && <ColorPopover item={layer.item} anchor={layer.anchor} current={state?.format?.[layer.item.stateKey]}
      onPick={color => { close(); onRun?.(layer.item.id, { [layer.item.param]: color === 'auto' ? (layer.item.autoValue ?? null) : `${layer.item.prefix}${color}` }); }} onClose={close} />}
    {layer?.type === 'tablegrid' && <TableGrid anchor={layer.anchor} item={layer.item} onClose={close}
      onPick={params => { close(); onRun?.(layer.item.id, params); }} onMore={() => setLayer({ type: 'form', item: layer.item, anchor: layer.anchor })} />}
    {layer?.type === 'form' && <PopoverPanel anchor={layer.anchor} title={layer.item.form.title} width={300} onClose={close}>
      <CommandForm form={layer.item.form} idPrefix={`ribbon-${layer.item.id}`} onCancel={close}
        onSubmit={params => { close(); onRun?.(layer.item.id, params); }} />
    </PopoverPanel>}
  </>;
}

function Item({ item, ctx }) {
  const { state, run, setLayer, menuItems, compact, dense } = ctx;
  const button = useRef(null);
  if (item === 'separator') return null;
  if (item.kind === 'stack') {
    // Phone: the rows become one flat row of controls.
    if (compact) return <>{item.rows.flat().map((child, index) => <Item key={`${child.id}-${index}`} item={child} ctx={ctx} />)}</>;
    return <div className="oo-office-stack">{item.rows.map((row, index) => <div key={index} className="oo-office-row">
      {row.map((child, position) => <Item key={`${child.id || child.label}-${position}`} item={child} ctx={ctx} />)}
    </div>)}</div>;
  }
  const large = item.size === 'large' && !compact;
  // Phone, and a dense group on a narrow desktop: small controls show only their icon (the label stays the tooltip).
  const iconOnly = item.iconOnly || ((compact || (dense && !large)) && Boolean(item.icon));
  const reason = item.kind === 'menu' ? null : reasonOf(state, item);
  const common = { disabled: Boolean(reason), title: titleOf(item, reason), 'data-command-id': item.id };
  const sizeProps = { variant: 'quiet', size: large ? 'lg' : 'sm' };
  const klass = cx(large && 'oo-office-large', !large && 'oo-office-small', item.stateKey && 'oo-office-state');

  if (item.kind === 'menu') {
    const open = items => setLayer({ type: 'menu', label: item.label, items: menuItems(items, button), anchor: button.current });
    // The opener names its command when every entry runs the same one (Shapes, Change case), else the menu's label.
    const ids = [...new Set((item.items || []).filter(entry => entry && typeof entry === 'object' && entry.id).map(entry => entry.id))];
    const menuId = ids.length === 1 ? ids[0] : `menu:${item.label}`;
    return <Button ref={button} {...sizeProps} className={klass} icon={item.icon} iconEnd="chevron-down" aria-label={iconOnly ? item.label : undefined}
      title={item.label} aria-haspopup="menu" data-command-id={menuId} data-menu="true" onClick={() => open(item.items)}>{iconOnly ? null : item.label}</Button>;
  }
  if (item.kind === 'tablegrid') {
    const open = event => setLayer({ type: 'tablegrid', item, anchor: event.currentTarget });
    if (iconOnly) return <IconButton {...common} variant="quiet" size={large ? 'lg' : 'sm'} className={klass} icon={item.icon} label={item.label} aria-haspopup="dialog" onClick={open} />;
    return <Button {...common} {...sizeProps} className={klass} icon={item.icon} iconEnd="chevron-down" aria-haspopup="dialog" onClick={open}>{item.label}</Button>;
  }
  if (item.kind === 'gallery') {
    // Word's Styles gallery: a framed row of sample tiles (the current style pressed) and a button with the full list.
    const current = state?.format?.[item.stateKey];
    const all = state?.options?.[item.id] || item.options || [];
    const tiles = item.tiles.filter(name => !all.length || all.includes(name) || item.options.includes(name)).slice(0, dense ? 3 : undefined);
    if (compact) {
      return <Select label={item.title} labelPosition="hidden" size="sm" className="oo-office-select is-lg" value={current ?? ''} mixed={current == null}
        options={(current && !all.includes(current) ? [current, ...all] : all).map(value => ({ value, label: value }))} disabled={Boolean(reason)}
        onChange={value => run(item, { [item.param]: value })} />;
    }
    return <div className="oo-office-gallery" role="group" aria-label={item.title} data-command-id={item.id}>
      <div className="oo-office-gallery-tiles">
        {tiles.map(name => <ToggleButton key={name} pressed={current === name} variant="quiet" className="oo-office-gallery-tile" data-style={name}
          disabled={Boolean(reason)} title={`Style: ${name}`} sticky={current === name ? "This is the style of the paragraph" : undefined} onPressedChange={() => run(item, { [item.param]: name })}>
          <span className="oo-office-gallery-sample">AaBbCc</span><span className="oo-office-gallery-name">{name}</span>
        </ToggleButton>)}
      </div>
      <IconButton ref={button} label="All styles" icon="chevron-down" size="sm" className="oo-office-gallery-more" aria-haspopup="menu" disabled={Boolean(reason)}
        onClick={() => setLayer({ type: 'menu', label: 'Styles', anchor: button.current, items: all.map((name, index) => ({
          id: `style-${index}`, commandId: item.id, label: name, onSelect: () => run(item, { [item.param]: name }) })) })} />
    </div>;
  }
  if (item.kind === 'select') {
    const current = state?.format?.[item.stateKey];
    if (item.numeric) {
      return <NumberField label={item.title} labelPosition="hidden" size="sm" className="oo-office-size" value={Number.isFinite(current) ? current : null}
        min={1} max={1638} step={1} decimals={1} presets={FONT_SIZE_PRESETS} disabled={Boolean(reason)} title={titleOf(item, reason)}
        onCommit={value => run(item, { [item.param]: value })} />;
    }
    const values = state?.options?.[item.id] || item.options;
    const options = (current && !values.includes(current) ? [current, ...values] : values).map(value => ({ value, label: String(value) }));
    const shown = state?.format?.[`${item.stateKey}ShownAs`];
    return <Select label={item.title} labelPosition="hidden" size="sm" className={cx('oo-office-select', `is-${item.width}`)} value={current ?? ''}
      mixed={current == null} options={options} disabled={Boolean(reason)} title={shown && shown !== current ? `${current} (shown as ${shown})` : titleOf(item, reason)}
      onChange={value => run(item, { [item.param]: value })} />;
  }
  if (item.kind === 'color') {
    const current = state?.format?.[item.stateKey];
    const hex = current && current !== 'auto' ? `#${String(current).replace('#', '')}` : null;
    return <span className="oo-office-color" data-command-id={item.id}>
      <IconButton label={item.title} size="sm" disabled={Boolean(reason)} icon={item.icon}
        className="oo-office-color-main" style={hex ? { '--oo-office-underline': hex } : undefined}
        onClick={() => run(item, { [item.param]: current && current !== 'auto' ? current : 'auto' })} />
      <IconButton label={`${item.title} colors`} size="sm" disabled={Boolean(reason)} icon="chevron-down" className="oo-office-color-arrow" aria-haspopup="dialog"
        onClick={event => setLayer({ type: 'color', item, anchor: event.currentTarget })} />
    </span>;
  }
  if (item.kind === 'split') {
    if (large) {
      return <span className="oo-office-split-large" data-command-id={item.id}>
        <Button {...sizeProps} size="lg" className="oo-office-large oo-office-split-top" icon={item.icon} aria-label={item.label} {...common}
          onClick={event => run(item, undefined, event.currentTarget)} />
        <Button ref={button} variant="quiet" size="sm" className="oo-office-split-bottom" iconEnd="chevron-down" aria-haspopup="menu"
          onClick={() => setLayer({ type: 'menu', label: item.label, items: menuItems(item.items, button), anchor: button.current })}>{item.label}</Button>
      </span>;
    }
    return <SplitButton variant="quiet" size="sm" label={item.title} icon={item.icon} className={klass} disabled={Boolean(reason)} data-command-id={item.id}
      pressed={item.stateKey ? isPressed(item, state) : undefined} items={menuItems(item.items, button)} onClick={event => run(item, undefined, event.currentTarget)}>{iconOnly ? null : item.label}</SplitButton>;
  }
  if (item.kind === 'toggle') {
    const pressed = isPressed(item, state);
    return <ToggleButton {...common} {...sizeProps} className={klass} icon={item.icon} label={item.title} shortcut={item.shortcut || undefined}
      pressed={pressed} sticky={undefined} onPressedChange={() => run(item)}>{iconOnly ? null : item.label}</ToggleButton>;
  }
  // button
  if (iconOnly) {
    return <IconButton {...common} variant="quiet" size={large ? 'lg' : 'sm'} className={klass} icon={item.icon} label={item.label} shortcut={item.shortcut || undefined}
      onClick={event => run(item, undefined, event.currentTarget)} />;
  }
  return <Button {...common} {...sizeProps} className={klass} icon={item.icon} aria-haspopup={item.form ? 'dialog' : undefined}
    onClick={event => run(item, undefined, event.currentTarget)}>{item.label}</Button>;
}

function QuickAccess({ model, state, onRun }) {
  const items = model.quick || [];
  return <div className="oo-office-quick" role="group" aria-label="Quick access">
    {items.map(item => <IconButton key={item.id} label={item.label} icon={item.icon} shortcut={item.shortcut} size="sm" data-command-id={item.id}
      disabled={Boolean(reasonOf(state, item))} onClick={() => onRun?.(item.id)} />)}
  </div>;
}

/** A group that does not fit: one large button with the group's icon and name, as Word folds it; its controls open in a panel. */
function CollapsedGroup({ group, ctx }) {
  const [open, setOpen] = useState(false);
  const button = useRef(null);
  return <div className="oo-office-group is-collapsed" role="group" aria-label={group.label} data-group={group.id}>
    <div className="oo-office-group-body">
      <Button ref={button} variant="quiet" size="lg" className="oo-office-large oo-office-group-more" icon={group.icon || firstIcon(group.items) || 'ellipsis'} iconEnd="chevron-down"
        aria-haspopup="dialog" aria-expanded={open ? 'true' : 'false'} title={`${group.label} commands`} onClick={() => setOpen((value) => !value)}>{group.label}</Button>
    </div>
    <div className="oo-office-group-foot" aria-hidden="true" />
    {open && <PopoverPanel anchor={button} title={group.label} width={groupPanelWidth(group)} onClose={() => setOpen(false)}>
      <div className="oo-office-group-body oo-office-group-panel">{group.items.map((item, position) => <Item key={`${item.id || item.label}-${position}`} item={item} ctx={ctx} />)}</div>
    </PopoverPanel>}
  </div>;
}

const firstIcon = (items) => {
  for (const item of items) {
    if (item?.kind === 'stack') { const inner = firstIcon(item.rows.flat()); if (inner) return inner; } else if (item?.icon) return item.icon;
  }
  return null;
};
// The panel of a folded group is as wide as the group would be (Font and Paragraph need their two full rows).
const groupPanelWidth = (group) => group.panelWidth ?? (group.items.some((item) => item.kind === 'stack' && item.rows.some((row) => row.length > 3)) ? 440 : 320);

/**
 * The order in which a tab's groups give way when the window is narrow, as Word does it: first a group gets denser
 * (labels of its small buttons go, the Styles gallery shows fewer samples – level 1), then it folds into one large
 * button (level 2). The curation can name the order per tab (`fold: ['styles:1', 'editing:2', …]`); otherwise every
 * group gets denser by `foldOrder` (lower first, else from the right), then folds in the same order. The first group
 * never folds.
 */
export function foldSteps(tab) {
  if (Array.isArray(tab.fold)) return tab.fold;
  const order = tab.groups.map((group, index) => ({ group, index }))
    .sort((a, b) => (a.group.foldOrder ?? 100 - a.index) - (b.group.foldOrder ?? 100 - b.index) || b.index - a.index);
  return [...order.map(({ group }) => `${group.id}:1`), ...order.filter(({ index }) => index > 0).map(({ group }) => `${group.id}:2`)];
}

function DesktopRibbon({ model, state, onRun, tab, setTab, className, fold }) {
  const active = model.tabs.find(entry => entry.id === tab) || model.tabs[0];
  const list = useRef(null);
  const panel = useRef(null);
  const overflow = useOverflowFade(panel, [active.id]);
  // Folding is measured, not estimated: while the groups overflow the panel, the next step of foldSteps() is applied
  // (one render each, all before the browser paints); a step that does not make the row narrower is taken back. A
  // new tab or another panel width starts again with every group open.
  const [panelWidth, setPanelWidth] = useState(0);
  useLayoutEffect(() => {
    const node = panel.current;
    if (!node) return undefined;
    setPanelWidth(node.clientWidth);
    if (typeof ResizeObserver !== 'function') return undefined;
    const observer = new ResizeObserver(() => setPanelWidth(node.clientWidth));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  // Labels get wider when a web font arrives: measure again then (the panel itself keeps its width).
  const [fontsLoaded, setFontsLoaded] = useState(0);
  useEffect(() => {
    const fonts = typeof document !== 'undefined' ? document.fonts : null;
    if (!fonts?.addEventListener) return undefined;
    const onDone = () => setFontsLoaded((count) => count + 1);
    fonts.addEventListener('loadingdone', onDone);
    return () => fonts.removeEventListener('loadingdone', onDone);
  }, []);
  const planKey = `${active.id}:${panelWidth}:${fold ? 1 : 0}:${fontsLoaded}`;
  const [plan, setPlan] = useState({ key: '', applied: [], skipped: [] });
  const current = plan.key === planKey ? plan : { key: planKey, applied: [], skipped: [] };
  const pending = useRef(null);
  useLayoutEffect(() => {
    const node = panel.current;
    if (!node || !fold || !node.firstElementChild) return;
    // The width the groups take (scrollWidth would never report less than the panel's own width).
    const width = node.lastElementChild.getBoundingClientRect().right - node.firstElementChild.getBoundingClientRect().left;
    const style = getComputedStyle(node);
    const room = node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const step = pending.current;
    pending.current = null;
    if (step && step.key === current.key && width >= step.width - 4) {
      setPlan({ ...current, applied: current.applied.filter((key) => key !== step.step), skipped: [...current.skipped, step.step] });
      return;
    }
    const next = width > room + 0.5 && foldSteps(active).find((key) => !current.applied.includes(key) && !current.skipped.includes(key)
      && active.groups.some((group) => key.startsWith(`${group.id}:`)));
    if (!next) { if (plan !== current) setPlan(current); return; }
    pending.current = { key: current.key, step: next, width };
    setPlan({ ...current, applied: [...current.applied, next] });
  });
  const levelOf = (group) => (current.applied.includes(`${group.id}:2`) ? 2 : current.applied.includes(`${group.id}:1`) ? 1 : 0);
  const onKeyDown = event => {
    const tabs = [...list.current.querySelectorAll('[role="tab"]')];
    const index = tabs.indexOf(document.activeElement);
    if (index < 0) return;
    const move = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (move) { event.preventDefault(); const next = tabs[(index + move + tabs.length) % tabs.length]; next.focus(); setTab(next.dataset.tab); }
    if (event.key === 'Home') { event.preventDefault(); tabs[0].focus(); setTab(tabs[0].dataset.tab); }
    if (event.key === 'End') { event.preventDefault(); tabs.at(-1).focus(); setTab(tabs.at(-1).dataset.tab); }
  };
  return <div className={cx('oo-office-ribbon', className)} data-layout="desktop" data-office-ribbon="" onMouseDown={keepFocus}>
    <div className="oo-office-tabs">
      <QuickAccess model={model} state={state} onRun={onRun} />
      <div ref={list} className="oo-office-tablist" role="tablist" aria-label="Ribbon" onKeyDown={onKeyDown}>
        {model.tabs.map(entry => <Button key={entry.id} role="tab" data-tab={entry.id} variant="quiet" size="sm" id={`oo-office-tab-${entry.id}`}
          className={cx('oo-office-tab', entry.id === active.id && 'is-active')} aria-selected={entry.id === active.id ? 'true' : 'false'}
          aria-controls="oo-office-panel" tabIndex={entry.id === active.id ? 0 : -1} aria-haspopup={undefined}
          onClick={() => setTab(entry.id)}>{entry.label}</Button>)}
      </div>
    </div>
    <RibbonControls model={model} state={state} onRun={onRun}
      tabs={ctx => <div ref={panel} className="oo-office-panel" id="oo-office-panel" role="tabpanel" data-fold={current.applied.join(' ') || undefined} data-overflow-start={overflow.start ? 'true' : undefined} data-overflow-end={overflow.end ? 'true' : undefined} aria-labelledby={`oo-office-tab-${active.id}`}>
        {active.groups.map((group, index) => <React.Fragment key={group.id}>
          {index > 0 && <span className="oo-office-divider" aria-hidden="true" />}
          {levelOf(group) === 2 ? <CollapsedGroup group={group} ctx={ctx} /> : <div className={cx('oo-office-group', levelOf(group) === 1 && 'is-dense')} role="group" aria-label={group.label} data-group={group.id}>
            <div className="oo-office-group-body">{group.items.map((item, position) => <Item key={`${item.id || item.label}-${position}`} item={item} ctx={levelOf(group) === 1 ? { ...ctx, dense: true } : ctx} />)}</div>
            <div className="oo-office-group-foot">
              <span className="oo-office-group-label">{group.label}</span>
              {group.dialog && <IconButton label={`${group.label} settings`} icon="settings" size="sm" className="oo-office-group-dialog" onClick={() => onRun?.(group.dialog.id)} />}
            </div>
          </div>}
        </React.Fragment>)}
      </div>} />
  </div>;
}

function PhoneRibbon({ model, state, onRun, onOpenPalette, tab, setTab, className }) {
  const active = model.tabs.find(entry => entry.id === tab) || model.tabs[0];
  const scroller = useRef(null);
  const more = useRef(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [formFor, setFormFor] = useState(null);
  const overflow = useOverflowFade(scroller, [active.id]);
  const options = useMemo(() => model.tabs.map(entry => ({ value: entry.id, label: entry.label })), [model]);
  const leaves = group => {
    const out = [];
    const visit = item => {
      if (item === 'separator') return;
      if (item.kind === 'stack') { item.rows.flat().forEach(visit); return; }
      if (item.kind === 'menu') { item.items.forEach(visit); return; }
      if (item.kind === 'select') return;
      if (item.kind === 'split') { if (!item.items.some(child => child !== 'separator' && child.id === item.id && !child.params)) out.push(item); item.items.forEach(visit); return; }
      out.push(item);
    };
    group.items.forEach(visit);
    return out;
  };
  const run = (item, anchor) => {
    if (item.params === null && item.form) { setMoreOpen(false); setFormFor({ item, anchor }); return; }
    setMoreOpen(false);
    onRun?.(item.id, item.params ?? undefined);
  };
  return <div className={cx('oo-office-ribbon', className)} data-layout="phone" data-office-ribbon="" onMouseDown={keepFocus}>
    <div className="oo-office-phone-bar">
      <div className="oo-office-phone-tab"><Select label="Tab" labelPosition="hidden" size="sm" value={active.id} options={options} onChange={setTab} /></div>
      <div ref={scroller} className="oo-office-phone-row" role="toolbar" aria-label={`${active.label} commands`}
        data-overflow-start={overflow.start ? 'true' : undefined} data-overflow-end={overflow.end ? 'true' : undefined}>
        <QuickAccess model={model} state={state} onRun={onRun} />
        <span className="oo-office-phone-divider" aria-hidden="true" />
        <RibbonControls model={model} state={state} onRun={onRun} compact
          tabs={ctx => active.groups.map((group, index) => <React.Fragment key={group.id}>
            {index > 0 && <span className="oo-office-phone-divider" aria-hidden="true" />}
            <div className="oo-office-phone-group" role="group" aria-label={group.label}>
              {group.items.map((item, position) => <Item key={`${item.id || item.label}-${position}`} item={item} ctx={ctx} />)}
            </div>
          </React.Fragment>)} />
      </div>
      <IconButton ref={more} label="More" icon="ellipsis" aria-haspopup="dialog" aria-expanded={moreOpen ? 'true' : 'false'} onClick={() => setMoreOpen(value => !value)} />
    </div>
    {moreOpen && <PopoverPanel anchor={more} title="All commands" onClose={() => setMoreOpen(false)}>
      {model.tabs.map(entry => <PanelSection key={entry.id} flush collapsible defaultOpen={false} title={entry.label}>
        {entry.groups.map(group => <div key={group.id} className="oo-office-more-group">
          <span className="oo-office-group-label">{group.label}</span>
          <MenuList items={leaves(group).map((item, index) => ({ id: `${item.id}-${index}`, label: item.label, icon: item.icon, disabled: Boolean(reasonOf(state, item)),
            commandId: item.id, onSelect: () => run(item, more.current) }))} />
        </div>)}
      </PanelSection>)}
      <Button variant="secondary" block icon="search" onClick={() => { setMoreOpen(false); onOpenPalette?.(); }}>All commands…</Button>
    </PopoverPanel>}
    {formFor && <PopoverPanel anchor={more} title={formFor.item.form.title} onClose={() => setFormFor(null)}>
      <CommandForm form={formFor.item.form} idPrefix={`more-${formFor.item.id}`} onCancel={() => setFormFor(null)}
        onSubmit={params => { setFormFor(null); onRun?.(formFor.item.id, params); }} />
    </PopoverPanel>}
  </div>;
}

/**
 * A ribbon button pressed with the mouse does not take the keyboard from the document, as in Word: the text keeps the
 * caret's focus, so typing goes on right after Bold. Fields (font, size) still take the focus.
 */
const keepFocus = (event) => {
  if (event.button !== 0 || !event.target.closest?.('button') || event.target.closest('input, select, textarea')) return;
  if (document.activeElement?.closest?.('.oo-office-textfield')) event.preventDefault();
};

export function OfficeRibbon({ model, state, onRun, onOpenPalette, layout = 'auto', fold = true, tab: controlledTab, defaultTab, onTabChange, className }) {
  const [innerTab, setInnerTab] = useState(defaultTab ?? model.tabs[0]?.id);
  const tab = controlledTab ?? innerTab;
  const setTab = id => { if (controlledTab === undefined) setInnerTab(id); onTabChange?.(id); };
  const phone = usePhoneLayout(layout);
  if (!model.tabs.length) return null;
  const props = { model, state, onRun, onOpenPalette, tab, setTab, className, fold };
  return phone ? <PhoneRibbon {...props} /> : <DesktopRibbon {...props} />;
}
