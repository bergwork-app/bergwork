/**
 * The gallery of the editor's building blocks and surfaces: every entry of registry.js in every state, in the theme
 * the host page sets (html[data-theme]). The Fernwork host page is sites/fernwork/test/ui-gallery/index.html; its spec
 * (test/e2e/pdf-ui-gallery.spec.ts) compares each section with a baseline image and drives the playground (`?playground`)
 * to check the contracts in a real browser.
 */
import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AnchoredPopover, Button, NumberField, ProgressBanner, ToggleButton, ToolOptionsBar, ToolOptionsGroup, useOwnedAbortController } from '../index.js';
import { galleryEntries } from './registry.js';
import './blocks.gallery.jsx';
import './surfaces.gallery.jsx';
import './selection.gallery.jsx';
import './properties.gallery.jsx';
// Append new samples after existing sections. A fractional row height changes the pixel rounding of every section below it.
import './recovery.gallery.jsx';
import './page-actions.gallery.jsx';

function Entry({ entry }) {
  return <section className={`oo-ui-gallery-entry${entry.wide ? ' is-wide' : ''}`} data-gallery-entry={entry.id} data-gallery-kind={entry.kind}>
    <h2 className="oo-ui-gallery-title">{entry.title}</h2>
    <div className="oo-ui-gallery-cells">
      {entry.cells().map((cell, index) => <figure className="oo-ui-gallery-cell" key={`${cell.label}-${index}`}>
        <div className="oo-ui-gallery-sample">{cell.node}</div>
        <figcaption className="oo-ui-gallery-caption">{cell.label}</figcaption>
      </figure>)}
    </div>
  </section>;
}

/** Live contracts for the spec: a toggle, a popover at a movable anchor under an island, a banner whose owner closes. */
function Playground() {
  const events = useRef([]);
  const [state, setState] = useState({ pressed: false, sticky: false, island: true, popover: false, anchor: { x: 200, y: 200 },
    owner: true, bar: true });
  const anchor = useRef(state.anchor);
  anchor.current = state.anchor;
  useEffect(() => {
    window.__uiPlayground = { events: events.current, set: patch => setState(prev => ({ ...prev, ...patch })) };
  }, []);
  const log = event => events.current.push(event);
  return <div className="oo-ui-gallery-playground">
    {state.island && <div className="oo-pdf-island oo-ui-gallery-island" data-testid="island">Simulated island</div>}
    <div className="oo-ui-gallery-row">
      <ToggleButton icon="pencil" pressed={state.pressed} data-testid="toggle"
        onPressedChange={pressed => { log(`toggle:${pressed}`); setState(prev => ({ ...prev, pressed })); }}>Edit</ToggleButton>
      <ToggleButton icon="hand" label="Pan" pressed={state.sticky} data-testid="sticky" sticky="Pan stays on until another tool is chosen"
        onPressedChange={pressed => { log(`sticky:${pressed}`); setState(prev => ({ ...prev, sticky: pressed })); }} />
      <Button data-testid="owner-toggle" onClick={() => setState(prev => ({ ...prev, owner: !prev.owner }))}>
        {state.owner ? 'Close document' : 'Open document'}
      </Button>
    </div>
    {state.owner && <JobOwner log={log} />}
    {state.bar && <ToolOptionsBar label="Distance options" data-testid="bar" onClose={reason => { log(`bar:close:${reason}`); setState(prev => ({ ...prev, bar: false })); }}>
      <ToolOptionsGroup label="Scale"><NumberField label="Scale 1 :" labelPosition="start" value={500} onCommit={value => log(`scale:${value}`)} /></ToolOptionsGroup>
    </ToolOptionsBar>}
    <AnchoredPopover open={state.popover} anchor={() => anchor.current} label="Calibrate" data-testid="popover"
      onClose={reason => { log(`popover:close:${reason}`); setState(prev => ({ ...prev, popover: false })); }}>
      <div style={{ display: 'grid', gap: 12, width: 260 }}>
        <NumberField label="Real length" value={12.5} unit="m" onCommit={noop} />
        <Button variant="primary" onClick={noop}>Set scale</Button>
      </div>
    </AnchoredPopover>
  </div>;
}

const noop = () => {};

/** A document view that owns a running job: closing it (unmount) must cancel the job. */
function JobOwner({ log }) {
  const startJob = useOwnedAbortController();
  const [job, setJob] = useState(null);
  useEffect(() => {
    const controller = startJob();
    controller.signal.addEventListener('abort', () => log(`abort:${controller.signal.reason}`));
    setJob(controller);
  }, [startJob]);
  if (!job) return null;
  return <ProgressBanner label="Opening Lageplan.pdf" value={0.4} data-testid="banner" controller={job}
    onCancel={reason => log(`cancel:${reason}`)} />;
}

function Gallery({ only }) {
  const entries = galleryEntries.filter(entry => !only || entry.id === only);
  return <div className="oo-ui-gallery-entries">
    {entries.map(entry => <Entry key={entry.id} entry={entry} />)}
  </div>;
}

export function mountGallery(root, { entry = null, playground = false } = {}) {
  createRoot(root).render(playground ? <Playground /> : <Gallery only={entry} />);
  window.__uiGallery = { entries: galleryEntries.map(({ id, title, kind }) => ({ id, title, kind })) };
}

const params = new URLSearchParams(window.location.search);
const root = document.getElementById('gallery-root');
if (root) mountGallery(root, { entry: params.get('entry'), playground: params.has('playground') });
