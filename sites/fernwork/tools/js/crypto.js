/**
 * Fernwork — Security Tools
 * Hash Generator, Encode/Decode, Password Generator, UUID Generator, JWT Decoder
 */

import { formatFileSize } from '../../assets/utils.js';
import { showToast } from '../../assets/toast.js';
import { icon } from '../../assets/icons.js';
import { copyText, icon as kitIcon, registerShortcuts } from '../../assets/kit/shell.js';
import { btn, copyFrom, enhanceTool, enterRuns, iconBtn, revealResult } from './quick-ui.js';
import {
  base64ToUtf8,
  bytesToBase64,
  bytesToHex,
  compareChecksum,
  computeHmac,
  decodeBinary,
  decryptText,
  decodeHex,
  decodeJwt,
  decodeUtf8,
  deriveHkdf,
  derivePbkdf2,
  encryptText,
  generatePassphrase,
  generatePasswordFromGroups,
  generateUuidV7,
  PASSPHRASE_COMBINATIONS,
  utf8ToBase64,
  verifyJwtSignature,
  validateUuid,
  webCryptoHash,
} from './crypto-core.js';

// ═══════════════════════════════════════════════════════════════════
// HASH GENERATOR
// ═══════════════════════════════════════════════════════════════════

function initHashTab() {
  const algorithms = [
    { name: 'MD5', legacy: true },
    { name: 'SHA-1', legacy: true },
    { name: 'SHA-256' },
    { name: 'SHA-384' },
    { name: 'SHA-512' },
  ];
  const container = document.getElementById('tab-hash');
  container.innerHTML = `
    <div class="qt qt--narrow">
      <div class="qt-bar">
        <div class="fw-seg" role="group" aria-label="Hash input source">
          <button type="button" class="fw-seg__opt active" aria-pressed="true" id="hash-mode-text" data-mode="text"><span data-icon="type" aria-hidden="true"></span>Text</button>
          <button type="button" class="fw-seg__opt" aria-pressed="false" id="hash-mode-file" data-mode="file"><span data-icon="file" aria-hidden="true"></span>File</button>
        </div>
      </div>

      <div id="hash-text-mode">
        <section class="qt-pane">
          <div class="qt-pane__head"><label class="qt-pane__title" for="hash-input">Enter text to hash</label></div>
          <textarea id="hash-input" rows="5" class="qt-field" spellcheck="false" placeholder="Type or paste text here…"></textarea>
        </section>
      </div>

      <div id="hash-file-mode" class="hidden qt-stack">
        <div class="qt-drop" id="hash-dropzone" role="button" tabindex="0" aria-label="Choose a file to hash">
          <span class="qt-drop__icon"><span data-icon="file-up" aria-hidden="true"></span></span>
          <span class="qt-drop__title"><span class="fw-pointer-copy">Drop a file here or choose one</span><span class="fw-touch-copy">Choose a file</span></span>
          <span class="qt-drop__sub">Any type and size</span>
          <input type="file" id="hash-file-input" class="sr-only">
        </div>
        <div id="hash-file-info" class="hidden qt-status"></div>
        <div id="hash-progress-wrap" class="hidden">
          <div class="qt-row" style="flex-wrap:nowrap;">
            <progress id="hash-progress" max="100" value="0" aria-label="Hashing progress"></progress>
            <span id="hash-progress-label" class="qt-status" style="min-width:3rem;text-align:right;">0%</span>
            ${btn({ id: 'hash-cancel', label: 'Cancel', cls: 'fw-btn--sm' })}
          </div>
        </div>
      </div>

      <div id="hash-results" class="hidden qt-stack qt-hashes">
        <div class="qt-table-wrap">
          <table class="qt-table">
            <thead>
              <tr><th>Algorithm</th><th>Hash</th><th><span class="fw-sr">Copy</span></th></tr>
            </thead>
            <tbody id="hash-results-body"></tbody>
          </table>
        </div>
        <div class="qt-card">
          <div class="qt-card__title">Verify a checksum</div>
          <div class="qt-row" style="align-items:end;">
            <div class="fw-field" style="flex:0 0 auto;">
              <label class="fw-field__label" for="hash-expected-algo">Verify algorithm</label>
              <select id="hash-expected-algo" class="fw-select"><option value="auto">Auto-detect</option>${algorithms.map(algo => `<option value="${algo.name}">${algo.name}</option>`).join('')}</select>
            </div>
            <div class="fw-field" style="flex:1 1 280px;">
              <label class="fw-field__label" for="hash-expected">Expected checksum</label>
              <input id="hash-expected" class="fw-input fw-input--mono" type="text" spellcheck="false" autocomplete="off" placeholder="Paste a checksum to compare">
            </div>
          </div>
          <div id="hash-verify-status" class="hidden" aria-live="polite"></div>
        </div>
      </div>
    </div>
  `;
  enhanceTool(container);

  const textMode = container.querySelector('#hash-text-mode');
  const fileMode = container.querySelector('#hash-file-mode');
  const textBtn = container.querySelector('#hash-mode-text');
  const fileBtn = container.querySelector('#hash-mode-file');
  const hashInput = container.querySelector('#hash-input');
  const fileInput = container.querySelector('#hash-file-input');
  const dropzone = container.querySelector('#hash-dropzone');
  const fileInfo = container.querySelector('#hash-file-info');
  const progressWrap = container.querySelector('#hash-progress-wrap');
  const progress = container.querySelector('#hash-progress');
  const progressLabel = container.querySelector('#hash-progress-label');
  const results = container.querySelector('#hash-results');
  const resultsBody = container.querySelector('#hash-results-body');
  const expectedInput = container.querySelector('#hash-expected');
  const expectedAlgorithm = container.querySelector('#hash-expected-algo');
  const verifyStatus = container.querySelector('#hash-verify-status');
  const worker = new Worker(new URL('./crypto-hash-worker.js', import.meta.url));
  const requests = new Map();
  let activeJobId = null;
  let nextJobId = 1;
  let operationId = 0;

  worker.addEventListener('message', event => {
    const request = requests.get(event.data?.jobId);
    if (!request) return;
    if (event.data.type === 'progress') request.onProgress?.(event.data);
    if (event.data.type === 'done') {
      requests.delete(event.data.jobId);
      request.resolve(event.data.hashes);
    }
    if (event.data.type === 'cancelled') {
      requests.delete(event.data.jobId);
      request.reject(new DOMException('Hashing cancelled', 'AbortError'));
    }
    if (event.data.type === 'error') {
      requests.delete(event.data.jobId);
      request.reject(new Error(event.data.message));
    }
  });

  function hashBlob(blob, selectedAlgorithms, onProgress) {
    const jobId = nextJobId++;
    activeJobId = jobId;
    return new Promise((resolve, reject) => {
      requests.set(jobId, { resolve, reject, onProgress });
      worker.postMessage({ type: 'hash', jobId, blob, algorithms: selectedAlgorithms });
    });
  }

  function cancelActiveHash() {
    if (activeJobId != null) worker.postMessage({ type: 'cancel', jobId: activeJobId });
    activeJobId = null;
  }

  function clearFileHashState() {
    cancelActiveHash();
    fileInput.value = '';
    fileInfo.textContent = '';
    fileInfo.classList.add('hidden');
    progress.value = 0;
    progressLabel.textContent = '0%';
    progressWrap.classList.add('hidden');
    results.classList.add('hidden');
  }

  textBtn.addEventListener('click', () => {
    operationId++;
    clearFileHashState();
    textMode.classList.remove('hidden');
    fileMode.classList.add('hidden');
    textBtn.classList.add('active');
    fileBtn.classList.remove('active');
    textBtn.setAttribute('aria-pressed', 'true');
    fileBtn.setAttribute('aria-pressed', 'false');
    if (hashInput.value) hashInput.dispatchEvent(new Event('input'));
    else results.classList.add('hidden');
  });

  fileBtn.addEventListener('click', () => {
    operationId++;
    clearFileHashState();
    textMode.classList.add('hidden');
    fileMode.classList.remove('hidden');
    textBtn.classList.remove('active');
    fileBtn.classList.add('active');
    textBtn.setAttribute('aria-pressed', 'false');
    fileBtn.setAttribute('aria-pressed', 'true');
    results.classList.add('hidden');
  });

  // File dropzone
  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.focus();
      fileInput.click();
    }
  });
  dropzone.addEventListener('dragover', e => { e.preventDefault(); dropzone.classList.add('drag-over'); });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag-over'));
  dropzone.addEventListener('drop', e => {
    e.preventDefault();
    dropzone.classList.remove('drag-over');
    if (e.dataTransfer.files.length) handleFileHash(e.dataTransfer.files[0]);
  });
  fileInput.addEventListener('change', () => {
    if (fileInput.files.length) handleFileHash(fileInput.files[0]);
  });
  container.querySelector('#hash-cancel').addEventListener('click', () => {
    operationId++;
    clearFileHashState();
    showToast('Hashing cancelled', 'info');
  });

  hashInput.addEventListener('input', async () => {
    const text = hashInput.value;
    if (!text) { results.classList.add('hidden'); return; }
    cancelActiveHash();
    const thisOperation = ++operationId;
    // Typing: keep the rows and swap the values in when they are ready. Re-rendering spinners on every keystroke
    // made the table flicker and jump (one-line spinners vs. wrapped hashes).
    if (results.classList.contains('hidden') || !resultsBody.rows.length || resultsBody.dataset.source !== 'text') renderHashRows();
    resultsBody.dataset.source = 'text';
    resultsBody.setAttribute('aria-busy', 'true');
    const data = new TextEncoder().encode(text);
    try {
      const [md5Result, ...shaResults] = await Promise.all([
        hashBlob(new Blob([data]), ['MD5']),
        webCryptoHash('SHA-1', data),
        webCryptoHash('SHA-256', data),
        webCryptoHash('SHA-384', data),
        webCryptoHash('SHA-512', data),
      ]);
      if (thisOperation !== operationId) return;
      const hashes = {
        MD5: md5Result.MD5,
        'SHA-1': shaResults[0],
        'SHA-256': shaResults[1],
        'SHA-384': shaResults[2],
        'SHA-512': shaResults[3],
      };
      showHashes(hashes);
      resultsBody.removeAttribute('aria-busy');
    } catch (error) {
      if (thisOperation === operationId && error.name !== 'AbortError') {
        renderHashRows();
        resultsBody.removeAttribute('aria-busy');
        showToast(`Hashing failed: ${error.message}`, 'error');
      }
    }
  });

  async function handleFileHash(file) {
    resultsBody.dataset.source = 'file';
    const thisOperation = ++operationId;
    cancelActiveHash();
    fileInfo.classList.remove('hidden');
    fileInfo.textContent = `File: ${file.name} (${formatFileSize(file.size)})`;
    renderHashRows();
    progress.value = 0;
    progressLabel.textContent = '0%';
    progressWrap.classList.remove('hidden');
    try {
      const hashes = await hashBlob(file, algorithms.map(algo => algo.name), update => {
        progress.value = update.percent;
        progressLabel.textContent = `${update.percent}%`;
      });
      if (thisOperation !== operationId) return;
      showHashes(hashes);
    } catch (error) {
      if (error.name === 'AbortError') {
        if (thisOperation === operationId) showToast('Hashing cancelled', 'info');
      } else if (thisOperation === operationId) showToast(`Hashing failed: ${error.message}`, 'error');
    } finally {
      if (thisOperation === operationId) progressWrap.classList.add('hidden');
    }
  }

  function renderHashRows() {
    results.classList.remove('hidden');
    resultsBody.innerHTML = algorithms.map(a => `
      <tr>
        <td><strong>${a.name}</strong>${a.legacy ? '<span class="qt-legacy">legacy — not for security</span>' : ''}</td>
        <td class="text-mono" id="hash-${a.name}">
          <span class="spinner spinner-sm" role="status" aria-label="Computing ${a.name}"></span>
        </td>
        <td><button type="button" class="fw-iconbtn fw-iconbtn--sm copy-hash" data-algo="${a.name}" aria-label="Copy ${a.name}" data-tip="Copy ${a.name}">${kitIcon('copy')}</button></td>
      </tr>
    `).join('');
    verifyStatus.classList.add('hidden');
  }

  function showHashes(hashes) {
    for (const [name, hash] of Object.entries(hashes)) {
      container.querySelector(`[id="hash-${name}"]`).textContent = hash;
    }
    verifyExpectedHash();
  }

  function verifyExpectedHash() {
    const expected = expectedInput.value.trim();
    if (!expected) { verifyStatus.classList.add('hidden'); return; }
    const hashes = {};
    for (const { name } of algorithms) {
      const actual = container.querySelector(`[id="hash-${name}"]`)?.textContent.trim().toLowerCase();
      if (!actual || !/^[0-9a-f]+$/.test(actual)) { verifyStatus.classList.add('hidden'); return; }
      hashes[name] = actual;
    }
    const result = compareChecksum(expected, hashes, expectedAlgorithm.value);
    const label = reading => reading.algorithm + (reading.encoding === 'hex' ? '' : ` (${reading.encoding})`);
    const list = names => names.join(' or ');
    const badge = {
      match: ['badge-success', `Checksum matches — ${label(result.matched || {})}`],
      mismatch: ['badge-danger', `Checksum does not match — compared with the ${list(result.compared.map(label))} hash`],
      'wrong-algorithm': ['badge-danger', `This is not a ${expectedAlgorithm.value} checksum; its length fits ${list(result.fits)}. Choose Auto-detect or ${list(result.fits)}.`],
      unrecognized: ['', 'Not a checksum: expected 32 (MD5), 40 (SHA-1), 64 (SHA-256), 96 (SHA-384) or 128 (SHA-512) hex characters, or Base64'],
    }[result.status];
    verifyStatus.classList.remove('hidden');
    verifyStatus.innerHTML = `<div class="badge ${badge[0]}" style="font-size:var(--text-sm);padding:var(--sp-2) var(--sp-3);white-space:normal;"></div>`;
    verifyStatus.firstElementChild.textContent = badge[1];
  }
  expectedInput.addEventListener('input', verifyExpectedHash);
  expectedAlgorithm.addEventListener('change', verifyExpectedHash);

  resultsBody.addEventListener('click', (e) => {
    const btn = e.target.closest('.copy-hash');
    if (btn) {
      const cell = document.getElementById(`hash-${btn.dataset.algo}`);
      if (cell.textContent.trim()) copyText(cell.textContent.trim(), btn);
    }
  });
}


