// Site-shell integration for the PDF Tools page: ⌘K "On this page" commands and
// rows in the keyboard-shortcuts sheet. Owner decision: the PDF editor itself
// stays untouched, so the commands only press the editor's own visible controls
// (Document tools menu, Pages, Find, file input) — no editor hooks.
import { setCommands, registerShortcuts } from '../../../assets/kit/shell.js';

const PANELS = [
  ['Pages', 'files', ['organize', 'merge', 'split', 'reorder pages', 'delete pages', 'extract pages', 'rotate pages']],
  ['Bookmarks', 'book-open', ['outline', 'table of contents']],
  ['Page numbers', 'hash', ['number pages']],
  ['Watermark', 'stamp', ['stamp']],
  ['Forms', 'text-cursor', ['fill form', 'form fields', 'acroform']],
  ['Sign', 'pen-tool', ['signature', 'certificate', 'e-sign']],
  ['OCR', 'type', ['text recognition', 'searchable', 'scan']],
  ['Metadata', 'file-text', ['title', 'author', 'properties']],
  ['Optimize', 'gauge', ['compress', 'reduce size', 'smaller']],
  ['Export images', 'image', ['pdf to jpg', 'pdf to png', 'pdf to image', 'save pages as images']],
  ['Security', 'shield', ['password', 'encrypt', 'protect', 'permissions']],
  ['Compare', 'git-compare', ['diff', 'differences']],
  ['Batch', 'boxes', ['many files']],
  ['Guides & rulers', 'ruler', ['rulers', 'guides', 'units']],
];

const visible = (el) => !!el && el.getClientRects().length > 0 && !el.disabled;
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));

async function openPanel(label) {
  const topbar = document.querySelector('.oo-pdf-topbar');
  if (!topbar) return;
  // Wider windows keep Pages in the status row below, phones in the Document tools menu.
  const pages = [...document.querySelectorAll('.oo-pdf-topbar button[aria-label="Pages"], .oo-pdf-toolbar button[aria-label="Pages"]')].find(visible);
  if (label === 'Pages' && pages) {
    if (pages.getAttribute('aria-pressed') !== 'true') pages.click();
    return;
  }
  // With the drawer open every panel is one button in its rail.
  const rail = [...document.querySelectorAll('.oo-pdf-drawer.is-open .oo-pdf-rail .oo-pdf-drawer-tool')]
    .find((b) => visible(b) && b.textContent.trim() === label);
  if (rail) { rail.click(); return; }
  // Else the menu: the arrow of the Document tools split button (its main part reopens the last panel).
  const trigger = [...topbar.querySelectorAll('.oo-pdf-topbar-tools > [aria-haspopup]')].find(visible)
    || [...topbar.querySelectorAll('button[aria-label="Document tools"]')].find(visible);
  if (!trigger) return;
  if (trigger.getAttribute('aria-expanded') !== 'true') { trigger.click(); await nextFrame(); }
  const group = document.querySelector('[role="group"][aria-label="Document tools"]');
  const item = group && [...group.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
  if (item && !item.disabled) item.click();
}

// The command bar stays a modal <dialog> for its close animation and would keep focus out of the page; wait until
// it is gone (max ~1 s) before handing focus to the editor.
async function afterModalsClose() {
  const t0 = performance.now();
  while (document.querySelector('dialog[open].fw-cmd, dialog[open].fw-dialog, dialog[open].fw-sheet') && performance.now() - t0 < 1000) await nextFrame();
}

async function focusSearch() {
  await afterModalsClose();
  for (let i = 0; i < 30; i += 1) {
    const box = document.querySelector('.oo-pdf-searchbox input');
    if (box) { box.focus(); box.select?.(); return; }
    await nextFrame();
  }
}

async function openFind() {
  await afterModalsClose();
  if (document.querySelector('.oo-pdf-searchbox input')) return focusSearch();
  await clickFind();
  return focusSearch();
}

async function clickFind() {
  const button = document.querySelector('.oo-pdf-topbar-find-control');
  if (visible(button)) { button.click(); return; }
  const more = [...document.querySelectorAll('.oo-pdf-topbar button[aria-label="More document actions"]')].find(visible);
  if (!more) return;
  if (more.getAttribute('aria-expanded') !== 'true') { more.click(); await nextFrame(); }
  const item = [...document.querySelectorAll('.oo-pdf-topbar .oo-pdf-chrome-menu-item')].find((b) => b.textContent.trim() === 'Find in PDF');
  if (item && !item.disabled) item.click();
}

export function registerPdfPageCommands() {
  setCommands([
    { id: 'pdf-open', label: 'Open PDF…', sub: 'PDF Tools', icon: 'folder-open', kbd: 'mod+o', syn: ['open file', 'load pdf'],
      run: () => document.querySelector('.oo-pdf-shell input[type="file"]')?.click() },
    { id: 'pdf-find', label: 'Find in PDF', sub: 'PDF Tools', icon: 'search', kbd: 'mod+f', syn: ['search text'], run: () => void openFind() },
    ...PANELS.map(([label, icon, syn], index) => ({
      id: `pdf-panel-${label.toLowerCase().replace(/[^a-z]+/g, '-')}`, label, sub: 'Document tools', icon, syn,
      searchOnly: index > 1, // the empty command bar lists the first few
      run: () => void openPanel(label),
    })),
  ]);
  registerShortcuts([
    { label: 'Open PDF', keys: 'mod+o' }, { label: 'Save PDF', keys: 'mod+s' }, { label: 'Save as…', keys: 'shift+mod+s' },
    { label: 'Print', keys: 'mod+p' }, { label: 'Find in PDF', keys: 'mod+f' }, { label: 'Undo', keys: 'mod+z' },
    { label: 'Redo', keys: 'shift+mod+z' }, { label: 'Zoom in / out', keys: 'mod+=' }, { label: 'Pan', keys: 'h' },
    { label: 'Edit PDF', keys: 'v' }, { label: 'Text', keys: 't' }, { label: 'Image', keys: 'i' }, { label: 'Rect', keys: 'r' },
    { label: 'Ellipse', keys: 'e' }, { label: 'Arrow', keys: 'a' }, { label: 'Draw', keys: 'd' }, { label: 'Comment', keys: 'c' },
    { label: 'Highlight', keys: 'm' }, { label: 'Duplicate selection', keys: 'mod+d' },
  ]);
}
