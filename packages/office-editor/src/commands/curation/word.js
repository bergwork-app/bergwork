/**
 * What the Word ribbon shows, and how. The engine (WordCraft) has ~650 commands; the ribbon curates the everyday ones
 * into six tabs, everything else stays reachable through the command palette (Ctrl+K), which lists every command with
 * its place and shortcut. src/commands/model.js turns this file plus the engine's metadata into the model the ribbon
 * and palette render.
 *
 * Item kinds
 *   button   { id, size: 'large'|'small', icon, label?, params? }     runs the command; `params` are fixed parameters
 *   toggle   { id, stateKey, pressedWhen? }                           pressed from format.state[stateKey] (true, or equal to pressedWhen)
 *   split    { id, items: [{ id, params?, label? }] }                 main action plus a menu of variants
 *   menu     { label, icon, items: [{ id, params?, label? }] }        a menu of presets (separators as 'separator')
 *   select   { id, param, stateKey, options }                         font, size and style lists; the value comes from format.state
 *   color    { id, param, stateKey, colors }                          swatches plus "Automatic"; the value is "RRGGBB"
 *   stack    { rows: [[item, …], …] }                                 small controls in rows, like Word's Font group
 * A command with required parameters and no fixed `params` needs an entry in `forms` (the ribbon opens it as a small
 * panel; the palette shows it as a second step).
 */

const FONTS = ['Source Sans 3', 'Source Serif 4', 'Inter', 'JetBrains Mono', 'Calibri', 'Cambria', 'Arial', 'Times New Roman', 'Georgia', 'Verdana', 'Courier New'];
const SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48, 72];
const STYLES = ['Normal', 'Title', 'Subtitle', 'Heading 1', 'Heading 2', 'Heading 3', 'Heading 4', 'Quote', 'List Paragraph'];
const TEXT_COLORS = ['000000', '404040', '7F7F7F', 'C00000', 'ED7D31', 'FFC000', '00B050', '00B0F0', '0070C0', '7030A0'];

const opt = (value, label = value) => ({ value, label });
const bool = (name, label) => ({ name, label, type: 'bool' });