// ═══════════════════════════════════════════════════════════════════
// ENCODE / DECODE
// ═══════════════════════════════════════════════════════════════════

function initEncodeTab() {
  const container = document.getElementById('tab-encode');
  
  const codecs = [
    { id: 'base64', label: 'Base64', encode: utf8ToBase64, decode: base64ToUtf8 },
    { id: 'url', label: 'URL', encode: s => encodeURIComponent(s), decode: s => {
      try { return decodeURIComponent(s); } catch { throw new Error('Not valid URL encoding: every % must be followed by two hex digits (%20)'); }
    } },
    { id: 'html', label: 'HTML Entities', encode: s => s.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),
      // A <textarea> parses its content as RCDATA: entities are decoded, markup stays inert text.
      decode: s => { const el = document.createElement('textarea'); el.innerHTML = s; return el.value; } },
    { id: 'hex', label: 'Hex', encode: s => Array.from(new TextEncoder().encode(s)).map(b => b.toString(16).padStart(2,'0')).join(' '),
      decode: s => decodeUtf8(decodeHex(s)) },
    { id: 'binary', label: 'Binary', encode: s => Array.from(new TextEncoder().encode(s)).map(b => b.toString(2).padStart(8,'0')).join(' '),
      decode: s => decodeUtf8(decodeBinary(s)) }
  ];

  container.innerHTML = `
    <div class="qt">
      <div class="qt-bar">
        <div class="fw-seg" role="group" aria-label="Format" id="enc-codec">
          ${codecs.map((c, index) => `<button type="button" class="fw-seg__opt${index ? '' : ' active'}" aria-pressed="${index ? 'false' : 'true'}" data-codec="${c.id}">${c.label}</button>`).join('')}
        </div>
      </div>
      ${codecs.map((c, index) => `
      <section class="qt-stack enc-section${index ? ' hidden' : ''}" data-codec-panel="${c.id}" aria-label="${c.label}">
        <div class="qt-grid2">
          <section class="qt-pane">
            <div class="qt-pane__head"><label class="qt-pane__title" for="enc-${c.id}-plain">Plain Text</label></div>
            <textarea id="enc-${c.id}-plain" rows="8" class="qt-field" spellcheck="false" placeholder="Enter text to encode…"></textarea>
          </section>
          <section class="qt-pane">
            <div class="qt-pane__head"><label class="qt-pane__title" for="enc-${c.id}-encoded">Encoded</label></div>
            <textarea id="enc-${c.id}-encoded" rows="8" class="qt-field code-area" spellcheck="false" placeholder="Enter text to decode…"></textarea>
          </section>
        </div>
        <div class="qt-bar">
          ${btn({ id: `enc-${c.id}-enc`, label: 'Encode →', cls: 'fw-btn--primary' })}
          ${btn({ id: `enc-${c.id}-dec`, label: '← Decode' })}
          ${btn({ id: `enc-${c.id}-copy`, icon: 'copy', label: 'Copy Result', cls: 'fw-btn--ghost' })}
        </div>
      </section>`).join('')}
    </div>
  `;
  enhanceTool(container);
  const codecButtons = [...container.querySelectorAll('[data-codec]')];
  codecButtons.forEach(button => button.addEventListener('click', () => {
    codecButtons.forEach(other => {
      const selected = other === button;
      other.classList.toggle('active', selected);
      other.setAttribute('aria-pressed', String(selected));
    });
    container.querySelectorAll('[data-codec-panel]').forEach(panel => {
      panel.classList.toggle('hidden', panel.dataset.codecPanel !== button.dataset.codec);
    });
  }));

  codecs.forEach(c => {
    const plain = document.getElementById(`enc-${c.id}-plain`);
    const encoded = document.getElementById(`enc-${c.id}-encoded`);
    // Which pane holds the result of the last Encode/Decode, so Copy Result copies that pane.
    let resultPane = null;
    
    plain.addEventListener('input', () => { encoded.value = ''; resultPane = null; });
    encoded.addEventListener('input', () => { plain.value = ''; resultPane = null; });

    document.getElementById(`enc-${c.id}-enc`).addEventListener('click', () => {
      encoded.value = '';
      resultPane = encoded;
      try { encoded.value = c.encode(plain.value); } catch(e) { showToast('Encoding error: ' + e.message, 'error'); }
    });
    
    document.getElementById(`enc-${c.id}-dec`).addEventListener('click', () => {
      plain.value = '';
      resultPane = plain;
      try { plain.value = c.decode(encoded.value); } catch(e) { showToast('Decoding error: ' + e.message, 'error'); }
    });
    
    copyFrom(document.getElementById(`enc-${c.id}-copy`), () => (resultPane ? resultPane.value : (encoded.value || plain.value)));
  });
}


