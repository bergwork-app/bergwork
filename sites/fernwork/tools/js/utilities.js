/**
 * Fernwork — Utilities
 *
 * Four small-but-useful tools bundled into one page:
 *   - QR Code Generator & Scanner (qrcode + jsQR, both MIT)
 *   - URL Cleaner (tracking-parameter removal and URL inspection)
 *   - Timestamp Converter (Unix ↔ ISO 8601 ↔ locale ↔ relative)
 *   - Color Picker (Hex ↔ RGB ↔ HSL ↔ OKLCH with a visual picker)
 *
 * All processing happens client-side. QR dependencies are vendored so the
 * page remains useful without sending input to a third party.
 */

import { copyToClipboard, downloadBlob, loadImage, readFileAsDataURL, debounce } from '../../assets/utils.js';
import { showToast } from '../../assets/toast.js';
import { registerShortcuts } from '../../assets/kit/shell.js';
import { showProgress } from '../../assets/kit/progress.js';
import { btn, copyFrom, enhanceTool, iconBtn, moreOptions, revealResult } from './quick-ui.js';
import {
  cleanTrackingUrl,
  buildQrPayload,
  colorContrastRatio,
  dayOfYearFromParts,
  formatZonedDateTime,
  formatHexColor,
  isoWeekFromParts,
  parseHexColor,
  zonedDateParts,
  zonedDateTimeCandidates,
} from './utilities-core.js';

// ═══════════════════════════════════════════════════════════════════
// QR CODE — Generator & Scanner
// ═══════════════════════════════════════════════════════════════════

let _qrLib = null;
async function ensureQrLib() {
  if (_qrLib) return _qrLib;
  const mod = await import('../vendor/qrcode/1.5.3/qrcode.bundle.mjs');
  _qrLib = mod.default || mod;
  return _qrLib;
}

let _jsqrLib = null;
async function ensureJsQR() {
  if (_jsqrLib) return _jsqrLib;
  const mod = await import('../vendor/jsqr/1.4.0/jsqr.bundle.mjs');
  _jsqrLib = mod.default || mod;
  return _jsqrLib;
}

