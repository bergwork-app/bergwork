import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Dialog, IconButton, Input, Note, SplitButton, UiIcon, UiSpinner } from '../../../pdf-editor/src/pdf-editor/ui/index.js';
import { curations } from '../commands/curation/index.js';
import { detectPlatform } from '../commands/keymap.js';
import { buildCommandModel } from '../commands/model.js';
import { createOfficeClient, runtimeResolver } from '../runtime/client.js';
import { CommandPalette } from '../ui/CommandPalette.jsx';
import { UNSUPPORTED, ribbonCommandIds } from '../word/web-support.js';
import { OfficeRibbon } from '../ui/OfficeRibbon.jsx';
import { useOfficeShortcuts } from '../ui/useOfficeShortcuts.js';
import { WordView } from '../word/WordView.jsx';
import { APPS } from './apps.js';
import { accepts, baseName, download } from './file-io.js';
import { OfficeToolbar } from './OfficeToolbar.jsx';
import { installTestHooks } from './test-hooks.js';

/** Views per app. Sheets and Slides get theirs in M3 and M4; until then their pages open to an empty state only. */
const VIEWS = { word: WordView };

const errorText = (error) => String(error?.message || error || 'Something went wrong.');

/**
 * The Office shell: empty state (open, new, drop), the document view of the app, save/save-as, the unsaved-changes
 * guard. One client (one worker) per mounted app; the engine runtime loads when the app mounts.
 */