/** Forms for commands with required parameters. */
const forms = {
  'insert.table': { title: 'Insert table', submit: 'Insert', fields: [
    { name: 'rows', label: 'Rows', type: 'number', required: true, default: 3, min: 1, max: 100 },
    { name: 'cols', label: 'Columns', type: 'number', required: true, default: 3, min: 1, max: 63 },
  ] },
  'insert.link': { title: 'Insert link', submit: 'Insert', fields: [
    { name: 'url', label: 'Address', type: 'text', required: true, placeholder: 'https://example.com' },
    { name: 'text', label: 'Text to show', type: 'text' },
  ] },
  'insert.bookmark': { title: 'Add bookmark', submit: 'Add', fields: [{ name: 'name', label: 'Name', type: 'text', required: true }] },
  'insert.crossReference': { title: 'Cross-reference', submit: 'Insert', fields: [
    { name: 'to', label: 'Refer to', type: 'select', required: true, default: 'heading', options: ['heading', 'bookmark', 'figure', 'table', 'equation'].map(value => opt(value, value[0].toUpperCase() + value.slice(1))) },
    { name: 'target', label: 'Target (text, name or number)', type: 'text', required: true },
    { name: 'show', label: 'Show', type: 'select', default: 'text', options: [opt('text', 'Text'), opt('page', 'Page number'), opt('number', 'Number'), opt('aboveBelow', 'Above/below')] },
  ] },
  'insert.symbol': { title: 'Insert symbol', submit: 'Insert', fields: [{ name: 'char', label: 'Character', type: 'text', required: true, placeholder: '©' }] },
  'review.newComment': { title: 'New comment', submit: 'Comment', fields: [{ name: 'text', label: 'Comment', type: 'text', required: true }] },
  'review.reply': { title: 'Reply to comment', submit: 'Reply', fields: [
    { name: 'id', label: 'Comment number', type: 'number', required: true, min: 0 },
    { name: 'text', label: 'Reply', type: 'text', required: true },
  ] },
  'edit.find': { title: 'Find', submit: 'Find', fields: [
    { name: 'text', label: 'Find what', type: 'text', required: true },
    bool('matchCase', 'Match case'), bool('wholeWord', 'Whole words only'),
  ] },
  'edit.replace': { title: 'Replace', submit: 'Replace', fields: [
    { name: 'text', label: 'Find what', type: 'text', required: true },
    { name: 'with', label: 'Replace with', type: 'text', required: true },
    bool('matchCase', 'Match case'), bool('wholeWord', 'Whole words only'),
  ] },
  'edit.replaceAll': { title: 'Replace all', submit: 'Replace all', fields: [
    { name: 'text', label: 'Find what', type: 'text', required: true },
    { name: 'with', label: 'Replace with', type: 'text', required: true },
    bool('matchCase', 'Match case'), bool('wholeWord', 'Whole words only'),
  ] },
  'format.size': { title: 'Font size', submit: 'Apply', fields: [{ name: 'size', label: 'Size', type: 'number', required: true, default: 11, min: 1, max: 1638, unit: 'pt' }] },
  'format.color': { title: 'Font color', submit: 'Apply', fields: [{ name: 'color', label: 'Color (RRGGBB or auto)', type: 'text', required: true, default: 'auto' }] },
  'format.underlineColor': { title: 'Underline color', submit: 'Apply', fields: [{ name: 'color', label: 'Color (RRGGBB or auto)', type: 'text', required: true, default: 'auto' }] },
  'format.spacing': { title: 'Character spacing', submit: 'Apply', fields: [{ name: 'points', label: 'Spacing', type: 'number', required: true, default: 0, unit: 'pt' }] },
  'format.scale': { title: 'Character scale', submit: 'Apply', fields: [{ name: 'percent', label: 'Scale', type: 'number', required: true, default: 100, min: 1, max: 600, unit: '%' }] },
  'format.position': { title: 'Character position', submit: 'Apply', fields: [{ name: 'points', label: 'Raise (+) or lower (-)', type: 'number', required: true, default: 0, unit: 'pt' }] },
  'format.charStyle': { title: 'Character style', submit: 'Apply', fields: [{ name: 'style', label: 'Style name', type: 'text', required: true }] },
  'para.style': { title: 'Paragraph style', submit: 'Apply', fields: [{ name: 'style', label: 'Style', type: 'select', required: true, default: 'Normal', options: STYLES.map(value => opt(value)) }] },
  'para.listLevel': { title: 'List level', submit: 'Apply', fields: [{ name: 'level', label: 'Level (0-8)', type: 'number', required: true, default: 0, min: 0, max: 8 }] },
  'para.setNumberingValue': { title: 'Set numbering value', submit: 'Apply', fields: [{ name: 'value', label: 'Start at', type: 'number', required: true, default: 1, min: 0 }] },
  'para.defineBullet': { title: 'Define new bullet', submit: 'Apply', fields: [{ name: 'char', label: 'Character', type: 'text', required: true, placeholder: '•' }] },
  'para.shading': { title: 'Paragraph shading', submit: 'Apply', fields: [{ name: 'color', label: 'Color (RRGGBB)', type: 'text', required: true, placeholder: 'FFF2CC' }] },
  'para.borders': { title: 'Paragraph borders', submit: 'Apply', fields: [{ name: 'kind', label: 'Borders', type: 'select', required: true, default: 'outside', options: ['bottom', 'top', 'left', 'right', 'all', 'outside', 'inside', 'none', 'horizontalLine'].map(value => opt(value, value[0].toUpperCase() + value.slice(1))) }] },
  'layout.orientation': { title: 'Orientation', submit: 'Apply', fields: [{ name: 'value', label: 'Orientation', type: 'select', required: true, default: 'portrait', options: [opt('portrait', 'Portrait'), opt('landscape', 'Landscape')] }] },
  'layout.columns': { title: 'Columns', submit: 'Apply', fields: [
    { name: 'count', label: 'Number of columns', type: 'number', required: true, default: 2, min: 1, max: 12 },
    { name: 'space', label: 'Spacing', type: 'number', unit: 'pt' },
    bool('separator', 'Line between columns'),
  ] },
  'layout.break': { title: 'Break', submit: 'Insert', fields: [{ name: 'kind', label: 'Break', type: 'select', required: true, default: 'page', options: [
    opt('page', 'Page'), opt('column', 'Column'), opt('textWrapping', 'Text wrapping'), opt('nextPage', 'Section (next page)'), opt('continuous', 'Section (continuous)'), opt('evenPage', 'Section (even page)'), opt('oddPage', 'Section (odd page)')] }] },
  'layout.verticalAlign': { title: 'Vertical alignment', submit: 'Apply', fields: [{ name: 'value', label: 'Align', type: 'select', required: true, default: 'top', options: [opt('top', 'Top'), opt('center', 'Center'), opt('justify', 'Justified'), opt('bottom', 'Bottom')] }] },
  'arrange.wrap': { title: 'Wrap text', submit: 'Apply', fields: [{ name: 'wrap', label: 'Wrapping', type: 'select', required: true, default: 'square', options: ['inline', 'square', 'tight', 'through', 'topAndBottom', 'behindText', 'inFrontOfText'].map(value => opt(value, value.replace(/([A-Z])/gu, ' $1').replace(/^./u, char => char.toUpperCase()))) }] },
  'arrange.align': { title: 'Align', submit: 'Apply', fields: [{ name: 'value', label: 'Align', type: 'select', required: true, default: 'left', options: [opt('left', 'Left'), opt('center', 'Center'), opt('right', 'Right')] }] },
  'arrange.rotate': { title: 'Rotate', submit: 'Apply', fields: [{ name: 'direction', label: 'Rotate', type: 'select', required: true, default: 'right', options: [opt('right', 'Right 90°'), opt('left', 'Left 90°'), opt('flipVertical', 'Flip vertical'), opt('flipHorizontal', 'Flip horizontal')] }] },
  'insert.shape': { title: 'Insert shape', submit: 'Insert', fields: [{ name: 'kind', label: 'Shape', type: 'select', required: true, default: 'rectangle', options: ['rectangle', 'roundedRectangle', 'ellipse', 'triangle', 'diamond', 'line', 'arrow', 'star', 'heart'].map(value => opt(value, value.replace(/([A-Z])/gu, ' $1').replace(/^./u, char => char.toUpperCase()))) }] },
  'insert.docProperty': { title: 'Document property', submit: 'Insert', fields: [{ name: 'name', label: 'Property', type: 'select', required: true, default: 'Title', options: ['Title', 'Author', 'Subject', 'Keywords', 'Comments', 'Category'].map(value => opt(value)) }] },
  'insert.field': { title: 'Field', submit: 'Insert', fields: [{ name: 'instr', label: 'Field code', type: 'text', required: true, placeholder: 'PAGE' }] },
  'insert.object': { title: 'Object from file', submit: 'Insert', fields: [{ name: 'path', label: 'File path', type: 'text', required: true }] },
  'insert.textFromFile': { title: 'Text from file', submit: 'Insert', fields: [{ name: 'path', label: 'File path', type: 'text', required: true }] },
  'view.zoom': { title: 'Zoom', submit: 'Apply', fields: [{ name: 'value', label: 'Zoom', type: 'number', required: true, default: 100, min: 10, max: 500, unit: '%' }] },
  'references.addText': { title: 'Add text to table of contents', submit: 'Apply', fields: [{ name: 'level', label: 'Level (0 = do not show, 1-9)', type: 'number', required: true, default: 1, min: 0, max: 9 }] },
  'references.citationStyle': { title: 'Citation style', submit: 'Apply', fields: [{ name: 'style', label: 'Style', type: 'select', required: true, default: 'APA', options: ['APA', 'Chicago', 'Harvard', 'IEEE', 'MLA'].map(value => opt(value)) }] },
  'design.theme': { title: 'Theme', submit: 'Apply', fields: [{ name: 'name', label: 'Theme name', type: 'text', required: true }] },
  'design.pageColor': { title: 'Page color', submit: 'Apply', fields: [{ name: 'color', label: 'Color (RRGGBB)', type: 'text', required: true, placeholder: 'FFFFE0' }] },
  'design.paragraphSpacing': { title: 'Paragraph spacing', submit: 'Apply', fields: [{ name: 'value', label: 'Spacing', type: 'select', required: true, default: 'default', options: ['default', 'none', 'compact', 'tight', 'open', 'relaxed', 'double'].map(value => opt(value, value[0].toUpperCase() + value.slice(1))) }] },
  'styles.create': { title: 'Create a style', submit: 'Create', fields: [
    { name: 'name', label: 'Name', type: 'text', required: true }, bool('fromSelection', 'Take the formatting of the selection'),
  ] },
  'styles.delete': { title: 'Delete style', submit: 'Delete', fields: [{ name: 'style', label: 'Style name', type: 'text', required: true }] },
  'para.indents': { title: 'Indent', submit: 'Apply', fields: [
    { name: 'left', label: 'Left', type: 'number', unit: 'pt' }, { name: 'right', label: 'Right', type: 'number', unit: 'pt' },
    { name: 'firstLine', label: 'First line (negative = hanging)', type: 'number', unit: 'pt' },
  ] },
  'para.spacing': { title: 'Spacing', submit: 'Apply', fields: [
    { name: 'before', label: 'Before', type: 'number', unit: 'pt', min: 0 }, { name: 'after', label: 'After', type: 'number', unit: 'pt', min: 0 },
  ] },
  'para.lineSpacing': { title: 'Line spacing', submit: 'Apply', fields: [{ name: 'value', label: 'Multiple of the line height', type: 'number', required: true, default: 1.15, min: 0.5, max: 10 }] },
  'format.shading': { title: 'Character shading', submit: 'Apply', fields: [{ name: 'color', label: 'Color (RRGGBB)', type: 'text', required: true, placeholder: 'FFF2CC' }] },
  'design.styleSet': { title: 'Style set', submit: 'Apply', fields: [{ name: 'name', label: 'Style set', type: 'select', required: true, default: 'default', options: ['default', 'basic', 'lines', 'shaded', 'casual', 'centered', 'minimalist', 'title'].map(value => opt(value, value[0].toUpperCase() + value.slice(1))) }] },
  'design.themeFonts': { title: 'Theme fonts', submit: 'Apply', fields: [{ name: 'heading', label: 'Heading font', type: 'text', required: true }, { name: 'body', label: 'Body font', type: 'text' }] },
  'layout.lineNumbers': { title: 'Line numbers', submit: 'Apply', fields: [{ name: 'value', label: 'Numbering', type: 'select', default: 'continuous', options: [
    opt('none', 'None'), opt('continuous', 'Continuous'), opt('restartPage', 'Restart each page'), opt('restartSection', 'Restart each section')] }] },
};

