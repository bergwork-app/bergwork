/**
 * The Slides (DeckCraft) ribbon: six tabs, the everyday commands; everything else stays in the palette (Ctrl+K).
 * First curation, written against slides-commands.json; item kinds as in word.js. State keys (`stateKey`) are the ones
 * Word's format.state uses; DeckCraft's own state call decides in M4.
 */
import { group, large, opt, presetMenu, small, stack, tab, title, toggle } from './helpers.js';

const FONTS = ['Source Sans 3', 'Source Serif 4', 'Inter', 'JetBrains Mono', 'Calibri', 'Arial', 'Georgia', 'Times New Roman'];
const COLORS = ['000000', '404040', '7F7F7F', 'C00000', 'ED7D31', 'FFC000', '00B050', '00B0F0', '0070C0', '7030A0'];
const LAYOUTS = [['title', 'Title slide'], ['titleAndContent', 'Title and content'], ['sectionHeader', 'Section header'], ['twoContent', 'Two content'],
  ['comparison', 'Comparison'], ['titleOnly', 'Title only'], ['blank', 'Blank'], ['contentWithCaption', 'Content with caption'], ['pictureWithCaption', 'Picture with caption']];
const SHAPES = ['rect', 'roundRect', 'ellipse', 'triangle', 'rightArrow', 'star5'];

const field = (name, label, type = 'text', extra = {}) => ({ name, label, type, required: true, ...extra });
const find = [field('text', 'Find what'), { name: 'matchCase', label: 'Match case', type: 'bool' }, { name: 'wholeWords', label: 'Whole words only', type: 'bool' }];

const forms = {
  'insert.table': { title: 'Insert table', submit: 'Insert', fields: [field('rows', 'Rows', 'number', { default: 3, min: 1, max: 100 }), field('cols', 'Columns', 'number', { default: 3, min: 1, max: 63 })] },
  'insert.hyperlink': { title: 'Insert link', submit: 'Insert', fields: [{ name: 'url', label: 'Address', type: 'text', placeholder: 'https://example.com' }, { name: 'text', label: 'Text to show', type: 'text' }] },
  'insert.symbol': { title: 'Insert symbol', submit: 'Insert', fields: [field('text', 'Character', 'text', { placeholder: '©' })] },
  'comment.add': { title: 'New comment', submit: 'Comment', fields: [field('text', 'Comment')] },
  'text.find': { title: 'Find', submit: 'Find', fields: find },
  'text.replace': { title: 'Replace', submit: 'Replace all', fields: [field('text', 'Find what'), field('with', 'Replace with'), ...find.slice(1)] },
  'format.size': { title: 'Font size', submit: 'Apply', fields: [field('size', 'Size', 'number', { default: 18, min: 1, max: 1000, unit: 'pt' })] },
  'format.font': { title: 'Font', submit: 'Apply', fields: [field('family', 'Font family', 'select', { default: FONTS[0], options: FONTS.map(value => opt(value)) })] },
  'format.color': { title: 'Font color', submit: 'Apply', fields: [field('color', 'Color (#RRGGBB)', 'text', { default: '#000000' })] },
  'slide.layout': { title: 'Layout', submit: 'Apply', fields: [field('layout', 'Layout', 'select', { default: 'titleAndContent', options: LAYOUTS.map(([value, label]) => opt(value, label)) })] },
  'shape.insert': { title: 'Insert shape', submit: 'Insert', fields: [field('preset', 'Shape', 'select', { default: 'rect', options: SHAPES.map(value => opt(value, title(value))) }),
    { name: 'text', label: 'Text', type: 'text' }] },
  'design.theme': { title: 'Theme', submit: 'Apply', fields: [field('name', 'Theme name')] },
  'design.variant': { title: 'Variant', submit: 'Apply', fields: [field('index', 'Variant (0-3)', 'number', { default: 0, min: 0, max: 3 })] },
  'slide.notes': { title: 'Speaker notes', submit: 'Save', fields: [field('text', 'Notes')] },
  'slide.fromOutline': { title: 'Slides from outline', submit: 'Insert', fields: [field('text', 'Outline (one slide per heading)'), { name: 'markdown', label: 'Markdown headings and lists', type: 'bool' }] },
  'insert.smartArt': { title: 'SmartArt', submit: 'Insert', fields: [field('kind', 'Kind', 'select', { default: 'process', options: ['list', 'process', 'cycle', 'hierarchy', 'pyramid', 'matrix'].map(value => opt(value, title(value))) })] },
  'design.slideSize': { title: 'Slide size', submit: 'Apply', fields: [field('preset', 'Size', 'select', { default: 'widescreen', options: [opt('widescreen', 'Widescreen (16:9)'), opt('standard', 'Standard (4:3)')] })] },
  'guide.add': { title: 'Add guide', submit: 'Add', fields: [field('vertical', 'Direction', 'select', { default: 'false', options: [opt('false', 'Horizontal'), opt('true', 'Vertical')] })] },
  'transition.set': { title: 'Transition', submit: 'Apply', fields: [field('kind', 'Effect', 'select', { default: 'fade', options: ['none', 'morph', 'fade', 'push', 'wipe', 'split', 'reveal', 'cut'].map(value => opt(value, title(value))) })] },
};