export function OfficeApp({ app = 'word', base, notify }) {
  const config = APPS[app];
  const View = VIEWS[app];
  const [phase, setPhase] = useState('empty'); // empty | opening | ready
  const [doc, setDoc] = useState(null); // { id, name, info }
  const [dirty, setDirty] = useState(false);
  const [format, setFormat] = useState(null);
  const [focusMode, setFocusMode] = useState(false); // view.focus: only the page
  const [options, setOptions] = useState(null); // live lists for the ribbon selects (fonts, styles)
  const [metadata, setMetadata] = useState(null); // { commands, catalog } of the engine, read once a document is open
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [notice, setNoticeState] = useState(null); // { tone, text }: errors and warnings stay in the layout until dismissed
  // A success or info message goes to the site's toast (mountOffice({ notify })), which costs no height; without it, to the bar.
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const setNotice = useCallback((next) => {
    if (next && (next.tone === 'success' || next.tone === 'info') && notifyRef.current) { notifyRef.current(next.text, { type: next.tone }); return; }
    setNoticeState(next);
  }, []);
  const [runtime, setRuntime] = useState(config.available ? 'loading' : 'unavailable'); // loading | ready | failed | unavailable
  const [dragging, setDragging] = useState(false);
  const [pending, setPending] = useState(null); // an action waiting for "discard changes?"
  const fileInput = useRef(null);
  const controllerRef = useRef(null);
  const onRecoveredRef = useRef(null);
  const docCounter = useRef(0);

  const client = useMemo(() => createOfficeClient({
    app,
    runtime: runtimeResolver(new URL('runtime-manifest.json', base).href, app),
    workerUrl: new URL('office-worker.js', base).href,
    onRecovered: (event) => onRecoveredRef.current?.(event),
  }), [app, base]);

  onRecoveredRef.current = (event) => {
    setNotice({ tone: 'warning', text: 'The editor hit an internal error and restored your document. The last action was dropped. Please save a copy soon.' });
    console.warn('[office] recovered', event);
  };

  // A success notice goes away by itself.
  useEffect(() => {
    if (notice?.tone !== 'success') return undefined;
    const timer = setTimeout(() => setNotice((current) => (current === notice ? null : current)), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  // The app was opened: load its runtime now, so it is ready when a file arrives.
  useEffect(() => {
    document.body.classList.add('oo-office-route');
    // Ctrl+K is the command palette on this page (useOfficeShortcuts); the site search stays in the bar, without the hint.
    const pill = document.getElementById('fw-cmdpill');
    const pillLabel = pill?.getAttribute('aria-label');
    pill?.setAttribute('aria-label', 'Search tools');
    pill?.setAttribute('title', 'Search tools (Ctrl+K opens the command palette on this page)');
    if (!config.available) return () => { document.body.classList.remove('oo-office-route'); if (pillLabel) pill?.setAttribute('aria-label', pillLabel); };
    let alive = true;
    client.load().then(() => { if (alive) setRuntime('ready'); }).catch((error) => {
      if (!alive) return;
      setRuntime('failed');
      console.warn('[office] runtime', error);
    });
    return () => {
      alive = false;
      document.body.classList.remove('oo-office-route');
      if (pillLabel) pill?.setAttribute('aria-label', pillLabel);
      pill?.removeAttribute('title');
    };
  }, [client, config.available]);
  useEffect(() => installTestHooks({ app, client, controllerRef }), [app, client]);

  // The editor's height is the window's, measured here: it must not depend on the site's page layout around it
  // (Florian, Brave, 977×804 @1.2: the page container grew with the document, the window scrolled instead of the
  // document, and over the page the wheel did nothing). The window itself never scrolls on an Office page. With an
  // on-screen keyboard (touch devices) the visual viewport is what is left above the keyboard.
  const shellRef = useRef(null);
  useLayoutEffect(() => {
    const shell = shellRef.current;
    if (!shell) return undefined;
    const root = document.documentElement;
    root.classList.add('oo-office-active');
    window.scrollTo(0, 0);
    const viewport = window.visualViewport;
    const touch = window.matchMedia?.('(pointer: coarse)')?.matches || navigator.maxTouchPoints > 0;
    let frame = 0;
    const fit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const visible = touch && viewport ? viewport.height : window.innerHeight;
        const top = shell.getBoundingClientRect().top + window.scrollY;
        shell.style.height = `${Math.max(240, Math.floor(visible - top))}px`;
        if (window.scrollY) window.scrollTo(0, 0);
      });
    };
    fit();
    window.addEventListener('resize', fit);
    viewport?.addEventListener('resize', fit);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null;
    observer?.observe(document.body);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', fit);
      viewport?.removeEventListener('resize', fit);
      observer?.disconnect();
      root.classList.remove('oo-office-active');
      shell.style.height = '';
    };
  }, []);
  useEffect(() => () => client.dispose(), [client]);

  const openBytes = useCallback(async (name, bytes) => {
    setPhase((current) => (current === 'ready' ? current : 'opening'));
    setNotice(null);
    try {
      const info = await client.open({ name, bytes });
      docCounter.current += 1;
      setDoc({ id: docCounter.current, name, info });
      setFormat(null);
      setOptions(null);
      setDirty(false);
      setPhase('ready');
      setNotice({ tone: 'success', text: `Opened ${name}.` });
    } catch (error) {
      setPhase((current) => (doc ? 'ready' : 'empty'));
      setNotice({ tone: 'danger', text: `${name} could not be opened. ${errorText(error)}` });
    }
  }, [client, doc]);

  const openFile = useCallback(async (file) => {
    if (!file) return;
    if (!accepts(config.accept, file.name)) {
      setNotice({ tone: 'danger', text: `${file.name} is not a file ${config.label} can open (${config.openHint}).` });
      return;
    }
    await openBytes(file.name, new Uint8Array(await file.arrayBuffer()));
  }, [config, openBytes]);

  const newDocument = useCallback(async () => {
    setNotice(null);
    try {
      const info = await client.blank({ name: config.newName, locale: navigator.language || 'en-US' });
      docCounter.current += 1;
      setDoc({ id: docCounter.current, name: config.newName, info });
      setFormat(null);
      setDirty(false);
      setPhase('ready');
    } catch (error) {
      setNotice({ tone: 'danger', text: `Could not create a document. ${errorText(error)}` });
    }
  }, [client, config]);

  // Replacing an open document with unsaved changes asks first.
  const guarded = useCallback((action) => {
    if (phase === 'ready' && client.dirty) setPending(() => action); else action();
  }, [client, phase]);

  const save = useCallback(async (ext = config.ext) => {
    if (!doc) return;
    const name = `${baseName(doc.name)}.${ext}`;
    try {
      const bytes = await client.save(name);
      download(name, bytes);
      setDirty(client.dirty);
      setNotice({ tone: 'success', text: `Saved ${name} (${Math.max(1, Math.round(bytes.length / 1024))} KB) to your downloads.` });
    } catch (error) {
      setNotice({ tone: 'danger', text: `Could not save ${name}. ${errorText(error)}` });
    }
  }, [client, config, doc]);

  const onViewError = useCallback((error) => {
    if (error?.recovered) return; // onRecovered tells the user
    console.warn('[office]', error);
    // A command the engine refused ("the clipboard is empty", "no table here") is a hint, not a failure: red only when
    // the engine crashed or the worker failed.
    const refused = !error?.trap && !error?.fatal && error?.name === 'Error' && !/runtime|worker|disposed|memory/i.test(errorText(error));
    const text = errorText(error);
    setNotice({ tone: refused ? 'warning' : 'danger', text: refused ? `${text[0].toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? '' : '.'}` : text });
  }, []);
  const onActivity = useCallback(() => setDirty(client.dirty), [client]);

  // Ctrl/Cmd+S saves as the app's own format; leaving with unsaved changes asks.
  useEffect(() => {
    if (phase !== 'ready') return undefined;
    const onKey = (event) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
        event.preventDefault();
        save();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, save]);
  useEffect(() => {
    if (!dirty) return undefined;
    const onUnload = (event) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [dirty]);

  const onDrop = (event) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer?.files?.[0];
    if (file && config.available) guarded(() => openFile(file));
  };

  const usable = config.available && runtime !== 'failed';
  const runCommand = (id, params) => controllerRef.current?.run(id, params);
  // A ribbon click does not take the keyboard away from the document, as in Word: when the caret had the keyboard
  // before the click, it gets it back after the command (and after its menu has closed), unless the command opened
  // something to type into (a pane, a form, a dialog) or the user moved on. On a phone this does not open the
  // on-screen keyboard unless it was open already.
  const typingInDocument = useRef(false);
  useEffect(() => {
    const onFocusIn = (event) => {
      if (event.target?.closest?.('.oo-office-textfield')) typingInDocument.current = true;
      else if (!event.target?.closest?.('.oo-office-ribbon, .oo-ui-popover, [role="menu"]')) typingInDocument.current = false;
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, []);
  const backToText = (closing) => {
    if (!typingInDocument.current) return;
    const active = document.activeElement;
    const layerOpen = [...document.querySelectorAll('[role="menu"], .oo-ui-popover, dialog[open]')].some((el) => el.getClientRects().length);
    if (closing || !layerOpen) {
      if (!active || active === document.body || active.closest('.oo-office-ribbon, .oo-ui-popover, [role="menu"]')) controllerRef.current?.focus?.();
    }
  };
  const runFromRibbon = async (id, params) => {
    // At once (the menu or grid that ran it is closing), so the next key already lands in the text; and once more
    // when the command is done, in case a closing menu handed the focus back to its button.
    backToText(true);
    try { return await runCommand(id, params); } finally { requestAnimationFrame(() => backToText(false)); }
  };
  // Focus mode hides the ribbon: Esc leaves it, as in Word (and the button in the corner).
  useEffect(() => {
    if (!focusMode) return undefined;
    const onKey = (event) => {
      // Not while one of the editor's menus, popovers or dialogs is open: Esc closes that first (the site's cookie note
      // does not count). The text's own Esc (collapse the selection) may run too.
      if (event.key !== 'Escape' || [...document.querySelectorAll('[role="menu"], .oo-ui-popover, dialog[open]')].some((el) => el.getClientRects().length)) return;
      controllerRef.current?.run('view.focus', { value: false });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focusMode]);
  const [paletteStart, setPaletteStart] = useState(null); // a command whose form the palette opens directly
  // Engine dialog requests the view hands up (web-support.js DIALOGS): save, open, the palette or a command's form.
  const onShellRequest = (how) => {
    if (how.save) void save(how.save === true ? config.ext : how.save);
    else if (how.open) fileInput.current?.click();
    else if (how.form) { setPaletteStart({ step: how.form, nonce: Date.now() }); setPaletteOpen(true); }
    else if (how.palette) setPaletteOpen(true);
  };

  // The ribbon, the palette and the shortcuts are generated from the engine's own command metadata (src/commands).
  useEffect(() => {
    if (phase !== 'ready' || metadata) return undefined;
    let alive = true;
    Promise.all([client.commands(), client.catalog()]).then(([commands, catalog]) => { if (alive) setMetadata({ commands, catalog }); })
      .catch((error) => console.warn('[office] command metadata', error));
    return () => { alive = false; };
  }, [client, phase, metadata]);
  const model = useMemo(() => (metadata ? buildCommandModel({ app, commands: metadata.commands, catalog: metadata.catalog,
    curation: curations[app], platform: detectPlatform(typeof navigator === 'undefined' ? '' : navigator) }) : null), [app, metadata]);
  useOfficeShortcuts({ keymap: model?.keymap, onRun: runCommand, onTogglePalette: () => setPaletteOpen((open) => !open), enabled: phase === 'ready' && Boolean(model) });
  // Which ribbon commands can run now (engine checks + nothing to undo, no comments …) and what the web version cannot
  // show yet: disabled with the reason, so no button silently does nothing. Refreshed whenever the formatting state is.
  const [disabled, setDisabled] = useState(null);
  const ribbonIds = useMemo(() => (model && app === 'word' ? ribbonCommandIds(model) : []), [model, app]);
  useEffect(() => {
    if (!ribbonIds.length || phase !== 'ready' || typeof client.available !== 'function') return undefined;
    let alive = true;
    const timer = setTimeout(async () => {
      try { const reasons = await client.available(ribbonIds); if (alive) setDisabled({ ...reasons, ...UNSUPPORTED }); } catch { /* keep the last answer */ }
    }, 90);
    return () => { alive = false; clearTimeout(timer); };
  }, [client, ribbonIds, format, phase]);
  const ribbonState = useMemo(() => ({ format: format || {}, options: options || undefined, disabled: disabled || (app === 'word' ? UNSUPPORTED : {}) }), [format, options, disabled, app]);

  return <div ref={shellRef} className="oo-office-shell" data-office-app={app} data-phase={phase} data-runtime={runtime} data-focus={focusMode ? 'true' : undefined}
    onDragOver={(event) => { if (event.dataTransfer?.types?.includes('Files')) { event.preventDefault(); setDragging(true); } }}
    onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false); }}
    onDrop={onDrop}>
    <Input ref={fileInput} type="file" label={`Open a ${config.label} file`} className="oo-office-file-input" accept={config.accept}
      tabIndex={-1} onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) guarded(() => openFile(file));
      }} />
    <div className="oo-office-bar">
      <span className="oo-office-appname" title={config.label}><UiIcon name={config.icon} /><span className="oo-office-appname-text">{config.label}</span></span>
      {phase === 'ready' && <span className="oo-office-docname" data-testid="office-docname" title={doc.name}>
        {doc.name}{dirty && <span className="oo-office-dirty" title="Unsaved changes" data-testid="office-dirty"> •</span>}
      </span>}
      <span className="oo-office-spacer" />
      <Button icon="file-plus" variant="quiet" className="oo-office-bar-button" aria-label="New" title="New document" disabled={!usable} onClick={() => guarded(newDocument)}>New</Button>
      <Button icon="folder-open" variant="quiet" className="oo-office-bar-button" aria-label="Open" title="Open a file" disabled={!usable} onClick={() => fileInput.current?.click()}>Open</Button>
      {phase === 'ready' && <SplitButton label="Save" icon="download" variant="primary" menuLabel="Save as" onClick={() => save()}
        items={config.saveFormats.map((format) => ({ id: format.ext, label: `${baseName(doc.name)}.${format.ext} – ${format.label.replace(/ \(\..*\)$/, '')}`, onSelect: () => save(format.ext) }))}>
        Save
      </SplitButton>}
    </div>
    {phase === 'ready' && (model
      ? <OfficeRibbon model={model} state={ribbonState} onRun={runFromRibbon} onOpenPalette={() => setPaletteOpen(true)} />
      : <OfficeToolbar format={format} onRun={runCommand} />)}
    {model && <CommandPalette model={model} open={paletteOpen} state={ribbonState} start={paletteStart}
      onClose={() => { setPaletteOpen(false); setPaletteStart(null); controllerRef.current?.focus?.(); }} onRun={runCommand} />}
    {notice && <Note tone={notice.tone} className="oo-office-notice" role="status">
      <span>{notice.text}</span>
      <Button variant="quiet" size="sm" onClick={() => setNotice(null)}>Dismiss</Button>
    </Note>}
    <div className="oo-office-stage">
      {phase === 'ready' && View && <View key={doc.id} client={client} initialInfo={doc.info} controllerRef={controllerRef}
        keymap={model?.keymap} onFormat={setFormat} onOptions={setOptions} onFocusMode={setFocusMode} onActivity={onActivity} onError={onViewError} onNotice={setNotice} onShellRequest={onShellRequest} metadata={metadata} />}
      {phase === 'opening' && <div className="oo-office-empty" role="status"><UiSpinner /> Opening…</div>}
      {phase === 'empty' && <div className="oo-office-empty" data-testid="office-empty">
        <UiIcon name={config.icon} className="oo-office-empty-icon" />
        <h2 className="oo-office-empty-title">{config.label}</h2>
        {config.available
          ? <p className="oo-office-empty-text">Open {config.openHint}, or start a new one. Your files stay on this device.</p>
          : <p className="oo-office-empty-text">The {config.label} editor is being built and is not available yet.</p>}
        {runtime === 'failed' && <Note tone="danger">The editor engine could not be loaded. Check your connection and reload the page.</Note>}
        <div className="oo-office-empty-actions">
          <Button variant="primary" icon="folder-open" disabled={!usable} onClick={() => fileInput.current?.click()}>Open file</Button>
          <Button icon="file-plus" disabled={!usable} onClick={newDocument}>{config.newLabel}</Button>
        </div>
        {config.available && <p className="oo-office-empty-hint">or drop a file here</p>}
        {runtime === 'loading' && <p className="oo-office-empty-hint"><UiSpinner /> Loading the editor engine…</p>}
      </div>}
    </div>
    {focusMode && <div className="oo-office-focus-exit">
      <IconButton icon="minimize" label="Exit focus mode" shortcut="Esc" variant="secondary" onClick={() => runCommand('view.focus', { value: false })} />
    </div>}
    {dragging && config.available && <div className="oo-office-drop" aria-hidden="true">Drop to open</div>}
    {pending && <Dialog title="Discard unsaved changes?" onClose={() => setPending(null)}
      description="The open document has changes you have not saved. Opening another document replaces it."
      actions={<>
        <Button onClick={() => setPending(null)}>Keep editing</Button>
        <Button variant="danger" onClick={() => { const action = pending; setPending(null); action(); }}>Discard</Button>
      </>} />}
  </div>;
}