/** One-step palette entries for commands whose parameters are a short fixed list. */
const presets = [
  ...[['portrait', 'Portrait'], ['landscape', 'Landscape']].map(([value, label]) => ({ id: 'layout.orientation', params: { value }, label: `Orientation: ${label}`, keywords: 'page' })),
  ...[1, 2, 3].map(count => ({ id: 'layout.columns', params: { count }, label: `Columns: ${count === 1 ? 'One' : count === 2 ? 'Two' : 'Three'}` })),
  ...['normal', 'narrow', 'moderate', 'wide', 'mirrored'].map(preset => ({ id: 'layout.margins', params: { preset }, label: `Margins: ${preset[0].toUpperCase()}${preset.slice(1)}` })),
  ...[100, 150, 200].map(value => ({ id: 'view.zoom', params: { value }, label: `Zoom ${value}%` })),
  ...[['pageWidth', 'Page width'], ['onePage', 'One page'], ['multiplePages', 'Multiple pages']].map(([value, label]) => ({ id: 'view.zoom', params: { value }, label: `Zoom: ${label}` })),
  ...[['page', 'Page break'], ['column', 'Column break'], ['nextPage', 'Section break (next page)'], ['continuous', 'Section break (continuous)']].map(([kind, label]) => ({ id: 'layout.break', params: { kind }, label })),
];