// ═══════════════════════════════════════════════════════════════════
// HMAC / KEY DERIVATION
// ═══════════════════════════════════════════════════════════════════

function initKdfTab() {
  const container = document.getElementById('tab-kdf');
  const hashOptions = `
    <option value="SHA-256">SHA-256</option>
    <option value="SHA-384">SHA-384</option>
    <option value="SHA-512">SHA-512</option>
  `;
  container.innerHTML = `
    <div class="qt qt--narrow">
      <div class="qt-bar">
        <div class="fw-seg" role="group" aria-label="Method" id="kdf-method">
          <button type="button" class="fw-seg__opt active" aria-pressed="true" data-kdf="hmac">HMAC</button>
          <button type="button" class="fw-seg__opt" aria-pressed="false" data-kdf="pbkdf2">PBKDF2</button>
          <button type="button" class="fw-seg__opt" aria-pressed="false" data-kdf="hkdf">HKDF</button>
        </div>
      </div>

      <section class="qt-card" data-kdf-panel="hmac" aria-label="HMAC">
        <div class="qt-grid2">
          <div class="fw-field"><label class="fw-field__label" for="hmac-message">Message</label><textarea id="hmac-message" rows="4" class="fw-textarea" spellcheck="false"></textarea></div>
          <div class="fw-field"><label class="fw-field__label" for="hmac-key">Secret key</label><textarea id="hmac-key" rows="4" class="fw-textarea fw-textarea--mono" spellcheck="false"></textarea></div>
        </div>
        <div class="qt-row" style="align-items:end;">
          <div class="fw-field"><label class="fw-field__label" for="hmac-hash">Hash</label><select id="hmac-hash" class="fw-select">${hashOptions}</select></div>
          <div class="fw-field"><label class="fw-field__label" for="hmac-format">Output</label><select id="hmac-format" class="fw-select"><option value="hex">Hex</option><option value="base64">Base64</option></select></div>
          ${btn({ id: 'hmac-run', label: 'Compute HMAC', cls: 'fw-btn--primary' })}
        </div>
        <section class="qt-pane">
          <div class="qt-pane__head">
            <label class="qt-pane__title" for="hmac-output">Result</label>
            <span class="qt-pane__actions">${btn({ label: 'Copy', more: ' result', icon: 'copy', cls: 'fw-btn--sm', attrs: 'data-copy-output="hmac-output"' })}</span>
          </div>
          <textarea id="hmac-output" rows="3" class="qt-field code-area" readonly></textarea>
        </section>
      </section>

      <section class="qt-card hidden" data-kdf-panel="pbkdf2" aria-label="PBKDF2">
        <div class="qt-grid2">
          <div class="fw-field"><label class="fw-field__label" for="pbkdf2-password">Password</label><input id="pbkdf2-password" class="fw-input" type="password" autocomplete="new-password"></div>
          <div class="fw-field"><label class="fw-field__label" for="pbkdf2-salt">Salt (UTF-8)</label><input id="pbkdf2-salt" class="fw-input fw-input--mono" type="text" spellcheck="false"></div>
        </div>
        <div class="qt-row" style="align-items:end;">
          <div class="fw-field"><label class="fw-field__label" for="pbkdf2-iterations">Iterations</label><input id="pbkdf2-iterations" class="fw-input qt-w" data-w="140" type="number" min="1" max="10000000" value="600000"></div>
          <div class="fw-field"><label class="fw-field__label" for="pbkdf2-hash">Hash</label><select id="pbkdf2-hash" class="fw-select">${hashOptions}</select></div>
          <div class="fw-field"><label class="fw-field__label" for="pbkdf2-length">Bits</label><input id="pbkdf2-length" class="fw-input qt-w" data-w="110" type="number" min="8" max="4096" step="8" value="256"></div>
          ${btn({ id: 'pbkdf2-run', label: 'Derive key', cls: 'fw-btn--primary' })}
        </div>
        <section class="qt-pane">
          <div class="qt-pane__head">
            <label class="qt-pane__title" for="pbkdf2-output">Derived key (hex)</label>
            <span class="qt-pane__actions">${btn({ label: 'Copy', more: ' result', icon: 'copy', cls: 'fw-btn--sm', attrs: 'data-copy-output="pbkdf2-output"' })}</span>
          </div>
          <textarea id="pbkdf2-output" rows="3" class="qt-field code-area" readonly></textarea>
        </section>
      </section>

      <section class="qt-card hidden" data-kdf-panel="hkdf" aria-label="HKDF">
        <div class="qt-grid2">
          <div class="fw-field"><label class="fw-field__label" for="hkdf-key">Input key material (UTF-8)</label><input id="hkdf-key" class="fw-input fw-input--mono" type="text" spellcheck="false"></div>
          <div class="fw-field"><label class="fw-field__label" for="hkdf-salt">Salt (UTF-8)</label><input id="hkdf-salt" class="fw-input fw-input--mono" type="text" spellcheck="false"></div>
        </div>
        <div class="fw-field"><label class="fw-field__label" for="hkdf-info">Context / info (UTF-8)</label><input id="hkdf-info" class="fw-input fw-input--mono" type="text" spellcheck="false"></div>
        <div class="qt-row" style="align-items:end;">
          <div class="fw-field"><label class="fw-field__label" for="hkdf-hash">Hash</label><select id="hkdf-hash" class="fw-select">${hashOptions}</select></div>
          <div class="fw-field"><label class="fw-field__label" for="hkdf-length">Bits</label><input id="hkdf-length" class="fw-input qt-w" data-w="110" type="number" min="8" max="4096" step="8" value="256"></div>
          ${btn({ id: 'hkdf-run', label: 'Derive key', cls: 'fw-btn--primary' })}
        </div>
        <section class="qt-pane">
          <div class="qt-pane__head">
            <label class="qt-pane__title" for="hkdf-output">Derived key (hex)</label>
            <span class="qt-pane__actions">${btn({ label: 'Copy', more: ' result', icon: 'copy', cls: 'fw-btn--sm', attrs: 'data-copy-output="hkdf-output"' })}</span>
          </div>
          <textarea id="hkdf-output" rows="3" class="qt-field code-area" readonly></textarea>
        </section>
      </section>
    </div>
  `;
  enhanceTool(container);
  const kdfButtons = [...container.querySelectorAll('[data-kdf]')];
  kdfButtons.forEach(button => button.addEventListener('click', () => {
    kdfButtons.forEach(other => {
      other.classList.toggle('active', other === button);
      other.setAttribute('aria-pressed', String(other === button));
    });
    container.querySelectorAll('[data-kdf-panel]').forEach(panel => panel.classList.toggle('hidden', panel.dataset.kdfPanel !== button.dataset.kdf));
  }));

  async function run(button, operation, shouldReport = () => true) {
    // Disabling the focused button drops the focus to <body>; hand it back afterwards (keyboard users keep their place).
    const hadFocus = document.activeElement === button;
    button.disabled = true;
    // G3: PBKDF2 and FWENC1 can take a second or more — the button shows a spinner meanwhile.
    const busy = setTimeout(() => button.classList.add('qt-busy'), 150);
    try {
      await operation();
    } catch (error) {
      if (shouldReport()) showToast(error.message, 'error');
    } finally {
      clearTimeout(busy);
      button.classList.remove('qt-busy');
      button.disabled = false;
      if (hadFocus && (document.activeElement === document.body || !document.activeElement)) button.focus({ preventScroll: true });
    }
  }

  function createOutputRevision(output, controls) {
    let revision = 0;
    const invalidate = () => {
      revision++;
      output.value = '';
    };
    controls.forEach(control => {
      control.addEventListener('input', invalidate);
      control.addEventListener('change', invalidate);
    });
    return {
      begin() {
        output.value = '';
        return ++revision;
      },
      isCurrent(value) { return value === revision; },
    };
  }

  const hmacButton = container.querySelector('#hmac-run');
  const hmacOutput = container.querySelector('#hmac-output');
  const hmacRevision = createOutputRevision(hmacOutput, [
    container.querySelector('#hmac-message'), container.querySelector('#hmac-key'),
    container.querySelector('#hmac-hash'), container.querySelector('#hmac-format'),
  ]);
  hmacButton.addEventListener('click', () => {
    const revision = hmacRevision.begin();
    const format = container.querySelector('#hmac-format').value;
    void run(hmacButton, async () => {
      const result = await computeHmac(
        container.querySelector('#hmac-message').value,
        container.querySelector('#hmac-key').value,
        container.querySelector('#hmac-hash').value,
      );
      if (!hmacRevision.isCurrent(revision)) return;
      hmacOutput.value = format === 'base64' ? bytesToBase64(result) : bytesToHex(result);
      revealResult(hmacOutput);
    }, () => hmacRevision.isCurrent(revision));
  });

  const pbkdf2Button = container.querySelector('#pbkdf2-run');
  const pbkdf2Output = container.querySelector('#pbkdf2-output');
  const pbkdf2Revision = createOutputRevision(pbkdf2Output, [
    container.querySelector('#pbkdf2-password'), container.querySelector('#pbkdf2-salt'),
    container.querySelector('#pbkdf2-iterations'), container.querySelector('#pbkdf2-hash'),
    container.querySelector('#pbkdf2-length'),
  ]);
  pbkdf2Button.addEventListener('click', () => {
    const revision = pbkdf2Revision.begin();
    void run(pbkdf2Button, async () => {
      const result = await derivePbkdf2(
        container.querySelector('#pbkdf2-password').value,
        container.querySelector('#pbkdf2-salt').value,
        Number(container.querySelector('#pbkdf2-iterations').value),
        container.querySelector('#pbkdf2-hash').value,
        Number(container.querySelector('#pbkdf2-length').value),
      );
      if (!pbkdf2Revision.isCurrent(revision)) return;
      pbkdf2Output.value = bytesToHex(result);
      revealResult(pbkdf2Output);
    }, () => pbkdf2Revision.isCurrent(revision));
  });

  const hkdfButton = container.querySelector('#hkdf-run');
  const hkdfOutput = container.querySelector('#hkdf-output');
  const hkdfRevision = createOutputRevision(hkdfOutput, [
    container.querySelector('#hkdf-key'), container.querySelector('#hkdf-salt'),
    container.querySelector('#hkdf-info'), container.querySelector('#hkdf-hash'),
    container.querySelector('#hkdf-length'),
  ]);
  hkdfButton.addEventListener('click', () => {
    const revision = hkdfRevision.begin();
    void run(hkdfButton, async () => {
      const result = await deriveHkdf(
        container.querySelector('#hkdf-key').value,
        container.querySelector('#hkdf-salt').value,
        container.querySelector('#hkdf-info').value,
        container.querySelector('#hkdf-hash').value,
        Number(container.querySelector('#hkdf-length').value),
      );
      if (!hkdfRevision.isCurrent(revision)) return;
      hkdfOutput.value = bytesToHex(result);
      revealResult(hkdfOutput);
    }, () => hkdfRevision.isCurrent(revision));
  });

  enterRuns([container.querySelector('#pbkdf2-password'), container.querySelector('#pbkdf2-salt'), container.querySelector('#pbkdf2-iterations'), container.querySelector('#pbkdf2-length')], pbkdf2Button);
  enterRuns([container.querySelector('#hkdf-key'), container.querySelector('#hkdf-salt'), container.querySelector('#hkdf-info'), container.querySelector('#hkdf-length')], hkdfButton);

  container.querySelectorAll('[data-copy-output]').forEach(button => {
    copyFrom(button, () => container.querySelector(`#${button.dataset.copyOutput}`).value);
  });
}


