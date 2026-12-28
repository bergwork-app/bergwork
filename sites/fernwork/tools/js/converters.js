/**
 * Fernwork — File Converter
 * Images, Video and Audio tabs (engines + UI); Data, Tables and Documents live in ./converters/.
 */

import { showToast } from '../../assets/toast.js';
import { formatFileSize, downloadBlob, downloadZip, loadImage, getBaseName, uid, loadScript, escapeHtml } from '../../assets/utils.js';
import { icon as kitIcon } from '../../assets/kit/icons.js';
import { enhance } from '../../assets/kit/shell.js';
import { spinnerHtml } from '../../assets/kit/progress.js';
import { stableResize } from '../../assets/kit/stable-resize.js';
import { bindMoreOptions, createIntake, moreOptionsButton, progressRow } from './converters/ui.js';
import { initDataConverterTab } from './converters/data-converter.js';
import { initDocumentsConverterTab } from './converters/documents-converter.js';
import { initTableConverterTab } from './converters/table-converter.js';
import {
  assertImageBlobFormat,
  imageOutputExtension,
  imageOutputOptions,
  normalizeImageOutput,
} from './converters/image-formats.js';
import { errorMessage, uniqueFileName } from './converters/file-names.js';
import { heicToPngFile, isHeicFile } from './converters/heic-decoder.js';
import { decodeTiffToPng, getUtif } from './converters/tiff-decoder.js';
import { FFmpegSession, isCancellation } from './converters/ffmpeg-session.js';
import {
  DEFAULT_VIDEO_QUALITY,
  H264_OUTPUTS,
  ffmpegScaleFilter,
  ffmpegVideoEncoderArgs,
  parseFfmpegVideoSize,
  resolutionShortEdge,
  targetVideoSize,
} from './converters/video-encoding.js';
import { convertVideoWithWebCodecs, webCodecsVideoCandidate } from './converters/webcodecs-video.js';
import {
  copyJpegMetadata,
  decodeJxl,
  encodeAvif,
  encodeJxl,
  encodeBmp,
  encodeGif,
} from './converters/image-codecs.js';
import {
  DEFAULT_RESIZE,
  describeResize,
  encodeForTarget,
  RESIZE_MODES,
  resizedFileName,
  targetSize,
} from './image-resize-core.js';

// ═══════════════════════════════════════════════════════════════════
// IMAGE CONVERTER
// ═══════════════════════════════════════════════════════════════════

let imageFiles = []; // { id, file, originalUrl, outputFormat, quality, width, height, background, preserveMetadata, converted, convertedUrl }
let imageBatchResize = { ...DEFAULT_RESIZE, mode: 'original' };
let ffmpegCoreUrlsPromise = null;
let assetCacheDbPromise = null;
let activeConversionIntent = null;
let imageDefaultOutputFormat = 'image/jpeg';

const FFMPEG_WRAPPER_BASE = '/tools/js/converters/vendor';
// LGPL-only core built by scripts/build-ffmpeg-lgpl.sh (no x264/x265); see vendor/ffmpeg-lgpl/BUILD.md.
const FFMPEG_CORE_BASE = '/vendor/ffmpeg-lgpl';
const ASSET_CACHE_DB = 'fernwork-asset-cache';
const ASSET_CACHE_STORE = 'assets';
const FFMPEG_ASSET_PREFIX = 'ffmpeg-0.12.10-lgpl-5.1.6';
const FFMPEG_ASSETS = [
  {
    key: `${FFMPEG_ASSET_PREFIX}:core-js`,
    url: `${FFMPEG_CORE_BASE}/ffmpeg-core.js`,
    mime: 'text/javascript',
    start: 0.18,
    span: 0.22,
    label: 'Downloading FFmpeg core'
  },
  {
    key: `${FFMPEG_ASSET_PREFIX}:core-wasm`,
    url: `${FFMPEG_CORE_BASE}/ffmpeg-core.wasm`,
    mime: 'application/wasm',
    start: 0.40,
    span: 0.40,
    label: 'Downloading FFmpeg WASM'
  }
];

const IMAGE_INPUT_FORMATS = {
  jpeg: { accept: ['.jpg', '.jpeg'], label: 'JPG, JPEG' },
  jpg: { accept: ['.jpg', '.jpeg'], label: 'JPG, JPEG' },
  png: { accept: ['.png'], label: 'PNG' },
  webp: { accept: ['.webp'], label: 'WebP' },
  avif: { accept: ['.avif'], label: 'AVIF' },
  heic: { accept: ['.heic', '.heif', '.hif'], label: 'HEIC, HEIF' },
  heif: { accept: ['.heic', '.heif', '.hif'], label: 'HEIC, HEIF' },
  tiff: { accept: ['.tif', '.tiff'], label: 'TIF, TIFF' },
  tif: { accept: ['.tif', '.tiff'], label: 'TIF, TIFF' },
  bmp: { accept: ['.bmp'], label: 'BMP' },
  gif: { accept: ['.gif'], label: 'GIF' },
  ico: { accept: ['.ico'], label: 'ICO' },
  jxl: { accept: ['.jxl'], label: 'JPEG XL' }
};

const IMAGE_ACCEPT_ALL = {
  accept: ['.jpg', '.jpeg', '.png', '.webp', '.avif', '.bmp', '.gif', '.heic', '.heif', '.hif', '.tiff', '.tif', '.ico', '.jxl'],
  label: 'JPG, PNG, WebP, AVIF, BMP, GIF, HEIC, TIFF, ICO, JXL'
};

function imageAcceptForIntent() {
  if (activeConversionIntent?.tab !== 'image') return IMAGE_ACCEPT_ALL;
  return IMAGE_INPUT_FORMATS[String(activeConversionIntent.from || '').toLowerCase()] || IMAGE_ACCEPT_ALL;
}

function setActiveConversionIntent(intent) {
  activeConversionIntent = intent || window.__fernworkConversionIntent || null;
  imageDefaultOutputFormat = activeConversionIntent?.tab === 'image'
    ? (normalizeImageOutput(activeConversionIntent.output || activeConversionIntent.to) || 'image/jpeg')
    : 'image/jpeg';
}

function selectIfAvailable(selector, value, { dispatch = true } = {}) {
  if (!value) return;
  const select = document.querySelector(selector);
  if (!select) return;
  const option = [...select.options].find((item) => item.value === value);
  if (!option) return;
  select.value = value;
  if (dispatch) select.dispatchEvent(new Event('change', { bubbles: true }));
}

