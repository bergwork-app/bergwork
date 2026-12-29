/**
 * Fernwork Image Workbench
 *
 * React island for the image editor. The surrounding site stays static
 * HTML/vanilla JS; this bundle owns the editor viewport, document tabs,
 * tool modes, action drawer, canvas pan/zoom and image version history.
 */

import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createRoot } from 'react-dom/client';
import { icon as kitIcon, ICONS as KIT_ICONS } from '../../../assets/kit/icons.js';
import { showToast } from '../../../assets/toast.js';
import { ooConfirm } from '../../../assets/dialog.js';
import {
  downloadBlob,
  downloadZip,
  formatFileSize,
  loadImage,
  uid,
} from '../../../assets/utils.js';
import { registerFilePasteTarget } from '../../../assets/file-paste.js';
import * as imgStore from '../../../tools/js/image-store.js';
import { appendVersion, restoreDocumentState, versionWithDocumentState } from './image-tools-state.js';
import { DEFAULT_RESIZE, RESIZE_MODES, resizedFileName, targetSize } from '../../../tools/js/image-resize-core.js';
import { uniqueFileName } from '../../../tools/js/converters/file-names.js';
import { normalizeHeicFile } from '../../../tools/js/converters/heic-decoder.js';
import { normalizeTiffFile } from '../../../tools/js/converters/tiff-decoder.js';
import {
  cropAspectRatio,
  cropDragRect,
  fittedCropRect,
  keepImageInView,
  sharpenImageData,
  transformElement,
  transformSize,
} from './image-tools-ops.js';
import { canPreserveOriginal, encodeForTarget, isLossyMime, savingsPercent, stripJpegMetadata, stripPngMetadata } from './image-tools-export.js';
import { readExifRows } from './image-tools-exif.js';
import {
  backgroundModel,
  bestModelIsHere,
  cancelBackgroundRemoval,
  formatMegabytes,
  hasLittleMemory,
  removeImageBackground,
} from './background-removal.js';

const MAX_VERSIONS = 30;
const BACKGROUND_REMOVED = { fast: 'background removed', best: 'background removed in best quality' };
const DEFAULT_ADJUSTMENTS = { brightness: 0, contrast: 0, saturation: 0, sharpen: 0, blur: 0 };
const ACCEPT_IMAGE = ['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif', '.svg', '.tiff', '.tif', '.heic', '.heif', '.hif', 'image/*'];
const LEGACY_ACTIONS = new Set(['compress', 'resize', 'bg-remove', 'exif', 'favicon', 'color-picker', 'ocr', 'crop']);
const IMAGE_LAYER_ID = '__base_image__';
const TEXT_FONTS = [
  { value: 'Impact, Haettenschweiler, Arial Black, sans-serif', label: 'Impact / meme' },
  { value: 'Arial Black, Arial, sans-serif', label: 'Arial Black' },
  { value: 'Inter, Arial, sans-serif', label: 'Inter' },
  { value: 'Arial, Helvetica, sans-serif', label: 'Arial' },
  { value: 'Tahoma, Geneva, sans-serif', label: 'Tahoma' },
  { value: 'Verdana, Geneva, sans-serif', label: 'Verdana' },
  { value: 'Georgia, serif', label: 'Georgia' },
  { value: 'Times New Roman, Times, serif', label: 'Times' },
  { value: 'Courier New, monospace', label: 'Courier' },
  { value: 'Comic Sans MS, Comic Sans, cursive', label: 'Comic' },
  { value: 'Trebuchet MS, Arial, sans-serif', label: 'Trebuchet' },
];
const SHAPE_KINDS = [
  { value: 'rect', label: 'Rectangle' },
  { value: 'ellipse', label: 'Ellipse' },
  { value: 'line', label: 'Line' },
  { value: 'arrow', label: 'Arrow' },
];
const DEFAULT_SETTINGS = {
  stroke: '#15803d',
  fill: '#ffffff',
  size: 10,
  opacity: 100,
  text: 'Text',
  fontSize: 36,
  fontFamily: TEXT_FONTS[0].value,
  fontWeight: '900',
  textAlign: 'center',
  textStroke: '#000000',
  textStrokeWidth: 3,
  shapeKind: 'rect',
  shapeStroke: '#ffffff',
  shapeFill: '#ffffff',
  shapeFillEnabled: false,
  shapeStrokeWidth: 4,
  compressFormat: 'image/jpeg',
  compressQuality: 82,
  exportFormat: 'original',
  exportQuality: 92,
  targetSizeKb: '',
  compressTargetKb: '',
  metadataMode: 'strip',
  keepAspect: true,
  cropAspect: 'original',
};
const DEFAULT_BATCH_RESIZE = {
  mode: DEFAULT_RESIZE.mode,
  value: String(DEFAULT_RESIZE.value),
  boxWidth: String(DEFAULT_RESIZE.boxWidth),
  boxHeight: String(DEFAULT_RESIZE.boxHeight),
  allowUpscale: DEFAULT_RESIZE.allowUpscale,
  format: 'original',
  quality: 82,
  targetKb: '',
};

const TOOL_GROUPS = [
  { id: 'select', label: 'Select', icon: 'mouse-pointer-2', hint: 'Select and move text or shape elements.' },
  { id: 'pan', label: 'Pan', icon: 'hand', hint: 'Drag to move the canvas. Wheel or pinch to zoom.', key: 'V' },
  { id: 'crop', label: 'Crop', icon: 'crop', hint: 'Drag a crop area directly on the image.', key: 'C' },
  { id: 'brush', label: 'Brush', icon: 'brush', hint: 'Paint with a soft round brush.', key: 'B' },
  { id: 'pencil', label: 'Pencil', icon: 'pencil', hint: 'Draw hard-edged lines.', key: 'P' },
  { id: 'eraser', label: 'Eraser', icon: 'eraser', hint: 'Erase pixels to transparency.', key: 'E' },
  { id: 'fill', label: 'Fill', icon: 'paint-bucket', hint: 'Bucket-fill a connected color region.', key: 'G' },
  { id: 'eyedrop', label: 'Pick', icon: 'pipette', hint: 'Pick a color from the image.', key: 'I' },
  { id: 'text', label: 'Text', icon: 'type', hint: 'Click to add editable text.', key: 'T' },
  { id: 'shape', label: 'Shape', icon: 'shapes', hint: 'Drag to add rectangles, ellipses, lines or arrows.' },
];
const MARKUP_TOOLS = ['select', 'pan', 'brush', 'pencil', 'eraser', 'fill', 'eyedrop', 'text', 'shape'];

// The workbench panel has one tab per mode. Today's ten image actions live in these modes (ACTION_MODE),
// so deep links (#compress, #resize, #ocr …) and the shortcut keys still reach every action.
const MODES = [
  { id: 'edit', label: 'Edit', icon: 'sliders-horizontal' },
  { id: 'markup', label: 'Markup', icon: 'pencil' },
  { id: 'resize', label: 'Resize', icon: 'scaling' },
  { id: 'compress', label: 'Compress', icon: 'minimize-2' },
  { id: 'inspect', label: 'Inspect', icon: 'scan' },
  { id: 'export', label: 'Export', icon: 'download' },
];
const ACTION_MODE = {
  transform: 'edit',
  adjust: 'edit',
  crop: 'edit',
  'bg-remove': 'edit',
  markup: 'markup',
  layers: 'markup',
  resize: 'resize',
  compress: 'compress',
  exif: 'inspect',
  'color-picker': 'inspect',
  ocr: 'inspect',
  favicon: 'export',
  export: 'export',
};
const OUTPUT_MODES = new Set(['compress', 'export']);
// Mouse cursor over the crop box: move inside, resize on the edges and corners.
const CROP_CURSORS = { move: 'move', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', outside: '' };
const EMPTY_PREVIEW = { busy: false, error: '', beforeUrl: '', url: '', size: 0, quality: null, preserved: false, mime: '' };
const NUMBER_FORMAT = new Intl.NumberFormat('en-US');

const FAVICON_SIZES = [16, 32, 48, 64, 128, 180, 192, 256, 512];
const OCR_ASSET_ROOT = '/tools/vendor/tesseract-5.0.4';
const OCR_LANGUAGES = [
  { code: 'eng', label: 'English' },
  { code: 'deu', label: 'Deutsch' },
  { code: 'fra', label: 'Francais' },
  { code: 'spa', label: 'Espanol' },
  { code: 'ita', label: 'Italiano' },
  { code: 'por', label: 'Portugues' },
];
const OCR_PSM = [
  { code: '3', label: 'Auto' },
  { code: '6', label: 'Single block' },
  { code: '4', label: 'Single column' },
  { code: '11', label: 'Sparse text' },
  { code: '7', label: 'Single line' },
  { code: '8', label: 'Single word' },
];

let tesseractModule = null;
let tesseractWorker = null;
let tesseractWorkerLang = null;
let tesseractWorkerPromise = null;
let tesseractWorkerPromiseLang = null;

// Lucide icons (ISC) the kit subset does not have yet; registered once into the kit table.
const EXTRA_ICONS = {
  'paint-bucket': '<path d="m19 11-8-8-8.6 8.6a2 2 0 0 0 0 2.8l5.2 5.2c.8.8 2 .8 2.8 0L19 11Z"/><path d="m5 2 5 5"/><path d="M2 13h15"/><path d="M22 20a2 2 0 1 1-4 0c0-1.6 1.7-2.4 2-4 .3 1.6 2 2.4 2 4Z"/>',
  'flip-vertical': '<path d="M21 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v3"/><path d="M21 16v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3"/><path d="M4 12H2"/><path d="M10 12H8"/><path d="M16 12h-2"/><path d="M22 12h-2"/>',
  'circle-half': '<circle cx="12" cy="12" r="10"/><path d="M12 2a10 10 0 0 1 0 20z" fill="currentColor"/>',
  'chevrons-left-right': '<path d="m9 7-5 5 5 5"/><path d="m15 7 5 5-5 5"/>',
  minimize: '<path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/>',
  'align-left': '<path d="M15 12H3"/><path d="M17 18H3"/><path d="M21 6H3"/>',
  'align-center': '<path d="M17 12H7"/><path d="M19 18H5"/><path d="M21 6H3"/>',
  'align-right': '<path d="M21 12H9"/><path d="M21 18H7"/><path d="M21 6H3"/>',
};
for (const [name, paths] of Object.entries(EXTRA_ICONS)) {
  if (!KIT_ICONS[name]) KIT_ICONS[name] = paths;
}

function Icon({ name, size = 16 }) {
  return <span className="oo-img-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: kitIcon(name, { size }) }} />;
}

function useMediaQuery(query) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);
  return matches;
}

function useDismiss(open, onClose, ref) {
  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event) => {
      if (!ref.current?.contains(event.target)) onClose();
    };
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onClose();
      ref.current?.querySelector('[aria-haspopup]')?.focus();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, onClose, ref]);
}

function MenuItem({ label, iconName, active, disabled, onClick, className = '', danger = false, hint = '' }) {
  return (
    <button
      type="button"
      className={`fw-menu__item oo-img-menu-item${active ? ' active' : ''}${danger ? ' fw-menu__item--danger' : ''}${className ? ` ${className}` : ''}`}
      aria-label={label}
      aria-pressed={active === undefined ? undefined : active}
      disabled={disabled}
      onClick={onClick}
    >
      {iconName && <Icon name={iconName} />}
      <span>{label}</span>
      {hint && <span className="fw-menu__hint">{hint}</span>}
      {active !== undefined && active && <Icon name="check" />}
    </button>
  );
}

function Popover({
  id,
  label,
  title,
  iconName,
  text,
  open,
  setOpen,
  placement = 'down',
  align = 'start',
  active = false,
  disabled = false,
  chevron = true,
  className = '',
  buttonClassName = 'oo-img-chrome-button',
  role = 'group',
  children,
}) {
  const host = useRef(null);
  const panelId = useId();
  const close = useCallback(() => setOpen(false), [setOpen]);
  useDismiss(open, close, host);
  return (
    <div ref={host} className={`oo-img-popover-host ${className}`} data-img-popover={id}>
      <button
        type="button"
        className={`${buttonClassName}${text ? ' has-text' : ''}${active ? ' active' : ''}${open ? ' open' : ''}`}
        aria-label={label}
        title={title || label}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        {iconName && <Icon name={iconName} />}
        {text && <span className="oo-img-chrome-button-text">{text}</span>}
        {chevron && <Icon name={placement === 'up' ? 'chevron-up' : 'chevron-down'} />}
      </button>
      {open && (
        <div id={panelId} className={`oo-img-popover fw-menu is-${placement} align-${align}`} role={role} aria-label={label}>
          {children}
        </div>
      )}
    </div>
  );
}

function stripExt(name) {
  return (name || 'image').replace(/\.[^.]+$/, '');
}

function extForMime(mime) {
  if (mime === 'image/jpeg') return 'jpg';
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/avif') return 'avif';
  if (mime === 'image/svg+xml') return 'svg';
  return 'png';
}

function exportMimeForDocument(doc, requestedMime, canEncodeAvif) {
  if (requestedMime !== 'original') return requestedMime;
  const original = doc?.versions?.[0];
  const mime = original?.mime || original?.blob?.type || 'image/png';
  if (mime === 'image/avif' && !canEncodeAvif) return 'image/png';
  return ['image/jpeg', 'image/webp', 'image/png', 'image/avif'].includes(mime) ? mime : 'image/png';
}

function batchResizeOptions(draft) {
  return {
    mode: draft.mode,
    value: draft.value,
    boxWidth: draft.boxWidth,
    boxHeight: draft.boxHeight,
    allowUpscale: draft.allowUpscale,
  };
}

function batchOutputMime(doc, requestedMime, canEncodeAvif) {
  if (requestedMime !== 'original') return requestedMime;
  const mime = currentVersion(doc)?.mime || currentVersion(doc)?.blob?.type || 'image/png';
  if (mime === 'image/avif' && !canEncodeAvif) return 'image/png';
  return ['image/jpeg', 'image/webp', 'image/png', 'image/avif'].includes(mime) ? mime : 'image/png';
}

function scaledElements(doc, size) {
  const version = currentVersion(doc);
  if (!version) return [];
  const sx = size.width / version.width;
  const sy = size.height / version.height;
  const detailScale = (sx + sy) / 2;
  return (doc.elements || []).map((element) => ({
    ...element,
    x: element.x * sx,
    y: element.y * sy,
    w: (Number(element.w) || 1) * sx,
    h: (Number(element.h) || 1) * sy,
    fontSize: element.type === 'text' ? Math.max(1, (Number(element.fontSize) || 36) * detailScale) : element.fontSize,
    strokeWidth: element.type === 'shape' ? Math.max(1, (Number(element.strokeWidth) || 4) * detailScale) : element.strokeWidth,
    textStrokeWidth: element.type === 'text' ? Math.max(0, (Number(element.textStrokeWidth) || 0) * detailScale) : element.textStrokeWidth,
  }));
}

function yieldToBrowser() {
  return new Promise((resolve) => requestAnimationFrame(() => window.setTimeout(resolve, 0)));
}

function isImageFile(file) {
  return file?.type?.startsWith('image/') || /\.(jpe?g|png|webp|bmp|gif|svg|tiff?|heic|heif|hif)$/i.test(file?.name || '');
}

function currentVersion(doc) {
  return doc?.versions?.[doc.versions.length - 1] || null;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function midpoint(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function canvasToBlob(canvas, type = 'image/png', quality = 0.92) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob && (!blob.type || blob.type === type)) resolve(blob);
      else if (blob) reject(new Error(`${type.replace('image/', '').toUpperCase()} export is not supported by this browser.`));
      else reject(new Error('The browser could not encode this image format.'));
    }, type, quality);
  });
}

function supportsCanvasMime(mime) {
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  return canvas.toDataURL(mime).startsWith(`data:${mime}`);
}

function exportCanvasToBlob(canvas, type = 'image/png', quality = 0.92) {
  if (type !== 'image/jpeg') return canvasToBlob(canvas, type, quality);
  const flattened = document.createElement('canvas');
  flattened.width = canvas.width;
  flattened.height = canvas.height;
  const ctx = flattened.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, flattened.width, flattened.height);
  ctx.drawImage(canvas, 0, 0);
  return canvasToBlob(flattened, type, quality);
}

async function decodeBlob(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImage(url);
    return {
      url,
      width: img.naturalWidth || img.width || 1,
      height: img.naturalHeight || img.height || 1,
    };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

async function fileToDocument(sourceFile) {
  const file = await normalizeTiffFile(await normalizeHeicFile(sourceFile));
  const decoded = await decodeBlob(file);
  const version = {
    blob: file,
    label: 'original',
    width: decoded.width,
    height: decoded.height,
    mime: file.type || 'image/png',
    size: file.size || 0,
    title: file.name || 'image.png',
    elements: [],
    layerOrder: [IMAGE_LAYER_ID],
    imageOpacity: 100,
  };
  return {
    id: uid(),
    title: file.name || 'image.png',
    originalName: file.name || 'image.png',
    versions: [version],
    currentUrl: decoded.url,
    elements: [],
    layerOrder: [IMAGE_LAYER_ID],
    imageOpacity: 100,
  };
}

function storedVersion(v) {
  return {
    blob: v.blob,
    label: v.label || 'version',
    width: v.width || 1,
    height: v.height || 1,
    mime: v.blob?.type || 'image/png',
    size: v.blob?.size || 0,
    title: v.title,
    elements: Array.isArray(v.elements) ? v.elements : undefined,
    layerOrder: Array.isArray(v.layerOrder) ? v.layerOrder : undefined,
    imageOpacity: v.imageOpacity,
  };
}

async function hydrateStoredDoc(stored) {
  const versions = (stored.versions || []).map(storedVersion);
  const top = versions[versions.length - 1];
  const decoded = await decodeBlob(top.blob);
  return restoreDocumentState({
    id: stored.id,
    title: stored.title || stored.originalName || 'image.png',
    originalName: stored.originalName || stored.title || 'image.png',
    versions,
    currentUrl: decoded.url,
    elements: Array.isArray(stored.elements) ? stored.elements : [],
    layerOrder: Array.isArray(stored.layerOrder) ? stored.layerOrder : undefined,
    imageOpacity: stored.imageOpacity ?? 100,
  }, top);
}

function persistDocLater(doc, delay = 350) {
  clearTimeout(persistDocLater.timers.get(doc.id));
  persistDocLater.timers.set(doc.id, setTimeout(async () => {
    persistDocLater.timers.delete(doc.id);
    try {
      await imgStore.saveDoc(doc);
    } catch (error) {
      console.warn('[image-workbench] persist failed', error);
    }
  }, delay));
}
persistDocLater.timers = new Map();

function cancelPersistDoc(id) {
  clearTimeout(persistDocLater.timers.get(id));
  persistDocLater.timers.delete(id);
}

function cancelAllPersistDocs() {
  for (const timer of persistDocLater.timers.values()) clearTimeout(timer);
  persistDocLater.timers.clear();
}

async function persistOrder(docs, activeId) {
  try {
    await imgStore.setMeta('order', docs.map((doc) => doc.id));
    await imgStore.setMeta('activeDocumentId', activeId || null);
  } catch (error) {
    console.warn('[image-workbench] meta persist failed', error);
  }
}

async function getTesseract() {
  if (tesseractModule) return tesseractModule;
  const module = await import(`${OCR_ASSET_ROOT}/tesseract.esm.min.js`);
  tesseractModule = module.default || module;
  if (!tesseractModule) throw new Error('Tesseract.js failed to load.');
  return tesseractModule;
}

async function getOcrWorker(lang, onProgress) {
  const Tesseract = await getTesseract();
  if (tesseractWorker && tesseractWorkerLang === lang) return tesseractWorker;
  if (tesseractWorkerPromise && tesseractWorkerPromiseLang === lang) return tesseractWorkerPromise;
  if (tesseractWorker) {
    try {
      await tesseractWorker.terminate();
    } catch {
      // ignore cleanup failure
    }
  }
  tesseractWorkerPromiseLang = lang;
  const promise = Tesseract.createWorker(lang, 1, {
    workerPath: `${OCR_ASSET_ROOT}/worker.min.js`,
    corePath: `${OCR_ASSET_ROOT}/core`,
    langPath: `${OCR_ASSET_ROOT}/lang`,
    gzip: true,
    logger: (message) => onProgress?.(message),
  })
    .then((worker) => {
      tesseractWorker = worker;
      tesseractWorkerLang = lang;
      return worker;
    });
  tesseractWorkerPromise = promise;
  try {
    return await promise;
  } finally {
    if (tesseractWorkerPromise === promise) {
      tesseractWorkerPromise = null;
      tesseractWorkerPromiseLang = null;
    }
  }
}

function textFromBoxes(data, mode) {
  const boxes = [];
  if (!data?.blocks) return boxes;
  for (const block of data.blocks) {
    if (mode === 'blocks') {
      if (block.bbox) boxes.push(block.bbox);
      continue;
    }
    for (const para of block.paragraphs || []) {
      for (const line of para.lines || []) {
        if (mode === 'lines') {
          if (line.bbox) boxes.push(line.bbox);
          continue;
        }
        for (const word of line.words || []) {
          if (word.bbox) boxes.push(word.bbox);
        }
      }
    }
  }
  return boxes;
}

function normalizeRect(rect) {
  const x = Math.min(rect.x, rect.x + rect.w);
  const y = Math.min(rect.y, rect.y + rect.h);
  return { x, y, w: Math.abs(rect.w), h: Math.abs(rect.h) };
}

function fitRectToImage(rect, imageWidth, imageHeight) {
  const next = normalizeRect(rect);
  next.x = clamp(next.x, 0, imageWidth);
  next.y = clamp(next.y, 0, imageHeight);
  next.w = clamp(next.w, 1, imageWidth - next.x);
  next.h = clamp(next.h, 1, imageHeight - next.y);
  return next;
}

function imageToCanvasPoint(point, view) {
  return {
    x: view.x + point.x * view.scale,
    y: view.y + point.y * view.scale,
  };
}

function canvasToImagePoint(point, view) {
  return {
    x: (point.x - view.x) / view.scale,
    y: (point.y - view.y) / view.scale,
  };
}

function normalizedLayerOrder(docOrOrder, elements = []) {
  const doc = Array.isArray(docOrOrder) ? { layerOrder: docOrOrder, elements } : docOrOrder;
  const docElements = Array.isArray(doc?.elements) ? doc.elements : elements;
  const ids = new Set(docElements.map((element) => element.id));
  const order = Array.isArray(doc?.layerOrder) ? doc.layerOrder : [IMAGE_LAYER_ID, ...docElements.map((element) => element.id)];
  const next = order.filter((id) => id === IMAGE_LAYER_ID || ids.has(id));
  if (!next.includes(IMAGE_LAYER_ID)) next.unshift(IMAGE_LAYER_ID);
  docElements.forEach((element) => {
    if (!next.includes(element.id)) next.push(element.id);
  });
  return next;
}

function orderedElements(doc) {
  const elements = Array.isArray(doc?.elements) ? doc.elements : [];
  const map = new Map(elements.map((element) => [element.id, element]));
  return normalizedLayerOrder(doc)
    .filter((id) => id !== IMAGE_LAYER_ID)
    .map((id) => map.get(id))
    .filter(Boolean);
}

function reconcileLayerOrder(order, nextElements) {
  return normalizedLayerOrder({ layerOrder: order, elements: nextElements });
}

function moveLayerInOrder(order, layerId, direction, elements) {
  const next = normalizedLayerOrder(order, elements);
  const index = next.indexOf(layerId);
  const nextIndex = direction > 1
    ? next.length - 1
    : direction < -1
      ? 0
      : index + direction;
  if (index < 0 || nextIndex < 0 || nextIndex >= next.length) return next;
  const [layer] = next.splice(index, 1);
  next.splice(nextIndex, 0, layer);
  return next;
}

function sanitizeView(next, fallback = { x: 0, y: 0, scale: 1 }) {
  const x = Number(next?.x);
  const y = Number(next?.y);
  const scale = Number(next?.scale);
  return {
    x: Number.isFinite(x) ? x : fallback.x,
    y: Number.isFinite(y) ? y : fallback.y,
    scale: Number.isFinite(scale) ? clamp(scale, 0.03, 24) : fallback.scale,
  };
}

function textLines(value) {
  const lines = String(value || 'Text').split('\n').slice(0, 12);
  return lines.length ? lines : ['Text'];
}

function textFont(element, scale = 1) {
  const weight = element.fontWeight || '900';
  const size = Math.max(1, (Number(element.fontSize) || 36) * scale);
  const family = element.fontFamily || TEXT_FONTS[0].value;
  return `${weight} ${size}px ${family}`;
}

function textAnchorX(element, width) {
  if (element.textAlign === 'center') return element.x + width / 2;
  if (element.textAlign === 'right') return element.x + width;
  return element.x;
}

function measureTextElement(ctx, element) {
  const lines = textLines(element.text);
  const fontSize = Number(element.fontSize) || 36;
  const strokeWidth = Number(element.textStrokeWidth) || 0;
  ctx.save();
  ctx.font = textFont(element, 1);
  const measuredWidth = Math.max(24, ...lines.map((line) => ctx.measureText(line || ' ').width));
  ctx.restore();
  const width = Math.max(Number(element.w) || 0, measuredWidth + strokeWidth * 2 + 12);
  const lineHeight = fontSize * (Number(element.lineHeight) || 1.08);
  const height = Math.max(fontSize, lines.length * lineHeight + strokeWidth * 2);
  return { x: element.x, y: element.y, w: width, h: height };
}

function elementBounds(ctx, element) {
  if (element.type === 'text') return measureTextElement(ctx, element);
  return normalizeRect({
    x: element.x,
    y: element.y,
    w: Number(element.w) || 1,
    h: Number(element.h) || 1,
  });
}

function elementName(element) {
  if (!element) return 'Element';
  if (element.type === 'text') {
    const first = textLines(element.text)[0]?.trim();
    return first ? `Text: ${first.slice(0, 32)}` : 'Text';
  }
  const shape = SHAPE_KINDS.find((item) => item.value === element.shape)?.label || 'Shape';
  return shape;
}

function drawArrowHead(ctx, from, to, size) {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(to.x - Math.cos(angle - Math.PI / 6) * size, to.y - Math.sin(angle - Math.PI / 6) * size);
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(to.x - Math.cos(angle + Math.PI / 6) * size, to.y - Math.sin(angle + Math.PI / 6) * size);
  ctx.stroke();
}

function drawElement(ctx, element, view, options = {}) {
  const scale = view.scale || 1;
  ctx.save();
  ctx.globalAlpha = clamp(Number(element.opacity ?? 100) / 100, 0, 1);
  const bounds = elementBounds(ctx, element);
  const centerX = view.x + (bounds.x + bounds.w / 2) * scale;
  const centerY = view.y + (bounds.y + bounds.h / 2) * scale;
  if (element.rotation || element.scaleX || element.scaleY) {
    ctx.translate(centerX, centerY);
    ctx.rotate((Number(element.rotation) || 0) * Math.PI / 180);
    ctx.scale(Number(element.scaleX) || 1, Number(element.scaleY) || 1);
    ctx.translate(-centerX, -centerY);
  }
  if (element.type === 'text') {
    const bounds = measureTextElement(ctx, element);
    const x = view.x + textAnchorX(element, bounds.w) * scale;
    const y = view.y + element.y * scale;
    const fontSize = Number(element.fontSize) || 36;
    const lineHeight = fontSize * (Number(element.lineHeight) || 1.08) * scale;
    ctx.font = textFont(element, scale);
    ctx.textBaseline = 'top';
    ctx.textAlign = element.textAlign || 'center';
    ctx.lineJoin = 'round';
    ctx.fillStyle = element.color || '#ffffff';
    ctx.strokeStyle = element.textStroke || '#000000';
    ctx.lineWidth = Math.max(0, (Number(element.textStrokeWidth) || 0) * scale);
    textLines(element.text).forEach((line, index) => {
      const lineY = y + index * lineHeight;
      if (ctx.lineWidth > 0) ctx.strokeText(line || ' ', x, lineY);
      ctx.fillText(line || ' ', x, lineY);
    });
  } else if (element.type === 'shape') {
    const rect = normalizeRect(element);
    const x = view.x + rect.x * scale;
    const y = view.y + rect.y * scale;
    const w = rect.w * scale;
    const h = rect.h * scale;
    const stroke = element.stroke || '#ffffff';
    const fill = element.fill || 'transparent';
    ctx.lineWidth = Math.max(1, (Number(element.strokeWidth) || 4) * scale);
    ctx.strokeStyle = stroke;
    ctx.fillStyle = fill;
    if (element.shape === 'ellipse') {
      ctx.beginPath();
      ctx.ellipse(x + w / 2, y + h / 2, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2);
      if (fill !== 'transparent') ctx.fill();
      ctx.stroke();
    } else if (element.shape === 'line' || element.shape === 'arrow') {
      const start = { x: view.x + element.x * scale, y: view.y + element.y * scale };
      const end = { x: view.x + (element.x + element.w) * scale, y: view.y + (element.y + element.h) * scale };
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();
      if (element.shape === 'arrow') drawArrowHead(ctx, start, end, Math.max(10, ctx.lineWidth * 3.2));
    } else {
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      if (fill !== 'transparent') ctx.fill();
      ctx.stroke();
    }
  }
  if (options.selected) drawElementSelection(ctx, element, view);
  ctx.restore();
}

function drawElementSelection(ctx, element, view) {
  const bounds = element.type === 'text' ? measureTextElement(ctx, element) : normalizeRect(element);
  const x = view.x + bounds.x * view.scale;
  const y = view.y + bounds.y * view.scale;
  const w = bounds.w * view.scale;
  const h = bounds.h * view.scale;
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = '#22c55e';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([6, 4]);
  ctx.strokeRect(x, y, w, h);
  ctx.setLineDash([]);
  ctx.fillStyle = '#22c55e';
  [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].forEach(([hx, hy]) => {
    ctx.fillRect(hx - 4, hy - 4, 8, 8);
  });
  ctx.restore();
}

function pointToSegmentDistance(point, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (!dx && !dy) return Math.hypot(point.x - a.x, point.y - a.y);
  const t = clamp(((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy), 0, 1);
  return Math.hypot(point.x - (a.x + dx * t), point.y - (a.y + dy * t));
}

function hitElement(ctx, elements, point, tolerance = 8) {
  for (let index = elements.length - 1; index >= 0; index -= 1) {
    const element = elements[index];
    if (element.type === 'shape' && (element.shape === 'line' || element.shape === 'arrow')) {
      const a = { x: element.x, y: element.y };
      const b = { x: element.x + element.w, y: element.y + element.h };
      if (pointToSegmentDistance(point, a, b) <= tolerance) return element;
      continue;
    }
    const bounds = elementBounds(ctx, element);
    if (
      point.x >= bounds.x - tolerance &&
      point.x <= bounds.x + bounds.w + tolerance &&
      point.y >= bounds.y - tolerance &&
      point.y <= bounds.y + bounds.h + tolerance
    ) {
      return element;
    }
  }
  return null;
}

function adjustmentFilter(adjustments = DEFAULT_ADJUSTMENTS) {
  return `brightness(${100 + Number(adjustments.brightness || 0)}%) contrast(${100 + Number(adjustments.contrast || 0)}%) saturate(${100 + Number(adjustments.saturation || 0)}%) blur(${Number(adjustments.blur || 0)}px)`;
}

function drawImageLayer(ctx, image, view, opacity = 100, adjustments = null) {
  ctx.save();
  ctx.globalAlpha = clamp(Number(opacity ?? 100) / 100, 0, 1);
  if (adjustments) ctx.filter = adjustmentFilter(adjustments);
  ctx.drawImage(image, view.x, view.y, image.width * view.scale, image.height * view.scale);
  ctx.restore();
}

function drawLayeredDocument(ctx, doc, image, view, options = {}) {
  const elements = Array.isArray(doc?.elements) ? doc.elements : [];
  const elementMap = new Map(elements.map((element) => [element.id, element]));
  normalizedLayerOrder(doc).forEach((layerId) => {
    if (layerId === IMAGE_LAYER_ID) {
      drawImageLayer(ctx, image, view, doc?.imageOpacity ?? 100, options.adjustments);
      return;
    }
    if (layerId === options.skipElementId) return;
    const element = elementMap.get(layerId);
    if (!element) return;
    drawElement(ctx, element, view, {
      selected: element.id === options.selectedElementId,
    });
  });
}

function rgbaFromHex(hex, alpha = 255) {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex || '#000000');
  const value = match ? parseInt(match[1], 16) : 0;
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255, alpha];
}

