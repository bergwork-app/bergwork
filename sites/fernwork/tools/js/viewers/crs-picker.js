/**
 * Fernwork — CRS Picker Modal
 *
 * Lets the user tell the viewer which coordinate reference system
 * the open file is in. We need this to overlay any kind of basemap
 * (Map tiles are in WGS 84 Web Mercator, the file is usually in
 * something local like UTM 32N or British National Grid, so we need
 * a transform between the two).
 *
 * UX is deliberately minimal: a single search field. Type anything
 * — EPSG code, friendly name, country, "UTM 32" — and the matching
 * presets pop up. Press Enter to commit the top result; click any
 * row to commit it directly. If you type a numeric EPSG code we
 * don't ship a preset for, an "Use EPSG:NNNN as custom code" row
 * appears at the bottom — it round-trips through epsg.io on resolve.
 *
 * Auto-detect suggestions (based on the file's coordinate magnitudes)
 * are also surfaced as small chips above the search box so users
 * with no idea what their data is in get a one-click answer.
 */

import {
  PRESET_DEFS,
  PRESET_META,
  suggestCrsForBbox,
  utmEpsgCode,
} from '../../../assets/crs.js';

/**
 * @param {object} opts
 * @param {{minX,minY,maxX,maxY}} opts.bbox  — file bbox in source CRS (un-recentered, real-world numbers)
 * @param {string|object|null=} opts.current — currently selected spec, used to highlight the active row
 * @returns {Promise<string|object|null>}    — resolves to a CRS spec or null on cancel
 */