function applyConversionIntent() {
  const intent = activeConversionIntent;
  if (!intent) return;
  if (intent.tab === 'image') {
    selectIfAvailable('#img-format-all', imageDefaultOutputFormat, { dispatch: false });
  } else if (intent.tab === 'video') {
    selectIfAvailable('#video-format', intent.output || intent.to);
  } else if (intent.tab === 'audio') {
    selectIfAvailable('#audio-format', intent.output || intent.to);
  } else if (intent.tab === 'table-convert') {
    selectIfAvailable('#tc-from', intent.from);
    selectIfAvailable('#tc-to', intent.output || intent.to);
  } else if (intent.tab === 'data') {
    selectIfAvailable('#dc-from', intent.from);
    selectIfAvailable('#dc-to', intent.output || intent.to);
    document.querySelector('#dc-sample')?.click();
  } else if (intent.tab === 'documents') {
    selectIfAvailable('#doc-from', intent.from);
    selectIfAvailable('#doc-to', intent.output || intent.to);
  }
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function openAssetCacheDb() {
  if (!('indexedDB' in window)) return Promise.resolve(null);
  if (assetCacheDbPromise) return assetCacheDbPromise;
  assetCacheDbPromise = new Promise((resolve) => {
    const request = indexedDB.open(ASSET_CACHE_DB, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(ASSET_CACHE_STORE)) {
        db.createObjectStore(ASSET_CACHE_STORE, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
  return assetCacheDbPromise;
}

async function getCachedAsset(key) {
  const db = await openAssetCacheDb();
  if (!db) return null;
  return new Promise((resolve) => {
    const tx = db.transaction(ASSET_CACHE_STORE, 'readonly');
    const request = tx.objectStore(ASSET_CACHE_STORE).get(key);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => resolve(null);
  });
}

async function putCachedAsset(record) {
  const db = await openAssetCacheDb();
  if (!db) return;
  await new Promise((resolve) => {
    const tx = db.transaction(ASSET_CACHE_STORE, 'readwrite');
    tx.objectStore(ASSET_CACHE_STORE).put(record);
    tx.oncomplete = resolve;
    tx.onerror = resolve;
  });
}

async function areFFmpegAssetsCached() {
  const records = await Promise.all(FFMPEG_ASSETS.map((asset) => getCachedAsset(asset.key)));
  return records.every((record, index) => record?.url === FFMPEG_ASSETS[index].url && record?.blob instanceof Blob);
}

async function syncFFmpegWarnings() {
  const cached = await areFFmpegAssetsCached();
  document.querySelectorAll('.ffmpeg-cache-warning').forEach((warning) => {
    warning.classList.toggle('hidden', cached);
  });
  return cached;
}

async function fetchAssetBlob(asset, onProgress) {
  const response = await fetch(asset.url, { cache: 'force-cache' });
  if (!response.ok) throw new Error(`Failed to download ${asset.url}`);
  const total = Number(response.headers.get('content-length')) || 0;
  if (!response.body || !total) {
    const blob = await response.blob();
    onProgress?.(1);
    return blob;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;
    onProgress?.(Math.min(received / total, 1));
  }
  onProgress?.(1);
  return new Blob(chunks, { type: asset.mime });
}

async function getFFmpegAssetBlob(asset, updateProgress) {
  const cached = await getCachedAsset(asset.key);
  if (cached?.url === asset.url && cached.blob instanceof Blob) {
    updateProgress(asset.start + asset.span, `Using cached ${asset.label.replace(/^Downloading /, '')}`);
    return cached.blob;
  }

  const blob = await fetchAssetBlob(asset, (progress) => {
    updateProgress(asset.start + progress * asset.span, asset.label);
  });
  await putCachedAsset({
    key: asset.key,
    url: asset.url,
    mime: asset.mime,
    blob,
    savedAt: Date.now()
  });
  return blob;
}

function formatRemainingTime(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return 'calculating';
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds < 60) return `${seconds}s left`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes}m ${rest}s left` : `${minutes}m left`;
}

function createTimedProgress(fillEl, textEl) {
  const startedAt = performance.now();
  let lastValue = 0;
  return (value, label) => {
    lastValue = Math.max(lastValue, Math.min(Math.max(Number(value) || 0, 0), 1));
    const pct = Math.round(lastValue * 100);
    fillEl.style.width = `${pct}%`;
    const elapsed = performance.now() - startedAt;
    const remaining = lastValue > 0.02 && lastValue < 0.995
      ? formatRemainingTime((elapsed / lastValue) * (1 - lastValue))
      : 'calculating';
    textEl.textContent = `${label} · ${pct}% · ${remaining}`;
  };
}

async function createFFmpegInstance(updateProgress) {
  updateProgress(0.02, 'Loading FFmpeg wrapper');
  const ffmpegModulePromise = import(`${FFMPEG_WRAPPER_BASE}/ffmpeg-wrapper.js`);
  updateProgress(0.06, 'Loading FFmpeg utilities');
  const { FFmpeg, fetchFile } = await ffmpegModulePromise;
  updateProgress(0.1, 'Preparing FFmpeg core');

  if (!ffmpegCoreUrlsPromise) {
    ffmpegCoreUrlsPromise = (async () => {
      updateProgress(0.12, 'Preparing FFmpeg worker');
      const coreBlob = await getFFmpegAssetBlob(FFMPEG_ASSETS[0], updateProgress);
      const wasmBlob = await getFFmpegAssetBlob(FFMPEG_ASSETS[1], updateProgress);
      const coreURL = URL.createObjectURL(coreBlob);
      const wasmURL = URL.createObjectURL(wasmBlob);
      return { coreURL, wasmURL };
    })();
  } else {
    updateProgress(0.8, 'Using cached FFmpeg core');
  }

  let coreURL;
  let wasmURL;
  try {
    ({ coreURL, wasmURL } = await ffmpegCoreUrlsPromise);
  } catch (error) {
    ffmpegCoreUrlsPromise = null;
    throw error;
  }
  const ffmpeg = new FFmpeg();
  updateProgress(0.84, 'Starting FFmpeg engine');
  await ffmpeg.load({ coreURL, wasmURL });
  updateProgress(0.88, 'FFmpeg engine ready');
  syncFFmpegWarnings();
  return { ffmpeg, fetchFile };
}

const ffmpegSession = new FFmpegSession(createFFmpegInstance);
// Same single-job/cancel bookkeeping for WebCodecs (Mediabunny) conversions.
// Its "runtime" is only a marker; the library itself is loaded per job and a
// running conversion is stopped through job.onCancel().
const webCodecsSession = new FFmpegSession(async () => ({ engine: 'webcodecs' }));

let imageIntake = null;
let imageOptions = null;
let imageConverting = false;

function imageOptionsSummary() {
  const parts = [];
  if (imageBatchResize.mode !== 'original') parts.push(describeResize(imageBatchResize));
  const quality = Number(document.getElementById('img-quality-all')?.value || 85);
  if (quality !== 85) parts.push(`quality ${quality}`);
  const maxKb = Number(document.getElementById('img-max-kb')?.value);
  if (Number.isFinite(maxKb) && maxKb > 0) parts.push(`≤ ${maxKb} KB`);
  const matte = document.getElementById('img-background-all')?.value || '#ffffff';
  if (matte.toLowerCase() !== '#ffffff') parts.push(`matte ${matte}`);
  if (document.getElementById('img-metadata-all')?.checked) parts.push('keep metadata');
  return parts.join(' · ');
}

function imageTitleForIntent() {
  const accept = imageAcceptForIntent();
  return accept === IMAGE_ACCEPT_ALL ? 'Choose images' : `Choose ${accept.label} images`;
}

function initImageTab() {
  const container = document.getElementById('tab-image');
  if (!container) return;
  container.innerHTML = `
    <div class="cv-tool" data-cv-tool="image">
      <div class="cv-bar">
        <label class="cv-bar__label" for="img-format-all"><span class="cv-xs-hide">Convert to</span><span class="cv-xs-show">To</span></label>
        <select id="img-format-all" class="fw-select cv-target" aria-label="Output format for all images">
          <option value="" disabled>Mixed</option>
          ${imageOutputOptions()}
        </select>
        ${moreOptionsButton('img-more', 'img-options')}
        <span class="fw-spacer"></span>
        <button type="button" class="fw-btn fw-btn--ghost cv-clear hidden" id="img-clear-all" aria-label="Clear all images">${kitIcon('trash-2')}<span class="cv-clear__label">Clear</span></button>
      </div>

      <div id="img-options" class="cv-opts" hidden>
        <div class="cv-opts__grid">
          <div class="cv-opts__group image-batch-size" title="Changing this setting reapplies it to every image. Manual size edits stay until the batch size changes again.">
            <label class="cv-opts__h" for="img-size-mode">Size</label>
            <div class="cv-row">
              <select id="img-size-mode" class="fw-select">
                <option value="original">Original size</option>
                ${RESIZE_MODES.map(mode => `<option value="${mode.id}">${mode.label}</option>`).join('')}
              </select>
              <div class="image-size-fields cv-inline" id="img-size-single-fields">
                <input type="number" id="img-size-value" class="fw-input cv-num" min="1" step="1" inputmode="numeric" aria-label="Batch resize value">
                <span class="fw-muted" id="img-size-unit">px</span>
              </div>
              <div class="image-size-fields cv-inline hidden" id="img-size-box-fields">
                <input type="number" id="img-size-box-width" class="fw-input cv-num" min="1" step="1" inputmode="numeric" aria-label="Box width">
                <span class="fw-faint">×</span>
                <input type="number" id="img-size-box-height" class="fw-input cv-num" min="1" step="1" inputmode="numeric" aria-label="Box height">
                <span class="fw-muted">px</span>
              </div>
            </div>
            <div id="img-size-settings" class="cv-opts__sub hidden">
              <div class="image-size-presets fw-chips cv-presets" id="img-size-presets" role="group" aria-label="Size presets"></div>
              <label class="fw-toggle">
                <input type="checkbox" id="img-size-no-enlarge" checked>
                <span>Don't enlarge smaller images</span>
              </label>
            </div>
          </div>
          <div class="cv-opts__group">
            <div class="fw-slider">
              <label class="fw-slider__label" for="img-quality-all">Quality</label>
              <span class="fw-slider__value" id="img-quality-all-val">85%</span>
              <input type="range" id="img-quality-all" min="1" max="100" value="85" data-unit="%">
            </div>
            <div class="fw-field">
              <label class="fw-field__label" for="img-max-kb">Max file size</label>
              <span class="cv-inline"><input type="number" id="img-max-kb" class="fw-input cv-num" min="1" step="1" placeholder="Off" inputmode="numeric"><span class="fw-muted">KB</span></span>
              <span class="fw-field__hint">JPG, WebP and AVIF: picks the highest quality that fits. Overrides Quality.</span>
            </div>
          </div>
          <div class="cv-opts__group">
            <div class="fw-field">
              <label class="fw-field__label" for="img-background-all">Alpha matte</label>
              <span class="cv-inline"><input type="color" id="img-background-all" class="cv-color" value="#ffffff"><span class="fw-mono fw-muted" id="img-background-value">#ffffff</span></span>
              <span class="fw-field__hint">Fills transparent areas in JPG, GIF and BMP.</span>
            </div>
            <label class="fw-toggle cv-toggle">
              <input type="checkbox" id="img-metadata-all">
              <span>Keep JPEG metadata<span class="cv-toggle__hint">Copies EXIF and ICC into JPG output. Orientation is normalized.</span></span>
            </label>
          </div>
        </div>
      </div>

      <div id="img-dropzone-area" class="cv-intake-host"></div>

      <div id="img-controls" class="cv-queue hidden">
        <div id="img-file-list" class="file-list fw-items cv-items"></div>
        <div class="fw-actionbar-wrap cv-abwrap">
          <div class="fw-actionbar cv-actionbar" id="img-actionbar">
            <div class="fw-actionbar__summary">
              <span class="fw-actionbar__line" id="img-summary"></span>
              <span class="fw-actionbar__sub" id="img-summary-sub"></span>
              ${progressRow({ id: 'img-progress', fillId: 'img-progress-fill', textId: 'img-progress-text', label: 'Converting…', className: 'fw-progress--thin' })}
            </div>
            <div class="fw-actionbar__actions">
              <button type="button" class="fw-btn" id="img-download-zip" disabled>${kitIcon('download')}<span>Download ZIP</span></button>
              <button type="button" class="fw-btn hidden" id="img-cancel">Cancel</button>
              <button type="button" class="fw-btn fw-btn--primary" id="img-convert-all">Convert all</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  // Dropzone
  const imageAccept = imageAcceptForIntent();
  imageIntake = createIntake(document.getElementById('img-dropzone-area'), {
    accept: imageAccept.accept,
    acceptLabel: imageAccept.label,
    multiple: true,
    title: imageTitleForIntent(),
    compactTitle: 'Add more images',
    iconName: 'image',
    onFiles: handleImageFiles
  });

  const qualitySlider = document.getElementById('img-quality-all');
  const qualityVal = document.getElementById('img-quality-all-val');
  const formatAll = document.getElementById('img-format-all');
  const backgroundAll = document.getElementById('img-background-all');
  const metadataAll = document.getElementById('img-metadata-all');
  const sizeMode = document.getElementById('img-size-mode');
  const sizeValue = document.getElementById('img-size-value');
  const sizeBoxWidth = document.getElementById('img-size-box-width');
  const sizeBoxHeight = document.getElementById('img-size-box-height');
  const sizeNoEnlarge = document.getElementById('img-size-no-enlarge');
  if (imageDefaultOutputFormat) formatAll.value = imageDefaultOutputFormat;
  imageOptions = bindMoreOptions(document.getElementById('img-more'), document.getElementById('img-options'), imageOptionsSummary);
  enhance(container);
  updateImageBatchResizeControls();
  // Output settings make finished results stale: drop them so Download never hands out the old settings.
  qualitySlider.addEventListener('input', () => {
    qualityVal.textContent = qualitySlider.value + '%';
    imageOptions.refresh();
    invalidateImageResults();
  });
  document.getElementById('img-max-kb').addEventListener('input', () => {
    imageOptions.refresh();
    invalidateImageResults();
  });
  backgroundAll.addEventListener('input', () => {
    document.getElementById('img-background-value').textContent = backgroundAll.value;
    imageOptions.refresh();
    invalidateImageResults();
  });
  metadataAll.addEventListener('change', () => {
    imageOptions.refresh();
    invalidateImageResults();
  });

  sizeMode.addEventListener('change', () => {
    imageBatchResize.mode = sizeMode.value;
    if (sizeMode.value === 'percent') imageBatchResize.value = 50;
    else if (sizeMode.value === 'height') imageBatchResize.value = 1080;
    else if (sizeMode.value !== 'original') imageBatchResize.value = 1920;
    updateImageBatchResizeControls();
    applyImageBatchResize();
  });
  sizeValue.addEventListener('input', () => {
    imageBatchResize.value = Number(sizeValue.value);
    updateImageSizePresetState();
    applyImageBatchResize();
  });
  sizeBoxWidth.addEventListener('input', () => {
    imageBatchResize.boxWidth = Number(sizeBoxWidth.value);
    applyImageBatchResize();
  });
  sizeBoxHeight.addEventListener('input', () => {
    imageBatchResize.boxHeight = Number(sizeBoxHeight.value);
    applyImageBatchResize();
  });
  sizeNoEnlarge.addEventListener('change', () => {
    imageBatchResize.allowUpscale = !sizeNoEnlarge.checked;
    applyImageBatchResize();
  });
  document.getElementById('img-size-presets').addEventListener('click', (event) => {
    const preset = event.target.closest('[data-size-preset]');
    if (!preset) return;
    imageBatchResize.value = Number(preset.dataset.sizePreset);
    updateImageBatchResizeControls();
    applyImageBatchResize();
  });

  // Apply-all format (also the format for images added later)
  formatAll.addEventListener('change', (e) => {
    const format = e.target.value;
    if (!format) return;
    imageDefaultOutputFormat = format;
    imageFiles.forEach(f => {
      f.outputFormat = format;
      clearImageResult(f);
    });
    renderImageList();
  });

  // Convert all
  document.getElementById('img-convert-all').addEventListener('click', async () => {
    const quality = parseInt(qualitySlider.value) / 100;
    // Apply global quality
    imageFiles.forEach(f => {
      f.quality = quality;
      f.background = backgroundAll.value;
      f.preserveMetadata = metadataAll.checked;
    });
    await convertAllImages();
  });

  // Download ZIP
  document.getElementById('img-download-zip').addEventListener('click', async () => {
    const usedNames = new Set();
    const convertedItems = imageFiles.filter(f => f.converted);
    const files = convertedItems.map(f => ({
      name: uniqueFileName(imageOutputFileName(f), usedNames),
      blob: f.converted
    }));
    if (files.length === 0) {
      showToast('No converted files to download', 'error');
      return;
    }
    const zipButton = document.getElementById('img-download-zip');
    zipButton.disabled = true;
    zipButton.classList.add('is-busy');
    try {
      const zipName = convertedItems.some(isImageResized) ? 'resized-images.zip' : 'converted-images.zip';
      await downloadZip(files, zipName);
      showToast('ZIP downloaded!', 'success');
    } finally {
      zipButton.classList.remove('is-busy');
      zipButton.disabled = !imageFiles.some(f => f.converted);
    }
  });

  // Clear all
  document.getElementById('img-clear-all').addEventListener('click', () => {
    imageFiles.forEach(revokeImageUrls);
    imageFiles = [];
    renderImageList();
  });
}

function invalidateImageResults() {
  if (imageConverting || !imageFiles.some(f => f.converted || f.error)) return;
  imageFiles.forEach(clearImageResult);
  renderImageList();
}

function updateImageSizePresetState() {
  document.querySelectorAll('#img-size-presets [data-size-preset]').forEach((button) => {
    button.setAttribute('aria-pressed', String(Number(imageBatchResize.value) === Number(button.dataset.sizePreset)));
  });
}

function updateImageBatchResizeControls() {
  const modeSelect = document.getElementById('img-size-mode');
  if (!modeSelect) return;
  modeSelect.value = imageBatchResize.mode;
  const settings = document.getElementById('img-size-settings');
  const singleFields = document.getElementById('img-size-single-fields');
  const boxFields = document.getElementById('img-size-box-fields');
  const activeMode = RESIZE_MODES.find(mode => mode.id === imageBatchResize.mode);
  settings.classList.toggle('hidden', !activeMode);
  singleFields.classList.toggle('hidden', !activeMode || activeMode.id === 'fit');
  boxFields.classList.toggle('hidden', activeMode?.id !== 'fit');
  document.getElementById('img-size-value').value = imageBatchResize.value;
  document.getElementById('img-size-box-width').value = imageBatchResize.boxWidth;
  document.getElementById('img-size-box-height').value = imageBatchResize.boxHeight;
  document.getElementById('img-size-unit').textContent = activeMode?.unit || 'px';
  document.getElementById('img-size-no-enlarge').checked = !imageBatchResize.allowUpscale;
  const presets = document.getElementById('img-size-presets');
  // Rebuild the chips only when the mode's preset set changes; a pick just moves aria-pressed (keeps focus).
  const presetKey = `${activeMode?.id || ''}:${(activeMode?.presets || []).join(',')}`;
  if (presets.dataset.presetKey !== presetKey) {
    presets.dataset.presetKey = presetKey;
    presets.innerHTML = (activeMode?.presets || []).map(value => `
      <button type="button" class="fw-chip" data-size-preset="${value}" aria-pressed="false">${value}${activeMode.unit === '%' ? '%' : ''}</button>
    `).join('');
  }
  updateImageSizePresetState();
  presets.classList.toggle('hidden', !(activeMode?.presets || []).length);
  imageOptions?.refresh();
}

function applyResizeToImage(item) {
  if (!item.originalWidth || !item.originalHeight) return false;
  let size;
  try {
    size = imageBatchResize.mode === 'original'
      ? { width: item.originalWidth, height: item.originalHeight }
      : targetSize(item.originalWidth, item.originalHeight, imageBatchResize);
  } catch {
    return false;
  }
  item.width = size.width;
  item.height = size.height;
  clearImageResult(item);
  return true;
}

function applyImageBatchResize() {
  let changed = false;
  imageFiles.forEach(item => {
    changed = applyResizeToImage(item) || changed;
  });
  imageOptions?.refresh();
  if (changed) renderImageList();
}

const IMAGE_DECODERS = {
  tif: 'TIFF',
  tiff: 'TIFF',
  jxl: 'JPEG XL',
};

async function handleImageFiles(files) {
  const addedItems = [];
  const decoderShown = new Set();

  for (const [index, file] of files.entries()) {
    const ext = file.name.split('.').pop().toLowerCase();
    let processedFile = file;
    const heic = await isHeicFile(file);
    const decoder = heic ? 'HEIC' : IMAGE_DECODERS[ext];
    if (decoder) {
      const batch = files.length > 1 ? ` (${index + 1}/${files.length})` : '';
      imageIntake?.setBusyLabel(decoderShown.has(decoder)
        ? `Decoding ${file.name}${batch}…`
        : `Loading ${decoder} decoder…`);
      decoderShown.add(decoder);
    }

    if (heic) {
      try {
        showToast('Loading HEIC decoder…', 'info');
        processedFile = await heicToPngFile(file);
      } catch (e) {
        showToast(`Failed to decode ${file.name}: ${e.message}`, 'error');
        continue;
      }
    } else if (ext === 'tif' || ext === 'tiff') {
      try {
        showToast('Loading TIFF decoder…', 'info');
        const blob = await decodeTiffToPng(file);
        processedFile = new File([blob], file.name.replace(/\.tiff?$/i, '.png'), { type: 'image/png' });
      } catch (e) {
        showToast(`Failed to decode ${file.name}: ${e.message}`, 'error');
        continue;
      }
    } else if (ext === 'jxl') {
      try {
        showToast('Loading JPEG XL decoder…', 'info');
        const blob = await decodeJxlToPng(file);
        processedFile = new File([blob], file.name.replace(/\.jxl$/i, '.png'), { type: 'image/png' });
      } catch (e) {
        showToast(`Failed to decode ${file.name}: ${e.message}`, 'error');
        continue;
      }
    }

    const url = URL.createObjectURL(processedFile);
    const item = {
      id: uid(),
      file: processedFile,
      originalFile: file,
      originalUrl: url,
      outputFormat: imageDefaultOutputFormat,
      quality: 0.85,
      width: 0,
      height: 0,
      originalWidth: 0,
      originalHeight: 0,
      keepAspect: true,
      background: '#ffffff',
      preserveMetadata: false,
      converted: null,
      convertedUrl: '',
      error: '',
      editOpen: false,
      status: ''
    };
    imageFiles.push(item);
    addedItems.push(item);
  }

  // Load dimensions
  if (addedItems.length) imageIntake?.setBusyLabel(addedItems.length > 1 ? `Reading ${addedItems.length} images…` : `Reading ${addedItems[0].originalFile.name}…`);
  for (const item of addedItems) {
    try {
      const img = await loadImage(item.originalUrl);
      item.originalWidth = img.naturalWidth;
      item.originalHeight = img.naturalHeight;
      applyResizeToImage(item);
    } catch {}
  }

  renderImageList();
}

function imageFormatLabel(mime) {
  return (getExtForMime(mime) || '').toUpperCase().replace('JPEG', 'JPG');
}

function imageSourceLabel(item) {
  const ext = String(item.originalFile.name.split('.').pop() || '').toUpperCase();
  return ext === 'JPEG' ? 'JPG' : ext;
}

function syncImageFormatAll() {
  const formatAll = document.getElementById('img-format-all');
  if (!formatAll) return;
  const formats = new Set(imageFiles.map(f => f.outputFormat));
  if (formats.size > 1) formatAll.value = '';
  else formatAll.value = formats.size === 1 ? [...formats][0] : imageDefaultOutputFormat;
}

function updateImageSummary() {
  const line = document.getElementById('img-summary');
  const sub = document.getElementById('img-summary-sub');
  if (!line || !sub) return;
  const count = imageFiles.length;
  const totalIn = imageFiles.reduce((sum, f) => sum + (f.originalFile?.size || 0), 0);
  const done = imageFiles.filter(f => f.converted);
  const failed = imageFiles.filter(f => f.error);
  line.textContent = `${count} ${count === 1 ? 'image' : 'images'} · ${formatFileSize(totalIn)}`;
  const parts = [];
  if (done.length) {
    const inDone = done.reduce((sum, f) => sum + f.originalFile.size, 0);
    const outDone = done.reduce((sum, f) => sum + f.converted.size, 0);
    const delta = inDone ? Math.round(((outDone - inDone) / inDone) * 100) : 0;
    parts.push(`${done.length} converted · ${formatFileSize(inDone)} → ${formatFileSize(outDone)} (${delta > 0 ? '+' : ''}${delta}%)`);
  } else if (!imageConverting) {
    parts.push(`→ ${[...new Set(imageFiles.map(f => imageFormatLabel(f.outputFormat)))].join(', ')}`);
  }
  if (failed.length) parts.push(`${failed.length} failed`);
  sub.textContent = parts.join(' · ');
  const zipButton = document.getElementById('img-download-zip');
  const convertButton = document.getElementById('img-convert-all');
  const ready = done.length > 0 && done.length + failed.length === count;
  zipButton.classList.toggle('fw-btn--primary', ready);
  convertButton.classList.toggle('fw-btn--primary', !ready);
}

function renderImageList() {
  const list = document.getElementById('img-file-list');
  const controls = document.getElementById('img-controls');
  const clear = document.getElementById('img-clear-all');
  const hasFiles = imageFiles.length > 0;
  controls?.classList.toggle('hidden', !hasFiles);
  clear?.classList.toggle('hidden', !hasFiles);
  imageIntake?.setCompact(hasFiles);
  syncImageFormatAll();

  if (!hasFiles) {
    list.innerHTML = '';
    return;
  }

  // Keyed rows, patched in place: changing an option or a size never rebuilds a row, so thumbnails don't reload
  // (no flicker) and a field keeps focus and caret while the summary, badges and actions update around it.
  const keep = new Set(imageFiles.map(f => f.id));
  list.querySelectorAll(':scope > .file-item').forEach((row) => {
    if (!keep.has(row.dataset.id)) row.remove();
  });
  imageFiles.forEach((f, index) => {
    let row = document.getElementById(`file-${f.id}`);
    if (!row) row = createImageRow(f);
    if (list.children[index] !== row) list.insertBefore(row, list.children[index] || null);
    patchImageRow(row, f);
  });
  // Event delegation
  list.onchange = (e) => {
    const item = imageFiles.find(f => f.id === e.target.dataset.id);
    if (e.target.classList.contains('fmt-select')) {
      if (item) {
        item.outputFormat = e.target.value;
        clearImageResult(item);
        renderImageList();
      }
    } else if (e.target.classList.contains('lock-aspect')) {
      if (item) {
        item.keepAspect = e.target.checked;
        if (item.keepAspect && item.originalWidth && item.width) {
          item.height = Math.round(item.width * item.originalHeight / item.originalWidth);
          clearImageResult(item);
        }
        renderImageList();
      }
    }
  };

  list.oninput = (e) => {
    if (e.target.classList.contains('resize-w')) {
      const item = imageFiles.find(f => f.id === e.target.dataset.id);
      if (item) {
        item.width = parseInt(e.target.value) || 0;
        clearImageResult(item);
        if (item.keepAspect && item.originalWidth) {
          item.height = Math.round(item.width * item.originalHeight / item.originalWidth);
          const hInput = list.querySelector(`.resize-h[data-id="${item.id}"]`);
          if (hInput) hInput.value = item.height;
        }
        renderImageList();
      }
    }
    if (e.target.classList.contains('resize-h')) {
      const item = imageFiles.find(f => f.id === e.target.dataset.id);
      if (item) {
        item.height = parseInt(e.target.value) || 0;
        clearImageResult(item);
        if (item.keepAspect && item.originalHeight) {
          item.width = Math.round(item.height * item.originalWidth / item.originalHeight);
          const wInput = list.querySelector(`.resize-w[data-id="${item.id}"]`);
          if (wInput) wInput.value = item.width;
        }
        renderImageList();
      }
    }
  };

  list.onclick = (e) => {
    const removeBtn = e.target.closest('.remove-file');
    if (removeBtn) {
      const removed = imageFiles.find(f => f.id === removeBtn.dataset.id);
      if (removed) revokeImageUrls(removed);
      imageFiles = imageFiles.filter(f => f.id !== removeBtn.dataset.id);
      renderImageList();
      return;
    }

    const editBtn = e.target.closest('.cv-edit');
    if (editBtn) {
      const item = imageFiles.find(f => f.id === editBtn.dataset.id);
      if (item) {
        item.editOpen = !item.editOpen;
        const panel = document.getElementById(`edit-${item.id}`);
        if (panel) panel.hidden = !item.editOpen;
        editBtn.setAttribute('aria-expanded', String(item.editOpen));
        if (item.editOpen) panel?.querySelector('select')?.focus();
      }
      return;
    }

    const dlBtn = e.target.closest('.dl-single');
    if (dlBtn) {
      const item = imageFiles.find(f => f.id === dlBtn.dataset.id);
      if (item && item.converted) {
        downloadBlob(item.converted, imageOutputFileName(item));
      }
    }
  };

  // Update ZIP button
  const zipBtn = document.getElementById('img-download-zip');
  zipBtn.disabled = imageConverting || !imageFiles.some(f => f.converted);
  updateImageSummary();
}

function imageRowShellHtml(f) {
  return `
    <div class="fw-item file-item cv-item" id="file-${f.id}" data-id="${f.id}">
      <div class="cv-thumbs">
        <div class="fw-item__thumb" title="Before">
          <img src="${f.originalUrl}" alt="Before conversion">
        </div>
      </div>

      <div class="fw-item__main">
        <div class="fw-item__name file-item-name" title="${escapeHtml(f.originalFile.name)}">${escapeHtml(f.originalFile.name)}</div>
        <div class="fw-item__meta file-item-meta"><span>${formatFileSize(f.originalFile.size)}</span><span aria-hidden="true">·</span><span class="image-size-summary"></span><span aria-hidden="true">·</span><span class="image-format-summary"></span></div>
      </div>

      <div class="fw-item__status"></div>

      <div class="fw-item__actions">
        <span class="cv-dl-slot"></span>
        <button type="button" class="fw-iconbtn cv-edit" data-id="${f.id}" aria-expanded="${f.editOpen}" aria-controls="edit-${f.id}" aria-label="Format and size for this image" data-tip="Format and size">${kitIcon('sliders-horizontal')}</button>
        <button type="button" class="fw-iconbtn remove-file" data-id="${f.id}" aria-label="Remove ${escapeHtml(f.originalFile.name)}" data-tip="Remove">${kitIcon('x')}</button>
      </div>

      <div class="cv-item__error-slot"></div>

      <div class="cv-item__edit" id="edit-${f.id}" ${f.editOpen ? '' : 'hidden'}>
        <label class="cv-inline"><span class="fw-muted">Format</span>
          <select id="fmt-${f.id}" data-id="${f.id}" class="fw-select fmt-select" aria-label="Format for ${escapeHtml(f.originalFile.name)}">
            ${imageOutputOptions(f.outputFormat)}
          </select>
        </label>
        <span class="cv-inline cv-wh">
          <input type="number" placeholder="W" value="${f.width || ''}" data-id="${f.id}" class="fw-input cv-num resize-w" min="1" inputmode="numeric" aria-label="Width" title="Width">
          <span class="fw-faint">×</span>
          <input type="number" placeholder="H" value="${f.height || ''}" data-id="${f.id}" class="fw-input cv-num resize-h" min="1" inputmode="numeric" aria-label="Height" title="Height">
          <span class="fw-muted">px</span>
        </span>
        <label class="fw-check cv-lock"><input type="checkbox" class="lock-aspect" data-id="${f.id}" ${f.keepAspect ? 'checked' : ''}><span>Keep proportions</span></label>
      </div>
    </div>`;
}

function onThumbError(img) {
  img.addEventListener('error', () => {
    const thumb = img.parentElement;
    if (!thumb) return;
    thumb.classList.add('fw-item__thumb--icon');
    thumb.innerHTML = kitIcon('file-question', { size: 20 });
  }, { once: true });
}

function createImageRow(f) {
  const template = document.createElement('template');
  template.innerHTML = imageRowShellHtml(f).trim();
  const row = template.content.firstElementChild;
  enhance(row);
  row.querySelectorAll('.fw-item__thumb img').forEach(onThumbError);
  return row;
}

/** Sets a part's markup only when it changed, so unchanged parts (and their focus/hover) stay. */
function setPart(el, html) {
  if (!el || el.__html === html) return false;
  el.__html = html;
  el.innerHTML = html;
  return true;
}

/** Writes a value into a field unless the user is typing in it. */
function setFieldValue(input, value) {
  if (!input || document.activeElement === input) return;
  const next = String(value);
  if (input.value !== next) input.value = next;
}

function patchImageRow(row, f) {
  row.classList.toggle('is-error', Boolean(f.error));
  row.classList.toggle('is-working', f.status === 'working');

  // "After" thumbnail: added, swapped or removed on its own; the "before" thumbnail is never touched.
  const thumbs = row.querySelector('.cv-thumbs');
  let after = thumbs.querySelector('.cv-thumb-after');
  if (!f.convertedUrl) {
    after?.remove();
  } else {
    if (!after) {
      after = document.createElement('div');
      after.className = 'fw-item__thumb cv-thumb-after';
      after.title = 'After';
      const img = document.createElement('img');
      img.alt = 'After conversion';
      after.append(img);
      onThumbError(img);
      thumbs.append(after);
    }
    after.style.background = f.background || '';
    const img = after.querySelector('img');
    if (img && img.getAttribute('src') !== f.convertedUrl) img.src = f.convertedUrl;
  }

  const sizeSummary = row.querySelector('.image-size-summary');
  const sizeText = imageSizeSummary(f);
  if (sizeSummary.textContent !== sizeText) sizeSummary.textContent = sizeText;
  sizeSummary.classList.toggle('is-original', !isImageResized(f));
  const formatSummary = row.querySelector('.image-format-summary');
  const formatText = `${imageSourceLabel(f)} → ${imageFormatLabel(f.outputFormat)}`;
  if (formatSummary.textContent !== formatText) formatSummary.textContent = formatText;

  setPart(row.querySelector('.fw-item__status'), [
    f.status === 'working' ? `<span class="cv-working">${spinnerHtml('Converting')}<span>Converting…</span></span>` : '',
    f.converted ? `<span class="fw-badge fw-badge--accent badge-success">${kitIcon('check', { size: 12 })}<span class="cv-sm-hide">Converted · </span>${formatFileSize(f.converted.size)}</span>` : '',
    f.error ? `<span class="fw-badge fw-badge--danger">${kitIcon('circle-alert', { size: 12 })}Failed</span>` : '',
  ].join(''));

  const dlSlot = row.querySelector('.cv-dl-slot');
  if (setPart(dlSlot, f.converted ? `<button type="button" class="fw-iconbtn dl-single" data-id="${f.id}" aria-label="Download ${escapeHtml(imageOutputFileName(f))}" data-tip="Download">${kitIcon('download')}</button>` : '')) {
    enhance(dlSlot);
  }
  dlSlot.hidden = !f.converted;

  const errorSlot = row.querySelector('.cv-item__error-slot');
  setPart(errorSlot, f.error ? `<div class="cv-item__error fw-field__error">${kitIcon('circle-alert', { size: 14 })}<span>${escapeHtml(f.error)}</span></div>` : '');
  errorSlot.hidden = !f.error;

  const edit = row.querySelector('.cv-item__edit');
  if (edit.hidden === Boolean(f.editOpen)) edit.hidden = !f.editOpen;
  const editButton = row.querySelector('.cv-edit');
  if (editButton.getAttribute('aria-expanded') !== String(Boolean(f.editOpen))) editButton.setAttribute('aria-expanded', String(Boolean(f.editOpen)));
  const formatSelect = row.querySelector('.fmt-select');
  if (formatSelect.value !== f.outputFormat) formatSelect.value = f.outputFormat;
  setFieldValue(row.querySelector('.resize-w'), f.width || '');
  setFieldValue(row.querySelector('.resize-h'), f.height || '');
  const lock = row.querySelector('.lock-aspect');
  if (lock.checked !== f.keepAspect) lock.checked = f.keepAspect;
}

function imageOutputSize(item) {
  return {
    width: item.width || item.originalWidth,
    height: item.height || item.originalHeight,
  };
}

function isImageResized(item) {
  const size = imageOutputSize(item);
  return size.width !== item.originalWidth || size.height !== item.originalHeight;
}

function imageSizeSummary(item) {
  if (!isImageResized(item)) return 'original size';
  const size = imageOutputSize(item);
  return `${item.originalWidth}×${item.originalHeight} → ${size.width}×${size.height}`;
}

function imageOutputFileName(item) {
  const extension = getExtForMime(item.outputFormat);
  return isImageResized(item)
    ? resizedFileName(item.originalFile.name, imageOutputSize(item), extension)
    : `${getBaseName(item.originalFile.name)}.${extension}`;
}

async function encodeWithSizeLimit(encode, quality, maxBytes) {
  if (!maxBytes) return encode(quality);
  return (await encodeForTarget(encode, maxBytes)).blob;
}

async function convertAllImages() {
  const total = imageFiles.length;
  let succeeded = 0;
  const failures = [];
  const convertButton = document.getElementById('img-convert-all');
  const zipButton = document.getElementById('img-download-zip');
  const progress = document.getElementById('img-progress');
  const progressFill = document.getElementById('img-progress-fill');
  const progressText = document.getElementById('img-progress-text');
  const cancelButton = document.getElementById('img-cancel');
  // Cancel stops the running encode (AVIF/JPEG XL run in a worker that is terminated) and skips the files after it.
  const abort = new AbortController();
  const { signal } = abort;
  const onCancel = () => abort.abort();
  cancelButton?.addEventListener('click', onCancel);
  cancelButton?.classList.remove('hidden');
  let ticker = 0;
  convertButton.disabled = true;
  zipButton.disabled = true;
  imageConverting = true;
  const maxKb = Number(document.getElementById('img-max-kb')?.value);
  const maxBytes = Number.isFinite(maxKb) && maxKb > 0 ? maxKb * 1024 : null;
  imageFiles.forEach(item => { item.error = ''; });
  progress?.classList.remove('hidden');
  const setProgress = (done, label) => {
    if (progressFill) progressFill.style.width = `${Math.round((done / Math.max(1, total)) * 100)}%`;
    if (progressText) progressText.textContent = label;
  };

  try {
    for (const [index, item] of imageFiles.entries()) {
      if (signal.aborted) break;
      convertButton.textContent = `Converting ${index + 1} / ${total}…`;
      const label = `Converting ${index + 1} of ${total} · ${item.originalFile.name}`;
      setProgress(index, label);
      // The slow encoders report no progress of their own: the row says how long this file has taken so far.
      clearInterval(ticker);
      if (['image/avif', 'image/jxl'].includes(item.outputFormat)) {
        const started = performance.now();
        ticker = setInterval(() => setProgress(index, `${label} · encoding ${Math.round((performance.now() - started) / 1000)} s`), 1000);
      }
      setImageRowWorking(item, true);
      await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
      try {
        const img = await loadImage(item.originalUrl);
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');

        const { width: w, height: h } = imageOutputSize(item);
        canvas.width = w;
        canvas.height = h;
        if (['image/jpeg', 'image/gif', 'image/bmp'].includes(item.outputFormat)) {
          ctx.fillStyle = item.background || '#ffffff';
          ctx.fillRect(0, 0, w, h);
        }
        ctx.drawImage(img, 0, 0, w, h);

        let blob;
        if (item.outputFormat === 'image/tiff') {
          blob = await encodeTiff(canvas);
        } else if (item.outputFormat === 'image/jxl') {
          blob = await encodeJxl(canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height), item.quality, { signal });
        } else if (item.outputFormat === 'image/x-icon') {
          blob = await encodeIco(canvas);
        } else if (item.outputFormat === 'image/avif') {
          const pixels = ctx.getImageData(0, 0, w, h);
          blob = await encodeWithSizeLimit((quality) => encodeAvif(pixels, quality, { signal }), item.quality, maxBytes);
        } else if (item.outputFormat === 'image/gif') {
          blob = encodeGif(ctx.getImageData(0, 0, w, h));
        } else if (item.outputFormat === 'image/bmp') {
          blob = encodeBmp(ctx.getImageData(0, 0, w, h));
        } else {
          const encodeCanvas = (quality) => new Promise((resolve, reject) => {
            canvas.toBlob(
              (b) => b ? resolve(b) : reject(new Error('Conversion failed')),
              item.outputFormat,
              quality
            );
          });
          blob = ['image/jpeg', 'image/webp'].includes(item.outputFormat)
            ? await encodeWithSizeLimit(encodeCanvas, item.quality, maxBytes)
            : await encodeCanvas(item.quality);
        }

        if (item.outputFormat === 'image/jpeg' && item.preserveMetadata) {
          const source = new Uint8Array(await item.originalFile.arrayBuffer());
          const encoded = new Uint8Array(await blob.arrayBuffer());
          blob = new Blob([copyJpegMetadata(source, encoded)], { type: 'image/jpeg' });
        }

        await assertImageBlobFormat(blob, item.outputFormat);
        clearImageResult(item);
        item.converted = blob;
        item.convertedUrl = URL.createObjectURL(blob);
        succeeded++;
      } catch (e) {
        if (signal.aborted) break;
        console.error('[image converter]', e);
        clearImageResult(item);
        const message = errorMessage(e, 'Could not decode image');
        item.error = `Could not convert this image: ${message}`;
        failures.push({ item, message });
      } finally {
        setImageRowWorking(item, false);
      }
    }
  } finally {
    clearInterval(ticker);
    cancelButton?.removeEventListener('click', onCancel);
    cancelButton?.classList.add('hidden');
    imageConverting = false;
    convertButton.disabled = false;
    convertButton.textContent = 'Convert all';
    setProgress(total, 'Done');
    progress?.classList.add('hidden');
  }

  renderImageList();
  failures.forEach(({ item, message }) => {
    showToast(`Failed to convert ${item.originalFile.name}: ${message}`, 'error');
  });
  if (signal.aborted) {
    showToast(`Conversion cancelled · ${succeeded}/${total} images converted`, 'info');
  } else if (failures.length === 0) {
    showToast(`Converted ${succeeded}/${total} images`, 'success');
  } else if (succeeded > 0) {
    showToast(`Converted ${succeeded}/${total} images · ${failures.length} failed`, 'warning');
  }
}

function setImageRowWorking(item, working) {
  item.status = working ? 'working' : '';
  const row = document.getElementById(`file-${item.id}`);
  if (row) patchImageRow(row, item);
}

function clearImageResult(item) {
  if (item.convertedUrl) URL.revokeObjectURL(item.convertedUrl);
  item.converted = null;
  item.convertedUrl = '';
  item.error = '';
}

function revokeImageUrls(item) {
  if (item.originalUrl) URL.revokeObjectURL(item.originalUrl);
  clearImageResult(item);
}

// ─── Exotic format codecs (lazy-loaded) ─────────────────────────────

async function encodeTiff(canvas) {
  const UTIF = await getUtif();
  const ctx = canvas.getContext('2d');
  const id = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const tiff = UTIF.encodeImage(id.data, canvas.width, canvas.height);
  return new Blob([tiff], { type: 'image/tiff' });
}

async function decodeJxlToPng(file) {
  const id = await decodeJxl(await file.arrayBuffer());
  const canvas = document.createElement('canvas');
  canvas.width = id.width; canvas.height = id.height;
  canvas.getContext('2d').putImageData(id, 0, 0);
  return await new Promise((res) => canvas.toBlob(res, 'image/png'));
}
/**
 * Minimal ICO encoder. Writes a single-image .ico container wrapping a PNG
 * payload (BITMAPINFOHEADER-less); Windows and all modern apps accept the
 * PNG-in-ICO format. If the source is larger than 256×256 (the ICO spec
 * limit), it is downscaled first.
 */
async function encodeIco(canvas) {
  let src = canvas;
  if (canvas.width > 256 || canvas.height > 256) {
    const scale = 256 / Math.max(canvas.width, canvas.height);
    src = document.createElement('canvas');
    src.width = Math.round(canvas.width * scale);
    src.height = Math.round(canvas.height * scale);
    src.getContext('2d').drawImage(canvas, 0, 0, src.width, src.height);
  }
  const pngBlob = await new Promise((res) => src.toBlob(res, 'image/png'));
  const png = new Uint8Array(await pngBlob.arrayBuffer());
  const header = new Uint8Array(6 + 16);
  const dv = new DataView(header.buffer);
  dv.setUint16(0, 0, true);                // reserved
  dv.setUint16(2, 1, true);                // type = icon
  dv.setUint16(4, 1, true);                // number of images
  header[6]  = src.width  === 256 ? 0 : src.width;
  header[7]  = src.height === 256 ? 0 : src.height;
  header[8]  = 0;                          // colors in palette
  header[9]  = 0;                          // reserved
  dv.setUint16(10, 1, true);               // color planes
  dv.setUint16(12, 32, true);              // bpp
  dv.setUint32(14, png.length, true);      // size of image data
  dv.setUint32(18, 22, true);              // offset to image data
  const out = new Uint8Array(22 + png.length);
  out.set(header, 0); out.set(png, 22);
  return new Blob([out], { type: 'image/x-icon' });
}

function getExtForMime(mime) {
  return imageOutputExtension(mime);
}


// ═══════════════════════════════════════════════════════════════════
// AUDIO / VIDEO CONVERTERS
// ═══════════════════════════════════════════════════════════════════

const VIDEO_INPUT_EXTS = ['.mp4', '.mov', '.m4v', '.avi', '.mkv', '.webm', '.flv', '.wmv', '.3gp', '.3g2', '.ts', '.mts', '.m2ts', '.mpeg', '.mpg', '.ogv', '.vob', '.asf', '.mxf', '.divx'];
const AUDIO_INPUT_EXTS = ['.mp3', '.wav', '.aac', '.ogg', '.oga', '.flac', '.m4a', '.wma', '.aiff', '.aif', '.opus', '.ac3', '.alac', '.caf', '.amr', '.ape', '.weba'];

const VIDEO_INPUT_FORMATS = {
  mp4: { accept: ['.mp4', '.m4v', 'video/mp4', 'video/x-m4v'], label: 'MP4, M4V' },
  mov: { accept: ['.mov', 'video/quicktime'], label: 'MOV' },
  webm: { accept: ['.webm', 'video/webm'], label: 'WebM' },
  mkv: { accept: ['.mkv', 'video/x-matroska'], label: 'MKV' },
  avi: { accept: ['.avi', 'video/x-msvideo'], label: 'AVI' },
  gif: { accept: ['.gif', 'image/gif'], label: 'GIF' },
  ogv: { accept: ['.ogv', 'video/ogg'], label: 'OGV' },
  mpeg: { accept: ['.mpeg', '.mpg', 'video/mpeg'], label: 'MPEG, MPG' }
};

const AUDIO_INPUT_FORMATS = {
  mp3: { accept: ['.mp3', 'audio/mpeg', 'audio/mp3'], label: 'MP3' },
  wav: { accept: ['.wav', 'audio/wav', 'audio/x-wav'], label: 'WAV' },
  m4a: { accept: ['.m4a', 'audio/mp4', 'audio/x-m4a'], label: 'M4A' },
  flac: { accept: ['.flac', 'audio/flac'], label: 'FLAC' },
  ogg: { accept: ['.ogg', '.oga', 'audio/ogg', 'application/ogg'], label: 'OGG, OGA' },
  aac: { accept: ['.aac', 'audio/aac'], label: 'AAC' },
  opus: { accept: ['.opus', 'audio/opus'], label: 'OPUS' },
  aiff: { accept: ['.aiff', '.aif', 'audio/aiff', 'audio/x-aiff'], label: 'AIFF, AIF' },
  ac3: { accept: ['.ac3', 'audio/ac3'], label: 'AC3' },
  weba: { accept: ['.weba', 'audio/webm'], label: 'WebM audio' }
};

const VIDEO_ACCEPT_ALL = {
  accept: [...VIDEO_INPUT_EXTS, 'video/*'],
  label: 'MP4, MOV, MKV, WebM, AVI, M4V, WMV, FLV, 3GP, TS, MPEG, OGV, VOB, MXF'
};

const AUDIO_ACCEPT_ALL = {
  accept: [...AUDIO_INPUT_EXTS, 'audio/*'],
  label: 'MP3, WAV, AAC, OGG, FLAC, M4A, WMA, AIFF, OPUS, AC3, ALAC, CAF, AMR, APE, WEBA'
};

function mediaAcceptForIntent(tab) {
  if (activeConversionIntent?.tab !== tab) return tab === 'video' ? VIDEO_ACCEPT_ALL : AUDIO_ACCEPT_ALL;
  const source = String(activeConversionIntent.from || '').toLowerCase();
  return tab === 'video'
    ? (VIDEO_INPUT_FORMATS[source] || VIDEO_ACCEPT_ALL)
    : (AUDIO_INPUT_FORMATS[source] || AUDIO_ACCEPT_ALL);
}

const AUDIO_OUTPUTS = {
  mp3:  { ext: 'mp3',  mime: 'audio/mpeg', label: 'MP3' },
  wav:  { ext: 'wav',  mime: 'audio/wav',  label: 'WAV',  codec: 'pcm_s16le', bitrate: false },
  flac: { ext: 'flac', mime: 'audio/flac', label: 'FLAC', codec: 'flac', bitrate: false },
  ogg:  { ext: 'ogg',  mime: 'audio/ogg',  label: 'OGG' },
  m4a:  { ext: 'm4a',  mime: 'audio/mp4',  label: 'M4A (AAC)', codec: 'aac' },
  aac:  { ext: 'aac',  mime: 'audio/aac',  label: 'AAC', codec: 'aac' },
  opus: { ext: 'opus', mime: 'audio/opus', label: 'OPUS' },
  aiff: { ext: 'aiff', mime: 'audio/aiff', label: 'AIFF', codec: 'pcm_s16be', bitrate: false },
  alac: { ext: 'm4a',  mime: 'audio/mp4',  label: 'ALAC (M4A)', codec: 'alac', bitrate: false },
  ac3:  { ext: 'ac3',  mime: 'audio/ac3',  label: 'AC3', codec: 'ac3' },
  weba: { ext: 'webm', mime: 'audio/webm', label: 'WebM audio' }
};

const VIDEO_OUTPUTS = {
  mp4:  { ext: 'mp4',  mime: 'video/mp4',        label: 'MP4' },
  webm: { ext: 'webm', mime: 'video/webm',       label: 'WebM' },
  mov:  { ext: 'mov',  mime: 'video/quicktime',  label: 'MOV' },
  mkv:  { ext: 'mkv',  mime: 'video/x-matroska', label: 'MKV' },
  m4v:  { ext: 'm4v',  mime: 'video/x-m4v',      label: 'M4V' },
  ogv:  { ext: 'ogv',  mime: 'video/ogg',        label: 'OGV' },
  avi:  { ext: 'avi',  mime: 'video/x-msvideo',  label: 'AVI' },
  gif:  { ext: 'gif',  mime: 'image/gif',        label: 'GIF' },
  ...AUDIO_OUTPUTS
};

const VIDEO_AUDIO_OUTPUTS = new Set(Object.keys(AUDIO_OUTPUTS));

const MIME_EXTENSION_HINTS = {
  'video/mp4': 'mp4',
  'video/x-m4v': 'm4v',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'video/x-matroska': 'mkv',
  'video/x-msvideo': 'avi',
  'video/ogg': 'ogv',
  'video/mpeg': 'mpg',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/flac': 'flac',
  'audio/ogg': 'ogg',
  'audio/aac': 'aac',
  'audio/opus': 'opus',
  'audio/aiff': 'aiff',
  'audio/x-aiff': 'aiff',
  'audio/ac3': 'ac3',
  'audio/webm': 'weba',
  'image/gif': 'gif'
};

const mediaStates = {
  video: createMediaState('video'),
  audio: createMediaState('audio')
};

function createMediaState(kind) {
  return {
    kind,
    file: null,
    files: [],
    url: '',
    duration: 0,
    trimStart: 0,
    trimEnd: 0,
    waveformBuffer: null,
    renderToken: 0
  };
}

function formatMediaTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
  // Round to tenths first so 5.96 s shows as 0:06.0, never 0:05.10.
  const tenths = Math.round(seconds * 10);
  const whole = Math.floor(tenths / 10);
  const ms = tenths % 10;
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const base = h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  return seconds < 60 ? `${base}.${ms}` : base;
}

function ffmpegSeconds(seconds) {
  return String(Math.max(0, seconds).toFixed(3)).replace(/\.?0+$/, '');
}

function selectedDuration(state) {
  return Math.max(0, (state.trimEnd || 0) - (state.trimStart || 0));
}

function inputNameForFile(file) {
  const mimeExt = MIME_EXTENSION_HINTS[String(file.type || '').toLowerCase()];
  const ext = (file.name.match(/\.[a-z0-9]+$/i)?.[0] || (mimeExt ? `.${mimeExt}` : '.bin')).replace(/[^a-z0-9.]/gi, '');
  return `input${ext}`;
}

function virtualInputName(file, index = 0) {
  return `${index}-${inputNameForFile(file)}`;
}

function outputNameFor(file, definition) {
  return `${getBaseName(file.name) || 'converted'}.${definition.ext}`;
}

function appendTrimmedInput(args, inputName, state) {
  const hasDuration = Number.isFinite(state.duration) && state.duration > 0;
  const start = hasDuration ? Math.max(0, state.trimStart) : 0;
  const duration = hasDuration ? selectedDuration(state) : 0;
  if (start > 0.01) args.push('-ss', ffmpegSeconds(start));
  args.push('-i', inputName);
  if (hasDuration && duration > 0.01 && (start > 0.01 || state.trimEnd < state.duration - 0.01)) {
    args.push('-t', ffmpegSeconds(duration));
  }
}

function appendAudioOutputArgs(args, format, { bitrate, samplerate, channels } = {}) {
  const definition = AUDIO_OUTPUTS[format] || AUDIO_OUTPUTS.mp3;
  if (definition.codec) args.push('-c:a', definition.codec);
  if (definition.bitrate !== false && bitrate) args.push('-b:a', `${bitrate}k`);
  if (samplerate) args.push('-ar', samplerate);
  if (channels) args.push('-ac', channels);
}

function showMediaLoadProgress(kind, container, label, percent = 10) {
  const box = container.querySelector(`#${kind}-load-progress`);
  const fill = container.querySelector(`#${kind}-load-progress-fill`);
  const text = container.querySelector(`#${kind}-load-progress-text`);
  if (!box) return;
  box.classList.remove('hidden');
  if (fill) fill.style.width = `${Math.max(4, Math.min(100, percent))}%`;
  if (text) text.textContent = label;
}

function hideMediaLoadProgress(kind, container) {
  const box = container.querySelector(`#${kind}-load-progress`);
  if (box) box.classList.add('hidden');
}

function resetMediaFile(kind, container) {
  cancelMediaConversion(kind, false);
  const state = mediaStates[kind];
  const nextRenderToken = state.renderToken + 1;
  const media = container.querySelector(`#${kind}-preview`);
  if (media) {
    media.pause();
    media.removeAttribute('src');
    media.load();
  }
  if (state.url) URL.revokeObjectURL(state.url);
  Object.assign(state, createMediaState(kind), { renderToken: nextRenderToken });
  container.querySelector(`#${kind}-dropzone-area`)?.classList.remove('hidden');
  container.querySelector(`#${kind}-workbench`)?.classList.add('hidden');
  container.querySelector(`#${kind}-progress`)?.classList.add('hidden');
  hideMediaLoadProgress(kind, container);
}

function setMediaFiles(kind, files, container) {
  const file = files[0];
  if (!file) return;
  resetMediaFile(kind, container);
  const state = mediaStates[kind];
  state.files = [...files];
  state.file = file;
  state.url = URL.createObjectURL(file);
  const media = container.querySelector(`#${kind}-preview`);
  const error = container.querySelector(`#${kind}-preview-error`);
  const dropzone = container.querySelector(`#${kind}-dropzone-area`);
  const workbench = container.querySelector(`#${kind}-workbench`);
  dropzone?.classList.add('hidden');
  workbench?.classList.remove('hidden');
  const extra = files.length > 1 ? ` · ${files.length - 1} more queued` : '';
  container.querySelector(`#${kind}-file-name`).textContent = file.name;
  container.querySelector(`#${kind}-file-info`).textContent = `${formatFileSize(file.size)} · preparing preview${extra}`;
  showMediaLoadProgress(kind, container, kind === 'video' ? 'Loading video preview...' : 'Loading audio preview...', 18);
  if (error) error.classList.add('hidden');
  if (media) {
    media.src = state.url;
    media.load();
  }
  renderMediaTimeline(kind, container);

  if (kind === 'audio') {
    showMediaLoadProgress(kind, container, 'Decoding waveform...', 42);
    drawAudioWaveform(file, container)
      .then(() => hideMediaLoadProgress(kind, container))
      .catch(() => {
        drawTimelineFallback(container.querySelector('#audio-waveform'), 'Waveform preview unavailable');
        hideMediaLoadProgress(kind, container);
      });
  } else {
    drawTimelineFallback(container.querySelector('#video-frames'), 'Loading frames');
  }
  showToast(files.length > 1
    ? `Loaded ${files.length} files for batch conversion`
    : `Loaded: ${file.name} (${formatFileSize(file.size)})`, 'success');
}

function updateMediaMetadata(kind, container) {
  const state = mediaStates[kind];
  const media = container.querySelector(`#${kind}-preview`);
  const duration = Number(media?.duration);
  if (Number.isFinite(duration) && duration > 0) {
    state.duration = duration;
    state.trimStart = 0;
    state.trimEnd = duration;
    const info = container.querySelector(`#${kind}-file-info`);
    const extra = state.files.length > 1 ? ` · ${state.files.length - 1} more queued` : '';
    if (state.file && info) info.textContent = `${formatFileSize(state.file.size)} · ${formatMediaTime(duration)}${extra}`;
  }
  renderMediaTimeline(kind, container);
  if (kind === 'video' && state.url && state.duration > 0) {
    showMediaLoadProgress(kind, container, 'Building timeline preview...', 55);
    drawVideoFrames(state.url, container)
      .then(() => hideMediaLoadProgress(kind, container))
      .catch(() => {
        drawTimelineFallback(container.querySelector('#video-frames'), 'Frame preview unavailable');
        hideMediaLoadProgress(kind, container);
      });
  } else if (kind === 'video') {
    hideMediaLoadProgress(kind, container);
  }
}

function renderMediaTimeline(kind, container = document.getElementById(`tab-${kind}`)) {
  const state = mediaStates[kind];
  const timeline = container?.querySelector(`#${kind}-timeline`);
  if (!timeline) return;
  const duration = Number.isFinite(state.duration) && state.duration > 0 ? state.duration : 0;
  const startPct = duration ? (state.trimStart / duration) * 100 : 0;
  const endPct = duration ? (state.trimEnd / duration) * 100 : 100;
  timeline.style.setProperty('--trim-left', `${clamp(startPct, 0, 100)}%`);
  timeline.style.setProperty('--trim-right', `${clamp(endPct, 0, 100)}%`);
  const media = container.querySelector(`#${kind}-preview`);
  const playPct = duration ? (Number(media?.currentTime || 0) / duration) * 100 : startPct;
  timeline.style.setProperty('--playhead', `${clamp(playPct, 0, 100)}%`);

  const text = duration
    ? `${formatMediaTime(state.trimStart)} - ${formatMediaTime(state.trimEnd)} · ${formatMediaTime(selectedDuration(state))} selected`
    : 'Duration unavailable';
  const timecode = container.querySelector(`#${kind}-timecode`);
  if (timecode) timecode.textContent = text;
  updateMediaRunSummary(kind, container);

  const startHandle = container.querySelector(`#${kind}-handle-start`);
  const endHandle = container.querySelector(`#${kind}-handle-end`);
  if (startHandle) {
    startHandle.disabled = !duration;
    startHandle.setAttribute('aria-valuemin', '0');
    startHandle.setAttribute('aria-valuemax', String(Math.round(state.trimEnd * 1000) / 1000));
    startHandle.setAttribute('aria-valuenow', String(Math.round(state.trimStart * 1000) / 1000));
    startHandle.setAttribute('aria-valuetext', `Start ${formatMediaTime(state.trimStart)}`);
  }
  if (endHandle) {
    endHandle.disabled = !duration;
    endHandle.setAttribute('aria-valuemin', String(Math.round(state.trimStart * 1000) / 1000));
    endHandle.setAttribute('aria-valuemax', String(Math.round(duration * 1000) / 1000));
    endHandle.setAttribute('aria-valuenow', String(Math.round(state.trimEnd * 1000) / 1000));
    endHandle.setAttribute('aria-valuetext', `End ${formatMediaTime(state.trimEnd)}`);
  }
}

function setTrimTime(kind, handle, time, container) {
  const state = mediaStates[kind];
  if (!Number.isFinite(state.duration) || state.duration <= 0) return;
  const minGap = Math.min(0.15, Math.max(0.01, state.duration / 1000));
  if (handle === 'start') {
    state.trimStart = clamp(time, 0, Math.max(0, state.trimEnd - minGap));
  } else {
    state.trimEnd = clamp(time, Math.min(state.duration, state.trimStart + minGap), state.duration);
  }
  renderMediaTimeline(kind, container);
}

function bindTrimTimeline(kind, container) {
  const timeline = container.querySelector(`#${kind}-timeline`);
  let activePointer = null;
  const timeFromEvent = (event) => {
    const state = mediaStates[kind];
    const rect = timeline.getBoundingClientRect();
    return clamp(((event.clientX - rect.left) / rect.width) * state.duration, 0, state.duration);
  };
  const nearestHandle = (time) => {
    const state = mediaStates[kind];
    return Math.abs(time - state.trimStart) <= Math.abs(time - state.trimEnd) ? 'start' : 'end';
  };

  timeline.addEventListener('pointerdown', (event) => {
    const state = mediaStates[kind];
    if (!state.duration) return;
    const onHandle = event.target.closest('.media-handle')?.dataset.handle;
    // A finger only trims from a handle: a swipe or tap elsewhere on the strip scrolls the page (touch-action:
    // pan-y) instead of jumping the nearest handle. Mouse and pen keep click-to-move.
    if (event.pointerType === 'touch' && !onHandle) return;
    const handle = onHandle || nearestHandle(timeFromEvent(event));
    activePointer = { id: event.pointerId, handle };
    timeline.setPointerCapture(event.pointerId);
    setTrimTime(kind, handle, timeFromEvent(event), container);
    event.preventDefault();
  });
  timeline.addEventListener('pointermove', (event) => {
    if (!activePointer || activePointer.id !== event.pointerId) return;
    setTrimTime(kind, activePointer.handle, timeFromEvent(event), container);
    event.preventDefault();
  });
  const endDrag = (event) => {
    if (activePointer && activePointer.id === event.pointerId) activePointer = null;
  };
  timeline.addEventListener('pointerup', endDrag);
  timeline.addEventListener('pointercancel', endDrag);

  timeline.querySelectorAll('.media-handle').forEach((handleEl) => {
    handleEl.addEventListener('keydown', (event) => {
      const state = mediaStates[kind];
      if (!state.duration) return;
      const step = event.shiftKey ? 1 : 0.1;
      const dir = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (!dir) return;
      event.preventDefault();
      const handle = handleEl.dataset.handle;
      const current = handle === 'start' ? state.trimStart : state.trimEnd;
      setTrimTime(kind, handle, current + dir * step, container);
    });
  });
}

function bindSelectionPlayback(kind, container) {
  const media = container.querySelector(`#${kind}-preview`);
  const button = container.querySelector(`#${kind}-play-selection`);
  const state = mediaStates[kind];
  const stopAtEnd = () => {
    if (!media || !state.duration) return;
    renderMediaTimeline(kind, container);
    if (media.currentTime >= state.trimEnd - 0.03) {
      media.pause();
      button.innerHTML = `${kitIcon('play')} Play selection`;
      renderMediaTimeline(kind, container);
    }
  };
  media?.addEventListener('timeupdate', stopAtEnd);
  media?.addEventListener('pause', () => { button.innerHTML = `${kitIcon('play')} Play selection`; });
  media?.addEventListener('play', () => { button.innerHTML = `${kitIcon('pause')} Pause`; });
  button?.addEventListener('click', async () => {
    if (!media || !state.file) return;
    if (!state.duration) {
      showToast('Preview is not available for this file, but conversion can still run', 'info');
      return;
    }
    if (!media.paused) {
      media.pause();
      return;
    }
    media.currentTime = state.trimStart;
    try {
      await media.play();
    } catch {
      showToast('Preview playback is not available for this file', 'error');
    }
  });
}

function setupMediaPreview(kind, container) {
  const media = container.querySelector(`#${kind}-preview`);
  const error = container.querySelector(`#${kind}-preview-error`);
  media?.addEventListener('loadedmetadata', () => updateMediaMetadata(kind, container));
  media?.addEventListener('durationchange', () => updateMediaMetadata(kind, container));
  media?.addEventListener('error', () => {
    error?.classList.remove('hidden');
    hideMediaLoadProgress(kind, container);
    renderMediaTimeline(kind, container);
  });
  bindTrimTimeline(kind, container);
  bindSelectionPlayback(kind, container);
}

function canvasPixelSize(canvas) {
  const rect = canvas?.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const width = Math.max(320, Math.round((rect?.width || 800) * dpr));
  const height = Math.max(96, Math.round((rect?.height || 120) * dpr));
  canvas.width = width;
  canvas.height = height;
  return { width, height, dpr };
}

function cssColor(name, fallback) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

function drawTimelineFallback(canvas, label = '') {
  if (!canvas) return;
  const { width, height } = canvasPixelSize(canvas);
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = cssColor('--surface-color', '#ffffff');
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = cssColor('--border-color', '#e5e7eb');
  ctx.lineWidth = 2;
  for (let x = 0; x < width; x += 48) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  if (label) {
    ctx.fillStyle = cssColor('--text-faint', '#888888');
    ctx.font = `${12 * (window.devicePixelRatio || 1)}px ${getComputedStyle(document.documentElement).getPropertyValue('--font-mono') || 'monospace'}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, width / 2, height / 2);
  }
}

async function drawAudioWaveform(file, container) {
  const canvas = container.querySelector('#audio-waveform');
  const state = mediaStates.audio;
  const token = ++state.renderToken;
  const AudioCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtor) throw new Error('AudioContext unavailable');
  const audioCtx = new AudioCtor();
  try {
    const arrayBuffer = await file.arrayBuffer();
    const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
    if (token !== state.renderToken) return;
    state.waveformBuffer = audioBuffer;
    if (Number.isFinite(audioBuffer.duration) && audioBuffer.duration > 0 && !state.duration) {
      state.duration = audioBuffer.duration;
      state.trimStart = 0;
      state.trimEnd = audioBuffer.duration;
      const info = container.querySelector('#audio-file-info');
      const extra = state.files.length > 1 ? ` · ${state.files.length - 1} more queued` : '';
      if (info) info.textContent = `${formatFileSize(file.size)} · ${formatMediaTime(audioBuffer.duration)}${extra}`;
    }
    drawAudioBufferToCanvas(audioBuffer, canvas);
    renderMediaTimeline('audio', container);
  } finally {
    audioCtx.close().catch(() => {});
  }
}

function drawAudioBufferToCanvas(audioBuffer, canvas) {
  if (!canvas || !audioBuffer) return;
  const { width, height } = canvasPixelSize(canvas);
  const ctx = canvas.getContext('2d');
  const data = audioBuffer.getChannelData(0);
  const step = Math.max(1, Math.ceil(data.length / width));
  const mid = height / 2;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = cssColor('--surface-color', '#ffffff');
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = cssColor('--border-color', '#e5e7eb');
  ctx.beginPath();
  ctx.moveTo(0, mid);
  ctx.lineTo(width, mid);
  ctx.stroke();
  ctx.strokeStyle = cssColor('--accent-color', '#52525b');
  ctx.lineWidth = Math.max(1, window.devicePixelRatio || 1);
  ctx.beginPath();
  for (let x = 0; x < width; x++) {
    let min = 1;
    let max = -1;
    const offset = x * step;
    for (let i = 0; i < step; i++) {
      const value = data[offset + i] || 0;
      if (value < min) min = value;
      if (value > max) max = value;
    }
    ctx.moveTo(x, mid + min * mid * 0.88);
    ctx.lineTo(x, mid + max * mid * 0.88);
  }
  ctx.stroke();
}

function waitForMediaEvent(media, eventName, timeout = 7000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${eventName} timed out`)), timeout);
    const done = () => {
      clearTimeout(timer);
      cleanup();
      resolve();
    };
    const fail = () => {
      clearTimeout(timer);
      cleanup();
      reject(new Error('Media preview failed'));
    };
    const cleanup = () => {
      media.removeEventListener(eventName, done);
      media.removeEventListener('error', fail);
    };
    media.addEventListener(eventName, done, { once: true });
    media.addEventListener('error', fail, { once: true });
  });
}