const tab = (id, label, groups, fold) => ({ id, label, groups, fold });
const group = (id, label, items, dialog) => ({ id, label, items, dialog, foldOrder: FOLD_ORDER[id], icon: GROUP_ICONS[id] });
// The icon of a folded group's button (Word shows one per group).
const GROUP_ICONS = {
  clipboard: 'clipboard', font: 'type', paragraph: 'pilcrow', styles: 'layers', editing: 'search', editor: 'spell-check',
  pages: 'files', tables: 'table', illustrations: 'image', links: 'link', comments: 'message-square-plus', 'header-footer': 'panel-top',
  text: 'text-box', symbols: 'omega', 'page-setup': 'file', arrange: 'bring-forward', toc: 'list', footnotes: 'superscript',
  captions: 'captions', proofing: 'spell-check', tracking: 'pencil', changes: 'check', views: 'book-open', immersive: 'focus',
  show: 'eye', zoom: 'zoom-in', 'dark-mode': 'moon',
};
// Which groups fold first when the window is narrow (lower first), as Word collapses them; others fold from the right.
const FOLD_ORDER = { editor: 1, editing: 2, styles: 3, symbols: 1, text: 2, comments: 3, links: 4, 'header-footer': 5, arrange: 1, captions: 1, changes: 3, 'dark-mode': 1, immersive: 2, show: 3 };
const large = (id, icon, extra = {}) => ({ id, icon, size: 'large', ...extra });
const small = (id, icon, extra = {}) => ({ id, icon, size: 'small', ...extra });
const toggle = (id, icon, stateKey, extra = {}) => ({ id, icon, stateKey, kind: 'toggle', size: 'small', iconOnly: true, ...extra });
const align = (id, icon, value) => toggle(id, icon, 'align', { pressedWhen: value });
const style = (id, label, styleName) => ({ id, label, kind: 'toggle', stateKey: 'styleName', pressedWhen: styleName, size: 'small' });

