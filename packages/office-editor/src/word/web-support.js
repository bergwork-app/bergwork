/**
 * What the web front end does with Word's commands that need more than the engine: the dialogs and panes WordCraft's
 * own (egui) front end opens. A command listed in UNSUPPORTED is shown disabled with its reason (never a button that
 * silently does nothing); DIALOGS maps the engine's UI requests (`{open: name}`, Session::push_ui_request) to what this
 * front end opens instead.
 */

const NOT_YET = (what) => `${what} is not available in the web version yet`;

/** Commands the web front end cannot show yet: id → reason (the ribbon and the palette show them disabled). */
export const UNSUPPORTED = {
  'view.ruler': NOT_YET('The ruler'),
  'view.gridlines': NOT_YET('Gridlines'),
  'view.newWindow': NOT_YET('A second window'),
  'view.split': NOT_YET('Split view'),
  'view.sideBySide': NOT_YET('Side by side'),
  'file.options': NOT_YET('Options'),
  'tools.customizeRibbon': NOT_YET('Customizing the ribbon'),
  'tools.customizeKeyboard': NOT_YET('Customizing shortcuts'),
  'format.fontDialog': NOT_YET('The Font dialog'),
  'para.dialog': NOT_YET('The Paragraph dialog'),
  'format.phonetic': NOT_YET('Phonetic guide'),
  'styles.manage': NOT_YET('Manage styles'),
  'tools.dictate': NOT_YET('Dictation'),
  'review.thesaurus': NOT_YET('The thesaurus'),
};

/** Engine dialog requests → `{ run: [id, params] }` (a command of ours), `{ pane: name }`, or `{ reason }` (a notice). */
export const DIALOGS = {
  find: { pane: 'find' },
  goto: { pane: 'find' },
  link: { form: 'insert.link' },
  insertPicture: { run: ['insert.picture', {}] },
  insertChart: { run: ['insert.chart', { type: 'column' }] },
  print: { run: ['file.print', {}] },
  saveAs: { save: true },
  exportPdf: { save: 'pdf' },
  openFile: { open: true },
  commands: { palette: true },
  zoom: { focus: 'zoom' },
  font: { reason: NOT_YET('The Font dialog') },
  paragraph: { reason: NOT_YET('The Paragraph dialog') },
  pageSetup: { reason: NOT_YET('Page setup') },
  phonetic: { reason: NOT_YET('Phonetic guide') },
  manageStyles: { reason: NOT_YET('Manage styles') },
  icons: { reason: NOT_YET('Icons') },
  options: { reason: NOT_YET('Options') },
  newWindow: { reason: NOT_YET('A second window') },
  customizeRibbon: { reason: NOT_YET('Customizing the ribbon') },
  customizeKeyboard: { reason: NOT_YET('Customizing shortcuts') },
  loadSystemFonts: { reason: 'The browser does not let a page read the fonts installed on this computer' },
  addFont: { reason: NOT_YET('Adding fonts') },
  exportPng: { reason: NOT_YET('Export as picture') },
};

/** Every command id a ribbon model shows (items, menus, stacks, splits), for the availability check. */
export function ribbonCommandIds(model) {
  const out = new Set();
  const walk = (item) => {
    if (!item || typeof item !== 'object') return;
    if (Array.isArray(item)) { item.forEach(walk); return; }
    if (typeof item.id === 'string' && !item.id.startsWith('menu:')) out.add(item.id);
    for (const key of ['items', 'rows', 'groups', 'menu', 'split', 'columns']) if (item[key]) walk(item[key]);
  };
  for (const tab of model?.tabs || []) walk(tab.groups);
  return [...out];
}

/** What a command's result says when it changed nothing visible (Word shows these as dialogs or panes). */
export function describeResult(id, result) {
  if (!result || typeof result !== 'object') return null;
  if (id === 'review.wordCount' && typeof result.words === 'number') {
    return `${result.words} words · ${result.characters} characters (${result.charactersWithSpaces} with spaces) · ${result.paragraphs} paragraphs · ${result.lines} lines · ${result.pages} pages`;
  }
  if (id === 'edit.formatPainter' && typeof result.active === 'boolean') {
    return result.active ? 'Format painter on: select text to give it this formatting (Esc to stop).' : 'Format painter off.';
  }
  if (id === 'review.spelling' && result.done) return 'Spelling and grammar check complete: nothing more to correct.';
  if (id === 'references.notes' && Array.isArray(result)) return result.length ? `${result.length} footnote(s) in the document.` : 'The document has no footnotes.';
  return null;
}