// ═══════════════════════════════════════════════════════════════════
// TEXT ENCRYPTION
// ═══════════════════════════════════════════════════════════════════

function initEncryptionTab() {
  const container = document.getElementById('tab-encrypt');
  container.innerHTML = `
    <div class="qt">
      <div class="qt-grid2">
        <section class="qt-card" aria-label="Encrypt">
          <div class="qt-card__head"><h3 class="qt-card__title">Encrypt</h3></div>
          <div class="fw-field"><label class="fw-field__label" for="encrypt-plain">Plain text</label><textarea id="encrypt-plain" rows="6" class="fw-textarea"></textarea></div>
          <div class="qt-form-grid">
            <div class="fw-field"><label class="fw-field__label" for="encrypt-password">Password</label><input id="encrypt-password" class="fw-input" type="password" autocomplete="new-password"><span class="fw-field__hint">At least 12 characters</span></div>
            <div class="fw-field"><label class="fw-field__label" for="encrypt-confirm">Confirm password</label><input id="encrypt-confirm" class="fw-input" type="password" autocomplete="new-password"></div>
          </div>
          <div>${btn({ id: 'encrypt-run', label: 'Encrypt text', cls: 'fw-btn--primary', icon: 'lock' })}</div>
          <section class="qt-pane">
            <div class="qt-pane__head">
              <label class="qt-pane__title" for="encrypt-output">FWENC1 encrypted value</label>
              <span class="qt-pane__actions">${btn({ id: 'encrypt-copy', icon: 'copy', label: 'Copy', more: ' encrypted value', cls: 'fw-btn--sm' })}</span>
            </div>
            <textarea id="encrypt-output" rows="5" class="qt-field code-area" readonly></textarea>
          </section>
        </section>

        <section class="qt-card" aria-label="Decrypt">
          <div class="qt-card__head"><h3 class="qt-card__title">Decrypt</h3></div>
          <div class="fw-field"><label class="fw-field__label" for="decrypt-input">FWENC1 encrypted value</label><textarea id="decrypt-input" rows="6" class="fw-textarea fw-textarea--mono" spellcheck="false"></textarea></div>
          <div class="fw-field"><label class="fw-field__label" for="decrypt-password">Password</label><input id="decrypt-password" class="fw-input" type="password" autocomplete="current-password"></div>
          <div>${btn({ id: 'decrypt-run', label: 'Decrypt text', cls: 'fw-btn--primary', icon: 'key-round' })}</div>
          <section class="qt-pane">
            <div class="qt-pane__head">
              <label class="qt-pane__title" for="decrypt-output">Decrypted text</label>
              <span class="qt-pane__actions">${btn({ id: 'decrypt-copy', icon: 'copy', label: 'Copy', more: ' decrypted text', cls: 'fw-btn--sm' })}</span>
            </div>
            <textarea id="decrypt-output" rows="5" class="qt-field" readonly></textarea>
          </section>
        </section>
      </div>
      <details class="qt-details">
        <summary><span data-icon="chevron-right" aria-hidden="true"></span>FWENC1 format and security details</summary>
        <p>AES-256-GCM with a 128-bit authentication tag; PBKDF2-HMAC-SHA-256 with 600,000 iterations; a new random 16-byte salt and 12-byte nonce for every encryption. The authenticated, portable format is <code>FWENC1.&lt;base64url-header&gt;.&lt;base64url-ciphertext+tag&gt;</code>. Wrong passwords and modified data fail authentication.</p>
      </details>
    </div>
  `;
  enhanceTool(container);

  async function run(button, operation, shouldReport = () => true) {
    // Disabling the focused button drops the focus to <body>; hand it back afterwards (keyboard users keep their place).
    const hadFocus = document.activeElement === button;
    button.disabled = true;
    // G3: PBKDF2 and FWENC1 can take a second or more — the button shows a spinner meanwhile.
    const busy = setTimeout(() => button.classList.add('qt-busy'), 150);
    try {
      await operation();
    } catch (error) {
      if (shouldReport()) showToast(error.message, 'error');
    } finally {
      clearTimeout(busy);
      button.classList.remove('qt-busy');
      button.disabled = false;
      if (hadFocus && (document.activeElement === document.body || !document.activeElement)) button.focus({ preventScroll: true });
    }
  }

  const encryptPlain = container.querySelector('#encrypt-plain');
  const encryptPassword = container.querySelector('#encrypt-password');
  const encryptConfirm = container.querySelector('#encrypt-confirm');
  const encryptOutput = container.querySelector('#encrypt-output');
  const decryptInput = container.querySelector('#decrypt-input');
  const decryptPassword = container.querySelector('#decrypt-password');
  const decryptOutput = container.querySelector('#decrypt-output');
  let encryptRevision = 0;
  let decryptRevision = 0;

  function invalidateEncryption() {
    encryptRevision++;
    const previous = encryptOutput.value;
    encryptOutput.value = '';
    if (previous && decryptInput.value === previous) {
      decryptRevision++;
      decryptInput.value = '';
      decryptOutput.value = '';
    }
  }
  [encryptPlain, encryptPassword, encryptConfirm].forEach(control => control.addEventListener('input', invalidateEncryption));
  const invalidateDecryption = () => {
    decryptRevision++;
    decryptOutput.value = '';
  };
  decryptInput.addEventListener('input', invalidateDecryption);
  decryptPassword.addEventListener('input', invalidateDecryption);

  const encryptButton = container.querySelector('#encrypt-run');
  encryptButton.addEventListener('click', () => {
    const revision = ++encryptRevision;
    const password = encryptPassword.value;
    void run(encryptButton, async () => {
      if (password.length < 12) throw new Error('Use a password with at least 12 characters');
      if (password !== encryptConfirm.value) throw new Error('Passwords do not match');
      const encrypted = await encryptText(encryptPlain.value, password);
      if (revision !== encryptRevision) return;
      encryptOutput.value = encrypted;
      revealResult(encryptOutput);
      decryptRevision++;
      decryptInput.value = encrypted;
      decryptOutput.value = '';
      showToast('Text encrypted and authenticated', 'success');
    }, () => revision === encryptRevision);
  });

  const decryptButton = container.querySelector('#decrypt-run');
  decryptButton.addEventListener('click', () => {
    const revision = ++decryptRevision;
    decryptOutput.value = '';
    void run(decryptButton, async () => {
      const decrypted = await decryptText(decryptInput.value, decryptPassword.value);
      if (revision !== decryptRevision) return;
      decryptOutput.value = decrypted;
      revealResult(decryptOutput);
      showToast('Text decrypted and authenticated', 'success');
    }, () => revision === decryptRevision);
  });

  enterRuns([encryptPassword, encryptConfirm], encryptButton);
  enterRuns([decryptPassword], decryptButton);
  copyFrom(container.querySelector('#encrypt-copy'), () => container.querySelector('#encrypt-output').value);
  copyFrom(container.querySelector('#decrypt-copy'), () => container.querySelector('#decrypt-output').value);
}