const word = {
  app: 'word',
  forms,
  presets,
  // Quick Access: next to the tabs.
  quick: [{ id: 'edit.undo', icon: 'undo-2', iconOnly: true }, { id: 'edit.redo', icon: 'redo-2', iconOnly: true }],
  // Shorter labels than the engine's where the ribbon is narrow.
  labels: { 'edit.pasteText': 'Keep text only', 'edit.pasteMerge': 'Merge formatting', 'edit.formatPainter': 'Format painter', 'format.growFont': 'Grow', 'format.shrinkFont': 'Shrink',
    'format.clear': 'Clear formatting', 'para.bullets': 'Bullets', 'para.outdent': 'Outdent', 'para.indent': 'Indent', 'view.marks': 'Marks', 'edit.findNext': 'Next',
    'format.changeCase': 'Case', 'review.wordCount': 'Word count', 'review.spelling': 'Spelling', 'review.trackChanges': 'Track changes' },
  keywords: { 'insert.link': 'hyperlink url', 'insert.table': 'grid rows columns', 'review.wordCount': 'count words characters', 'layout.margins': 'page', 'view.darkMode': 'theme',
    'format.clear': 'remove formatting reset', 'insert.pageBreak': 'new page', 'edit.find': 'search', 'edit.replace': 'search substitute' },
  // Ids the palette does not list (the model reports them as hidden, reason "internal").
  hide: [],
  // Laid out like WordCraft's own ribbon (crates/ui-egui/src/ribbon/*.rs), which follows Word's: the same groups in the
  // same order, large buttons where it has them, small ones in stacks of up to three rows (Font and Paragraph: two
  // rows of icons). Commands the web version cannot show yet are left out instead of shown dead (web-support.js).
  tabs: [
    tab('home', 'Home', [
      group('clipboard', 'Clipboard', [
        { id: 'edit.paste', kind: 'split', icon: 'clipboard', size: 'large', items: [
          { id: 'edit.paste' }, { id: 'edit.pasteText' }, { id: 'edit.pasteMerge' }] },
        { kind: 'stack', rows: [[small('edit.cut', 'scissors')], [small('edit.copy', 'copy')], [small('edit.formatPainter', 'paintbrush')]] },
      ]),
      group('font', 'Font', [
        { kind: 'stack', rows: [
          [{ id: 'format.font', kind: 'select', param: 'name', stateKey: 'font', options: FONTS, width: 'lg', optionsFrom: 'fonts', placeholder: 'Font' },
            { id: 'format.size', kind: 'select', param: 'size', stateKey: 'size', options: SIZES, width: 'sm', numeric: true, placeholder: 'Size' },
            small('format.growFont', 'a-arrow-up', { iconOnly: true }), small('format.shrinkFont', 'a-arrow-down', { iconOnly: true }),
            { kind: 'menu', label: 'Change case', icon: 'case-sensitive', iconOnly: true, items: [
              { id: 'format.changeCase', params: { mode: 'sentence' }, label: 'Sentence case.' }, { id: 'format.changeCase', params: { mode: 'lower' }, label: 'lowercase' },
              { id: 'format.changeCase', params: { mode: 'upper' }, label: 'UPPERCASE' }, { id: 'format.changeCase', params: { mode: 'title' }, label: 'Capitalize Each Word' },
              { id: 'format.changeCase', params: { mode: 'toggle' }, label: 'tOGGLE cASE' }] },
            small('format.clear', 'remove-formatting', { iconOnly: true })],
          [toggle('format.bold', 'bold', 'bold'), toggle('format.italic', 'italic', 'italic'),
            { id: 'format.underline', kind: 'split', stateKey: 'underline', icon: 'underline', iconOnly: true, size: 'small', items: [
              { id: 'format.underline', params: { style: 'single' }, label: 'Single' }, { id: 'format.underline', params: { style: 'double' }, label: 'Double' },
              { id: 'format.underline', params: { style: 'dotted' }, label: 'Dotted' }, { id: 'format.underline', params: { style: 'dash' }, label: 'Dashed' },
              { id: 'format.underline', params: { style: 'wave' }, label: 'Wavy' }] },
            toggle('format.strikethrough', 'strikethrough', 'strike'), toggle('format.subscript', 'subscript', 'subscript'), toggle('format.superscript', 'superscript', 'superscript'),
            { id: 'format.highlight', kind: 'split', icon: 'highlighter', iconOnly: true, size: 'small', items: [
              { id: 'format.highlight', params: { color: 'yellow' }, label: 'Yellow' }, { id: 'format.highlight', params: { color: 'brightGreen' }, label: 'Bright green' },
              { id: 'format.highlight', params: { color: 'turquoise' }, label: 'Turquoise' }, { id: 'format.highlight', params: { color: 'pink' }, label: 'Pink' },
              { id: 'format.highlight', params: { color: 'none' }, label: 'No color' }] },
            { id: 'format.color', kind: 'color', param: 'color', stateKey: 'color', icon: 'baseline', colors: TEXT_COLORS, label: 'Font color', autoLabel: 'Automatic' }],
        ] },
      ]),
      group('paragraph', 'Paragraph', [
        { kind: 'stack', rows: [
          [{ id: 'para.bullets', kind: 'toggle', stateKey: 'bullets', icon: 'list', iconOnly: true, size: 'small' },
            { id: 'para.numbering', kind: 'toggle', stateKey: 'numbered', icon: 'list-ordered', iconOnly: true, size: 'small' },
            { kind: 'menu', label: 'Multilevel list', icon: 'list-tree', iconOnly: true, items: [
              { id: 'para.multilevel', params: { kind: 'outline' }, label: '1. 1.1. 1.1.1.' }, { id: 'para.multilevel', params: { kind: 'legal' }, label: 'I. A. 1. a.' }] },
            small('para.outdent', 'indent-decrease', { iconOnly: true }), small('para.indent', 'indent-increase', { iconOnly: true }),
            small('view.marks', 'pilcrow', { iconOnly: true })],
          [align('para.alignLeft', 'align-left', 'left'), align('para.alignCenter', 'align-center', 'center'), align('para.alignRight', 'align-right', 'right'),
            align('para.justify', 'align-justify', 'justify'),
            { kind: 'menu', label: 'Line and paragraph spacing', icon: 'list-collapse', iconOnly: true, items: [
              ...[1, 1.15, 1.5, 2, 2.5, 3].map(value => ({ id: 'para.lineSpacing', params: { value }, label: String(value) })), 'separator',
              { id: 'para.spacing', params: { before: 12 }, label: 'Add space before paragraph' }, { id: 'para.spacing', params: { after: 0 }, label: 'Remove space after paragraph' }] },
            { id: 'para.shading', kind: 'color', param: 'color', icon: 'paint-bucket', colors: TEXT_COLORS, label: 'Shading', autoLabel: 'No color', autoValue: null },
            { kind: 'menu', label: 'Borders', icon: 'square-dashed', iconOnly: true, items: [
              ...[['bottom', 'Bottom border'], ['top', 'Top border'], ['left', 'Left border'], ['right', 'Right border'], ['none', 'No border'], ['all', 'All borders'], ['outside', 'Outside borders']]
                .map(([kind, label]) => ({ id: 'para.borders', params: { kind }, label })), 'separator', { id: 'insert.horizontalLine', label: 'Horizontal line' }] }],
        ] },
      ]),
      group('styles', 'Styles', [
        { id: 'para.style', kind: 'gallery', param: 'style', stateKey: 'styleName', optionsFrom: 'styles', options: STYLES,
          tiles: ['Normal', 'Heading 1', 'Heading 2', 'Title'] },
      ]),
      group('editing', 'Editing', [
        { kind: 'stack', rows: [
          [{ kind: 'menu', label: 'Find', icon: 'search', items: [{ id: 'edit.find', label: 'Find' }, { id: 'edit.goto', label: 'Go to…' }] }],
          [small('edit.replace', 'replace')],
          [{ kind: 'menu', label: 'Select', icon: 'square-dashed', items: [{ id: 'select.all', label: 'Select all' }, { id: 'select.paragraph', label: 'Select paragraph' }, { id: 'select.sentence', label: 'Select sentence' }] }]] },
      ]),
      group('editor', 'Editor', [large('review.spelling', 'spell-check', { label: 'Editor' })]),
    // Word: the Styles gallery shrinks and the Clipboard loses its labels first, then Editing, Styles and Paragraph
    // fold; Font stays open longest.
    ], ['styles:1', 'clipboard:1', 'font:1', 'editing:2', 'styles:2', 'editor:2', 'paragraph:2', 'font:2']),
    tab('insert', 'Insert', [
      group('pages', 'Pages', [{ kind: 'stack', rows: [[small('insert.coverPage', 'book', { label: 'Cover page' })], [small('insert.blankPage', 'file-plus', { label: 'Blank page' })], [small('insert.pageBreak', 'file-minus', { label: 'Page break' })]] }]),
      group('tables', 'Tables', [{ id: 'insert.table', kind: 'tablegrid', icon: 'table', size: 'large' }]),
      group('illustrations', 'Illustrations', [large('insert.picture', 'image', { label: 'Pictures' }),
        { kind: 'menu', label: 'Shapes', icon: 'shapes', size: 'large', items: ['rectangle', 'roundedRectangle', 'ellipse', 'triangle', 'diamond', 'line', 'arrow', 'star', 'heart']
          .map(kind => ({ id: 'insert.shape', params: { kind }, label: kind.replace(/([A-Z])/gu, ' $1').replace(/^./u, char => char.toUpperCase()).replace(/ (\w)/gu, (_, c) => ` ${c.toLowerCase()}`) })) },
        { kind: 'stack', rows: [[{ kind: 'menu', label: 'SmartArt', icon: 'network', items: ['basicList', 'process', 'cycle', 'hierarchy', 'pyramid'].map(layout => ({ id: 'insert.smartArt', params: { layout }, label: layout.replace(/([A-Z])/gu, ' $1').replace(/^./u, c => c.toUpperCase()) })) }],
          [{ kind: 'menu', label: 'Chart', icon: 'chart-column', items: [['column', 'Column'], ['bar', 'Bar'], ['line', 'Line'], ['pie', 'Pie'], ['area', 'Area']].map(([type, label]) => ({ id: 'insert.chart', params: { type }, label })) }]] }]),
      group('links', 'Links', [{ kind: 'stack', rows: [[small('insert.link', 'link', { label: 'Link' })], [small('insert.bookmark', 'bookmark', { label: 'Bookmark' })], [small('insert.crossReference', 'arrow-left-right', { label: 'Cross-reference' })]] }]),
      group('comments', 'Comments', [large('review.newComment', 'message-square-plus', { label: 'Comment' })]),
      group('header-footer', 'Header & Footer', [
        { kind: 'menu', label: 'Header', icon: 'panel-top', size: 'large', items: [
          { id: 'insert.header', params: { preset: 'blank' }, label: 'Blank' }, { id: 'insert.header', params: { preset: 'blankThree' }, label: 'Blank (three columns)' },
          { id: 'insert.header', params: { preset: 'title' }, label: 'Title' }, 'separator', { id: 'insert.editHeader', label: 'Edit header' }, { id: 'insert.removeHeader', label: 'Remove header' }] },
        { kind: 'menu', label: 'Footer', icon: 'panel-bottom', size: 'large', items: [
          { id: 'insert.footer', params: { preset: 'blank' }, label: 'Blank' }, { id: 'insert.footer', params: { preset: 'blankThree' }, label: 'Blank (three columns)' },
          { id: 'insert.footer', params: { preset: 'pageNumber' }, label: 'Page number' }, 'separator', { id: 'insert.editFooter', label: 'Edit footer' }, { id: 'insert.removeFooter', label: 'Remove footer' }] },
        { kind: 'menu', label: 'Page number', icon: 'hash', size: 'large', items: [
          { id: 'insert.pageNumber', params: { position: 'top', align: 'right' }, label: 'Top of page, right' }, { id: 'insert.pageNumber', params: { position: 'bottom', align: 'center' }, label: 'Bottom of page, center' },
          { id: 'insert.pageNumber', params: { position: 'bottom', align: 'right' }, label: 'Bottom of page, right' }, { id: 'insert.pageNumber', params: { position: 'current' }, label: 'Current position' }] }]),
      group('text', 'Text', [large('insert.textBox', 'text-box', { label: 'Text box' }),
        { kind: 'stack', rows: [[small('insert.dropCap', 'type', { label: 'Drop cap' })], [small('insert.dateTime', 'timer', { label: 'Date & time' })]] }]),
      group('symbols', 'Symbols', [large('insert.equation', 'sigma', { label: 'Equation' }), large('insert.symbol', 'omega', { label: 'Symbol' })]),
    ]),
    tab('layout', 'Layout', [
      group('page-setup', 'Page Setup', [
        { kind: 'menu', label: 'Margins', icon: 'square-dashed', size: 'large', items: [
          ...['normal', 'narrow', 'moderate', 'wide', 'mirrored'].map(preset => ({ id: 'layout.margins', params: { preset }, label: preset[0].toUpperCase() + preset.slice(1) }))] },
        { kind: 'menu', label: 'Orientation', icon: 'rectangle-vertical', size: 'large', items: [
          { id: 'layout.orientation', params: { value: 'portrait' }, label: 'Portrait' }, { id: 'layout.orientation', params: { value: 'landscape' }, label: 'Landscape' }] },
        { kind: 'menu', label: 'Size', icon: 'file', size: 'large', items: ['Letter', 'Legal', 'A3', 'A4', 'A5'].map(name => ({ id: 'layout.size', params: { name }, label: name })) },
        { kind: 'menu', label: 'Columns', icon: 'columns-2', size: 'large', items: [
          ...[1, 2, 3].map(count => ({ id: 'layout.columns', params: { count }, label: ['One', 'Two', 'Three'][count - 1] })),
          { id: 'layout.columns', params: { count: 2, preset: 'left' }, label: 'Left' }, { id: 'layout.columns', params: { count: 2, preset: 'right' }, label: 'Right' }] },
        { kind: 'stack', rows: [
          [{ kind: 'menu', label: 'Breaks', icon: 'separator-horizontal', items: [
            { id: 'layout.break', params: { kind: 'page' }, label: 'Page' }, { id: 'layout.break', params: { kind: 'column' }, label: 'Column' }, { id: 'layout.break', params: { kind: 'textWrapping' }, label: 'Text wrapping' }, 'separator',
            { id: 'layout.break', params: { kind: 'nextPage' }, label: 'Section: next page' }, { id: 'layout.break', params: { kind: 'continuous' }, label: 'Section: continuous' },
            { id: 'layout.break', params: { kind: 'evenPage' }, label: 'Section: even page' }, { id: 'layout.break', params: { kind: 'oddPage' }, label: 'Section: odd page' }] }],
          [{ kind: 'menu', label: 'Line numbers', icon: 'list-ordered', items: [['none', 'None'], ['continuous', 'Continuous'], ['restartPage', 'Restart each page'], ['restartSection', 'Restart each section']]
            .map(([value, label]) => ({ id: 'layout.lineNumbers', params: { value }, label })) }],
          [{ kind: 'menu', label: 'Hyphenation', icon: 'minus', items: [{ id: 'layout.hyphenation', params: { value: false }, label: 'None' }, { id: 'layout.hyphenation', params: { value: true }, label: 'Automatic' }] }]] },
      ]),
      group('paragraph', 'Paragraph', [{ kind: 'stack', rows: [
        [{ id: 'para.indents', kind: 'button', icon: 'indent-increase', size: 'small', label: 'Indent…' }],
        [{ id: 'para.spacing', kind: 'button', icon: 'list-collapse', size: 'small', label: 'Spacing…' }]] }]),
      group('arrange', 'Arrange', [
        { kind: 'menu', label: 'Wrap text', icon: 'wrap-text', size: 'large', items: [['inline', 'In line with text'], ['square', 'Square'], ['tight', 'Tight'], ['topAndBottom', 'Top and bottom'], ['behindText', 'Behind text'], ['inFrontOfText', 'In front of text']]
          .map(([wrap, label]) => ({ id: 'arrange.wrap', params: { wrap }, label })) },
        { kind: 'stack', rows: [[small('arrange.bringForward', 'bring-forward', { label: 'Bring forward' })], [small('arrange.sendBackward', 'send-backward', { label: 'Send backward' })]] }]),
    ]),
    tab('references', 'References', [
      group('toc', 'Table of Contents', [large('references.toc', 'list', { label: 'Table of contents' }),
        { kind: 'stack', rows: [[{ kind: 'menu', label: 'Add text', icon: 'type', items: [0, 1, 2, 3].map(level => ({ id: 'references.addText', params: { level }, label: level ? `Level ${level}` : 'Do not show in table' })) }],
          [small('references.updateToc', 'refresh-cw', { label: 'Update table' })]] }]),
      group('footnotes', 'Footnotes', [large('references.footnote', 'superscript', { label: 'Insert footnote' }),
        { kind: 'stack', rows: [[small('references.endnote', 'file-text', { label: 'Insert endnote' })], [small('references.nextFootnote', 'chevron-down', { label: 'Next footnote' })], [small('references.notes', 'eye', { label: 'Show notes' })]] }]),
      group('captions', 'Captions', [large('references.caption', 'captions', { label: 'Insert caption' }),
        { kind: 'stack', rows: [[small('references.tableOfFigures', 'list', { label: 'Table of figures' })], [small('references.updateFigures', 'refresh-cw', { label: 'Update table' })], [small('insert.crossReference', 'arrow-left-right', { label: 'Cross-reference' })]] }]),
    ]),
    tab('review', 'Review', [
      group('proofing', 'Proofing', [large('review.spelling', 'spell-check', { label: 'Spelling & grammar' }), { kind: 'stack', rows: [[small('review.wordCount', 'calculator', { label: 'Word count' })]] }]),
      group('comments', 'Comments', [large('review.newComment', 'message-square-plus', { label: 'New comment' }),
        { kind: 'stack', rows: [[small('review.deleteComment', 'trash-2', { label: 'Delete' })], [small('review.previousComment', 'chevron-up', { label: 'Previous' })], [small('review.nextComment', 'chevron-down', { label: 'Next' })]] },
        large('view.commentsPane', 'messages-square', { label: 'Show comments' })]),
      group('tracking', 'Tracking', [{ id: 'review.trackChanges', kind: 'toggle', stateKey: 'trackChanges', icon: 'pencil', size: 'large', label: 'Track changes' },
        { kind: 'stack', rows: [[small('review.showMarkup', 'eye', { label: 'Show markup' })], [small('review.changes', 'panel-right', { label: 'Reviewing pane' })]] }]),
      group('changes', 'Changes', [
        { id: 'review.accept', icon: 'check', size: 'large', kind: 'split', items: [{ id: 'review.accept', params: { next: true }, label: 'Accept and move to next' }, { id: 'review.acceptAll', label: 'Accept all changes' }] },
        { id: 'review.reject', icon: 'x', size: 'large', kind: 'split', items: [{ id: 'review.reject', params: { next: true }, label: 'Reject and move to next' }, { id: 'review.rejectAll', label: 'Reject all changes' }] },
        { kind: 'stack', rows: [[small('review.previousChange', 'chevron-up', { label: 'Previous' })], [small('review.nextChange', 'chevron-down', { label: 'Next' })]] }]),
    ]),
    tab('view', 'View', [
      group('views', 'Views', [
        { id: 'view.readMode', kind: 'toggle', stateKey: 'view', pressedWhen: 'read', icon: 'book-open', size: 'large', label: 'Read mode' },
        { id: 'view.printLayout', kind: 'toggle', stateKey: 'view', pressedWhen: 'print', icon: 'file', size: 'large', label: 'Print layout' },
        { id: 'view.webLayout', kind: 'toggle', stateKey: 'view', pressedWhen: 'web', icon: 'globe', size: 'large', label: 'Web layout' },
        { kind: 'stack', rows: [[{ id: 'view.outline', kind: 'toggle', stateKey: 'view', pressedWhen: 'outline', icon: 'list-tree', size: 'small', label: 'Outline' }],
          [{ id: 'view.draft', kind: 'toggle', stateKey: 'view', pressedWhen: 'draft', icon: 'file-text', size: 'small', label: 'Draft' }]] }]),
      group('immersive', 'Immersive', [large('view.focus', 'focus', { label: 'Focus' })]),
      group('show', 'Show', [{ kind: 'stack', rows: [[{ id: 'view.navigationPane', kind: 'toggle', stateKey: 'navigationPane', icon: 'panel-left', size: 'small', label: 'Navigation pane' }],
        [{ id: 'view.marks', kind: 'toggle', stateKey: 'marks', icon: 'pilcrow', size: 'small', label: 'Formatting marks' }]] }]),
      group('zoom', 'Zoom', [large('view.zoom100', 'percent', { label: '100%' }),
        { kind: 'stack', rows: [[small('view.zoomIn', 'zoom-in', { label: 'Zoom in' })], [small('view.zoomOut', 'zoom-out', { label: 'Zoom out' })]] },
        { kind: 'stack', rows: [[small('view.onePage', 'file', { label: 'One page' })], [small('view.multiplePages', 'files', { label: 'Multiple pages' })], [small('view.pageWidth', 'move-horizontal', { label: 'Page width' })]] }]),
      group('dark-mode', 'Dark Mode', [large('view.darkMode', 'moon', { label: 'Switch modes' })]),
    ]),
  ],
};

export default word;