export function pickCrs({ bbox, current = null } = {}) {
  return new Promise((resolve) => {
    const suggestions = bbox ? suggestCrsForBbox(bbox) : [];

    // Pre-build the master row list once. Each row carries a single
    // searchable haystack string so filtering is just one substring
    // check per row — fast even for thousands of entries.
    const presetRows = Object.keys(PRESET_DEFS).map((code) => {
      const meta = PRESET_META[code] || { name: code, region: '', hint: '' };
      return {
        code,
        name: meta.name,
        region: meta.region,
        hint: meta.hint || '',
        haystack: `${code} ${meta.name} ${meta.region} ${meta.hint || ''}`.toLowerCase(),
      };
    });
    // All 60×2 UTM zones surfaced as first-class search results so
    // "UTM 32" finds zone 32, north and south. resolveCrs() handles
    // these EPSG codes (32601-32660 north, 32701-32760 south) via the
    // custom-EPSG code path automatically.
    const utmRows = [];
    for (let z = 1; z <= 60; z++) {
      for (const hemi of ['N', 'S']) {
        const code = utmEpsgCode(z, hemi);
        const name = `WGS 84 / UTM zone ${z}${hemi}`;
        const region = hemi === 'N' ? 'UTM north' : 'UTM south';
        utmRows.push({
          code,
          name,
          region,
          hint: `Zone ${z} · ${hemi === 'N' ? 'Northern' : 'Southern'} hemisphere`,
          haystack: `${code} ${name} utm zone ${z} ${hemi === 'N' ? 'north northern' : 'south southern'}`.toLowerCase(),
        });
      }
    }
    const allRows = [...presetRows, ...utmRows];

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay dxfv-modal crs-picker';
    overlay.innerHTML = `
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="crs-pick-title">
        <div class="modal-header">
          <h3 id="crs-pick-title" style="margin:0;">Coordinate system</h3>
          <button type="button" class="btn btn-ghost btn-sm" data-close aria-label="Close">×</button>
        </div>

        <div class="modal-body">
          ${suggestions.length ? `
            <div class="crs-suggest-row">
              <span class="crs-suggest-label">Suggested:</span>
              ${suggestions.slice(0, 4).map(renderSuggestionChip).join('')}
            </div>
          ` : ''}

          <input type="search" class="crs-search"
                 placeholder="Search by EPSG code, name, country (e.g. 25832, UTM 32, British, Lambert)"
                 autocomplete="off" autofocus>

          <div class="crs-results" role="listbox" aria-label="Coordinate systems">
            <!-- Filled by render() -->
          </div>
        </div>

        <div class="modal-footer">
          <button type="button" class="btn btn-ghost" data-close>Cancel</button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('open'));

    function renderSuggestionChip(s) {
      if (s.utm) {
        // We can't pre-fill a UTM zone reliably from the bbox alone,
        // so this chip just nudges the search box to "UTM" so the
        // user can pick the matching zone from the filtered list.
        return `
          <button type="button" class="crs-suggest-chip" data-search-prefill="UTM"
                  title="${escapeHtml(s.reason)}">
            UTM zone…
          </button>`;
      }
      const meta = PRESET_META[s.code];
      const name = meta ? meta.name : s.code;
      return `
        <button type="button" class="crs-suggest-chip" data-code="${escapeHtml(s.code)}"
                title="${escapeHtml(s.reason)}">
          ${escapeHtml(name)}
          <span class="crs-suggest-chip-code text-mono">${escapeHtml(s.code)}</span>
        </button>`;
    }

    function renderRow(r, isActive, isHighlighted) {
      const cls = ['crs-row'];
      if (isActive) cls.push('active');
      if (isHighlighted) cls.push('highlighted');
      return `
        <button type="button" role="option"
                class="${cls.join(' ')}"
                data-code="${escapeHtml(r.code)}">
          <span class="crs-row-name">${escapeHtml(r.name)}</span>
          <span class="crs-row-code text-mono text-sm">${escapeHtml(r.code)}</span>
          ${r.hint || r.region ? `
            <span class="crs-row-hint text-tertiary text-sm">${escapeHtml(r.hint || r.region)}</span>
          ` : ''}
        </button>`;
    }

    const search = overlay.querySelector('.crs-search');
    const results = overlay.querySelector('.crs-results');

    let highlightIdx = 0;
    let visibleRows = [];     // [{ kind: 'preset' | 'custom', code, ... }]

    function render() {
      const q = search.value.trim().toLowerCase();
      const tokens = q.split(/\s+/).filter(Boolean);

      // Match every token (AND-search) so "utm 32 north" hits the
      // ETRS89/UTM 32N preset but doesn't accidentally match "UTM
      // 33N" too.
      const filtered = tokens.length
        ? allRows.filter((r) => tokens.every((t) => r.haystack.includes(t)))
        : allRows.slice().sort((a, b) => a.region.localeCompare(b.region) || a.name.localeCompare(b.name));

      visibleRows = filtered.map((r) => ({ kind: 'preset', ...r }));

      // If the search looks like an EPSG code we don't ship, offer a
      // "Use EPSG:NNNN as custom code" affordance so users can pull
      // any code from epsg.io without leaving the picker.
      const epsgMatch = q.replace(/\s+/g, '').match(/^(?:epsg:)?(\d{3,7})$/i);
      if (epsgMatch) {
        const code = `EPSG:${epsgMatch[1]}`;
        if (!visibleRows.some((r) => r.code === code)) {
          visibleRows.push({
            kind: 'custom',
            code,
            name: `Use ${code}`,
            hint: 'Resolves the proj4 definition from epsg.io',
            haystack: code.toLowerCase(),
          });
        }
      }

      if (highlightIdx >= visibleRows.length) highlightIdx = 0;

      if (!visibleRows.length) {
        results.innerHTML = `
          <div class="crs-empty">
            No matches. Type an EPSG code (e.g. <span class="text-mono">25832</span>) to fetch from epsg.io.
          </div>`;
        return;
      }

      results.innerHTML = visibleRows.map((r, i) => {
        if (r.kind === 'custom') {
          return `
            <button type="button" role="option"
                    class="crs-row crs-row-custom${i === highlightIdx ? ' highlighted' : ''}"
                    data-code="${escapeHtml(r.code)}">
              <span class="crs-row-name">${escapeHtml(r.name)}</span>
              <span class="crs-row-code text-mono text-sm">${escapeHtml(r.code)}</span>
              <span class="crs-row-hint text-tertiary text-sm">${escapeHtml(r.hint)}</span>
            </button>`;
        }
        return renderRow(r, current === r.code, i === highlightIdx);
      }).join('');

      // Scroll the highlighted row into view (keyboard navigation).
      const hl = results.querySelector('.crs-row.highlighted');
      if (hl) hl.scrollIntoView({ block: 'nearest' });
    }
    render();

    function close(value) {
      overlay.classList.remove('open');
      setTimeout(() => overlay.remove(), 200);
      resolve(value ?? null);
    }
    overlay.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => close(null)));
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(null); });

    // ── Suggestion chips ──────────────────────────────────────────
    overlay.querySelectorAll('.crs-suggest-chip').forEach((b) => {
      if (b.dataset.code) {
        b.addEventListener('click', () => close(b.dataset.code));
      } else if (b.dataset.searchPrefill) {
        b.addEventListener('click', () => {
          search.value = b.dataset.searchPrefill;
          search.focus();
          highlightIdx = 0;
          render();
        });
      }
    });

    // ── Search input ──────────────────────────────────────────────
    search.addEventListener('input', () => { highlightIdx = 0; render(); });

    // Click any row to commit; track delegation so we don't re-bind
    // listeners on every render.
    results.addEventListener('click', (e) => {
      const row = e.target.closest('.crs-row');
      if (!row) return;
      close(row.dataset.code);
    });

    // ── Keyboard navigation ───────────────────────────────────────
    overlay.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); close(null); return; }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (visibleRows.length) { highlightIdx = (highlightIdx + 1) % visibleRows.length; render(); }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (visibleRows.length) { highlightIdx = (highlightIdx - 1 + visibleRows.length) % visibleRows.length; render(); }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const r = visibleRows[highlightIdx];
        if (r) close(r.code);
      }
    });

    setTimeout(() => search.focus(), 50);
  });
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