async function seekMedia(media, time) {
  media.currentTime = Math.max(0, time);
  await waitForMediaEvent(media, 'seeked', 5000);
}

async function drawVideoFrames(url, container) {
  const canvas = container.querySelector('#video-frames');
  const state = mediaStates.video;
  const token = ++state.renderToken;
  const { width, height } = canvasPixelSize(canvas);
  const ctx = canvas.getContext('2d');
  drawTimelineFallback(canvas, 'Loading frames');

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;
  await waitForMediaEvent(video, 'loadedmetadata');
  const duration = Number(video.duration);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('No duration');
  const frames = Math.max(6, Math.min(12, Math.floor(width / 120)));
  const frameWidth = width / frames;
  ctx.fillStyle = cssColor('--surface-color', '#ffffff');
  ctx.fillRect(0, 0, width, height);

  for (let index = 0; index < frames; index++) {
    if (token !== state.renderToken) return;
    const time = duration * ((index + 0.5) / frames);
    await seekMedia(video, Math.min(duration - 0.05, time));
    const sx = 0;
    const sy = 0;
    const sw = video.videoWidth || 1;
    const sh = video.videoHeight || 1;
    const sourceRatio = sw / sh;
    const targetRatio = frameWidth / height;
    let drawW = frameWidth;
    let drawH = height;
    let dx = index * frameWidth;
    let dy = 0;
    if (sourceRatio > targetRatio) {
      drawH = height;
      drawW = height * sourceRatio;
      dx -= (drawW - frameWidth) / 2;
    } else {
      drawW = frameWidth;
      drawH = frameWidth / sourceRatio;
      dy -= (drawH - height) / 2;
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(index * frameWidth, 0, frameWidth, height);
    ctx.clip();
    ctx.drawImage(video, sx, sy, sw, sh, dx, dy, drawW, drawH);
    ctx.restore();
    ctx.strokeStyle = cssColor('--border-color', '#e5e7eb');
    ctx.strokeRect(index * frameWidth, 0, frameWidth, height);
  }
}

async function removeVirtualFile(ffmpeg, name) {
  if (!name || typeof ffmpeg.deleteFile !== 'function') return;
  try { await ffmpeg.deleteFile(name); } catch {}
}

async function downloadMediaResults(kind, results) {
  if (results.length === 1) {
    downloadBlob(results[0].blob, results[0].name);
    return;
  }
  await loadScript('/tools/vendor/jszip-3.10.1/jszip.min.js');
  await downloadZip(results, `converted-${kind}.zip`);
}

async function cancelMediaConversion(kind, notify = true) {
  const [webCodecsCancelled, ffmpegCancelled] = await Promise.all([
    webCodecsSession.cancel(kind),
    ffmpegSession.cancel(kind),
  ]);
  const cancelled = webCodecsCancelled || ffmpegCancelled;
  if (cancelled && notify) showToast('Conversion cancelled', 'info');
  return cancelled;
}

function selectedOptionText(container, selector) {
  const select = container.querySelector(selector);
  return select?.selectedOptions?.[0]?.textContent?.trim() || '';
}

function videoOptionsSummary(container) {
  const format = container.querySelector('#video-format')?.value || 'mp4';
  const audioOnly = VIDEO_AUDIO_OUTPUTS.has(format);
  const parts = [];
  if (audioOnly) {
    const bitrate = container.querySelector('#video-audio-bitrate')?.value;
    if (bitrate && bitrate !== '128') parts.push(`${bitrate} kbps`);
    const rate = container.querySelector('#video-audio-samplerate')?.value;
    if (rate) parts.push(`${rate} Hz`);
    return parts.join(' · ');
  }
  const streamCopy = container.querySelector('#video-stream-copy');
  if (streamCopy?.checked && !streamCopy.disabled) parts.push('fast remux');
  else {
    if (container.querySelector('#video-resolution')?.value) parts.push(selectedOptionText(container, '#video-resolution'));
    const quality = container.querySelector('#video-quality')?.value;
    if (quality && quality !== DEFAULT_VIDEO_QUALITY) parts.push(`${selectedOptionText(container, '#video-quality').replace(/ ·.*$/, '').toLowerCase()} quality`);
    if (container.querySelector('#video-fps')?.value) parts.push(selectedOptionText(container, '#video-fps'));
  }
  if (format !== 'gif' && container.querySelector('#video-strip-audio')?.checked) parts.push('no audio');
  return parts.join(' · ');
}

function audioOptionsSummary(container) {
  const parts = [];
  const definition = AUDIO_OUTPUTS[container.querySelector('#audio-format')?.value] || AUDIO_OUTPUTS.mp3;
  const bitrate = container.querySelector('#audio-bitrate')?.value;
  if (definition.bitrate !== false && bitrate && bitrate !== '128') parts.push(`${bitrate} kbps`);
  const rate = container.querySelector('#audio-samplerate')?.value;
  if (rate !== '44100') parts.push(rate ? `${rate} Hz` : 'original sample rate');
  const channels = container.querySelector('#audio-channels')?.value;
  if (channels !== '2') parts.push(channels === '1' ? 'mono' : 'original channels');
  if (container.querySelector('#audio-normalize')?.checked) parts.push('normalized');
  return parts.join(' · ');
}

/** "1 video · 7.0 s selected → MP4" in the Convert row (trim and format at a glance). */
function updateMediaRunSummary(kind, container = document.getElementById(`tab-${kind}`)) {
  const line = container?.querySelector(`#${kind}-run-sum`);
  if (!line) return;
  const state = mediaStates[kind];
  const count = state.files.length || (state.file ? 1 : 0);
  const noun = kind === 'video' ? (count === 1 ? 'video' : 'videos') : (count === 1 ? 'audio file' : 'audio files');
  const target = selectedOptionText(container, `#${kind}-format`).replace(/ (audio|from selection)$/i, '');
  const parts = [`${count} ${noun}`];
  if (Number.isFinite(state.duration) && state.duration > 0) {
    const trimmed = state.trimStart > 0.01 || state.trimEnd < state.duration - 0.01;
    parts.push(trimmed ? `${formatMediaTime(selectedDuration(state))} of ${formatMediaTime(state.duration)} selected` : formatMediaTime(state.duration));
  }
  line.textContent = `${parts.join(' · ')} → ${target}`;
  if (kind === 'video') {
    const note = container.querySelector('#video-ffmpeg-note');
    if (note) {
      const format = container.querySelector('#video-format')?.value || 'mp4';
      const settings = { streamCopy: container.querySelector('#video-stream-copy')?.checked, audioOnly: VIDEO_AUDIO_OUTPUTS.has(format) };
      note.textContent = webCodecsVideoCandidate(format, settings)
        ? 'Uses the browser\'s video encoder. Only if it can\'t, the FFmpeg engine (~30 MB) is downloaded once and cached.'
        : 'Needs a one-time download of the FFmpeg engine (~30 MB), cached in this browser.';
    }
  }
}

function initVideoTab() {
  const container = document.getElementById('tab-video');
  if (!container) return;
  container.innerHTML = `
    <div class="cv-tool" data-cv-tool="video">
      <div class="cv-bar">
        <label class="cv-bar__label" for="video-format"><span class="cv-xs-hide">Convert to</span><span class="cv-xs-show">To</span></label>
        <select id="video-format" class="fw-select cv-target">
          <optgroup label="Video">
            <option value="mp4">MP4</option>
            <option value="webm">WebM</option>
            <option value="mov">MOV</option>
            <option value="mkv">MKV</option>
            <option value="m4v">M4V</option>
            <option value="ogv">OGV</option>
            <option value="avi">AVI</option>
            <option value="gif">GIF from selection</option>
          </optgroup>
          <optgroup label="Audio only">
            <option value="mp3">MP3 audio</option>
            <option value="m4a">M4A audio</option>
            <option value="wav">WAV audio</option>
            <option value="flac">FLAC audio</option>
            <option value="ogg">OGG audio</option>
            <option value="opus">OPUS audio</option>
            <option value="aac">AAC audio</option>
          </optgroup>
        </select>
        ${moreOptionsButton('video-more', 'video-options')}
      </div>

      <div id="video-options" class="cv-opts media-settings" hidden>
        <div class="cv-opts__grid">
          <div class="fw-field video-video-setting">
            <label class="fw-field__label" for="video-resolution">Resolution</label>
            <select id="video-resolution" class="fw-select">
              <option value="">Original</option>
              <option value="1920:1080">1080p</option>
              <option value="1280:720">720p</option>
              <option value="854:480">480p</option>
              <option value="640:360">360p</option>
            </select>
          </div>
          <div class="fw-field video-video-setting">
            <label class="fw-field__label" for="video-quality">Quality</label>
            <select id="video-quality" class="fw-select" title="Higher quality keeps more detail and makes larger files. It sets the encoder's bitrate (or quantizer) for the output size; the exact file size depends on the video.">
              <option value="very-high">Very high · largest file</option>
              <option value="high" selected>High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
              <option value="very-low">Very low · smallest file</option>
            </select>
          </div>
          <div class="fw-field video-video-setting">
            <label class="fw-field__label" for="video-fps">Frame rate</label>
            <select id="video-fps" class="fw-select">
              <option value="">Original</option>
              <option value="60">60 fps</option>
              <option value="30">30 fps</option>
              <option value="24">24 fps</option>
              <option value="15">15 fps</option>
            </select>
          </div>
          <div class="fw-field video-audio-setting hidden">
            <label class="fw-field__label" for="video-audio-bitrate">Audio bitrate</label>
            <select id="video-audio-bitrate" class="fw-select">
              <option value="96">96 kbps</option>
              <option value="128" selected>128 kbps</option>
              <option value="192">192 kbps</option>
              <option value="256">256 kbps</option>
              <option value="320">320 kbps</option>
            </select>
          </div>
          <div class="fw-field video-audio-setting hidden">
            <label class="fw-field__label" for="video-audio-samplerate">Sample rate</label>
            <select id="video-audio-samplerate" class="fw-select">
              <option value="">Original</option>
              <option value="44100">44100 Hz</option>
              <option value="48000">48000 Hz</option>
            </select>
          </div>
          <div class="cv-opts__group" id="video-strip-audio-row">
            <label class="fw-toggle"><input type="checkbox" id="video-strip-audio"><span>Strip audio</span></label>
            <label class="fw-toggle cv-toggle" title="Remux compatible streams without quality loss"><input type="checkbox" id="video-stream-copy"><span>Fast remux (copy streams)<span class="cv-toggle__hint">No re-encoding: keeps quality, ignores resolution, quality and frame rate.</span></span></label>
          </div>
        </div>
      </div>

      <div id="video-dropzone-area" class="cv-intake-host"></div>

      <div id="video-workbench" class="media-workbench cv-media hidden">
        <div class="fw-items cv-items">
          <div class="fw-item media-filebar cv-item">
            <div class="fw-item__thumb fw-item__thumb--icon">${kitIcon('film', { size: 20 })}</div>
            <div class="fw-item__main file-item-info">
              <div class="fw-item__name file-item-name" id="video-file-name"></div>
              <div class="fw-item__meta file-item-meta" id="video-file-info"></div>
            </div>
            <div class="fw-item__actions">
              <button type="button" class="fw-iconbtn" id="video-clear-file" aria-label="Remove file" data-tip="Remove file">${kitIcon('x')}</button>
            </div>
          </div>
        </div>
        ${progressRow({ id: 'video-load-progress', fillId: 'video-load-progress-fill', textId: 'video-load-progress-text', label: 'Loading video…', className: 'media-load-progress fw-progress--thin' })}

        <div class="media-preview-grid cv-trim">
          <div class="media-player-panel cv-trim__player">
            <video id="video-preview" class="media-preview media-preview-video" controls playsinline preload="metadata"></video>
            <p class="media-player-error hidden" id="video-preview-error">Preview is not supported by this browser. Conversion can still run.</p>
          </div>
          <div class="media-trim-panel cv-trim__main">
            <div class="media-trim-toolbar cv-trim__top">
              <button type="button" class="fw-btn fw-btn--sm media-play-btn" id="video-play-selection">${kitIcon('play')} Play selection</button>
              <span class="media-timecode fw-mono" id="video-timecode">0:00.0 - 0:00.0</span>
            </div>
            <div class="media-timeline" id="video-timeline" role="group" aria-label="Trim video">
              <canvas id="video-frames" class="media-frames"></canvas>
              <div class="media-shade media-shade-left"></div>
              <div class="media-shade media-shade-right"></div>
              <div class="media-selection"></div>
              <div class="media-playhead"></div>
              <button type="button" class="media-handle media-handle-start" id="video-handle-start" data-handle="start" role="slider" aria-label="Trim start"></button>
              <button type="button" class="media-handle media-handle-end" id="video-handle-end" data-handle="end" role="slider" aria-label="Trim end"></button>
            </div>
            <p class="cv-trim__hint fw-faint">Drag the handles or use ← → (Shift = 1 s) to trim.</p>
          </div>
        </div>

        <div class="cv-run">
          <div class="cv-run__sum">
            <span class="cv-run__line" id="video-run-sum"></span>
            <span class="cv-run__sub ffmpeg-cache-warning hidden" id="video-ffmpeg-warning">${kitIcon('info', { size: 14 })}<span id="video-ffmpeg-note">May need a one-time download of the FFmpeg engine (~30 MB), cached in this browser.</span></span>
          </div>
          <div class="cv-run__actions">
            <button type="button" class="fw-btn hidden" id="video-cancel-btn">Cancel</button>
            <button type="button" class="fw-btn fw-btn--primary" id="video-convert-btn">Convert video</button>
          </div>
          ${progressRow({ id: 'video-progress', fillId: 'video-progress-fill', textId: 'video-progress-text', label: 'Processing…' })}
        </div>
      </div>
    </div>
  `;

  const videoAccept = mediaAcceptForIntent('video');
  createIntake(container.querySelector('#video-dropzone-area'), {
    accept: videoAccept.accept,
    acceptLabel: videoAccept.label,
    multiple: true,
    title: videoAccept === VIDEO_ACCEPT_ALL ? 'Choose videos' : `Choose ${videoAccept.label} videos`,
    iconName: 'film',
    onFiles: (files) => setMediaFiles('video', files, container)
  });

  setupMediaPreview('video', container);
  syncFFmpegWarnings();
  const videoOptions = bindMoreOptions(container.querySelector('#video-more'), container.querySelector('#video-options'), () => videoOptionsSummary(container));
  container.querySelector('#video-options').addEventListener('change', () => {
    videoOptions.refresh();
    updateMediaRunSummary('video', container);
  });

  const streamCopyInput = container.querySelector('#video-stream-copy');
  const syncStreamCopyControls = () => {
    const disabled = streamCopyInput.checked && !streamCopyInput.disabled;
    container.querySelector('#video-resolution').disabled = disabled;
    container.querySelector('#video-quality').disabled = disabled;
    container.querySelector('#video-fps').disabled = disabled;
  };
  streamCopyInput.addEventListener('change', syncStreamCopyControls);
  container.querySelector('#video-clear-file').addEventListener('click', () => resetMediaFile('video', container));
  container.querySelector('#video-cancel-btn').addEventListener('click', () => cancelMediaConversion('video'));
  container.querySelector('#video-format').addEventListener('change', () => {
    const format = container.querySelector('#video-format').value;
    const audioOnly = VIDEO_AUDIO_OUTPUTS.has(format);
    container.querySelectorAll('.video-video-setting').forEach((el) => el.classList.toggle('hidden', audioOnly));
    container.querySelectorAll('.video-audio-setting').forEach((el) => el.classList.toggle('hidden', !audioOnly));
    container.querySelector('#video-strip-audio-row').classList.toggle('hidden', audioOnly || format === 'gif');
    container.querySelector('#video-stream-copy').disabled = audioOnly || format === 'gif';
    syncStreamCopyControls();
    container.querySelector('#video-convert-btn').textContent = audioOnly ? 'Convert to audio' : 'Convert video';
    videoOptions.refresh();
    updateMediaRunSummary('video', container);
  });
  updateMediaRunSummary('video', container);

  container.querySelector('#video-convert-btn').addEventListener('click', async () => {
    const state = mediaStates.video;
    const file = state.file;
    if (!file) { showToast('Load a video file first', 'error'); return; }
    const files = state.files.length ? [...state.files] : [file];

    const format = container.querySelector('#video-format').value;
    const audioOnly = VIDEO_AUDIO_OUTPUTS.has(format);
    const settings = {
      format,
      outputDef: VIDEO_OUTPUTS[format] || VIDEO_OUTPUTS.mp4,
      resolution: container.querySelector('#video-resolution').value,
      quality: container.querySelector('#video-quality').value || DEFAULT_VIDEO_QUALITY,
      fps: container.querySelector('#video-fps').value,
      stripAudio: container.querySelector('#video-strip-audio').checked,
      streamCopy: container.querySelector('#video-stream-copy').checked,
      audioOnly,
      audioBitrate: container.querySelector('#video-audio-bitrate').value,
      audioSamplerate: container.querySelector('#video-audio-samplerate').value,
      previewSize: previewVideoSize(container),
    };

    const progressDiv = container.querySelector('#video-progress');
    const progressFill = container.querySelector('#video-progress-fill');
    const progressText = container.querySelector('#video-progress-text');
    const convertBtn = container.querySelector('#video-convert-btn');
    const cancelBtn = container.querySelector('#video-cancel-btn');
    const updateProgress = createTimedProgress(progressFill, progressText);

    progressDiv.classList.remove('hidden');
    progressFill.style.width = '0%';
    convertBtn.disabled = true;
    cancelBtn.classList.remove('hidden');
    updateProgress(0.01, 'Preparing video conversion');

    try {
      const { results, engines, audioCodecs } = await convertVideoFiles(files, state, settings, updateProgress);

      updateProgress(0.99, files.length > 1 ? 'Creating batch download' : 'Preparing download');
      await downloadMediaResults('videos', results);
      updateProgress(1, audioOnly ? 'Audio ready' : 'Video ready');
      progressDiv.classList.add('hidden');
      const totalSize = results.reduce((sum, result) => sum + result.blob.size, 0);
      const engineNote = engines.has('webcodecs')
        ? (engines.has('ffmpeg') ? ' · browser encoder + FFmpeg' : ' · browser encoder')
        : '';
      showToast(`${files.length} ${files.length === 1 ? 'file' : 'files'} converted (${formatFileSize(totalSize)})${engineNote}`, 'success');
      const nonAacAudio = ['mp4', 'm4v', 'mov'].includes(format)
        ? [...audioCodecs].find((codec) => codec !== 'aac')
        : null;
      if (nonAacAudio) {
        const codecName = nonAacAudio === 'opus' ? 'Opus' : nonAacAudio.startsWith('pcm') ? 'uncompressed PCM' : nonAacAudio.toUpperCase();
        showToast(`This browser cannot encode AAC, so the audio track is ${codecName}. Current players handle it; some older devices may not.`, 'info');
      }
    } catch (e) {
      progressDiv.classList.add('hidden');
      if (!isCancellation(e)) showToast('Video conversion failed: ' + errorMessage(e), 'error');
    } finally {
      convertBtn.disabled = false;
      cancelBtn.classList.add('hidden');
    }
  });
}

function previewVideoSize(container) {
  const video = container.querySelector('#video-preview');
  const width = Number(video?.videoWidth);
  const height = Number(video?.videoHeight);
  return width > 0 && height > 0 ? { width, height } : null;
}

/** Trim range in seconds, or null when the whole file is selected or the duration is unknown. */
function selectedTrimRange(state) {
  if (!Number.isFinite(state.duration) || state.duration <= 0) return null;
  const start = Math.max(0, state.trimStart || 0);
  const end = Math.min(state.duration, state.trimEnd || state.duration);
  if (end - start <= 0.01) return null;
  if (start <= 0.01 && end >= state.duration - 0.01) return null;
  return { start, end };
}

/**
 * Converts a batch of videos. Re-encoded MP4/MOV/M4V/MKV/WebM outputs go
 * through WebCodecs (Mediabunny) when the browser can decode the source and
 * encode the target at the requested size; every file it cannot handle, and
 * every other output (audio, GIF, remux, OGV, AVI), uses FFmpeg.wasm.
 */
async function convertVideoFiles(files, state, settings, updateProgress) {
  const results = [];
  const engines = new Set();
  const audioCodecs = new Set();
  const usedNames = new Set();
  const nameFor = (file) => uniqueFileName(outputNameFor(file, settings.outputDef), usedNames);

  if (!webCodecsVideoCandidate(settings.format, settings)) {
    results.push(...await convertVideoFilesWithFFmpeg(files, state, settings, updateProgress, nameFor));
    engines.add('ffmpeg');
    return { results, engines, audioCodecs };
  }

  const trim = selectedTrimRange(state);
  await webCodecsSession.run('video', null, async (_runtime, job) => {
    for (let index = 0; index < files.length; index++) {
      job.throwIfCancelled();
      const currentFile = files[index];
      const batchLabel = files.length > 1 ? ` (${index + 1}/${files.length})` : '';
      updateProgress(0.02 + (index / files.length) * 0.96, `Reading ${currentFile.name}`);
      const result = await convertVideoWithWebCodecs(currentFile, {
        format: settings.format,
        resolution: settings.resolution,
        quality: settings.quality,
        fps: settings.fps,
        stripAudio: settings.stripAudio,
        trim,
        onProgress: (progress) => {
          const local = Math.min(Math.max(Number(progress) || 0, 0), 1);
          const overall = (index + local) / files.length;
          updateProgress(0.02 + overall * 0.96, `Encoding video${batchLabel} ${Math.round(local * 100)}%`);
        },
      }, job);
      job.throwIfCancelled();
      if (!result.fallback) {
        results.push({ name: nameFor(currentFile), blob: new Blob([result.buffer], { type: settings.outputDef.mime }) });
        engines.add('webcodecs');
        if (result.audioCodec) audioCodecs.add(result.audioCodec);
        continue;
      }
      console.info(`[converters] Browser video encoder unavailable for ${currentFile.name} (${result.reason}${result.detail ? `: ${result.detail}` : ''}); using FFmpeg.`);
      results.push(...await convertVideoFilesWithFFmpeg([currentFile], state, settings, updateProgress, nameFor));
      engines.add('ffmpeg');
    }
  });
  return { results, engines, audioCodecs };
}

/** Output frame size for the FFmpeg bitrate estimate (probe, then preview, then a 16:9 guess). */
async function ffmpegOutputSize(ffmpeg, inputName, file, state, settings) {
  let source = await probeFFmpegVideoSize(ffmpeg, inputName);
  if (!source && file === state.file) source = settings.previewSize;
  if (source) return targetVideoSize(source.width, source.height, settings.resolution);
  const shortEdge = resolutionShortEdge(settings.resolution) || 720;
  return { width: Math.round((shortEdge * 16) / 9 / 2) * 2, height: shortEdge };
}

async function probeFFmpegVideoSize(ffmpeg, inputName) {
  if (typeof ffmpeg.on !== 'function') return null;
  const lines = [];
  const onLog = ({ message }) => { lines.push(String(message)); };
  ffmpeg.on('log', onLog);
  try {
    // Without an output ffmpeg only prints the stream info and exits non-zero.
    await ffmpeg.exec(['-hide_banner', '-i', inputName]);
  } catch (error) {
    if (isCancellation(error)) throw error;
  } finally {
    if (typeof ffmpeg.off === 'function') ffmpeg.off('log', onLog);
  }
  return parseFfmpegVideoSize(lines.join('\n'));
}

async function buildVideoFFmpegArgs(ffmpeg, inputName, virtualOutput, file, state, settings) {
  const { format, resolution, fps, stripAudio, streamCopy, audioOnly } = settings;
  const args = [];
  let size = null;
  // Probe before building the command so the probe cannot see a partial one.
  if (!audioOnly && !streamCopy && H264_OUTPUTS.has(format)) {
    size = await ffmpegOutputSize(ffmpeg, inputName, file, state, settings);
  }
  appendTrimmedInput(args, inputName, state);
  if (audioOnly) {
    args.push('-vn');
    appendAudioOutputArgs(args, format, {
      bitrate: settings.audioBitrate,
      samplerate: settings.audioSamplerate,
      channels: ''
    });
  } else if (format === 'gif') {
    const filters = [];
    const scale = ffmpegScaleFilter(resolution);
    if (scale) filters.push(scale);
    filters.push(`fps=${fps || '15'}`);
    args.push('-vf', filters.join(','), '-loop', '0');
  } else if (streamCopy) {
    args.push('-c', 'copy');
    if (stripAudio) args.push('-an');
  } else {
    const scale = ffmpegScaleFilter(resolution, { requireEven: H264_OUTPUTS.has(format) });
    if (scale) args.push('-vf', scale);
    if (fps) args.push('-r', fps);
    if (stripAudio) args.push('-an');
    args.push(...ffmpegVideoEncoderArgs(format, { quality: settings.quality, width: size?.width, height: size?.height }));
  }
  args.push('-y', virtualOutput);
  return args;
}

async function convertVideoFilesWithFFmpeg(files, state, settings, updateProgress, nameFor) {
  const { outputDef, audioOnly } = settings;
  return ffmpegSession.run('video', updateProgress, async (runtime, job) => {
    const { ffmpeg, fetchFile } = runtime;
    const converted = [];
    let batchIndex = 0;
    const onProgress = ({ progress }) => {
      const local = Math.min(Math.max(Number(progress) || 0, 0), 1);
      const overall = (batchIndex + local) / files.length;
      updateProgress(0.9 + overall * 0.08, `${audioOnly ? 'Extracting audio' : 'Converting video'} ${Math.round(overall * 100)}%`);
    };
    ffmpeg.on('progress', onProgress);
    try {
      for (batchIndex = 0; batchIndex < files.length; batchIndex++) {
        job.throwIfCancelled();
        const currentFile = files[batchIndex];
        const inputName = virtualInputName(currentFile, batchIndex);
        const virtualOutput = `output-${batchIndex}.${outputDef.ext}`;
        updateProgress(0.89 + (batchIndex / files.length) * 0.01, `Writing ${currentFile.name}`);
        try {
          await ffmpeg.writeFile(inputName, await fetchFile(currentFile));
          const args = await buildVideoFFmpegArgs(ffmpeg, inputName, virtualOutput, currentFile, state, settings);
          job.throwIfCancelled();
          const exitCode = await ffmpeg.exec(args);
          if (exitCode) throw new Error(`FFmpeg exited with code ${exitCode}`);
          job.throwIfCancelled();
          const data = await ffmpeg.readFile(virtualOutput);
          converted.push({ name: nameFor(currentFile), blob: new Blob([data], { type: outputDef.mime || 'application/octet-stream' }) });
        } finally {
          await removeVirtualFile(ffmpeg, inputName);
          await removeVirtualFile(ffmpeg, virtualOutput);
        }
      }
    } finally {
      if (typeof ffmpeg.off === 'function') ffmpeg.off('progress', onProgress);
    }
    return converted;
  });
}

function initAudioTab() {
  const container = document.getElementById('tab-audio');
  if (!container) return;
  container.innerHTML = `
    <div class="cv-tool" data-cv-tool="audio">
      <div class="cv-bar">
        <label class="cv-bar__label" for="audio-format"><span class="cv-xs-hide">Convert to</span><span class="cv-xs-show">To</span></label>
        <select id="audio-format" class="fw-select cv-target">
          <option value="mp3">MP3</option>
          <option value="wav">WAV</option>
          <option value="flac">FLAC</option>
          <option value="ogg">OGG</option>
          <option value="m4a">M4A (AAC)</option>
          <option value="aac">AAC</option>
          <option value="opus">OPUS</option>
          <option value="aiff">AIFF</option>
          <option value="alac">ALAC (M4A)</option>
          <option value="ac3">AC3</option>
          <option value="weba">WebM audio</option>
        </select>
        ${moreOptionsButton('audio-more', 'audio-options')}
      </div>

      <div id="audio-options" class="cv-opts media-settings" hidden>
        <div class="cv-opts__grid">
          <div class="fw-field" id="audio-bitrate-field">
            <label class="fw-field__label" for="audio-bitrate">Bitrate</label>
            <select id="audio-bitrate" class="fw-select">
              <option value="64">64 kbps</option>
              <option value="96">96 kbps</option>
              <option value="128" selected>128 kbps</option>
              <option value="192">192 kbps</option>
              <option value="256">256 kbps</option>
              <option value="320">320 kbps</option>
            </select>
            <span class="fw-field__hint hidden" id="audio-bitrate-hint">Not used for lossless formats.</span>
          </div>
          <div class="fw-field">
            <label class="fw-field__label" for="audio-samplerate">Sample rate</label>
            <select id="audio-samplerate" class="fw-select">
              <option value="">Original</option>
              <option value="22050">22050 Hz</option>
              <option value="44100" selected>44100 Hz</option>
              <option value="48000">48000 Hz</option>
              <option value="96000">96000 Hz</option>
            </select>
          </div>
          <div class="fw-field">
            <label class="fw-field__label" for="audio-channels">Channels</label>
            <select id="audio-channels" class="fw-select">
              <option value="">Original</option>
              <option value="1">Mono</option>
              <option value="2" selected>Stereo</option>
            </select>
          </div>
          <div class="cv-opts__group">
            <label class="fw-toggle"><input type="checkbox" id="audio-normalize"><span>Normalize volume</span></label>
          </div>
        </div>
      </div>

      <div id="audio-dropzone-area" class="cv-intake-host"></div>

      <div id="audio-workbench" class="media-workbench cv-media hidden">
        <div class="fw-items cv-items">
          <div class="fw-item media-filebar cv-item">
            <div class="fw-item__thumb fw-item__thumb--icon">${kitIcon('music', { size: 20 })}</div>
            <div class="fw-item__main file-item-info">
              <div class="fw-item__name file-item-name" id="audio-file-name"></div>
              <div class="fw-item__meta file-item-meta" id="audio-file-info"></div>
            </div>
            <div class="fw-item__actions">
              <button type="button" class="fw-iconbtn" id="audio-clear-file" aria-label="Remove file" data-tip="Remove file">${kitIcon('x')}</button>
            </div>
          </div>
        </div>
        ${progressRow({ id: 'audio-load-progress', fillId: 'audio-load-progress-fill', textId: 'audio-load-progress-text', label: 'Loading audio…', className: 'media-load-progress fw-progress--thin' })}

        <div class="cv-trim cv-trim--audio">
          <div class="media-player-panel media-audio-panel">
            <audio id="audio-preview" class="media-preview-audio" controls preload="metadata"></audio>
            <p class="media-player-error hidden" id="audio-preview-error">Preview is not supported by this browser. Conversion can still run.</p>
          </div>
          <div class="media-trim-panel cv-trim__main">
            <div class="media-trim-toolbar cv-trim__top">
              <button type="button" class="fw-btn fw-btn--sm media-play-btn" id="audio-play-selection">${kitIcon('play')} Play selection</button>
              <span class="media-timecode fw-mono" id="audio-timecode">0:00.0 - 0:00.0</span>
            </div>
            <div class="media-timeline media-audio-timeline" id="audio-timeline" role="group" aria-label="Trim audio">
              <canvas id="audio-waveform" class="media-waveform"></canvas>
              <div class="media-shade media-shade-left"></div>
              <div class="media-shade media-shade-right"></div>
              <div class="media-selection"></div>
              <div class="media-playhead"></div>
              <button type="button" class="media-handle media-handle-start" id="audio-handle-start" data-handle="start" role="slider" aria-label="Trim start"></button>
              <button type="button" class="media-handle media-handle-end" id="audio-handle-end" data-handle="end" role="slider" aria-label="Trim end"></button>
            </div>
            <p class="cv-trim__hint fw-faint">Drag the handles or use ← → (Shift = 1 s) to trim.</p>
          </div>
        </div>

        <div class="cv-run">
          <div class="cv-run__sum">
            <span class="cv-run__line" id="audio-run-sum"></span>
            <span class="cv-run__sub ffmpeg-cache-warning hidden" id="audio-ffmpeg-warning">${kitIcon('info', { size: 14 })}<span>Needs a one-time download of the FFmpeg engine (~30 MB), cached in this browser.</span></span>
          </div>
          <div class="cv-run__actions">
            <button type="button" class="fw-btn hidden" id="audio-cancel-btn">Cancel</button>
            <button type="button" class="fw-btn fw-btn--primary" id="audio-convert-btn">Convert audio</button>
          </div>
          ${progressRow({ id: 'audio-progress', fillId: 'audio-progress-fill', textId: 'audio-progress-text', label: 'Processing…' })}
        </div>
      </div>
    </div>
  `;

  const audioAccept = mediaAcceptForIntent('audio');
  createIntake(container.querySelector('#audio-dropzone-area'), {
    accept: audioAccept.accept,
    acceptLabel: audioAccept.label,
    multiple: true,
    title: audioAccept === AUDIO_ACCEPT_ALL ? 'Choose audio files' : `Choose ${audioAccept.label} files`,
    iconName: 'music',
    onFiles: (files) => setMediaFiles('audio', files, container)
  });

  setupMediaPreview('audio', container);
  syncFFmpegWarnings();
  const audioOptions = bindMoreOptions(container.querySelector('#audio-more'), container.querySelector('#audio-options'), () => audioOptionsSummary(container));
  const syncAudioFormat = () => {
    const definition = AUDIO_OUTPUTS[container.querySelector('#audio-format').value] || AUDIO_OUTPUTS.mp3;
    const lossless = definition.bitrate === false;
    container.querySelector('#audio-bitrate').disabled = lossless;
    container.querySelector('#audio-bitrate-hint').classList.toggle('hidden', !lossless);
    audioOptions.refresh();
    updateMediaRunSummary('audio', container);
  };
  container.querySelector('#audio-options').addEventListener('change', syncAudioFormat);
  container.querySelector('#audio-format').addEventListener('change', syncAudioFormat);
  syncAudioFormat();
  // G1: keep the waveform bitmap while the timeline resizes, redraw once at the settled size (and on theme change).
  const waveform = container.querySelector('#audio-waveform');
  const redrawWaveform = () => {
    if (mediaStates.audio.waveformBuffer) drawAudioBufferToCanvas(mediaStates.audio.waveformBuffer, waveform);
  };
  stableResize(waveform, { observe: container.querySelector('#audio-timeline'), fit: 'fill', onSettle: redrawWaveform });
  window.addEventListener('fw-theme-change', redrawWaveform);
  container.querySelector('#audio-clear-file').addEventListener('click', () => resetMediaFile('audio', container));
  container.querySelector('#audio-cancel-btn').addEventListener('click', () => cancelMediaConversion('audio'));

  container.querySelector('#audio-convert-btn').addEventListener('click', async () => {
    const state = mediaStates.audio;
    const file = state.file;
    if (!file) { showToast('Load an audio file first', 'error'); return; }
    const files = state.files.length ? [...state.files] : [file];

    const format = container.querySelector('#audio-format').value;
    const outputDef = AUDIO_OUTPUTS[format] || AUDIO_OUTPUTS.mp3;
    const bitrate = container.querySelector('#audio-bitrate').value;
    const samplerate = container.querySelector('#audio-samplerate').value;
    const channels = container.querySelector('#audio-channels').value;
    const normalize = container.querySelector('#audio-normalize').checked;

    const progressDiv = container.querySelector('#audio-progress');
    const progressFill = container.querySelector('#audio-progress-fill');
    const progressText = container.querySelector('#audio-progress-text');
    const convertBtn = container.querySelector('#audio-convert-btn');
    const cancelBtn = container.querySelector('#audio-cancel-btn');
    const updateProgress = createTimedProgress(progressFill, progressText);

    progressDiv.classList.remove('hidden');
    progressFill.style.width = '0%';
    convertBtn.disabled = true;
    cancelBtn.classList.remove('hidden');
    updateProgress(0.01, 'Preparing audio conversion');

    try {
      const results = await ffmpegSession.run('audio', updateProgress, async (runtime, job) => {
        const { ffmpeg, fetchFile } = runtime;
        const converted = [];
        const usedNames = new Set();
        let batchIndex = 0;
        const onProgress = ({ progress }) => {
          const local = Math.min(Math.max(Number(progress) || 0, 0), 1);
          const overall = (batchIndex + local) / files.length;
          updateProgress(0.9 + overall * 0.08, `Converting audio ${Math.round(overall * 100)}%`);
        };
        ffmpeg.on('progress', onProgress);
        try {
          for (batchIndex = 0; batchIndex < files.length; batchIndex++) {
            job.throwIfCancelled();
            const currentFile = files[batchIndex];
            const inputName = virtualInputName(currentFile, batchIndex);
            const virtualOutput = `output-${batchIndex}.${outputDef.ext}`;
            const downloadName = uniqueFileName(outputNameFor(currentFile, outputDef), usedNames);
            updateProgress(0.89 + (batchIndex / files.length) * 0.01, `Writing ${currentFile.name}`);
            try {
              await ffmpeg.writeFile(inputName, await fetchFile(currentFile));
              const args = [];
              appendTrimmedInput(args, inputName, state);
              appendAudioOutputArgs(args, format, { bitrate, samplerate, channels });
              if (normalize) args.push('-af', 'loudnorm');
              args.push('-y', virtualOutput);
              const exitCode = await ffmpeg.exec(args);
              if (exitCode) throw new Error(`FFmpeg exited with code ${exitCode}`);
              job.throwIfCancelled();
              const data = await ffmpeg.readFile(virtualOutput);
              converted.push({ name: downloadName, blob: new Blob([data], { type: outputDef.mime || 'application/octet-stream' }) });
            } finally {
              await removeVirtualFile(ffmpeg, inputName);
              await removeVirtualFile(ffmpeg, virtualOutput);
            }
          }
        } finally {
          if (typeof ffmpeg.off === 'function') ffmpeg.off('progress', onProgress);
        }
        return converted;
      });

      updateProgress(0.99, files.length > 1 ? 'Creating batch download' : 'Preparing download');
      await downloadMediaResults('audio', results);
      updateProgress(1, 'Audio ready');
      progressDiv.classList.add('hidden');
      const totalSize = results.reduce((sum, result) => sum + result.blob.size, 0);
      showToast(`${files.length} ${files.length === 1 ? 'file' : 'files'} converted (${formatFileSize(totalSize)})`, 'success');
    } catch (e) {
      progressDiv.classList.add('hidden');
      if (!isCancellation(e)) showToast('Audio conversion failed: ' + errorMessage(e), 'error');
    } finally {
      convertBtn.disabled = false;
      cancelBtn.classList.add('hidden');
    }
  });
}


// ═══════════════════════════════════════════════════════════════════
// INIT
// ═══════════════════════════════════════════════════════════════════

export function init(options = {}) {
  setActiveConversionIntent(options.intent);
  const only = new Set(Array.isArray(options.only) ? options.only : []);
  const shouldInit = (id) => only.size === 0 || only.has(id);

  if (shouldInit('image')) initImageTab();
  if (shouldInit('video')) initVideoTab();
  if (shouldInit('audio')) initAudioTab();
  if (shouldInit('data')) initDataConverterTab();
  if (shouldInit('table-convert')) initTableConverterTab();
  if (shouldInit('documents')) initDocumentsConverterTab();

  applyConversionIntent();
}