// ═══════════════════════════════════════════════════════════════════
// PASSWORD GENERATOR
// ═══════════════════════════════════════════════════════════════════

function initPasswordTab() {
  const container = document.getElementById('tab-password');
  container.innerHTML = `
    <div class="qt">
      <div class="qt-bar">
        <div class="fw-seg" role="group" aria-label="Generator type">
          <button type="button" class="fw-seg__opt active" aria-pressed="true" id="pw-mode-password">Password</button>
          <button type="button" class="fw-seg__opt" aria-pressed="false" id="pw-mode-passphrase">Passphrase</button>
        </div>
        <span class="qt-bar__end qt-hint fw-kbd-hint">Press <kbd class="fw-kbd">Space</kbd> to regenerate</span>
      </div>
      <div class="qt-grid2 qt-pw-grid">
        <div class="qt-stack">
          <div class="qt-rows">
            <div id="pw-password-controls" style="display:contents;">
              <div class="qt-r">
                <label class="qt-r__label" for="pw-preset">Preset</label>
                <div class="qt-r__ctl">
                  <select id="pw-preset" class="fw-select">
                    <option value="strong">Strong (20 characters)</option>
                    <option value="readable">Readable (16, no symbols or ambiguous)</option>
                    <option value="maximum">Maximum (32 characters)</option>
                    <option value="custom">Custom</option>
                  </select>
                </div>
              </div>
              <div class="qt-r">
                <label class="qt-r__label" for="pw-length">Password length</label>
                <div class="qt-r__ctl">
                  <div class="fw-slider qt-range"><input type="range" id="pw-length" min="4" max="128" value="20"><strong class="fw-slider__value" id="pw-len-display">20</strong></div>
                </div>
              </div>
              <div class="qt-r">
                <span class="qt-r__label">Characters</span>
                <div class="qt-r__ctl qt-flags">
                  <label class="qt-flag"><input type="checkbox" id="pw-upper" checked><b>A-Z</b><span class="fw-sr"> Uppercase</span></label>
                  <label class="qt-flag"><input type="checkbox" id="pw-lower" checked><b>a-z</b><span class="fw-sr"> Lowercase</span></label>
                  <label class="qt-flag"><input type="checkbox" id="pw-digits" checked><b>0-9</b><span class="fw-sr"> Digits</span></label>
                  <label class="qt-flag"><input type="checkbox" id="pw-symbols" checked><b>!@#$</b><span class="fw-sr"> Symbols</span></label>
                </div>
              </div>
              <div class="qt-r">
                <span class="qt-r__label">Look-alikes</span>
                <div class="qt-r__ctl"><label class="fw-toggle"><input type="checkbox" id="pw-exclude-ambiguous"> Exclude ambiguous <span class="fw-mono fw-faint">0 O l 1 I</span></label></div>
              </div>
            </div>
            <div id="pw-passphrase-controls" class="hidden" style="display:contents;">
              <div class="qt-r">
                <label class="qt-r__label" for="pw-words">Compound words<small>4,096 combinations each (12 bits)</small></label>
                <div class="qt-r__ctl">
                  <div class="fw-slider qt-range"><input type="range" id="pw-words" min="3" max="12" value="5"><strong class="fw-slider__value" id="pw-words-display">5</strong></div>
                </div>
              </div>
              <div class="qt-r">
                <label class="qt-r__label" for="pw-separator">Separator</label>
                <div class="qt-r__ctl"><input id="pw-separator" class="fw-input fw-input--mono qt-w" data-w="96" type="text" maxlength="3" value="-"></div>
              </div>
            </div>
            <div class="qt-r">
              <label class="qt-r__label" for="pw-count">Number of results</label>
              <div class="qt-r__ctl"><input type="number" id="pw-count" class="fw-input qt-w" data-w="96" min="1" max="20" value="1"></div>
            </div>
          </div>
          <div class="qt-pw-actions">${btn({ id: 'pw-generate', icon: 'refresh-cw', label: 'Generate', cls: 'fw-btn--primary' })}</div>
        </div>
        <div id="pw-results" aria-live="polite">
          <div class="qt-empty">
            <h4>Click Generate</h4>
            <p>Your passwords will appear here</p>
          </div>
        </div>
      </div>
    </div>
  `;
  enhanceTool(container);
  const syncRange = range => {
    const min = Number(range.min), max = Number(range.max);
    range.style.setProperty('--p', `${((Number(range.value) - min) / (max - min)) * 100}%`);
  };

  const lengthSlider = container.querySelector('#pw-length');
  const lenDisplay = container.querySelector('#pw-len-display');
  const wordsSlider = container.querySelector('#pw-words');
  const wordsDisplay = container.querySelector('#pw-words-display');
  const generateBtn = container.querySelector('#pw-generate');
  const resultsDiv = container.querySelector('#pw-results');
  let mode = 'password';

  function clearGeneratedPasswords(reason = '') {
    resultsDiv.innerHTML = `
      <div class="qt-empty">
        <h4>Click Generate</h4>
        <p>${reason ? escapeAttr(reason) : 'Your passwords will appear here'}</p>
      </div>`;
  }

  lengthSlider.addEventListener('input', () => {
    lenDisplay.textContent = lengthSlider.value;
    syncRange(lengthSlider);
    container.querySelector('#pw-preset').value = 'custom';
  });
  wordsSlider.addEventListener('input', () => { wordsDisplay.textContent = wordsSlider.value; syncRange(wordsSlider); });
  syncRange(lengthSlider);
  syncRange(wordsSlider);

  function setMode(nextMode) {
    const changed = mode !== nextMode;
    mode = nextMode;
    container.querySelector('#pw-password-controls').classList.toggle('hidden', mode !== 'password');
    container.querySelector('#pw-passphrase-controls').classList.toggle('hidden', mode !== 'passphrase');
    container.querySelector('#pw-mode-password').classList.toggle('active', mode === 'password');
    container.querySelector('#pw-mode-passphrase').classList.toggle('active', mode === 'passphrase');
    container.querySelector('#pw-mode-password').setAttribute('aria-pressed', String(mode === 'password'));
    container.querySelector('#pw-mode-passphrase').setAttribute('aria-pressed', String(mode === 'passphrase'));
    if (changed) refresh();
  }
  container.querySelector('#pw-mode-password').addEventListener('click', () => setMode('password'));
  container.querySelector('#pw-mode-passphrase').addEventListener('click', () => setMode('passphrase'));

  container.querySelector('#pw-preset').addEventListener('change', event => {
    const presets = {
      strong: { length: 20, upper: true, lower: true, digits: true, symbols: true, exclude: false },
      readable: { length: 16, upper: true, lower: true, digits: true, symbols: false, exclude: true },
      maximum: { length: 32, upper: true, lower: true, digits: true, symbols: true, exclude: false },
    };
    const preset = presets[event.target.value];
    if (!preset) return;
    lengthSlider.value = preset.length;
    lenDisplay.textContent = preset.length;
    syncRange(lengthSlider);
    const controlIds = { upper: 'pw-upper', lower: 'pw-lower', digits: 'pw-digits', symbols: 'pw-symbols', exclude: 'pw-exclude-ambiguous' };
    for (const [key, id] of Object.entries(controlIds)) {
      container.querySelector(`#${id}`).checked = preset[key];
    }
  });

  // Like any password manager's generator: settings show a matching password right away (the slider updates it live).
  function refresh() { generate({ quiet: true }); }
  container.querySelectorAll('#pw-password-controls input, #pw-password-controls select, #pw-passphrase-controls input, #pw-count')
    .forEach(control => {
      // One event per edit: `change` for selects (after the preset handler filled the fields) and checkboxes.
      control.addEventListener(control.tagName === 'SELECT' || control.type === 'checkbox' ? 'change' : 'input', refresh);
    });
  container.querySelector('#pw-count').addEventListener('input', event => event.target.setAttribute('aria-invalid', 'false'));

  function generate({ quiet = false } = {}) {
    const countInput = container.querySelector('#pw-count');
    const count = Number(countInput.value);
    if (!Number.isInteger(count) || count < 1 || count > 20) {
      countInput.setAttribute('aria-invalid', 'true');
      clearGeneratedPasswords(quiet ? 'Number of results must be between 1 and 20' : '');
      if (!quiet) showToast('Number of results must be between 1 and 20', 'error');
      return;
    }
    countInput.setAttribute('aria-invalid', 'false');
    const passwords = [];
    let entropy;
    try {
      if (mode === 'passphrase') {
        const words = Number(wordsSlider.value);
        const separator = container.querySelector('#pw-separator').value;
        for (let i = 0; i < count; i++) passwords.push(generatePassphrase(words, separator));
        entropy = Math.log2(PASSPHRASE_COMBINATIONS) * words;
      } else {
        const exclude = container.querySelector('#pw-exclude-ambiguous').checked;
        const clean = value => exclude ? value.replace(/[0OlI1]/g, '') : value;
        const groups = [];
        if (container.querySelector('#pw-upper').checked) groups.push(clean('ABCDEFGHIJKLMNOPQRSTUVWXYZ'));
        if (container.querySelector('#pw-lower').checked) groups.push(clean('abcdefghijklmnopqrstuvwxyz'));
        if (container.querySelector('#pw-digits').checked) groups.push(clean('0123456789'));
        if (container.querySelector('#pw-symbols').checked) groups.push('!@#$%^&*()_+-=[]{}|;:,.<>?/~`');
        const length = Number(lengthSlider.value);
        for (let i = 0; i < count; i++) passwords.push(generatePasswordFromGroups(groups, length));
        entropy = Math.log2(groups.join('').length) * length;
      }
    } catch (error) {
      if (quiet) clearGeneratedPasswords(error.message);
      else showToast(error.message, 'error');
      return;
    }

    let strength = 'weak';
    if (entropy >= 100) strength = 'strong';
    else if (entropy >= 60) strength = 'good';
    else if (entropy >= 40) strength = 'fair';

    const strengthColors = { weak: 'var(--danger)', fair: 'var(--warning)', good: 'var(--accent-text)', strong: 'var(--success)' };

    resultsDiv.innerHTML = `
      <div class="qt-stack">
        <div class="qt-entropy">
          <span class="qt-status">Entropy: <strong style="color:${strengthColors[strength]}">${Math.round(entropy)} bits</strong> (${strength})</span>
          <div class="strength-meter ${strength}" aria-hidden="true"><span></span><span></span><span></span><span></span></div>
        </div>
        <div class="qt-pw-list">
          ${passwords.map((pw) => `
            <div class="file-item" data-password="${escapeAttr(pw)}">
              <div class="file-item-info" style="flex:1;min-width:0;">
                <div class="text-mono" style="word-break:break-all;user-select:all;">${colorizePassword(pw)}</div>
              </div>
              <button type="button" class="fw-iconbtn fw-iconbtn--sm pw-copy" data-pw="${escapeAttr(pw)}" aria-label="Copy" data-tip="Copy">${kitIcon('copy')}</button>
            </div>
          `).join('')}
        </div>
        ${count > 1 ? `<div><button type="button" class="fw-btn fw-btn--sm" id="pw-copy-all">${kitIcon('copy')}Copy All</button></div>` : ''}
      </div>
    `;

    // Copy handlers
    resultsDiv.querySelectorAll('.pw-copy').forEach(button => {
      button.addEventListener('click', (e) => {
        e.stopPropagation();
        copyText(button.dataset.pw, button);
      });
    });
    resultsDiv.querySelectorAll('.file-item[data-password]').forEach(item => {
      item.addEventListener('click', () => copyText(item.dataset.password, item.querySelector('.pw-copy')));
    });

    const copyAllBtn = resultsDiv.querySelector('#pw-copy-all');
    if (copyAllBtn) copyFrom(copyAllBtn, () => passwords.join('\n'));
  }

  generateBtn.addEventListener('click', () => { generate(); revealResult(resultsDiv); });
  generate({ quiet: true });

  // Spacebar to regenerate
  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && document.activeElement.tagName !== 'INPUT' && 
        document.activeElement.tagName !== 'TEXTAREA' && document.activeElement.tagName !== 'SELECT') {
      const hashTab = document.getElementById('tab-password');
      if (hashTab.classList.contains('active')) {
        e.preventDefault();
        generate();
      }
    }
  });
}