const slides = {
  app: 'slides',
  forms,
  presets: [
    ...LAYOUTS.map(([layout, label]) => ({ id: 'slide.new', params: { layout }, label: `New slide: ${label}` })),
    ...['fade', 'push', 'wipe', 'morph', 'none'].map(kind => ({ id: 'transition.set', params: { kind }, label: `Transition: ${title(kind)}` })),
    { id: 'design.slideSize', params: { preset: 'widescreen' }, label: 'Slide size: Widescreen' }, { id: 'design.slideSize', params: { preset: 'standard' }, label: 'Slide size: Standard' },
  ],
  quick: [{ id: 'edit.undo', icon: 'undo-2', iconOnly: true }, { id: 'edit.redo', icon: 'redo-2', iconOnly: true }],
  labels: { 'format.painter': 'Format painter', 'format.grow': 'Grow', 'format.shrink': 'Shrink', 'show.fromStart': 'From start', 'show.fromCurrent': 'From current slide' },
  keywords: { 'insert.hyperlink': 'hyperlink url', 'show.fromStart': 'present play', 'slide.new': 'add slide' },
  hide: [],
  tabs: [
    tab('home', 'Home', [
      group('clipboard', 'Clipboard', [
        { id: 'edit.paste', kind: 'split', icon: 'clipboard', size: 'large', items: [{ id: 'edit.paste' }, { id: 'edit.pasteText' }] },
        stack([small('edit.cut', 'scissors')], [small('edit.copy', 'copy')], [small('format.painter', 'highlighter')]),
      ]),
      group('slides', 'Slides', [
        { id: 'slide.new', kind: 'split', icon: 'file-plus', size: 'large', items: LAYOUTS.map(([layout, label]) => ({ id: 'slide.new', params: { layout }, label })) },
        stack([small('slide.reset', 'rotate-ccw', { label: 'Reset' })], [small('slide.duplicate', 'copy', { label: 'Duplicate' })], [small('slide.delete', 'trash-2', { label: 'Delete' })]),
      ]),
      group('font', 'Font', [stack(
        [{ id: 'format.font', kind: 'select', param: 'family', stateKey: 'font', options: FONTS, width: 'lg', placeholder: 'Font' },
          { id: 'format.size', kind: 'select', param: 'size', stateKey: 'size', options: [], width: 'sm', numeric: true, placeholder: 'Size' },
          small('format.grow', 'plus', { iconOnly: true }), small('format.shrink', 'minus', { iconOnly: true })],
        [toggle('format.bold', 'bold', 'bold'), toggle('format.italic', 'italic', 'italic'), toggle('format.underline', 'underline', 'underline'),
          toggle('format.strikethrough', 'strikethrough', 'strike'),
          { id: 'format.color', kind: 'color', param: 'color', stateKey: 'color', icon: 'palette', colors: COLORS, prefix: '#', autoLabel: null, label: 'Font color' }],
      )]),
      group('paragraph', 'Paragraph', [stack(
        [small('format.bullets', 'list', { iconOnly: true }), small('format.numbering', 'list-ordered', { iconOnly: true }),
          small('format.outdent', 'indent-decrease', { iconOnly: true }), small('format.indent', 'indent-increase', { iconOnly: true }),
          { kind: 'menu', label: 'Line spacing', icon: 'wrap-text', items: [1, 1.5, 2].map(lines => ({ id: 'format.lineSpacing', params: { lines }, label: String(lines) })) }],
        [toggle('format.alignLeft', 'align-left', 'align', { pressedWhen: 'left' }), toggle('format.alignCenter', 'align-center', 'align', { pressedWhen: 'center' }),
          toggle('format.alignRight', 'align-right', 'align', { pressedWhen: 'right' }), toggle('format.justify', 'align-justify', 'align', { pressedWhen: 'justify' })],
      )]),
      group('arrange', 'Arrange', [
        large('arrange.group', 'combine', { label: 'Group' }),
        stack([small('arrange.bringForward', 'bring-forward', { label: 'Forward' })], [small('arrange.sendBackward', 'send-backward', { label: 'Backward' })], [small('arrange.ungroup', 'unlink', { label: 'Ungroup' })]),
      ]),
      group('editing', 'Editing', [stack([small('text.find', 'search')], [small('text.replace', 'refresh-cw')], [small('edit.selectAll', 'square-dashed')])]),
    ]),
    tab('insert', 'Insert', [
      group('slides', 'Slides', [large('slide.new', 'file-plus', { label: 'New slide' }), large('slide.fromOutline', 'list', { label: 'From outline' })]),
      group('tables', 'Tables', [large('insert.table', 'table')]),
      group('images', 'Images', [large('insert.picture', 'image', { label: 'Picture' }), large('insert.photoAlbum', 'files', { label: 'Photo album' })]),
      group('illustrations', 'Illustrations', [
        presetMenu('Shapes', 'shapes', 'shape.insert', 'preset', SHAPES.map(value => [value, title(value)]), { items: SHAPES.map(value => ({ id: 'shape.insert', params: { preset: value, rect: [100, 100, 200, 120] }, label: title(value) })) }),
        large('insert.chart', 'chart-line'),
        presetMenu('SmartArt', 'boxes', 'insert.smartArt', 'kind', ['list', 'process', 'cycle', 'hierarchy', 'pyramid', 'matrix'].map(value => [value, title(value)])),
      ]),
      group('links', 'Links', [large('insert.hyperlink', 'link', { label: 'Link' })]),
      group('comments', 'Comments', [large('comment.add', 'message-square', { label: 'Comment' })]),
      group('text', 'Text', [large('insert.textBox', 'text-box'), stack([small('insert.wordArt', 'type', { label: 'WordArt' })], [small('insert.slideNumber', 'list-ordered', { label: 'Slide number' })], [small('insert.dateTime', 'timer', { label: 'Date & time' })])]),
      group('media', 'Media', [large('insert.video', 'play', { label: 'Video' }), large('insert.audio', 'play', { label: 'Audio' })]),
      group('symbols', 'Symbols', [large('insert.symbol', 'quote', { label: 'Symbol' })]),
    ]),
    tab('design', 'Design', [
      group('themes', 'Themes', [large('design.theme', 'palette', { label: 'Themes' })]),
      group('variants', 'Variants', [presetMenu('Variants', 'layers', 'design.variant', 'index', [[0, 'Variant 1'], [1, 'Variant 2'], [2, 'Variant 3'], [3, 'Variant 4']]),
        stack([small('design.colors', 'palette', { label: 'Colors' })], [small('design.fonts', 'type', { label: 'Fonts' })])]),
      group('customize', 'Customize', [presetMenu('Slide size', 'maximize', 'design.slideSize', 'preset', [['widescreen', 'Widescreen (16:9)'], ['standard', 'Standard (4:3)']]),
        large('design.background', 'image', { label: 'Background' }), large('design.hideBackgroundGraphics', 'eye-off', { label: 'Hide graphics' })]),
    ]),
    tab('transitions', 'Transitions', [
      group('transition', 'Transition to This Slide', [presetMenu('Transition', 'shuffle', 'transition.set', 'kind', ['none', 'morph', 'fade', 'push', 'wipe', 'split', 'reveal', 'cut'].map(value => [value, title(value)]))]),
      group('timing', 'Timing', [large('transition.timing', 'timer', { label: 'Timing' }), large('transition.applyAll', 'files', { label: 'Apply to all' })]),
    ]),
    tab('slideshow', 'Slide Show', [
      group('start', 'Start Slide Show', [large('show.fromStart', 'play', { label: 'From start' }), large('show.fromCurrent', 'play', { label: 'From current slide' })]),
      group('setup', 'Set Up', [large('show.setup', 'settings', { label: 'Set up' }), large('slide.hide', 'eye-off', { label: 'Hide slide' })]),
    ]),
    tab('view', 'View', [
      group('master', 'Master Views', [large('view.slideMaster', 'layers'), large('view.notesMaster', 'sticky-note'), large('view.handoutMaster', 'file-text')]),
      group('show', 'Show', [large('slide.notes', 'sticky-note', { label: 'Notes' }),
        presetMenu('Guides', 'guides', 'guide.add', 'vertical', [[false, 'Horizontal guide'], [true, 'Vertical guide']])]),
    ]),
  ],
};

export default slides;