function floodFill(imageData, x, y, hexColor, tolerance = 28) {
  const { width, height, data } = imageData;
  const sx = Math.floor(x);
  const sy = Math.floor(y);
  if (sx < 0 || sy < 0 || sx >= width || sy >= height) return 0;
  const start = (sy * width + sx) * 4;
  const target = [data[start], data[start + 1], data[start + 2], data[start + 3]];
  const fill = rgbaFromHex(hexColor, 255);
  const same =
    Math.abs(target[0] - fill[0]) < 2 &&
    Math.abs(target[1] - fill[1]) < 2 &&
    Math.abs(target[2] - fill[2]) < 2 &&
    Math.abs(target[3] - fill[3]) < 2;
  if (same) return 0;
  const tol2 = tolerance * tolerance;
  const seen = new Uint8Array(width * height);
  const stack = [sx, sy];
  let changed = 0;
  while (stack.length) {
    const py = stack.pop();
    const px = stack.pop();
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    const flat = py * width + px;
    if (seen[flat]) continue;
    const idx = flat * 4;
    const dr = data[idx] - target[0];
    const dg = data[idx + 1] - target[1];
    const db = data[idx + 2] - target[2];
    const da = data[idx + 3] - target[3];
    if (dr * dr + dg * dg + db * db + da * da > tol2) continue;
    seen[flat] = 1;
    data[idx] = fill[0];
    data[idx + 1] = fill[1];
    data[idx + 2] = fill[2];
    data[idx + 3] = fill[3];
    changed += 1;
    stack.push(px + 1, py, px - 1, py, px, py + 1, px, py - 1);
  }
  return changed;
}

// `key` is the document the preview belongs to: a result never outlives a switch to another image.
function useOutputPreview(enabled, key, deps, build, delay = 250) {
  const [preview, setPreview] = useState(EMPTY_PREVIEW);
  const urlsRef = useRef({ before: '', after: '' });
  const buildRef = useRef(build);
  buildRef.current = build;
  useEffect(() => {
    if (!enabled) {
      setPreview((previous) => {
        if (previous === EMPTY_PREVIEW) return previous;
        if (previous.url) URL.revokeObjectURL(previous.url);
        if (previous.beforeUrl) URL.revokeObjectURL(previous.beforeUrl);
        urlsRef.current = { before: '', after: '' };
        return EMPTY_PREVIEW;
      });
      return undefined;
    }
    let cancelled = false;
    setPreview((previous) => {
      if (previous.key !== key) {
        // Another document: drop the old output at once instead of showing it as this image's result.
        if (previous.url) URL.revokeObjectURL(previous.url);
        if (previous.beforeUrl) URL.revokeObjectURL(previous.beforeUrl);
        urlsRef.current = { before: '', after: '' };
        return { ...EMPTY_PREVIEW, busy: true, key };
      }
      return previous.busy && !previous.error ? previous : { ...previous, busy: true, error: '' };
    });
    const timeout = window.setTimeout(async () => {
      try {
        const output = await buildRef.current();
        if (cancelled) return;
        const url = URL.createObjectURL(output.blob);
        const beforeUrl = output.beforeBlob ? URL.createObjectURL(output.beforeBlob) : '';
        setPreview((previous) => {
          if (previous.url) URL.revokeObjectURL(previous.url);
          if (previous.beforeUrl) URL.revokeObjectURL(previous.beforeUrl);
          urlsRef.current = { before: beforeUrl, after: url };
          return {
            key,
            busy: false,
            error: '',
            beforeUrl,
            url,
            size: output.blob.size,
            quality: output.quality,
            preserved: output.preserved,
            original: Boolean(output.original),
            mime: output.mime,
          };
        });
      } catch (error) {
        if (!cancelled) setPreview((previous) => ({ ...previous, busy: false, error: error.message || 'Could not build preview' }));
      }
    }, delay);
    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key, ...deps]);
  useEffect(() => () => {
    if (urlsRef.current.before) URL.revokeObjectURL(urlsRef.current.before);
    if (urlsRef.current.after) URL.revokeObjectURL(urlsRef.current.after);
  }, []);
  return preview;
}

