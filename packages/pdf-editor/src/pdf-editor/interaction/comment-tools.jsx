// Comment tools under Markup › Comment: text box / typewriter / callout, line, shapes (polyline, polygon,
// cloud) and stamps, with their settings and the options bar row.
//
// Text box and typewriter are native FreeText annotations: they go through the shell's ordinary annotation path
// (the worker writes FreeText with a standard appearance), marked like imported FreeText so every FreeText edit
// path applies. Line is the Arrow annotation without tips. Callout, shapes and stamps need keys the pinned worker
// cannot write (/CL, /Vertices, /BE, /Stamp appearances) and are written with pdf-lib in a snapshot transaction,
// like measurements (see measure-layer.jsx and engine/markup-annotations.js).

import { t as tr } from '../i18n.js';
import React, { useRef, useSyncExternalStore } from 'react';
import { product } from '../brand.js';
import { usePointDrawing } from './point-drawing.jsx';
import { Button, Checkbox, ColorWell, FONT_SIZE_PRESETS, Input, NumberField, Segmented, Select, ToolOptionsBar as UiToolOptionsBar,
  ToolOptionsGroup } from '../ui/index.js';

export const COMMENT_TOOL_IDS = Object.freeze(['textbox', 'line', 'markup-shape', 'stamp']);
export const COMMENT_TOOL_SET = new Set(COMMENT_TOOL_IDS);
export const COMMENT_TOOLBAR_TOOLS = Object.freeze([
  { id: 'textbox', get label() { return tr("Text box"); }, icon: 'text-box' },
  { id: 'line', get label() { return tr("Line"); }, icon: 'minus' },
  { id: 'markup-shape', get label() { return tr("Shape"); }, icon: 'cloud' },
  { id: 'stamp', get label() { return tr("Stamp"); }, icon: 'stamp' },
]);

export const TEXTBOX_STYLES = Object.freeze([
  { id: 'box', get label() { return tr("Box"); } },
  { id: 'typewriter', get label() { return tr("Typewriter"); } },
  { id: 'callout', get label() { return tr("Callout"); } },
]);
export const SHAPE_KINDS = Object.freeze([
  { id: 'polyline', get label() { return tr("Polyline"); } },
  { id: 'polygon', get label() { return tr("Polygon"); } },
  { id: 'cloud', get label() { return tr("Cloud"); } },
]);
export const STAMP_PRESETS = Object.freeze([
  { id: 'approved', get label() { return tr("Approved"); }, text: 'APPROVED', color: '#2b8a3e' },
  { id: 'draft', get label() { return tr("Draft"); }, text: 'DRAFT', color: '#1c7ed6' },
  { id: 'confidential', get label() { return tr("Confidential"); }, text: 'CONFIDENTIAL', color: '#c92a2a' },
  { id: 'reviewed', get label() { return tr("Reviewed"); }, text: 'REVIEWED', color: '#5f3dc4' },
  { id: 'rejected', get label() { return tr("Rejected"); }, text: 'REJECTED', color: '#c92a2a' },
]);

const DEFAULTS = Object.freeze({
  textboxStyle: 'box',
  fontSize: 12,
  textColor: '#111111',
  borderColor: '#e03131',
  shapeKind: 'polygon',
  shapeColor: '#e03131',
  shapeWidth: 1.5,
  stamp: 'approved',
  stampWithDate: true,
  stampWithName: true,
  stampImage: null, // { dataUrl, width, height, name }
  author: '',
});

function load() {
  try {
    const stored = JSON.parse(globalThis.localStorage?.getItem(product().settings.commentTools) || 'null');
    // A custom stamp image is kept for the session only (it can be large).
    return { ...DEFAULTS, ...(stored && typeof stored === 'object' ? stored : {}), stampImage: null };
  } catch {
    return { ...DEFAULTS };
  }
}