function colorizePassword(pw) {
  return pw.split('').map(c => {
    if (/[A-Z]/.test(c)) return `<span class="qt-pw-c-up">${escapeHtml(c)}</span>`;
    if (/[0-9]/.test(c)) return `<span class="qt-pw-c-num">${escapeHtml(c)}</span>`;
    if (/[^a-zA-Z0-9]/.test(c)) return `<span class="qt-pw-c-sym">${escapeHtml(c)}</span>`;
    return escapeHtml(c);
  }).join('');
}

function escapeHtml(s) {
  return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

/** "3h 12m", "5 days", "56 years": hours and minutes only while they mean something ("497972h 36m ago" did not). */
function humanDuration(ms) {
  const minute = 60000, hour = 60 * minute, day = 24 * hour;
  const plural = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  if (ms >= 2 * 365.25 * day) return plural(Math.floor(ms / (365.25 * day)), 'year');
  if (ms >= 60 * day) return plural(Math.floor(ms / (30.44 * day)), 'month');
  if (ms >= 2 * day) return plural(Math.floor(ms / day), 'day');
  return `${Math.floor(ms / hour)}h ${Math.floor((ms % hour) / minute)}m`;
}

function escapeAttr(s) {
  return s.replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/'/g,'&#39;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}


// ═══════════════════════════════════════════════════════════════════
// UUID GENERATOR
// ═══════════════════════════════════════════════════════════════════

function initUuidTab() {
  const container = document.getElementById('tab-uuid');
  container.innerHTML = `
    <div class="qt">
      <div class="qt-grid2">
        <div class="qt-rows">
          <div class="qt-r">
            <label class="qt-r__label" for="uuid-count">Quantity<small>1–1,000, for every version</small></label>
            <div class="qt-r__ctl"><span class="qt-inline"><input type="number" id="uuid-count" class="fw-input qt-w" data-w="96" min="1" max="1000" value="1"></span></div>
          </div>
          <div class="qt-r">
            <span class="qt-r__label">UUID v4<small>Cryptographically random</small></span>
            <div class="qt-r__ctl">${btn({ id: 'uuid-generate-v4', label: 'Generate UUID v4', cls: 'fw-btn--primary' })}</div>
          </div>
          <div class="qt-r">
            <span class="qt-r__label">UUID v7<small>Sortable Unix-millisecond timestamp (RFC 9562)</small></span>
            <div class="qt-r__ctl">${btn({ id: 'uuid-generate-v7', label: 'Generate UUID v7' })}</div>
          </div>
          <div class="qt-r">
            <span class="qt-r__label">UUID v1<small>Timestamp + random node</small></span>
            <div class="qt-r__ctl">${btn({ id: 'uuid-generate-v1', label: 'Generate UUID v1' })}</div>
          </div>
        </div>
        <div class="qt-stack">
          <section class="qt-pane">
            <div class="qt-pane__head">
              <label class="qt-pane__title" for="uuid-output">Generated UUIDs</label>
              <span class="qt-pane__actions">
                ${iconBtn({ id: 'uuid-clear', icon: 'eraser', label: 'Clear' })}
                ${btn({ id: 'uuid-copy', icon: 'copy', label: 'Copy All', cls: 'fw-btn--sm' })}
              </span>
            </div>
            <textarea id="uuid-output" rows="10" class="qt-field code-area" readonly placeholder="Generated UUIDs will appear here…"></textarea>
          </section>
          <div class="fw-field">
            <label class="fw-field__label" for="uuid-validate">Validate UUID</label>
            <input id="uuid-validate" class="fw-input fw-input--mono" type="text" spellcheck="false" autocomplete="off" placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx">
          </div>
          <div id="uuid-validation" class="hidden" aria-live="polite"></div>
        </div>
      </div>
    </div>
  `;
  enhanceTool(container);

  /** Fills the output with `quantity` UUIDs from `make` (every version honours the quantity). */
  function generateUuids(make) {
    const countInput = container.querySelector('#uuid-count');
    const count = Number(countInput.value);
    if (!Number.isInteger(count) || count < 1 || count > 1000) {
      countInput.setAttribute('aria-invalid', 'true');
      container.querySelector('#uuid-output').value = '';
      showToast('Quantity must be between 1 and 1,000', 'error');
      return;
    }
    countInput.setAttribute('aria-invalid', 'false');
    container.querySelector('#uuid-output').value = Array.from({ length: count }, make).join('\n');
    revealResult(container.querySelector('#uuid-output'));
  }
  container.querySelector('#uuid-generate-v4').addEventListener('click', () => generateUuids(() => crypto.randomUUID()));
  container.querySelector('#uuid-count').addEventListener('input', event => event.target.setAttribute('aria-invalid', 'false'));
  enterRuns([container.querySelector('#uuid-count')], container.querySelector('#uuid-generate-v4'));

  container.querySelector('#uuid-generate-v1').addEventListener('click', () => generateUuids(() => generateUUIDv1()));
  container.querySelector('#uuid-generate-v7').addEventListener('click', () => generateUuids(() => generateUuidV7()));

  container.querySelector('#uuid-validate').addEventListener('input', event => {
    const status = container.querySelector('#uuid-validation');
    if (!event.target.value.trim()) { status.classList.add('hidden'); return; }
    const validation = validateUuid(event.target.value);
    status.classList.remove('hidden');
    status.innerHTML = `<div class="badge ${validation.valid ? 'badge-success' : 'badge-danger'}" style="font-size:var(--text-sm);padding:var(--sp-2) var(--sp-3);">${validation.valid ? (validation.label || `Valid UUID v${validation.version}`) : validation.reason}</div>`;
  });

  copyFrom(container.querySelector('#uuid-copy'), () => container.querySelector('#uuid-output').value);

  container.querySelector('#uuid-clear').addEventListener('click', () => {
    container.querySelector('#uuid-output').value = '';
  });
}

/** G5: a fixed, unambiguous date (2026-10-14 08:30:00 Europe/Berlin), never the browser locale. */
function formatClaimDate(date) {
  const pad = value => String(value).padStart(2, '0');
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'local time';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())} ${zone}`;
}

function generateUUIDv1() {
  // Simplified UUID v1: timestamp-based with random node
  const now = Date.now();
  const ticks = BigInt(now) * 10000n + 122192928000000000n;
  const timeLow = Number(ticks & 0xFFFFFFFFn);
  const timeMid = Number((ticks >> 32n) & 0xFFFFn);
  const timeHi = Number((ticks >> 48n) & 0x0FFFn) | 0x1000;
  
  const clockSeq = crypto.getRandomValues(new Uint16Array(1))[0] & 0x3FFF | 0x8000;
  const node = crypto.getRandomValues(new Uint8Array(6));
  node[0] |= 0x01;
  
  return [
    timeLow.toString(16).padStart(8, '0'),
    timeMid.toString(16).padStart(4, '0'),
    timeHi.toString(16).padStart(4, '0'),
    clockSeq.toString(16).padStart(4, '0'),
    Array.from(node).map(b => b.toString(16).padStart(2, '0')).join('')
  ].join('-');
}


// ═══════════════════════════════════════════════════════════════════
// JWT DECODER
// ═══════════════════════════════════════════════════════════════════

function initJwtTab() {
  const container = document.getElementById('tab-jwt');
  container.innerHTML = `
    <div class="qt">
      <section class="qt-pane">
        <div class="qt-pane__head"><label class="qt-pane__title" for="jwt-input">Paste JWT Token</label></div>
        <textarea id="jwt-input" rows="4" class="qt-field code-area" spellcheck="false" placeholder="Paste a token: eyJhbGciOi… . eyJzdWIiOi… . signature"></textarea>
      </section>
      <div class="qt-bar">${btn({ id: 'jwt-decode-btn', label: 'Decode JWT', cls: 'fw-btn--primary' })}</div>

      <div id="jwt-results" class="hidden qt-stack">
        <div class="qt-row">
          <div id="jwt-security" class="hidden"></div>
          <div id="jwt-expiry" class="hidden"></div>
        </div>
        <div class="qt-grid2">
          <section class="qt-pane">
            <div class="qt-pane__head"><h4 class="qt-pane__title">Header</h4><span class="qt-pane__actions">${iconBtn({ id: 'jwt-copy-header', icon: 'copy', label: 'Copy header', copy: true })}</span></div>
            <pre id="jwt-header" class="qt-out qt-jwt-pre"></pre>
          </section>
          <section class="qt-pane">
            <div class="qt-pane__head"><h4 class="qt-pane__title">Payload</h4><span class="qt-pane__actions">${iconBtn({ id: 'jwt-copy-payload', icon: 'copy', label: 'Copy payload', copy: true })}</span></div>
            <pre id="jwt-payload" class="qt-out qt-jwt-pre"></pre>
          </section>
        </div>
        <section class="qt-pane">
          <div class="qt-pane__head"><h4 class="qt-pane__title">Signature</h4></div>
          <div class="qt-pane__body qt-stack" style="gap:var(--space-2);">
            <p class="fw-mono" id="jwt-signature" style="overflow-wrap:anywhere;font-size:var(--text-sm);color:var(--text-2);"></p>
            <p class="qt-hint" style="display:flex;gap:6px;align-items:center;">${icon('triangle-alert')} Decoded only. Do not trust claims until the signature is verified.</p>
          </div>
        </section>
        <section id="jwt-verify-section" class="qt-card">
          <div class="qt-card__title">Verify signature</div>
          <div class="fw-field">
            <label class="fw-field__label" for="jwt-key">Verification key</label>
            <textarea id="jwt-key" rows="5" class="fw-textarea fw-textarea--mono" spellcheck="false" autocomplete="off"></textarea>
            <span class="fw-field__hint">HS256/384/512: the shared secret or an octet JWK. RS/PS/ES: a public JWK or PEM <code>PUBLIC KEY</code>.</span>
          </div>
          <div class="qt-row" style="align-items:end;">
            <div class="fw-field">
              <label class="fw-field__label" for="jwt-secret-encoding">HS secret encoding</label>
              <select id="jwt-secret-encoding" class="fw-select"><option value="utf8">UTF-8</option><option value="base64">Base64</option><option value="base64url">Base64URL</option></select>
            </div>
            ${btn({ id: 'jwt-verify-btn', label: 'Verify signature', cls: 'fw-btn--primary' })}
          </div>
        </section>
      </div>
    </div>
  `;
  enhanceTool(container);
  copyFrom(container.querySelector('#jwt-copy-header'), () => container.querySelector('#jwt-header').textContent);
  copyFrom(container.querySelector('#jwt-copy-payload'), () => container.querySelector('#jwt-payload').textContent);

  const decodeBtn = container.querySelector('#jwt-decode-btn');
  const verifyBtn = container.querySelector('#jwt-verify-btn');
  const input = container.querySelector('#jwt-input');
  let decodedToken = null;
  let decodedJwt = null;
  let verificationRevision = 0;

  function showUnverifiedSecurity() {
    if (!decodedJwt) return;
    const securityDiv = container.querySelector('#jwt-security');
    securityDiv.classList.remove('hidden');
    if (String(decodedJwt.header.alg).toLowerCase() === 'none' || !decodedJwt.signature) {
      securityDiv.innerHTML = '<div class="badge badge-danger" style="font-size:var(--text-sm);padding:var(--sp-2) var(--sp-3);">Unsecured JWT — no signature</div>';
    } else {
      securityDiv.innerHTML = '<div class="badge" style="font-size:var(--text-sm);padding:var(--sp-2) var(--sp-3);">Decoded only — signature not verified</div>';
    }
  }

  function clearDecodedJwt() {
    decodedToken = null;
    decodedJwt = null;
    verificationRevision++;
    container.querySelector('#jwt-results').classList.add('hidden');
    container.querySelector('#jwt-header').textContent = '';
    container.querySelector('#jwt-payload').textContent = '';
    container.querySelector('#jwt-signature').textContent = '';
    container.querySelector('#jwt-security').classList.add('hidden');
    container.querySelector('#jwt-expiry').classList.add('hidden');
  }

  function decodeCurrentToken({ quiet = false } = {}) {
    const token = input.value.trim();
    if (!token) { clearDecodedJwt(); if (!quiet) showToast('Please paste a JWT token', 'error'); return false; }
    
    try {
      const { header, payload, signature } = decodeJwt(token);
      decodedToken = token;
      decodedJwt = { header, payload, signature };
      verificationRevision++;

      const results = container.querySelector('#jwt-results');
      results.classList.remove('hidden');

      container.querySelector('#jwt-header').textContent = JSON.stringify(header, null, 2);
      container.querySelector('#jwt-payload').textContent = JSON.stringify(payload, null, 2);
      container.querySelector('#jwt-signature').textContent = signature || '(no signature)';

      showUnverifiedSecurity();

      // Expiry
      const expiryDiv = container.querySelector('#jwt-expiry');
      if (Object.hasOwn(payload, 'exp')) {
        const exp = payload.exp;
        if (typeof exp !== 'number' || !Number.isFinite(exp)) {
          expiryDiv.classList.remove('hidden');
          expiryDiv.innerHTML = '<div class="badge badge-danger" style="font-size:var(--text-sm);padding:var(--sp-2) var(--sp-3);">Invalid exp claim — expected a finite NumericDate</div>';
          return true;
        }
        const expDate = new Date(exp * 1000);
        if (!Number.isFinite(expDate.getTime())) {
          expiryDiv.classList.remove('hidden');
          expiryDiv.innerHTML = '<div class="badge badge-danger" style="font-size:var(--text-sm);padding:var(--sp-2) var(--sp-3);">Invalid exp claim — NumericDate is outside the supported date range</div>';
          return true;
        }
        const now = new Date();
        const isExpired = expDate < now;
        const diff = Math.abs(expDate - now);
        const span = humanDuration(diff);

        expiryDiv.classList.remove('hidden');
        expiryDiv.innerHTML = `
          <div class="badge ${isExpired ? 'badge-danger' : 'badge-success'} inline-icon-label" style="font-size:var(--text-sm);padding:var(--sp-2) var(--sp-3);">
            ${icon(isExpired ? 'circle-x' : 'circle-check')} ${isExpired ? 'Expired' : 'Not expired'} — ${isExpired ? 'Expired' : 'Expires'} ${formatClaimDate(expDate)}
            (${isExpired ? '' : 'in '}${span}${isExpired ? ' ago' : ''})
          </div>
        `;
      } else {
        expiryDiv.classList.add('hidden');
      }
      return true;
    } catch (e) {
      clearDecodedJwt();
      if (!quiet) showToast('Failed to decode JWT: ' + e.message, 'error');
      return false;
    }
  }

  decodeBtn.addEventListener('click', () => { if (decodeCurrentToken()) revealResult(container.querySelector('#jwt-results')); });

  // A pasted token decodes right away (like any JWT debugger); half-typed text just shows nothing until Decode.
  input.addEventListener('input', () => {
    clearDecodedJwt();
    if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/.test(input.value.trim())) decodeCurrentToken({ quiet: true });
  });
  const invalidateVerification = () => {
    verificationRevision++;
    showUnverifiedSecurity();
  };
  container.querySelector('#jwt-key').addEventListener('input', invalidateVerification);
  container.querySelector('#jwt-secret-encoding').addEventListener('change', invalidateVerification);
  verifyBtn.addEventListener('click', async () => {
    const token = input.value.trim();
    if (!token) { showToast('Please paste a JWT token', 'error'); return; }
    if (decodedToken !== token && !decodeCurrentToken()) return;
    const key = container.querySelector('#jwt-key').value;
    if (!key) { showToast('Enter a verification key', 'error'); return; }
    const encoding = container.querySelector('#jwt-secret-encoding').value;
    const revision = ++verificationRevision;
    verifyBtn.disabled = true;
    try {
      const verified = await verifyJwtSignature(token, key, encoding);
      if (revision !== verificationRevision) return;
      const securityDiv = container.querySelector('#jwt-security');
      securityDiv.classList.remove('hidden');
      securityDiv.innerHTML = `<div class="badge ${verified ? 'badge-success' : 'badge-danger'}" style="font-size:var(--text-sm);padding:var(--sp-2) var(--sp-3);">${verified ? 'Signature verified' : 'Invalid signature'}</div>`;
    } catch (error) {
      if (revision !== verificationRevision) return;
      const securityDiv = container.querySelector('#jwt-security');
      securityDiv.classList.remove('hidden');
      securityDiv.innerHTML = `<div class="badge badge-danger" style="font-size:var(--text-sm);padding:var(--sp-2) var(--sp-3);">Verification failed</div>`;
      showToast(error.message, 'error');
    } finally {
      verifyBtn.disabled = false;
    }
  });
}


// ═══════════════════════════════════════════════════════════════════
// INIT
// ═══════════════════════════════════════════════════════════════════

export function init() {
  registerShortcuts([{ label: 'New password (Password Generator)', keys: 'space' }]);
  initHashTab();
  initEncodeTab();
  initKdfTab();
  initEncryptionTab();
  initPasswordTab();
  initUuidTab();
  initJwtTab();
}