// Small thumbnails for the filmstrip, so a strip of large photos never decodes every full image twice.
const THUMB_HEIGHT = 112;
function useThumbnails(docs) {
  const [thumbs, setThumbs] = useState({});
  const thumbsRef = useRef({});
  useEffect(() => {
    let cancelled = false;
    const wanted = new Map(docs.filter((doc) => doc.currentUrl).map((doc) => [doc.currentUrl, doc]));
    const current = thumbsRef.current;
    let changed = false;
    const next = {};
    for (const [key, url] of Object.entries(current)) {
      if (wanted.has(key)) next[key] = url;
      else {
        URL.revokeObjectURL(url);
        changed = true;
      }
    }
    if (changed) {
      thumbsRef.current = next;
      setThumbs(next);
    }
    (async () => {
      for (const [key] of wanted) {
        if (cancelled) return;
        if (thumbsRef.current[key]) continue;
        try {
          const image = await loadImage(key);
          if (cancelled) return;
          const width = image.naturalWidth || image.width || 1;
          const height = image.naturalHeight || image.height || 1;
          const scale = Math.min(1, THUMB_HEIGHT / height, (THUMB_HEIGHT * 2) / width);
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(width * scale));
          canvas.height = Math.max(1, Math.round(height * scale));
          const ctx = canvas.getContext('2d');
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
          const blob = await canvasToBlob(canvas, 'image/png');
          if (cancelled) return;
          const url = URL.createObjectURL(blob);
          thumbsRef.current = { ...thumbsRef.current, [key]: url };
          setThumbs(thumbsRef.current);
        } catch {
          // The full image still shows on the canvas; the strip keeps a placeholder.
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [docs]);
  useEffect(() => () => {
    Object.values(thumbsRef.current).forEach((url) => URL.revokeObjectURL(url));
  }, []);
  return thumbs;
}

function App() {
  const rootRef = useRef(null);
  const canvasRef = useRef(null);
  const fileInputRef = useRef(null);
  const activeImageRef = useRef(null);
  const pointerMapRef = useRef(new Map());
  const pointerStateRef = useRef(null);
  const spaceDownRef = useRef(false);
  const wheelHandlerRef = useRef(null);
  const savedViewsRef = useRef({});
  const viewedSizesRef = useRef({});
  const loadedDocIdRef = useRef(null);
  const loadedImageUrlRef = useRef(null);
  const viewRef = useRef({ x: 0, y: 0, scale: 1 });
  const viewFrameRef = useRef(null);
  const stageRef = useRef(null);
  const dockRef = useRef(null);
  const inspectorRef = useRef(null);
  // Part of the stage covered by chrome that floats over it (the phone sheet or filmstrip). Fit, zoom and the
  // zoom control use the visible part, so the image never sits under a panel.
  const stageInsetsRef = useRef({ top: 0, bottom: 0 });
  const canvasSizeRef = useRef({ width: 0, height: 0, dpr: 1 });
  const drawNowRef = useRef(null);
  const fitModeRef = useRef(false);
  const originalImageRef = useRef({ key: '', url: '', image: null });
  const previewImageRef = useRef({ url: '', image: null });
  const compareDragRef = useRef(null);
  const ocrRequestRef = useRef(0);
  const ocrBusyRef = useRef(false);
  const transformQueuesRef = useRef(new Map());
  const contentRevisionRef = useRef(0);
  const newTextIdsRef = useRef(new Set());
  const closedDocIdsRef = useRef(new Set());

  const [booting, setBooting] = useState(true);
  const [docs, setDocs] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [redoMap, setRedoMap] = useState({});
  const [mode, setMode] = useState('edit');
  // Phones (portrait or sideways) start with the whole stage for the image; desktops show the panel.
  const [panelOpen, setPanelOpen] = useState(() => !window.matchMedia('(max-width: 767px), (max-height: 520px)').matches);
  // Phone bottom sheet height: 'peek' (header only), 'half' (default) or 'full'. Desktop ignores it.
  const [sheet, setSheet] = useState('half');
  const panelExpanded = sheet === 'full';
  const [focusSection, setFocusSection] = useState(null);
  const [chromeMenu, setChromeMenu] = useState('');
  // Mouse wheel: 'zoom' (CAD style: the wheel zooms at the pointer, Shift+wheel moves sideways) or 'scroll' (the wheel
  // moves the canvas, Ctrl/⌘+wheel zooms). Trackpad pinches arrive as Ctrl+wheel and zoom in both. The same switch
  // and wording as PDF Tools; remembered per user.
  const [wheelMode, setWheelMode] = useState(() => {
    try { return localStorage.getItem('oo-img-wheel-mode') === 'scroll' ? 'scroll' : 'zoom'; } catch { return 'zoom'; }
  });
  const wheelModeRef = useRef(wheelMode);
  wheelModeRef.current = wheelMode;
  function chooseWheelMode(mode) {
    setWheelMode(mode);
    try { localStorage.setItem('oo-img-wheel-mode', mode); } catch { /* ignore */ }
  }
  const [fullscreen, setFullscreen] = useState(false);
  const [compare, setCompare] = useState({ on: false, split: 0.5 });
  const [peek, setPeek] = useState(false);
  const [activeTool, setActiveTool] = useState('pan');
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [view, setView] = useState({ x: 0, y: 0, scale: 1 });
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0, dpr: 1 });
  const [stageInset, setStageInset] = useState(0);
  const stageInsetRef = useRef(0);
  const [imageTick, setImageTick] = useState(0);
  const [strokeDraft, setStrokeDraft] = useState(null);
  const [shapeDraft, setShapeDraft] = useState(null);
  const [cropRect, setCropRect] = useState(null);
  const [selectedElementId, setSelectedElementId] = useState(null);
  const [editingTextId, setEditingTextId] = useState(null);
  const [status, setStatus] = useState('');
  const [backgroundProgress, setBackgroundProgress] = useState({ label: '', value: 0, busy: false });
  const [resizeDraft, setResizeDraft] = useState({ width: '', height: '' });
  const [resizeScope, setResizeScope] = useState('single');
  const [singleResizeMode, setSingleResizeMode] = useState('exact');
  const [batchResize, setBatchResize] = useState(DEFAULT_BATCH_RESIZE);
  const [batchResizeProgress, setBatchResizeProgress] = useState({ busy: false, current: 0, total: 0 });
  const [adjustments, setAdjustments] = useState(DEFAULT_ADJUSTMENTS);
  const [straightenAngle, setStraightenAngle] = useState(0);
  const [exifRows, setExifRows] = useState([]);
  const [palette, setPalette] = useState([]);
  const [ocrState, setOcrState] = useState({
    lang: 'eng',
    psm: '3',
    preserveSpaces: true,
    progress: '',
    progressValue: 0,
    text: '',
    confidence: null,
    boxes: [],
    boxSets: { words: [], lines: [], blocks: [] },
    overlay: 'off',
  });

  const activeDoc = useMemo(() => docs.find((doc) => doc.id === activeId) || null, [docs, activeId]);
  const activeVersion = currentVersion(activeDoc);
  const activeElements = activeDoc?.elements || [];
  const activeLayerOrder = useMemo(() => normalizedLayerOrder(activeDoc), [activeDoc]);
  const activeHitElements = useMemo(() => orderedElements(activeDoc), [activeDoc]);
  const selectedElement = useMemo(
    () => activeElements.find((element) => element.id === selectedElementId) || null,
    [activeElements, selectedElementId],
  );
  const canUndo = Boolean(activeDoc && activeDoc.versions.length > 1);
  const canRedo = Boolean(activeDoc && redoMap[activeDoc.id]?.length);
  const canEncodeAvif = useMemo(() => supportsCanvasMime('image/avif'), []);
  const phoneLayout = useMediaQuery('(max-width: 767px)');
  const thumbs = useThumbnails(docs);

  useEffect(() => {
    const update = () => setFullscreen(document.fullscreenElement === rootRef.current);
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement === rootRef.current) await document.exitFullscreen();
      else await rootRef.current?.requestFullscreen();
    } catch (error) {
      showToast(error.message || 'Fullscreen is unavailable', 'error');
    }
  }

  function setOnlyChromeMenu(id, open) {
    setChromeMenu(open ? id : '');
  }

  // Switch the panel to a mode. Leaving Markup or Edit drops their canvas tool, so a hidden tool never
  // keeps painting or cropping in another mode.
  function chooseMode(next, { open = true, section = null } = {}) {
    setMode(next);
    setChromeMenu('');
    if (open) {
      setPanelOpen(true);
      // A phone sheet opens at half height (a collapsed one expands again); a full one stays full.
      setSheet((current) => (current === 'full' ? 'full' : 'half'));
    }
    setFocusSection(section ? { id: section, at: Date.now() } : null);
    setActiveTool((tool) => {
      if (next !== 'markup' && MARKUP_TOOLS.includes(tool) && tool !== 'pan') return 'pan';
      if (next !== 'edit' && tool === 'crop') return 'pan';
      return tool;
    });
    if (next !== 'markup') setEditingTextId(null);
  }

  function openActionPanel(id) {
    chooseMode(ACTION_MODE[id] || 'edit', { section: id });
  }

  function chooseCanvasTool(id) {
    if (id === 'crop') {
      if (mode !== 'edit') setMode('edit');
    } else if (id !== 'pan' && mode !== 'markup') {
      setMode('markup');
    }
    setActiveTool(id);
    setChromeMenu('');
    if (id !== 'select') setEditingTextId(null);
  }

  function selectMobileTab(id) {
    if (mode === id && panelOpen) {
      if (sheet === 'peek') setSheet('half');
      else setPanelOpen(false);
      return;
    }
    chooseMode(id);
  }

  useEffect(() => {
    if (docs.length < 2 && resizeScope !== 'single') setResizeScope('single');
  }, [docs.length, resizeScope]);

  // The ref owns the live coordinates. A late React effect copying a rendered frame
  // back here could undo the last moves just after the pointer was released.
  const setViewLive = useCallback((updater, options = {}) => {
    const previous = viewRef.current;
    const wanted = typeof updater === 'function' ? updater(previous) : updater;
    const image = activeImageRef.current;
    const size = canvasSizeRef.current;
    const insets = stageInsetsRef.current;
    const top = clamp(insets.top, 0, size.height);
    const area = { x: 0, y: top, width: size.width, height: Math.max(1, size.height - top - clamp(insets.bottom, 0, size.height - top)) };
    const next = keepImageInView(sanitizeView(wanted, previous), image?.width, image?.height, area);
    viewRef.current = next;
    // A view the user moved stays where it is on resize; a fitted view refits (see the stage observer).
    fitModeRef.current = Boolean(options.fit);
    if (options.immediate) {
      if (viewFrameRef.current) {
        cancelAnimationFrame(viewFrameRef.current);
        viewFrameRef.current = null;
      }
      setView(next);
      return next;
    }
    if (!viewFrameRef.current) {
      viewFrameRef.current = requestAnimationFrame(() => {
        viewFrameRef.current = null;
        setView(viewRef.current);
      });
    }
    return next;
  }, []);

  useEffect(() => {
    setAdjustments(DEFAULT_ADJUSTMENTS);
    setStraightenAngle(0);
  }, [activeId]);

  // Output previews (real encodes). Export runs whenever an image is open: it feeds the size in the dock's
  // export bar and the Export panel. Compress runs while its panel is shown. Both show a spinner while they
  // compute (G3) and drive the compare split in their modes.
  async function buildOutputPreview(kind) {
    const requestedMime = kind === 'compress' ? settings.compressFormat : settings.exportFormat;
    const mime = exportMimeForDocument(activeDoc, requestedMime, canEncodeAvif);
    const quality = Number(kind === 'compress' ? settings.compressQuality : settings.exportQuality) / 100;
    const targetKb = kind === 'compress' ? settings.compressTargetKb : settings.targetSizeKb;
    const needsCompositePreview = activeDoc.elements?.length > 0 || (activeDoc.imageOpacity ?? 100) !== 100;
    const canvas = (settings.metadataMode === 'preserve' || mime === 'image/png') && canPreserveOriginal(activeDoc, mime)
      ? null
      : await renderDocumentCanvas(activeDoc, { includeElements: true });
    const output = await createOutput(activeDoc, {
      mime,
      quality,
      targetKb,
      metadataMode: settings.metadataMode,
      includeElements: true,
      canvas,
    });
    const beforeBlob = needsCompositePreview && canvas ? await canvasToBlob(canvas, 'image/png') : null;
    return { ...output, beforeBlob, mime };
  }
  // Phones do not show the dock estimate, so they only encode while the Export panel is open.
  const exportPreview = useOutputPreview(
    Boolean(activeDoc) && !booting && (!phoneLayout || mode === 'export'),
    activeDoc?.id || null,
    [activeDoc, canEncodeAvif, settings.exportFormat, settings.exportQuality, settings.metadataMode, settings.targetSizeKb],
    () => buildOutputPreview('export'),
    mode === 'export' ? 250 : 500,
  );
  const compressPreview = useOutputPreview(
    Boolean(activeDoc) && mode === 'compress',
    activeDoc?.id || null,
    [activeDoc, canEncodeAvif, settings.compressFormat, settings.compressQuality, settings.metadataMode, settings.compressTargetKb],
    () => buildOutputPreview('compress'),
    250,
  );
  const outputPreview = mode === 'compress' ? compressPreview : exportPreview;

  useEffect(() => () => {
    if (viewFrameRef.current) cancelAnimationFrame(viewFrameRef.current);
  }, []);

  const updateDocs = useCallback((updater, nextActiveId) => {
    setDocs((previous) => {
      const next = typeof updater === 'function' ? updater(previous) : updater;
      const active = nextActiveId === undefined ? activeId : nextActiveId;
      void persistOrder(next, active);
      return next;
    });
    if (nextActiveId !== undefined) setActiveId(nextActiveId);
  }, [activeId]);

  const updateActiveDocument = useCallback((updater, options = {}) => {
    if (!activeId) return;
    const { history = true, label = 'edited document' } = options;
    setDocs((previousDocs) => {
      const nextDocs = previousDocs.map((doc) => {
        if (doc.id !== activeId) return doc;
        const changed = updater(doc);
        const nextDoc = history ? {
          ...changed,
          versions: appendVersion(
            doc.versions,
            versionWithDocumentState({ ...currentVersion(doc), label }, changed),
            MAX_VERSIONS,
          ),
        } : changed;
        persistDocLater(nextDoc);
        return nextDoc;
      });
      void persistOrder(nextDocs, activeId);
      return nextDocs;
    });
    if (history) setRedoMap((previous) => ({ ...previous, [activeId]: [] }));
  }, [activeId]);

  const commitActiveState = useCallback((label) => {
    updateActiveDocument((doc) => doc, { label });
  }, [updateActiveDocument]);

  const syncActiveVersionState = useCallback((label) => {
    updateActiveDocument((doc) => {
      const top = currentVersion(doc);
      if (!top) return doc;
      return {
        ...doc,
        versions: [
          ...doc.versions.slice(0, -1),
          versionWithDocumentState({ ...top, label }, doc),
        ],
      };
    }, { history: false });
  }, [updateActiveDocument]);

  const updateActiveElements = useCallback((updater, options = {}) => {
    updateActiveDocument((doc) => {
      const current = Array.isArray(doc.elements) ? doc.elements : [];
      const nextElements = typeof updater === 'function' ? updater(current) : updater;
      return {
        ...doc,
        elements: nextElements,
        layerOrder: reconcileLayerOrder(doc.layerOrder, nextElements),
      };
    }, { label: 'edited elements', ...options });
  }, [updateActiveDocument]);

  const patchElement = useCallback((id, patch, options = {}) => {
    updateActiveElements((elements) => elements.map((element) => (
      element.id === id
        ? { ...element, ...(typeof patch === 'function' ? patch(element) : patch) }
        : element
    )), { label: 'edited element', ...options });
  }, [updateActiveElements]);

  const deleteElement = useCallback((id) => {
    newTextIdsRef.current.delete(id);
    updateActiveElements((elements) => elements.filter((element) => element.id !== id));
    if (selectedElementId === id) setSelectedElementId(null);
    if (editingTextId === id) setEditingTextId(null);
  }, [editingTextId, selectedElementId, updateActiveElements]);

  const moveLayerOrder = useCallback((id, direction) => {
    updateActiveDocument((doc) => ({
      ...doc,
      layerOrder: moveLayerInOrder(doc.layerOrder, id, direction, doc.elements || []),
    }), { label: 'reordered layers' });
  }, [updateActiveDocument]);

  const patchImageLayer = useCallback((patch) => {
    updateActiveDocument((doc) => ({
      ...doc,
      imageOpacity: patch.imageOpacity === undefined
        ? doc.imageOpacity
        : clamp(Number(patch.imageOpacity), 0, 100),
    }), { label: 'changed image opacity' });
  }, [updateActiveDocument]);

  const duplicateElement = useCallback((id) => {
    let createdId = null;
    updateActiveElements((elements) => {
      const element = elements.find((item) => item.id === id);
      if (!element) return elements;
      createdId = uid();
      const copy = {
        ...element,
        id: createdId,
        x: element.x + 24,
        y: element.y + 24,
        name: `${element.name || elementName(element)} copy`,
      };
      return [...elements, copy];
    });
    if (createdId) setSelectedElementId(createdId);
  }, [updateActiveElements]);

  const openFiles = useCallback(async (filesLike) => {
    const files = Array.from(filesLike || []).filter(isImageFile);
    if (!files.length) {
      showToast('No supported image files found', 'info');
      return;
    }
    // Each file opens on its own, so one broken file no longer drops the whole batch.
    const created = [];
    const failed = [];
    try {
      for (let index = 0; index < files.length; index += 1) {
        const file = files[index];
        setStatus(files.length > 1 ? `Opening ${index + 1} / ${files.length}…` : 'Opening image…');
        try {
          created.push(await fileToDocument(file));
        } catch (error) {
          console.error('[image-workbench] open failed', file?.name, error);
          failed.push(file?.name || 'image');
        }
      }
      if (created.length) {
        created.forEach((doc) => closedDocIdsRef.current.delete(doc.id));
        const nextActive = created[0].id;
        updateDocs((previous) => [...previous, ...created], nextActive);
        created.forEach((doc) => persistDocLater(doc, 0));
        showToast(`Opened ${created.length} image${created.length === 1 ? '' : 's'}`, 'success');
      }
      if (failed.length) {
        showToast(`Could not open ${failed.join(', ')}`, 'error', 6000);
      }
    } finally {
      setStatus('');
    }
  }, [updateDocs]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const payload = await imgStore.loadAll();
        if (cancelled) return;
        const restored = [];
        for (const stored of payload?.docs || []) {
          try {
            restored.push(await hydrateStoredDoc(stored));
          } catch (error) {
            console.warn('[image-workbench] skipping stored image', stored.id, error);
          }
        }
        if (cancelled) return;
        // Images opened while the session was still restoring (a fast drop, paste or handoff) stay open.
        setDocs((previous) => [...restored, ...previous.filter((doc) => !restored.some((item) => item.id === doc.id))]);
        const restoredActive = payload?.activeId && restored.some((doc) => doc.id === payload.activeId)
          ? payload.activeId
          : restored[0]?.id || null;
        setActiveId((previous) => previous || restoredActive);
        if (restored.length) showToast(`Restored ${restored.length} image${restored.length === 1 ? '' : 's'}`, 'info', 2200);
      } catch (error) {
        console.warn('[image-workbench] restore failed', error);
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!booting) void persistOrder(docs, activeId);
  }, [activeId, booting]);

  // Legacy deep links (#compress, #resize, #crop …) open their mode and section, on load and on later
  // hash changes (links inside the site, back/forward).
  useEffect(() => {
    const applyHash = () => {
      const hash = window.location.hash.replace('#', '');
      if (!LEGACY_ACTIONS.has(hash)) return;
      if (hash === 'crop') {
        chooseMode('edit', { section: 'crop' });
        setActiveTool('crop');
        return;
      }
      openActionPanel(hash);
    };
    applyHash();
    window.addEventListener('hashchange', applyHash);
    return () => window.removeEventListener('hashchange', applyHash);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const receive = (event) => {
      const file = event.detail?.file;
      if (file) void openFiles([file]);
    };
    document.addEventListener('oo-open-file-image-tools', receive);
    document.addEventListener('oo-open-file-editor', receive);
    return () => {
      document.removeEventListener('oo-open-file-image-tools', receive);
      document.removeEventListener('oo-open-file-editor', receive);
    };
  }, [openFiles]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    return registerFilePasteTarget({
      root,
      accept: ACCEPT_IMAGE,
      multiple: true,
      priority: 20,
      onFiles: (files) => void openFiles(files),
    });
  }, [openFiles]);

  // Canvas size follows the stage, but never rebuilds every frame while a panel, the window or the mobile
  // sheet changes size (G1): the canvas keeps its last pixel size, centred in the stage, and is redrawn once
  // the size has settled (rAF + 120 ms). A fitted image refits; a moved image stays anchored to the centre.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return undefined;
    let timer = 0;
    let frame = 0;
    const measure = () => {
      const rect = stage.getBoundingClientRect();
      return {
        width: Math.max(1, Math.floor(rect.width)),
        height: Math.max(1, Math.floor(rect.height)),
        dpr: window.devicePixelRatio || 1,
      };
    };
    const apply = (initial) => {
      const next = measure();
      const previous = canvasSizeRef.current;
      if (!initial && previous.width === next.width && previous.height === next.height && previous.dpr === next.dpr) return;
      if (!initial && previous.width && previous.height && !fitModeRef.current) {
        const current = viewRef.current;
        viewRef.current = sanitizeView({
          ...current,
          x: current.x + (next.width - previous.width) / 2,
          y: current.y + (next.height - previous.height) / 2,
        }, current);
      }
      canvas.style.width = `${next.width}px`;
      canvas.style.height = `${next.height}px`;
      canvas.width = Math.floor(next.width * next.dpr);
      canvas.height = Math.floor(next.height * next.dpr);
      canvasSizeRef.current = next;
      if (fitModeRef.current && activeImageRef.current) fitViewRef.current?.(activeImageRef.current);
      // Draw right away: setting canvas.width cleared the bitmap and React would only repaint after the frame.
      drawNowRef.current?.();
      setCanvasSize(next);
      setView(viewRef.current);
    };
    apply(true);
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
      timer = window.setTimeout(() => {
        frame = requestAnimationFrame(() => apply(false));
      }, 120);
    });
    observer.observe(stage);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
  }, []);

  // The part of the canvas that is not covered by floating chrome.
  function visibleStage() {
    const size = canvasSizeRef.current;
    const insets = stageInsetsRef.current;
    const top = clamp(insets.top, 0, size.height);
    const height = Math.max(1, size.height - top - clamp(insets.bottom, 0, size.height - top));
    return { x: 0, y: top, width: size.width, height };
  }

  const fitView = useCallback((image = activeImageRef.current) => {
    const size = canvasSizeRef.current;
    if (!image || !size.width || !size.height) return;
    const area = visibleStage();
    const pad = size.width < 720 ? 28 : 56;
    // A short visible area (small phone, sheet open) keeps a slimmer margin above and below the image.
    const padY = area.height < 360 ? Math.min(pad, Math.max(8, area.height * 0.08)) : pad;
    const scale = Math.min(
      (area.width - pad * 2) / image.width,
      (area.height - padY * 2) / image.height,
      1,
    );
    const nextScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
    setViewLive({
      scale: nextScale,
      x: area.x + (area.width - image.width * nextScale) / 2,
      y: area.y + (area.height - image.height * nextScale) / 2,
    }, { immediate: true, fit: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasSize.height, canvasSize.width, setViewLive]);
  const fitViewRef = useRef(fitView);
  fitViewRef.current = fitView;

  // Measure the floating chrome over the stage (phone: filmstrip dock or bottom sheet). A fitted image refits
  // into the part that stays visible; a moved view stays where it is. The full-height sheet covers almost the
  // whole stage on purpose, so it keeps the last inset instead of shrinking the image to a stripe.
  const sheetRef = useRef(sheet);
  sheetRef.current = sheet;
  const panelOpenRef = useRef(panelOpen);
  panelOpenRef.current = panelOpen;
  const phoneLayoutRef = useRef(phoneLayout);
  phoneLayoutRef.current = phoneLayout;
  const measureStageInsets = useCallback(() => {
    const stage = stageRef.current;
    if (!stage) return;
    if (phoneLayoutRef.current && panelOpenRef.current && sheetRef.current === 'full') return;
    const stageRect = stage.getBoundingClientRect();
    let bottom = 0;
    [dockRef.current, inspectorRef.current].forEach((node) => {
      if (!node || node.hidden) return;
      const rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const overlapX = Math.min(rect.right, stageRect.right) - Math.max(rect.left, stageRect.left);
      if (overlapX < stageRect.width * 0.5) return;
      if (rect.top >= stageRect.bottom - 1 || rect.bottom <= stageRect.top + 1) return;
      bottom = Math.max(bottom, stageRect.bottom - rect.top);
    });
    bottom = Math.max(0, Math.round(bottom));
    // Phones: the zoom pill floats just above that chrome (CSS: inset + 8 px). A fitted image, and the crop
    // handles at its corners, stays above the pill instead of under it; the pill itself keeps following the chrome.
    let fitBottom = bottom;
    const zoom = phoneLayoutRef.current ? stage.closest('.oo-img-workbench')?.querySelector('.oo-img-zoom') : null;
    const zoomHeight = zoom ? zoom.getBoundingClientRect().height : 0;
    if (zoomHeight) fitBottom = bottom + Math.round(zoomHeight) + 12;
    if (stageInsetsRef.current.bottom === fitBottom && stageInsetRef.current === bottom) return;
    stageInsetsRef.current = { ...stageInsetsRef.current, bottom: fitBottom };
    stageInsetRef.current = bottom;
    setStageInset(bottom);
    if (fitModeRef.current && activeImageRef.current) fitViewRef.current?.(activeImageRef.current);
  }, []);

  const hasDocsNow = docs.length > 0;
  useLayoutEffect(() => {
    measureStageInsets();
    if (!hasDocsNow) return undefined;
    const observer = new ResizeObserver(() => measureStageInsets());
    [stageRef.current, dockRef.current, inspectorRef.current].forEach((node) => node && observer.observe(node));
    return () => observer.disconnect();
  }, [hasDocsNow, measureStageInsets]);

  useLayoutEffect(() => {
    measureStageInsets();
  }, [measureStageInsets, panelOpen, sheet, phoneLayout, mode]);

  useEffect(() => {
    contentRevisionRef.current += 1;
    ocrRequestRef.current += 1;
    if (ocrBusyRef.current) {
      ocrBusyRef.current = false;
      const obsoleteWorker = tesseractWorker;
      tesseractWorker = null;
      tesseractWorkerLang = null;
      if (obsoleteWorker) void obsoleteWorker.terminate().catch(() => {});
    }
    setExifRows([]);
    setPalette([]);
    setOcrState((previous) => ({
      ...previous,
      progress: '',
      progressValue: 0,
      text: '',
      confidence: null,
      boxes: [],
      boxSets: { words: [], lines: [], blocks: [] },
      overlay: 'off',
    }));
    if (!activeDoc?.currentUrl) {
      activeImageRef.current = null;
      loadedDocIdRef.current = null;
      loadedImageUrlRef.current = null;
      setCropRect(null);
      setResizeDraft({ width: '', height: '' });
      setImageTick((tick) => tick + 1);
      return undefined;
    }
    let cancelled = false;
    const image = new Image();
    image.onload = () => {
      if (cancelled) return;
      activeImageRef.current = image;
      loadedDocIdRef.current = activeDoc.id;
      loadedImageUrlRef.current = activeDoc.currentUrl;
      setImageTick((tick) => tick + 1);
      const savedView = savedViewsRef.current[activeDoc.id];
      const version = currentVersion(activeDoc);
      const viewedSize = viewedSizesRef.current[activeDoc.id];
      const pixelSizeChanged = viewedSize && (
        viewedSize.width !== version.width || viewedSize.height !== version.height
      );
      viewedSizesRef.current = {
        ...viewedSizesRef.current,
        [activeDoc.id]: { width: version.width, height: version.height },
      };
      if (savedView && !pixelSizeChanged && !savedView.fit) {
        setViewLive(savedView, { immediate: true });
      } else {
        requestAnimationFrame(() => fitViewRef.current(image));
      }
      setResizeDraft({ width: String(version.width), height: String(version.height) });
      setCropRect({
        x: version.width * 0.1,
        y: version.height * 0.1,
        w: version.width * 0.8,
        h: version.height * 0.8,
      });
    };
    image.onerror = () => {
      if (!cancelled) showToast('Could not decode this image version', 'error');
    };
    image.src = activeDoc.currentUrl;
    return () => {
      cancelled = true;
    };
    // Only a new image or pixel version resets derived state; panel and window resizes must not (they
    // used to rebuild fitView and wipe OCR, palette and crop).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDoc?.currentUrl, activeDoc?.id]);

  useEffect(() => {
    if (!activeId) return;
    if (loadedDocIdRef.current !== activeId) return;
    savedViewsRef.current = { ...savedViewsRef.current, [activeId]: { ...view, fit: fitModeRef.current } };
  }, [activeId, view]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (selectedElementId && selectedElementId !== IMAGE_LAYER_ID && activeElements.length > 0 && !activeElements.some((element) => element.id === selectedElementId)) {
        setSelectedElementId(null);
      }
      if (editingTextId && activeElements.length > 0 && !activeElements.some((element) => element.id === editingTextId)) {
        setEditingTextId(null);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [activeElements, editingTextId, selectedElementId]);

  const hasEdits = Boolean(activeDoc && (
    activeDoc.versions.length > 1 ||
    (activeDoc.elements || []).length > 0 ||
    (activeDoc.imageOpacity ?? 100) !== 100 ||
    Object.values(adjustments).some((value) => Number(value) !== 0)
  ));
  const compareKind = OUTPUT_MODES.has(mode) ? 'output' : 'original';
  const compareAvailable = Boolean(activeDoc) && (compareKind === 'output'
    ? Boolean(outputPreview.url) && outputPreview.key === activeDoc.id
    : hasEdits);
  const compareShown = (compare.on || peek) && compareAvailable;
  const [compareTick, setCompareTick] = useState(0);

  // Before image for the split: the untouched original (any mode with edits) …
  useEffect(() => {
    if (!compareShown || compareKind !== 'original' || !activeDoc) return undefined;
    const original = activeDoc.versions[0];
    if (!original?.blob || originalImageRef.current.blob === original.blob) return undefined;
    let cancelled = false;
    const url = URL.createObjectURL(original.blob);
    const image = new Image();
    image.onload = () => {
      if (cancelled) {
        URL.revokeObjectURL(url);
        return;
      }
      if (originalImageRef.current.url) URL.revokeObjectURL(originalImageRef.current.url);
      originalImageRef.current = { blob: original.blob, url, image };
      setCompareTick((tick) => tick + 1);
    };
    image.onerror = () => URL.revokeObjectURL(url);
    image.src = url;
    return () => {
      cancelled = true;
    };
  }, [activeDoc, compareKind, compareShown]);

  // … or, in Compress and Export, the real encoded output on the right of the split.
  useEffect(() => {
    if (!compareShown || compareKind !== 'output' || !outputPreview.url) return undefined;
    if (previewImageRef.current.url === outputPreview.url) return undefined;
    let cancelled = false;
    const image = new Image();
    image.onload = () => {
      if (cancelled) return;
      previewImageRef.current = { url: outputPreview.url, image, docId: outputPreview.key };
      setCompareTick((tick) => tick + 1);
    };
    image.src = outputPreview.url;
    return () => {
      cancelled = true;
    };
  }, [compareKind, compareShown, outputPreview.key, outputPreview.url]);

  useEffect(() => () => {
    if (originalImageRef.current.url) URL.revokeObjectURL(originalImageRef.current.url);
  }, []);

  const [themeTick, setThemeTick] = useState(0);
  const themeRef = useRef(null);
  function stageColors() {
    if (themeRef.current?.tick === themeTick) return themeRef.current;
    const css = getComputedStyle(rootRef.current || document.documentElement);
    const read = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
    const checkerA = read('--checker-a', '#ffffff');
    const checkerB = read('--checker-b', '#ececee');
    const tile = document.createElement('canvas');
    tile.width = 16;
    tile.height = 16;
    const tileCtx = tile.getContext('2d');
    tileCtx.fillStyle = checkerA;
    tileCtx.fillRect(0, 0, 16, 16);
    tileCtx.fillStyle = checkerB;
    tileCtx.fillRect(0, 0, 8, 8);
    tileCtx.fillRect(8, 8, 8, 8);
    themeRef.current = {
      tick: themeTick,
      stage: read('--stage', '#f4f4f5'),
      dot: read('--border-strong', '#d4d4d8'),
      edge: read('--border-subtle', 'rgba(0,0,0,.08)'),
      checker: tile,
    };
    return themeRef.current;
  }

  function paintStage(ctx, width, height, currentView, colors) {
    ctx.fillStyle = colors.stage;
    ctx.fillRect(0, 0, width, height);
    // The dot grid is anchored to the image, so it pans and zooms together with it. Its spacing is a power of
    // two in image pixels chosen to stay 12–24–48 px on screen: the in-between dots fade in and out while you
    // zoom, so the density never jumps.
    const scale = Math.max(0.0001, currentView.scale);
    const level = Math.log2(24 / scale);
    const fine = 2 ** Math.floor(level) * scale;
    const fade = 1 - (level - Math.floor(level));
    const drawDots = (gap, alpha) => {
      if (alpha <= 0.02 || gap < 6) return;
      const ox = ((currentView.x % gap) + gap) % gap;
      const oy = ((currentView.y % gap) + gap) % gap;
      ctx.globalAlpha = alpha;
      for (let y = oy; y < height; y += gap) {
        for (let x = ox; x < width; x += gap) ctx.fillRect(x - 0.75, y - 0.75, 1.5, 1.5);
      }
    };
    ctx.save();
    ctx.fillStyle = colors.dot;
    drawDots(fine, fade);
    drawDots(fine * 2, 1);
    ctx.restore();
  }

  function paintBackdrop(ctx, rect, colors, shadow = true) {
    ctx.save();
    if (shadow) {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.22)';
      ctx.shadowBlur = 28;
      ctx.shadowOffsetY = 10;
    }
    ctx.fillStyle = colors.stage;
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.restore();
    ctx.save();
    const pattern = ctx.createPattern(colors.checker, 'repeat');
    ctx.translate(rect.x, rect.y);
    ctx.fillStyle = pattern;
    ctx.fillRect(0, 0, rect.w, rect.h);
    ctx.restore();
  }

  const drawCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const { width, height, dpr } = canvasSizeRef.current;
    if (!width || !height) return;
    const view = viewRef.current;
    const colors = stageColors();
    // The drawn view (x, y in CSS px, scale) for tests and debugging.
    canvas.dataset.view = `${view.x.toFixed(2)},${view.y.toFixed(2)},${view.scale.toFixed(6)}`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    paintStage(ctx, width, height, view, colors);

    const image = activeImageRef.current;
    if (!activeDoc || !activeVersion || !image) {
      return;
    }
    const imageRect = { x: view.x, y: view.y, w: image.width * view.scale, h: image.height * view.scale };
    paintBackdrop(ctx, imageRect, colors);

    ctx.save();
    ctx.imageSmoothingEnabled = view.scale < 2;
    drawLayeredDocument(ctx, activeDoc, image, view, {
      selectedElementId,
      skipElementId: editingTextId,
      adjustments,
    });
    ctx.restore();

    if (Number(adjustments.sharpen) > 0) {
      const physicalWidth = Math.max(1, Math.round(width * dpr));
      const physicalHeight = Math.max(1, Math.round(height * dpr));
      const pixels = ctx.getImageData(0, 0, physicalWidth, physicalHeight);
      sharpenImageData(pixels, Number(adjustments.sharpen) / 100);
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.putImageData(pixels, 0, 0);
      ctx.restore();
    }

    if (compareShown) {
      const split = peek ? 1 : clamp(Number(compare.split) || 0.5, 0, 1);
      const lineX = Math.round(width * split);
      if (compareKind === 'output') {
        const after = previewImageRef.current.docId === activeDoc.id ? previewImageRef.current.image : null;
        if (after && lineX < width) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(lineX, 0, width - lineX, height);
          ctx.clip();
          paintBackdrop(ctx, imageRect, colors, false);
          ctx.imageSmoothingEnabled = view.scale < 2;
          ctx.drawImage(after, imageRect.x, imageRect.y, imageRect.w, imageRect.h);
          ctx.restore();
        }
      } else {
        const before = originalImageRef.current.blob === activeDoc.versions[0]?.blob ? originalImageRef.current.image : null;
        if (before && lineX > 0) {
          const bw = before.naturalWidth || before.width || 1;
          const bh = before.naturalHeight || before.height || 1;
          const fit = Math.min(imageRect.w / bw, imageRect.h / bh);
          const beforeRect = {
            w: bw * fit,
            h: bh * fit,
            x: imageRect.x + (imageRect.w - bw * fit) / 2,
            y: imageRect.y + (imageRect.h - bh * fit) / 2,
          };
          ctx.save();
          ctx.beginPath();
          ctx.rect(0, 0, lineX, height);
          ctx.clip();
          paintStage(ctx, width, height, view, colors);
          paintBackdrop(ctx, beforeRect, colors);
          ctx.imageSmoothingEnabled = fit * 1 < 2;
          ctx.drawImage(before, beforeRect.x, beforeRect.y, beforeRect.w, beforeRect.h);
          ctx.restore();
        }
      }
    }

    if (strokeDraft?.points?.length) {
      drawStroke(ctx, strokeDraft.points, strokeDraft, view);
    }

    if (shapeDraft) {
      drawElement(ctx, shapeDraft, view, { selected: true });
    }

    if (ocrState.overlay !== 'off' && ocrState.boxes.length) {
      drawOcrBoxes(ctx, ocrState.boxes, view, ocrState.overlay);
    }

    if (activeTool === 'crop' && cropRect) {
      drawCropOverlay(ctx, cropRect, image, view, width, height);
      canvas.dataset.crop = [cropRect.x, cropRect.y, cropRect.w, cropRect.h].map((value) => Math.round(value)).join(',');
    } else if (canvas.dataset.crop) {
      delete canvas.dataset.crop;
    }

    ctx.save();
    ctx.strokeStyle = colors.edge;
    ctx.lineWidth = 1;
    ctx.strokeRect(view.x - 0.5, view.y - 0.5, imageRect.w + 1, imageRect.h + 1);
    ctx.restore();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDoc, activeElements, activeTool, activeVersion, adjustments, canvasSize, compare.split, compareKind, compareShown, compareTick, cropRect, editingTextId, ocrState.boxes, ocrState.overlay, peek, selectedElementId, shapeDraft, strokeDraft, themeTick, view]);
  drawNowRef.current = drawCanvas;

  useEffect(() => {
    drawCanvas();
  }, [drawCanvas, imageTick]);

  useEffect(() => {
    const onTheme = () => setThemeTick((tick) => tick + 1);
    document.addEventListener('oo-theme-change', onTheme);
    window.addEventListener('fw-theme-change', onTheme);
    return () => {
      document.removeEventListener('oo-theme-change', onTheme);
      window.removeEventListener('fw-theme-change', onTheme);
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.code === 'Space') {
        spaceDownRef.current = true;
        if (event.target === document.body) event.preventDefault();
      }
      if (event.defaultPrevented) return;
      const inField = event.target?.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable=""]');
      if (inField) return;
      const key = event.key.toLowerCase();
      const mod = event.ctrlKey || event.metaKey;
      if (mod && key === 'z') {
        event.preventDefault();
        if (event.shiftKey) void redo();
        else void undo();
      } else if (mod && key === 'y') {
        event.preventDefault();
        void redo();
      } else if (mod && key === 'o') {
        event.preventDefault();
        fileInputRef.current?.click();
      } else if (mod && key === 's') {
        event.preventDefault();
        downloadCurrent();
      } else if (key === 'escape') {
        // Popovers close themselves first (capture phase). Then: drop a stroke, leave a tool, close the
        // mobile panel.
        setChromeMenu('');
        setStrokeDraft(null);
        if (activeTool !== 'pan') setActiveTool('pan');
        else if (panelOpen) setPanelOpen(false);
      } else if (key === 'enter' && activeTool === 'crop' && cropRect && !event.target?.closest?.('button, a, [role="button"], [role="tab"]')) {
        // Enter applies the crop (a focused button handles its own Enter).
        event.preventDefault();
        void applyCrop();
      } else if ((key === 'delete' || key === 'backspace') && selectedElementId && !editingTextId && !mod) {
        event.preventDefault();
        deleteElement(selectedElementId);
      } else if (mod || event.altKey) {
        // Single-letter tools never fire with a modifier (Ctrl+C copies, Ctrl+P prints).
      } else if (event.key === '\\') {
        if (!event.repeat && compareAvailable) setPeek(true);
      } else if (key === 'v') chooseCanvasTool('pan');
      else if (key === 'c') chooseCanvasTool('crop');
      else if (key === 'b') chooseCanvasTool('brush');
      else if (key === 'p') chooseCanvasTool('pencil');
      else if (key === 'e') chooseCanvasTool('eraser');
      else if (key === 'g') chooseCanvasTool('fill');
      else if (key === 'i') chooseCanvasTool('eyedrop');
      else if (key === 't') chooseCanvasTool('text');
      else if (key === '+' || key === '=') zoomBy(1.18);
      else if (key === '-') zoomBy(1 / 1.18);
      else if (key === '0') fitView();
    };
    const onKeyUp = (event) => {
      if (event.code === 'Space') spaceDownRef.current = false;
      if (event.key === '\\') setPeek(false);
    };
    const onBlur = () => setPeek(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  });

  function drawStroke(ctx, points, stroke, nextView) {
    if (!points.length) return;
    ctx.save();
    ctx.lineCap = stroke.tool === 'pencil' ? 'butt' : 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = stroke.tool === 'eraser' ? 'rgba(255, 255, 255, 0.82)' : stroke.color;
    ctx.lineWidth = Math.max(1, stroke.size * nextView.scale);
    ctx.globalAlpha = stroke.opacity;
    ctx.beginPath();
    points.forEach((point, index) => {
      const screen = imageToCanvasPoint(point, nextView);
      if (index === 0) ctx.moveTo(screen.x, screen.y);
      else ctx.lineTo(screen.x, screen.y);
    });
    ctx.stroke();
    ctx.restore();
  }

  function drawOcrBoxes(ctx, boxes, nextView, mode) {
    const colors = {
      words: 'rgba(21, 128, 61, 0.9)',
      lines: 'rgba(37, 99, 235, 0.9)',
      blocks: 'rgba(22, 163, 74, 0.9)',
    };
    const color = colors[mode] || colors.words;
    ctx.save();
    ctx.lineWidth = mode === 'words' ? 1 : 2;
    ctx.strokeStyle = color;
    ctx.fillStyle = color.replace('0.9', '0.1');
    boxes.forEach((box) => {
      const a = imageToCanvasPoint({ x: box.x0, y: box.y0 }, nextView);
      const b = imageToCanvasPoint({ x: box.x1, y: box.y1 }, nextView);
      ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
      ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
    });
    ctx.restore();
  }

  function drawCropOverlay(ctx, rect, image, nextView, width, height) {
    const r = fitRectToImage(rect, image.width, image.height);
    const a = imageToCanvasPoint({ x: r.x, y: r.y }, nextView);
    const b = imageToCanvasPoint({ x: r.x + r.w, y: r.y + r.h }, nextView);
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    const w = Math.abs(b.x - a.x);
    const h = Math.abs(b.y - a.y);
    ctx.save();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.rect(x, y, w, h);
    ctx.fill('evenodd');
    ctx.strokeStyle = '#15803d';
    ctx.lineWidth = 2;
    ctx.strokeRect(x, y, w, h);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.78)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 3; i += 1) {
      const gx = x + (w * i) / 3;
      const gy = y + (h * i) / 3;
      ctx.beginPath();
      ctx.moveTo(gx, y);
      ctx.lineTo(gx, y + h);
      ctx.moveTo(x, gy);
      ctx.lineTo(x + w, gy);
      ctx.stroke();
    }
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#15803d';
    cropHandles(r, nextView).forEach((handle) => {
      ctx.beginPath();
      ctx.roundRect(handle.x - 5, handle.y - 5, 10, 10, 3);
      ctx.fill();
      ctx.stroke();
    });
    ctx.restore();
  }

  function cropHandles(rect, nextView = view) {
    const points = {
      nw: { x: rect.x, y: rect.y },
      n: { x: rect.x + rect.w / 2, y: rect.y },
      ne: { x: rect.x + rect.w, y: rect.y },
      e: { x: rect.x + rect.w, y: rect.y + rect.h / 2 },
      se: { x: rect.x + rect.w, y: rect.y + rect.h },
      s: { x: rect.x + rect.w / 2, y: rect.y + rect.h },
      sw: { x: rect.x, y: rect.y + rect.h },
      w: { x: rect.x, y: rect.y + rect.h / 2 },
    };
    return Object.entries(points).map(([id, point]) => ({ id, ...imageToCanvasPoint(point, nextView) }));
  }

  function screenPoint(event) {
    const rect = canvasRef.current.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function zoomAt(point, nextScaleOrUpdater) {
    setViewLive((previous) => {
      const wantedScale = typeof nextScaleOrUpdater === 'function'
        ? nextScaleOrUpdater(previous.scale)
        : nextScaleOrUpdater;
      const scale = clamp(wantedScale, 0.03, 24);
      const ratio = scale / previous.scale;
      return {
        scale,
        x: point.x - (point.x - previous.x) * ratio,
        y: point.y - (point.y - previous.y) * ratio,
      };
    });
  }

  function visibleCenter() {
    const area = visibleStage();
    return { x: area.x + area.width / 2, y: area.y + area.height / 2 };
  }

  function zoomBy(factor) {
    zoomAt(visibleCenter(), (scale) => scale * factor);
  }

  // Presets and "100 %" zoom around the middle of the visible stage (they used to keep the image's top-left
  // corner fixed, which threw the image off-screen).
  function zoomTo(scale) {
    zoomAt(visibleCenter(), scale);
    setChromeMenu('');
  }

  function handleWheel(event) {
    if (!activeDoc) return;
    event.preventDefault();
    const point = screenPoint(event);
    const wheelUnit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvasSize.height : 1;
    const dx = event.deltaX * wheelUnit;
    const dy = event.deltaY * wheelUnit;
    if (event.ctrlKey || event.metaKey) {
      const factor = clamp(Math.exp(-dy * 0.002), 0.7, 1.45);
      zoomAt(point, (scale) => scale * factor);
      return;
    }
    if (wheelModeRef.current === 'zoom' && !event.shiftKey) {
      // A wheel notch (±100) zooms by about 1.2×; line- and page-based wheels report small deltas.
      const notch = event.deltaMode === 1 ? event.deltaY * 33 : event.deltaMode === 2 ? event.deltaY * 400 : event.deltaY;
      const factor = Math.exp(-clamp(notch, -50, 50) * 0.0036);
      zoomAt(point, (scale) => scale * factor);
      return;
    }
    // Shift+wheel moves sideways (browsers may already have swapped the axis).
    const sideways = event.shiftKey && Math.abs(dx) < 1;
    setViewLive((previous) => ({
      ...previous,
      x: previous.x - (sideways ? dy : dx),
      y: previous.y - (event.shiftKey ? 0 : dy),
    }));
  }

  wheelHandlerRef.current = handleWheel;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const onWheel = (event) => wheelHandlerRef.current?.(event);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, []);

  function inlineTextStyle(element) {
    const ctx = canvasRef.current?.getContext('2d');
    const bounds = ctx ? measureTextElement(ctx, element) : {
      x: element.x,
      y: element.y,
      w: Number(element.w) || 220,
      h: (Number(element.fontSize) || 36) * textLines(element.text).length,
    };
    return {
      left: `${view.x + bounds.x * view.scale}px`,
      top: `${view.y + bounds.y * view.scale}px`,
      width: `${Math.max(80, bounds.w * view.scale)}px`,
      minHeight: `${Math.max(36, bounds.h * view.scale)}px`,
      font: textFont(element, view.scale),
      lineHeight: `${(Number(element.fontSize) || 36) * (Number(element.lineHeight) || 1.08) * view.scale}px`,
      color: element.color || '#ffffff',
      textAlign: element.textAlign || 'center',
      WebkitTextStroke: `${Math.max(0, (Number(element.textStrokeWidth) || 0) * view.scale)}px ${element.textStroke || '#000000'}`,
      textShadow: 'none',
      opacity: clamp(Number(element.opacity ?? 100) / 100, 0, 1),
    };
  }

  // Touch needs a larger dead zone than a mouse before a press becomes a drag.
  function tapSlop(pointerType) {
    return pointerType === 'touch' ? 8 : pointerType === 'pen' ? 4 : 3;
  }

  // Drop whatever a single pointer started when a second finger turns the gesture into a pinch, so zooming
  // never moves the crop box, leaves a half-drawn shape or drags an element.
  function cancelSinglePointerAction(state) {
    if (!state) return;
    if (state.mode === 'crop' && state.initial) setCropRect(state.initial);
    if (state.mode === 'shape') setShapeDraft(null);
    if (state.mode === 'element-move' && state.moved) {
      patchElement(state.id, { x: state.initial.x, y: state.initial.y }, { history: false });
    }
    if (state.mode === 'stroke') setStrokeDraft(null);
  }

  // Double-tap (or double-click with Pan) toggles between Fit and a closer look at the tapped point.
  const lastTapRef = useRef(null);
  const lastTextTapRef = useRef(null);
  function registerTap(point, pointerType) {
    const now = performance.now();
    const last = lastTapRef.current;
    if (last && now - last.time < 320 && Math.hypot(point.x - last.x, point.y - last.y) < (pointerType === 'touch' ? 32 : 8)) {
      lastTapRef.current = null;
      toggleTapZoom(point);
      return true;
    }
    lastTapRef.current = { time: now, x: point.x, y: point.y };
    return false;
  }

  function toggleTapZoom(point) {
    const image = activeImageRef.current;
    if (!image) return;
    const current = viewRef.current;
    const area = visibleStage();
    const fitScale = Math.min(area.width / image.width, area.height / image.height, 1);
    if (!fitModeRef.current && current.scale > fitScale * 1.15) {
      fitView(image);
      return;
    }
    const target = clamp(Math.max(fitScale * 2.5, Math.min(1, fitScale * 4)), 0.03, 24);
    zoomAt(point, target);
  }

  // The crop hover cursor is set inline; any other tool goes back to its class cursor.
  useEffect(() => {
    if (activeTool !== 'crop' && canvasRef.current) canvasRef.current.style.cursor = '';
  }, [activeTool]);

  function handlePointerDown(event) {
    const canvas = canvasRef.current;
    canvas.focus();
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // Browser emulation can dispatch pointer events without an active OS pointer.
    }
    const point = screenPoint(event);
    pointerMapRef.current.set(event.pointerId, point);
    event.preventDefault();

    if (pointerMapRef.current.size >= 2) {
      if (pointerMapRef.current.size > 2) return;
      cancelSinglePointerAction(pointerStateRef.current);
      lastTapRef.current = null;
      const [a, b] = Array.from(pointerMapRef.current.values());
      pointerStateRef.current = {
        mode: 'pinch',
        distance: Math.max(1, distance(a, b)),
        center: midpoint(a, b),
        view: { ...viewRef.current },
      };
      return;
    }

    if (!activeDoc || !activeImageRef.current) return;
    const pointerType = event.pointerType || 'mouse';
    const touch = pointerType === 'touch';
    const panIntent = activeTool === 'pan' || spaceDownRef.current || event.button === 1;
    if (panIntent) {
      pointerStateRef.current = { mode: 'pan', origin: viewRef.current, start: point, tap: activeTool === 'pan', pointerType };
      return;
    }

    const currentView = viewRef.current;
    const imagePoint = canvasToImagePoint(point, currentView);
    const image = activeImageRef.current;
    const inside = imagePoint.x >= 0 && imagePoint.y >= 0 && imagePoint.x <= image.width && imagePoint.y <= image.height;
    // On touch, one finger outside the image always pans (there is no Space or middle button).
    if (!inside && activeTool !== 'crop' && activeTool !== 'select') {
      if (touch) pointerStateRef.current = { mode: 'pan', origin: viewRef.current, start: point, tap: true, pointerType };
      return;
    }
    const imageTolerance = (touch ? 20 : 12) / Math.max(currentView.scale, 0.01);
    const hitElementAtPoint = hitElement(canvas.getContext('2d'), activeHitElements, imagePoint, imageTolerance);

    if (activeTool === 'select') {
      if (hitElementAtPoint) {
        setSelectedElementId(hitElementAtPoint.id);
        // Double-click or double-tap on text edits it (touch pointer events carry no click count).
        const lastTextTap = lastTextTapRef.current;
        const now = performance.now();
        const repeatTap = lastTextTap?.id === hitElementAtPoint.id && now - lastTextTap.time < 400;
        lastTextTapRef.current = hitElementAtPoint.type === 'text' ? { id: hitElementAtPoint.id, time: now } : null;
        if (hitElementAtPoint.type === 'text' && (event.detail > 1 || repeatTap)) {
          lastTextTapRef.current = null;
          setEditingTextId(hitElementAtPoint.id);
          return;
        }
        pointerStateRef.current = {
          mode: 'element-move',
          id: hitElementAtPoint.id,
          start: imagePoint,
          startScreen: point,
          initial: hitElementAtPoint,
          pointerType,
          moved: false,
        };
      } else {
        setSelectedElementId(null);
        setEditingTextId(null);
        if (touch) pointerStateRef.current = { mode: 'pan', origin: viewRef.current, start: point, tap: true, pointerType };
      }
      return;
    }

    // Tap tools act on release for touch, so the first finger of a pinch (or a pan) never fills, samples or
    // adds text. A mouse or pen still acts on press.
    if (touch && (activeTool === 'text' || activeTool === 'fill' || activeTool === 'eyedrop')) {
      pointerStateRef.current = { mode: 'tap', tool: activeTool, start: point, origin: currentView, imagePoint, hit: hitElementAtPoint, pointerType };
      return;
    }

    if (activeTool === 'text') {
      if (hitElementAtPoint?.type === 'text') {
        setSelectedElementId(hitElementAtPoint.id);
        setEditingTextId(hitElementAtPoint.id);
        return;
      }
      applyText(imagePoint);
      return;
    }

    if (activeTool === 'shape') {
      const draft = {
        id: uid(),
        type: 'shape',
        name: SHAPE_KINDS.find((item) => item.value === settings.shapeKind)?.label || 'Shape',
        shape: settings.shapeKind || 'rect',
        x: imagePoint.x,
        y: imagePoint.y,
        w: 1,
        h: 1,
        stroke: settings.shapeStroke || settings.stroke,
        fill: settings.shapeFillEnabled ? settings.shapeFill : 'transparent',
        strokeWidth: Number(settings.shapeStrokeWidth) || 4,
        opacity: Number(settings.opacity) || 100,
      };
      pointerStateRef.current = { mode: 'shape', start: imagePoint, draft };
      setShapeDraft(draft);
      setSelectedElementId(draft.id);
      return;
    }

    if (activeTool === 'brush' || activeTool === 'pencil' || activeTool === 'eraser') {
      const draft = {
        tool: activeTool,
        points: [imagePoint],
        color: settings.stroke,
        size: activeTool === 'pencil' ? 1 : Number(settings.size) || 8,
        opacity: clamp(Number(settings.opacity) / 100, 0, 1),
      };
      pointerStateRef.current = { mode: 'stroke', draft };
      setStrokeDraft(draft);
      return;
    }

    if (activeTool === 'crop') {
      const current = cropRect || {
        x: image.width * 0.1,
        y: image.height * 0.1,
        w: image.width * 0.8,
        h: image.height * 0.8,
      };
      const hit = hitCrop(point, current, pointerType);
      if (hit === 'outside') {
        // Outside the box: a finger pans the view; a mouse or pen may draw a new box, but only once it
        // really drags. A plain tap or click never changes the box.
        pointerStateRef.current = touch
          ? { mode: 'pan', origin: viewRef.current, start: point, tap: true, pointerType }
          : { mode: 'crop', hit: 'new', start: imagePoint, startScreen: point, initial: current, armed: false, pointerType };
        return;
      }
      pointerStateRef.current = {
        mode: 'crop',
        hit,
        start: imagePoint,
        startScreen: point,
        initial: current,
        armed: false,
        pointerType,
      };
      return;
    }

    if (activeTool === 'fill') {
      void applyFill(imagePoint);
      return;
    }

    if (activeTool === 'eyedrop') {
      void pickColor(imagePoint);
    }
  }

  function handlePointerMove(event) {
    if (!pointerMapRef.current.has(event.pointerId)) {
      if (activeTool === 'crop' && event.pointerType !== 'touch') updateCropCursor(screenPoint(event), event.pointerType);
      return;
    }
    const point = screenPoint(event);
    pointerMapRef.current.set(event.pointerId, point);
    const state = pointerStateRef.current;

    if (state?.mode === 'pinch') {
      if (pointerMapRef.current.size < 2) return;
      const [a, b] = Array.from(pointerMapRef.current.values());
      const nextCenter = midpoint(a, b);
      const nextDistance = Math.max(1, distance(a, b));
      const currentView = viewRef.current;
      const nextScale = clamp(currentView.scale * (nextDistance / Math.max(1, state.distance)), 0.03, 24);
      const ratio = nextScale / currentView.scale;
      // The image point under the fingers' previous midpoint follows the midpoint: pinch zooms and the two
      // fingers pan at the same time.
      const nextView = setViewLive({
        scale: nextScale,
        x: nextCenter.x - (state.center.x - currentView.x) * ratio,
        y: nextCenter.y - (state.center.y - currentView.y) * ratio,
      });
      pointerStateRef.current = { ...state, distance: nextDistance, center: nextCenter, view: nextView };
      event.preventDefault();
      return;
    }

    if (state?.mode === 'tap') {
      if (Math.hypot(point.x - state.start.x, point.y - state.start.y) <= tapSlop(state.pointerType)) return;
      // The finger moved: this is a pan, not a tap.
      pointerStateRef.current = { mode: 'pan', origin: state.origin, start: state.start, tap: false, pointerType: state.pointerType };
    }

    const current = pointerStateRef.current;
    if (current?.mode === 'pan') {
      const dx = point.x - current.start.x;
      const dy = point.y - current.start.y;
      const moved = current.moved || Math.hypot(dx, dy) > tapSlop(current.pointerType);
      pointerStateRef.current = { ...current, moved };
      const { origin } = current;
      setViewLive({ ...origin, x: origin.x + dx, y: origin.y + dy }, { immediate: event.type === 'pointerup' });
      event.preventDefault();
      return;
    }

    if (current?.mode === 'element-move') {
      if (!current.moved && Math.hypot(point.x - current.startScreen.x, point.y - current.startScreen.y) <= tapSlop(current.pointerType)) return;
      if (!current.moved) pointerStateRef.current = { ...current, moved: true };
      const imagePoint = canvasToImagePoint(point, viewRef.current);
      const dx = imagePoint.x - current.start.x;
      const dy = imagePoint.y - current.start.y;
      patchElement(current.id, {
        x: current.initial.x + dx,
        y: current.initial.y + dy,
      }, { history: false });
      return;
    }

    if (current?.mode === 'shape') {
      const imagePoint = canvasToImagePoint(point, viewRef.current);
      const next = {
        ...current.draft,
        w: imagePoint.x - current.start.x,
        h: imagePoint.y - current.start.y,
      };
      pointerStateRef.current = { ...current, draft: next };
      setShapeDraft(next);
      return;
    }

    if (current?.mode === 'stroke') {
      const imagePoint = canvasToImagePoint(point, viewRef.current);
      const draft = { ...current.draft, points: [...current.draft.points, imagePoint] };
      pointerStateRef.current = { ...current, draft };
      setStrokeDraft(draft);
      return;
    }

    if (current?.mode === 'crop') {
      const image = activeImageRef.current;
      if (!image) return;
      if (!current.armed) {
        if (Math.hypot(point.x - current.startScreen.x, point.y - current.startScreen.y) <= tapSlop(current.pointerType)) return;
        pointerStateRef.current = { ...current, armed: true };
      }
      const imagePoint = canvasToImagePoint(point, viewRef.current);
      const next = updateCropDrag(current, imagePoint, image.width, image.height);
      setCropRect(next);
    }
  }

  function handlePointerUp(event) {
    const last = pointerMapRef.current.get(event.pointerId);
    if (!last) return;
    const cancelled = event.type === 'pointercancel';
    const point = screenPoint(event);
    // Touch input can deliver its final coordinates only on release. Apply that
    // sample before ending the gesture, including the tap-to-pan threshold.
    const finishPan = pointerStateRef.current?.mode === 'pan' && pointerStateRef.current.moved;
    if (!cancelled && (finishPan || point.x !== last.x || point.y !== last.y)) handlePointerMove(event);
    const state = pointerStateRef.current;
    pointerMapRef.current.delete(event.pointerId);
    if (state?.mode === 'pinch') {
      if (pointerMapRef.current.size === 1) {
        const last = Array.from(pointerMapRef.current.values())[0];
        pointerStateRef.current = { mode: 'pan', origin: viewRef.current, start: last, moved: true, tap: false, pointerType: 'touch' };
      } else if (pointerMapRef.current.size === 0) {
        pointerStateRef.current = null;
      }
      return;
    }
    if (state?.mode === 'tap') {
      pointerStateRef.current = null;
      if (cancelled) return;
      if (state.tool === 'text') {
        if (state.hit?.type === 'text') {
          setSelectedElementId(state.hit.id);
          setEditingTextId(state.hit.id);
        } else {
          applyText(state.imagePoint);
        }
      } else if (state.tool === 'fill') {
        void applyFill(state.imagePoint);
      } else if (state.tool === 'eyedrop') {
        void pickColor(state.imagePoint);
      }
      return;
    }
    if (state?.mode === 'pan') {
      if (pointerMapRef.current.size === 0) pointerStateRef.current = null;
      if (!cancelled && state.tap && !state.moved && point) registerTap(point, state.pointerType);
      return;
    }
    if (state?.mode === 'shape') {
      const rect = normalizeRect(state.draft);
      pointerStateRef.current = null;
      setShapeDraft(null);
      if (!cancelled && Math.max(rect.w, rect.h) > 4) {
        const element = { ...state.draft, ...rect };
        updateActiveElements((elements) => [...elements, element]);
        setSelectedElementId(element.id);
        setActiveTool('select');
      }
      return;
    }
    if (state?.mode === 'element-move' && state.moved) {
      commitActiveState('moved element');
    }
    if (state?.mode === 'stroke' && state.draft.points.length > 1 && !cancelled) {
      const draft = state.draft;
      pointerStateRef.current = null;
      setStrokeDraft(null);
      void applyStroke(draft);
      return;
    }
    if (state?.mode === 'stroke') setStrokeDraft(null);
    if (pointerMapRef.current.size === 0) pointerStateRef.current = null;
  }

  // Which part of the crop box a pointer is over: the inner area moves it, the 4 corners and 4 edges resize
  // it (finger-sized targets on touch), everything else is 'outside'.
  function hitCrop(screen, rect, pointerType = 'mouse') {
    const touch = pointerType === 'touch';
    const radius = touch ? 24 : 12;
    const tolerance = touch ? 16 : 8;
    const currentView = viewRef.current;
    const a = imageToCanvasPoint({ x: rect.x, y: rect.y }, currentView);
    const b = imageToCanvasPoint({ x: rect.x + rect.w, y: rect.y + rect.h }, currentView);
    const left = Math.min(a.x, b.x);
    const right = Math.max(a.x, b.x);
    const top = Math.min(a.y, b.y);
    const bottom = Math.max(a.y, b.y);
    const insetX = Math.min(tolerance, (right - left) * 0.25);
    const insetY = Math.min(tolerance, (bottom - top) * 0.25);
    if (screen.x > left + insetX && screen.x < right - insetX && screen.y > top + insetY && screen.y < bottom - insetY) {
      return 'move';
    }
    const corners = [
      { id: 'nw', x: left, y: top },
      { id: 'ne', x: right, y: top },
      { id: 'se', x: right, y: bottom },
      { id: 'sw', x: left, y: bottom },
    ].map((corner) => ({ ...corner, d: Math.hypot(corner.x - screen.x, corner.y - screen.y) }))
      .sort((p, q) => p.d - q.d);
    if (corners[0].d <= radius) return corners[0].id;
    const withinX = screen.x >= left - tolerance && screen.x <= right + tolerance;
    const withinY = screen.y >= top - tolerance && screen.y <= bottom + tolerance;
    let vertical = '';
    let horizontal = '';
    if (withinX && Math.abs(screen.y - top) <= tolerance) vertical = 'n';
    else if (withinX && Math.abs(screen.y - bottom) <= tolerance) vertical = 's';
    if (withinY && Math.abs(screen.x - left) <= tolerance) horizontal = 'w';
    else if (withinY && Math.abs(screen.x - right) <= tolerance) horizontal = 'e';
    if (vertical || horizontal) return `${vertical}${horizontal}`;
    if (screen.x >= left && screen.x <= right && screen.y >= top && screen.y <= bottom) return 'move';
    return 'outside';
  }

  function updateCropCursor(point, pointerType) {
    const canvas = canvasRef.current;
    const image = activeImageRef.current;
    if (!canvas || !image || !cropRect) return;
    const cursor = CROP_CURSORS[hitCrop(point, cropRect, pointerType)] || '';
    if (canvas.style.cursor !== cursor) canvas.style.cursor = cursor;
  }

  function updateCropDrag(state, point, imageWidth, imageHeight) {
    const selectedRatio = cropAspectRatio(settings.cropAspect, imageWidth, imageHeight);
    return cropDragRect({
      hit: state.hit,
      start: state.start,
      point,
      initial: state.initial,
      ratio: selectedRatio ? Math.max(0.01, selectedRatio) : null,
      minSize: Math.max(4, 12 / viewRef.current.scale),
    }, imageWidth, imageHeight);
  }

  async function renderDocumentCanvas(doc, options = {}) {
    const version = currentVersion(doc);
    if (!doc || !version) throw new Error('Open an image first.');
    const image = doc.id === loadedDocIdRef.current && doc.currentUrl === loadedImageUrlRef.current && activeImageRef.current
      ? activeImageRef.current
      : await loadImage(doc.currentUrl);
    const off = document.createElement('canvas');
    off.width = version.width;
    off.height = version.height;
    const ctx = off.getContext('2d');
    if (options.includeElements) {
      drawLayeredDocument(ctx, doc, image, { x: 0, y: 0, scale: 1 });
    } else {
      ctx.drawImage(image, 0, 0, off.width, off.height);
    }
    return off;
  }

  async function createOutput(doc, options) {
    const mime = options.mime || 'image/png';
    const quality = clamp(Number(options.quality) || 0.92, 0.01, 1);
    if (options.metadataMode === 'preserve' && canPreserveOriginal(doc, mime)) {
      return { blob: doc.versions[0].blob, quality: null, preserved: true };
    }
    // An untouched PNG saved as PNG: drop its metadata chunks from the original bytes instead of re-encoding the
    // same pixels, which browsers write several times larger.
    if (mime === 'image/png' && canPreserveOriginal(doc, mime)) {
      const stripped = stripPngMetadata(await doc.versions[0].blob.arrayBuffer());
      if (stripped) return { blob: new Blob([stripped], { type: 'image/png' }), quality: null, preserved: false };
    }
    const canvas = options.canvas || await renderDocumentCanvas(doc, { includeElements: options.includeElements });
    const encode = (nextQuality) => exportCanvasToBlob(canvas, mime, nextQuality);
    const targetBytes = Number(options.targetKb) * 1024;
    if (isLossyMime(mime) && targetBytes > 0) {
      const result = await encodeForTarget(encode, targetBytes);
      return { ...result, preserved: false };
    }
    const blob = await encode(quality);
    // An untouched JPEG saved as JPEG: its own bytes without metadata when a re-encode would not be smaller (at the
    // default 92 % it was about a fifth larger than the original).
    if (mime === 'image/jpeg' && canPreserveOriginal(doc, mime)) {
      const stripped = stripJpegMetadata(await doc.versions[0].blob.arrayBuffer());
      if (stripped && stripped.length <= blob.size) return { blob: new Blob([stripped], { type: mime }), quality: null, preserved: false, original: true };
    }
    return { blob, quality, preserved: false };
  }

  async function renderResizedCanvas(doc, size, includeElements) {
    const source = await renderDocumentCanvas(doc, { includeElements: false });
    const resizedBase = document.createElement('canvas');
    resizedBase.width = size.width;
    resizedBase.height = size.height;
    const resizedCtx = resizedBase.getContext('2d');
    resizedCtx.imageSmoothingEnabled = true;
    resizedCtx.imageSmoothingQuality = 'high';
    resizedCtx.drawImage(source, 0, 0, size.width, size.height);
    if (!includeElements) return resizedBase;

    const composite = document.createElement('canvas');
    composite.width = size.width;
    composite.height = size.height;
    const compositeCtx = composite.getContext('2d');
    const nextElements = scaledElements(doc, size);
    drawLayeredDocument(compositeCtx, {
      ...doc,
      elements: nextElements,
      layerOrder: reconcileLayerOrder(doc.layerOrder, nextElements),
    }, resizedBase, { x: 0, y: 0, scale: 1 });
    return composite;
  }

  async function resizedEditorDocument(doc, size) {
    const canvas = await renderResizedCanvas(doc, size, false);
    const blob = await canvasToBlob(canvas, 'image/png');
    const nextElements = scaledElements(doc, size);
    return documentWithVersion(doc, blob, `resized ${size.width}x${size.height}`, null, nextElements);
  }

  async function documentWithVersion(doc, blob, label, title = null, nextElements = null) {
    const decoded = await decodeBlob(blob);
    const elements = nextElements || doc.elements || [];
    const nextTitle = title || doc.title;
    const version = versionWithDocumentState({
      blob,
      label,
      width: decoded.width,
      height: decoded.height,
      mime: blob.type || 'image/png',
      size: blob.size || 0,
    }, doc, {
      title: nextTitle,
      elements,
      layerOrder: reconcileLayerOrder(doc.layerOrder, elements),
    });
    return restoreDocumentState({
      ...doc,
      title: nextTitle,
      versions: appendVersion(doc.versions, version, MAX_VERSIONS),
      currentUrl: decoded.url,
      elements,
      layerOrder: reconcileLayerOrder(doc.layerOrder, elements),
    }, version);
  }

  async function withImageCanvas(callback, options = {}) {
    if (!activeDoc || !activeVersion) throw new Error('Open an image first.');
    const off = await renderDocumentCanvas(activeDoc, options);
    return callback(off, off.getContext('2d'), activeImageRef.current);
  }

  async function pushVersion(blob, label, title = null, nextElements = null) {
    if (!activeDoc || closedDocIdsRef.current.has(activeDoc.id)) return;
    const nextDoc = await documentWithVersion(activeDoc, blob, label, title, nextElements);
    if (closedDocIdsRef.current.has(activeDoc.id)) {
      URL.revokeObjectURL(nextDoc.currentUrl);
      return;
    }
    setDocs((previous) => previous.map((doc) => (doc.id === activeDoc.id ? nextDoc : doc)));
    setRedoMap((previous) => ({ ...previous, [activeDoc.id]: [] }));
    persistDocLater(nextDoc);
    void persistOrder(docs.map((doc) => (doc.id === activeDoc.id ? nextDoc : doc)), activeDoc.id);
  }

  async function applyStroke(draft) {
    try {
      const blob = await withImageCanvas(async (off, ctx) => {
        ctx.save();
        ctx.lineCap = draft.tool === 'pencil' ? 'butt' : 'round';
        ctx.lineJoin = 'round';
        ctx.lineWidth = draft.size;
        ctx.globalAlpha = draft.opacity;
        if (draft.tool === 'eraser') {
          ctx.globalCompositeOperation = 'destination-out';
          ctx.strokeStyle = 'rgba(0,0,0,1)';
        } else {
          ctx.strokeStyle = draft.color;
        }
        ctx.beginPath();
        draft.points.forEach((point, index) => {
          const x = clamp(point.x, 0, off.width);
          const y = clamp(point.y, 0, off.height);
          if (index === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.restore();
        return canvasToBlob(off, 'image/png');
      });
      await pushVersion(blob, draft.tool === 'eraser' ? 'erased' : 'painted');
    } catch (error) {
      console.error('[image-workbench] stroke failed', error);
      showToast(error.message || 'Could not paint on image', 'error');
    }
  }

  function applyText(point) {
    if (!activeDoc || !activeVersion) return;
    const element = {
      id: uid(),
      type: 'text',
      name: 'Text',
      x: clamp(point.x, 0, activeVersion.width - 1),
      y: clamp(point.y, 0, activeVersion.height - 1),
      w: Math.min(520, Math.max(180, activeVersion.width * 0.35)),
      text: settings.text || 'Text',
      color: settings.stroke,
      fontSize: Number(settings.fontSize) || 36,
      fontFamily: settings.fontFamily || TEXT_FONTS[0].value,
      fontWeight: settings.fontWeight || '900',
      textAlign: settings.textAlign || 'center',
      textStroke: settings.textStroke || '#000000',
      textStrokeWidth: Number(settings.textStrokeWidth) || 0,
      opacity: Number(settings.opacity) || 100,
    };
    newTextIdsRef.current.add(element.id);
    updateActiveElements((elements) => [...elements, element]);
    setSelectedElementId(element.id);
    setActiveTool('select');
    requestAnimationFrame(() => setEditingTextId(element.id));
    showToast('Text layer added', 'success');
  }

  async function applyFill(point) {
    try {
      setStatus('Filling region...');
      const blob = await withImageCanvas(async (off, ctx) => {
        const data = ctx.getImageData(0, 0, off.width, off.height);
        const changed = floodFill(data, point.x, point.y, settings.fill, 30);
        if (!changed) throw new Error('Nothing to fill at that point.');
        ctx.putImageData(data, 0, 0);
        showToast(`Filled ${NUMBER_FORMAT.format(changed)} pixels`, 'success');
        return canvasToBlob(off, 'image/png');
      });
      await pushVersion(blob, 'filled');
    } catch (error) {
      showToast(error.message || 'Fill failed', 'error');
    } finally {
      setStatus('');
    }
  }

  async function pickColor(point) {
    try {
      await withImageCanvas(async (off, ctx) => {
        const x = clamp(Math.round(point.x), 0, off.width - 1);
        const y = clamp(Math.round(point.y), 0, off.height - 1);
        const data = ctx.getImageData(x, y, 1, 1).data;
        const hex = `#${[data[0], data[1], data[2]].map((value) => value.toString(16).padStart(2, '0')).join('')}`;
        setSettings((previous) => ({ ...previous, stroke: hex, fill: hex }));
        const copied = await writeClipboard(hex);
        showToast(copied ? `Picked and copied ${hex}` : `Picked ${hex}`, copied ? 'success' : 'info');
      });
    } catch (error) {
      showToast(error.message || 'Could not pick color', 'error');
    }
  }

  function finishTextEdit(id) {
    if (newTextIdsRef.current.delete(id)) syncActiveVersionState('added text');
    else commitActiveState('edited text');
    setEditingTextId(null);
  }

  async function applyCrop() {
    if (!activeDoc || !activeVersion || !cropRect) return;
    try {
      const rect = fitRectToImage(cropRect, activeVersion.width, activeVersion.height);
      const measureCtx = canvasRef.current?.getContext('2d');
      const nextElements = activeElements
        .filter((element) => {
          if (!measureCtx) return true;
          const bounds = elementBounds(measureCtx, element);
          return bounds.x + bounds.w >= rect.x &&
            bounds.x <= rect.x + rect.w &&
            bounds.y + bounds.h >= rect.y &&
            bounds.y <= rect.y + rect.h;
        })
        .map((element) => ({
          ...element,
          x: element.x - rect.x,
          y: element.y - rect.y,
        }));
      const blob = await withImageCanvas(async (off) => {
        const out = document.createElement('canvas');
        out.width = Math.round(rect.w);
        out.height = Math.round(rect.h);
        const outCtx = out.getContext('2d');
        outCtx.drawImage(off, rect.x, rect.y, rect.w, rect.h, 0, 0, out.width, out.height);
        return canvasToBlob(out, 'image/png');
      });
      await pushVersion(blob, `cropped ${Math.round(rect.w)}x${Math.round(rect.h)}`, null, nextElements);
      setCropRect(null);
      setActiveTool('pan');
      showToast('Crop applied', 'success');
    } catch (error) {
      showToast(error.message || 'Crop failed', 'error');
    }
  }

  async function applyResize(width, height) {
    if (!activeDoc || !activeVersion) return;
    const w = Math.round(Number(width));
    const h = Math.round(Number(height));
    if (!w || !h || w < 1 || h < 1) {
      showToast('Enter a valid width and height', 'info');
      return;
    }
    try {
      setStatus(`Resizing to ${w}x${h}...`);
      const nextElements = scaledElements(activeDoc, { width: w, height: h });
      const canvas = await renderResizedCanvas(activeDoc, { width: w, height: h }, false);
      const blob = await canvasToBlob(canvas, 'image/png');
      await pushVersion(blob, `resized ${w}x${h}`, null, nextElements);
      showToast('Resize applied', 'success');
    } catch (error) {
      showToast(error.message || 'Resize failed', 'error');
    } finally {
      setStatus('');
    }
  }

  async function performTransform(doc, operation, requestedAngle = 0) {
    const version = currentVersion(doc);
    if (!doc || !version) return doc;
    const angle = operation === 'straighten' ? clamp(Number(requestedAngle) || 0, -45, 45) : 0;
    try {
      setStatus('Transforming...');
      const measureCtx = canvasRef.current?.getContext('2d');
      const nextElements = (doc.elements || []).map((element) => transformElement(
        element,
        measureCtx ? elementBounds(measureCtx, element) : normalizeRect(element),
        version.width,
        version.height,
        operation,
        angle,
      ));
      const off = await renderDocumentCanvas(doc);
      const size = transformSize(off.width, off.height, operation, angle);
      const out = document.createElement('canvas');
      out.width = size.width;
      out.height = size.height;
      const outCtx = out.getContext('2d');
      outCtx.translate(out.width / 2, out.height / 2);
      if (operation === 'rotate-left') outCtx.rotate(-Math.PI / 2);
      if (operation === 'rotate-right') outCtx.rotate(Math.PI / 2);
      if (operation === 'straighten') outCtx.rotate(angle * Math.PI / 180);
      if (operation === 'flip-horizontal') outCtx.scale(-1, 1);
      if (operation === 'flip-vertical') outCtx.scale(1, -1);
      outCtx.drawImage(off, -off.width / 2, -off.height / 2);
      const blob = await canvasToBlob(out, 'image/png');
      const label = operation === 'straighten' ? `straightened ${angle.toFixed(1)} degrees` : operation.replace('-', ' ');
      if (closedDocIdsRef.current.has(doc.id)) return doc;
      const nextDoc = await documentWithVersion(doc, blob, label, null, nextElements);
      if (closedDocIdsRef.current.has(doc.id)) {
        URL.revokeObjectURL(nextDoc.currentUrl);
        return doc;
      }
      setDocs((previous) => {
        const next = previous.map((item) => (item.id === doc.id ? nextDoc : item));
        void persistOrder(next, activeId);
        return next;
      });
      setRedoMap((previous) => ({ ...previous, [doc.id]: [] }));
      persistDocLater(nextDoc);
      setStraightenAngle(0);
      showToast('Transform applied', 'success');
      return nextDoc;
    } catch (error) {
      showToast(error.message || 'Transform failed', 'error');
      return doc;
    } finally {
      setStatus('');
    }
  }

  function applyTransform(operation, requestedAngle = 0) {
    if (!activeDoc || !activeVersion) return;
    const id = activeDoc.id;
    const previous = transformQueuesRef.current.get(id) || Promise.resolve(activeDoc);
    const task = previous.then((doc) => performTransform(doc, operation, requestedAngle));
    transformQueuesRef.current.set(id, task);
    void task.finally(() => {
      if (transformQueuesRef.current.get(id) === task) transformQueuesRef.current.delete(id);
    });
  }

  async function applyAdjustments() {
    if (!activeDoc || !activeVersion) return;
    const unchanged = Object.values(adjustments).every((value) => Number(value) === 0);
    if (unchanged) return;
    try {
      setStatus('Applying adjustments...');
      const blob = await withImageCanvas(async (off) => {
        const out = document.createElement('canvas');
        out.width = off.width;
        out.height = off.height;
        const outCtx = out.getContext('2d');
        outCtx.filter = adjustmentFilter(adjustments);
        outCtx.drawImage(off, 0, 0);
        outCtx.filter = 'none';
        if (Number(adjustments.sharpen) > 0) {
          const pixels = outCtx.getImageData(0, 0, out.width, out.height);
          sharpenImageData(pixels, Number(adjustments.sharpen) / 100);
          outCtx.putImageData(pixels, 0, 0);
        }
        return canvasToBlob(out, 'image/png');
      });
      await pushVersion(blob, 'adjusted image');
      setAdjustments(DEFAULT_ADJUSTMENTS);
      showToast('Adjustments applied', 'success');
    } catch (error) {
      showToast(error.message || 'Adjustments failed', 'error');
    } finally {
      setStatus('');
    }
  }

  async function applyCompress(applyToVersion = true) {
    if (!activeDoc) return;
    const mime = settings.compressFormat;
    const quality = clamp(Number(settings.compressQuality) / 100, 0.01, 1);
    try {
      setStatus('Compressing...');
      const output = await createOutput(activeDoc, {
        mime,
        quality,
        targetKb: settings.compressTargetKb,
        metadataMode: settings.metadataMode,
        includeElements: !applyToVersion,
      });
      const blob = output.blob;
      if (applyToVersion) {
        const usedQuality = output.quality == null ? 'original' : `${Math.round(output.quality * 100)}%`;
        await pushVersion(blob, `compressed ${usedQuality}`, `${stripExt(activeDoc.title)}.${extForMime(mime)}`);
        showToast('Compressed version applied', 'success');
      } else {
        downloadBlob(blob, `${stripExt(activeDoc.title)}.${extForMime(mime)}`);
      }
    } catch (error) {
      showToast(error.message || 'Compression failed', 'error');
    } finally {
      setStatus('');
    }
  }

  async function batchCompress() {
    if (!docs.length) return;
    const mime = settings.compressFormat;
    const quality = clamp(Number(settings.compressQuality) / 100, 0.01, 1);
    setStatus(`Compressing ${docs.length} images...`);
    try {
      const files = [];
      const usedNames = new Set();
      for (const doc of docs) {
        const { blob } = await createOutput(doc, {
          mime,
          quality,
          targetKb: settings.compressTargetKb,
          metadataMode: settings.metadataMode,
          includeElements: true,
        });
        files.push({ name: uniqueFileName(`${stripExt(doc.title)}.${extForMime(mime)}`, usedNames), blob });
      }
      setStatus('Creating ZIP…');
      await downloadZip(files, 'compressed-images.zip');
      showToast('Compressed ZIP downloaded', 'success');
    } catch (error) {
      showToast(error.message || 'Batch compression failed', 'error');
    } finally {
      setStatus('');
    }
  }

  function finishBatchResize(total, succeeded, failures) {
    if (!failures.length) {
      showToast(`${total} image${total === 1 ? '' : 's'} resized`, 'success');
      return;
    }
    const failedNames = failures.map((failure) => failure.name).join(', ');
    showToast(`${succeeded} of ${total} resized, ${failures.length} failed: ${failedNames}`, 'error');
  }

  async function downloadBatchResize() {
    if (!docs.length || batchResizeProgress.busy) return;
    const options = batchResizeOptions(batchResize);
    const quality = clamp(Number(batchResize.quality) / 100, 0.01, 1);
    const files = [];
    const failures = [];
    const usedNames = new Set();
    setBatchResizeProgress({ busy: true, current: 0, total: docs.length });
    try {
      for (let index = 0; index < docs.length; index += 1) {
        const doc = docs[index];
        const current = index + 1;
        setBatchResizeProgress({ busy: true, current, total: docs.length });
        setStatus(`Resizing ${current} / ${docs.length}…`);
        await yieldToBrowser();
        try {
          const version = currentVersion(doc);
          const size = targetSize(version.width, version.height, options);
          const mime = batchOutputMime(doc, batchResize.format, canEncodeAvif);
          const canvas = await renderResizedCanvas(doc, size, true);
          const { blob } = await createOutput(doc, {
            mime,
            quality,
            targetKb: batchResize.targetKb,
            metadataMode: 'strip',
            includeElements: true,
            canvas,
          });
          files.push({
            name: uniqueFileName(resizedFileName(doc.title, size, extForMime(mime)), usedNames),
            blob,
          });
        } catch (error) {
          console.error('[image-workbench] batch resize download failed', doc.title, error);
          failures.push({ name: doc.title, error });
        }
      }
      if (files.length) await downloadZip(files, 'resized-images.zip');
      finishBatchResize(docs.length, files.length, failures);
    } catch (error) {
      showToast(error.message || 'Could not create resized ZIP', 'error');
    } finally {
      setStatus('');
      setBatchResizeProgress({ busy: false, current: 0, total: 0 });
    }
  }

  async function applyBatchResize() {
    if (!docs.length || batchResizeProgress.busy) return;
    const options = batchResizeOptions(batchResize);
    const replacements = new Map();
    const failures = [];
    setBatchResizeProgress({ busy: true, current: 0, total: docs.length });
    try {
      for (let index = 0; index < docs.length; index += 1) {
        const doc = docs[index];
        const current = index + 1;
        setBatchResizeProgress({ busy: true, current, total: docs.length });
        setStatus(`Resizing ${current} / ${docs.length}…`);
        await yieldToBrowser();
        try {
          const version = currentVersion(doc);
          const size = targetSize(version.width, version.height, options);
          replacements.set(doc.id, await resizedEditorDocument(doc, size));
        } catch (error) {
          console.error('[image-workbench] batch resize apply failed', doc.title, error);
          failures.push({ name: doc.title, error });
        }
      }
      const nextDocs = docs.map((doc) => replacements.get(doc.id) || doc);
      if (replacements.size) {
        setDocs(nextDocs);
        setRedoMap((previous) => {
          const next = { ...previous };
          replacements.forEach((value, id) => { next[id] = []; });
          return next;
        });
        replacements.forEach((doc) => persistDocLater(doc));
        void persistOrder(nextDocs, activeId);
      }
      finishBatchResize(docs.length, replacements.size, failures);
    } finally {
      setStatus('');
      setBatchResizeProgress({ busy: false, current: 0, total: 0 });
    }
  }

  async function removeBackground(quality = 'fast') {
    if (!activeDoc || !activeVersion) return;
    if (backgroundProgress.busy) return;
    const setBgProgress = (label, value) => {
      setBackgroundProgress({ label, value: clamp(value, 0, 1), busy: true });
    };
    const clearBgProgress = (label) => {
      setBackgroundProgress((previous) => ({ ...previous, label, value: 1, busy: false }));
      window.setTimeout(() => {
        setBackgroundProgress((previous) => previous.label === label ? { label: '', value: 0, busy: false } : previous);
      }, 1600);
    };
    setBgProgress('Loading background removal module...', 0.03);
    setStatus('Loading background removal model...');
    if (quality === 'best') showToast('The larger model loads on first use and can take a while', 'info', 5000);
    let restoredUrl = '';
    try {
      // The current version without overlay elements, at full resolution. The
      // canvas is masked in place to avoid a second full-size buffer. Right
      // after a removal the other quality starts from the picture before it:
      // what the first one cut away is needed again.
      const before = Object.values(BACKGROUND_REMOVED).includes(activeVersion.label) ? activeDoc.versions[activeDoc.versions.length - 2] : null;
      if (before) restoredUrl = URL.createObjectURL(before.blob);
      const source = await renderDocumentCanvas(before
        ? { ...activeDoc, versions: activeDoc.versions.slice(0, -1), currentUrl: restoredUrl }
        : activeDoc);
      setStatus('Removing background...');
      const blob = await removeImageBackground(source, {
        target: source,
        quality,
        onProgress: ({ label, value }) => setBgProgress(label, value),
      });
      source.width = 1;
      source.height = 1;
      setBgProgress('Saving transparent PNG...', 0.98);
      await pushVersion(blob, BACKGROUND_REMOVED[quality]);
      clearBgProgress('Background removed');
      showToast('Background removed', 'success');
    } catch (error) {
      if (error?.name === 'AbortError') {
        setBackgroundProgress({ label: 'Background removal cancelled', value: 0, busy: false });
        showToast('Background removal cancelled', 'info');
      } else {
        console.error('[image-workbench] background removal failed', error);
        setBackgroundProgress({ label: 'Background removal failed', value: 0, busy: false });
        showToast(error.message || 'Background removal failed', 'error');
      }
    } finally {
      if (restoredUrl) URL.revokeObjectURL(restoredUrl);
      setStatus('');
    }
  }

  async function readExif() {
    if (!activeDoc || !activeVersion) return;
    const revision = contentRevisionRef.current;
    setStatus('Reading metadata...');
    try {
      const rows = await readExifRows(activeVersion.blob);
      if (revision !== contentRevisionRef.current) return;
      setExifRows(rows);
      showToast(rows.length ? 'Metadata loaded' : 'No EXIF metadata found', rows.length ? 'success' : 'info');
    } catch (error) {
      showToast(error.message || 'Could not read metadata', 'error');
    } finally {
      setStatus('');
    }
  }

  async function stripExif() {
    if (!activeDoc) return;
    try {
      const blob = await withImageCanvas(async (off) => canvasToBlob(off, 'image/png'));
      await pushVersion(blob, 'metadata stripped');
      setExifRows([]);
      showToast('Metadata stripped', 'success');
    } catch (error) {
      showToast(error.message || 'Could not strip metadata', 'error');
    }
  }

  async function generateFavicons() {
    if (!activeDoc) return;
    setStatus('Generating favicons...');
    try {
      const source = await renderDocumentCanvas(activeDoc, { includeElements: true });
      const files = [];
      for (const size of FAVICON_SIZES) {
        const out = document.createElement('canvas');
        out.width = size;
        out.height = size;
        const ctx = out.getContext('2d');
        ctx.clearRect(0, 0, size, size);
        const scale = Math.max(size / source.width, size / source.height);
        const w = source.width * scale;
        const h = source.height * scale;
        ctx.drawImage(source, (size - w) / 2, (size - h) / 2, w, h);
        const blob = await canvasToBlob(out, 'image/png');
        files.push({ name: `favicon-${size}x${size}.png`, blob });
      }
      await downloadZip(files, 'favicons.zip');
      showToast('Favicons downloaded', 'success');
    } catch (error) {
      showToast(error.message || 'Could not generate favicons', 'error');
    } finally {
      setStatus('');
    }
  }

  async function extractPalette() {
    if (!activeDoc) return;
    const revision = contentRevisionRef.current;
    try {
      const colors = await withImageCanvas(async (off) => {
        const sample = document.createElement('canvas');
        const max = 140;
        const scale = Math.min(1, max / Math.max(off.width, off.height));
        sample.width = Math.max(1, Math.round(off.width * scale));
        sample.height = Math.max(1, Math.round(off.height * scale));
        const ctx = sample.getContext('2d');
        ctx.drawImage(off, 0, 0, sample.width, sample.height);
        const pixels = ctx.getImageData(0, 0, sample.width, sample.height).data;
        const buckets = new Map();
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i + 3] < 32) continue;
          const r = Math.round(pixels[i] / 24) * 24;
          const g = Math.round(pixels[i + 1] / 24) * 24;
          const b = Math.round(pixels[i + 2] / 24) * 24;
          const key = `#${[r, g, b].map((v) => clamp(v, 0, 255).toString(16).padStart(2, '0')).join('')}`;
          buckets.set(key, (buckets.get(key) || 0) + 1);
        }
        return [...buckets.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 12)
          .map(([hex, count]) => ({ hex, count }));
      }, { includeElements: true });
      if (revision !== contentRevisionRef.current) return;
      setPalette(colors);
      showToast('Palette extracted', 'success');
    } catch (error) {
      showToast(error.message || 'Could not extract colors', 'error');
    }
  }

  async function runOcr() {
    if (!activeDoc || !activeVersion) return;
    if (ocrBusyRef.current) return;
    ocrBusyRef.current = true;
    const requestId = ++ocrRequestRef.current;
    const requestedDocId = activeDoc.id;
    const requestedUrl = activeDoc.currentUrl;
    const isCurrentRequest = () => requestId === ocrRequestRef.current &&
      requestedDocId === activeId && requestedUrl === activeDoc.currentUrl;
    setOcrState((previous) => ({
      ...previous,
      progress: 'Loading language model...',
      progressValue: 0,
      text: '',
      boxes: [],
      boxSets: { words: [], lines: [], blocks: [] },
    }));
    try {
      const worker = await getOcrWorker(ocrState.lang, (message) => {
        if (!isCurrentRequest()) return;
        if (message.status === 'recognizing text') {
          setOcrState((previous) => ({
            ...previous,
            progress: `Recognizing ${Math.round((message.progress || 0) * 100)}%`,
            progressValue: message.progress || 0,
          }));
        } else if (message.status) {
          setOcrState((previous) => ({ ...previous, progress: message.status, progressValue: message.progress || previous.progressValue }));
        }
      });
      if (!isCurrentRequest()) return;
      await worker.setParameters({
        tessedit_pageseg_mode: ocrState.psm,
        preserve_interword_spaces: ocrState.preserveSpaces ? '1' : '0',
      });
      const result = await worker.recognize(activeVersion.blob, {}, { blocks: true });
      if (!isCurrentRequest()) return;
      const text = result.data?.text || '';
      const boxSets = {
        words: textFromBoxes(result.data, 'words'),
        lines: textFromBoxes(result.data, 'lines'),
        blocks: textFromBoxes(result.data, 'blocks'),
      };
      const boxes = boxSets.words;
      const confidence = Math.round(result.data?.confidence || 0);
      setOcrState((previous) => ({
        ...previous,
        progress: '',
        progressValue: 0,
        text,
        confidence,
        boxes,
        boxSets,
        overlay: boxes.length ? 'words' : 'off',
      }));
      showToast(text.trim() ? `OCR complete (${confidence}% confidence)` : 'No text detected', text.trim() ? 'success' : 'info');
    } catch (error) {
      console.error('[image-workbench] OCR failed', error);
      if (isCurrentRequest()) {
        setOcrState((previous) => ({ ...previous, progress: '', progressValue: 0 }));
        showToast(error.message || 'OCR failed', 'error');
      }
    } finally {
      if (requestId === ocrRequestRef.current) ocrBusyRef.current = false;
    }
  }

  async function writeClipboard(text) {
    if (!text) return false;
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.left = '-9999px';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
      return true;
    }
  }

  async function copyText(text) {
    if (!text) return;
    try {
      const copied = await writeClipboard(text);
      showToast(copied ? 'Copied to clipboard' : 'Could not copy text', copied ? 'success' : 'error');
    } catch {
      showToast('Could not copy text', 'error');
    }
  }

  async function downloadCurrent() {
    if (!activeDoc || !activeVersion) {
      showToast('Open an image first', 'info');
      return;
    }
    // A rotation or flip still in its queue belongs to what the user asked to download.
    const pending = transformQueuesRef.current.get(activeDoc.id);
    const doc = pending ? (await pending) || activeDoc : activeDoc;
    const mime = exportMimeForDocument(doc, settings.exportFormat || 'original', canEncodeAvif);
    const quality = clamp(Number(settings.exportQuality) / 100, 0.01, 1);
    try {
      const { blob } = await createOutput(doc, {
        mime,
        quality,
        targetKb: settings.targetSizeKb,
        metadataMode: settings.metadataMode,
        includeElements: true,
      });
      downloadBlob(blob, `${stripExt(doc.title)}.${extForMime(mime)}`);
    } catch (error) {
      showToast(error.message || 'Export failed', 'error');
    }
  }

  async function downloadAll() {
    if (!docs.length) return;
    const quality = clamp(Number(settings.exportQuality) / 100, 0.01, 1);
    const files = [];
    const usedNames = new Set();
    try {
      for (let index = 0; index < docs.length; index += 1) {
        const pending = transformQueuesRef.current.get(docs[index].id);
        const doc = pending ? (await pending) || docs[index] : docs[index];
        setStatus(`Exporting ${index + 1} / ${docs.length}…`);
        await yieldToBrowser();
        const mime = exportMimeForDocument(doc, settings.exportFormat || 'original', canEncodeAvif);
        const { blob } = await createOutput(doc, {
          mime,
          quality,
          targetKb: settings.targetSizeKb,
          metadataMode: settings.metadataMode,
          includeElements: true,
        });
        files.push({
          name: uniqueFileName(`${stripExt(doc.title)}.${extForMime(mime)}`, usedNames),
          blob,
        });
      }
      setStatus('Creating ZIP…');
      const zipSuffix = settings.exportFormat === 'original' ? 'original' : extForMime(settings.exportFormat);
      await downloadZip(files, `images-${zipSuffix}.zip`);
      showToast(`${files.length} image${files.length === 1 ? '' : 's'} saved as ZIP`, 'success');
    } catch (error) {
      showToast(error.message || 'Export failed', 'error');
    } finally {
      setStatus('');
    }
  }

  async function undo() {
    if (!activeDoc || activeDoc.versions.length < 2) return;
    const removed = activeDoc.versions[activeDoc.versions.length - 1];
    const versions = activeDoc.versions.slice(0, -1);
    const top = versions[versions.length - 1];
    const decoded = await decodeBlob(top.blob);
    if (closedDocIdsRef.current.has(activeDoc.id)) {
      URL.revokeObjectURL(decoded.url);
      return;
    }
    const nextDoc = restoreDocumentState({
      ...activeDoc,
      versions,
      currentUrl: decoded.url,
    }, top);
    setRedoMap((previous) => ({ ...previous, [activeDoc.id]: [...(previous[activeDoc.id] || []), removed] }));
    setDocs((previous) => previous.map((doc) => (doc.id === activeDoc.id ? nextDoc : doc)));
    persistDocLater(nextDoc, 0);
  }

  async function redo() {
    if (!activeDoc || !redoMap[activeDoc.id]?.length) return;
    const redoStack = redoMap[activeDoc.id];
    const version = redoStack[redoStack.length - 1];
    const decoded = await decodeBlob(version.blob);
    if (closedDocIdsRef.current.has(activeDoc.id)) {
      URL.revokeObjectURL(decoded.url);
      return;
    }
    const nextDoc = restoreDocumentState({
      ...activeDoc,
      versions: [...activeDoc.versions, version],
      currentUrl: decoded.url,
    }, version);
    setRedoMap((previous) => ({ ...previous, [activeDoc.id]: redoStack.slice(0, -1) }));
    setDocs((previous) => previous.map((doc) => (doc.id === activeDoc.id ? nextDoc : doc)));
    persistDocLater(nextDoc, 0);
  }

  async function resetActive() {
    if (!activeDoc || activeDoc.versions.length < 2) return;
    const ok = await ooConfirm({
      title: 'Reset image',
      message: 'Reset this image to its original version?',
      confirmLabel: 'Reset',
      destructive: true,
    });
    if (!ok) return;
    const original = activeDoc.versions[0];
    const decoded = await decodeBlob(original.blob);
    if (closedDocIdsRef.current.has(activeDoc.id)) {
      URL.revokeObjectURL(decoded.url);
      return;
    }
    const nextDoc = restoreDocumentState({ ...activeDoc, versions: [original], currentUrl: decoded.url }, original);
    setRedoMap((previous) => ({ ...previous, [activeDoc.id]: [] }));
    setDocs((previous) => previous.map((doc) => (doc.id === activeDoc.id ? nextDoc : doc)));
    persistDocLater(nextDoc, 0);
  }

  async function closeDoc(id) {
    const doc = docs.find((item) => item.id === id);
    if (!doc) return;
    closedDocIdsRef.current.add(id);
    cancelPersistDoc(id);
    for (const element of doc.elements || []) newTextIdsRef.current.delete(element.id);
    const next = docs.filter((item) => item.id !== id);
    const nextActive = id === activeId ? next[Math.max(0, docs.findIndex((item) => item.id === id) - 1)]?.id || next[0]?.id || null : activeId;
    const { [id]: _removedView, ...remainingViews } = savedViewsRef.current;
    savedViewsRef.current = remainingViews;
    const { [id]: _removedSize, ...remainingSizes } = viewedSizesRef.current;
    viewedSizesRef.current = remainingSizes;
    if (loadedDocIdRef.current === id) {
      loadedDocIdRef.current = null;
      loadedImageUrlRef.current = null;
    }
    if (doc.currentUrl) URL.revokeObjectURL(doc.currentUrl);
    setDocs(next);
    setActiveId(nextActive);
    try {
      await imgStore.deleteDoc(id);
      await persistOrder(next, nextActive);
    } catch (error) {
      console.warn('[image-workbench] close persist failed', error);
    }
  }

  async function closeAll() {
    if (!docs.length) return;
    const ok = await ooConfirm({
      title: 'Close all images',
      message: 'Close all open images and clear the local image session?',
      confirmLabel: 'Close all',
      destructive: true,
    });
    if (!ok) return;
    docs.forEach((doc) => closedDocIdsRef.current.add(doc.id));
    cancelAllPersistDocs();
    newTextIdsRef.current.clear();
    setDocs([]);
    setActiveId(null);
    setRedoMap({});
    setCropRect(null);
    savedViewsRef.current = {};
    viewedSizesRef.current = {};
    loadedDocIdRef.current = null;
    loadedImageUrlRef.current = null;
    docs.forEach((doc) => {
      if (doc.currentUrl) URL.revokeObjectURL(doc.currentUrl);
    });
    try {
      await imgStore.clearAll();
    } catch (error) {
      console.warn('[image-workbench] clear failed', error);
    }
  }

  function chooseCropAspect(value) {
    setSettings((previous) => ({ ...previous, cropAspect: value }));
    if (!activeVersion) return;
    setCropRect(fittedCropRect(
      activeVersion.width,
      activeVersion.height,
      cropAspectRatio(value, activeVersion.width, activeVersion.height),
    ));
  }

  function updateResizeDraft(partial) {
    setResizeDraft((previous) => {
      const next = { ...previous, ...partial };
      if (settings.keepAspect && activeVersion) {
        const ratio = activeVersion.height / activeVersion.width;
        // An emptied field empties its partner instead of snapping it to 1 while the user retypes.
        if (partial.width !== undefined) next.height = Number(partial.width) > 0 ? String(Math.max(1, Math.round(Number(partial.width) * ratio))) : '';
        if (partial.height !== undefined) next.width = Number(partial.height) > 0 ? String(Math.max(1, Math.round(Number(partial.height) / ratio))) : '';
      }
      return next;
    });
  }

  function handleDrop(event) {
    const files = Array.from(event.dataTransfer?.files || []);
    if (!files.length) return;
    event.preventDefault();
    void openFiles(files);
  }

  function preventFileDrag(event) {
    if ([...(event.dataTransfer?.types || [])].includes('Files')) event.preventDefault();
  }

  // Scroll a deep-linked section (#ocr, #favicon …) into view once its mode is shown.
  useEffect(() => {
    if (!focusSection || !panelOpen) return undefined;
    const frame = requestAnimationFrame(() => {
      const target = rootRef.current?.querySelector(`[data-section="${focusSection.id}"]`);
      target?.scrollIntoView?.({ block: 'start', behavior: 'auto' });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusSection, panelOpen, mode, activeDoc?.id]);

  // Keep the active image visible in the filmstrip.
  useEffect(() => {
    const active = rootRef.current?.querySelector('.oo-img-tab.active');
    active?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeId, docs.length]);

  // Phone sheet: swipe the header up to expand (peek → half → full) and down to collapse (full → half → peek).
  const sheetSwipeRef = useRef(null);
  const suppressSheetClickRef = useRef(false);
  function startSheetSwipe(event) {
    if (event.button > 0) return;
    sheetSwipeRef.current = { id: event.pointerId, y: event.clientY };
  }
  function endSheetSwipe(event) {
    const swipe = sheetSwipeRef.current;
    sheetSwipeRef.current = null;
    if (!swipe || swipe.id !== event.pointerId) return;
    const dy = event.clientY - swipe.y;
    if (Math.abs(dy) < 28) return;
    suppressSheetClickRef.current = true;
    window.setTimeout(() => { suppressSheetClickRef.current = false; }, 0);
    setSheet((current) => (dy < 0
      ? (current === 'peek' ? 'half' : 'full')
      : (current === 'full' ? 'half' : 'peek')));
  }
  function cancelSheetSwipe() {
    sheetSwipeRef.current = null;
  }

  function startCompareDrag(event) {
    event.preventDefault();
    event.stopPropagation();
    const stage = stageRef.current;
    if (!stage) return;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // ignore
    }
    compareDragRef.current = { id: event.pointerId };
    event.currentTarget.classList.add('is-drag');
  }

  function moveCompareDrag(event) {
    if (!compareDragRef.current || compareDragRef.current.id !== event.pointerId) return;
    const rect = stageRef.current.getBoundingClientRect();
    const split = clamp((event.clientX - rect.left) / Math.max(1, rect.width), 0.02, 0.98);
    setCompare((previous) => ({ ...previous, split }));
  }

  function endCompareDrag(event) {
    if (!compareDragRef.current) return;
    compareDragRef.current = null;
    event.currentTarget.classList.remove('is-drag');
  }

  function compareKey(event) {
    const step = event.shiftKey ? 0.1 : 0.02;
    let next = null;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next = compare.split - step;
    else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next = compare.split + step;
    else if (event.key === 'Home') next = 0.02;
    else if (event.key === 'End') next = 0.98;
    if (next == null) return;
    event.preventDefault();
    event.stopPropagation();
    setCompare((previous) => ({ ...previous, split: clamp(next, 0.02, 0.98) }));
  }

  const hasDocs = docs.length > 0;
  const zoomPercent = Math.round(view.scale * 100);
  const currentBytes = activeVersion ? (activeVersion.size || activeVersion.blob?.size || 0) : 0;
  const exportMime = exportMimeForDocument(activeDoc, settings.exportFormat || 'original', canEncodeAvif);
  const exportFormatLabel = extForMime(exportMime).toUpperCase();
  const exportSummary = activeVersion
    ? [exportFormatLabel, isLossyMime(exportMime) ? (exportPreview.preserved || exportPreview.original ? 'original' : `${exportPreview.quality != null ? Math.round(exportPreview.quality * 100) : settings.exportQuality} %`) : null, `${activeVersion.width}×${activeVersion.height}`].filter(Boolean).join(' · ')
    : '';
  const exportDelta = exportPreview.size && currentBytes ? -savingsPercent(currentBytes, exportPreview.size) : null;
  const modeInfo = MODES.find((item) => item.id === mode) || MODES[0];
  const panelId = 'oo-img-panel';

  const compareLabels = compareKind === 'output'
    ? {
      left: `Current · ${formatFileSize(currentBytes)}`,
      right: outputPreview.size
        ? `${extForMime(outputPreview.mime || exportMime).toUpperCase()}${outputPreview.quality != null ? ` ${Math.round(outputPreview.quality * 100)} %` : ''} · ${formatFileSize(outputPreview.size)}`
        : 'Output',
    }
    : {
      left: activeDoc ? `Original · ${activeDoc.versions[0]?.width || 0}×${activeDoc.versions[0]?.height || 0}` : 'Original',
      right: activeVersion ? `Edited · ${activeVersion.width}×${activeVersion.height}` : 'Edited',
    };

  const panelProps = {
    mode,
    activeDoc,
    activeVersion,
    docs,
    docCount: docs.length,
    settings,
    setSettings,
    canEncodeAvif,
    activeTool,
    chooseCanvasTool,
    cropRect,
    onCropAspect: chooseCropAspect,
    onResetCrop: () => {
      if (activeVersion) setCropRect(fittedCropRect(
        activeVersion.width,
        activeVersion.height,
        cropAspectRatio(settings.cropAspect, activeVersion.width, activeVersion.height),
      ));
    },
    onApplyCrop: () => void applyCrop(),
    // On a phone the sheet collapses for cropping: the box gets the room, Apply sits in the sheet header.
    onStartCrop: () => {
      chooseCanvasTool('crop');
      if (phoneLayout) setSheet('peek');
    },
    onTransform: (operation) => void applyTransform(operation, straightenAngle),
    straightenAngle,
    setStraightenAngle,
    adjustments,
    setAdjustments,
    onApplyAdjustments: () => void applyAdjustments(),
    onResetAdjustments: () => setAdjustments(DEFAULT_ADJUSTMENTS),
    backgroundProgress,
    fastBackgroundRemoved: activeVersion?.label === BACKGROUND_REMOVED.fast,
    onRemoveBackground: (quality) => void removeBackground(quality),
    onCancelBackground: cancelBackgroundRemoval,
    selectedElement,
    patchElement,
    onEditSelectedText: () => selectedElement?.type === 'text' && setEditingTextId(selectedElement.id),
    elements: activeElements,
    layerOrder: activeLayerOrder,
    imageOpacity: activeDoc?.imageOpacity ?? 100,
    selectedId: selectedElementId,
    setSelectedLayer: (id) => {
      setSelectedElementId(id);
      setActiveTool('select');
    },
    patchImageLayer,
    deleteElement,
    duplicateElement,
    moveLayerOrder,
    resizeDraft,
    updateResizeDraft,
    resizeScope,
    setResizeScope,
    singleResizeMode,
    setSingleResizeMode,
    batchResize,
    setBatchResize,
    batchResizeProgress,
    onApplyResize: (size) => void applyResize(size.width, size.height),
    onDownloadBatchResize: () => void downloadBatchResize(),
    onApplyBatchResize: () => void applyBatchResize(),
    compressPreview,
    exportPreview,
    onApplyCompress: () => void applyCompress(true),
    onDownloadCompress: () => void applyCompress(false),
    onBatchCompress: () => void batchCompress(),
    exifRows,
    onReadExif: () => void readExif(),
    onStripExif: () => void stripExif(),
    palette,
    onExtractPalette: () => void extractPalette(),
    ocrState,
    setOcrState,
    onRunOcr: () => void runOcr(),
    onCopyText: copyText,
    onDownload: () => void downloadCurrent(),
    onDownloadAll: () => void downloadAll(),
    onGenerateFavicons: () => void generateFavicons(),
    canUndo,
    canRedo,
    onUndo: () => void undo(),
    onRedo: () => void redo(),
    onReset: () => void resetActive(),
    onCloseAll: () => void closeAll(),
    status,
  };

  return (
    <div
      className={`oo-img-workbench${hasDocs ? '' : ' is-empty'}${panelOpen ? ' has-panel' : ''}${panelExpanded ? ' is-panel-expanded' : ''}${phoneLayout ? ` is-phone is-sheet-${sheet}` : ''}`}
      ref={rootRef}
      style={{ '--oo-img-inset-b': `${stageInset}px` }}
      data-mode={mode}
      onDragOver={preventFileDrag}
      onDrop={handleDrop}
    >
      <input
        ref={fileInputRef}
        className="sr-only"
        type="file"
        data-oo-paste-registered="true"
        accept="image/*,.svg,.tif,.tiff,.heic,.heif,.hif"
        multiple
        onChange={(event) => {
          void openFiles(event.currentTarget.files);
          event.currentTarget.value = '';
        }}
      />

      {hasDocs && (
        <header className="oo-img-framebar" role="toolbar" aria-label="Image document controls">
          <div className="oo-img-file" title={activeDoc?.title || ''}>
            <span className="oo-img-file-name">{activeDoc?.title || 'No image'}</span>
            {activeVersion && <span className="oo-img-file-meta">{activeVersion.width}×{activeVersion.height}<span className="oo-img-file-size"> · {formatFileSize(currentBytes)}</span></span>}
          </div>
          {!phoneLayout && (
            <div className="fw-seg oo-img-modes" role="tablist" aria-label="Image tools">
              {MODES.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  role="tab"
                  className="fw-seg__opt oo-img-mode"
                  aria-selected={mode === item.id}
                  aria-controls={panelId}
                  onClick={() => chooseMode(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}
          <span className="oo-img-spacer" />
          <div className="oo-img-framebar-group">
            <button type="button" className="fw-iconbtn" aria-label="Undo" title="Undo (Ctrl/⌘+Z)" disabled={!canUndo} onClick={() => void undo()}><Icon name="undo-2" /></button>
            <button type="button" className="fw-iconbtn" aria-label="Redo" title="Redo (Ctrl/⌘+Shift+Z)" disabled={!canRedo} onClick={() => void redo()}><Icon name="redo-2" /></button>
          </div>
          <span className="oo-img-framebar-sep" aria-hidden="true" />
          <button
            type="button"
            className={`fw-btn fw-btn--ghost fw-btn--sm oo-img-compare-btn${phoneLayout ? ' is-icon' : ''}`}
            aria-pressed={compare.on}
            aria-label="Compare"
            title={compareAvailable ? 'Compare before and after (hold \\ to peek)' : compareKind === 'output' ? 'The output preview is still being prepared' : 'Compare appears once the image has an edit'}
            disabled={!compareAvailable && !compare.on}
            onClick={() => setCompare((previous) => ({ ...previous, on: !previous.on }))}
          >
            <Icon name="circle-half" />
            {!phoneLayout && <span>Compare</span>}
          </button>
          {!phoneLayout && (
            <button
              type="button"
              className="fw-iconbtn oo-img-panel-toggle"
              aria-label={panelOpen ? 'Hide panel' : 'Show panel'}
              aria-pressed={panelOpen}
              aria-controls={panelId}
              title={panelOpen ? 'Hide panel' : 'Show panel'}
              onClick={() => setPanelOpen((open) => !open)}
            >
              <Icon name="panel-right" />
            </button>
          )}
          <Popover
            id="more"
            label="More image actions"
            iconName="ellipsis"
            chevron={false}
            align="end"
            buttonClassName="fw-iconbtn"
            open={chromeMenu === 'more'}
            setOpen={(open) => setOnlyChromeMenu('more', open)}
            className="oo-img-more"
          >
            <MenuItem label="Open images…" iconName="folder-open" hint="Ctrl+O" onClick={() => { setChromeMenu(''); fileInputRef.current?.click(); }} />
            <MenuItem label="Download all as ZIP" iconName="file-archive" disabled={!docs.length} onClick={() => { setChromeMenu(''); void downloadAll(); }} />
            <div className="fw-menu__group-sep" role="separator" />
            <MenuItem label="Rotate left" iconName="rotate-ccw" disabled={!activeDoc} onClick={() => { setChromeMenu(''); void applyTransform('rotate-left'); }} />
            <MenuItem label="Rotate right" iconName="rotate-cw" disabled={!activeDoc} onClick={() => { setChromeMenu(''); void applyTransform('rotate-right'); }} />
            <MenuItem label="Fullscreen" iconName={fullscreen ? 'minimize' : 'maximize'} active={fullscreen} onClick={() => { setChromeMenu(''); void toggleFullscreen(); }} />
            <div className="fw-menu__group-sep" role="separator" />
            <MenuItem label="Reset image…" iconName="refresh-cw" disabled={!canUndo} onClick={() => { setChromeMenu(''); void resetActive(); }} />
            <MenuItem label="Close image" iconName="x" disabled={!activeDoc} onClick={() => { setChromeMenu(''); if (activeDoc) void closeDoc(activeDoc.id); }} />
            <MenuItem label="Close all images…" iconName="trash-2" danger disabled={!docs.length} onClick={() => { setChromeMenu(''); void closeAll(); }} />
          </Popover>
        </header>
      )}

      <div className="oo-img-stage" ref={stageRef}>
        <canvas
          ref={canvasRef}
          className={`oo-img-canvas tool-${activeTool}`}
          tabIndex={0}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onContextMenu={(event) => event.preventDefault()}
          aria-label="Image editing canvas"
        />

        {activeElements.map((element) => (
          element.id === editingTextId && element.type === 'text' ? (
            <textarea
              key={element.id}
              className="oo-img-inline-text"
              style={inlineTextStyle(element)}
              value={element.text}
              autoFocus
              onPointerDown={(event) => event.stopPropagation()}
              onWheel={(event) => event.stopPropagation()}
              onChange={(event) => patchElement(
                element.id,
                { text: event.target.value, name: event.target.value.split('\n')[0] || 'Text' },
                { history: false },
              )}
              onBlur={(event) => {
                patchElement(element.id, { w: Math.max(40, event.currentTarget.offsetWidth / view.scale) }, { history: false });
                finishTextEdit(element.id);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  finishTextEdit(element.id);
                } else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                  event.preventDefault();
                  finishTextEdit(element.id);
                }
              }}
            />
          ) : null
        ))}

        {compareShown && (
          <div className="oo-img-compare" aria-hidden={peek ? 'true' : undefined}>
            <span className="oo-img-compare-label is-left">{compareLabels.left}</span>
            {!peek && <span className="oo-img-compare-label is-right">{compareLabels.right}</span>}
            {!peek && (
              <div
                className="oo-img-split"
                style={{ left: `${compare.split * 100}%` }}
                role="slider"
                tabIndex={0}
                aria-label="Compare before and after"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(compare.split * 100)}
                aria-valuetext={`${Math.round(compare.split * 100)} % before`}
                onPointerDown={startCompareDrag}
                onPointerMove={moveCompareDrag}
                onPointerUp={endCompareDrag}
                onPointerCancel={endCompareDrag}
                onKeyDown={compareKey}
              >
                <span className="oo-img-split-line" />
                <span className="oo-img-split-knob"><Icon name="chevrons-left-right" /></span>
              </div>
            )}
          </div>
        )}

        {hasDocs && activeDoc && (
          <div className="fw-zoom oo-img-zoom" role="group" aria-label="Zoom">
            <button type="button" className="fw-iconbtn fw-iconbtn--sm oo-img-hide-xs" aria-label="Zoom out" title="Zoom out (-)" onClick={() => zoomBy(1 / 1.18)}><Icon name="minus" /></button>
            <Popover
              id="zoom"
              label={`${zoomPercent}%`}
              title="Zoom presets and image information"
              text={`${zoomPercent} %`}
              placement="up"
              align="end"
              chevron={false}
              buttonClassName="fw-zoom__pct"
              open={chromeMenu === 'zoom'}
              setOpen={(open) => setOnlyChromeMenu('zoom', open)}
              className="oo-img-zoom-host"
            >
              <div className="oo-img-zoom-values" role="group" aria-label="Zoom presets">
                {[25, 50, 75, 100, 125, 200].map((value) => (
                  <button type="button" key={value} className="fw-menu__item" onClick={() => zoomTo(value / 100)}>{value} %</button>
                ))}
              </div>
              <div className="oo-img-wheel-mode" role="radiogroup" aria-label="Mouse wheel">
                <span>Mouse wheel</span>
                <div className="fw-seg fw-seg--sm">
                  <button type="button" role="radio" aria-checked={wheelMode === 'scroll'} className="fw-seg__opt"
                    title="The wheel scrolls; Ctrl/⌘+wheel zooms" onClick={() => chooseWheelMode('scroll')}>Scroll</button>
                  <button type="button" role="radio" aria-checked={wheelMode === 'zoom'} className="fw-seg__opt"
                    title="The wheel zooms at the pointer (CAD style); Shift+wheel scrolls sideways, middle button drags" onClick={() => chooseWheelMode('zoom')}>Zoom</button>
                </div>
              </div>
              {activeVersion && <div className="oo-img-image-info"><span>{activeVersion.width}×{activeVersion.height} px</span><span>{formatFileSize(currentBytes)}</span></div>}
            </Popover>
            <button type="button" className="fw-iconbtn fw-iconbtn--sm oo-img-hide-xs" aria-label="Zoom in" title="Zoom in (+)" onClick={() => zoomBy(1.18)}><Icon name="plus" /></button>
            <span className="oo-img-zoom-sep" aria-hidden="true" />
            <button type="button" className="oo-img-zoombtn" aria-label="Fit image" title="Fit (0)" onClick={() => { fitView(); setChromeMenu(''); }}>Fit</button>
            <button type="button" className="oo-img-zoombtn" aria-label="Actual size" onClick={() => zoomTo(1)}>100 %</button>
          </div>
        )}

        {status && (
          <div className="oo-img-status fw-ui" role="status" aria-live="polite">
            <span className="fw-spinner" aria-hidden="true" />
            <span>{status}</span>
          </div>
        )}

        {!activeDoc && !booting && (
          <div className="oo-img-empty">
            <div className="oo-img-empty-inner">
              <h1 className="fw-h1">Open images</h1>
              <p className="fw-lede">Crop, edit, mark up, resize, compress and export one image or a whole batch.</p>
              <button type="button" className="oo-img-dropzone" onClick={() => fileInputRef.current?.click()}>
                <Icon name="images" size={24} />
                <span className="oo-img-dropzone-title">Choose images</span>
                <span className="oo-img-dropzone-hint fw-pointer-copy">or drop them here, or paste from the clipboard</span>
                <span className="oo-img-dropzone-hint fw-touch-copy">JPG, PNG, WebP, HEIC and more · several at once</span>
              </button>
              <p className="fw-local oo-img-local"><Icon name="lock" size={12} />Files stay on your device</p>
              {/* The layered editor (Image Pro) for what this one does not do. */}
              <p className="oo-img-pro-link">Layers, masks or text? <a href="./image-pro">Open Image Pro</a></p>
            </div>
          </div>
        )}

        {booting && (
          <div className="oo-img-loading" role="status">
            <span className="fw-spinner" aria-hidden="true" />
            <span>Restoring image session…</span>
          </div>
        )}
      </div>

      {hasDocs && (
        <aside
          id={panelId}
          ref={inspectorRef}
          className="oo-img-inspector"
          aria-label="Image tools"
          hidden={!panelOpen}
        >
          <div
            className="oo-img-inspector-head"
            onPointerDown={phoneLayout ? startSheetSwipe : undefined}
            onPointerUp={phoneLayout ? endSheetSwipe : undefined}
            onPointerCancel={phoneLayout ? cancelSheetSwipe : undefined}
            onClickCapture={(event) => {
              if (!suppressSheetClickRef.current) return;
              suppressSheetClickRef.current = false;
              event.preventDefault();
              event.stopPropagation();
            }}
            onClick={phoneLayout ? (event) => {
              // A tap on the header itself (grip, title) collapses or reopens the sheet; buttons do their own thing.
              if (event.target.closest('button')) return;
              setSheet((current) => (current === 'peek' ? 'half' : 'peek'));
            } : undefined}
          >
            {phoneLayout && <span className="oo-img-sheet-grip" aria-hidden="true" />}
            <h2>{modeInfo.label}</h2>
            {phoneLayout && activeTool === 'crop' && cropRect && (
              <>
                <span className="oo-img-sheet-note">{Math.round(cropRect.w)}×{Math.round(cropRect.h)}</span>
                <button type="button" className="fw-btn fw-btn--primary fw-btn--sm oo-img-sheet-action" onClick={() => void applyCrop()}>Apply crop</button>
              </>
            )}
            {phoneLayout && sheet !== 'full' && (
              <button
                type="button"
                className="fw-iconbtn"
                aria-label={sheet === 'peek' ? 'Show options' : 'Show all options'}
                aria-controls={`${panelId}-body`}
                title={sheet === 'peek' ? 'Show the options' : 'Show all options'}
                onClick={() => setSheet(sheet === 'peek' ? 'half' : 'full')}
              >
                <Icon name="chevron-up" />
              </button>
            )}
            {phoneLayout && sheet !== 'peek' && (
              <button
                type="button"
                className="fw-iconbtn"
                aria-label={sheet === 'full' ? 'Show less' : 'Collapse panel'}
                aria-controls={`${panelId}-body`}
                title={sheet === 'full' ? 'Show less' : 'Collapse to see more of the image'}
                onClick={() => setSheet(sheet === 'full' ? 'half' : 'peek')}
              >
                <Icon name="chevron-down" />
              </button>
            )}
            <button type="button" className="fw-iconbtn" aria-label="Close image tools" title="Close panel" onClick={() => setPanelOpen(false)}>
              <Icon name="x" />
            </button>
          </div>
          <div className="oo-img-action-panel" id={`${panelId}-body`}>
            {mode === 'edit' && <EditPanel {...panelProps} />}
            {mode === 'markup' && <MarkupPanel {...panelProps} />}
            {mode === 'resize' && <ResizePanel {...panelProps} />}
            {mode === 'compress' && <CompressPanel {...panelProps} />}
            {mode === 'inspect' && <InspectPanel {...panelProps} />}
            {mode === 'export' && <ExportPanel {...panelProps} />}
          </div>
        </aside>
      )}

      {hasDocs && (
        <div className="oo-img-dock" ref={dockRef}>
          <div className="oo-img-strip" role="listbox" aria-label="Open images" aria-orientation="horizontal">
            {docs.map((doc) => {
              const version = currentVersion(doc);
              const thumb = thumbs[doc.currentUrl];
              const selected = doc.id === activeId;
              const ratio = version ? clamp(version.width / Math.max(1, version.height), 0.5, 2) : 1;
              return (
                <div
                  key={doc.id}
                  role="option"
                  aria-selected={selected}
                  aria-label={`${doc.title}, ${version?.width || 0}x${version?.height || 0}, ${formatFileSize(version?.size || version?.blob?.size || 0)}`}
                  className={`oo-img-tab${selected ? ' active' : ''}${doc.versions.length > 1 || doc.elements?.length ? ' is-edited' : ''}`}
                  style={{ '--ratio': ratio }}
                >
                  <button
                    type="button"
                    className="oo-img-tab-select"
                    title={`${doc.title} · ${version?.width || 0}×${version?.height || 0} · ${formatFileSize(version?.size || version?.blob?.size || 0)}`}
                    aria-label={`Show ${doc.title}`}
                    aria-current={selected ? 'true' : undefined}
                    onClick={() => setActiveId(doc.id)}
                  >
                    {thumb ? <img src={thumb} alt="" draggable="false" /> : <span className="fw-skel" aria-hidden="true" />}
                    <span className="oo-img-tab-dot" aria-hidden="true" />
                    <span className="sr-only">
                      <span className="oo-img-tab-name">{doc.title}</span>
                      {' '}
                      <span className="oo-img-tab-meta">{version?.width || 0}x{version?.height || 0}</span>
                      {' '}
                      <span className="oo-img-tab-size">{formatFileSize(version?.size || version?.blob?.size || 0)}</span>
                    </span>
                  </button>
                  <button type="button" className="oo-img-tab-close" aria-label={`Close ${doc.title}`} title={`Close ${doc.title}`} onClick={() => void closeDoc(doc.id)}>
                    <Icon name="x" size={12} />
                  </button>
                </div>
              );
            })}
            <button type="button" className="oo-img-tab-add" aria-label="Open images…" title="Open images (Ctrl+O)" onClick={() => fileInputRef.current?.click()}>
              <Icon name="plus" />
            </button>
          </div>
          <div className="oo-img-expbar">
            {!phoneLayout && (
              <button
                type="button"
                className={`oo-img-expbar-sum${exportPreview.busy ? ' is-pending' : ''}`}
                aria-label={`Export settings: ${exportSummary}`}
                title="Export settings"
                onClick={() => chooseMode('export')}
              >
                <span className="oo-img-expbar-fmt">{exportSummary}</span>
                <span className="oo-img-expbar-size">
                  <span className="oo-img-was">{formatFileSize(currentBytes)}</span>
                  <Icon name="arrow-right" size={12} />
                  {exportPreview.busy && !exportPreview.size ? <span className="fw-spinner" role="status" aria-label="Calculating size" /> : <b>{exportPreview.size ? formatFileSize(exportPreview.size) : '—'}</b>}
                  {exportPreview.busy && exportPreview.size ? <span className="fw-spinner" role="status" aria-label="Calculating size" /> : null}
                  {exportDelta != null && !exportPreview.busy && <span className={`oo-img-delta${exportDelta > 0 ? ' is-up' : ''}`}>{exportDelta > 0 ? '+' : exportDelta < 0 ? '−' : '±'}{Math.abs(exportDelta)} %</span>}
                </span>
              </button>
            )}
            <div className="oo-img-save">
              <button type="button" className="fw-btn fw-btn--primary oo-img-save-main" aria-label="Download current image" title="Download with the current export settings (Ctrl+S)" disabled={!activeDoc} onClick={() => void downloadCurrent()}>
                <Icon name="download" />
                {!phoneLayout && <span>Download</span>}
              </button>
              <Popover
                id="download"
                label="Download options"
                iconName="chevron-down"
                chevron={false}
                placement="up"
                align="end"
                buttonClassName="fw-btn fw-btn--primary oo-img-save-more"
                open={chromeMenu === 'download'}
                setOpen={(open) => setOnlyChromeMenu('download', open)}
              >
                <MenuItem label="Download all as ZIP" iconName="file-archive" disabled={!docs.length} onClick={() => { setChromeMenu(''); void downloadAll(); }} />
                <MenuItem label="Export settings…" iconName="settings" onClick={() => chooseMode('export')} />
              </Popover>
            </div>
          </div>
        </div>
      )}

      {hasDocs && phoneLayout && (
        <nav className="oo-img-tabbar" role="tablist" aria-label="Image tools">
          {MODES.map((item) => (
            <button
              type="button"
              key={item.id}
              role="tab"
              className="oo-img-tabbar-btn oo-img-mode"
              aria-selected={mode === item.id && panelOpen}
              aria-controls={panelId}
              onClick={() => selectMobileTab(item.id)}
            >
              <Icon name={item.icon} size={20} />
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
      )}
    </div>
  );
}

// ───────────────────────── panels ─────────────────────────

function Section({ id, title, iconName, children, className = '' }) {
  return (
    <section className={`oo-img-section ${className}`} data-section={id || undefined}>
      {title && (
        <h3 className="oo-img-section-head">
          {iconName && <Icon name={iconName} />}
          <span>{title}</span>
        </h3>
      )}
      {children}
    </section>
  );
}

function EditPanel(props) {
  const { activeDoc, activeVersion, activeTool, settings, cropRect } = props;
  const cropping = activeTool === 'crop';
  return (
    <>
      <Section id="crop" title="Crop" iconName="crop">
        {!cropping ? (
          <button type="button" className="fw-btn fw-btn--sm oo-img-crop-start" aria-label="Crop" disabled={!activeDoc} onClick={props.onStartCrop}>
            <Icon name="crop" />
            <span>Crop image</span>
            <kbd className="fw-kbd fw-kbd--ghost oo-img-kbd">C</kbd>
          </button>
        ) : (
          <div className="oo-img-crop-options" role="group" aria-label="Tool options">
            <span className="oo-img-inspector-note">
              {cropRect ? `${Math.round(cropRect.w)}x${Math.round(cropRect.h)} px` : activeVersion ? `${activeVersion.width}x${activeVersion.height} px` : 'No image'}
            </span>
            <SelectField label="Ratio" value={settings.cropAspect} onChange={props.onCropAspect}>
              <option value="free">Free</option>
              <option value="original">Original</option>
              <option value="1:1">1:1 Square</option>
              <option value="4:3">4:3</option>
              <option value="3:2">3:2</option>
              <option value="16:9">16:9</option>
              <option value="9:16">9:16 Portrait</option>
            </SelectField>
            <ButtonRow>
              <button type="button" className="fw-btn fw-btn--sm" disabled={!activeVersion} onClick={props.onResetCrop}>Reset crop</button>
              <button type="button" className="fw-btn fw-btn--sm" onClick={() => props.chooseCanvasTool('pan')}>Cancel</button>
              <button type="button" className="fw-btn fw-btn--primary fw-btn--sm" disabled={!activeVersion || !cropRect} onClick={props.onApplyCrop}>Apply crop</button>
            </ButtonRow>
          </div>
        )}
      </Section>

      <Section id="transform" title="Transform" iconName="rotate-cw">
        <div className="oo-img-two-col oo-img-transform">
          <button type="button" className="fw-btn fw-btn--sm" disabled={!activeDoc} onClick={() => props.onTransform('rotate-left')}><Icon name="rotate-ccw" /><span>Rotate left</span></button>
          <button type="button" className="fw-btn fw-btn--sm" disabled={!activeDoc} onClick={() => props.onTransform('rotate-right')}><Icon name="rotate-cw" /><span>Rotate right</span></button>
          <button type="button" className="fw-btn fw-btn--sm" disabled={!activeDoc} onClick={() => props.onTransform('flip-horizontal')}><Icon name="flip-horizontal" /><span>Flip horizontal</span></button>
          <button type="button" className="fw-btn fw-btn--sm" disabled={!activeDoc} onClick={() => props.onTransform('flip-vertical')}><Icon name="flip-vertical" /><span>Flip vertical</span></button>
        </div>
        <RangeField label="Straighten" min="-45" max="45" value={props.straightenAngle} suffix="°" onChange={props.setStraightenAngle} bipolar />
        <ButtonRow>
          <button type="button" className="fw-btn fw-btn--sm" disabled={!activeDoc || !Number(props.straightenAngle)} onClick={() => props.onTransform('straighten')}>Apply straighten</button>
        </ButtonRow>
      </Section>

      <Section id="adjust" title="Adjust" iconName="sliders-horizontal">
        <p className="oo-img-sub">Preview live on the canvas until you apply.</p>
        <RangeField label="Brightness" min="-100" max="100" value={props.adjustments.brightness} suffix="" bipolar onChange={(value) => props.setAdjustments((previous) => ({ ...previous, brightness: value }))} />
        <RangeField label="Contrast" min="-100" max="100" value={props.adjustments.contrast} suffix="" bipolar onChange={(value) => props.setAdjustments((previous) => ({ ...previous, contrast: value }))} />
        <RangeField label="Saturation" min="-100" max="100" value={props.adjustments.saturation} suffix="" bipolar onChange={(value) => props.setAdjustments((previous) => ({ ...previous, saturation: value }))} />
        <RangeField label="Sharpen" min="0" max="100" value={props.adjustments.sharpen} suffix="%" onChange={(value) => props.setAdjustments((previous) => ({ ...previous, sharpen: value }))} />
        <RangeField label="Blur" min="0" max="20" value={props.adjustments.blur} suffix="px" onChange={(value) => props.setAdjustments((previous) => ({ ...previous, blur: value }))} />
        <ButtonRow>
          <button type="button" className="fw-btn fw-btn--sm" disabled={!activeDoc} onClick={props.onResetAdjustments}>Reset</button>
          <button type="button" className="fw-btn fw-btn--primary fw-btn--sm" disabled={!activeDoc} onClick={props.onApplyAdjustments}>Apply adjustments</button>
        </ButtonRow>
      </Section>

      <BackgroundSection {...props} />
    </>
  );
}

function BackgroundSection({ activeDoc, backgroundProgress, fastBackgroundRemoved, onRemoveBackground, onCancelBackground }) {
  const [modelHere, setModelHere] = useState(false);
  useEffect(() => {
    let current = true;
    void bestModelIsHere().then((here) => { if (current) setModelHere(here); });
    return () => { current = false; };
  }, [backgroundProgress.busy]);
  const cost = modelHere ? 'about 20 seconds' : `one-time ${formatMegabytes(backgroundModel('best').byteLength)} download, about 20 seconds`;
  const disabled = !activeDoc || backgroundProgress.busy;
  return (
    <Section id="bg-remove" title="Background" iconName="scissors">
      <p className="oo-img-sub">
        {fastBackgroundRemoved ? 'Something missing or a rough edge? ' : 'Images never leave your device. '}
        Best quality handles hair and complex edges much better ({cost}).
      </p>
      {hasLittleMemory() && (
        <p className="oo-img-sub">Best quality needs about 2.5 GB of free memory. This device may not have it.</p>
      )}
      {backgroundProgress.label && (
        <ProgressBar label={backgroundProgress.label} value={backgroundProgress.value} className="oo-img-progress" />
      )}
      <ButtonRow>
        {!fastBackgroundRemoved && (
          <button type="button" className="fw-btn fw-btn--sm" disabled={disabled} onClick={() => onRemoveBackground('fast')}>Remove background</button>
        )}
        <button type="button" className="fw-btn fw-btn--sm" disabled={disabled} onClick={() => onRemoveBackground('best')}>Best quality</button>
        {backgroundProgress.busy && (
          <button type="button" className="fw-btn fw-btn--ghost fw-btn--sm" onClick={onCancelBackground}>Cancel</button>
        )}
      </ButtonRow>
    </Section>
  );
}

function QuickButton({ label, short, iconName, active, disabled, onClick, kbd }) {
  return (
    <button
      type="button"
      className="oo-img-qbtn"
      aria-label={label}
      aria-pressed={active === undefined ? undefined : active}
      title={kbd ? `${label} (${kbd})` : label}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon name={iconName} size={18} />
      <span>{short || label}</span>
    </button>
  );
}

function MarkupPanel(props) {
  const { activeTool, settings, setSettings, selectedElement } = props;
  const tool = TOOL_GROUPS.find((item) => item.id === activeTool);
  const update = (patch) => setSettings((previous) => ({ ...previous, ...patch }));
  const updateSelected = (patch) => selectedElement && props.patchElement(selectedElement.id, patch);
  const showOptions = ['brush', 'pencil', 'eraser', 'fill', 'text', 'shape', 'eyedrop', 'pan'].includes(activeTool) || (activeTool === 'select');
  // Hints name the gestures of the device in hand (no wheel or Space on a phone).
  const touch = useMediaQuery('(pointer: coarse)');
  const click = touch ? 'Tap' : 'Click';
  return (
    <>
      <Section id="markup" className="oo-img-sec-tools">
        <div className="oo-img-quick oo-img-tools" role="group" aria-label="Markup tools">
          {MARKUP_TOOLS.map((id) => {
            const item = TOOL_GROUPS.find((entry) => entry.id === id);
            return (
              <QuickButton
                key={id}
                label={item.label}
                iconName={item.icon}
                kbd={item.key}
                active={activeTool === id}
                disabled={!props.activeDoc}
                onClick={() => props.chooseCanvasTool(id)}
              />
            );
          })}
        </div>
      </Section>

      {showOptions && (
        <Section title={tool?.label || 'Tool'} iconName={tool?.icon}>
          <div className="oo-img-tool-options" role="group" aria-label="Tool options">
            {(activeTool === 'brush' || activeTool === 'pencil' || activeTool === 'eraser' || activeTool === 'text') && (
              <>
                {activeTool !== 'eraser' && <ColorField label="Color" value={settings.stroke} onChange={(value) => update({ stroke: value })} />}
                {(activeTool === 'brush' || activeTool === 'eraser') && (
                  <RangeField label="Size" min="1" max="120" value={settings.size} suffix="px" onChange={(value) => update({ size: value })} />
                )}
                <RangeField label="Opacity" min="0" max="100" value={settings.opacity} suffix="%" onChange={(value) => update({ opacity: value })} />
              </>
            )}
            {activeTool === 'fill' && <ColorField label="Fill" value={settings.fill} onChange={(value) => update({ fill: value })} />}
            {activeTool === 'text' && (
              <>
                <TextField label="Text" value={settings.text} onChange={(value) => update({ text: value })} />
                <div className="oo-img-two-col">
                  <NumberStepper label="Size" value={settings.fontSize} min={1} step={4} suffix="px" onChange={(value) => update({ fontSize: value })} />
                  <SelectField label="Weight" value={settings.fontWeight} onChange={(value) => update({ fontWeight: value })}>
                    <option value="400">Regular</option>
                    <option value="700">Bold</option>
                    <option value="900">Black</option>
                  </SelectField>
                </div>
                <SelectField label="Font" value={settings.fontFamily} onChange={(value) => update({ fontFamily: value })}>
                  {TEXT_FONTS.map((font) => <option key={font.value} value={font.value}>{font.label}</option>)}
                </SelectField>
                <div className="oo-img-two-col">
                  <ColorField label="Outline" value={settings.textStroke} onChange={(value) => update({ textStroke: value })} />
                  <NumberStepper label="Outline width" value={settings.textStrokeWidth} min={0} step={1} suffix="px" onChange={(value) => update({ textStrokeWidth: value })} />
                </div>
                <AlignField label="Text align" value={settings.textAlign} onChange={(textAlign) => update({ textAlign })} />
                <p className="oo-img-sub">{click} the image to add text. Double-{touch ? 'tap' : 'click'} text with Select to edit it.</p>
              </>
            )}
            {activeTool === 'shape' && (
              <>
                <SelectField label="Shape" value={settings.shapeKind} onChange={(value) => update({ shapeKind: value })}>
                  {SHAPE_KINDS.map((shape) => <option key={shape.value} value={shape.value}>{shape.label}</option>)}
                </SelectField>
                <div className="oo-img-two-col">
                  <ColorField label="Stroke" value={settings.shapeStroke} onChange={(value) => update({ shapeStroke: value })} />
                  <NumberStepper label="Width" value={settings.shapeStrokeWidth} min={1} step={1} suffix="px" onChange={(value) => update({ shapeStrokeWidth: value })} />
                </div>
                <label className="fw-toggle oo-img-check">
                  <input type="checkbox" checked={settings.shapeFillEnabled} onChange={(event) => update({ shapeFillEnabled: event.target.checked })} />
                  <span>Fill shape</span>
                </label>
                <ColorField label="Fill" disabled={!settings.shapeFillEnabled} value={settings.shapeFill || '#ffffff'} onChange={(value) => update({ shapeFill: value, shapeFillEnabled: true })} />
              </>
            )}
            {activeTool === 'pan' && (touch
              ? <p className="oo-img-sub">Drag to move the image, pinch to zoom, double-tap to zoom in or back to Fit. Two fingers pan and zoom with every tool.</p>
              : <p className="oo-img-sub">Drag to move the canvas. The wheel zooms at the pointer (switch in the zoom menu), Shift+wheel moves sideways, pinch zooms. Hold Space or use the middle button to pan with any tool.</p>)}
            {activeTool === 'eyedrop' && <p className="oo-img-sub">{click} the image to sample a color into Stroke and Fill. The hex value is copied.</p>}
            {activeTool === 'select' && !selectedElement && <p className="oo-img-sub">{click} a text or shape to select it. Drag to move it.</p>}
            {activeTool === 'select' && selectedElement && (
              <>
                <span className="oo-img-inspector-note">{elementName(selectedElement)}</span>
                <RangeField label="Opacity" min="0" max="100" value={selectedElement.opacity ?? 100} suffix="%" onChange={(value) => updateSelected({ opacity: value })} />
                {selectedElement.type === 'text' && (
                  <>
                    <ButtonRow>
                      <button type="button" className="fw-btn fw-btn--sm" onClick={props.onEditSelectedText}>Edit text</button>
                    </ButtonRow>
                    <ColorField label="Color" value={selectedElement.color || settings.stroke} onChange={(value) => updateSelected({ color: value })} />
                    <div className="oo-img-two-col">
                      <NumberStepper label="Size" value={Math.round(selectedElement.fontSize || 36)} min={1} step={4} suffix="px" onChange={(value) => updateSelected({ fontSize: value })} />
                      <NumberStepper label="Width" value={Math.round(selectedElement.w || 240)} min={20} step={20} suffix="px" onChange={(value) => updateSelected({ w: Number(value) })} />
                    </div>
                    <SelectField label="Font" value={selectedElement.fontFamily || settings.fontFamily} onChange={(value) => updateSelected({ fontFamily: value })}>
                      {TEXT_FONTS.map((font) => <option key={font.value} value={font.value}>{font.label}</option>)}
                    </SelectField>
                    <SelectField label="Weight" value={selectedElement.fontWeight || '900'} onChange={(value) => updateSelected({ fontWeight: value })}>
                      <option value="400">Regular</option>
                      <option value="700">Bold</option>
                      <option value="900">Black</option>
                    </SelectField>
                    <div className="oo-img-two-col">
                      <ColorField label="Outline" value={selectedElement.textStroke || '#000000'} onChange={(value) => updateSelected({ textStroke: value })} />
                      <NumberStepper label="Outline width" value={selectedElement.textStrokeWidth ?? 0} min={0} step={1} suffix="px" onChange={(value) => updateSelected({ textStrokeWidth: value })} />
                    </div>
                    <AlignField label="Selected text align" value={selectedElement.textAlign || 'center'} onChange={(textAlign) => updateSelected({ textAlign })} />
                  </>
                )}
                {selectedElement.type === 'shape' && (
                  <>
                    <SelectField label="Shape" value={selectedElement.shape || settings.shapeKind} onChange={(value) => updateSelected({ shape: value })}>
                      {SHAPE_KINDS.map((shape) => <option key={shape.value} value={shape.value}>{shape.label}</option>)}
                    </SelectField>
                    <div className="oo-img-two-col">
                      <ColorField label="Stroke" value={selectedElement.stroke || settings.shapeStroke} onChange={(value) => updateSelected({ stroke: value })} />
                      <NumberStepper label="Width" value={selectedElement.strokeWidth || 4} min={1} step={1} suffix="px" onChange={(value) => updateSelected({ strokeWidth: value })} />
                    </div>
                    <label className="fw-toggle oo-img-check">
                      <input type="checkbox" checked={(selectedElement.fill || 'transparent') !== 'transparent'} onChange={(event) => updateSelected({ fill: event.target.checked ? settings.shapeFill || '#ffffff' : 'transparent' })} />
                      <span>Fill shape</span>
                    </label>
                    <ColorField label="Fill" disabled={(selectedElement.fill || 'transparent') === 'transparent'} value={(selectedElement.fill || 'transparent') === 'transparent' ? settings.shapeFill || '#ffffff' : selectedElement.fill} onChange={(value) => updateSelected({ fill: value })} />
                  </>
                )}
              </>
            )}
          </div>
        </Section>
      )}

      <LayersSection {...props} />
    </>
  );
}

function LayersSection({
  elements,
  layerOrder,
  imageOpacity,
  selectedId,
  setSelectedLayer,
  patchElement,
  patchImageLayer,
  deleteElement,
  duplicateElement,
  moveLayerOrder,
}) {
  const elementMap = new Map(elements.map((element) => [element.id, element]));
  const orderedLayers = normalizedLayerOrder(layerOrder, elements)
    .map((layerId) => (layerId === IMAGE_LAYER_ID
      ? { id: IMAGE_LAYER_ID, type: 'image', name: 'Image', opacity: imageOpacity ?? 100 }
      : elementMap.get(layerId)))
    .filter(Boolean);
  const visibleLayers = [...orderedLayers].reverse();
  const selected = orderedLayers.find((layer) => layer.id === selectedId) || null;
  const selectedIndex = orderedLayers.findIndex((layer) => layer.id === selectedId);
  const selectedIsImage = selected?.id === IMAGE_LAYER_ID;
  const patchSelectedOpacity = (value) => {
    if (!selected) return;
    if (selectedIsImage) patchImageLayer({ imageOpacity: value });
    else patchElement(selected.id, { opacity: value });
  };
  return (
    <Section id="layers" title={`Layers · ${orderedLayers.length}`} iconName="layers" className="oo-img-layers">
      <div className="oo-img-layer-list" role="group" aria-label="Layers">
        {visibleLayers.map((layer) => {
          const actualIndex = orderedLayers.findIndex((item) => item.id === layer.id);
          const isImage = layer.id === IMAGE_LAYER_ID;
          return (
            <button
              type="button"
              key={layer.id}
              className={`oo-img-layer-row${layer.id === selectedId ? ' active' : ''}`}
              aria-pressed={layer.id === selectedId}
              onClick={() => setSelectedLayer(layer.id)}
            >
              <Icon name={isImage ? 'image' : layer.type === 'text' ? 'type' : 'shapes'} />
              <span className="oo-img-layer-text">
                <b>{isImage ? 'Image' : layer.name || elementName(layer)}</b>
                <small>{isImage ? 'Base image' : layer.type === 'text' ? 'Text' : SHAPE_KINDS.find((item) => item.value === layer.shape)?.label || 'Shape'} · {layer.opacity ?? 100}%</small>
              </span>
              <span className="oo-img-layer-order" aria-hidden="true">{actualIndex + 1}</span>
            </button>
          );
        })}
        {visibleLayers.length <= 1 && <p className="oo-img-sub oo-img-layer-empty">No elements yet. Text and shapes become layers.</p>}
      </div>
      {selected && (
        <div className="oo-img-layer-props">
          {!selectedIsImage && (
            <TextField label="Name" value={selected.name || elementName(selected)} onChange={(value) => patchElement(selected.id, { name: value })} />
          )}
          <RangeField label="Layer opacity" min="0" max="100" value={selected.opacity ?? 100} suffix="%" onChange={patchSelectedOpacity} />
          <div className="oo-img-two-col">
            <button type="button" className="fw-btn fw-btn--sm" disabled={selectedIndex >= orderedLayers.length - 1} onClick={() => moveLayerOrder(selected.id, orderedLayers.length)}>
              <Icon name="arrow-up" />
              <span>Front</span>
            </button>
            <button type="button" className="fw-btn fw-btn--sm" disabled={selectedIndex <= 0} onClick={() => moveLayerOrder(selected.id, -orderedLayers.length)}>
              <Icon name="arrow-down" />
              <span>Back</span>
            </button>
            {!selectedIsImage && (
              <>
                <button type="button" className="fw-btn fw-btn--sm" onClick={() => duplicateElement(selected.id)}>
                  <Icon name="copy" />
                  <span>Duplicate</span>
                </button>
                <button type="button" className="fw-btn fw-btn--sm oo-img-danger" onClick={() => deleteElement(selected.id)}>
                  <Icon name="trash-2" />
                  <span>Delete</span>
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </Section>
  );
}

const EXACT_RESIZE_MODE = { id: 'exact', label: 'Exact size', unit: 'px', presets: [] };

function ResizePanel(props) {
  const {
    activeDoc,
    activeVersion,
    docs,
    docCount,
    settings,
    setSettings,
    resizeDraft,
    updateResizeDraft,
    resizeScope,
    setResizeScope,
    singleResizeMode,
    setSingleResizeMode,
    batchResize,
    setBatchResize,
    batchResizeProgress,
  } = props;
  const update = (patch) => setSettings((previous) => ({ ...previous, ...patch }));
  const updateBatchResize = (patch) => setBatchResize((previous) => ({ ...previous, ...patch }));
  const batch = resizeScope === 'all' && docCount >= 2;
  const modeId = batch ? batchResize.mode : singleResizeMode;
  const modes = batch ? RESIZE_MODES : [EXACT_RESIZE_MODE, ...RESIZE_MODES];
  const selectedMode = modes.find((item) => item.id === modeId) || modes[0];
  const setModeId = (id) => (batch ? updateBatchResize({ mode: id }) : setSingleResizeMode(id));

  let singleSize = null;
  let singleError = '';
  if (!batch && activeVersion) {
    if (selectedMode.id === 'exact') {
      const w = Math.round(Number(resizeDraft.width));
      const h = Math.round(Number(resizeDraft.height));
      if (w >= 1 && h >= 1) singleSize = { width: w, height: h };
      else singleError = 'Enter a valid width and height.';
    } else {
      try {
        singleSize = targetSize(activeVersion.width, activeVersion.height, { ...batchResizeOptions(batchResize), mode: selectedMode.id });
      } catch (error) {
        singleError = error.message || 'Enter a valid size.';
      }
    }
  }

  let batchResizeError = '';
  const batchResizeItems = docs.map((doc) => {
    const version = currentVersion(doc);
    try {
      return { doc, version, size: targetSize(version.width, version.height, batchResizeOptions(batchResize)) };
    } catch (error) {
      batchResizeError ||= error.message || 'Enter a valid size.';
      return { doc, version, size: null };
    }
  });
  const batchResizeCount = batchResizeItems.filter(({ version, size }) => (
    size && (size.width !== version.width || size.height !== version.height)
  )).length;
  const batchUsesLossyFormat = batchResize.format === 'original'
    ? docs.some((doc) => isLossyMime(batchOutputMime(doc, 'original', props.canEncodeAvif)))
    : isLossyMime(batchResize.format);
  const singleUnchanged = singleSize && activeVersion && singleSize.width === activeVersion.width && singleSize.height === activeVersion.height;

  return (
    <>
      <Section id="resize">
        {docCount >= 2 && (
          <div className="fw-seg oo-img-seg oo-img-resize-scope" role="group" aria-label="Resize scope">
            <button type="button" className="fw-seg__opt" aria-pressed={!batch} onClick={() => setResizeScope('single')}>This image</button>
            <button type="button" className="fw-seg__opt" aria-pressed={batch} onClick={() => setResizeScope('all')}>All images ({docCount})</button>
          </div>
        )}
        <SelectField label="Size mode" value={selectedMode.id} onChange={setModeId}>
          {modes.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </SelectField>

        {selectedMode.id === 'exact' ? (
          <>
            <div className="oo-img-two-col">
              <TextField label="Width" type="number" value={resizeDraft.width} onChange={(value) => updateResizeDraft({ width: value })} />
              <TextField label="Height" type="number" value={resizeDraft.height} onChange={(value) => updateResizeDraft({ height: value })} />
            </div>
            <label className="fw-toggle oo-img-check">
              <input type="checkbox" checked={settings.keepAspect} onChange={(event) => update({ keepAspect: event.target.checked })} />
              <span>Keep aspect ratio</span>
            </label>
          </>
        ) : selectedMode.id === 'fit' ? (
          <div className="oo-img-two-col">
            <TextField label="Box width (px)" type="number" value={batchResize.boxWidth} onChange={(boxWidth) => updateBatchResize({ boxWidth })} />
            <TextField label="Box height (px)" type="number" value={batchResize.boxHeight} onChange={(boxHeight) => updateBatchResize({ boxHeight })} />
          </div>
        ) : (
          <TextField label={`Size (${selectedMode.unit})`} type="number" value={batchResize.value} onChange={(value) => updateBatchResize({ value })} />
        )}
        {selectedMode.presets.length > 0 && (
          <div className="fw-chips oo-img-resize-presets" role="group" aria-label="Size presets">
            {selectedMode.presets.map((preset) => (
              <button type="button" key={preset} className="fw-chip" aria-pressed={String(batchResize.value) === String(preset)} onClick={() => updateBatchResize({ value: String(preset) })}>
                {preset}{selectedMode.unit === '%' ? ' %' : ''}
              </button>
            ))}
          </div>
        )}
        {selectedMode.id !== 'percent' && selectedMode.id !== 'exact' && (
          <label className="fw-toggle oo-img-check">
            <input type="checkbox" checked={!batchResize.allowUpscale} onChange={(event) => updateBatchResize({ allowUpscale: !event.target.checked })} />
            <span>Don&apos;t enlarge smaller images</span>
          </label>
        )}

        {!batch && (
          <>
            {activeVersion && (
              <p className="oo-img-resize-summary" aria-live="polite">
                <span>{activeVersion.width}×{activeVersion.height}</span>
                <Icon name="arrow-right" size={12} />
                <b>{singleSize ? `${singleSize.width}×${singleSize.height}` : '—'}</b>
                {singleUnchanged && <span className="oo-img-muted">unchanged</span>}
              </p>
            )}
            {singleError && <p className="fw-field__error">{singleError}</p>}
            <ButtonRow primary>
              <button type="button" className="fw-btn fw-btn--primary fw-btn--sm" disabled={!activeDoc || !singleSize || singleUnchanged} onClick={() => singleSize && props.onApplyResize(singleSize)}>Apply resize</button>
            </ButtonRow>
            <p className="oo-img-sub">The resized image replaces the current version (undoable). Save it with Download or Compress.</p>
          </>
        )}
      </Section>

      {batch && (
        <>
          <Section title="Output" iconName="file-image" className="oo-img-batch-output">
            <SelectField label="Format" value={batchResize.format} onChange={(format) => updateBatchResize({ format })}>
              <option value="original">Keep original</option>
              <option value="image/jpeg">JPEG</option>
              <option value="image/webp">WebP</option>
              <option value="image/png">PNG</option>
              {props.canEncodeAvif && <option value="image/avif">AVIF</option>}
            </SelectField>
            {batchUsesLossyFormat && (
              <>
                <RangeField label="Quality" min="1" max="100" value={batchResize.quality} suffix="%" onChange={(quality) => updateBatchResize({ quality })} />
                <TextField label="Max file size (KB)" type="number" value={batchResize.targetKb} onChange={(targetKb) => updateBatchResize({ targetKb })} />
              </>
            )}
            <p className="oo-img-sub">ZIP names: <code>name-WIDTHxHEIGHT.ext</code></p>
          </Section>

          <Section title={`${docCount} images · ${batchResizeCount} will be resized`} iconName="images">
            <div className="oo-img-resize-preview" aria-label="Batch resize preview">
              <div className="oo-img-resize-preview-list">
                {batchResizeItems.map(({ doc, version, size }) => {
                  const unchanged = size && size.width === version.width && size.height === version.height;
                  return (
                    <div key={doc.id} className={unchanged ? 'unchanged' : ''}>
                      <b title={doc.title}>{doc.title}</b>
                      <span>{version.width}×{version.height}{size && !unchanged ? ` → ${size.width}×${size.height}` : ''}{unchanged ? ' unchanged' : ''}</span>
                    </div>
                  );
                })}
              </div>
              <p>{docCount} images · {batchResizeCount} will be resized</p>
            </div>
            {batchResizeError && <p className="fw-field__error">{batchResizeError}</p>}
            {batchResizeProgress.busy && (
              <ProgressBar
                className="oo-img-batch-progress"
                label={`Resizing ${batchResizeProgress.current} / ${batchResizeProgress.total}…`}
                value={batchResizeProgress.total ? (batchResizeProgress.current - 1) / batchResizeProgress.total : 0}
              />
            )}
            <div className="oo-img-button-row is-primary oo-img-batch-actions">
              <button type="button" className="fw-btn fw-btn--primary fw-btn--sm" disabled={batchResizeProgress.busy || Boolean(batchResizeError)} onClick={props.onDownloadBatchResize}>Resize &amp; download ZIP ({docCount})</button>
              <button type="button" className="fw-btn fw-btn--sm" disabled={batchResizeProgress.busy || Boolean(batchResizeError)} onClick={props.onApplyBatchResize}>Apply to all in editor</button>
            </div>
          </Section>
        </>
      )}
    </>
  );
}

function CompressPanel(props) {
  const { activeDoc, activeVersion, settings, setSettings, docCount } = props;
  const update = (patch) => setSettings((previous) => ({ ...previous, ...patch }));
  return (
    <Section id="compress">
      <SelectField label="Format" value={settings.compressFormat} onChange={(value) => update({ compressFormat: value })}>
        <option value="image/jpeg">JPEG</option>
        <option value="image/webp">WebP</option>
        <option value="image/png">PNG</option>
        {props.canEncodeAvif && <option value="image/avif">AVIF</option>}
      </SelectField>
      {isLossyMime(settings.compressFormat) ? (
        <>
          <RangeField label="Quality" min="1" max="100" value={settings.compressQuality} suffix="%" onChange={(value) => update({ compressQuality: value })} />
          <TextField label="Target size (KB, optional)" type="number" value={settings.compressTargetKb} onChange={(value) => update({ compressTargetKb: value })} />
        </>
      ) : <p className="oo-img-sub">PNG is lossless; quality and target size do not apply.</p>}
      <MetadataField value={settings.metadataMode} onChange={(value) => update({ metadataMode: value })} available={canPreserveOriginal(activeDoc, settings.compressFormat)} />
      <OutputPreview doc={activeDoc} version={activeVersion} preview={props.compressPreview} />
      <ButtonRow primary>
        <button type="button" className="fw-btn fw-btn--primary fw-btn--sm" disabled={!activeDoc} onClick={props.onDownloadCompress}>Download</button>
        <button type="button" className="fw-btn fw-btn--sm" disabled={!docCount} onClick={props.onBatchCompress}>ZIP all</button>
        <button type="button" className="fw-btn fw-btn--sm" disabled={!activeDoc} onClick={props.onApplyCompress} title="Replace the current version with the compressed one (undoable)">Apply</button>
      </ButtonRow>
    </Section>
  );
}

function InspectPanel(props) {
  const { activeDoc, exifRows, palette, ocrState, setOcrState } = props;
  return (
    <>
      <Section id="exif" title="Metadata" iconName="file-text">
        <ButtonRow>
          <button type="button" className="fw-btn fw-btn--sm" disabled={!activeDoc} onClick={props.onReadExif}>Read EXIF</button>
          <button type="button" className="fw-btn fw-btn--sm" disabled={!activeDoc} onClick={props.onStripExif}>Strip metadata</button>
        </ButtonRow>
        <div className="oo-img-table-wrap">
          <table className="fw-table">
            <tbody>
              {exifRows.length ? exifRows.map(([key, value]) => (
                <tr key={key}><th scope="row">{key}</th><td>{value}</td></tr>
              )) : <tr><td className="oo-img-muted">No metadata loaded.</td></tr>}
            </tbody>
          </table>
        </div>
      </Section>

      <Section id="color-picker" title="Colors" iconName="palette">
        <ButtonRow>
          <button type="button" className="fw-btn fw-btn--sm" disabled={!activeDoc} onClick={props.onExtractPalette}>Extract palette</button>
          <button type="button" className="fw-btn fw-btn--ghost fw-btn--sm" disabled={!activeDoc} onClick={() => props.chooseCanvasTool('eyedrop')}>
            <Icon name="pipette" />
            <span>Pick from image</span>
          </button>
        </ButtonRow>
        {palette.length > 0 && (
          <div className="oo-img-palette">
            {palette.map((item) => (
              <button type="button" key={item.hex} title={`Copy ${item.hex}`} onClick={() => props.onCopyText(item.hex)}>
                <span style={{ background: item.hex }} />
                <b>{item.hex}</b>
              </button>
            ))}
          </div>
        )}
      </Section>

      <Section id="ocr" title="Text recognition (OCR)" iconName="scan-text">
        <div className="oo-img-two-col">
          <SelectField label="Language" value={ocrState.lang} onChange={(value) => setOcrState((previous) => ({ ...previous, lang: value }))}>
            {OCR_LANGUAGES.map((lang) => <option key={lang.code} value={lang.code}>{lang.label}</option>)}
          </SelectField>
          <SelectField label="Layout" value={ocrState.psm} onChange={(value) => setOcrState((previous) => ({ ...previous, psm: value }))}>
            {OCR_PSM.map((psm) => <option key={psm.code} value={psm.code}>{psm.label}</option>)}
          </SelectField>
        </div>
        <label className="fw-toggle oo-img-check">
          <input type="checkbox" checked={ocrState.preserveSpaces} onChange={(event) => setOcrState((previous) => ({ ...previous, preserveSpaces: event.target.checked }))} />
          <span>Preserve spacing</span>
        </label>
        <ButtonRow>
          <button type="button" className="fw-btn fw-btn--sm" disabled={!activeDoc || Boolean(ocrState.progress)} onClick={props.onRunOcr}>Extract text</button>
        </ButtonRow>
        {ocrState.progress && (
          <ProgressBar className="oo-img-progress" label={ocrState.progress} value={ocrState.progressValue} />
        )}
        <div className="fw-seg fw-seg--sm oo-img-seg" role="group" aria-label="OCR overlay">
          {['off', 'words', 'lines', 'blocks'].map((overlayMode) => (
            <button
              type="button"
              key={overlayMode}
              className="fw-seg__opt"
              aria-pressed={ocrState.overlay === overlayMode}
              disabled={overlayMode !== 'off' && !ocrState.boxSets?.[overlayMode]?.length}
              onClick={() => {
                setOcrState((previous) => ({
                  ...previous,
                  overlay: overlayMode,
                  boxes: overlayMode === 'off' ? [] : previous.boxSets?.[overlayMode] || [],
                }));
              }}
            >
              {overlayMode[0].toUpperCase() + overlayMode.slice(1)}
            </button>
          ))}
        </div>
        <textarea
          className="fw-textarea oo-img-ocr-text"
          readOnly
          aria-label="Recognized text"
          value={ocrState.text}
          placeholder="Recognized text appears here."
        />
        <ButtonRow>
          <button type="button" className="fw-btn fw-btn--sm" disabled={!ocrState.text} onClick={() => props.onCopyText(ocrState.text)}>Copy</button>
          <button
            type="button"
            className="fw-btn fw-btn--sm"
            disabled={!ocrState.text}
            onClick={() => downloadBlob(new Blob([ocrState.text], { type: 'text/plain;charset=utf-8' }), `${stripExt(activeDoc?.title || 'image')}.txt`)}
          >
            Download .txt
          </button>
          {ocrState.confidence != null && <span className="oo-img-muted">{ocrState.confidence}% confidence</span>}
        </ButtonRow>
      </Section>
    </>
  );
}

function ExportPanel(props) {
  const { activeDoc, activeVersion, settings, setSettings, docCount } = props;
  const update = (patch) => setSettings((previous) => ({ ...previous, ...patch }));
  const resolvedExportMime = exportMimeForDocument(activeDoc, settings.exportFormat, props.canEncodeAvif);
  return (
    <>
      <Section id="export">
        <SelectField label="Format" value={settings.exportFormat} onChange={(value) => update({ exportFormat: value })}>
          <option value="original">Original format{activeDoc ? ` (${extForMime(exportMimeForDocument(activeDoc, 'original', props.canEncodeAvif)).toUpperCase()})` : ''}</option>
          <option value="image/png">PNG</option>
          <option value="image/jpeg">JPEG</option>
          <option value="image/webp">WebP</option>
          {props.canEncodeAvif && <option value="image/avif">AVIF</option>}
        </SelectField>
        {isLossyMime(resolvedExportMime) ? (
          <>
            <RangeField label="Quality" min="1" max="100" value={settings.exportQuality} suffix="%" onChange={(value) => update({ exportQuality: value })} />
            <TextField label="Target size (KB, optional)" type="number" value={settings.targetSizeKb} onChange={(value) => update({ targetSizeKb: value })} />
          </>
        ) : <p className="oo-img-sub">PNG is lossless; quality and target size do not apply.</p>}
        <MetadataField value={settings.metadataMode} onChange={(value) => update({ metadataMode: value })} available={canPreserveOriginal(activeDoc, resolvedExportMime)} />
        <OutputPreview doc={activeDoc} version={activeVersion} preview={props.exportPreview} />
        <ButtonRow primary>
          <button type="button" className="fw-btn fw-btn--primary fw-btn--sm" disabled={!activeDoc} onClick={props.onDownload}>Download active</button>
          <button type="button" className="fw-btn fw-btn--sm" disabled={!docCount} onClick={props.onDownloadAll}>Download all ZIP</button>
        </ButtonRow>
      </Section>

      <Section id="favicon" title="Favicons" iconName="image">
        <p className="oo-img-sub">PNG sizes {FAVICON_SIZES.join(', ')} px, centred and cropped to a square, in one ZIP.</p>
        <ButtonRow>
          <button type="button" className="fw-btn fw-btn--sm" disabled={!activeDoc} onClick={props.onGenerateFavicons}>Download ZIP</button>
        </ButtonRow>
      </Section>

      <Section id="history" title="Session" iconName="history">
        <p className="oo-img-sub">Undo and Redo sit in the bar above the image. Every open image and its history stay in this browser until you close them.</p>
        <ButtonRow>
          <button type="button" className="fw-btn fw-btn--sm" disabled={!activeDoc} onClick={props.onReset}>Reset active</button>
          <button type="button" className="fw-btn fw-btn--sm oo-img-danger" disabled={!docCount} onClick={props.onCloseAll}>Close all</button>
        </ButtonRow>
      </Section>
    </>
  );
}

function ProgressBar({ label, value, className = '' }) {
  const pct = Math.round(clamp(Number(value) || 0, 0, 1) * 100);
  return (
    <div className={`oo-img-progressbar ${className}`} aria-live="polite">
      <div className="oo-img-progressbar-row">
        <span>{label}</span>
        <b>{pct} %</b>
      </div>
      <div className="fw-progress fw-progress--thin">
        <div className="fw-progress__track" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <div className="fw-progress__bar" style={{ '--value': `${pct}%` }} />
        </div>
      </div>
    </div>
  );
}

function MetadataField({ value, onChange, available }) {
  return (
    <>
      <SelectField label="ICC / EXIF" value={value} onChange={onChange}>
        <option value="strip">Strip metadata (smaller)</option>
        <option value="preserve">Preserve untouched original</option>
      </SelectField>
      {value === 'preserve' && (
        <p className={`oo-img-sub${available ? '' : ' warning'}`}>
          {available
            ? 'The original bytes are exported unchanged, preserving ICC and EXIF. Quality and target size are skipped.'
            : 'Exact preservation is unavailable after edits or format conversion. This export will strip metadata to avoid incorrect color profiles or EXIF rotation.'}
        </p>
      )}
    </>
  );
}

function OutputPreview({ doc, version, preview }) {
  if (!doc || !version) return null;
  const current = version.size || version.blob?.size || 0;
  const difference = preview.size ? savingsPercent(current, preview.size) : 0;
  return (
    <div className={`oo-img-output-preview${preview.busy ? ' is-busy' : ''}`} aria-live="polite" aria-busy={preview.busy || undefined}>
      <div className="oo-img-output-images">
        <figure>
          <img src={preview.beforeUrl || doc.currentUrl} alt="Before export" />
          <figcaption>Before</figcaption>
        </figure>
        <figure>
          {preview.url ? <img src={preview.url} alt="Export preview" /> : <span className="fw-skel" aria-hidden="true" />}
          {preview.busy && <span className="oo-img-output-spinner"><span className="fw-spinner" role="status" aria-label="Calculating preview" /></span>}
          <figcaption>After</figcaption>
        </figure>
      </div>
      <div className="oo-img-output-stats">
        <span>Current <b>{formatFileSize(current)}</b></span>
        <span>Output <b>{preview.busy ? 'Calculating…' : preview.size ? formatFileSize(preview.size) : '—'}</b></span>
        {preview.size > 0 && !preview.busy && <span>Saving <b className={difference < 0 ? 'is-up' : ''}>{difference}%</b></span>}
        {preview.quality != null && <span>Quality <b>{Math.round(preview.quality * 100)}%</b></span>}
        {preview.preserved && <span><b>Original metadata kept</b></span>}
      </div>
      {preview.error && <p className="fw-field__error">{preview.error}</p>}
    </div>
  );
}

// `primary` rows hold a panel's main action; on a phone they stay pinned to the bottom of the sheet.
function ButtonRow({ children, primary = false }) {
  return <div className={`oo-img-button-row${primary ? ' is-primary' : ''}`}>{children}</div>;
}

function NumberStepper({ label, value, min = 0, step = 1, suffix = '', onChange }) {
  const numeric = Number(value);
  const safeValue = Number.isFinite(numeric) ? numeric : min;
  // While typing, the field shows what was typed (it may be empty or below the minimum for a moment); valid
  // numbers apply at once and the field settles on the applied value when it loses focus.
  const [draft, setDraft] = useState(null);
  const commit = (nextValue) => {
    const next = Math.max(Number(min), Math.round(Number(nextValue) || 0));
    onChange(String(next));
  };
  const type = (raw) => {
    setDraft(raw);
    const next = Number(raw);
    if (raw.trim() !== '' && Number.isFinite(next) && next >= Number(min)) onChange(String(Math.round(next)));
  };
  const settle = () => {
    if (draft === null) return;
    if (draft.trim() !== '') commit(draft);
    setDraft(null);
  };
  const stepBy = (delta) => {
    setDraft(null);
    commit(safeValue + delta);
  };
  // A <div>, not a <label>: inside a label, Safari forwards a click on "+" to the first button ("-") as well, so
  // the steppers did nothing there. The text label points at the input instead.
  const inputId = useId();
  return (
    <div className="fw-field oo-img-form-field oo-img-number-field">
      <label className="fw-field__label" htmlFor={inputId}>{label}{suffix ? <span className="oo-img-unit"> ({suffix})</span> : null}</label>
      <span className="fw-stepper oo-img-number-stepper">
        <button type="button" aria-label={`Decrease ${label}`} onClick={() => stepBy(-step)}>
          <Icon name="minus" />
        </button>
        <input
          id={inputId}
          type="number"
          inputMode="numeric"
          min={min}
          step={step}
          value={draft ?? value}
          onChange={(event) => type(event.target.value)}
          onBlur={settle}
          onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }}
        />
        <button type="button" aria-label={`Increase ${label}`} onClick={() => stepBy(step)}>
          <Icon name="plus" />
        </button>
      </span>
    </div>
  );
}

function TextField({ label, value, type = 'text', onChange }) {
  return (
    <label className="fw-field oo-img-form-field">
      <span className="fw-field__label">{label}</span>
      <input className="fw-input" type={type} value={value} inputMode={type === 'number' ? 'decimal' : undefined} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

function SelectField({ label, value, onChange, children }) {
  return (
    <label className="fw-field oo-img-form-field">
      <span className="fw-field__label">{label}</span>
      <select className="fw-select" value={value} onChange={(event) => onChange(event.target.value)}>
        {children}
      </select>
    </label>
  );
}

function ColorField({ label, value, onChange, disabled = false }) {
  return (
    <label className={`fw-field oo-img-form-field oo-img-color-field${disabled ? ' is-disabled' : ''}`}>
      <span className="fw-field__label">{label}</span>
      <span className="oo-img-color-input">
        <input type="color" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} />
        <span className="fw-mono">{String(value || '').toLowerCase()}</span>
      </span>
    </label>
  );
}

function AlignField({ label, value, onChange }) {
  return (
    <div className="fw-seg fw-seg--sm oo-img-seg" role="group" aria-label={label}>
      {['left', 'center', 'right'].map((align) => (
        <button type="button" key={align} className="fw-seg__opt" aria-pressed={value === align} aria-label={`Align ${align}`} onClick={() => onChange(align)}>
          <Icon name={`align-${align}`} />
        </button>
      ))}
    </div>
  );
}

function RangeField({ label, min, max, value, suffix, onChange, bipolar = false }) {
  const lo = Number(min);
  const hi = Number(max);
  const numeric = Number(value) || 0;
  const pct = hi > lo ? ((numeric - lo) / (hi - lo)) * 100 : 0;
  return (
    <label className={`fw-slider oo-img-form-field oo-img-range-field${bipolar ? ' is-bipolar' : ''}`}>
      <span className="fw-slider__label">{label}</span>
      <b className="fw-slider__value">{value}{suffix}</b>
      <input type="range" min={min} max={max} value={value} style={{ '--p': `${pct}%` }} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

export function mount(host) {
  if (!host) throw new Error('mount(host) requires a DOM element');
  const root = createRoot(host);
  root.render(<App />);
  return {
    unmount() {
      root.unmount();
    },
  };
}