let state = load();
const listeners = new Set();
export const commentToolStore = {
  get: () => state,
  set(patch) {
    state = { ...state, ...patch };
    try {
      const { stampImage, ...persisted } = state;
      globalThis.localStorage?.setItem(product().settings.commentTools, JSON.stringify(persisted));
    } catch { /* private mode */ }
    for (const listener of [...listeners]) listener();
  },
  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
export const useCommentToolSettings = () => useSyncExternalStore(commentToolStore.subscribe, commentToolStore.get, commentToolStore.get);

/** The FreeText annotation a click with Text box places (shell `onAppendAnnotation` shape). */
export function textboxAnnotationAt(pos, settings = commentToolStore.get()) {
  const typewriter = settings.textboxStyle === 'typewriter';
  const fontSize = Math.max(4, Number(settings.fontSize) || 12);
  return {
    type: 'text',
    // Annotation-backed text: the shell's FreeText paths own it (see the module comment).
    imported: true,
    sourceSubtype: 'freetext',
    createdFreeText: typewriter ? 'typewriter' : 'box',
    x: pos.x,
    y: pos.y,
    // Both grow with what is typed until their frame is resized (as Insert › Text does).
    w: 24,
    autoWidth: true,
    h: fontSize * 1.4 + (typewriter ? 0 : 8),
    text: '',
    fontSize,
    fontKey: 'helvetica',
    fontWeight: '400',
    fontStyle: 'normal',
    color: settings.textColor,
    backgroundColor: typewriter ? 'transparent' : '#ffffff',
    borderColor: typewriter ? 'transparent' : settings.borderColor,
    borderWidth: typewriter ? 0 : 1,
    title: settings.author || '',
    opacity: 1,
  };
}


/** Read an image file for an own stamp: PNG or JPEG as a data URL with its pixel size. */
export function readStampImage(file) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\/(png|jpe?g)$/u.test(file.type)) {
      reject(new Error('Choose a PNG or JPEG image for the stamp.'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const image = new Image();
      image.onload = () => resolve({ dataUrl: reader.result, width: image.naturalWidth, height: image.naturalHeight, name: file.name });
      image.onerror = () => reject(new Error('The image could not be read.'));
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

/** Options row of the comment tools. */
export function CommentOptionsBar({ tool, onClose }) {
  const settings = useCommentToolSettings();
  const fileRef = useRef(null);
  const drawing = usePointDrawing();
  const onChooseStampImage = () => fileRef.current?.click();
  const set = patch => commentToolStore.set(patch);
  const active = COMMENT_TOOLBAR_TOOLS.find(item => item.id === tool);
  // Every comment tool's bar is built on the block (PDF-F18), in the order of all tool bars: kind → paint (colours, then
  // width or size) → more (options, author) → ✕. How to draw a shape shows at the pointer while drawing.
  const author = <Input label={tr("Author")} title={tr("Author")} placeholder={tr("Your name")} value={settings.author} className="oo-pdf-bar-name"
    onChange={event => set({ author: event.target.value })} />;
  const bar = (groups, after = null) => <>
    <UiToolOptionsBar label={tr("{v1} options", { v1: active?.label || tr("Comment") })} closeLabel={tr("Close {v1} tool", { v1: active?.label || 'comment' })}
      onClose={() => onClose?.()} {...drawing?.confirm} className={`oo-pdf-contextbar tool-${tool} oo-pdf-comment-options`}>
      {groups}
    </UiToolOptionsBar>
    {after}
  </>;
  if (tool === 'markup-shape') return bar(drawing ? [drawing.group] : [
    <ToolOptionsGroup key="kind" label={tr("Kind")}>
      <Segmented label={tr("Shape")} value={settings.shapeKind} options={SHAPE_KINDS.map(kind => ({ value: kind.id, label: kind.label }))}
        onChange={shapeKind => set({ shapeKind })} />
    </ToolOptionsGroup>,
    <ToolOptionsGroup key="paint" label={tr("Paint")}>
      <ColorWell label={tr("Color")} value={settings.shapeColor} onChange={shapeColor => set({ shapeColor })} />
      <NumberField label={tr("Width")} labelPosition="hidden" width="sm" unit="pt" min={0.25} max={12} step={0.25}
        value={settings.shapeWidth} onCommit={shapeWidth => set({ shapeWidth })} />
    </ToolOptionsGroup>,
    <ToolOptionsGroup key="more" label={tr("Details")}>{author}</ToolOptionsGroup>,
  ]);
  if (tool === 'textbox') return bar([
    <ToolOptionsGroup key="kind" label={tr("Kind")}>
      <Segmented label={tr("Text box style")} value={settings.textboxStyle} options={TEXTBOX_STYLES.map(style => ({ value: style.id, label: style.label }))}
        onChange={textboxStyle => set({ textboxStyle })} />
    </ToolOptionsGroup>,
    <ToolOptionsGroup key="paint" label={tr("Paint")}>
      <ColorWell label={tr("Text color")} value={settings.textColor} onChange={textColor => set({ textColor })} />
      {settings.textboxStyle !== 'typewriter' && <ColorWell label={tr("Border color")} value={settings.borderColor} onChange={borderColor => set({ borderColor })} />}
      <NumberField label={tr("Size")} labelPosition="hidden" width="sm" unit="pt" min={4} max={144} step={1} presets={FONT_SIZE_PRESETS}
        value={settings.fontSize} onCommit={fontSize => set({ fontSize })} />
    </ToolOptionsGroup>,
    <ToolOptionsGroup key="more" label={tr("Details")}>{author}</ToolOptionsGroup>,
  ]);
  // Stamp: the kind is the preset or an own image (chosen through the hidden file field, outside the bar).
  const stampValue = settings.stampImage && settings.stamp === 'image' ? 'image' : settings.stamp;
  return bar([
    <ToolOptionsGroup key="kind" label={tr("Kind")}>
      <Select label={tr("Stamp")} labelPosition="hidden" width="md" value={stampValue}
        options={[...STAMP_PRESETS.map(preset => ({ value: preset.id, label: preset.label })),
          { value: 'image', label: settings.stampImage ? tr("Image: {v1}", { v1: settings.stampImage.name || tr("own image") }) : tr("Own image…") }]}
        onChange={value => (value === 'image' && !settings.stampImage ? onChooseStampImage() : set({ stamp: value }))} />
      {settings.stamp === 'image' && <Button variant="quiet" icon="image" onClick={onChooseStampImage}>{tr("Choose image")}</Button>}
    </ToolOptionsGroup>,
    <ToolOptionsGroup key="more" label={tr("Details")}>
      <Checkbox label={tr("Date")} checked={settings.stampWithDate} onChange={stampWithDate => set({ stampWithDate })} />
      <Checkbox label={tr("Name")} checked={settings.stampWithName} onChange={stampWithName => set({ stampWithName })} />
      {author}
    </ToolOptionsGroup>,
  ], <input ref={fileRef} className="sr-only" tabIndex={-1} type="file" accept="image/png,image/jpeg"
    onChange={event => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (file) void readStampImage(file).then(stampImage => set({ stampImage, stamp: 'image' })).catch(() => {});
    }} />);
}
