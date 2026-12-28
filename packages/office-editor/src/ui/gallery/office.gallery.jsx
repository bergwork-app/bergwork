import React, { useMemo, useState } from 'react';
import { Button, Note } from '../../../../pdf-editor/src/pdf-editor/ui/index.js';
import { defineGalleryEntry } from '../../../../pdf-editor/src/pdf-editor/ui/gallery/registry.js';
import word from '../../commands/curation/word.js';
import { buildCommandModel } from '../../commands/model.js';
import wordCatalog from '../../../test/fixtures/commands/word-catalog.json';
import wordCommands from '../../../test/fixtures/commands/word-commands.json';
import wordFormatState from '../../../test/fixtures/commands/word-format-state.json';
import { CommandPalette, CommandPaletteSurface } from '../CommandPalette.jsx';
import { OfficeRibbon } from '../OfficeRibbon.jsx';
import { useOfficeShortcuts } from '../useOfficeShortcuts.js';

// The Office command UI with the real Word metadata of the engine (test/fixtures/commands). Every command a cell runs is
// logged to window.__officeLog, which test/e2e/office-commands-ui.spec.ts reads.

const model = buildCommandModel({ app: 'word', commands: wordCommands, catalog: wordCatalog, curation: word, platform: 'other' });
const log = (id, params) => { (window.__officeLog ||= []).push(params === undefined ? id : `${id} ${JSON.stringify(params)}`); };

// What format.state returned for a plain paragraph, then with the toggles a heading in bold would show.
const plain = { format: { ...wordFormatState, font: 'Source Serif 4', fontShownAs: 'Source Serif 4', size: 11 }, disabled: { 'edit.paste': 'The clipboard is empty' } };
const active = { format: { ...wordFormatState, font: 'Source Sans 3', fontShownAs: 'Source Sans 3', size: 14, bold: true, italic: true, underline: true, styleName: 'Heading 1', style: 'Heading1', color: 'C00000', align: 'center' },
  disabled: { 'edit.undo': 'Nothing to undo', 'review.deleteComment': 'No comment at the cursor', 'edit.paste': 'The clipboard is empty' } };

const noop = () => {};

defineGalleryEntry({
  id: 'office-ribbon-word',
  title: 'Office ribbon (Word)',
  kind: 'surface',
  wide: true,
  cells: () => [
    { label: 'Home, nothing formatted', node: <OfficeRibbon model={model} state={plain} onRun={log} onOpenPalette={noop} defaultTab="home" layout="desktop" fold={false} /> },
    { label: 'Home, bold italic underlined Heading 1 centred, Undo and Paste unavailable', node: <OfficeRibbon model={model} state={active} onRun={log} onOpenPalette={noop} defaultTab="home" layout="desktop" fold={false} /> },
    { label: 'Insert', node: <OfficeRibbon model={model} state={plain} onRun={log} onOpenPalette={noop} defaultTab="insert" layout="desktop" fold={false} /> },
    { label: 'Layout', node: <OfficeRibbon model={model} state={plain} onRun={log} onOpenPalette={noop} defaultTab="layout" layout="desktop" fold={false} /> },
    { label: 'Review', node: <OfficeRibbon model={model} state={plain} onRun={log} onOpenPalette={noop} defaultTab="review" layout="desktop" fold={false} /> },
  ],
});

// A narrow desktop window (the user's 977 px at 120 %): Clipboard without labels, Editing, Styles and Paragraph folded
// into one large button each, Font open.
const narrow = (tab) => <div style={{ width: 900, maxWidth: '100%' }}>
  <OfficeRibbon model={model} state={plain} onRun={log} onOpenPalette={noop} defaultTab={tab} layout="desktop" />
</div>;

defineGalleryEntry({
  id: 'office-ribbon-word-narrow',
  title: 'Office ribbon (Word), narrow window',
  kind: 'surface',
  wide: true,
  cells: () => [
    { label: 'Home at 900 px: small buttons lose their labels, then Editing, Styles and Paragraph fold', node: narrow('home') },
    { label: 'Insert at 900 px', node: narrow('insert') },
  ],
});

defineGalleryEntry({
  id: 'office-ribbon-phone',
  title: 'Office ribbon (Word), phone row',
  kind: 'surface',
  wide: true,
  cells: () => [
    { label: 'Home: one scrolling row with the tab picker and More', node: <OfficeRibbon model={model} state={plain} onRun={log} onOpenPalette={noop} defaultTab="home" layout="phone" /> },
    { label: 'Home, formatting active', node: <OfficeRibbon model={model} state={active} onRun={log} onOpenPalette={noop} defaultTab="home" layout="phone" /> },
    { label: 'Insert', node: <OfficeRibbon model={model} state={plain} onRun={log} onOpenPalette={noop} defaultTab="insert" layout="phone" /> },
  ],
});

/** Ctrl+K opens the palette on this page; its commands go to the log. */
function PaletteDemo({ state }) {
  const [open, setOpen] = useState(false);
  useOfficeShortcuts({ keymap: model.keymap, onRun: log, onTogglePalette: () => setOpen(value => !value) });
  return <div className="oo-office-gallery-demo">
    <Button icon="search" onClick={() => setOpen(true)}>Commands (Ctrl+K)</Button>
    <CommandPalette model={model} open={open} state={state} onClose={() => setOpen(false)} onRun={log} recent={useMemo(() => ({ list: () => [], push: noop }), [])} />
  </div>;
}

const recent = { list: () => ['edit.find', 'format.bold', 'insert.table'], push: noop };

defineGalleryEntry({
  id: 'command-palette',
  title: 'Command palette',
  kind: 'surface',
  cells: () => [
    { label: 'Opened: recent commands first, then the ribbon', node: <CommandPaletteSurface model={model} state={plain} recent={recent} /> },
    { label: 'Search "table"', node: <CommandPaletteSurface model={model} state={plain} query="table" recent={recent} /> },
  ],
});

defineGalleryEntry({
  id: 'command-palette-results',
  title: 'Command palette, results',
  kind: 'surface',
  cells: () => [
    { label: 'Search "paste": a command the document cannot run shows its reason', node: <CommandPaletteSurface model={model} state={plain} query="paste" recent={recent} /> },
    { label: 'Search "bold": the shortcut is shown', node: <CommandPaletteSurface model={model} state={plain} query="bold" recent={recent} /> },
    { label: 'No match', node: <CommandPaletteSurface model={model} state={plain} query="qqzzx" recent={recent} /> },
  ],
});

defineGalleryEntry({
  id: 'command-palette-live',
  title: 'Command palette, form step and live (Ctrl+K)',
  kind: 'surface',
  cells: () => [
    { label: 'Insert Table: the form is the second step', node: <CommandPaletteSurface model={model} state={plain} step="insert.table" recent={recent} /> },
    { label: 'Press Ctrl+K or the button; Ctrl+B outside a field runs Bold', node: <PaletteDemo state={plain} /> },
  ],
});