function initQrGeneratorTab() {
  const c = document.getElementById('tab-qr-generate');
  if (!c) return;
  const qrMore = moreOptions('qr-more', `
              <div class="fw-slider" style="flex:1 1 260px;"><label class="fw-slider__label" for="qr-size">Size</label><span class="fw-slider__value" id="qr-size-label">320 × 320 px</span>
                <input type="range" id="qr-size" min="128" max="1024" step="32" value="320"></div>
              <div class="fw-field">
                <label class="fw-field__label" for="qr-ec">Error correction</label>
                <select id="qr-ec" class="fw-select">
                  <option value="L">L — Low (7%)</option>
                  <option value="M" selected>M — Medium (15%)</option>
                  <option value="Q">Q — Quartile (25%)</option>
                  <option value="H">H — High (30%)</option>
                </select>
              </div>
              <label class="qt-color-input"><input type="color" id="qr-dark" value="#000000"> Foreground</label>
              <label class="qt-color-input"><input type="color" id="qr-light" value="#ffffff"> Background</label>`);
  c.innerHTML = `
    <div class="qt">
      <div class="qt-qr">
        <div class="qt-card qt-form">
          <div class="fw-field">
            <label class="fw-field__label" for="qr-type">Content type</label>
            <select id="qr-type" class="fw-select">
              <option value="raw">Text</option>
              <option value="url">URL</option>
              <option value="wifi">Wi-Fi</option>
              <option value="vcard">vCard contact</option>
              <option value="email">Email</option>
              <option value="sms">SMS</option>
              <option value="event">Calendar event</option>
            </select>
          </div>
          <div id="qr-raw-wrap" class="fw-field">
            <label class="fw-field__label" for="qr-input">Text</label>
            <textarea id="qr-input" name="text" data-qr-field rows="4" class="fw-textarea fw-textarea--mono" placeholder="Text to encode">https://example.com</textarea>
          </div>
          <div id="qr-structured-fields" class="qt-form">
            <div data-qr-panel="url" hidden class="qt-form">
              <div class="fw-field"><label class="fw-field__label" for="qr-url">URL</label><input id="qr-url" name="url" data-qr-field class="fw-input" type="url" placeholder="https://example.com"></div>
            </div>
            <div data-qr-panel="wifi" hidden class="qt-form">
              <div class="qt-form-grid">
                <div class="fw-field"><label class="fw-field__label" for="qr-wifi-ssid">Network name</label><input id="qr-wifi-ssid" name="ssid" data-qr-field class="fw-input"></div>
                <div class="fw-field"><label class="fw-field__label" for="qr-wifi-security">Security</label><select id="qr-wifi-security" name="security" data-qr-field class="fw-select"><option value="WPA">WPA/WPA2/WPA3</option><option value="WEP">WEP</option><option value="nopass">None</option></select></div>
                <div class="fw-field"><label class="fw-field__label" for="qr-wifi-password">Password</label><input id="qr-wifi-password" name="password" data-qr-field class="fw-input" type="password"><span class="fw-field__hint">Anyone who scans the code can read the password; the encoded payload shows it in plain text.</span></div>
                <label class="fw-toggle" style="align-self:center;"><input name="hidden" data-qr-field type="checkbox"> Hidden network</label>
              </div>
            </div>
            <div data-qr-panel="vcard" hidden class="qt-form">
              <div class="qt-form-grid">
                <label class="fw-field"><span class="fw-field__label">First name</span><input name="given" data-qr-field class="fw-input"></label>
                <label class="fw-field"><span class="fw-field__label">Last name</span><input name="family" data-qr-field class="fw-input"></label>
                <label class="fw-field"><span class="fw-field__label">Organization</span><input name="organization" data-qr-field class="fw-input"></label>
                <label class="fw-field"><span class="fw-field__label">Phone</span><input name="phone" data-qr-field class="fw-input" type="tel"></label>
                <label class="fw-field"><span class="fw-field__label">Email</span><input name="email" data-qr-field class="fw-input" type="email"></label>
                <label class="fw-field"><span class="fw-field__label">Website</span><input name="url" data-qr-field class="fw-input" type="url"></label>
              </div>
            </div>
            <div data-qr-panel="email" hidden class="qt-form">
              <label class="fw-field"><span class="fw-field__label">To</span><input name="email" data-qr-field class="fw-input" type="email"></label>
              <label class="fw-field"><span class="fw-field__label">Subject</span><input name="subject" data-qr-field class="fw-input"></label>
              <label class="fw-field"><span class="fw-field__label">Message</span><textarea name="body" data-qr-field class="fw-textarea" rows="3"></textarea></label>
            </div>
            <div data-qr-panel="sms" hidden class="qt-form">
              <label class="fw-field"><span class="fw-field__label">Phone number</span><input name="phone" data-qr-field class="fw-input" type="tel"></label>
              <label class="fw-field"><span class="fw-field__label">Message</span><textarea name="message" data-qr-field class="fw-textarea" rows="3"></textarea></label>
            </div>
            <div data-qr-panel="event" hidden class="qt-form">
              <label class="fw-field"><span class="fw-field__label">Title</span><input name="title" data-qr-field class="fw-input"></label>
              <div class="qt-form-grid">
                <label class="fw-field"><span class="fw-field__label">Start</span><input name="start" data-qr-field class="fw-input" type="datetime-local" step="1"></label>
                <label class="fw-field"><span class="fw-field__label">End</span><input name="end" data-qr-field class="fw-input" type="datetime-local" step="1"></label>
              </div>
              <label class="fw-field"><span class="fw-field__label">Location</span><input name="location" data-qr-field class="fw-input"></label>
              <label class="fw-field"><span class="fw-field__label">Description</span><textarea name="description" data-qr-field class="fw-textarea" rows="2"></textarea></label>
            </div>
            <div id="qr-payload-wrap" class="fw-field" hidden>
              <label class="fw-field__label" for="qr-payload-preview">Encoded payload</label>
              <textarea id="qr-payload-preview" class="fw-textarea fw-textarea--mono" rows="4" readonly></textarea>
            </div>
          </div>
          <div>${qrMore.button}</div>
          ${qrMore.panel}
        </div>
        <div class="qt-qr__side">
          <div class="qt-card">
            <div class="qt-preview"><canvas id="qr-canvas" aria-label="QR code preview" role="img"></canvas></div>
            <p id="qr-status" class="qt-status" role="status" aria-live="polite"></p>
            <div class="qt-qr__actions">
              ${btn({ id: 'qr-png', icon: 'download', label: 'Download .png', cls: 'fw-btn--primary', attrs: 'disabled' })}
              ${btn({ id: 'qr-svg', icon: 'download', label: 'Download .svg', attrs: 'disabled' })}
              ${btn({ id: 'qr-copy', icon: 'copy', label: 'Copy PNG', attrs: 'disabled' })}
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
  enhanceTool(c);
  const syncSizeRange = () => {
    const range = c.querySelector('#qr-size');
    range.style.setProperty('--p', `${((Number(range.value) - 128) / (1024 - 128)) * 100}%`);
  };
  c.querySelector('#qr-size').addEventListener('input', syncSizeRange);
  syncSizeRange();

  const input = c.querySelector('#qr-input');
  const type = c.querySelector('#qr-type');
  const rawWrap = c.querySelector('#qr-raw-wrap');
  const payloadWrap = c.querySelector('#qr-payload-wrap');
  const payloadPreview = c.querySelector('#qr-payload-preview');
  const structuredPanels = [...c.querySelectorAll('[data-qr-panel]')];
  const size = c.querySelector('#qr-size');
  const sizeLabel = c.querySelector('#qr-size-label');
  const ec = c.querySelector('#qr-ec');
  const dark = c.querySelector('#qr-dark');
  const light = c.querySelector('#qr-light');
  const canvas = c.querySelector('#qr-canvas');
  const status = c.querySelector('#qr-status');
  const actionButtons = ['#qr-png', '#qr-svg', '#qr-copy'].map((selector) => c.querySelector(selector));
  let renderSequence = 0;

  function payloadValues() {
    const panel = c.querySelector(`[data-qr-panel="${type.value}"]`);
    const fields = panel ? [...panel.querySelectorAll('[data-qr-field]')] : [input];
    return Object.fromEntries(fields.map((field) => [field.name, field.type === 'checkbox' ? field.checked : field.value]));
  }

  function currentPayload() {
    const payload = buildQrPayload(type.value, type.value === 'raw' ? { text: input.value } : payloadValues());
    if (type.value !== 'raw') payloadPreview.value = payload;
    return payload;
  }

  function showPayloadType() {
    rawWrap.hidden = type.value !== 'raw';
    payloadWrap.hidden = type.value === 'raw';
    structuredPanels.forEach((panel) => { panel.hidden = panel.dataset.qrPanel !== type.value; });
    renderQr();
  }

  function clearQr(message = '', isError = false) {
    canvas.width = canvas.height = 1;
    canvas.getContext('2d').clearRect(0, 0, 1, 1);
    status.textContent = message;
    status.style.color = isError ? 'var(--danger)' : '';
    actionButtons.forEach((button) => { button.disabled = true; });
  }

  async function renderQr() {
    const sequence = ++renderSequence;
    let text;
    try {
      text = currentPayload();
    } catch (err) {
      clearQr(err.message, true);
      return;
    }
    const QR = await ensureQrLib();
    if (sequence !== renderSequence) return;
    const px = parseInt(size.value, 10);
    sizeLabel.textContent = `${px} × ${px} px`;
    if (!text) {
      clearQr('Enter text or a URL to generate a QR code.');
      return;
    }
    try {
      const rendered = document.createElement('canvas');
      await QR.toCanvas(rendered, text, {
        width: px,
        errorCorrectionLevel: ec.value,
        margin: 4,
        color: { dark: dark.value, light: light.value }
      });
      if (sequence !== renderSequence) return;
      if (rendered.width > px || rendered.height > px) {
        throw new Error(`Selected size is too small; use at least ${rendered.width} px for this content.`);
      }
      canvas.width = canvas.height = px;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = light.value;
      ctx.fillRect(0, 0, px, px);
      ctx.drawImage(rendered, Math.floor((px - rendered.width) / 2), Math.floor((px - rendered.height) / 2));
      const bytes = new TextEncoder().encode(text).length;
      const contrast = colorContrastRatio(dark.value, light.value);
      const warning = contrast < 4.5 ? ' · Warning: low color contrast' : '';
      status.textContent = `Ready · ${bytes} bytes · ${px} × ${px} px · EC ${ec.value} · 4-module quiet zone${warning}`;
      status.style.color = contrast < 4.5 ? 'var(--danger)' : '';
      actionButtons.forEach((button) => { button.disabled = false; });
    } catch (err) {
      if (sequence !== renderSequence) return;
      clearQr(`Cannot generate QR code: ${err.message}`, true);
    }
  }
  const rerender = debounce(renderQr, 80);
  const queueRender = () => {
    renderSequence += 1;
    clearQr('Updating QR code…');
    rerender();
  };
  [size, ec, dark, light, ...c.querySelectorAll('[data-qr-field]')].forEach((el) => el.addEventListener('input', queueRender));
  c.querySelectorAll('select[data-qr-field], input[type="checkbox"][data-qr-field]').forEach((el) => el.addEventListener('change', queueRender));
  type.addEventListener('change', showPayloadType);
  renderQr();

  c.querySelector('#qr-png').addEventListener('click', () => {
    canvas.toBlob((b) => downloadBlob(b, 'qrcode.png'), 'image/png');
  });
  c.querySelector('#qr-svg').addEventListener('click', async () => {
    try {
      const QR = await ensureQrLib();
      const svg = await QR.toString(currentPayload(), {
        type: 'svg',
        width: parseInt(size.value, 10),
        errorCorrectionLevel: ec.value,
        color: { dark: dark.value, light: light.value },
        margin: 4
      });
      downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), 'qrcode.svg');
    } catch (err) { clearQr(`Cannot generate QR code: ${err.message}`, true); }
  });
  c.querySelector('#qr-copy').addEventListener('click', async () => {
    try {
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      showToast('Copied PNG to clipboard', 'success');
    } catch (err) { showToast('Clipboard not available — use Download instead.', 'info'); }
  });
}

function initQrReaderTab() {
  const c = document.getElementById('tab-qr-scan');
  if (!c) return;
  c.innerHTML = `
    <div class="qt">
      <div class="qt-grid2">
        <div class="qt-stack">
          <div class="qt-bar">
            ${btn({ id: 'qr-scan-file', icon: 'image', label: 'Open image…', cls: 'fw-btn--primary' })}
            ${btn({ id: 'qr-scan-camera', icon: 'scan', label: 'Scan with camera' })}
            ${btn({ id: 'qr-scan-stop', icon: 'square', label: 'Stop camera', cls: 'fw-btn--ghost', attrs: 'disabled hidden' })}
          </div>
          <input type="file" id="qr-scan-input" accept="image/*" class="hidden">
          <div class="qt-scan" id="qr-scan-area">
            <canvas id="qr-scan-canvas"></canvas>
            <div class="qt-scan__hint"><span class="fw-pointer-copy">Open or drop an image with a QR code, or scan with the camera.</span><span class="fw-touch-copy">Open a photo with a QR code or scan with the camera.</span></div>
          </div>
        </div>
        <section class="qt-pane">
          <div class="qt-pane__head">
            <label class="qt-pane__title" for="qr-scan-output">Decoded content</label>
            <span class="qt-pane__actions">
              ${btn({ id: 'qr-scan-open', icon: 'external-link', label: 'Open URL', cls: 'fw-btn--ghost fw-btn--sm', attrs: 'disabled' })}
              ${btn({ id: 'qr-scan-copy', icon: 'copy', label: 'Copy', cls: 'fw-btn--sm', attrs: 'disabled' })}
            </span>
          </div>
          <textarea id="qr-scan-output" rows="12" class="qt-field code-area" readonly placeholder="(nothing scanned yet)"></textarea>
        </section>
      </div>
    </div>
  `;
  enhanceTool(c);

  const scanCanvas = c.querySelector('#qr-scan-canvas');
  const scanArea = c.querySelector('#qr-scan-area');
  const scanOut = c.querySelector('#qr-scan-output');
  const scanOpen = c.querySelector('#qr-scan-open');
  const scanFileInput = c.querySelector('#qr-scan-input');
  const scanStop = c.querySelector('#qr-scan-stop');
  const scanCopy = c.querySelector('#qr-scan-copy');
  let videoEl = null, videoStream = null, scanRaf = null;
  let scanSequence = 0;

  function clearScanResult() {
    scanOut.value = '';
    scanCopy.disabled = true;
    scanOpen.disabled = true;
  }

  function scannedWebUrl(value) {
    try {
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) ? url : null;
    } catch {
      return null;
    }
  }

  async function decodeFromCanvasSource(img, sequence) {
    const jsQR = await ensureJsQR();
    if (sequence !== scanSequence) return;
    const maxW = 1200;
    const scale = img.width > maxW ? maxW / img.width : 1;
    const w = Math.max(32, Math.round(img.width * scale));
    const h = Math.max(32, Math.round(img.height * scale));
    scanCanvas.width = w; scanCanvas.height = h;
    scanArea.classList.add('has-content');
    const ctx = scanCanvas.getContext('2d');
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h);
    const res = jsQR(data.data, w, h, { inversionAttempts: 'attemptBoth' });
    if (res) showScanResult(res.data, res.location, ctx);
    else showToast('No QR code found in image', 'info');
  }

  function showScanResult(text, loc, ctx) {
    scanOut.value = text;
    scanCopy.disabled = false;
    scanOpen.disabled = !scannedWebUrl(text);
    if (ctx && loc) {
      ctx.strokeStyle = '#EA580C';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(loc.topLeftCorner.x, loc.topLeftCorner.y);
      ctx.lineTo(loc.topRightCorner.x, loc.topRightCorner.y);
      ctx.lineTo(loc.bottomRightCorner.x, loc.bottomRightCorner.y);
      ctx.lineTo(loc.bottomLeftCorner.x, loc.bottomLeftCorner.y);
      ctx.closePath();
      ctx.stroke();
    }
  }

  c.querySelector('#qr-scan-file').addEventListener('click', () => scanFileInput.click());
  // Fernwork One: an image can also be dropped onto the scan area (same path as the picker).
  scanArea.addEventListener('dragover', (event) => { event.preventDefault(); scanArea.classList.add('drag-over'); });
  scanArea.addEventListener('dragleave', () => scanArea.classList.remove('drag-over'));
  scanArea.addEventListener('drop', (event) => {
    event.preventDefault();
    scanArea.classList.remove('drag-over');
    const file = [...(event.dataTransfer?.files || [])].find((item) => item.type.startsWith('image/'));
    if (file) scanImageFile(file);
  });
  scanFileInput.addEventListener('change', async () => {
    const f = scanFileInput.files?.[0]; if (!f) return;
    await scanImageFile(f);
  });
  async function scanImageFile(f) {
    const sequence = ++scanSequence;
    clearScanResult();
    stopCamera();
    scanArea.classList.add('has-content');   // the area (and its progress) shows from now on, also on phones
    // G3: reading the image and loading the scanner library can take a moment — show it after 150 ms.
    const progress = showProgress(scanArea, { label: 'Reading QR code…' });
    try {
      const url = await readFileAsDataURL(f);
      if (sequence !== scanSequence) return;
      const img = await loadImage(url);
      if (sequence !== scanSequence) return;
      await decodeFromCanvasSource(img, sequence);
    } catch (err) {
      if (sequence === scanSequence) scanArea.classList.remove('has-content');
      if (sequence === scanSequence) showToast(`Could not read a QR code from ${f.name}. ${err.message || 'This file is not an image the browser can open.'}`, 'error');
    } finally {
      progress.done();
    }
  }

  c.querySelector('#qr-scan-camera').addEventListener('click', async () => {
    if (!navigator.mediaDevices?.getUserMedia) { showToast('Camera not available in this browser', 'error'); return; }
    const sequence = ++scanSequence;
    clearScanResult();
    stopCamera();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      // The permission prompt may resolve after the user left the reader: never start out of sight.
      if (sequence !== scanSequence || location.hash !== '#qr-scan' || document.visibilityState !== 'visible') {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      videoStream = stream;
      if (!videoEl) { videoEl = document.createElement('video'); videoEl.autoplay = true; videoEl.muted = true; videoEl.playsInline = true; scanArea.prepend(videoEl); }
      scanArea.classList.add('has-content');
      videoEl.srcObject = videoStream;
      await videoEl.play();
      if (sequence !== scanSequence) return;
      scanStop.disabled = false;
      scanStop.hidden = false;
      startCameraLoop(sequence);
    } catch (err) {
      if (sequence === scanSequence) showToast(`Camera denied: ${err.message}`, 'error');
    }
  });

  async function startCameraLoop(sequence) {
    const jsQR = await ensureJsQR();
    if (sequence !== scanSequence) return;
    const ctx = scanCanvas.getContext('2d');
    const tick = () => {
      if (!videoEl || videoEl.readyState !== videoEl.HAVE_ENOUGH_DATA) { scanRaf = requestAnimationFrame(tick); return; }
      scanCanvas.width = videoEl.videoWidth;
      scanCanvas.height = videoEl.videoHeight;
      ctx.drawImage(videoEl, 0, 0);
      const img = ctx.getImageData(0, 0, scanCanvas.width, scanCanvas.height);
      const res = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
      if (res) {
        showScanResult(res.data, res.location, ctx);
        stopCamera();
        return;
      }
      scanRaf = requestAnimationFrame(tick);
    };
    tick();
  }

  function stopCamera() {
    if (scanRaf) { cancelAnimationFrame(scanRaf); scanRaf = null; }
    if (videoStream) { videoStream.getTracks().forEach((t) => t.stop()); videoStream = null; }
    if (videoEl) { videoEl.remove(); videoEl = null; }
    scanStop.disabled = true;
    scanStop.hidden = true;   // only offered while the camera runs (a disabled "Stop" read as a broken control)
  }
  // Privacy: the camera must never keep running out of sight. Leaving the QR Code Reader (another sub-tool,
  // back/forward), hiding the tab or leaving the page stops the stream and the scan loop.
  const stopWhenHidden = () => {
    if (!videoStream && !scanRaf) return;
    if (location.hash === '#qr-scan' && document.visibilityState === 'visible') return;
    scanSequence += 1;
    stopCamera();
  };
  window.addEventListener('hashchange', stopWhenHidden);
  document.addEventListener('visibilitychange', stopWhenHidden);
  window.addEventListener('pagehide', () => { scanSequence += 1; stopCamera(); });

  scanStop.addEventListener('click', () => {
    scanSequence += 1;
    stopCamera();
  });

  copyFrom(scanCopy, () => scanOut.value);
  scanOpen.addEventListener('click', () => {
    const url = scannedWebUrl(scanOut.value);
    if (url) window.open(url.href, '_blank', 'noopener');
  });
}


// ═══════════════════════════════════════════════════════════════════
// URL CLEANER — local tracking-parameter removal and inspection
// ═══════════════════════════════════════════════════════════════════

function initUrlCleanerTab() {
  const c = document.getElementById('tab-url-cleaner');
  c.innerHTML = `
    <div class="qt qt--narrow">
      <section class="qt-pane">
        <div class="qt-pane__head">
          <label class="qt-pane__title" for="url-clean-input">URL</label>
          <span class="qt-pane__meta">One link or text with several links</span>
          <span class="qt-pane__actions">${iconBtn({ id: 'url-clean-clear', icon: 'eraser', label: 'Clear' })}</span>
        </div>
        <textarea id="url-clean-input" class="qt-field code-area" rows="4" spellcheck="false" placeholder="Paste a link, e.g. example.com/page?utm_source=…"></textarea>
      </section>
      <div class="qt-bar">
        ${btn({ id: 'url-clean-run', label: 'Clean URL', cls: 'fw-btn--primary', kbd: 'mod+enter', tip: 'Clean' })}
        <label class="fw-toggle"><input type="checkbox" id="url-clean-fragment"> Remove #fragment too</label>
      </div>
      <div id="url-clean-error" class="qt-error qt-error--ui" role="alert" hidden></div>

      <section class="qt-pane" id="url-clean-result" hidden>
        <div class="qt-pane__head">
          <label class="qt-pane__title" for="url-clean-output">Result</label>
          <span class="qt-pane__actions">
            ${btn({ id: 'url-clean-use', icon: 'arrow-up', label: 'Use as input', cls: 'fw-btn--ghost fw-btn--sm' })}
            ${btn({ id: 'url-clean-copy', icon: 'copy', label: 'Copy', more: ' cleaned URL', cls: 'fw-btn--sm' })}
          </span>
        </div>
        <textarea id="url-clean-output" class="qt-field code-area" rows="3" readonly></textarea>
        <div class="qt-pane__foot qt-stack" style="align-items:stretch;">
          <p id="url-clean-summary" class="qt-status"></p>
          <dl id="url-clean-parts" class="qt-kv"></dl>
        </div>
      </section>
    </div>
  `;
  enhanceTool(c);

  const input = c.querySelector('#url-clean-input');
  const output = c.querySelector('#url-clean-output');
  const removeFragment = c.querySelector('#url-clean-fragment');
  const result = c.querySelector('#url-clean-result');
  const error = c.querySelector('#url-clean-error');
  const summary = c.querySelector('#url-clean-summary');
  const parts = c.querySelector('#url-clean-parts');

  function renderParts(values) {
    parts.replaceChildren();
    for (const [label, value] of Object.entries(values)) {
      const term = document.createElement('dt');
      const description = document.createElement('dd');
      term.textContent = label[0].toUpperCase() + label.slice(1);
      description.textContent = value;
      parts.append(term, description);
    }
  }

  function clean({ quiet = false } = {}) {
    try {
      const cleaned = cleanTrackingUrl(input.value, { removeFragment: removeFragment.checked });
      output.value = cleaned.cleaned;
      const count = cleaned.removed.length;
      summary.textContent = count
        ? `Removed ${count} tracking ${count === 1 ? 'item' : 'items'}: ${cleaned.removed.map((item) => item.name).join(', ')}`
        : 'No trackers we know of.';
      renderParts(cleaned.parts);
      error.hidden = true;
      result.hidden = false;
      return true;
    } catch (err) {
      if (quiet) { invalidateResult(); return false; }
      error.textContent = err.message;
      error.style.color = 'var(--danger)';
      error.hidden = false;
      result.hidden = true;
    }
  }

  c.querySelector('#url-clean-run').addEventListener('click', () => { clean(); revealResult(result.hidden ? error : result); });
  copyFrom(c.querySelector('#url-clean-copy'), () => output.value);
  c.querySelector('#url-clean-use').addEventListener('click', () => { input.value = output.value; clean(); input.focus(); });
  c.querySelector('#url-clean-clear').addEventListener('click', () => {
    input.value = '';
    output.value = '';
    error.hidden = true;
    result.hidden = true;
    input.focus();
  });
  input.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') clean();
  });
  function invalidateResult() {
    output.value = '';
    summary.textContent = '';
    parts.replaceChildren();
    error.hidden = true;
    result.hidden = true;
  }
  // Pasting or editing a link cleans it right away; half-typed text just shows no result (the button reports errors).
  const cleanQuietly = () => { if (input.value.trim()) clean({ quiet: true }); else invalidateResult(); };
  input.addEventListener('input', cleanQuietly);
  removeFragment.addEventListener('change', cleanQuietly);
}


// ═══════════════════════════════════════════════════════════════════
// TIMESTAMP CONVERTER
// ═══════════════════════════════════════════════════════════════════

function calendarDateExists(year, month, day) {
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1];
}

function parseStrictIsoDateTime(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-](\d{2}):?(\d{2}))$/i.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute, second = '0', , offsetHour = '0', offsetMinute = '0'] = match;
  if (!calendarDateExists(+year, +month, +day) || +hour > 23 || +minute > 59 || +second > 59 || +offsetHour > 23 || +offsetMinute > 59) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function parseStrictRfc2822DateTime(value) {
  const match = /^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s*)?(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{4})\s+(\d{2}):(\d{2})(?::(\d{2}))?\s+(?:UT|GMT|[ECMP][SD]T|[+-](\d{2})(\d{2}))$/i.exec(value);
  if (!match) return null;
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const [, day, monthName, year, hour, minute, second = '0', offsetHour = '0', offsetMinute = '0'] = match;
  const month = months.indexOf(monthName.toLowerCase()) + 1;
  if (!calendarDateExists(+year, month, +day) || +hour > 23 || +minute > 59 || +second > 59 || +offsetHour > 23 || +offsetMinute > 59) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function initTimestampTab() {
  const c = document.getElementById('tab-timestamp');
  c.innerHTML = `
    <div class="qt qt--narrow">
      <div class="qt-now">
        <span class="qt-now__label">Right now</span>
        <span class="ts-now" id="ts-now"></span>
        <span class="qt-hint" id="ts-now-sub"></span>
      </div>
      <div class="qt-bar">
        <span class="qt-inline"><label for="ts-zone">Local time zone</label><select id="ts-zone" class="fw-select qt-select qt-w" data-w="240"></select></span>
        <span class="qt-inline" id="ts-disambiguation-wrap" hidden>
          <label for="ts-disambiguation">Repeated local time</label>
          <select id="ts-disambiguation" class="fw-select qt-select">
            <option value="earlier">Earlier occurrence</option>
            <option value="later">Later occurrence</option>
          </select>
        </span>
        <span class="qt-bar__end">
          ${btn({ id: 'ts-copy-iso', icon: 'copy', label: 'Copy ISO', cls: 'fw-btn--ghost fw-btn--sm' })}
          ${btn({ id: 'ts-copy-unix', icon: 'copy', label: 'Copy Unix (sec)', cls: 'fw-btn--ghost fw-btn--sm' })}
          ${btn({ id: 'ts-now-btn', icon: 'clock', label: 'Set to now', cls: 'fw-btn--primary' })}
        </span>
      </div>
      <div id="ts-error" role="alert" class="qt-error qt-error--ui" hidden></div>
      <div id="ts-warning" role="status" class="qt-warning" hidden></div>
      <div class="qt-tsgrid">
        <div class="qt-rows">
            <div class="ts-row"><label for="ts-unix-s">Unix (sec)</label><input id="ts-unix-s" class="fw-input" type="text" inputmode="numeric" spellcheck="false" placeholder="1716000000"></div>
            <div class="ts-row"><label for="ts-unix-ms">Unix (ms)</label><input id="ts-unix-ms" class="fw-input" type="text" inputmode="numeric" spellcheck="false" placeholder="1716000000000"></div>
            <div class="ts-row"><label for="ts-iso">ISO 8601</label><input id="ts-iso" class="fw-input" type="text" spellcheck="false" placeholder="2026-04-17T12:34:56Z"></div>
            <div class="ts-row"><label for="ts-rfc">RFC 2822</label><input id="ts-rfc" class="fw-input" type="text" spellcheck="false" placeholder="Fri, 17 Apr 2026 12:34:56 GMT"></div>
            <div class="ts-row"><label for="ts-local">Local</label><input id="ts-local" class="fw-input" type="datetime-local" step="1"></div>
        </div>
        <div class="qt-rows">
            <div class="ts-row"><label for="ts-utc">UTC text</label><input id="ts-utc" class="fw-input" type="text" readonly></div>
            <div class="ts-row"><label for="ts-doy">Day of year</label><input id="ts-doy" class="fw-input" type="text" readonly></div>
            <div class="ts-row"><label for="ts-week">Week (ISO)</label><input id="ts-week" class="fw-input" type="text" readonly></div>
            <div class="ts-row"><label for="ts-rel">Relative</label><input id="ts-rel" class="fw-input" type="text" readonly></div>
        </div>
      </div>
    </div>
  `;
  enhanceTool(c);

  const unixS = c.querySelector('#ts-unix-s');
  const unixMs = c.querySelector('#ts-unix-ms');
  const iso = c.querySelector('#ts-iso');
  const rfc = c.querySelector('#ts-rfc');
  const local = c.querySelector('#ts-local');
  const utc = c.querySelector('#ts-utc');
  const doy = c.querySelector('#ts-doy');
  const week = c.querySelector('#ts-week');
  const rel = c.querySelector('#ts-rel');
  const nowEl = c.querySelector('#ts-now');
  const nowSub = c.querySelector('#ts-now-sub');
  const zone = c.querySelector('#ts-zone');
  const disambiguation = c.querySelector('#ts-disambiguation');
  const disambiguationWrap = c.querySelector('#ts-disambiguation-wrap');
  const error = c.querySelector('#ts-error');
  const warning = c.querySelector('#ts-warning');
  const valueFields = [unixS, unixMs, iso, rfc, local, utc, doy, week, rel];

  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const zones = typeof Intl.supportedValuesOf === 'function'
    ? Intl.supportedValuesOf('timeZone')
    : ['UTC', 'Europe/Berlin', 'Europe/London', 'America/New_York', 'America/Los_Angeles', 'Asia/Tokyo'];
  const zoneNames = [...new Set(['UTC', browserZone, ...zones])];
  zone.replaceChildren(...zoneNames.map((name) => {
    const option = document.createElement('option');
    option.value = option.textContent = name;
    return option;
  }));
  zone.value = browserZone;

  function relative(date, from = new Date()) {
    // G5: the site language, never the browser locale (a German browser used to show "vor 5 Minuten").
    const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
    const diff = date.getTime() - from.getTime();
    const abs = Math.abs(diff);
    const units = [
      { u: 'year',   ms: 365.25 * 86400000 },
      { u: 'month',  ms: 30.44  * 86400000 },
      { u: 'week',   ms: 7      * 86400000 },
      { u: 'day',    ms: 86400000 },
      { u: 'hour',   ms: 3600000 },
      { u: 'minute', ms: 60000 },
      { u: 'second', ms: 1000 }
    ];
    for (const { u, ms } of units) {
      if (abs >= ms || u === 'second') {
        return rtf.format(Math.round(diff / ms), u);
      }
    }
  }

  let muted = false;
  let lastDate = null;
  function resetMessages() {
    error.hidden = true;
    warning.hidden = true;
    valueFields.forEach((field) => field.removeAttribute('aria-invalid'));
  }
  function clearOtherFields(source) {
    valueFields.forEach((field) => { if (field !== source) field.value = ''; });
    lastDate = null;
  }
  // The message floats right under the field it is about (the other fields are empty meanwhile). Above the fields it
  // pushed the one being typed in down 40 px on the first wrong character, and back up on the next keystroke.
  const errorHome = error.parentElement;
  const errorAnchor = error.nextElementSibling;
  function placeMessage(element, source) {
    const row = source?.closest('.ts-row');
    if (row) row.append(element);
    else if (element.parentElement !== errorHome) errorHome.insertBefore(element, errorAnchor);
  }
  function showError(message, source) {
    clearOtherFields(source);
    placeMessage(error, source);
    error.textContent = message;
    error.hidden = false;
    warning.hidden = true;
    disambiguationWrap.hidden = true;
    source?.setAttribute('aria-invalid', 'true');
  }
  function updateFrom(date) {
    if (!date || isNaN(date)) return false;
    muted = true;
    resetMessages();
    lastDate = date;
    const secs = Math.floor(date.getTime() / 1000);
    const localParts = zonedDateParts(date, zone.value);
    unixS.value = secs;
    unixMs.value = date.getTime();
    iso.value = date.toISOString();
    rfc.value = date.toUTCString();
    local.value = formatZonedDateTime(date, zone.value);
    utc.value = date.toUTCString();
    doy.value = dayOfYearFromParts(localParts.year, localParts.month, localParts.day);
    week.value = isoWeekFromParts(localParts.year, localParts.month, localParts.day);
    rel.value = relative(date);
    muted = false;
    return true;
  }

  function parseNumber(source, multiplier, label) {
    if (muted) return;
    resetMessages();
    if (!source.value.trim()) { clearOtherFields(source); return; }
    const value = Number(source.value);
    if (!Number.isFinite(value)) { showError(`${label} must be a finite number.`, source); return; }
    const date = new Date(value * multiplier);
    if (!updateFrom(date)) showError(`${label} is outside the supported date range.`, source);
  }

  function parseDateText(source, label, requireZone = false) {
    if (muted) return;
    resetMessages();
    const value = source.value.trim();
    if (!value) { clearOtherFields(source); return; }
    if (requireZone && !/(?:z|[+-]\d{2}:?\d{2})$/i.test(value)) {
      showError('ISO 8601 input must include Z or an explicit UTC offset.', source);
      return;
    }
    const date = requireZone ? parseStrictIsoDateTime(value) : parseStrictRfc2822DateTime(value);
    if (!updateFrom(date)) showError(`Enter a valid ${label}.`, source);
  }

  function parseLocal() {
    if (muted) return;
    resetMessages();
    if (!local.value) { clearOtherFields(local); disambiguationWrap.hidden = true; return; }
    try {
      const candidates = zonedDateTimeCandidates(local.value, zone.value);
      if (!candidates.length) {
        showError(`This local time does not exist in ${zone.value} because the clock moves forward.`, local);
        return;
      }
      disambiguationWrap.hidden = candidates.length < 2;
      if (candidates.length > 1) {
        placeMessage(warning, local);
        warning.textContent = `This local time occurs twice in ${zone.value}. Choose the earlier or later occurrence.`;
        warning.hidden = false;
      }
      updateFrom(candidates[disambiguation.value === 'later' ? candidates.length - 1 : 0]);
      if (candidates.length > 1) warning.hidden = false;
    } catch (caught) {
      showError(caught.message, local);
    }
  }

  unixS.addEventListener('input', () => parseNumber(unixS, 1000, 'Unix seconds'));
  unixMs.addEventListener('input', () => parseNumber(unixMs, 1, 'Unix milliseconds'));
  iso.addEventListener('input', () => parseDateText(iso, 'ISO 8601 date', true));
  rfc.addEventListener('input', () => parseDateText(rfc, 'RFC 2822 date'));
  local.addEventListener('input', parseLocal);
  disambiguation.addEventListener('change', parseLocal);
  zone.addEventListener('change', () => { if (lastDate) updateFrom(lastDate); });

  c.querySelector('#ts-now-btn').addEventListener('click', () => updateFrom(new Date()));
  copyFrom(c.querySelector('#ts-copy-iso'), () => iso.value);
  copyFrom(c.querySelector('#ts-copy-unix'), () => unixS.value);

  // Live "now" display
  function tick() {
    const d = new Date();
    nowEl.textContent = d.toISOString();
    nowSub.textContent = `${formatZonedDateTime(d, zone.value).replace('T', ' ')} ${zone.value} · Unix ${Math.floor(d.getTime() / 1000)}`;
  }
  tick();
  setInterval(tick, 1000);

  updateFrom(new Date());
}


// ═══════════════════════════════════════════════════════════════════
// COLOR PICKER — Hex ↔ RGB ↔ HSL ↔ OKLCH with visual picker
// ═══════════════════════════════════════════════════════════════════

function initColorTab() {
  const c = document.getElementById('tab-color');
  c.innerHTML = `
    <div class="qt">
      <div class="qt-card">
        <div class="qt-color">
          <div class="qt-stack">
            <div class="color-preview-wrap">
              <div class="cp-area" id="cp-area" role="application" aria-label="Saturation and brightness picker" aria-describedby="cp-key-help" tabindex="0">
                <div class="cp-thumb" id="cp-thumb"></div>
              </div>
              <div class="cp-hue" id="cp-hue" role="slider" aria-label="Hue" aria-valuemin="0" aria-valuemax="360" aria-valuenow="0" tabindex="0">
                <div class="cp-hue-thumb" id="cp-hue-thumb"></div>
              </div>
              <div class="cp-swatch-row">
                <div class="cp-swatch" id="cp-swatch" role="img" aria-label="Current color preview"></div>
                <span id="col-name">—</span>
                <span class="fw-spacer"></span>
                ${btn({ id: 'cp-eyedropper', icon: 'pipette', label: 'Pick from screen', cls: 'fw-btn--sm', attrs: 'hidden' })}
              </div>
              <span id="cp-key-help" class="sr-only">Use left and right arrows for saturation, and up and down arrows for brightness.</span>
            </div>
          </div>
          <div class="qt-stack">
            <div class="qt-rows">
              <div class="color-field"><label for="col-hex">Hex</label><input id="col-hex" class="fw-input" type="text" spellcheck="false"></div>
              <div class="color-field"><label for="col-rgb">RGB</label><input id="col-rgb" class="fw-input" type="text" spellcheck="false" placeholder="rgb(21 153 184 / 80%)"></div>
              <div class="color-field"><label for="col-hsl">HSL</label><input id="col-hsl" class="fw-input" type="text" spellcheck="false" placeholder="hsl(191 79% 40% / 80%)"></div>
              <div class="color-field"><label for="col-oklch">OKLCH</label><input id="col-oklch" class="fw-input" type="text" spellcheck="false" placeholder="oklch(0.62 0.1 216 / 0.8)"></div>
              <div class="color-field"><label for="col-hsv">HSV</label><input id="col-hsv" class="fw-input" type="text" spellcheck="false" placeholder="hsv(191, 89%, 72%)"></div>
              <div class="color-field"><label for="col-css">CSS color</label><input id="col-css" class="fw-input" type="text" spellcheck="false" placeholder="steelblue"></div>
            </div>
            <div id="col-message" class="qt-status" role="alert" hidden></div>
            <div class="qt-row">
              ${btn({ id: 'col-copy-hex', icon: 'copy', label: 'Copy Hex', cls: 'fw-btn--sm' })}
              ${btn({ id: 'col-copy-rgb', icon: 'copy', label: 'Copy RGB', cls: 'fw-btn--sm' })}
              ${btn({ id: 'col-copy-hsl', icon: 'copy', label: 'Copy HSL', cls: 'fw-btn--sm' })}
              ${btn({ id: 'col-copy-oklch', icon: 'copy', label: 'Copy OKLCH', cls: 'fw-btn--sm' })}
            </div>
            <div class="qt-grid2">
              <div class="qt-stack" style="gap:var(--space-1);">
                <span class="qt-label">RGB sliders</span>
              <div class="color-slider"><span aria-hidden="true">R</span><input aria-label="Red" type="range" id="col-sR" min="0" max="255"><input aria-label="Red value" class="fw-input" type="number" id="col-nR" min="0" max="255"></div>
              <div class="color-slider"><span aria-hidden="true">G</span><input aria-label="Green" type="range" id="col-sG" min="0" max="255"><input aria-label="Green value" class="fw-input" type="number" id="col-nG" min="0" max="255"></div>
              <div class="color-slider"><span aria-hidden="true">B</span><input aria-label="Blue" type="range" id="col-sB" min="0" max="255"><input aria-label="Blue value" class="fw-input" type="number" id="col-nB" min="0" max="255"></div>
              <div class="color-slider"><span aria-hidden="true">A</span><input aria-label="Alpha" type="range" id="col-sA" min="0" max="100"><input aria-label="Alpha percent" class="fw-input" type="number" id="col-nA" min="0" max="100"></div>
              </div>
              <div class="qt-stack" style="gap:var(--space-1);">
                <span class="qt-label">HSL sliders</span>
              <div class="color-slider"><span aria-hidden="true">H</span><input aria-label="Hue" type="range" id="col-sH" min="0" max="360"><input aria-label="Hue value" class="fw-input" type="number" id="col-nH" min="0" max="360"></div>
              <div class="color-slider"><span aria-hidden="true">S</span><input aria-label="HSL saturation" type="range" id="col-sS" min="0" max="100"><input aria-label="HSL saturation percent" class="fw-input" type="number" id="col-nS" min="0" max="100"></div>
              <div class="color-slider"><span aria-hidden="true">L</span><input aria-label="Lightness" type="range" id="col-sL" min="0" max="100"><input aria-label="Lightness percent" class="fw-input" type="number" id="col-nL" min="0" max="100"></div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="qt-card">
        <div class="qt-card__head"><h3 class="qt-card__title">Palettes &amp; harmonies</h3><span class="qt-hint fw-pointer-copy">Click a swatch to use it · Shift+click or C to copy its hex</span></div>
        <div class="qt-grid2">
          <div class="qt-stack" style="gap:var(--space-2);">
            <span class="qt-label">Tints &amp; shades</span>
            <div id="col-tints" class="qt-swatches"></div>
          </div>
          <div class="qt-stack" style="gap:var(--space-2);">
            <span class="qt-label">Harmonies</span>
            <div id="col-harmonies" class="qt-harmonies"></div>
          </div>
        </div>
      </div>

      <div class="qt-card">
        <div class="qt-card__head"><h3 class="qt-card__title">Contrast</h3></div>
        <div class="qt-row">
          <label class="qt-color-input"><input id="col-contrast-fg" type="color" value="#1599b8"> Text</label>
          <label class="qt-color-input"><input id="col-contrast-bg" type="color" value="#ffffff"> Background</label>
          ${btn({ id: 'col-contrast-swap', icon: 'arrow-left-right', label: 'Swap', cls: 'fw-btn--sm' })}
        </div>
        <div id="col-contrast" class="qt-contrast"></div>
      </div>
    </div>
  `;
  enhanceTool(c);

  const cpArea = c.querySelector('#cp-area');
  const cpThumb = c.querySelector('#cp-thumb');
  const cpHue = c.querySelector('#cp-hue');
  const cpHueThumb = c.querySelector('#cp-hue-thumb');
  const cpSwatch = c.querySelector('#cp-swatch');
  const cpEyedropper = c.querySelector('#cp-eyedropper');
  const nameEl = c.querySelector('#col-name');
  const hexEl = c.querySelector('#col-hex');
  const rgbEl = c.querySelector('#col-rgb');
  const hslEl = c.querySelector('#col-hsl');
  const oklchEl = c.querySelector('#col-oklch');
  const hsvEl = c.querySelector('#col-hsv');
  const cssEl = c.querySelector('#col-css');
  const messageEl = c.querySelector('#col-message');
  const sR = c.querySelector('#col-sR'), sG = c.querySelector('#col-sG'), sB = c.querySelector('#col-sB');
  const nR = c.querySelector('#col-nR'), nG = c.querySelector('#col-nG'), nB = c.querySelector('#col-nB');
  const sA = c.querySelector('#col-sA'), nA = c.querySelector('#col-nA');
  const sH = c.querySelector('#col-sH'), sS = c.querySelector('#col-sS'), sL = c.querySelector('#col-sL');
  const nH = c.querySelector('#col-nH'), nS = c.querySelector('#col-nS'), nL = c.querySelector('#col-nL');
  const tintsEl = c.querySelector('#col-tints');
  const harmonyEl = c.querySelector('#col-harmonies');
  const contrastEl = c.querySelector('#col-contrast');
  const contrastFg = c.querySelector('#col-contrast-fg');
  const contrastBg = c.querySelector('#col-contrast-bg');

  // ─── Color math ───────────────────────────────────────────────
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  const rgbToHex = formatHexColor;
  const hexToRgb = parseHexColor;
  function rgbToHsl({ r, g, b }) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h, s, l = (max + min) / 2;
    if (max === min) { h = s = 0; }
    else {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      switch (max) {
        case r: h = (g - b) / d + (g < b ? 6 : 0); break;
        case g: h = (b - r) / d + 2; break;
        default: h = (r - g) / d + 4; break;
      }
      h /= 6;
    }
    return { h: h * 360, s: s * 100, l: l * 100 };
  }
  function hslToRgb({ h, s, l }) {
    h = ((h % 360) + 360) % 360 / 360; s = clamp(s, 0, 100) / 100; l = clamp(l, 0, 100) / 100;
    function f(n) {
      const k = (n + h * 12) % 12;
      const a = s * Math.min(l, 1 - l);
      return l - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1)));
    }
    return { r: Math.round(f(0) * 255), g: Math.round(f(8) * 255), b: Math.round(f(4) * 255) };
  }
  function rgbToHsv({ r, g, b }) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const v = max, d = max - min;
    const s = max === 0 ? 0 : d / max;
    let h;
    if (max === min) h = 0;
    else {
      switch (max) {
        case r: h = (g - b) / d + (g < b ? 6 : 0); break;
        case g: h = (b - r) / d + 2; break;
        default: h = (r - g) / d + 4; break;
      }
      h /= 6;
    }
    return { h: h * 360, s: s * 100, v: v * 100 };
  }

  // OKLCH (per Björn Ottosson). sRGB ↔ OKLab ↔ OKLCH.
  function srgbToLinear(u) { return u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4); }
  function linearToSrgb(u) { return u <= 0.0031308 ? 12.92 * u : 1.055 * Math.pow(u, 1 / 2.4) - 0.055; }
  function rgbToOklch({ r, g, b }) {
    const lr = srgbToLinear(r / 255), lg = srgbToLinear(g / 255), lb = srgbToLinear(b / 255);
    const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
    const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
    const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
    const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
    const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    const C = Math.sqrt(A * A + B * B);
    let h = Math.atan2(B, A) * 180 / Math.PI;
    if (h < 0) h += 360;
    return { l: L, c: C, h };
  }
  function oklchToRgb({ l: L, c: C, h }) {
    const a = C * Math.cos(h * Math.PI / 180);
    const b = C * Math.sin(h * Math.PI / 180);
    const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = L - 0.0894841775 * a - 1.291485548 * b;
    const l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_;
    const lr = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
    const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
    const lb = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
    const raw = {
      r: linearToSrgb(lr) * 255,
      g: linearToSrgb(lg) * 255,
      b: linearToSrgb(lb) * 255,
    };
    return {
      r: clamp(Math.round(raw.r), 0, 255),
      g: clamp(Math.round(raw.g), 0, 255),
      b: clamp(Math.round(raw.b), 0, 255),
      inGamut: Object.values(raw).every((channel) => channel >= 0 && channel <= 255),
    };
  }

  // CSS.supports rejects invalid names; canvas resolves every valid CSS color
  // (including Color 4 syntax) to display-sRGB without inheriting page color.
  const parserCanvas = document.createElement('canvas');
  parserCanvas.width = parserCanvas.height = 1;
  function parseCssColor(value, requiredPrefix = '') {
    const normalized = String(value || '').trim();
    if (!normalized || (requiredPrefix && !normalized.toLowerCase().startsWith(requiredPrefix)) || !CSS.supports('color', normalized)) return null;
    const ctx = parserCanvas.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = normalized;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, alpha] = ctx.getImageData(0, 0, 1, 1).data;
    return { r, g, b, a: alpha / 255 };
  }

  function luminance({ r, g, b }) {
    const a = [r, g, b].map((v) => {
      const n = v / 255; return n <= 0.03928 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
    });
    return a[0] * 0.2126 + a[1] * 0.7152 + a[2] * 0.0722;
  }
  function contrastRatio(a, b) {
    const alpha = Number.isFinite(a.a) ? a.a : 1;
    const foreground = alpha < 1
      ? { r: a.r * alpha + b.r * (1 - alpha), g: a.g * alpha + b.g * (1 - alpha), b: a.b * alpha + b.b * (1 - alpha) }
      : a;
    const L1 = luminance(foreground) + 0.05;
    const L2 = luminance(b) + 0.05;
    return (Math.max(L1, L2) / Math.min(L1, L2));
  }

  // ─── State + rendering ────────────────────────────────────────
  let current = { r: 21, g: 153, b: 184, a: 1 };
  let updating = false;

  function showColorMessage(message = '', tone = 'error') {
    messageEl.textContent = message;
    messageEl.style.color = tone === 'warning' ? 'var(--warning)' : 'var(--danger)';
    messageEl.hidden = !message;
  }

  function setColor(rgb, source) {
    const alpha = Number.isFinite(rgb.a) ? rgb.a : current.a;
    current = { r: clamp(Math.round(rgb.r), 0, 255), g: clamp(Math.round(rgb.g), 0, 255), b: clamp(Math.round(rgb.b), 0, 255), a: clamp(alpha, 0, 1) };
    updating = true;
    const hex = rgbToHex(current);
    if (cpSwatch) cpSwatch.style.background = hex;
    if (source !== 'cp-area' && source !== 'cp-hue') renderCustomPicker();
    nameEl.textContent = `${hex.toUpperCase()}`;
    if (source !== 'hex') hexEl.value = hex;
    const alphaText = current.a < 1 ? ` / ${(current.a * 100).toFixed(0)}%` : '';
    if (source !== 'rgb') rgbEl.value = `rgb(${current.r} ${current.g} ${current.b}${alphaText})`;
    const hsl = rgbToHsl(current);
    if (source !== 'hsl') hslEl.value = `hsl(${hsl.h.toFixed(0)} ${hsl.s.toFixed(0)}% ${hsl.l.toFixed(0)}%${alphaText})`;
    const hsv = rgbToHsv(current);
    if (source !== 'hsv') hsvEl.value = `hsv(${hsv.h.toFixed(0)}, ${hsv.s.toFixed(0)}%, ${hsv.v.toFixed(0)}%)`;
    const ok = rgbToOklch(current);
    if (source !== 'oklch') oklchEl.value = `oklch(${ok.l.toFixed(3)} ${ok.c.toFixed(3)} ${ok.h.toFixed(1)}${current.a < 1 ? ` / ${current.a.toFixed(2)}` : ''})`;
    if (source !== 'sliders-rgb') { nR.value = sR.value = current.r; nG.value = sG.value = current.g; nB.value = sB.value = current.b; }
    nA.value = sA.value = Math.round(current.a * 100);
    if (source !== 'sliders-hsl') { nH.value = sH.value = Math.round(hsl.h); nS.value = sS.value = Math.round(hsl.s); nL.value = sL.value = Math.round(hsl.l); }
    contrastFg.value = rgbToHex({ ...current, a: 1 });

    renderTints();
    renderHarmonies(hsl);
    renderContrast();
    showColorMessage();
    updating = false;
  }

  function renderTints() {
    const hsl = rgbToHsl(current);
    const cells = [];
    for (let i = 0; i < 10; i++) {
      const l = 10 + i * 9; // 10 → 91
      const c2 = rgbToHex(hslToRgb({ h: hsl.h, s: hsl.s, l }));
      cells.push(`<button type="button" aria-label="Use ${c2}" title="Use ${c2}; Shift+click to copy" data-col="${c2}" style="aspect-ratio:1/1;background:${c2};border-radius:3px;cursor:pointer;border:1px solid rgba(0,0,0,.1);padding:0;"></button>`);
    }
    tintsEl.innerHTML = cells.join('');
    bindSwatches(tintsEl, 'tint');
  }
  function renderHarmonies(hsl) {
    const angles = { Complementary: [180], 'Split-compl.': [150, 210], Analogous: [-30, 0, 30], Triadic: [120, 240], Tetradic: [90, 180, 270] };
    harmonyEl.innerHTML = Object.entries(angles).map(([name, list]) => {
      const swatches = [hsl, ...list.map((d) => ({ h: (hsl.h + d) % 360, s: hsl.s, l: hsl.l }))]
        .map((h) => rgbToHex(hslToRgb(h)));
      return `
        <div>
          <div style="font-size:var(--text-2xs);color:var(--text-secondary);margin-bottom:2px;">${name}</div>
          <div style="display:flex;gap:2px;">
            ${swatches.map((c) => `<button type="button" aria-label="Use ${c}" title="Use ${c}; Shift+click to copy" data-col="${c}" style="flex:1;aspect-ratio:1/1;background:${c};border-radius:3px;cursor:pointer;border:1px solid rgba(0,0,0,.1);padding:0;"></button>`).join('')}
          </div>
        </div>`;
    }).join('');
    bindSwatches(harmonyEl, 'harmony');
  }
  function bindSwatches(container, source) {
    container.querySelectorAll('[data-col]').forEach((element) => {
      element.addEventListener('click', (event) => {
        if (event.shiftKey) { copyToClipboard(element.dataset.col); return; }
        const rgb = hexToRgb(element.dataset.col);
        if (rgb) setColor(rgb, source);
      });
      element.addEventListener('keydown', (event) => {
        if (event.key.toLowerCase() !== 'c') return;
        event.preventDefault();
        copyToClipboard(element.dataset.col);
      });
    });
  }
  function renderContrast() {
    const pairs = [
      { label: 'Custom pair', bg: hexToRgb(contrastBg.value) },
      { label: 'On white', bg: { r: 255, g: 255, b: 255 } },
      { label: 'On black', bg: { r: 0, g: 0, b: 0 } }
    ];
    contrastEl.innerHTML = pairs.map(({ label, bg }) => {
      const ratio = contrastRatio(current, bg);
      const pass = (level) => ratio >= level ? '✓' : '✗';
      const hexFg = rgbToHex(current);
      const hexBg = rgbToHex(bg);
      return `
        <div style="border:1px solid var(--border-light);border-radius:var(--radius-sm);padding:var(--sp-3);">
          <div style="background:${hexBg};color:${hexFg};padding:var(--sp-3);border-radius:var(--radius-sm);font-size:var(--text-md);font-weight:600;">${label}</div>
          <div class="text-sm text-secondary mt-2">
            Ratio <strong>${ratio.toFixed(2)}:1</strong>  ·  AA normal ${pass(4.5)}  ·  AA large ${pass(3)}  ·  AAA normal ${pass(7)}  ·  AAA large ${pass(4.5)}
          </div>
        </div>`;
    }).join('');
  }

  // ─── Custom HSV picker ────────────────────────────────────────
  // Cross-browser, touch-first replacement for <input type="color">.
  // The Android/Samsung-Internet native picker is too constrained
  // (preset stripes only); a CSS-gradient SV square + hue strip
  // driven by pointer events behaves the same on every device.
  let cpHsv = { h: 0, s: 0, v: 100 };

  function renderCustomPicker() {
    cpHsv = rgbToHsv(current);
    const hue = cpHsv.h;
    cpArea.style.setProperty('--cp-hue', `hsl(${hue}, 100%, 50%)`);
    cpThumb.style.left = `${cpHsv.s}%`;
    cpThumb.style.top = `${100 - cpHsv.v}%`;
    cpHueThumb.style.left = `${(hue / 360) * 100}%`;
    cpHue.setAttribute('aria-valuenow', String(Math.round(hue)));
    cpArea.setAttribute('aria-valuetext', `Saturation ${Math.round(cpHsv.s)}%, brightness ${Math.round(cpHsv.v)}%`);
  }

  function hsvToRgbObj(h, s, v) {
    h = ((h % 360) + 360) % 360;
    s = clamp(s, 0, 100) / 100;
    v = clamp(v, 0, 100) / 100;
    const k = (n) => {
      const kk = (n + h / 60) % 6;
      return v - v * s * Math.max(0, Math.min(kk, 4 - kk, 1));
    };
    return { r: Math.round(k(5) * 255), g: Math.round(k(3) * 255), b: Math.round(k(1) * 255) };
  }

  function attachPointerDrag(el, onMove) {
    let pointerId = null;
    const down = (e) => {
      pointerId = e.pointerId;
      try { el.setPointerCapture(pointerId); } catch { /* ignore */ }
      onMove(e);
    };
    const move = (e) => {
      if (e.pointerId !== pointerId) return;
      onMove(e);
    };
    const up = (e) => {
      if (e.pointerId !== pointerId) return;
      try { el.releasePointerCapture(pointerId); } catch { /* ignore */ }
      pointerId = null;
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  }

  attachPointerDrag(cpArea, (e) => {
    const rect = cpArea.getBoundingClientRect();
    const x = clamp(e.clientX - rect.left, 0, rect.width);
    const y = clamp(e.clientY - rect.top, 0, rect.height);
    const s = (x / rect.width) * 100;
    const v = 100 - (y / rect.height) * 100;
    cpHsv.s = s;
    cpHsv.v = v;
    cpThumb.style.left = `${s}%`;
    cpThumb.style.top = `${100 - v}%`;
    setColor(hsvToRgbObj(cpHsv.h, s, v), 'cp-area');
  });

  attachPointerDrag(cpHue, (e) => {
    const rect = cpHue.getBoundingClientRect();
    const x = clamp(e.clientX - rect.left, 0, rect.width);
    const h = (x / rect.width) * 360;
    cpHsv.h = h;
    cpArea.style.setProperty('--cp-hue', `hsl(${h}, 100%, 50%)`);
    cpHueThumb.style.left = `${(h / 360) * 100}%`;
    cpHue.setAttribute('aria-valuenow', String(Math.round(h)));
    setColor(hsvToRgbObj(h, cpHsv.s, cpHsv.v), 'cp-hue');
  });

  cpHue.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    cpHsv.h = (cpHsv.h + (e.key === 'ArrowLeft' ? -2 : 2) + 360) % 360;
    setColor(hsvToRgbObj(cpHsv.h, cpHsv.s, cpHsv.v), 'cp-hue');
  });
  cpArea.addEventListener('keydown', (event) => {
    const changes = {
      ArrowLeft: ['s', -2], ArrowRight: ['s', 2],
      ArrowDown: ['v', -2], ArrowUp: ['v', 2],
    };
    const change = changes[event.key];
    if (!change) return;
    event.preventDefault();
    cpHsv[change[0]] = clamp(cpHsv[change[0]] + change[1], 0, 100);
    setColor(hsvToRgbObj(cpHsv.h, cpHsv.s, cpHsv.v), 'cp-keyboard');
  });

  // EyeDropper API — Chromium desktop only, hidden elsewhere
  if ('EyeDropper' in window) {
    cpEyedropper.hidden = false;
    cpEyedropper.addEventListener('click', async () => {
      try {
        const ed = new window.EyeDropper();
        const res = await ed.open();
        const r = hexToRgb(res.sRGBHex);
        if (r) setColor(r, 'eyedropper');
      } catch { /* user cancelled */ }
    });
  }

  function applyCssInput(field, prefix, source, label) {
    if (updating) return;
    const parsed = parseCssColor(field.value, prefix);
    if (!parsed) {
      field.setAttribute('aria-invalid', 'true');
      showColorMessage(`Enter a valid ${label}.`);
      return;
    }
    field.removeAttribute('aria-invalid');
    setColor(parsed, source);
  }

  hexEl.addEventListener('input', () => {
    if (updating) return;
    const parsed = hexToRgb(hexEl.value);
    if (!parsed) { hexEl.setAttribute('aria-invalid', 'true'); showColorMessage('Enter 3, 4, 6 or 8 hex digits.'); return; }
    hexEl.removeAttribute('aria-invalid');
    setColor(parsed, 'hex');
  });
  rgbEl.addEventListener('input', () => applyCssInput(rgbEl, 'rgb(', 'rgb', 'CSS RGB color'));
  hslEl.addEventListener('input', () => applyCssInput(hslEl, 'hsl(', 'hsl', 'CSS HSL color'));
  oklchEl.addEventListener('input', () => {
    if (updating) return;
    const parsed = parseCssColor(oklchEl.value, 'oklch(');
    const components = /oklch\(\s*([\d.]+)(%)?\s+([\d.]+)\s+([\d.]+)/i.exec(oklchEl.value);
    if (!parsed || !components) { oklchEl.setAttribute('aria-invalid', 'true'); showColorMessage('Enter a valid CSS OKLCH color.'); return; }
    oklchEl.removeAttribute('aria-invalid');
    const L = +components[1] / (components[2] ? 100 : 1);
    const converted = oklchToRgb({ l: L, c: +components[3], h: +components[4] });
    setColor(parsed, 'oklch');
    if (!converted.inGamut) showColorMessage('This OKLCH color is outside sRGB and was clipped for this display.', 'warning');
  });
  hsvEl.addEventListener('input', () => {
    if (updating) return;
    const normalized = hsvEl.value.trim();
    const wrapped = /^hsv\((.*)\)$/i.exec(normalized);
    const body = wrapped ? wrapped[1] : normalized;
    const m = !wrapped && /[()]/.test(normalized)
      ? null
      : /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))[,\s]+((?:\d+(?:\.\d*)?|\.\d+))%?[,\s]+((?:\d+(?:\.\d*)?|\.\d+))%?$/.exec(body.trim());
    if (m && +m[2] <= 100 && +m[3] <= 100) {
      const h = +m[1], s = +m[2] / 100, v = +m[3] / 100;
      const k = (n) => {
        const kk = (n + h / 60) % 6;
        return v - v * s * Math.max(0, Math.min(kk, 4 - kk, 1));
      };
      setColor({ r: Math.round(k(5) * 255), g: Math.round(k(3) * 255), b: Math.round(k(1) * 255) }, 'hsv');
      hsvEl.removeAttribute('aria-invalid');
    } else { hsvEl.setAttribute('aria-invalid', 'true'); showColorMessage('Enter HSV as hue, saturation %, value %.'); }
  });
  cssEl.addEventListener('input', () => applyCssInput(cssEl, '', 'css', 'CSS color'));

  function bindRgbSliders(slider, number, key) {
    const sync = () => {
      if (updating) return;
      const v = clamp(parseInt(slider.value || number.value || '0', 10), 0, 255);
      number.value = slider.value = v;
      setColor({ ...current, [key]: v }, 'sliders-rgb');
    };
    slider.addEventListener('input', sync); number.addEventListener('input', () => { slider.value = number.value; sync(); });
  }
  bindRgbSliders(sR, nR, 'r'); bindRgbSliders(sG, nG, 'g'); bindRgbSliders(sB, nB, 'b');
  const syncAlpha = () => {
    if (updating) return;
    const value = clamp(parseInt(sA.value || nA.value || '100', 10), 0, 100);
    nA.value = sA.value = value;
    setColor({ ...current, a: value / 100 }, 'alpha');
  };
  sA.addEventListener('input', syncAlpha);
  nA.addEventListener('input', () => { sA.value = nA.value; syncAlpha(); });

  function bindHslSliders() {
    const sync = () => {
      if (updating) return;
      const H = +sH.value, S = +sS.value, L = +sL.value;
      nH.value = H; nS.value = S; nL.value = L;
      setColor(hslToRgb({ h: H, s: S, l: L }), 'sliders-hsl');
    };
    [sH, sS, sL].forEach((el) => el.addEventListener('input', sync));
    [nH, nS, nL].forEach((el, i) => el.addEventListener('input', () => {
      if (i === 0) sH.value = el.value;
      if (i === 1) sS.value = el.value;
      if (i === 2) sL.value = el.value;
      sync();
    }));
  }
  bindHslSliders();

  contrastFg.addEventListener('input', () => {
    const color = hexToRgb(contrastFg.value);
    if (color) setColor({ ...color, a: current.a }, 'contrast');
  });
  contrastBg.addEventListener('input', renderContrast);
  c.querySelector('#col-contrast-swap').addEventListener('click', () => {
    const oldForeground = rgbToHex({ ...current, a: 1 });
    const background = hexToRgb(contrastBg.value);
    contrastBg.value = oldForeground;
    if (background) setColor(background, 'contrast');
  });

  copyFrom(c.querySelector('#col-copy-hex'), () => hexEl.value);
  copyFrom(c.querySelector('#col-copy-rgb'), () => rgbEl.value);
  copyFrom(c.querySelector('#col-copy-hsl'), () => hslEl.value);
  copyFrom(c.querySelector('#col-copy-oklch'), () => oklchEl.value);

  setColor(current, 'init');
}


// ═══════════════════════════════════════════════════════════════════
// OPTIONAL LOCAL STATE — never stores password or generated output fields
// ═══════════════════════════════════════════════════════════════════

function initUtilityPersistence() {
  const remember = document.getElementById('util-remember');
  const forget = document.getElementById('util-forget');
  if (!remember || !forget) return;
  const enabledKey = 'fernwork.utilities.remember.v1';
  const stateKey = 'fernwork.utilities.state.v1';
  const fields = [...document.querySelectorAll('.tab-content input, .tab-content select, .tab-content textarea')]
    .filter((field) => field.type !== 'file' && field.type !== 'password' && !field.readOnly && !field.disabled);

  function keyFor(field) {
    if (field.id) return field.id;
    const panel = field.closest('[data-qr-panel]')?.dataset.qrPanel || 'field';
    const tab = field.closest('.tab-content')?.id || 'utilities';
    return `${tab}:${panel}:${field.name}`;
  }

  function readState() {
    try { return JSON.parse(localStorage.getItem(stateKey) || '{}'); } catch { return {}; }
  }
  function saveState() {
    if (!remember.checked) return;
    const state = Object.fromEntries(fields.map((field) => [keyFor(field), field.type === 'checkbox' ? field.checked : field.value]));
    try { localStorage.setItem(stateKey, JSON.stringify(state)); } catch { /* storage may be disabled */ }
  }
  function restoreState() {
    const state = readState();
    for (const field of fields) {
      const key = keyFor(field);
      if (!(key in state)) continue;
      if (field.type === 'checkbox') field.checked = Boolean(state[key]);
      else field.value = state[key];
      field.dispatchEvent(new Event('input', { bubbles: true }));
      if (field.tagName === 'SELECT' || field.type === 'checkbox') field.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  let saveTimer = null;
  document.querySelector('main').addEventListener('input', () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveState, 150);
  });
  document.querySelector('main').addEventListener('change', saveState);
  remember.addEventListener('change', () => {
    try {
      if (remember.checked) localStorage.setItem(enabledKey, '1');
      else { localStorage.removeItem(enabledKey); localStorage.removeItem(stateKey); }
    } catch { /* storage may be disabled */ }
    forget.hidden = !remember.checked;
    if (remember.checked) saveState();
  });
  forget.addEventListener('click', () => {
    try { localStorage.removeItem(stateKey); } catch { /* storage may be disabled */ }
    showToast('Saved utility inputs removed', 'success');
  });

  try { remember.checked = localStorage.getItem(enabledKey) === '1'; } catch { remember.checked = false; }
  forget.hidden = !remember.checked;
  if (remember.checked) restoreState();
}


// ═══════════════════════════════════════════════════════════════════

export function init() {
  registerShortcuts([
    { label: 'Clean the URL (URL Cleaner)', keys: 'mod+enter' },
    { label: 'Saturation / brightness (Color Picker area)', keys: 'left right up down' },
    { label: 'Copy a focused swatch (Color Picker)', keys: 'c' },
  ]);
  initQrGeneratorTab();
  initQrReaderTab();
  initUrlCleanerTab();
  initTimestampTab();
  initColorTab();
  initUtilityPersistence();
}
