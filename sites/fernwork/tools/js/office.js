/**
 * Fernwork — the sheet editor of Viewers › Tables / Sheets (tools/js/viewers/table-viewer.js mounts it).
 *
 * Built on native browser primitives so the surrounding chrome stays consistent with the rest of the Fernwork
 * design system. The XLSX/ODS reader (SheetJS) is loaded lazily.
 *
 * It ships a small in-browser spreadsheet engine with multi-cell
 * selection, a 40+ function formula evaluator (VLOOKUP, IF, COUNTIF,
 * date and text helpers, ...), per-cell number formats / borders /
 * alignment / fonts, merged cells, frozen rows + columns, drag-fill,
 * copy/paste with styles, multiple chart types, and a context menu.
 */

import {
  downloadBlob,
  readFileAsArrayBuffer,
  readFileAsText,
  readFileAsDataURL,
  getBaseName,
  getExtension
} from '../../assets/utils.js';
import { showToast } from '../../assets/toast.js';
import { ooAlert, ooConfirm, ooPrompt } from '../../assets/dialog.js';
import { iconNode } from '../../assets/icons.js';
import { assertOfficeFileSignature } from './viewers/file-validation.js';
import { maxRowWidth, parseDelimitedBytes } from './viewers/delimited-data.js';

let xlsxReady = false;
const SHEET_SNAPSHOT_TYPES = new Set(['fernwork-sheet', 'onlineoffice-sheet']);

const OFFICE_ICON_MAP = {
  'codicon-arrow-down': 'arrow-down',
  'codicon-arrow-up': 'arrow-up',
  'codicon-bookmark': 'bookmark',
  'codicon-check': 'check',
  'codicon-chevron-down': 'chevron-down',
  'codicon-chevron-up': 'chevron-up',
  'codicon-clippy': 'clipboard',
  'codicon-color-mode': 'palette',
  'codicon-comment': 'sticky-note',
  'codicon-copy': 'copy',
  'codicon-discard': 'x',
  'codicon-edit': 'pencil',
  'codicon-file': 'file',
  'codicon-file-media': 'image',
  'codicon-filter': 'filter',
  'codicon-folder-opened': 'folder-open',
  'codicon-graph': 'chart-no-axes-combined',
  'codicon-graph-line': 'chart-line',
  'codicon-layout-sidebar-right': 'panel-right',
  'codicon-library': 'library',
  'codicon-link': 'link',
  'codicon-list-tree': 'list',
  'codicon-lock': 'lock',
  'codicon-merge': 'combine',
  'codicon-newline': 'wrap-text',
  'codicon-question': 'circle-help',
  'codicon-quote': 'quote',
  'codicon-references': 'link',
  'codicon-refresh': 'refresh-cw',
  'codicon-search': 'search',
  'codicon-smiley': 'smile',
  'codicon-split-horizontal': 'split',
  'codicon-symbol-class': 'square',
  'codicon-symbol-key': 'key-round',
  'codicon-symbol-misc': 'sparkles',
  'codicon-symbol-numeric': 'list-ordered',
  'codicon-table': 'table',
  'codicon-tasklist': 'list-checks',
  'codicon-trash': 'trash-2',
  'codicon-unlock': 'unlock',
};

function normalizeOfficeIcons(root) {
  root.querySelectorAll('.codicon').forEach((glyph) => {
    const codicon = [...glyph.classList].find((name) => name.startsWith('codicon-'));
    glyph.replaceWith(iconNode(OFFICE_ICON_MAP[codicon] || 'circle'));
  });

  const iconOnly = {
    '#sheet-undo': 'undo-2',
    '#sheet-redo': 'redo-2',
    '[data-align-h="left"]': 'align-left',
    '[data-align-h="center"]': 'align-center',
    '[data-align-h="right"]': 'align-right',
    '#sheet-zoom-out, #sheet-delete-sheet': 'minus',
    '#sheet-zoom-in, #sheet-add-sheet': 'plus',
  };
  Object.entries(iconOnly).forEach(([selector, name]) => {
    root.querySelectorAll(selector).forEach((button) => button.replaceChildren(iconNode(name)));
  });
}

async function ensureXlsx() {
  if (xlsxReady) return;
  // Same SheetJS 0.18.5 the Table converter vendors — no runtime CDN, works offline.
  if (!window.XLSX) {
    const { XLSX } = await import('./converters/vendor/table-formats.js');
    window.XLSX = XLSX;
  }
  xlsxReady = true;
}

/* ================================================================== *
 * SHEETS
 * ================================================================== */

export function initSheets(containerId = 'tab-sheets', options = {}) {
  const c = document.getElementById(containerId);
  if (!c) return;

  c.innerHTML = `
    <section class="oo-workspace oo-sheet-shell" aria-label="Spreadsheet editor">
      <div class="oo-ribbon" role="toolbar" aria-label="Spreadsheet toolbar">
        <div class="oo-ribbon-tabs" role="tablist">
          <button type="button" class="oo-ribbon-tab" role="tab" data-ribbon-target="home" aria-selected="true">Home</button>
          <button type="button" class="oo-ribbon-tab" role="tab" data-ribbon-target="insert" aria-selected="false">Insert</button>
          <button type="button" class="oo-ribbon-tab" role="tab" data-ribbon-target="formulas" aria-selected="false">Formulas</button>
          <button type="button" class="oo-ribbon-tab" role="tab" data-ribbon-target="data" aria-selected="false">Data</button>
          <button type="button" class="oo-ribbon-tab" role="tab" data-ribbon-target="review" aria-selected="false">Review</button>
          <button type="button" class="oo-ribbon-tab" role="tab" data-ribbon-target="view" aria-selected="false">View</button>
          <div class="oo-ribbon-quick">
            <button type="button" class="btn btn-ghost btn-sm is-icon" id="sheet-undo" title="Undo (Ctrl+Z)">↶</button>
            <button type="button" class="btn btn-ghost btn-sm is-icon" id="sheet-redo" title="Redo (Ctrl+Y)">↷</button>
            <button type="button" class="btn btn-primary btn-sm" id="sheet-new" title="New blank workbook">New</button>
            <button type="button" class="btn btn-secondary btn-sm" id="sheet-open">Open</button>
            <select class="input-field oo-narrow-select" id="sheet-export-format" aria-label="Export format">
              <option value="xlsx">XLSX</option>
              <option value="ods">ODS</option>
              <option value="csv">CSV</option>
              <option value="tsv">TSV</option>
              <option value="json">JSON</option>
              <option value="html">HTML</option>
              <option value="snapshot">Snapshot JSON</option>
            </select>
            <button type="button" class="btn btn-primary btn-sm" id="sheet-export">Download</button>
          </div>
        </div>
        <input class="oo-file-input" id="sheet-file" type="file" accept=".xlsx,.xls,.ods,.csv,.tsv,.json,.ndjson,.jsonl,text/csv,text/tab-separated-values,application/json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,application/vnd.oasis.opendocument.spreadsheet">
        <input class="oo-file-input" id="sheet-image-file" type="file" accept="image/*">
        <div class="oo-ribbon-panels">
          <div class="oo-ribbon-panel is-active" data-ribbon-panel="home">
            <div class="oo-ribbon-group" data-label="Clipboard">
              <button type="button" class="oo-rb-big" id="sheet-paste" title="Paste">
                <span class="oo-rb-glyph"><i class="codicon codicon-clippy" aria-hidden="true"></i></span><span>Paste</span>
              </button>
              <div class="oo-rb-col">
                <button type="button" class="oo-rb-btn" id="sheet-cut" title="Cut (Ctrl+X)"><span class="oo-rb-glyph"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="3.5" cy="11.5" r="2"/><circle cx="3.5" cy="4.5" r="2"/><line x1="5" y1="6" x2="14" y2="13"/><line x1="5" y1="10" x2="14" y2="3"/></svg></span> Cut</button>
                <button type="button" class="oo-rb-btn" id="sheet-copy" title="Copy (Ctrl+C)"><span class="oo-rb-glyph"><i class="codicon codicon-copy" aria-hidden="true"></i></span> Copy</button>
                <button type="button" class="oo-rb-btn" id="sheet-clear-cell" title="Clear cell"><span class="oo-rb-glyph"><i class="codicon codicon-trash" aria-hidden="true"></i></span> Clear</button>
              </div>
            </div>
            <div class="oo-ribbon-group" data-label="Font">
              <div class="oo-rb-col">
                <div class="oo-rb-row">
                  <select class="input-field oo-medium-select" id="sheet-font" title="Font family">
                    <option value="">Font</option>
                    <option value="Geist, Inter, sans-serif">Sans</option>
                    <option value="Inter, system-ui, sans-serif">Inter</option>
                    <option value="Arial, sans-serif">Arial</option>
                    <option value="Georgia, serif">Georgia</option>
                    <option value='"Times New Roman", serif'>Times</option>
                    <option value="ui-monospace, SFMono-Regular, Menlo, monospace">Mono</option>
                  </select>
                  <select class="input-field oo-narrow-select" id="sheet-fontsize" title="Font size" >
                    <option value="">Size</option>
                    <option value="10px">10</option>
                    <option value="12px">12</option>
                    <option value="14px">14</option>
                    <option value="16px">16</option>
                    <option value="18px">18</option>
                    <option value="22px">22</option>
                    <option value="28px">28</option>
                  </select>
                </div>
                <div class="oo-rb-row">
                  <button type="button" class="oo-rb-btn is-icon" id="sheet-bold" title="Bold (Ctrl+B)"><strong>B</strong></button>
                  <button type="button" class="oo-rb-btn is-icon" id="sheet-italic" title="Italic (Ctrl+I)"><em>I</em></button>
                  <button type="button" class="oo-rb-btn is-icon" id="sheet-underline" title="Underline (Ctrl+U)"><u>U</u></button>
                  <button type="button" class="oo-rb-btn is-icon" id="sheet-strike" title="Strikethrough"><s>S</s></button>
                  <span class="oo-rb-divider"></span>
                  <label class="oo-rb-color" title="Text color"><span>A</span><span class="oo-rb-color-bar" id="sheet-color-bar"></span><input type="color" id="sheet-color" value="#171717"></label>
                  <label class="oo-rb-color" title="Fill color" style="color:#fef08a;"><span>▮</span><span class="oo-rb-color-bar" id="sheet-fill-bar"></span><input type="color" id="sheet-fill" value="#fef08a"></label>
                </div>
              </div>
            </div>
            <div class="oo-ribbon-group" data-label="Alignment">
              <div class="oo-rb-col">
                <div class="oo-rb-row">
                  <button type="button" class="oo-rb-btn is-icon" data-align-v="top" title="Top">⤒</button>
                  <button type="button" class="oo-rb-btn is-icon" data-align-v="middle" title="Middle">↔</button>
                  <button type="button" class="oo-rb-btn is-icon" data-align-v="bottom" title="Bottom">⤓</button>
                  <span class="oo-rb-divider"></span>
                  <button type="button" class="oo-rb-btn" id="sheet-wrap-toggle" title="Wrap text"><span class="oo-rb-glyph"><i class="codicon codicon-newline" aria-hidden="true"></i></span> Wrap</button>
                </div>
                <div class="oo-rb-row">
                  <button type="button" class="oo-rb-btn is-icon" data-align-h="left" title="Left align">⟸</button>
                  <button type="button" class="oo-rb-btn is-icon" data-align-h="center" title="Center">≡</button>
                  <button type="button" class="oo-rb-btn is-icon" data-align-h="right" title="Right align">⟹</button>
                  <span class="oo-rb-divider"></span>
                  <button type="button" class="oo-rb-btn" id="sheet-merge" title="Merge cells"><span class="oo-rb-glyph"><i class="codicon codicon-merge" aria-hidden="true"></i></span> Merge</button>
                  <button type="button" class="oo-rb-btn is-icon" id="sheet-unmerge" title="Unmerge">⤨</button>
                </div>
              </div>
            </div>
            <div class="oo-ribbon-group" data-label="Number">
              <div class="oo-rb-col">
                <select class="input-field oo-medium-select" id="sheet-number-format" title="Number format">
                  <option value="">Auto</option>
                  <option value="number">1,234.56</option>
                  <option value="integer">1,234</option>
                  <option value="currency">$1,234.56</option>
                  <option value="eur">€1.234,56</option>
                  <option value="percent">12.34%</option>
                  <option value="scientific">1.23E+3</option>
                  <option value="date">2026-04-25</option>
                  <option value="time">14:30</option>
                  <option value="datetime">2026-04-25 14:30</option>
                  <option value="text">Plain text</option>
                </select>
                <div class="oo-rb-row">
                  <button type="button" class="oo-rb-btn is-icon" data-fmt="currency" title="Format as currency">$</button>
                  <button type="button" class="oo-rb-btn is-icon" data-fmt="percent" title="Format as percent">%</button>
                  <span class="oo-rb-divider"></span>
                  <button type="button" class="oo-rb-btn is-icon" id="sheet-decimal-add" title="Increase decimals">+.0</button>
                  <button type="button" class="oo-rb-btn is-icon" id="sheet-decimal-sub" title="Decrease decimals">−.0</button>
                </div>
              </div>
            </div>
            <div class="oo-ribbon-group" data-label="Cells">
              <div class="oo-rb-col">
                <div class="oo-rb-row">
                  <select class="input-field oo-narrow-select" id="sheet-border-side" title="Borders" >
                    <option value="all">All</option>
                    <option value="outer">Outer</option>
                    <option value="top">Top</option>
                    <option value="right">Right</option>
                    <option value="bottom">Bottom</option>
                    <option value="left">Left</option>
                    <option value="none">None</option>
                  </select>
                  <button type="button" class="oo-rb-btn" id="sheet-border-apply"><span class="oo-rb-glyph"><i class="codicon codicon-table" aria-hidden="true"></i></span> Apply</button>
                </div>
                <div class="oo-rb-row">
                  <button type="button" class="oo-rb-btn is-icon" id="sheet-add-row" title="Insert row">+R</button>
                  <button type="button" class="oo-rb-btn is-icon" id="sheet-add-col" title="Insert column">+C</button>
                  <button type="button" class="oo-rb-btn is-icon" id="sheet-del-row" title="Delete row">−R</button>
                  <button type="button" class="oo-rb-btn is-icon" id="sheet-del-col" title="Delete column">−C</button>
                </div>
              </div>
            </div>
          </div>
          <div class="oo-ribbon-panel" data-ribbon-panel="insert">
            <div class="oo-ribbon-group" data-label="Tables">
              <button type="button" class="oo-rb-big" id="sheet-as-table"><span class="oo-rb-glyph"><i class="codicon codicon-table" aria-hidden="true"></i></span><span>Format table</span></button>
            </div>
            <div class="oo-ribbon-group" data-label="Charts">
              <button type="button" class="oo-rb-big" id="sheet-chart"><span class="oo-rb-glyph"><i class="codicon codicon-graph" aria-hidden="true"></i></span><span>Insert chart</span></button>
              <div class="oo-rb-col">
                <select class="input-field oo-medium-select" id="sheet-chart-type" title="Chart type">
                  <option value="bar">Bar</option>
                  <option value="column">Column</option>
                  <option value="line">Line</option>
                  <option value="area">Area</option>
                  <option value="pie">Pie</option>
                  <option value="scatter">Scatter</option>
                </select>
              </div>
            </div>
            <div class="oo-ribbon-group" data-label="Illustrations">
              <div class="oo-rb-col">
                <button type="button" class="oo-rb-btn is-wide" id="sheet-image"><span class="oo-rb-glyph"><i class="codicon codicon-file-media" aria-hidden="true"></i></span> Image</button>
                <button type="button" class="oo-rb-btn is-wide" id="sheet-shape"><span class="oo-rb-glyph"><i class="codicon codicon-symbol-class" aria-hidden="true"></i></span> Shape</button>
              </div>
            </div>
            <div class="oo-ribbon-group" data-label="Links">
              <div class="oo-rb-col">
                <button type="button" class="oo-rb-btn is-wide" id="sheet-link"><span class="oo-rb-glyph"><i class="codicon codicon-link" aria-hidden="true"></i></span> Hyperlink</button>
                <button type="button" class="oo-rb-btn is-wide" id="sheet-comment"><span class="oo-rb-glyph"><i class="codicon codicon-comment" aria-hidden="true"></i></span> Comment</button>
              </div>
            </div>
            <div class="oo-ribbon-group" data-label="Sparklines">
              <div class="oo-rb-col">
                <div class="oo-rb-row">
                  <button type="button" class="oo-rb-btn" id="sheet-sparkline-line"><span class="oo-rb-glyph"><i class="codicon codicon-graph-line" aria-hidden="true"></i></span> Line</button>
                  <button type="button" class="oo-rb-btn" id="sheet-sparkline-bar"><span class="oo-rb-glyph"><i class="codicon codicon-graph" aria-hidden="true"></i></span> Bar</button>
                </div>
                <button type="button" class="oo-rb-btn is-wide" id="sheet-sparkline-clear"><span class="oo-rb-glyph"><i class="codicon codicon-trash" aria-hidden="true"></i></span> Clear sparklines</button>
              </div>
            </div>
          </div>
          <div class="oo-ribbon-panel" data-ribbon-panel="formulas">
            <div class="oo-ribbon-group" data-label="AutoSum">
              <button type="button" class="oo-rb-big" data-fn="SUM"><span class="oo-rb-glyph"><svg viewBox="0 0 16 16" fill="currentColor" stroke="none"><text x="8" y="13" font-size="13" font-family="serif" text-anchor="middle">Σ</text></svg></span><span>Sum</span></button>
              <div class="oo-rb-col">
                <button type="button" class="oo-rb-btn is-wide" data-fn="AVERAGE"><span class="oo-rb-glyph"><svg viewBox="0 0 16 16" fill="currentColor" stroke="none"><text x="8" y="13" font-size="12" font-family="serif" text-anchor="middle">μ</text></svg></span> Average</button>
                <button type="button" class="oo-rb-btn is-wide" data-fn="MIN"><span class="oo-rb-glyph"><i class="codicon codicon-chevron-down" aria-hidden="true"></i></span> Min</button>
                <button type="button" class="oo-rb-btn is-wide" data-fn="MAX"><span class="oo-rb-glyph"><i class="codicon codicon-chevron-up" aria-hidden="true"></i></span> Max</button>
              </div>
              <div class="oo-rb-col">
                <button type="button" class="oo-rb-btn is-wide" data-fn="COUNT"><span class="oo-rb-glyph"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="2" width="10" height="12" rx="1"/><text x="8" y="11" font-size="5" font-family="sans-serif" text-anchor="middle" fill="currentColor" stroke="none">#</text></svg></span> Count</button>
              </div>
            </div>
            <div class="oo-ribbon-group" data-label="Function library">
              <div class="oo-rb-col">
              <select class="input-field oo-wide-select" id="sheet-fn-picker" title="Function library">
                <option value="">Insert function…</option>
                <optgroup label="Math &amp; Trig">
                  <option value="SUM">SUM</option><option value="SUMSQ">SUMSQ</option><option value="ABS">ABS</option>
                  <option value="ROUND">ROUND</option><option value="ROUNDUP">ROUNDUP</option><option value="ROUNDDOWN">ROUNDDOWN</option>
                  <option value="INT">INT</option><option value="MOD">MOD</option><option value="POWER">POWER</option><option value="SQRT">SQRT</option>
                  <option value="EXP">EXP</option><option value="LN">LN</option><option value="LOG">LOG</option><option value="LOG10">LOG10</option>
                  <option value="SIN">SIN</option><option value="COS">COS</option><option value="TAN">TAN</option>
                  <option value="DEGREES">DEGREES</option><option value="RADIANS">RADIANS</option>
                  <option value="RAND">RAND</option><option value="RANDBETWEEN">RANDBETWEEN</option><option value="PI">PI</option>
                </optgroup>
                <optgroup label="Statistical">
                  <option value="AVERAGE">AVERAGE</option><option value="MEDIAN">MEDIAN</option><option value="MODE">MODE</option>
                  <option value="STDEV">STDEV</option><option value="VAR">VAR</option>
                  <option value="MIN">MIN</option><option value="MAX">MAX</option>
                  <option value="COUNT">COUNT</option><option value="COUNTA">COUNTA</option><option value="COUNTBLANK">COUNTBLANK</option>
                  <option value="COUNTIF">COUNTIF</option><option value="COUNTIFS">COUNTIFS</option>
                  <option value="SUMIF">SUMIF</option><option value="SUMIFS">SUMIFS</option><option value="AVERAGEIF">AVERAGEIF</option>
                </optgroup>
                <optgroup label="Logical">
                  <option value="IF">IF</option><option value="IFS">IFS</option><option value="IFERROR">IFERROR</option><option value="IFNA">IFNA</option>
                  <option value="AND">AND</option><option value="OR">OR</option><option value="NOT">NOT</option><option value="XOR">XOR</option>
                  <option value="TRUE">TRUE</option><option value="FALSE">FALSE</option>
                </optgroup>
                <optgroup label="Lookup &amp; Reference">
                  <option value="VLOOKUP">VLOOKUP</option><option value="HLOOKUP">HLOOKUP</option><option value="XLOOKUP">XLOOKUP</option>
                  <option value="INDEX">INDEX</option><option value="MATCH">MATCH</option>
                  <option value="ROW">ROW</option><option value="COLUMN">COLUMN</option><option value="ROWS">ROWS</option><option value="COLUMNS">COLUMNS</option>
                  <option value="INDIRECT">INDIRECT</option>
                </optgroup>
                <optgroup label="Text">
                  <option value="CONCAT">CONCAT</option><option value="TEXTJOIN">TEXTJOIN</option>
                  <option value="LEFT">LEFT</option><option value="RIGHT">RIGHT</option><option value="MID">MID</option>
                  <option value="LEN">LEN</option><option value="UPPER">UPPER</option><option value="LOWER">LOWER</option>
                  <option value="PROPER">PROPER</option><option value="TRIM">TRIM</option><option value="REPT">REPT</option>
                  <option value="SUBSTITUTE">SUBSTITUTE</option><option value="REPLACE">REPLACE</option>
                  <option value="FIND">FIND</option><option value="SEARCH">SEARCH</option>
                  <option value="VALUE">VALUE</option><option value="TEXT">TEXT</option>
                </optgroup>
                <optgroup label="Date &amp; Time">
                  <option value="NOW">NOW</option><option value="TODAY">TODAY</option><option value="DATE">DATE</option>
                  <option value="YEAR">YEAR</option><option value="MONTH">MONTH</option><option value="DAY">DAY</option>
                  <option value="HOUR">HOUR</option><option value="MINUTE">MINUTE</option><option value="SECOND">SECOND</option>
                  <option value="WEEKDAY">WEEKDAY</option><option value="DAYS">DAYS</option><option value="EOMONTH">EOMONTH</option>
                  <option value="NETWORKDAYS">NETWORKDAYS</option>
                </optgroup>
                <optgroup label="Financial">
                  <option value="PMT">PMT</option><option value="FV">FV</option><option value="PV">PV</option><option value="NPV">NPV</option>
                </optgroup>
                <optgroup label="Information">
                  <option value="ISBLANK">ISBLANK</option><option value="ISERROR">ISERROR</option><option value="ISNUMBER">ISNUMBER</option>
                  <option value="ISTEXT">ISTEXT</option><option value="ISLOGICAL">ISLOGICAL</option>
                  <option value="ISEVEN">ISEVEN</option><option value="ISODD">ISODD</option>
                </optgroup>
              </select>
              <button type="button" class="oo-rb-btn" id="sheet-fn-help"><span class="oo-rb-glyph"><i class="codicon codicon-question" aria-hidden="true"></i></span> Help</button>
              </div>
            </div>
            <div class="oo-ribbon-group" data-label="Names">
              <div class="oo-rb-col">
                <button type="button" class="oo-rb-btn is-wide" id="sheet-name-define"><span class="oo-rb-glyph"><i class="codicon codicon-symbol-key" aria-hidden="true"></i></span> Define</button>
                <button type="button" class="oo-rb-btn is-wide" id="sheet-name-list"><span class="oo-rb-glyph"><i class="codicon codicon-list-tree" aria-hidden="true"></i></span> Manage</button>
              </div>
            </div>
            <div class="oo-ribbon-group" data-label="Calculation">
              <button type="button" class="oo-rb-big" id="sheet-recalc"><span class="oo-rb-glyph"><i class="codicon codicon-refresh" aria-hidden="true"></i></span><span>Recalculate</span></button>
            </div>
          </div>
          <div class="oo-ribbon-panel" data-ribbon-panel="data">
            <div class="oo-ribbon-group" data-label="Sort &amp; Filter">
              <div class="oo-rb-col">
                <div class="oo-rb-row">
                  <button type="button" class="oo-rb-btn" id="sheet-sort-asc"><span class="oo-rb-glyph"><i class="codicon codicon-arrow-down" aria-hidden="true"></i></span> A→Z</button>
                  <button type="button" class="oo-rb-btn" id="sheet-sort-desc"><span class="oo-rb-glyph"><i class="codicon codicon-arrow-up" aria-hidden="true"></i></span> Z→A</button>
                </div>
                <div class="oo-rb-row">
                  <button type="button" class="oo-rb-btn" id="sheet-filter"><span class="oo-rb-glyph"><i class="codicon codicon-filter" aria-hidden="true"></i></span> Filter</button>
                  <button type="button" class="oo-rb-btn" id="sheet-clear-filter"><span class="oo-rb-glyph"><i class="codicon codicon-trash" aria-hidden="true"></i></span> Clear</button>
                </div>
              </div>
            </div>
            <div class="oo-ribbon-group" data-label="Data Tools">
              <div class="oo-rb-col">
                <button type="button" class="oo-rb-btn is-wide" id="sheet-validate"><span class="oo-rb-glyph"><i class="codicon codicon-check" aria-hidden="true"></i></span> Data list</button>
                <button type="button" class="oo-rb-btn is-wide" id="sheet-conditional"><span class="oo-rb-glyph"><i class="codicon codicon-layout-sidebar-right" aria-hidden="true"></i></span> Conditional…</button>
              </div>
              <div class="oo-rb-col">
                <button type="button" class="oo-rb-btn is-wide" id="sheet-dedup"><span class="oo-rb-glyph"><i class="codicon codicon-list-tree" aria-hidden="true"></i></span> Remove dupes</button>
                <button type="button" class="oo-rb-btn is-wide" id="sheet-text-to-cols"><span class="oo-rb-glyph"><i class="codicon codicon-split-horizontal" aria-hidden="true"></i></span> Text to cols</button>
              </div>
            </div>
            <div class="oo-ribbon-group" data-label="Data Analysis">
              <div class="oo-rb-col">
                <button type="button" class="oo-rb-btn is-wide" id="sheet-analyze"><span class="oo-rb-glyph"><svg viewBox="0 0 16 16" fill="currentColor" stroke="none"><text x="8" y="13" font-size="13" font-family="serif" text-anchor="middle">Σ</text></svg></span> Quick analysis</button>
                <button type="button" class="oo-rb-btn is-wide" id="sheet-pivot"><span class="oo-rb-glyph"><i class="codicon codicon-symbol-misc" aria-hidden="true"></i></span> Pivot summary</button>
              </div>
            </div>
            <div class="oo-ribbon-group" data-label="Get External">
              <div class="oo-rb-col">
                <button type="button" class="oo-rb-btn is-wide" id="sheet-open-2"><span class="oo-rb-glyph"><i class="codicon codicon-folder-opened" aria-hidden="true"></i></span> Open file</button>
                <button type="button" class="oo-rb-btn is-wide" id="sheet-paste-table"><span class="oo-rb-glyph"><i class="codicon codicon-clippy" aria-hidden="true"></i></span> Paste table</button>
              </div>
            </div>
          </div>
          <div class="oo-ribbon-panel" data-ribbon-panel="review">
            <div class="oo-ribbon-group" data-label="Find">
              <div class="oo-rb-col">
                <input class="input-field" id="sheet-find" type="search" placeholder="Find" style="width:160px;">
                <input class="input-field" id="sheet-replace" type="text" placeholder="Replace with" style="width:160px;">
              </div>
              <div class="oo-rb-col">
                <button type="button" class="oo-rb-btn" id="sheet-find-next"><span class="oo-rb-glyph"><i class="codicon codicon-search" aria-hidden="true"></i></span> Next</button>
                <button type="button" class="oo-rb-btn" id="sheet-replace-all"><span class="oo-rb-glyph"><i class="codicon codicon-refresh" aria-hidden="true"></i></span> All</button>
              </div>
            </div>
            <div class="oo-ribbon-group" data-label="Comments">
              <div class="oo-rb-col">
                <button type="button" class="oo-rb-btn is-wide" id="sheet-comment-2"><span class="oo-rb-glyph"><i class="codicon codicon-comment" aria-hidden="true"></i></span> Add comment</button>
                <button type="button" class="oo-rb-btn is-wide" id="sheet-comment-clear"><span class="oo-rb-glyph"><i class="codicon codicon-trash" aria-hidden="true"></i></span> Clear all</button>
              </div>
            </div>
            <div class="oo-ribbon-group" data-label="Protection">
              <div class="oo-rb-col">
                <button type="button" class="oo-rb-btn is-wide" id="sheet-lock"><span class="oo-rb-glyph"><i class="codicon codicon-lock" aria-hidden="true"></i></span> Lock cells</button>
                <button type="button" class="oo-rb-btn is-wide" id="sheet-unlock"><span class="oo-rb-glyph"><i class="codicon codicon-unlock" aria-hidden="true"></i></span> Unlock</button>
              </div>
            </div>
          </div>
          <div class="oo-ribbon-panel" data-ribbon-panel="view">
            <div class="oo-ribbon-group" data-label="Zoom">
              <div class="oo-rb-col">
                <div class="oo-rb-row">
                  <button type="button" class="oo-rb-btn is-icon" id="sheet-zoom-out" title="Zoom out">−</button>
                  <button type="button" class="oo-rb-btn" id="sheet-zoom-reset">100%</button>
                  <button type="button" class="oo-rb-btn is-icon" id="sheet-zoom-in" title="Zoom in">+</button>
                </div>
                <button type="button" class="oo-rb-btn is-wide" id="sheet-print"><span class="oo-rb-glyph"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="4,6 4,2 12,2 12,6"/><rect x="2" y="6" width="12" height="6" rx="1"/><rect x="4" y="10" width="8" height="4"/><circle cx="12" cy="8" r="0.5" fill="currentColor"/></svg></span> Print</button>
              </div>
            </div>
            <div class="oo-ribbon-group" data-label="Show">
              <div class="oo-rb-col">
                <label class="oo-rb-inline"><input type="checkbox" id="sheet-show-grid" checked> Gridlines</label>
                <label class="oo-rb-inline"><input type="checkbox" id="sheet-show-headings" checked> Headings</label>
              </div>
            </div>
            <div class="oo-ribbon-group" data-label="Window">
              <div class="oo-rb-col">
                <button type="button" class="oo-rb-btn is-wide" id="sheet-freeze-row"><span class="oo-rb-glyph"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3h7l3 3v3"/><path d="M3 13h10"/><path d="M5 11l3-3-3-3"/><path d="M11 8H5"/></svg></span> Freeze row</button>
                <button type="button" class="oo-rb-btn is-wide" id="sheet-freeze-col"><span class="oo-rb-glyph"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2" y="2" width="12" height="12"/><line x1="6" y1="2" x2="6" y2="14" stroke-width="1.8"/></svg></span> Freeze col</button>
                <button type="button" class="oo-rb-btn is-wide" id="sheet-unfreeze"><span class="oo-rb-glyph"><i class="codicon codicon-discard" aria-hidden="true"></i></span> Unfreeze</button>
              </div>
            </div>
            <div class="oo-ribbon-group" data-label="Sheets">
              <div class="oo-rb-col">
                <div class="oo-rb-row">
                  <button type="button" class="oo-rb-btn is-icon" id="sheet-add-sheet" title="Add sheet">+</button>
                  <button type="button" class="oo-rb-btn is-icon" id="sheet-delete-sheet" title="Delete sheet">−</button>
                </div>
                <button type="button" class="oo-rb-btn is-wide" id="sheet-rename-sheet"><span class="oo-rb-glyph"><i class="codicon codicon-edit" aria-hidden="true"></i></span> Rename</button>
                <button type="button" class="oo-rb-btn is-wide" id="sheet-duplicate-sheet"><span class="oo-rb-glyph"><i class="codicon codicon-copy" aria-hidden="true"></i></span> Duplicate</button>
              </div>
            </div>
            <div class="oo-ribbon-group" data-label="Numbers">
              <div class="oo-rb-col">
                <label class="oo-rb-inline" for="sheet-decimal">Decimal</label>
                <select class="input-field oo-medium-select" id="sheet-decimal" title="Decimal separator for showing and typing numbers">
                  <option value="point">Point · 1,234.5</option>
                  <option value="comma">Comma · 1.234,5</option>
                </select>
              </div>
            </div>
            <div class="oo-ribbon-group" data-label="Theme">
              <button type="button" class="oo-rb-big" id="sheet-toggle-theme"><span class="oo-rb-glyph"><i class="codicon codicon-color-mode" aria-hidden="true"></i></span><span>Toggle</span></button>
            </div>
          </div>
        </div>
      </div>
      <div class="oo-sheet-tabs" id="sheet-tabs"></div>
      <div class="oo-formula-bar">
        <span class="oo-cell-ref" id="sheet-active-cell">A1</span>
        <span class="oo-formula-prefix">fx</span>
        <input class="input-field" id="sheet-formula" type="text" placeholder='Cell value or formula, e.g. =SUM(A1:A10)'>
      </div>
      <div class="oo-sheet-wrap" id="sheet-wrap"></div>
      <div class="oo-statusbar">
        <span id="sheet-status">Local workbook</span>
        <span id="sheet-selection-stats"></span>
      </div>
    </section>
  `;
  normalizeOfficeIcons(c);

  /* ---- DOM refs ---- */
  const fileInput = c.querySelector('#sheet-file');
  const tabsEl = c.querySelector('#sheet-tabs');
  const wrap = c.querySelector('#sheet-wrap');
  const status = c.querySelector('#sheet-status');
  const selectionStats = c.querySelector('#sheet-selection-stats');
  const activeCellEl = c.querySelector('#sheet-active-cell');
  const formulaInput = c.querySelector('#sheet-formula');
  const sheetImageInput = c.querySelector('#sheet-image-file');

  /* ---- State ---- */
  let workbookName = 'workbook';
  let sheets = [createBlankSheet('Sheet1', 30, 12)];
  let activeSheet = 0;
  let activeCell = { row: 0, col: 0 };
  let selection = { start: { row: 0, col: 0 }, end: { row: 0, col: 0 } };
  let activeFilter = null;
  let clipboard = null; // { rows: [[{value,style,...}]], rowCount, colCount, cut }
  const undoStack = [];
  const redoStack = [];
  const STACK_LIMIT = 60;
  // Every undo step is a full copy of the workbook (≈ 9 MB for 150 000 rows × 5 columns): the copies share a budget,
  // the oldest go first, the current state and one undo step always stay.
  const HISTORY_BUDGET_CHARS = 40_000_000;
  let sheetZoom = 1;
  let importNote = '';
  // How the opened CSV/TSV was written ({ delimiter, bom, eol }): saving as CSV or TSV writes the same dialect back.
  let csvDialect = null;
  // Edits since the last open, New or export: they are kept in this browser (options.onEdited) and an open asks first.
  let unsavedEdits = false;
  let editedSaveTimer = 0;
  let virtualWindowStart = 0;
  let sheetChangedSinceRender = false;
  let virtualWindowSheet = 0;
  let virtualScrollFrame = 0;
  let sheetOpenSequence = 0;
  const VIRTUAL_ROW_LIMIT = 1000;
  const VIRTUAL_WINDOW_SIZE = 180;
  const VIRTUAL_OVERSCAN = 30;
  const VIRTUAL_ROW_HEIGHT = 30;
  // G5: numbers use a decimal point (1,234.5) unless the user explicitly picked the decimal comma (View ›
  // Numbers). The choice is remembered; the browser locale is never consulted.
  let usesDecimalComma = readSheetDecimalComma();
  let numberLocale = usesDecimalComma ? 'de-DE' : 'en-US';

  const updateSheetZoomLabel = () => {
    const reset = c.querySelector('#sheet-zoom-reset');
    if (reset) reset.textContent = `${Math.round(sheetZoom * 100)}%`;
  };
  const applySheetZoom = () => {
    const layer = wrap.querySelector('.oo-sheet-zoom-layer');
    if (!layer) {
      updateSheetZoomLabel();
      return;
    }
    layer.style.zoom = String(sheetZoom);
    layer.style.setProperty('--sheet-zoom', String(sheetZoom));
    updateSheetZoomLabel();
  };
  const setSheetZoom = (nextZoom, anchor = null) => {
    const previousZoom = sheetZoom;
    const next = Math.min(2.5, Math.max(0.3, Number(nextZoom) || 1));
    if (Math.abs(next - previousZoom) < 0.001) return;
    const anchorX = anchor?.x ?? Math.round(wrap.clientWidth / 2);
    const anchorY = anchor?.y ?? Math.round(wrap.clientHeight / 2);
    const contentX = (wrap.scrollLeft + anchorX) / previousZoom;
    const contentY = (wrap.scrollTop + anchorY) / previousZoom;
    sheetZoom = Math.abs(next - 1) < 0.01 ? 1 : next;
    applySheetZoom();
    wrap.scrollLeft = Math.max(0, contentX * sheetZoom - anchorX);
    wrap.scrollTop = Math.max(0, contentY * sheetZoom - anchorY);
  };

  renderWorkbook();
  pushHistory();

  wrap.addEventListener('scroll', () => {
    if ((sheets[activeSheet]?.rows.length || 0) <= VIRTUAL_ROW_LIMIT || virtualScrollFrame) return;
    virtualScrollFrame = requestAnimationFrame(() => {
      virtualScrollFrame = 0;
      const maximum = Math.max(0, sheets[activeSheet].rows.length - VIRTUAL_WINDOW_SIZE);
      const next = Math.min(maximum, Math.max(0,
        Math.floor(wrap.scrollTop / Math.max(1, VIRTUAL_ROW_HEIGHT * sheetZoom)) - VIRTUAL_OVERSCAN
      ));
      if (Math.abs(next - virtualWindowStart) < VIRTUAL_OVERSCAN) return;
      virtualWindowStart = next;
      // A new window of rows replaces the focused cell's node: give the focus back to the active cell if it is drawn.
      const hadCellFocus = wrap.contains(document.activeElement);
      renderActiveSheet(true);
      if (hadCellFocus) wrap.querySelector(`.oo-sheet-cell[data-row="${activeCell.row}"][data-col="${activeCell.col}"]`)?.focus({ preventScroll: true });
    });
  }, { passive: true });

  /* ---- File ops ---- */
  c.querySelector('#sheet-new').addEventListener('click', async () => {
    const ok = await ooConfirm({
      title: 'New workbook',
      message: 'Create a new blank workbook? Unsaved changes will be lost.',
      confirmLabel: 'New workbook',
      destructive: true,
    });
    if (!ok) return;
    sheetOpenSequence += 1;
    workbookName = 'workbook';
    window.clearTimeout(editedSaveTimer);
    options.onNew?.();
    sheets = [createBlankSheet('Sheet1', 30, 12)];
    activeSheet = 0;
    resetWorkbookUiState();
    setActiveCell(0, 0);
    renderWorkbook();
    resetHistory();
  });
  c.querySelector('#sheet-open').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) await openSheetFile(file);
  });
  document.addEventListener('oo-open-file-sheets', async (event) => {
    const file = event.detail?.file;
    if (file) await openSheetFile(file);
  });
  c.querySelector('#sheet-print').addEventListener('click', () => printActiveViewer());
  const decimalSelect = c.querySelector('#sheet-decimal');
  decimalSelect.value = usesDecimalComma ? 'comma' : 'point';
  decimalSelect.addEventListener('change', () => {
    usesDecimalComma = decimalSelect.value === 'comma';
    numberLocale = usesDecimalComma ? 'de-DE' : 'en-US';
    writeSheetDecimalComma(usesDecimalComma);
    renderWorkbook();
  });
  c.querySelector('#sheet-export').addEventListener('click', exportSheet);

  /* ---- History ---- */
  c.querySelector('#sheet-undo').addEventListener('click', undo);
  c.querySelector('#sheet-redo').addEventListener('click', redo);

  /* ---- Clipboard ---- */
  c.querySelector('#sheet-copy').addEventListener('click', () => copySelection(false));
  c.querySelector('#sheet-cut').addEventListener('click', () => copySelection(true));
  c.querySelector('#sheet-paste').addEventListener('click', () => pasteClipboard());
  c.querySelector('#sheet-clear-cell').addEventListener('click', () => {
    forEachInSelection((row, col) => setRawValue(row, col, ''));
    renderActiveSheet(); pushHistory();
  });

  /* ---- Cells (rows/cols) ---- */
  c.querySelector('#sheet-add-row').addEventListener('click', () => insertRowAt(activeCell.row + 1));
  c.querySelector('#sheet-add-col').addEventListener('click', () => insertColAt(activeCell.col + 1));
  c.querySelector('#sheet-del-row').addEventListener('click', () => deleteRowAt(activeCell.row));
  c.querySelector('#sheet-del-col').addEventListener('click', () => deleteColAt(activeCell.col));
  c.querySelector('#sheet-merge').addEventListener('click', mergeSelection);
  c.querySelector('#sheet-unmerge').addEventListener('click', unmergeSelection);

  /* ---- Font ---- */
  c.querySelector('#sheet-font').addEventListener('change', (e) => { applyStyle({ fontFamily: e.target.value }); e.target.value = ''; });
  c.querySelector('#sheet-fontsize').addEventListener('change', (e) => { applyStyle({ fontSize: e.target.value }); e.target.value = ''; });
  c.querySelector('#sheet-bold').addEventListener('click', () => toggleStyleFlag('bold'));
  c.querySelector('#sheet-italic').addEventListener('click', () => toggleStyleFlag('italic'));
  c.querySelector('#sheet-underline').addEventListener('click', () => toggleStyleFlag('underline'));
  c.querySelector('#sheet-color').addEventListener('input', (e) => applyStyle({ color: e.target.value }));
  c.querySelector('#sheet-fill').addEventListener('input', (e) => applyStyle({ background: e.target.value }));

  /* ---- Align ---- */
  c.querySelectorAll('[data-align-h]').forEach((btn) => btn.addEventListener('click', () => applyStyle({ alignH: btn.dataset.alignH })));
  c.querySelectorAll('[data-align-v]').forEach((btn) => btn.addEventListener('click', () => applyStyle({ alignV: btn.dataset.alignV })));
  c.querySelector('#sheet-wrap-toggle').addEventListener('click', () => toggleStyleFlag('wrap'));

  /* ---- Borders ---- */
  c.querySelector('#sheet-border-apply').addEventListener('click', () => {
    const side = c.querySelector('#sheet-border-side').value;
    applyBorders(side);
  });

  /* ---- Number format ---- */
  c.querySelector('#sheet-number-format').addEventListener('change', (e) => {
    forEachInSelection((row, col) => {
      const style = getCellStyle(row, col);
      if (e.target.value) style.numberFormat = e.target.value; else delete style.numberFormat;
      setCellStyle(row, col, style);
    });
    renderActiveSheet(); pushHistory();
  });

  /* ---- Insert ---- */
  c.querySelector('#sheet-link').addEventListener('click', async () => {
    const url = await ooPrompt({
      title: 'Hyperlink',
      message: 'URL for the selected cell(s):',
      defaultValue: 'https://',
      placeholder: 'https://example.com',
      confirmLabel: 'Link cells',
    });
    if (!url) return;
    forEachInSelection((row, col) => {
      const sheet = sheets[activeSheet];
      sheet.hyperlinks = sheet.hyperlinks || {};
      sheet.hyperlinks[cellKey(row, col)] = url;
    });
    renderActiveSheet(); pushHistory();
  });
  c.querySelector('#sheet-image').addEventListener('click', () => sheetImageInput.click());
  sheetImageInput.addEventListener('change', async () => {
    const file = sheetImageInput.files?.[0];
    sheetImageInput.value = '';
    if (!file) return;
    const dataUrl = await readFileAsDataURL(file);
    const sheet = sheets[activeSheet];
    sheet.images = sheet.images || [];
    sheet.images.push({ row: activeCell.row, col: activeCell.col, src: dataUrl, name: file.name });
    setRawValue(activeCell.row, activeCell.col, `[image: ${file.name}]`);
    renderActiveSheet(); pushHistory();
  });
  c.querySelector('#sheet-comment').addEventListener('click', async () => {
    const sheet = sheets[activeSheet];
    const key = cellKey(activeCell.row, activeCell.col);
    const comment = await ooPrompt({
      title: 'Cell comment',
      message: `Comment for ${columnName(activeCell.col)}${activeCell.row + 1}:`,
      defaultValue: sheet.comments?.[key] || '',
      multiline: true,
      confirmLabel: 'Save comment',
    });
    if (comment == null) return;
    sheet.comments = sheet.comments || {};
    if (comment.trim()) sheet.comments[key] = comment.trim();
    else delete sheet.comments[key];
    renderActiveSheet(); pushHistory();
  });
  c.querySelector('#sheet-chart').addEventListener('click', insertChartFromSelection);

  /* ---- Data ---- */
  c.querySelector('#sheet-validate').addEventListener('click', async () => {
    const values = await ooPrompt({
      title: 'Data validation',
      message: 'Allowed values (comma separated). Leave blank to clear.',
      placeholder: 'apple, banana, cherry',
      confirmLabel: 'Apply validation',
    });
    if (values == null) return;
    forEachInSelection((row, col) => {
      const sheet = sheets[activeSheet];
      sheet.validations = sheet.validations || {};
      const key = cellKey(row, col);
      if (values && values.trim()) sheet.validations[key] = values.split(',').map((v) => v.trim()).filter(Boolean);
      else delete sheet.validations[key];
    });
    renderActiveSheet(); pushHistory();
  });
  c.querySelector('#sheet-conditional').addEventListener('click', async () => {
    const contains = await ooPrompt({
      title: 'Conditional highlight',
      message: `Highlight cells in column ${columnName(activeCell.col)} containing:`,
      placeholder: 'text to match',
      confirmLabel: 'Next',
    });
    if (!contains) return;
    const color = (await ooPrompt({
      title: 'Conditional highlight',
      message: 'Highlight color (CSS color or hex):',
      defaultValue: '#fef3c7',
      type: 'color',
      confirmLabel: 'Apply highlight',
    })) || '#fef3c7';
    const sheet = sheets[activeSheet];
    sheet.conditionalRules = sheet.conditionalRules || [];
    sheet.conditionalRules.push({ col: activeCell.col, contains, background: color });
    renderActiveSheet(); pushHistory();
  });
  c.querySelector('#sheet-filter').addEventListener('click', async () => {
    const contains = await ooPrompt({
      title: 'Filter rows',
      message: `Show only rows where column ${columnName(activeCell.col)} contains:`,
      placeholder: 'text to match',
      confirmLabel: 'Apply filter',
    });
    if (!contains) return;
    activeFilter = { col: activeCell.col, contains: contains.toLowerCase() };
    renderActiveSheet();
  });
  c.querySelector('#sheet-clear-filter').addEventListener('click', () => { activeFilter = null; renderActiveSheet(); });
  c.querySelector('#sheet-sort-asc').addEventListener('click', () => sortByActiveColumn(1));
  c.querySelector('#sheet-sort-desc').addEventListener('click', () => sortByActiveColumn(-1));
  c.querySelector('#sheet-dedup').addEventListener('click', () => {
    const sheet = sheets[activeSheet];
    const seen = new Set();
    sheet.rows = sheet.rows.filter((row) => { const key = JSON.stringify(row); if (seen.has(key)) return false; seen.add(key); return true; });
    renderActiveSheet(); pushHistory();
  });

  /* ---- View / Find ---- */
  c.querySelector('#sheet-freeze-row').addEventListener('click', () => { sheets[activeSheet].frozenRows = activeCell.row + 1; renderActiveSheet(); pushHistory(); });
  c.querySelector('#sheet-freeze-col').addEventListener('click', () => { sheets[activeSheet].frozenCols = activeCell.col + 1; renderActiveSheet(); pushHistory(); });
  c.querySelector('#sheet-unfreeze').addEventListener('click', () => { sheets[activeSheet].frozenRows = 0; sheets[activeSheet].frozenCols = 0; renderActiveSheet(); pushHistory(); });
  c.querySelector('#sheet-find-next').addEventListener('click', () => findCell(c.querySelector('#sheet-find').value));
  c.querySelector('#sheet-find').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); findCell(e.target.value); } });
  c.querySelector('#sheet-replace-all').addEventListener('click', () => {
    const term = c.querySelector('#sheet-find').value;
    const repl = c.querySelector('#sheet-replace').value;
    if (!term) return;
    let count = 0;
    sheets[activeSheet].rows.forEach((row, r) => {
      row.forEach((cell, col) => {
        if (typeof cell === 'string' && cell.includes(term)) {
          row[col] = cell.split(term).join(repl);
          count++;
        }
      });
    });
    renderActiveSheet(); pushHistory();
    showToast(count ? `Replaced ${count}` : 'No matches', count ? 'success' : 'info');
  });

  /* ---- Sheets management ---- */
  c.querySelector('#sheet-add-sheet').addEventListener('click', () => {
    sheets.push(createBlankSheet(`Sheet${sheets.length + 1}`, 30, 12));
    activeSheet = sheets.length - 1;
    setActiveCell(0, 0);
    renderWorkbook(); pushHistory();
  });
  c.querySelector('#sheet-rename-sheet').addEventListener('click', async () => {
    const name = await ooPrompt({
      title: 'Rename sheet',
      message: 'New sheet name:',
      defaultValue: sheets[activeSheet].name,
      maxlength: 40,
      confirmLabel: 'Rename',
    });
    if (!name) return;
    sheets[activeSheet].name = name.trim() || sheets[activeSheet].name;
    renderWorkbook(); pushHistory();
  });
  c.querySelector('#sheet-duplicate-sheet').addEventListener('click', () => {
    const clone = JSON.parse(JSON.stringify(sheets[activeSheet]));
    clone.name = `${clone.name} copy`;
    sheets.splice(activeSheet + 1, 0, clone);
    activeSheet += 1;
    renderWorkbook(); pushHistory();
  });
  c.querySelector('#sheet-delete-sheet').addEventListener('click', async () => {
    if (sheets.length <= 1) return showToast('Workbook needs at least one sheet', 'info');
    const ok = await ooConfirm({
      title: 'Delete sheet',
      message: `Delete "${sheets[activeSheet].name}"? This cannot be undone.`,
      confirmLabel: 'Delete sheet',
      destructive: true,
    });
    if (!ok) return;
    sheets.splice(activeSheet, 1);
    activeSheet = Math.max(0, activeSheet - 1);
    setActiveCell(0, 0);
    renderWorkbook(); pushHistory();
  });

  /* ---- New ribbon shortcuts: strike, decimals, format buttons ---- */
  c.querySelector('#sheet-strike')?.addEventListener('click', () => toggleStyleFlag('strikeThrough'));
  c.querySelectorAll('[data-fmt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const fmt = btn.dataset.fmt;
      forEachInSelection((row, col) => {
        const style = getCellStyle(row, col);
        style.numberFormat = fmt;
        setCellStyle(row, col, style);
      });
      renderActiveSheet(); pushHistory();
    });
  });
  const adjustDecimals = (delta) => {
    forEachInSelection((row, col) => {
      const style = getCellStyle(row, col);
      const current = Number.isFinite(style.decimals) ? style.decimals : 2;
      style.decimals = Math.max(0, Math.min(10, current + delta));
      setCellStyle(row, col, style);
    });
    renderActiveSheet(); pushHistory();
  };
  c.querySelector('#sheet-decimal-add')?.addEventListener('click', () => adjustDecimals(1));
  c.querySelector('#sheet-decimal-sub')?.addEventListener('click', () => adjustDecimals(-1));

  /* ---- AutoSum / function picker ---- */
  c.querySelectorAll('[data-fn]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const fn = btn.dataset.fn;
      const sel = normalizedSelection();
      const isSingleCell = sel.startRow === sel.endRow && sel.startCol === sel.endCol;
      let formula;
      if (isSingleCell) {
        // walk up to find a contiguous numeric range above
        let topRow = sel.startRow - 1;
        while (topRow > 0 && (getRaw(topRow - 1, sel.startCol) || '') !== '') topRow--;
        const range = `${columnName(sel.startCol)}${topRow + 1}:${columnName(sel.startCol)}${sel.startRow}`;
        formula = `=${fn}(${range})`;
      } else {
        const range = `${columnName(sel.startCol)}${sel.startRow + 1}:${columnName(sel.endCol)}${sel.endRow + 1}`;
        formula = `=${fn}(${range})`;
      }
      formulaInput.value = formula;
      formulaInput.focus();
    });
  });
  c.querySelector('#sheet-fn-picker')?.addEventListener('change', (event) => {
    const fn = event.target.value;
    if (!fn) return;
    event.target.value = '';
    const cur = (formulaInput.value || '').replace(/^=/, '');
    formulaInput.value = `=${fn}(${cur})`;
    formulaInput.focus();
  });
  c.querySelector('#sheet-fn-help')?.addEventListener('click', () => {
    showToast('Tip: pick a function from the list, then complete its arguments in the formula bar.', 'info');
  });
  c.querySelector('#sheet-recalc')?.addEventListener('click', () => {
    renderActiveSheet();
    showToast('Recalculated', 'success');
  });

  /* ---- Defined names ---- */
  c.querySelector('#sheet-name-define')?.addEventListener('click', async () => {
    const name = await ooPrompt({
      title: 'Define name',
      message: 'Name (letters, digits, underscores — no spaces):',
      placeholder: 'TaxRate',
      pattern: '^[A-Za-z_][A-Za-z0-9_]*$',
      confirmLabel: 'Define',
    });
    if (!name || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return showToast('Invalid name', 'error');
    const sel = normalizedSelection();
    const ref = `${columnName(sel.startCol)}${sel.startRow + 1}:${columnName(sel.endCol)}${sel.endRow + 1}`;
    const sheet = sheets[activeSheet];
    sheet.names = sheet.names || {};
    sheet.names[name] = ref;
    showToast(`Named "${name}" → ${ref}`, 'success');
    pushHistory();
  });
  c.querySelector('#sheet-name-list')?.addEventListener('click', () => {
    const sheet = sheets[activeSheet];
    const list = Object.entries(sheet.names || {});
    if (!list.length) return showToast('No defined names yet', 'info');
    const text = list.map(([n, r]) => `${n} = ${r}`).join('\n');
    ooAlert({ title: 'Defined names', message: text });
  });

  /* ---- Insert extras (sparklines, shape, chart-2) ---- */
  c.querySelector('#sheet-shape')?.addEventListener('click', async () => {
    const shape = await ooPrompt({
      title: 'Insert shape',
      message: 'Shape kind (rect, circle, arrow):',
      defaultValue: 'rect',
      placeholder: 'rect',
      confirmLabel: 'Insert shape',
    });
    if (!shape) return;
    const sheet = sheets[activeSheet];
    sheet.shapes = sheet.shapes || [];
    sheet.shapes.push({ row: activeCell.row, col: activeCell.col, kind: shape });
    setRawValue(activeCell.row, activeCell.col, `[shape: ${shape}]`);
    renderActiveSheet(); pushHistory();
  });
  const insertSparkline = (kind) => {
    const sel = normalizedSelection();
    const values = [];
    for (let r = sel.startRow; r <= sel.endRow; r++) {
      for (let cc = sel.startCol; cc <= sel.endCol; cc++) {
        const v = parseSheetNumber(displayCell(r, cc));
        if (Number.isFinite(v)) values.push(v);
      }
    }
    if (values.length < 2) return showToast('Select 2+ numeric cells first', 'info');
    const sheet = sheets[activeSheet];
    sheet.sparklines = sheet.sparklines || {};
    sheet.sparklines[cellKey(activeCell.row, activeCell.col)] = { kind, values };
    renderActiveSheet(); pushHistory();
  };
  c.querySelector('#sheet-sparkline-line')?.addEventListener('click', () => insertSparkline('line'));
  c.querySelector('#sheet-sparkline-bar')?.addEventListener('click', () => insertSparkline('bar'));
  c.querySelector('#sheet-sparkline-clear')?.addEventListener('click', () => {
    const sheet = sheets[activeSheet];
    if (!sheet.sparklines) return;
    delete sheet.sparklines[cellKey(activeCell.row, activeCell.col)];
    renderActiveSheet(); pushHistory();
  });

  /* ---- Data extras ---- */
  c.querySelector('#sheet-text-to-cols')?.addEventListener('click', async () => {
    const sep = (await ooPrompt({
      title: 'Text to columns',
      message: 'Separator (e.g. "," or ";", or type "tab"):',
      defaultValue: ',',
      placeholder: ',',
      confirmLabel: 'Split',
    })) || ',';
    const realSep = sep === 'tab' ? '\t' : sep;
    forEachInSelection((row, col) => {
      const value = String(getRaw(row, col) || '');
      if (!value.includes(realSep)) return;
      value.split(realSep).forEach((part, i) => setRawValue(row, col + i, part.trim()));
    });
    renderActiveSheet(); pushHistory();
  });
  c.querySelector('#sheet-analyze')?.addEventListener('click', () => {
    const sel = normalizedSelection();
    const nums = [];
    for (let r = sel.startRow; r <= sel.endRow; r++) {
      for (let cc = sel.startCol; cc <= sel.endCol; cc++) {
        const v = parseSheetNumber(displayCell(r, cc));
        if (Number.isFinite(v)) nums.push(v);
      }
    }
    if (!nums.length) return showToast('Select numeric data', 'info');
    const sum = nums.reduce((a, b) => a + b, 0);
    const avg = sum / nums.length;
    const min = Math.min(...nums);
    const max = Math.max(...nums);
    ooAlert({
      title: 'Quick analysis',
      message: `${nums.length} values\n\nSum: ${sum}\nAverage: ${avg.toFixed(3)}\nMin: ${min}\nMax: ${max}`,
    });
  });
  c.querySelector('#sheet-pivot')?.addEventListener('click', () => {
    const sheet = sheets[activeSheet];
    const colIdx = activeCell.col;
    const counts = new Map();
    sheet.rows.forEach((row, r) => {
      if (r === 0) return; // skip headers row
      const k = String(row[colIdx] ?? '').trim();
      if (!k) return;
      counts.set(k, (counts.get(k) || 0) + 1);
    });
    if (!counts.size) return showToast('No values to pivot', 'info');
    const newSheet = createBlankSheet(`Pivot of ${columnName(colIdx)}`, Math.max(2, counts.size + 1), 2);
    newSheet.rows[0] = ['Value', 'Count'];
    let i = 1;
    counts.forEach((count, value) => {
      newSheet.rows[i] = [value, count];
      i++;
    });
    sheets.push(newSheet);
    activeSheet = sheets.length - 1;
    renderWorkbook(); pushHistory();
  });
  c.querySelector('#sheet-as-table')?.addEventListener('click', () => {
    const sel = normalizedSelection();
    forEachInSelection((row, col) => {
      const style = getCellStyle(row, col);
      style.borders = { top: '1px solid #525252', right: '1px solid #525252', bottom: '1px solid #525252', left: '1px solid #525252' };
      if (row === sel.startRow) { style.bold = true; style.background = '#f5f5f5'; }
      else if ((row - sel.startRow) % 2 === 0) { style.background = '#fafafa'; }
      else { delete style.background; }
      setCellStyle(row, col, style);
    });
    renderActiveSheet(); pushHistory();
  });
  c.querySelector('#sheet-paste-table')?.addEventListener('click', () => pasteClipboard());
  c.querySelector('#sheet-open-2')?.addEventListener('click', () => fileInput.click());

  /* ---- Review extras ---- */
  c.querySelector('#sheet-comment-2')?.addEventListener('click', () => c.querySelector('#sheet-comment')?.click());
  c.querySelector('#sheet-comment-clear')?.addEventListener('click', async () => {
    const sheet = sheets[activeSheet];
    if (!sheet.comments || !Object.keys(sheet.comments).length) return;
    const ok = await ooConfirm({
      title: 'Clear comments',
      message: 'Clear all comments on this sheet?',
      confirmLabel: 'Clear comments',
      destructive: true,
    });
    if (!ok) return;
    sheet.comments = {};
    renderActiveSheet(); pushHistory();
  });
  c.querySelector('#sheet-lock')?.addEventListener('click', () => {
    forEachInSelection((row, col) => {
      const style = getCellStyle(row, col);
      style.locked = true;
      setCellStyle(row, col, style);
    });
    renderActiveSheet(); pushHistory();
    showToast('Cells locked (visual)', 'success');
  });
  c.querySelector('#sheet-unlock')?.addEventListener('click', () => {
    forEachInSelection((row, col) => {
      const style = getCellStyle(row, col);
      delete style.locked;
      setCellStyle(row, col, style);
    });
    renderActiveSheet(); pushHistory();
  });

  /* ---- View extras: zoom, gridlines, headings, theme ---- */
  c.querySelector('#sheet-zoom-in')?.addEventListener('click', () => setSheetZoom(sheetZoom * 1.1));
  c.querySelector('#sheet-zoom-out')?.addEventListener('click', () => setSheetZoom(sheetZoom / 1.1));
  c.querySelector('#sheet-zoom-reset')?.addEventListener('click', () => setSheetZoom(1));
  c.addEventListener('keydown', (event) => {
    if (!(event.ctrlKey || event.metaKey)) return;
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      setSheetZoom(sheetZoom * 1.1);
    } else if (event.key === '-') {
      event.preventDefault();
      setSheetZoom(sheetZoom / 1.1);
    } else if (event.key === '0') {
      event.preventDefault();
      setSheetZoom(1);
    }
  });
  wrap.addEventListener('wheel', (event) => {
    if (!(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    const rect = wrap.getBoundingClientRect();
    setSheetZoom(sheetZoom * Math.exp(-event.deltaY * 0.001), {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    });
  }, { passive: false });
  let sheetPinch = null;
  const sheetTouchDistance = (touches) => Math.hypot(
    touches[0].clientX - touches[1].clientX,
    touches[0].clientY - touches[1].clientY,
  );
  wrap.addEventListener('touchstart', (event) => {
    if (event.touches.length !== 2) return;
    const rect = wrap.getBoundingClientRect();
    sheetPinch = {
      distance: sheetTouchDistance(event.touches),
      zoom: sheetZoom,
      anchor: {
        x: ((event.touches[0].clientX + event.touches[1].clientX) / 2) - rect.left,
        y: ((event.touches[0].clientY + event.touches[1].clientY) / 2) - rect.top,
      },
    };
  }, { passive: true });
  wrap.addEventListener('touchmove', (event) => {
    if (!sheetPinch || event.touches.length !== 2) return;
    event.preventDefault();
    setSheetZoom(sheetPinch.zoom * (sheetTouchDistance(event.touches) / sheetPinch.distance), sheetPinch.anchor);
  }, { passive: false });
  wrap.addEventListener('touchend', (event) => {
    if (event.touches.length < 2) sheetPinch = null;
  }, { passive: true });
  wrap.addEventListener('touchcancel', () => { sheetPinch = null; }, { passive: true });
  c.querySelector('#sheet-show-grid')?.addEventListener('change', (event) => {
    c.querySelector('.oo-sheet-shell').classList.toggle('oo-sheet-no-grid', !event.target.checked);
  });
  c.querySelector('#sheet-show-headings')?.addEventListener('change', (event) => {
    c.querySelector('.oo-sheet-shell').classList.toggle('oo-sheet-no-headings', !event.target.checked);
  });
  c.querySelector('#sheet-toggle-theme')?.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    document.dispatchEvent(new CustomEvent('oo-theme-change', { detail: { theme: next } }));
  });

  /* ---- Ribbon tab switching ---- */
  setupRibbonTabs(c);

  // Formatting from the ribbon hands the keyboard back to the active cell (as desktop spreadsheets do): the next
  // keystroke types into the sheet instead of getting lost on the button or the closed select. Mouse and pen
  // only, so a tap on a phone does not pop up the keyboard.
  const FOCUS_BACK = ['#sheet-cut', '#sheet-copy', '#sheet-clear-cell', '#sheet-font', '#sheet-fontsize', '#sheet-bold',
    '#sheet-italic', '#sheet-underline', '#sheet-strike', '#sheet-color-bar', '#sheet-color', '#sheet-fill-bar',
    '#sheet-fill', '[data-align-v]', '[data-align-h]', '#sheet-wrap-toggle', '#sheet-merge', '#sheet-unmerge',
    '#sheet-number-format', '#sheet-decimal-add', '#sheet-decimal-sub', '#sheet-border-apply'].join(', ');
  const sheetRibbon = c.querySelector('.oo-ribbon');
  const focusBackFrom = (target) => {
    if (!target.closest?.(FOCUS_BACK) || !window.matchMedia('(pointer: fine)').matches) return;
    focusActiveCell();
  };
  sheetRibbon.addEventListener('click', (event) => { if (event.target.closest('button')) focusBackFrom(event.target); });
  sheetRibbon.addEventListener('change', (event) => { if (event.target.matches('select, input[type="color"]')) focusBackFrom(event.target); });

  /* ---- Formula bar ---- */
  formulaInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    setRawValue(activeCell.row, activeCell.col, formulaInput.value);
    renderActiveSheet();
    // Keep the computed value visible instead of focusing the contenteditable
    // cell, whose focus handler intentionally exposes the raw formula.
    c.focus();
    pushHistory();
  });

  /* ---- Global keyboard shortcuts ---- */
  c.tabIndex = 0;
  c.addEventListener('keydown', (event) => {
    if (event.target.tagName === 'INPUT' || event.target.tagName === 'TEXTAREA' || event.target.isContentEditable) {
      // delegated to cell editing handlers
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); event.shiftKey ? redo() : undo(); }
    else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') { event.preventDefault(); redo(); }
    else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') { copySelection(false); }
    else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'x') { copySelection(true); }
    else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') { pasteClipboard(); }
  });

  /* ============== helpers ============== */

  function pushHistory() {
    const snapshot = serialize();
    if (undoStack[undoStack.length - 1] === snapshot) return;
    const first = undoStack.length === 0;
    undoStack.push(snapshot);
    if (undoStack.length > STACK_LIMIT) undoStack.shift();
    redoStack.length = 0;
    let chars = undoStack.reduce((sum, entry) => sum + entry.length, 0);
    while (undoStack.length > 2 && chars > HISTORY_BUDGET_CHARS) chars -= undoStack.shift().length;
    if (!first) markEdited();
  }
  function resetHistory() {
    undoStack.length = 0;
    redoStack.length = 0;
    pushHistory();
    unsavedEdits = false;
    window.clearTimeout(editedSaveTimer);
  }
  /** Keep the edited workbook where the viewer restores it from (a reload or another tool must not lose it). */
  function markEdited() {
    unsavedEdits = true;
    if (!options.onEdited) return;
    window.clearTimeout(editedSaveTimer);
    editedSaveTimer = window.setTimeout(() => {
      const snapshot = JSON.stringify({ type: 'fernwork-sheet', version: 2, name: workbookName || 'workbook', csv: csvDialect, edited: true, sheets });
      options.onEdited(new File([snapshot], `${workbookName || 'workbook'}.fernwork-sheet.json`, { type: 'application/json' }));
    }, 800);
  }
  /** True when nothing unsaved would be lost, or the user agreed to lose it. */
  async function mayReplaceWorkbook() {
    if (!unsavedEdits) return true;
    return ooConfirm({
      title: 'Discard changes?',
      message: `${workbookName || 'The workbook'} has changes that were not exported. Opening another file discards them.`,
      confirmLabel: 'Discard and open',
      destructive: true,
    });
  }
  function resetWorkbookUiState() {
    activeFilter = null;
    importNote = '';
    csvDialect = null;
    virtualWindowStart = 0;
    virtualWindowSheet = 0;
    c.querySelector('#sheet-find').value = '';
    c.querySelector('#sheet-replace').value = '';
  }
  function undo() {
    if (undoStack.length < 2) return;
    redoStack.push(undoStack.pop());
    restoreSnapshot(undoStack[undoStack.length - 1]);
  }
  function redo() {
    if (!redoStack.length) return;
    const next = redoStack.pop();
    undoStack.push(next);
    restoreSnapshot(next);
  }
  /** Undo / Redo keep the selection and the scroll position (they used to jump back to A1 at the top). */
  function restoreSnapshot(json) {
    const sheetBefore = activeSheet;
    const keep = { cell: { ...activeCell }, selection: { start: { ...selection.start }, end: { ...selection.end } } };
    deserialize(json);
    const sheet = sheets[activeSheet];
    if (activeSheet === sheetBefore && sheet) {
      const clampRow = (r) => Math.min(Math.max(0, r), Math.max(0, sheet.rows.length - 1));
      const clampCol = (cc) => Math.min(Math.max(0, cc), Math.max(0, sheet.headers.length - 1));
      const fix = (p) => ({ row: clampRow(p.row), col: clampCol(p.col) });
      activeCell = fix(keep.cell);
      selection = { start: fix(keep.selection.start), end: fix(keep.selection.end) };
    }
    renderWorkbook(activeSheet === sheetBefore);
  }
  function serialize() {
    return JSON.stringify({ workbookName, sheets, activeSheet });
  }
  function deserialize(json) {
    const data = JSON.parse(json);
    workbookName = data.workbookName;
    sheets = data.sheets;
    activeSheet = data.activeSheet;
    setActiveCell(0, 0);
  }

  function setActiveCell(row, col) {
    activeCell = { row, col };
    selection = { start: { row, col }, end: { row, col } };
  }

  function forEachInSelection(callback) {
    const { startRow, endRow, startCol, endCol } = normalizedSelection();
    for (let r = startRow; r <= endRow; r++) {
      for (let c = startCol; c <= endCol; c++) {
        callback(r, c);
      }
    }
  }
  function normalizedSelection() {
    return {
      startRow: Math.min(selection.start.row, selection.end.row),
      endRow: Math.max(selection.start.row, selection.end.row),
      startCol: Math.min(selection.start.col, selection.end.col),
      endCol: Math.max(selection.start.col, selection.end.col)
    };
  }

  function setRawValue(row, col, value) {
    const sheet = sheets[activeSheet];
    while (sheet.rows.length <= row) sheet.rows.push(blankRow(sheet.headers.length));
    while (sheet.headers.length <= col) sheet.headers.push(columnName(sheet.headers.length));
    if (!sheet.rows[row]) sheet.rows[row] = blankRow(sheet.headers.length);
    while (sheet.rows[row].length < sheet.headers.length) sheet.rows[row].push('');
    if (!passesValidation(row, col, value)) {
      showToast('Value does not match validation list', 'error');
      return;
    }
    sheet.rows[row][col] = String(value ?? '');
  }
  function getRaw(row, col) {
    return sheets[activeSheet]?.rows[row]?.[col] ?? '';
  }
  function passesValidation(row, col, value) {
    const allowed = sheets[activeSheet]?.validations?.[cellKey(row, col)];
    if (!allowed || !allowed.length || !String(value).trim()) return true;
    return allowed.includes(String(value).trim());
  }

  function getCellStyle(row, col) {
    const sheet = sheets[activeSheet];
    sheet.styles = sheet.styles || {};
    return { ...(sheet.styles[cellKey(row, col)] || {}) };
  }
  function setCellStyle(row, col, style) {
    const sheet = sheets[activeSheet];
    sheet.styles = sheet.styles || {};
    if (Object.keys(style).length) sheet.styles[cellKey(row, col)] = style;
    else delete sheet.styles[cellKey(row, col)];
  }
  function applyStyle(patch) {
    forEachInSelection((row, col) => {
      const style = getCellStyle(row, col);
      Object.assign(style, patch);
      setCellStyle(row, col, style);
    });
    renderActiveSheet(); pushHistory();
  }
  function toggleStyleFlag(flag) {
    const enable = !getCellStyle(activeCell.row, activeCell.col)[flag];
    forEachInSelection((row, col) => {
      const style = getCellStyle(row, col);
      style[flag] = enable;
      setCellStyle(row, col, style);
    });
    renderActiveSheet(); pushHistory();
  }
  function applyBorders(side) {
    forEachInSelection((row, col) => {
      const style = getCellStyle(row, col);
      style.borders = style.borders || {};
      const sides = side === 'all' ? ['top', 'right', 'bottom', 'left']
        : side === 'outer' ? ['top', 'right', 'bottom', 'left']
        : side === 'none' ? []
        : [side];
      if (side === 'none') { style.borders = {}; }
      else if (side === 'outer') {
        const sel = normalizedSelection();
        if (row === sel.startRow) style.borders.top = '1px solid #525252';
        if (row === sel.endRow) style.borders.bottom = '1px solid #525252';
        if (col === sel.startCol) style.borders.left = '1px solid #525252';
        if (col === sel.endCol) style.borders.right = '1px solid #525252';
      } else {
        sides.forEach((s) => { style.borders[s] = '1px solid #525252'; });
      }
      setCellStyle(row, col, style);
    });
    renderActiveSheet(); pushHistory();
  }

  function copySelection(cut) {
    const sel = normalizedSelection();
    const rowCount = sel.endRow - sel.startRow + 1;
    const colCount = sel.endCol - sel.startCol + 1;
    const rows = [];
    const lines = [];
    for (let r = sel.startRow; r <= sel.endRow; r++) {
      const cellRow = [];
      const lineRow = [];
      for (let cc = sel.startCol; cc <= sel.endCol; cc++) {
        cellRow.push({ value: getRaw(r, cc), style: getCellStyle(r, cc) });
        lineRow.push(displayCell(r, cc));
      }
      rows.push(cellRow);
      lines.push(lineRow.join('\t'));
    }
    clipboard = { rows, rowCount, colCount, cut };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(lines.join('\n')).catch(() => {});
    if (cut) {
      forEachInSelection((row, col) => { setRawValue(row, col, ''); setCellStyle(row, col, {}); });
      renderActiveSheet(); pushHistory();
    } else {
      showToast(`Copied ${rowCount}×${colCount}`, 'info');
    }
  }
  async function pasteClipboard() {
    if (!clipboard) {
      try {
        const text = await navigator.clipboard.readText();
        const rows = text.split(/\r?\n/).filter((l) => l.length).map((line) => line.split('\t').map((value) => ({ value, style: {} })));
        if (!rows.length) return;
        clipboard = { rows, rowCount: rows.length, colCount: rows[0].length, cut: false };
      } catch {
        showToast('Clipboard unavailable. Use Cell → Copy first.', 'info');
        return;
      }
    }
    const startRow = activeCell.row;
    const startCol = activeCell.col;
    clipboard.rows.forEach((row, r) => {
      row.forEach((cell, c) => {
        setRawValue(startRow + r, startCol + c, cell.value);
        if (cell.style && Object.keys(cell.style).length) setCellStyle(startRow + r, startCol + c, { ...cell.style });
      });
    });
    if (clipboard.cut) clipboard = null;
    renderActiveSheet(); pushHistory();
  }

  function insertRowAt(rowIndex) {
    const sheet = sheets[activeSheet];
    sheet.kept = null;
    sheet.rows.splice(rowIndex, 0, blankRow(sheet.headers.length));
    renderActiveSheet(); pushHistory();
  }
  function insertColAt(colIndex) {
    const sheet = sheets[activeSheet];
    sheet.kept = null;
    sheet.headers.splice(colIndex, 0, columnName(sheet.headers.length));
    sheet.rows.forEach((row) => row.splice(colIndex, 0, ''));
    renderActiveSheet(); pushHistory();
  }
  function deleteRowAt(rowIndex) {
    const sheet = sheets[activeSheet];
    sheet.kept = null;
    if (sheet.rows.length <= 1) return;
    sheet.rows.splice(rowIndex, 1);
    renderActiveSheet(); pushHistory();
  }
  function deleteColAt(colIndex) {
    const sheet = sheets[activeSheet];
    sheet.kept = null;
    if (sheet.headers.length <= 1) return;
    sheet.headers.splice(colIndex, 1);
    sheet.rows.forEach((row) => row.splice(colIndex, 1));
    renderActiveSheet(); pushHistory();
  }

  function mergeSelection() {
    const sel = normalizedSelection();
    const sheet = sheets[activeSheet];
    sheet.merges = sheet.merges || [];
    sheet.merges = sheet.merges.filter((m) => !overlaps(m, sel));
    sheet.merges.push({ ...sel });
    renderActiveSheet(); pushHistory();
  }
  function unmergeSelection() {
    const sel = normalizedSelection();
    const sheet = sheets[activeSheet];
    sheet.merges = (sheet.merges || []).filter((m) => !overlaps(m, sel));
    renderActiveSheet(); pushHistory();
  }
  function overlaps(a, b) {
    return !(a.endRow < b.startRow || a.startRow > b.endRow || a.endCol < b.startCol || a.startCol > b.endCol);
  }

  function sortByActiveColumn(direction) {
    const col = activeCell.col;
    sheets[activeSheet].kept = null;
    sheets[activeSheet].rows.sort((a, b) => String(a[col] || '').localeCompare(String(b[col] || ''), undefined, { numeric: true }) * direction);
    renderActiveSheet(); pushHistory();
  }
  function findCell(term) {
    if (!term) return;
    const sheet = sheets[activeSheet];
    const start = activeCell.row * sheet.headers.length + activeCell.col + 1;
    const total = sheet.rows.length * sheet.headers.length;
    for (let i = 0; i < total; i++) {
      const idx = (start + i) % total;
      const row = Math.floor(idx / sheet.headers.length);
      const col = idx % sheet.headers.length;
      if (String(sheet.rows[row]?.[col] || '').toLowerCase().includes(term.toLowerCase())) {
        // moveTo renders the match's rows first when a big sheet has not drawn them yet, then focuses (and scrolls to) it.
        moveTo(row, col);
        return;
      }
    }
    showToast('No match found', 'error');
  }

  function insertChartFromSelection() {
    const sel = normalizedSelection();
    const sheet = sheets[activeSheet];
    const rows = [];
    for (let r = sel.startRow; r <= sel.endRow; r++) {
      const row = [];
      for (let cc = sel.startCol; cc <= sel.endCol; cc++) row.push(displayCell(r, cc));
      rows.push(row);
    }
    if (!rows.length || !rows[0].length) return showToast('Select a range first', 'info');
    const labels = rows.map((row) => row[0]);
    const seriesValues = rows.map((row) => parseSheetNumber(row[row.length - 1]) || 0);
    const items = labels.map((label, i) => ({ label: String(label || ''), value: seriesValues[i] || 0 }));
    const chartType = c.querySelector('#sheet-chart-type').value;
    // G2: no automatic chart title — the chart shows only what is in the cells.
    const svg = buildChartSvg(chartType, items, '');
    downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), `${safeSheetName(sheet.name)}-${chartType}.svg`);
  }

  /* ---- Open/Export ---- */

  async function openSheetFile(file, openOptions = {}) {
    if (!openOptions.silent && !(await mayReplaceWorkbook())) return;
    const request = ++sheetOpenSequence;
    const nextWorkbookName = getBaseName(file.name) || 'workbook';
    const ext = getExtension(file.name);
    status.textContent = 'Opening…';
    try {
      let nextImportNote = '';
      let nextCsvDialect = null;
      let nextWorkbookTitle = nextWorkbookName;
      let restoredEdits = false;
      let pendingFormulas = [];
      let nextSheets;
      if (ext === 'json' || ext === 'ndjson' || ext === 'jsonl') {
        const text = await readFileAsText(file);
        if (request !== sheetOpenSequence) return;
        const data = ext === 'json'
          ? JSON.parse(text)
          : text.split(/\r?\n/).filter(Boolean).map((line, i) => {
            try { return JSON.parse(line); }
            catch (err) { throw new Error(`Invalid NDJSON line ${i + 1}: ${err.message}`); }
          });
        nextSheets = jsonToSheets(data);
        // A Fernwork snapshot (also the kept edits of the last session) carries its workbook's name and CSV dialect.
        if (SHEET_SNAPSHOT_TYPES.has(data?.type)) {
          if (data.name) nextWorkbookTitle = String(data.name);
          if (data.csv?.delimiter) nextCsvDialect = data.csv;
          restoredEdits = data.edited === true;
        }
      } else if (ext === 'csv' || ext === 'tsv') {
        status.textContent = 'Parsing rows in background…';
        const parsed = await parseDelimitedFile(file, ext === 'tsv' ? '\t' : '');
        if (request !== sheetOpenSequence) return;
        nextSheets = [rowsToSheet(nextWorkbookName || 'Sheet1', parsed.rows)];
        const delimiterName = parsed.delimiter === '\t' ? 'tab' : parsed.delimiter === ';' ? 'semicolon' : parsed.delimiter === ',' ? 'comma' : parsed.delimiter;
        nextImportNote = `${delimiterName} · ${parsed.encoding}`;
        // A file from Excel (a BOM, or ANSI / UTF-16) gets a BOM back so Excel reads the umlauts; a plain UTF-8 file stays plain.
        nextCsvDialect = { delimiter: parsed.delimiter, bom: Boolean(parsed.bom) || parsed.encoding !== 'UTF-8', eol: parsed.eol || '\n' };
      } else {
        await ensureXlsx();
        if (request !== sheetOpenSequence) return;
        const buf = await readFileAsArrayBuffer(file);
        if (request !== sheetOpenSequence) return;
        await assertOfficeFileSignature(file, ext);
        if (request !== sheetOpenSequence) return;
        const wb = window.XLSX.read(buf, { type: 'array', cellNF: true });
        const imported = wb.SheetNames.map((name) => importWorksheet(name, wb.Sheets[name])).filter(Boolean);
        nextSheets = imported.map((item) => item.sheet);
        pendingFormulas = imported.map((item) => item.formulas);
      }
      if (!nextSheets.length) nextSheets = [createBlankSheet('Sheet1', 30, 12)];
      workbookName = nextWorkbookTitle;
      sheets = nextSheets;
      resetWorkbookUiState();
      const asValues = adoptImportedFormulas(pendingFormulas);
      importNote = [nextImportNote, asValues ? `${asValues.toLocaleString('en-US')} formula${asValues === 1 ? '' : 's'} shown as values` : ''].filter(Boolean).join(' · ');
      csvDialect = nextCsvDialect;
      activeSheet = 0;
      setActiveCell(0, 0);
      renderWorkbook(); resetHistory();
      unsavedEdits = restoredEdits; // kept edits of the last session are still not exported
      options.onFileOpened?.(file);
      if (!openOptions.silent) showToast('Workbook opened', 'success');
    } catch (err) {
      if (request !== sheetOpenSequence) return;
      console.error('[office-sheets] open failed', err);
      showToast(err.message || 'Could not open workbook', 'error');
      renderWorkbook();
    }
  }

  /**
   * One worksheet of an XLSX/ODS/XLS file as the editor's sheet. Rows and columns are the file's (row 1 is row 1, no
   * header row), so formulas keep their references. Cells show the file's text; what the grid cannot hold (number
   * formats, dates, formulas it cannot calculate) is kept per cell in `sheet.kept` and written back unchanged on save
   * as long as the cell's text is unchanged. Formulas are collected for adoptImportedFormulas().
   */
  function importWorksheet(name, ws) {
    const XLSX = window.XLSX;
    if (!ws?.['!ref']) return null;
    // The extent of the cells that exist: a sheet's declared range often runs to row 1 048 576 because of formatting.
    const range = { e: { r: -1, c: -1 } };
    for (const ref of Object.keys(ws)) {
      if (ref[0] === '!') continue;
      const at = XLSX.utils.decode_cell(ref);
      if (at.r > range.e.r) range.e.r = at.r;
      if (at.c > range.e.c) range.e.c = at.c;
    }
    for (const m of ws['!merges'] || []) { range.e.r = Math.max(range.e.r, m.e.r); range.e.c = Math.max(range.e.c, m.e.c); }
    if (range.e.r < 0) return null;
    const rows = [];
    const styles = {};
    const kept = {};
    const formulas = [];
    for (let r = 0; r <= range.e.r; r++) {
      const row = new Array(range.e.c + 1).fill('');
      for (let col = 0; col <= range.e.c; col++) {
        const cell = ws[XLSX.utils.encode_cell({ r, c: col })];
        if (!cell || (cell.v == null && !cell.f)) continue;
        const key = cellKey(r, col);
        const text = cell.w ?? (cell.v == null ? '' : String(cell.v));
        let raw = text;
        const isDate = cell.t === 'd' || (cell.t === 'n' && cell.z != null && XLSX.SSF.is_date(cell.z));
        if (cell.t === 'n' && !isDate) {
          const num = parseSheetNumber(text);
          if (Number.isFinite(num) && Math.abs(num - cell.v) <= 1e-9 * Math.max(1, Math.abs(cell.v))) {
            raw = String(num);
            const style = numberStyleFromText(text, cell.v);
            if (style) styles[key] = style;
          }
        }
        if (cell.f || isDate || cell.t === 'b' || cell.t === 'e' || (cell.t === 'n' && cell.z && cell.z !== 'General')) {
          kept[key] = { text: raw, cell: { t: isDate ? 'n' : cell.t, v: cell.v, ...(cell.f ? { f: cell.f } : {}), ...(cell.z ? { z: cell.z } : {}) } };
        }
        if (cell.f) formulas.push({ row: r, col, f: cell.f, v: cell.v });
        row[col] = raw;
      }
      rows.push(row);
    }
    const merges = (ws['!merges'] || []).map((m) => ({ startRow: m.s.r, startCol: m.s.c, endRow: m.e.r, endCol: m.e.c }));
    const sheet = normalizeSheet({ name, headerRow: false, headers: [], rows, styles, merges, kept });
    return { sheet, formulas };
  }
  /** "54.00" → { decimals: 2 }, "12.5%" → percent, "€3.20" → eur: how the file showed a number. */
  function numberStyleFromText(text, value) {
    const t = String(text).trim();
    let decimals = (t.match(/[.,](\d+)\D*$/) || [])[1]?.length || 0;
    // "1,234" / "1.500" of a whole number: the separator groups thousands, there are no decimals.
    if (decimals === 3 && Number.isInteger(value)) decimals = 0;
    if (/%$/.test(t)) return { numberFormat: 'percent', decimals };
    if (t.includes('€')) return { numberFormat: 'eur', decimals };
    if (t.includes('$')) return { numberFormat: 'currency', decimals };
    return decimals ? { decimals } : null;
  }
  /**
   * Imported formulas become live formulas where this editor calculates the file's own result; the others keep the
   * file's value on screen (and their formula in `kept`, so saving writes them back). Returns how many stayed values.
   */
  function adoptImportedFormulas(perSheet) {
    const before = activeSheet;
    let asValues = 0;
    try {
      perSheet.forEach((formulas, index) => {
        const sheet = sheets[index];
        if (!sheet || !formulas?.length) return;
        activeSheet = index;
        for (const { row, col, f, v } of formulas) {
          const raw = `=${formulaFromExcel(f)}`;
          let ok = false;
          try {
            const result = evaluateFormula(raw.slice(1));
            ok = typeof v === 'number'
              ? Math.abs(parseSheetNumber(result) - v) <= 1e-9 * Math.max(1, Math.abs(v))
              : String(result) === String(v ?? '');
          } catch { ok = false; }
          if (!ok) { asValues += 1; continue; }
          sheet.rows[row][col] = raw;
          const kept = sheet.kept?.[cellKey(row, col)];
          if (kept) kept.text = raw;
        }
      });
    } finally {
      activeSheet = before;
    }
    return asValues;
  }
  /** Formula text of a file (comma separators, decimal point) in this editor's syntax and back. */
  function formulaFromExcel(f) {
    return usesDecimalComma ? mapOutsideQuotes(f, (part) => part.replace(/,/g, ';').replace(/(\d)\.(\d)/g, '$1,$2')) : f;
  }
  function formulaToExcel(text) {
    return mapOutsideQuotes(text, (part) => (usesDecimalComma ? part.replace(/(\d),(\d)/g, '$1.$2') : part).replace(/;/g, ','));
  }
  function mapOutsideQuotes(text, fn) {
    return String(text).split(/("(?:[^"]|"")*")/).map((part, i) => (i % 2 ? part : fn(part))).join('');
  }

  async function parseDelimitedFile(file, preferredDelimiter) {
    const buffer = await readFileAsArrayBuffer(file);
    if (!('Worker' in window)) return parseDelimitedBytes(buffer, preferredDelimiter);
    const worker = new Worker(new URL('./viewers/delimited-worker.js', import.meta.url), { type: 'module' });
    try {
      return await new Promise((resolve, reject) => {
        const id = `${Date.now()}-${Math.random()}`;
        worker.addEventListener('message', (event) => {
          if (event.data?.id !== id) return;
          if (event.data.error) reject(new Error(event.data.error));
          else resolve(event.data.result);
        });
        worker.addEventListener('error', () => reject(new Error('The CSV worker could not start.')));
        worker.postMessage({ id, buffer, preferredDelimiter }, [buffer]);
      });
    } finally {
      worker.terminate();
    }
  }

  async function exportSheet() {
    const format = c.querySelector('#sheet-export-format').value;
    try {
      if (format === 'xlsx' || format === 'ods') {
        await ensureXlsx();
        const wb = window.XLSX.utils.book_new();
        const before = activeSheet;
        try {
          sheets.forEach((sheet, index) => {
            activeSheet = index; // formulas are evaluated against their own sheet
            window.XLSX.utils.book_append_sheet(wb, worksheetForExport(sheet, format), safeSheetName(sheet.name));
          });
        } finally {
          activeSheet = before;
        }
        const out = window.XLSX.write(wb, { bookType: format, type: 'array' });
        const mime = format === 'ods'
          ? 'application/vnd.oasis.opendocument.spreadsheet'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
        downloadBlob(new Blob([out], { type: mime }), `${workbookName || 'workbook'}.${format}`);
      } else if (format === 'csv' || format === 'tsv') {
        // The opened file's dialect where it fits (a German ';' CSV stays ';'), else comma / tab, CRLF and a BOM for Excel.
        const sourceDelimiter = csvDialect && (csvDialect.delimiter === '\t') === (format === 'tsv') ? csvDialect.delimiter : null;
        const delimiter = sourceDelimiter || (format === 'tsv' ? '\t' : ',');
        const bom = csvDialect ? csvDialect.bom : true;
        const text = sheetToDelimited(sheets[activeSheet], delimiter, csvDialect?.eol || '\r\n');
        downloadBlob(new Blob([bom ? '\uFEFF' : '', text], { type: format === 'tsv' ? 'text/tab-separated-values' : 'text/csv' }), `${workbookName || 'workbook'}.${format}`);
      } else if (format === 'json') {
        downloadBlob(new Blob([JSON.stringify(sheetsToRecords(), null, 2)], { type: 'application/json' }), `${workbookName || 'workbook'}.json`);
      } else if (format === 'html') {
        downloadBlob(new Blob([workbookToHtml()], { type: 'text/html' }), `${workbookName || 'workbook'}.html`);
      } else {
        const snapshot = { type: 'fernwork-sheet', version: 2, name: workbookName || 'workbook', sheets, exportedAt: new Date().toISOString() };
        downloadBlob(new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' }), `${workbookName || 'workbook'}.fernwork-sheet.json`);
      }
      unsavedEdits = false;
      showToast('Workbook downloaded', 'success');
    } catch (err) {
      console.error('[office-sheets] export failed', err);
      showToast(err.message || 'Could not export workbook', 'error');
    }
  }

  /** A worksheet for SheetJS: numbers as numbers, formulas with their result, unchanged imported cells as in the file. */
  function worksheetForExport(sheet, bookType) {
    const XLSX = window.XLSX;
    const header = sheet.headerRow !== false;
    const offset = header ? 1 : 0;
    const used = usedArea(sheet);
    const ws = {};
    if (header) sheet.headers.slice(0, used.cols).forEach((text, col) => { if (text) ws[XLSX.utils.encode_cell({ r: 0, c: col })] = { t: 's', v: text }; });
    for (let r = 0; r < used.rows; r++) {
      for (let col = 0; col < used.cols; col++) {
        const out = exportCell(sheet, r, col, header, bookType);
        if (out) ws[XLSX.utils.encode_cell({ r: r + offset, c: col })] = out;
      }
    }
    ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(0, used.rows + offset - 1), c: Math.max(0, used.cols - 1) } });
    const merges = (sheet.merges || []).filter((m) => m.endRow > m.startRow || m.endCol > m.startCol);
    if (merges.length) ws['!merges'] = merges.map((m) => ({ s: { r: m.startRow + offset, c: m.startCol }, e: { r: m.endRow + offset, c: m.endCol } }));
    return ws;
  }
  function exportCell(sheet, row, col, header, bookType) {
    const raw = String(sheet.rows[row]?.[col] ?? '');
    if (raw === '') return null;
    const key = cellKey(row, col);
    const kept = sheet.kept?.[key];
    const style = sheet.styles?.[key];
    if (raw.startsWith('=')) {
      let result;
      try { result = evaluateFormula(raw.slice(1)); } catch { return { t: 'e', v: 0x0f, w: '#VALUE!', ...(header ? {} : { f: formulaToExcel(raw.slice(1)) }) }; }
      const num = parseSheetNumber(result);
      const value = result !== '' && Number.isFinite(num) ? { t: 'n', v: num } : { t: 's', v: String(result) };
      // References count rows from the top of the file; a sheet with a header row writes the result only.
      if (header) return value;
      return { ...value, f: formulaToExcel(raw.slice(1)), ...(kept?.cell.z ? { z: kept.cell.z } : numberFormatCode(style)) };
    }
    if (kept && kept.text === raw) {
      const cell = { ...kept.cell, w: raw };
      if (cell.t === 'n' && cell.z && window.XLSX.SSF.is_date(cell.z)) {
        // A date-only cell from ODS can carry the reader's time-zone offset (46206.083…): whole days, as the file meant.
        if (!/[hs]/i.test(cell.z)) cell.v = Math.round(cell.v);
        // ODS has a date type (SheetJS writes a serial there as a plain number); XLSX keeps the serial and its format.
        if (bookType === 'ods') return { t: 'd', v: new Date(Math.round((cell.v - 25569) * 86_400_000)), z: cell.z, w: raw };
      }
      return cell;
    }
    if (isPlainNumber(raw)) return { t: 'n', v: parseSheetNumber(raw), w: raw, ...numberFormatCode(style) };
    return { t: 's', v: raw };
  }
  /** "12,50", "1.234,00", "-3", "0.45" are numbers; "01067", "03.07.2026", "1/2", "12 kg" stay text. */
  function isPlainNumber(text) {
    const t = text.trim();
    if (/^[+-]?0\d/.test(t)) return false;
    if (!/^[+-]?(?:\d+(?:[.,]\d+)?|\d{1,3}(?:([.,'])\d{3})+(?:[.,]\d+)?)(?:[eE][+-]?\d+)?$/.test(t)) return false;
    return Number.isFinite(parseSheetNumber(t));
  }
  function numberFormatCode(style) {
    const decimals = Number.isFinite(style?.decimals) ? style.decimals : null;
    const fraction = decimals ? `.${'0'.repeat(decimals)}` : '';
    if (style?.numberFormat === 'percent') return { z: `0${fraction}%` };
    if (decimals !== null) return { z: `0${fraction}` };
    return {};
  }
  /** Rows and columns up to the last cell with content (a new 30 × 12 workbook with two cells saves two cells). */
  function usedArea(sheet) {
    let rows = 0;
    let cols = 0;
    sheet.rows.forEach((row, r) => {
      for (let col = row.length - 1; col >= 0; col--) {
        if (row[col] !== '' && row[col] != null) { rows = r + 1; cols = Math.max(cols, col + 1); break; }
      }
    });
    if (sheet.headerRow !== false) cols = Math.max(cols, ...sheet.headers.map((h, i) => (h && h !== columnName(i) ? i + 1 : 0)));
    (sheet.merges || []).forEach((m) => { rows = Math.max(rows, m.endRow + 1); cols = Math.max(cols, m.endCol + 1); });
    return { rows, cols };
  }

  function sheetsToRecords() {
    const out = {};
    sheets.forEach((sheet) => {
      const { rows: count, cols } = usedArea(sheet);
      const header = sheet.headerRow !== false;
      const keys = (header ? sheet.headers : sheet.rows[0] || []).slice(0, cols).map((key, index) => String(key || '') || columnName(index));
      const body = sheet.rows.slice(header ? 0 : 1, count);
      out[sheet.name] = body.map((row) => Object.fromEntries(keys.map((key, index) => [key, row[index] || ''])));
    });
    return sheets.length === 1 ? out[sheets[0].name] : out;
  }
  function workbookToHtml() {
    const body = sheets.map((sheet) => `
      <h2>${escapeHtml(sheet.name)}</h2>
      <table>
        ${sheet.headerRow !== false ? `<thead><tr>${sheet.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead>` : ''}
        <tbody>${sheet.rows.slice(0, usedArea(sheet).rows).map((row) => `<tr>${sheet.headers.map((_, i) => `<td>${escapeHtml(row[i] || '')}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>
    `).join('\n');
    return wrapHtmlDocument(body, workbookName || 'workbook');
  }

  /* ---- Render ---- */

  function renderWorkbook(preserveScroll = false) {
    tabsEl.innerHTML = sheets.map((sheet, index) =>
      `<button type="button" class="oo-sheet-tab${index === activeSheet ? ' active' : ''}" data-sheet="${index}">${escapeHtml(sheet.name || `Sheet ${index + 1}`)}</button>`
    ).join('');
    tabsEl.querySelectorAll('[data-sheet]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeSheet = Number(btn.dataset.sheet);
        activeFilter = null;
        setActiveCell(0, 0);
        renderWorkbook();
      });
    });
    renderActiveSheet(preserveScroll);
    updateSheetStatus();
  }

  function renderActiveSheet(preserveScroll = false) {
    sheetChangedSinceRender = false;
    const savedScroll = preserveScroll ? { top: wrap.scrollTop, left: wrap.scrollLeft } : null;
    const sheet = normalizeSheet(sheets[activeSheet] || createBlankSheet('Sheet1', 30, 12));
    sheets[activeSheet] = sheet;
    sheet.frozenRows = sheet.frozenRows || 0;
    sheet.frozenCols = sheet.frozenCols || 0;
    sheet.merges = sheet.merges || [];
    const headers = sheet.headers;
    const matchingRows = sheet.rows
      .map((row, rowIndex) => ({ row, rowIndex }))
      .filter(({ row }) => !activeFilter || String(row[activeFilter.col] || '').toLowerCase().includes(activeFilter.contains));
    const virtual = matchingRows.length > VIRTUAL_ROW_LIMIT;
    if (virtualWindowSheet !== activeSheet) {
      virtualWindowSheet = activeSheet;
      virtualWindowStart = 0;
    }
    const start = virtual ? Math.min(virtualWindowStart, Math.max(0, matchingRows.length - VIRTUAL_WINDOW_SIZE)) : 0;
    const visibleRows = virtual ? matchingRows.slice(start, start + VIRTUAL_WINDOW_SIZE) : matchingRows;
    const topSpacer = virtual ? start * VIRTUAL_ROW_HEIGHT : 0;
    const bottomSpacer = virtual ? Math.max(0, matchingRows.length - start - visibleRows.length) * VIRTUAL_ROW_HEIGHT : 0;

    const hiddenCells = computeHiddenCells(sheet);

    wrap.innerHTML = `
      <div class="oo-sheet-zoom-layer">
        <table class="oo-sheet" aria-label="${escapeHtml(sheet.name)}">
          <thead>
            <tr>
              <th></th>
              ${headers.map((header, col) => (sheet.headerRow === false
                ? `<th data-col-head="${col}">${columnName(col)}</th>`
                : `<th data-col-head="${col}" contenteditable="true">${escapeHtml(header || columnName(col))}</th>`)).join('')}
            </tr>
          </thead>
          <tbody>
            ${topSpacer ? `<tr class="oo-sheet-virtual-spacer" aria-hidden="true"><td colspan="${headers.length + 1}" style="height:${topSpacer}px"></td></tr>` : ''}
            ${visibleRows.map(({ row, rowIndex }) => `
              <tr>
                <td class="oo-sheet-row-head" data-row-head="${rowIndex}">${rowIndex + 1}</td>
                ${headers.map((_, colIndex) => renderCell(sheet, rowIndex, colIndex, row[colIndex] || '', hiddenCells)).join('')}
              </tr>
            `).join('')}
            ${bottomSpacer ? `<tr class="oo-sheet-virtual-spacer" aria-hidden="true"><td colspan="${headers.length + 1}" style="height:${bottomSpacer}px"></td></tr>` : ''}
          </tbody>
        </table>
      </div>
    `;

    applySheetZoom();
    if (savedScroll) {
      wrap.scrollTop = savedScroll.top;
      wrap.scrollLeft = savedScroll.left;
    }
    bindSheetEvents(sheet);
    refreshSelectionVisual();
    updateFormulaBar();
    updateSheetStatus();
  }

  function computeHiddenCells(sheet) {
    const hidden = new Set();
    sheet.merges.forEach((m) => {
      for (let r = m.startRow; r <= m.endRow; r++) {
        for (let cc = m.startCol; cc <= m.endCol; cc++) {
          if (r === m.startRow && cc === m.startCol) continue;
          hidden.add(`${r}:${cc}`);
        }
      }
    });
    return hidden;
  }

  function renderCell(sheet, rowIndex, colIndex, raw, hiddenCells) {
    const key = cellKey(rowIndex, colIndex);
    if (hiddenCells.has(key)) return `<td class="oo-sheet-cell is-merged-hidden" data-row="${rowIndex}" data-col="${colIndex}"></td>`;

    const merge = sheet.merges.find((m) => m.startRow === rowIndex && m.startCol === colIndex);
    const colspan = merge ? merge.endCol - merge.startCol + 1 : 1;
    const rowspan = merge ? merge.endRow - merge.startRow + 1 : 1;

    const styleAttr = cellStyleAttr(sheet, rowIndex, colIndex, raw);
    const classes = ['oo-sheet-cell'];
    if (sheet.comments?.[key]) classes.push('has-comment');
    if (sheet.validations?.[key]) classes.push('has-validation');
    if (sheet.hyperlinks?.[key]) classes.push('has-link');
    if (rowIndex < (sheet.frozenRows || 0)) classes.push('is-frozen-row');
    if (colIndex < (sheet.frozenCols || 0)) classes.push('is-frozen-col');
    if (merge) classes.push('is-merged-source');

    const display = displayCell(rowIndex, colIndex, raw);
    const html = formatCellHtml(sheet, rowIndex, colIndex, display);
    const titleParts = cellTitleParts(sheet, rowIndex, colIndex);
    return `<td class="${classes.join(' ')}" contenteditable="true"
      data-row="${rowIndex}" data-col="${colIndex}"
      data-raw="${escapeHtml(String(raw))}"
      ${colspan > 1 ? `colspan="${colspan}"` : ''} ${rowspan > 1 ? `rowspan="${rowspan}"` : ''}
      ${titleParts ? `title="${escapeHtml(titleParts)}"` : ''}
      ${styleAttr ? `style="${styleAttr}"` : ''}>${html}</td>`;
  }

  function bindSheetEvents(sheet) {
    const table = wrap.querySelector('table');
    if (!table) return;

    let dragSelecting = null;
    let touchSelecting = null;
    const isPrimaryPointer = (event) => {
      if (event.pointerType === 'mouse') return event.button === 0;
      return event.isPrimary !== false;
    };
    const refreshSelectedCell = (row, col) => {
      selection.end = { row, col };
      activeCell = { row, col };
      refreshSelectionVisual();
      updateFormulaBar();
      updateSheetStatus();
    };
    const startRangeAt = (row, col) => {
      selection = { start: { row, col }, end: { row, col } };
      activeCell = { row, col };
      refreshSelectionVisual();
      updateFormulaBar();
      updateSheetStatus();
    };
    const cellFromTouch = (touch) => (
      document.elementFromPoint(touch.clientX, touch.clientY)
        ?.closest?.('.oo-sheet-cell:not(.is-merged-hidden)')
    );
    const clearTouchSelecting = () => {
      if (touchSelecting?.timer) window.clearTimeout(touchSelecting.timer);
      touchSelecting = null;
    };

    // Header column click → select column
    table.querySelectorAll('[data-col-head]').forEach((th) => {
      th.addEventListener('pointerdown', (event) => {
        if (!isPrimaryPointer(event)) return;
        if (event.detail >= 2) return; // double click → rename
        event.preventDefault();
        const col = Number(th.dataset.colHead);
        selection = { start: { row: 0, col }, end: { row: sheet.rows.length - 1, col } };
        activeCell = { row: 0, col };
        refreshSelectionVisual();
        updateFormulaBar();
        updateSheetStatus();
      });
      th.addEventListener('blur', () => {
        if (sheet.headerRow === false) return;
        sheet.headers[Number(th.dataset.colHead)] = th.textContent.trim() || columnName(Number(th.dataset.colHead));
      });
      th.addEventListener('contextmenu', (event) => openColumnMenu(event, Number(th.dataset.colHead)));
    });
    table.querySelectorAll('[data-row-head]').forEach((rh) => {
      rh.addEventListener('pointerdown', (event) => {
        if (!isPrimaryPointer(event)) return;
        event.preventDefault();
        const row = Number(rh.dataset.rowHead);
        selection = { start: { row, col: 0 }, end: { row, col: sheet.headers.length - 1 } };
        activeCell = { row, col: 0 };
        refreshSelectionVisual();
        updateFormulaBar();
        updateSheetStatus();
      });
      rh.addEventListener('contextmenu', (event) => openRowMenu(event, Number(rh.dataset.rowHead)));
    });

    table.addEventListener('pointerdown', (event) => {
      if (!isPrimaryPointer(event)) return;
      const cell = event.target.closest('.oo-sheet-cell:not(.is-merged-hidden)');
      if (!cell) return;
      const row = Number(cell.dataset.row);
      const col = Number(cell.dataset.col);
      if (event.shiftKey) {
        // Shift+click extends the range from the active cell; focus (and the anchor) stay where they are.
        event.preventDefault();
        selection.end = { row, col };
        refreshSelectionVisual();
        updateSheetStatus();
      } else {
        startRangeAt(row, col);
        dragSelecting = { id: event.pointerId, moved: false, cell };
        try { cell.setPointerCapture?.(event.pointerId); } catch {}
      }
    });
    table.addEventListener('pointermove', (event) => {
      if (!dragSelecting) return;
      if (event.pointerId !== dragSelecting.id) return;
      const target = document.elementFromPoint(event.clientX, event.clientY);
      const cell = target?.closest?.('.oo-sheet-cell:not(.is-merged-hidden)');
      if (!cell) return;
      event.preventDefault();
      dragSelecting.moved = true;
      refreshSelectedCell(Number(cell.dataset.row), Number(cell.dataset.col));
    });
    const stopRangeSelection = (event) => {
      if (!dragSelecting || event.pointerId !== dragSelecting.id) return;
      const { moved, cell } = dragSelecting;
      dragSelecting = null;
      if (!moved && event.pointerType !== 'mouse') cell?.focus?.({ preventScroll: true });
    };
    table.addEventListener('pointerup', stopRangeSelection);
    table.addEventListener('pointercancel', stopRangeSelection);

    table.addEventListener('touchstart', (event) => {
      if (event.touches.length !== 1) {
        clearTouchSelecting();
        return;
      }
      const touch = event.touches[0];
      const cell = cellFromTouch(touch);
      if (!cell) return;
      const row = Number(cell.dataset.row);
      const col = Number(cell.dataset.col);
      clearTouchSelecting();
      touchSelecting = {
        id: touch.identifier,
        startX: touch.clientX,
        startY: touch.clientY,
        row,
        col,
        started: false,
        timer: window.setTimeout(() => {
          if (!touchSelecting || touchSelecting.id !== touch.identifier) return;
          touchSelecting.started = true;
          startRangeAt(row, col);
        }, 260),
      };
    }, { passive: false });
    table.addEventListener('touchmove', (event) => {
      if (!touchSelecting) return;
      const touch = Array.from(event.touches).find((item) => item.identifier === touchSelecting.id);
      if (!touch) return;
      const delta = Math.hypot(touch.clientX - touchSelecting.startX, touch.clientY - touchSelecting.startY);
      if (!touchSelecting.started && delta > 10) {
        clearTouchSelecting();
        return;
      }
      if (!touchSelecting.started) return;
      const cell = cellFromTouch(touch);
      if (!cell) return;
      event.preventDefault();
      refreshSelectedCell(Number(cell.dataset.row), Number(cell.dataset.col));
    }, { passive: false });
    const finishTouchSelection = (event) => {
      if (!touchSelecting) return;
      const ended = Array.from(event.changedTouches || []).some((touch) => touch.identifier === touchSelecting.id);
      if (!ended) return;
      if (touchSelecting.started) event.preventDefault();
      clearTouchSelecting();
    };
    table.addEventListener('touchend', finishTouchSelection, { passive: false });
    table.addEventListener('touchcancel', finishTouchSelection, { passive: false });

    table.querySelectorAll('.oo-sheet-cell').forEach((cell) => {
      cell.addEventListener('focus', () => {
        const row = Number(cell.dataset.row);
        const col = Number(cell.dataset.col);
        activeCell = { row, col };
        selection = { start: { row, col }, end: { row, col } };
        refreshSelectionVisual();
        updateFormulaBar();
        // Ready mode (as in desktop spreadsheets): the cell keeps showing its formatted value (the formula bar shows
        // the raw one) and its content is selected, so typing replaces it and the arrow keys move between cells.
        // Typing switches to "enter" mode, F2 / double-click to "edit" mode with the raw value (arrows move the caret).
        cell.dataset.mode = 'ready';
        selectCellText(cell);
      });
      // A click places the caret after focus ran; in ready mode select the whole content again.
      // WebKit moves the caret once more after the click event: select again on the next task too.
      cell.addEventListener('click', () => {
        const reselect = () => { if (cell.dataset.mode === 'ready' && document.activeElement === cell) selectCellText(cell); };
        reselect();
        setTimeout(reselect, 0);
      });
      cell.addEventListener('dblclick', (event) => {
        if (document.activeElement !== cell) return;
        if (cell.dataset.mode === 'ready') showRawForEditing(cell);
        cell.dataset.mode = 'edit';
        const range = document.caretRangeFromPoint?.(event.clientX, event.clientY);
        if (range && cell.contains(range.startContainer)) {
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        } else placeCaretAtEnd(cell);
      });
      cell.addEventListener('blur', () => {
        // Rendering a newly opened workbook can detach the previously focused
        // cell; its delayed blur must not write into the replacement sheet.
        if (sheets[activeSheet] !== sheet) return;
        const row = Number(cell.dataset.row);
        const col = Number(cell.dataset.col);
        const mode = cell.dataset.mode;
        delete cell.dataset.mode;
        // Nothing was typed: the cell still shows its formatted value, which must not overwrite the raw one.
        if (mode === 'ready') return;
        const value = cell.textContent;
        if (value !== (sheets[activeSheet].rows[row]?.[col] ?? '')) sheetChangedSinceRender = true;
        setRawValue(row, col, value);
        const raw = sheets[activeSheet].rows[row]?.[col] ?? '';
        cell.dataset.raw = raw;
        cell.innerHTML = formatCellHtml(sheets[activeSheet], row, col, displayCell(row, col, raw));
        updateSheetStatus();
        pushHistory();
      });
      cell.addEventListener('keydown', (event) => handleCellKey(event, cell));
      cell.addEventListener('contextmenu', (event) => openCellMenu(event, cell));
      cell.addEventListener('input', () => {
        if (cell.dataset.mode === 'ready') cell.dataset.mode = 'enter';
        updateFormulaBar(cell.textContent);
      });
    });
  }

  /** Swap the formatted value for the raw one (formula, unformatted number) before editing in place. */
  function showRawForEditing(cell) {
    cell.textContent = sheets[activeSheet].rows[Number(cell.dataset.row)]?.[Number(cell.dataset.col)] ?? '';
  }
  function showFormatted(cell) {
    const row = Number(cell.dataset.row);
    const col = Number(cell.dataset.col);
    const raw = sheets[activeSheet].rows[row]?.[col] ?? '';
    cell.innerHTML = formatCellHtml(sheets[activeSheet], row, col, displayCell(row, col, raw));
  }
  function selectCellText(cell) {
    const range = document.createRange();
    range.selectNodeContents(cell);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }
  function placeCaretAtEnd(cell) {
    const range = document.createRange();
    range.selectNodeContents(cell);
    range.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function handleCellKey(event, cell) {
    const row = Number(cell.dataset.row);
    const col = Number(cell.dataset.col);
    const sheet = sheets[activeSheet];
    const mode = cell.dataset.mode || 'ready';
    const mod = event.ctrlKey || event.metaKey;
    const arrows = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      cell.blur();
      moveTo(row + 1, col);
    } else if (event.key === 'Tab') {
      event.preventDefault();
      cell.blur();
      moveTo(row, col + (event.shiftKey ? -1 : 1));
    } else if (event.key === 'Escape') {
      // Cancel the edit and stay on the cell (the blur below would otherwise commit nothing and drop the focus).
      if (mode === 'ready') return;
      event.preventDefault();
      showFormatted(cell);
      cell.dataset.mode = 'ready';
      selectCellText(cell);
      updateFormulaBar();
    } else if (event.key === 'F2') {
      event.preventDefault();
      if (mode === 'ready') showRawForEditing(cell);
      cell.dataset.mode = 'edit';
      placeCaretAtEnd(cell);
    } else if (arrows[event.key] && !event.altKey && !mod && mode !== 'edit') {
      event.preventDefault();
      const [dr, dc] = arrows[event.key];
      if (event.shiftKey && mode === 'ready') { extendSelectionBy(dr, dc); return; }
      cell.blur();
      moveTo(row + dr, col + dc);
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && mode === 'ready') {
      // Ready mode clears every selected cell (not just the text of this one).
      event.preventDefault();
      forEachInSelection((r, cc) => setRawValue(r, cc, ''));
      renderActiveSheet(true); pushHistory();
      focusActiveCell();
    } else if (mod && mode === 'ready' && !event.altKey) {
      // Sheet shortcuts work on the selected range while no text is being edited.
      const key = event.key.toLowerCase();
      if (key === 'z') { event.preventDefault(); if (event.shiftKey) redo(); else undo(); focusActiveCell(); }
      else if (key === 'y') { event.preventDefault(); redo(); focusActiveCell(); }
      else if (key === 'c') { event.preventDefault(); copySelection(false); }
      else if (key === 'x') { event.preventDefault(); copySelection(true); focusActiveCell(); }
      else if (key === 'v') { event.preventDefault(); pasteClipboard().then(() => focusActiveCell()); }
    }
  }
  /** Shift+arrow: grow or shrink the range from the active cell, which keeps the focus. */
  function extendSelectionBy(dr, dc) {
    const sheet = sheets[activeSheet];
    const end = selection.end || activeCell;
    selection = {
      start: { ...activeCell },
      end: {
        row: Math.min(Math.max(0, end.row + dr), sheet.rows.length - 1),
        col: Math.min(Math.max(0, end.col + dc), sheet.headers.length - 1),
      },
    };
    refreshSelectionVisual();
    updateSheetStatus();
    wrap.querySelector(`[data-row="${selection.end.row}"][data-col="${selection.end.col}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  function moveTo(row, col) {
    const sheet = sheets[activeSheet];
    const r = Math.min(Math.max(0, row), sheet.rows.length - 1);
    const cc = Math.min(Math.max(0, col), sheet.headers.length - 1);
    selection = { start: { row: r, col: cc }, end: { row: r, col: cc } };
    activeCell = { row: r, col: cc };
    // Plain navigation keeps the rendered grid: re-rendering every cell on each arrow key / Enter / Tab is slow on
    // big sheets and leaves a frame without a focused cell, which swallowed fast typing. Only a changed value
    // (formulas and conditional formats may depend on it) or a row outside the rendered window needs a render.
    let target = wrap.querySelector(`.oo-sheet-cell[data-row="${r}"][data-col="${cc}"]:not(.is-merged-hidden)`);
    if (!target || sheetChangedSinceRender) {
      // Same clamp as renderActiveSheet, or the scroll handler sees a different window near the end and draws again.
      if (!target) virtualWindowStart = Math.min(Math.max(0, r - VIRTUAL_OVERSCAN), Math.max(0, sheet.rows.length - VIRTUAL_WINDOW_SIZE));
      renderActiveSheet(true);
      target = wrap.querySelector(`.oo-sheet-cell[data-row="${r}"][data-col="${cc}"]:not(.is-merged-hidden)`);
    } else {
      refreshSelectionVisual();
      updateSheetStatus();
    }
    focusCellForTyping(target);
  }
  /** Focus a cell in ready mode (WebKit places a caret at the start after focus(), so select the content again). */
  function focusCellForTyping(cell) {
    if (!cell) return;
    cell.focus();
    if (document.activeElement === cell && cell.dataset.mode === 'ready') selectCellText(cell);
  }
  function focusActiveCell() {
    requestAnimationFrame(() => {
      const cell = wrap.querySelector(`[data-row="${activeCell.row}"][data-col="${activeCell.col}"]`);
      focusCellForTyping(cell);
    });
  }
  function refreshSelectionVisual() {
    const sel = normalizedSelection();
    wrap.querySelectorAll('.oo-sheet-cell').forEach((cell) => {
      const row = Number(cell.dataset.row);
      const col = Number(cell.dataset.col);
      const inRange = row >= sel.startRow && row <= sel.endRow && col >= sel.startCol && col <= sel.endCol;
      cell.classList.toggle('in-range', inRange && !(row === activeCell.row && col === activeCell.col));
      cell.classList.toggle('active', row === activeCell.row && col === activeCell.col);
    });
  }
  function updateFormulaBar(override) {
    const value = override !== undefined ? override : (sheets[activeSheet]?.rows[activeCell.row]?.[activeCell.col] ?? '');
    activeCellEl.textContent = `${columnName(activeCell.col)}${activeCell.row + 1}`;
    formulaInput.value = value;
  }
  function updateSheetStatus() {
    const sheet = sheets[activeSheet];
    const total = sheet ? sheet.rows.length * sheet.headers.length : 0;
    status.textContent = `${sheets.length} sheet${sheets.length === 1 ? '' : 's'} · ${total.toLocaleString('en-US')} cells · ${workbookName}${importNote ? ` · ${importNote}` : ''}`;
    options.onStatus?.({ name: workbookName });

    const sel = normalizedSelection();
    const numbers = [];
    let count = 0;
    forEachInSelection((row, col) => {
      const val = displayCell(row, col);
      const num = parseSheetNumber(val);
      if (Number.isFinite(num) && val !== '') numbers.push(num);
      if (val !== '') count++;
    });
    const sum = numbers.reduce((acc, v) => acc + v, 0);
    const avg = numbers.length ? sum / numbers.length : 0;
    const span = `${columnName(sel.startCol)}${sel.startRow + 1}:${columnName(sel.endCol)}${sel.endRow + 1}`;
    selectionStats.textContent = `${span} · count ${count} · sum ${formatNumber(sum)} · avg ${formatNumber(avg)}`;
  }

  /* ---- Display helpers ---- */

  function displayCell(row, col, rawOverride) {
    const sheet = sheets[activeSheet];
    const raw = rawOverride !== undefined ? rawOverride : (sheet?.rows[row]?.[col] ?? '');
    const text = String(raw ?? '');
    if (text.startsWith('=')) {
      try { return formatNumberByStyle(evaluateFormula(text.slice(1)), getCellStyle(row, col)); }
      catch { return '#ERR'; }
    }
    return formatNumberByStyle(text, getCellStyle(row, col));
  }

  function formatCellHtml(sheet, row, col, value) {
    const text = escapeHtml(value);
    const image = sheet.images?.find((item) => item.row === row && item.col === col);
    if (image) return `<img class="oo-sheet-thumb" src="${escapeHtml(image.src)}" alt="${escapeHtml(image.name || 'Cell image')}"><span>${text}</span>`;
    const sparkline = sheet.sparklines?.[cellKey(row, col)];
    if (sparkline) return renderSparkline(sparkline) + (text ? `<span class="oo-spark-label">${text}</span>` : '');
    const link = sheet.hyperlinks?.[cellKey(row, col)];
    if (link) return `<a href="${escapeHtml(link)}" target="_blank" rel="noopener">${text || escapeHtml(link)}</a>`;
    return text;
  }
  function renderSparkline({ kind, values }) {
    if (!values?.length) return '';
    const min = Math.min(...values);
    const max = Math.max(...values);
    const range = max - min || 1;
    const w = 80, h = 22, pad = 2;
    if (kind === 'bar') {
      const bw = (w - pad * 2) / values.length;
      const bars = values.map((v, i) => {
        const bh = ((v - min) / range) * (h - pad * 2);
        return `<rect x="${pad + i * bw}" y="${h - pad - bh}" width="${Math.max(1, bw - 1)}" height="${bh}" fill="currentColor"></rect>`;
      }).join('');
      return `<svg class="oo-sparkline" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="color:var(--accent-color)">${bars}</svg>`;
    }
    const dx = (w - pad * 2) / Math.max(1, values.length - 1);
    const points = values.map((v, i) => `${pad + i * dx},${pad + (h - pad * 2) - ((v - min) / range) * (h - pad * 2)}`).join(' ');
    return `<svg class="oo-sparkline" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="color:var(--accent-color)"><polyline points="${points}" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>`;
  }
  function cellTitleParts(sheet, row, col) {
    const parts = [];
    const key = cellKey(row, col);
    if (sheet.comments?.[key]) parts.push(`Comment: ${sheet.comments[key]}`);
    if (sheet.hyperlinks?.[key]) parts.push(`Link: ${sheet.hyperlinks[key]}`);
    if (sheet.validations?.[key]) parts.push(`Allowed: ${sheet.validations[key].join(', ')}`);
    return parts.join('\n');
  }
  function cellStyleAttr(sheet, row, col, value) {
    const style = { ...(sheet.styles?.[cellKey(row, col)] || {}) };
    for (const rule of sheet.conditionalRules || []) {
      if (rule.col === col && String(value || '').toLowerCase().includes(String(rule.contains || '').toLowerCase())) {
        style.background = rule.background;
      }
    }
    const parts = [];
    if (style.bold) parts.push('font-weight:600');
    if (style.italic) parts.push('font-style:italic');
    const decorations = [];
    if (style.underline) decorations.push('underline');
    if (style.strikeThrough) decorations.push('line-through');
    if (decorations.length) parts.push(`text-decoration:${decorations.join(' ')}`);
    if (style.color) parts.push(`color:${safeCssColor(style.color)}`);
    if (style.background) parts.push(`background:${safeCssColor(style.background)}`);
    if (style.fontFamily) parts.push(`font-family:${cssEscape(style.fontFamily)}`);
    if (style.fontSize) parts.push(`font-size:${style.fontSize}`);
    if (style.alignH) parts.push(`text-align:${style.alignH}`);
    if (style.alignV) parts.push(`vertical-align:${style.alignV}`);
    if (style.wrap) parts.push('white-space:pre-wrap');
    if (style.locked) parts.push('outline:1px dashed rgba(0,0,0,0.25);outline-offset:-2px');
    const borders = style.borders || {};
    ['top', 'right', 'bottom', 'left'].forEach((side) => {
      if (borders[side]) parts.push(`border-${side}:${borders[side]}`);
    });
    return parts.join(';');
  }
  function safeCssColor(value) {
    const text = String(value || '').trim();
    if (/^#[0-9a-f]{3,8}$/i.test(text)) return text;
    if (/^[a-z]+$/i.test(text)) return text;
    if (/^rgba?\([\d\s.,%]+\)$/i.test(text)) return text;
    return 'transparent';
  }
  function cssEscape(value) {
    return String(value).replace(/[\r\n]/g, '');
  }

  /* ---- Number formatting ---- */

  function formatNumberByStyle(value, style) {
    const numberFormat = style?.numberFormat;
    const decimals = Number.isFinite(style?.decimals) ? style.decimals : null;
    if (!numberFormat) {
      if (decimals !== null) {
        const n = parseSheetNumber(value);
        if (Number.isFinite(n)) return n.toLocaleString(numberLocale, { useGrouping: false, minimumFractionDigits: decimals, maximumFractionDigits: decimals });
      }
      return String(value);
    }
    if (numberFormat === 'text') return String(value);
    const num = parseSheetNumber(value);
    if (numberFormat === 'date' || numberFormat === 'time' || numberFormat === 'datetime') {
      const date = parseDate(value);
      if (!date) return String(value);
      if (numberFormat === 'date') return date.toISOString().slice(0, 10);
      if (numberFormat === 'time') return date.toISOString().slice(11, 16);
      return `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 16)}`;
    }
    if (!Number.isFinite(num)) return String(value);
    const dec = (min, max) => decimals !== null ? { minimumFractionDigits: decimals, maximumFractionDigits: decimals } : { minimumFractionDigits: min, maximumFractionDigits: max };
    if (numberFormat === 'integer') return Math.round(num).toLocaleString(numberLocale, { useGrouping: false });
    if (numberFormat === 'number') return num.toLocaleString(numberLocale, { useGrouping: false, ...dec(0, 6) });
    if (numberFormat === 'currency') return num.toLocaleString(numberLocale, { style: 'currency', currency: 'USD', useGrouping: false, ...(decimals !== null ? { minimumFractionDigits: decimals, maximumFractionDigits: decimals } : {}) });
    if (numberFormat === 'eur') return num.toLocaleString(numberLocale, { style: 'currency', currency: 'EUR', useGrouping: false, ...(decimals !== null ? { minimumFractionDigits: decimals, maximumFractionDigits: decimals } : {}) });
    if (numberFormat === 'percent') {
      return num.toLocaleString(numberLocale, { style: 'percent', useGrouping: false, ...(decimals !== null ? { minimumFractionDigits: decimals, maximumFractionDigits: decimals } : { maximumFractionDigits: 2 }) });
    }
    if (numberFormat === 'scientific') return num.toExponential(decimals !== null ? decimals : 2);
    return String(value);
  }
  function parseDate(value) {
    const text = String(value || '').trim();
    if (!text) return null;
    const serial = parseSheetNumber(text);
    if (Number.isFinite(serial) && serial > 25569 && serial < 100000) {
      // looks like an Excel serial date
      return new Date((serial - 25569) * 86400 * 1000);
    }
    const date = new Date(text);
    return Number.isNaN(+date) ? null : date;
  }
  function formatNumber(num) {
    if (!Number.isFinite(num)) return '0';
    return num.toLocaleString(numberLocale, { maximumFractionDigits: 4 });
  }

  function parseSheetNumber(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
    let text = String(value ?? '').trim();
    if (!text) return NaN;
    const negativeParens = /^\(.*\)$/.test(text);
    text = text.replace(/^\((.*)\)$/, '$1').replace(/\u2212/g, '-');
    const percent = /%$/.test(text);
    text = text.replace(/%$/, '').replace(/[\s\u00a0\u202f'’]/g, '').replace(/[$€£¥]/g, '');
    if (!/^[+-]?(?:\d[\d.,]*|[.,]\d+)(?:[eE][+-]?\d+)?$/.test(text)) return NaN;

    const exponentMatch = text.match(/([eE][+-]?\d+)$/);
    const exponent = exponentMatch?.[1] || '';
    let mantissa = exponent ? text.slice(0, -exponent.length) : text;
    const sign = /^[+-]/.test(mantissa) ? mantissa[0] : '';
    if (sign) mantissa = mantissa.slice(1);
    const dotCount = (mantissa.match(/\./g) || []).length;
    const commaCount = (mantissa.match(/,/g) || []).length;

    if (dotCount && commaCount) {
      const decimal = mantissa.lastIndexOf('.') > mantissa.lastIndexOf(',') ? '.' : ',';
      const grouping = decimal === '.' ? /,/g : /\./g;
      mantissa = mantissa.replace(grouping, '');
      if (decimal === ',') mantissa = mantissa.replace(',', '.');
    } else if (commaCount) {
      const parts = mantissa.split(',');
      const grouped = commaCount > 1 && parts.slice(1).every(part => part.length === 3);
      if (grouped || (!usesDecimalComma && commaCount === 1 && parts[1]?.length === 3)) {
        mantissa = parts.join('');
      } else if (commaCount === 1) {
        mantissa = parts.join('.');
      } else {
        const decimal = parts.pop();
        mantissa = `${parts.join('')}.${decimal}`;
      }
    } else if (dotCount > 1) {
      const parts = mantissa.split('.');
      if (parts.slice(1).every(part => part.length === 3)) mantissa = parts.join('');
      else {
        const decimal = parts.pop();
        mantissa = `${parts.join('')}.${decimal}`;
      }
    }

    let parsed = Number(`${sign}${mantissa}${exponent}`);
    if (!Number.isFinite(parsed)) return NaN;
    if (negativeParens) parsed = -Math.abs(parsed);
    return percent ? parsed / 100 : parsed;
  }

  /* ---- Formula engine ---- */

  function evaluateFormula(expr) {
    const tokens = tokenize(expr);
    const out = [];
    const ops = [];
    // Track function call arity: each open paren that follows an fn pushes a counter.
    const argCounts = [];
    while (tokens.length) {
      const token = tokens.shift();
      if (token.type === 'number' || token.type === 'string' || token.type === 'bool') out.push(token);
      else if (token.type === 'cell') out.push({ type: 'cell', row: token.row, col: token.col });
      else if (token.type === 'range') out.push({ type: 'range', start: token.start, end: token.end });
      else if (token.type === 'fn') {
        ops.push(token);
        // Consume opening paren that must immediately follow fn names.
        const next = tokens.shift();
        if (!next || next.type !== 'lparen') throw new Error('Expected ( after function');
        ops.push(next);
        // Mark this paren level as belonging to fn token. A trailing comma will
        // increment the count so we know how many arguments to pop on close.
        argCounts.push({ fn: token, count: tokens[0]?.type === 'rparen' ? 0 : 1 });
      } else if (token.type === 'comma') {
        while (ops.length && ops[ops.length - 1].type !== 'lparen') out.push(ops.pop());
        if (argCounts.length) argCounts[argCounts.length - 1].count += 1;
      } else if (token.type === 'op' || token.type === 'cmp') {
        if (token.value === 'u-' || token.value === 'u+') {
          ops.push(token);
          continue;
        }
        while (ops.length) {
          const top = ops[ops.length - 1];
          const currentPrecedence = precedence(token.value);
          const topPrecedence = precedence(top.value);
          if ((top.type === 'op' || top.type === 'cmp') && topPrecedence >= currentPrecedence) out.push(ops.pop());
          else break;
        }
        ops.push(token);
      } else if (token.type === 'lparen') ops.push(token);
      else if (token.type === 'rparen') {
        while (ops.length && ops[ops.length - 1].type !== 'lparen') out.push(ops.pop());
        ops.pop();
        if (ops.length && ops[ops.length - 1].type === 'fn') {
          const fnToken = ops.pop();
          const meta = argCounts.pop();
          fnToken.arity = meta?.count ?? 0;
          out.push(fnToken);
        }
      }
    }
    while (ops.length) {
      const top = ops.pop();
      if (top.type === 'lparen' || top.type === 'rparen') continue;
      out.push(top);
    }
    const stack = [];
    out.forEach((token) => {
      if (token.type === 'number' || token.type === 'string' || token.type === 'bool' || token.type === 'range' || token.type === 'cell') {
        stack.push(token);
      } else if (token.type === 'op' || token.type === 'cmp') {
        const b = stack.pop();
        const unary = token.value === 'u-' || token.value === 'u+';
        const a = unary ? null : stack.pop();
        const result = unary
          ? (token.value === 'u-' ? -parseSheetNumber(scalarOf(b)) : parseSheetNumber(scalarOf(b)))
          : applyOp(token.value, scalarOf(a), scalarOf(b));
        if (typeof result === 'number' && !Number.isFinite(result)) throw new Error('Invalid arithmetic result');
        stack.push({ type: 'number', value: result });
      } else if (token.type === 'fn') {
        const args = [];
        for (let i = 0; i < (token.arity || 0); i++) args.unshift(stack.pop());
        const result = callFunction(token.value, args);
        const type = typeof result === 'number' ? 'number' : (typeof result === 'boolean' ? 'bool' : 'string');
        const value = type === 'bool' ? (result ? 1 : 0) : result;
        stack.push({ type: type === 'bool' ? 'number' : type, value });
      }
    });
    const result = stack.pop();
    if (!result) return '';
    if (result.type === 'cell') {
      const raw = rawValueAt(result.row, result.col);
      return raw === '' ? '' : String(raw);
    }
    if (result.type === 'range') {
      const cells = rangeCells(result);
      return cells[0] ? String(rawValueAt(cells[0].row, cells[0].col)) : '';
    }
    return String(result.value ?? '');
  }
  function precedence(op) {
    if (op === '=' || op === '<>' || op === '<' || op === '>' || op === '<=' || op === '>=') return 0;
    if (op === '+' || op === '-') return 1;
    if (op === '*' || op === '/') return 2;
    if (op === '^') return 3;
    if (op === 'u-' || op === 'u+') return 4;
    return -1;
  }
  function applyOp(op, a, b) {
    if (op === '=' || op === '<>' || op === '<' || op === '>' || op === '<=' || op === '>=') {
      const na = parseSheetNumber(a); const nb = parseSheetNumber(b);
      const bothNum = Number.isFinite(na) && Number.isFinite(nb);
      const lhs = bothNum ? na : (a == null ? '' : String(a));
      const rhs = bothNum ? nb : (b == null ? '' : String(b));
      switch (op) {
        case '=': return lhs === rhs ? 1 : 0;
        case '<>': return lhs !== rhs ? 1 : 0;
        case '<': return lhs < rhs ? 1 : 0;
        case '>': return lhs > rhs ? 1 : 0;
        case '<=': return lhs <= rhs ? 1 : 0;
        case '>=': return lhs >= rhs ? 1 : 0;
      }
    }
    const na = parseSheetNumber(a); const nb = parseSheetNumber(b);
    if (op === '+') return na + nb;
    if (op === '-') return na - nb;
    if (op === '*') return na * nb;
    if (op === '/') return nb === 0 ? NaN : na / nb;
    if (op === '^') return Math.pow(na, nb);
    if (op === '&') return String(a ?? '') + String(b ?? '');
    return NaN;
  }
  function scalarOf(item) {
    if (item == null) return 0;
    if (item.type === 'cell') return rawValueAt(item.row, item.col);
    if (item.type === 'range') {
      const cells = rangeCells(item);
      return cells[0] ? rawValueAt(cells[0].row, cells[0].col) : '';
    }
    return item.value;
  }
  function tokenize(expr) {
    const tokens = [];
    let i = 0;
    while (i < expr.length) {
      const ch = expr[i];
      if (/\s/.test(ch)) { i++; continue; }
      if (ch === ';' || (ch === ',' && !usesDecimalComma)) { tokens.push({ type: 'comma' }); i++; continue; }
      if (ch === '(') { tokens.push({ type: 'lparen' }); i++; continue; }
      if (ch === ')') { tokens.push({ type: 'rparen' }); i++; continue; }
      if (ch === '<' && expr[i + 1] === '=') { tokens.push({ type: 'cmp', value: '<=' }); i += 2; continue; }
      if (ch === '>' && expr[i + 1] === '=') { tokens.push({ type: 'cmp', value: '>=' }); i += 2; continue; }
      if (ch === '<' && expr[i + 1] === '>') { tokens.push({ type: 'cmp', value: '<>' }); i += 2; continue; }
      if (ch === '<' || ch === '>') { tokens.push({ type: 'cmp', value: ch }); i++; continue; }
      if (ch === '=') { tokens.push({ type: 'cmp', value: '=' }); i++; continue; }
      if (ch === '&') { tokens.push({ type: 'op', value: '&' }); i++; continue; }
      if ('+-*/^'.includes(ch)) {
        // Prefix signs bind tighter than exponentiation, as in Excel: -2^2 = 4.
        const last = tokens[tokens.length - 1];
        if ((ch === '-' || ch === '+') && (!last || ['op', 'cmp', 'lparen', 'comma', 'fn'].includes(last.type))) {
          tokens.push({ type: 'op', value: ch === '-' ? 'u-' : 'u+' });
          i++;
          continue;
        }
        tokens.push({ type: 'op', value: ch });
        i++;
        continue;
      }
      if (ch === '"') {
        let value = '';
        i++;
        while (i < expr.length && expr[i] !== '"') {
          if (expr[i] === '\\' && expr[i + 1]) { value += expr[i + 1]; i += 2; continue; }
          value += expr[i]; i++;
        }
        i++;
        tokens.push({ type: 'string', value });
        continue;
      }
      if (/[\d.]/.test(ch) || (usesDecimalComma && ch === ',' && /\d/.test(expr[i + 1] || ''))) {
        let value = '';
        const numberCharacter = usesDecimalComma ? /[\d.,]/ : /[\d.]/;
        while (i < expr.length && numberCharacter.test(expr[i])) { value += expr[i]; i++; }
        let parsed = parseSheetNumber(value);
        if (!Number.isFinite(parsed)) throw new Error(`Invalid number: ${value}`);
        if (expr[i] === '%' ) { i++; parsed /= 100; }
        tokens.push({ type: 'number', value: parsed });
        continue;
      }
      if (/[A-Za-z_$]/.test(ch)) {
        let name = '';
        while (i < expr.length && /[A-Za-z0-9_$]/.test(expr[i])) { name += expr[i]; i++; }
        if (expr[i] === '(') {
          tokens.push({ type: 'fn', value: name.toUpperCase() });
          continue;
        }
        const cellMatch = name.replace(/\$/g, '').match(/^([A-Z]+)(\d+)$/i);
        if (cellMatch) {
          const start = cellRefToIndex(name.replace(/\$/g, ''));
          if (expr[i] === ':') {
            i++;
            let endName = '';
            while (i < expr.length && /[A-Za-z0-9_$]/.test(expr[i])) { endName += expr[i]; i++; }
            const end = cellRefToIndex(endName.replace(/\$/g, ''));
            tokens.push({ type: 'range', start, end });
          } else {
            tokens.push({ type: 'cell', row: start.row, col: start.col });
          }
          continue;
        }
        const upper = name.toUpperCase();
        if (upper === 'TRUE') { tokens.push({ type: 'bool', value: 1 }); continue; }
        if (upper === 'FALSE') { tokens.push({ type: 'bool', value: 0 }); continue; }
        tokens.push({ type: 'string', value: name });
        continue;
      }
      i++;
    }
    return tokens;
  }
  function rangeCells({ start, end }) {
    const cells = [];
    for (let r = Math.min(start.row, end.row); r <= Math.max(start.row, end.row); r++) {
      for (let cc = Math.min(start.col, end.col); cc <= Math.max(start.col, end.col); cc++) {
        cells.push({ row: r, col: cc });
      }
    }
    return cells;
  }
  function numericValueAt(row, col) {
    const raw = sheets[activeSheet]?.rows[row]?.[col];
    if (raw === undefined || raw === null || raw === '') return 0;
    if (typeof raw === 'string' && raw.startsWith('=')) {
      try {
        const result = parseSheetNumber(evaluateFormula(raw.slice(1)));
        return Number.isFinite(result) ? result : 0;
      } catch { return 0; }
    }
    const num = parseSheetNumber(raw);
    return Number.isFinite(num) ? num : 0;
  }
  function rawValueAt(row, col) {
    const raw = sheets[activeSheet]?.rows[row]?.[col];
    if (raw === undefined || raw === null) return '';
    if (typeof raw === 'string' && raw.startsWith('=')) {
      try { return evaluateFormula(raw.slice(1)); } catch { return '#ERR'; }
    }
    return raw;
  }
  function rangeNumbers(arg) {
    if (!arg) return [];
    if (arg.type === 'range') return rangeCells(arg).map((c) => numericValueAt(c.row, c.col));
    if (arg.type === 'cell') return [numericValueAt(arg.row, arg.col)];
    if (arg.type === 'number') return [parseSheetNumber(arg.value)];
    if (arg.type === 'bool') return [parseSheetNumber(arg.value)];
    const num = parseSheetNumber(arg.value);
    return Number.isFinite(num) ? [num] : [];
  }
  function rangeValues(arg) {
    if (!arg) return [];
    if (arg.type === 'range') return rangeCells(arg).map((c) => rawValueAt(c.row, c.col));
    if (arg.type === 'cell') return [rawValueAt(arg.row, arg.col)];
    return [arg.value];
  }
  function argScalar(arg) {
    if (!arg) return '';
    if (arg.type === 'cell') return rawValueAt(arg.row, arg.col);
    if (arg.type === 'range') {
      const cells = rangeCells(arg);
      return cells[0] ? rawValueAt(cells[0].row, cells[0].col) : '';
    }
    return arg.value;
  }
  function argNumber(arg) {
    const v = argScalar(arg);
    if (v === '' || v == null) return 0;
    const n = parseSheetNumber(v);
    return Number.isFinite(n) ? n : 0;
  }
  function argTruthy(arg) {
    const v = argScalar(arg);
    if (typeof v === 'number') return Boolean(v);
    if (v == null || v === '') return false;
    if (typeof v === 'string') {
      const lower = v.toLowerCase();
      if (lower === 'true') return true;
      if (lower === 'false') return false;
      const n = parseSheetNumber(v);
      if (Number.isFinite(n)) return Boolean(n);
      return Boolean(v);
    }
    return Boolean(v);
  }

  function callFunction(name, args) {
    const flatNumbers = args.flatMap(rangeNumbers).filter(Number.isFinite);
    const flatValues = args.flatMap(rangeValues);
    switch (name) {
      case 'SUM': return flatNumbers.reduce((s, v) => s + v, 0);
      case 'SUMSQ': return flatNumbers.reduce((s, v) => s + v * v, 0);
      case 'AVG': case 'AVERAGE': return flatNumbers.length ? flatNumbers.reduce((s, v) => s + v, 0) / flatNumbers.length : 0;
      case 'MIN': return flatNumbers.length ? Math.min(...flatNumbers) : 0;
      case 'MAX': return flatNumbers.length ? Math.max(...flatNumbers) : 0;
      case 'COUNT': return flatValues.filter((v) => v !== '' && Number.isFinite(parseSheetNumber(v))).length;
      case 'COUNTA': return flatValues.filter((v) => v !== '' && v != null).length;
      case 'COUNTBLANK': return flatValues.filter((v) => v === '' || v == null).length;
      case 'PRODUCT': return flatNumbers.length ? flatNumbers.reduce((s, v) => s * v, 1) : 0;
      case 'MEDIAN': {
        const sorted = [...flatNumbers].sort((a, b) => a - b);
        if (!sorted.length) return 0;
        const m = Math.floor(sorted.length / 2);
        return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
      }
      case 'MODE': {
        const counts = new Map();
        flatNumbers.forEach((v) => counts.set(v, (counts.get(v) || 0) + 1));
        let best = NaN; let bestCount = 1;
        counts.forEach((count, value) => { if (count > bestCount) { best = value; bestCount = count; } });
        return Number.isFinite(best) ? best : 0;
      }
      case 'VAR': case 'VARIANCE': {
        if (flatNumbers.length < 2) return 0;
        const mean = flatNumbers.reduce((s, v) => s + v, 0) / flatNumbers.length;
        return flatNumbers.reduce((s, v) => s + (v - mean) ** 2, 0) / (flatNumbers.length - 1);
      }
      case 'STDEV': case 'STDEVS': {
        if (flatNumbers.length < 2) return 0;
        const mean = flatNumbers.reduce((s, v) => s + v, 0) / flatNumbers.length;
        return Math.sqrt(flatNumbers.reduce((s, v) => s + (v - mean) ** 2, 0) / (flatNumbers.length - 1));
      }
      case 'ROUND': return Math.round(argNumber(args[0]) * Math.pow(10, argNumber(args[1]))) / Math.pow(10, argNumber(args[1]));
      case 'ROUNDUP': { const n = argNumber(args[0]); const d = Math.pow(10, argNumber(args[1])); return Math.sign(n) * Math.ceil(Math.abs(n) * d) / d; }
      case 'ROUNDDOWN': { const n = argNumber(args[0]); const d = Math.pow(10, argNumber(args[1])); return Math.sign(n) * Math.floor(Math.abs(n) * d) / d; }
      case 'CEILING': return Math.ceil(argNumber(args[0]));
      case 'FLOOR': return Math.floor(argNumber(args[0]));
      case 'INT': return Math.floor(argNumber(args[0]));
      case 'TRUNC': { const n = argNumber(args[0]); const d = Math.pow(10, argNumber(args[1])); return Math.trunc(n * d) / d; }
      case 'ABS': return Math.abs(argNumber(args[0]));
      case 'SQRT': return Math.sqrt(argNumber(args[0]));
      case 'POWER': return Math.pow(argNumber(args[0]), argNumber(args[1]));
      case 'MOD': return argNumber(args[0]) % argNumber(args[1]);
      case 'SIGN': return Math.sign(argNumber(args[0]));
      case 'EXP': return Math.exp(argNumber(args[0]));
      case 'LN': return Math.log(argNumber(args[0]));
      case 'LOG': return args[1] ? Math.log(argNumber(args[0])) / Math.log(argNumber(args[1])) : Math.log10(argNumber(args[0]));
      case 'LOG10': return Math.log10(argNumber(args[0]));
      case 'LOG2': return Math.log2(argNumber(args[0]));
      case 'SIN': return Math.sin(argNumber(args[0]));
      case 'COS': return Math.cos(argNumber(args[0]));
      case 'TAN': return Math.tan(argNumber(args[0]));
      case 'ASIN': return Math.asin(argNumber(args[0]));
      case 'ACOS': return Math.acos(argNumber(args[0]));
      case 'ATAN': return Math.atan(argNumber(args[0]));
      case 'ATAN2': return Math.atan2(argNumber(args[0]), argNumber(args[1]));
      case 'DEGREES': return argNumber(args[0]) * 180 / Math.PI;
      case 'RADIANS': return argNumber(args[0]) * Math.PI / 180;
      case 'RAND': return Math.random();
      case 'RANDBETWEEN': return Math.floor(Math.random() * (argNumber(args[1]) - argNumber(args[0]) + 1)) + argNumber(args[0]);
      case 'PI': return Math.PI;
      case 'IF': return argTruthy(args[0]) ? argScalar(args[1]) : (args[2] ? argScalar(args[2]) : 0);
      case 'IFS': {
        for (let i = 0; i < args.length - 1; i += 2) {
          if (argTruthy(args[i])) return argScalar(args[i + 1]);
        }
        return '#NA';
      }
      case 'IFERROR': {
        const v = argScalar(args[0]);
        const text = String(v);
        if (text.startsWith('#') || (typeof v === 'number' && !Number.isFinite(v))) return argScalar(args[1]);
        return v;
      }
      case 'IFNA': {
        const v = argScalar(args[0]);
        return String(v) === '#NA' ? argScalar(args[1]) : v;
      }
      case 'AND': return args.every(argTruthy) ? 1 : 0;
      case 'OR': return args.some(argTruthy) ? 1 : 0;
      case 'NOT': return argTruthy(args[0]) ? 0 : 1;
      case 'XOR': return args.filter(argTruthy).length % 2 === 1 ? 1 : 0;
      case 'TRUE': return 1;
      case 'FALSE': return 0;
      case 'COUNTIF': {
        const needle = String(argScalar(args[1]) ?? '');
        return rangeValues(args[0]).filter((v) => matchCriterion(v, needle)).length;
      }
      case 'COUNTIFS': {
        const valSets = [];
        for (let i = 0; i < args.length; i += 2) {
          valSets.push({ values: rangeValues(args[i]), needle: String(argScalar(args[i + 1]) ?? '') });
        }
        const len = valSets[0]?.values.length || 0;
        let count = 0;
        for (let i = 0; i < len; i++) {
          if (valSets.every((s) => matchCriterion(s.values[i], s.needle))) count++;
        }
        return count;
      }
      case 'SUMIF': {
        const needle = String(argScalar(args[1]) ?? '');
        const values = rangeValues(args[0]);
        const sumRange = args[2] ? rangeValues(args[2]) : values;
        return values.reduce((sum, v, i) => matchCriterion(v, needle) ? sum + (parseSheetNumber(sumRange[i]) || 0) : sum, 0);
      }
      case 'SUMIFS': {
        const sumRange = rangeValues(args[0]);
        const sets = [];
        for (let i = 1; i < args.length; i += 2) {
          sets.push({ values: rangeValues(args[i]), needle: String(argScalar(args[i + 1]) ?? '') });
        }
        return sumRange.reduce((sum, v, i) => sets.every((s) => matchCriterion(s.values[i], s.needle)) ? sum + (parseSheetNumber(v) || 0) : sum, 0);
      }
      case 'AVERAGEIF': {
        const needle = String(argScalar(args[1]) ?? '');
        const values = rangeValues(args[0]);
        const sumRange = args[2] ? rangeValues(args[2]) : values;
        const matched = values.map((v, i) => matchCriterion(v, needle) ? parseSheetNumber(sumRange[i]) : null).filter((v) => v != null && Number.isFinite(v));
        return matched.length ? matched.reduce((s, v) => s + v, 0) / matched.length : 0;
      }
      case 'CONCAT': case 'CONCATENATE': case 'TEXTJOIN': {
        if (name === 'TEXTJOIN') {
          const sep = String(argScalar(args[0]) ?? '');
          return args.slice(2).flatMap(rangeValues).map((v) => String(v ?? '')).filter((v) => v !== '').join(sep);
        }
        return args.flatMap(rangeValues).map((v) => String(v ?? '')).join('');
      }
      case 'LEN': return String(argScalar(args[0]) ?? '').length;
      case 'LEFT': return String(argScalar(args[0]) ?? '').slice(0, argNumber(args[1]) || 1);
      case 'RIGHT': { const text = String(argScalar(args[0]) ?? ''); const n = argNumber(args[1]) || 1; return text.slice(-n); }
      case 'MID': return String(argScalar(args[0]) ?? '').substr(argNumber(args[1]) - 1, argNumber(args[2]));
      case 'UPPER': return String(argScalar(args[0]) ?? '').toUpperCase();
      case 'LOWER': return String(argScalar(args[0]) ?? '').toLowerCase();
      case 'PROPER': return String(argScalar(args[0]) ?? '').replace(/\w\S*/g, (t) => t[0].toUpperCase() + t.slice(1).toLowerCase());
      case 'TRIM': return String(argScalar(args[0]) ?? '').trim().replace(/\s+/g, ' ');
      case 'REPT': return String(argScalar(args[0]) ?? '').repeat(Math.max(0, argNumber(args[1])));
      case 'SUBSTITUTE': return String(argScalar(args[0]) ?? '').split(String(argScalar(args[1]) ?? '')).join(String(argScalar(args[2]) ?? ''));
      case 'REPLACE': {
        const text = String(argScalar(args[0]) ?? '');
        const pos = argNumber(args[1]) - 1;
        const len = argNumber(args[2]);
        return text.slice(0, pos) + String(argScalar(args[3]) ?? '') + text.slice(pos + len);
      }
      case 'FIND': case 'SEARCH': {
        const haystack = String(argScalar(args[1]) ?? '');
        const needle = String(argScalar(args[0]) ?? '');
        const idx = name === 'SEARCH'
          ? haystack.toLowerCase().indexOf(needle.toLowerCase())
          : haystack.indexOf(needle);
        return idx === -1 ? '#VALUE!' : idx + 1;
      }
      case 'CHAR': return String.fromCharCode(argNumber(args[0]));
      case 'CODE': return String(argScalar(args[0]) ?? '').charCodeAt(0) || 0;
      case 'VALUE': { const n = parseSheetNumber(argScalar(args[0])); return Number.isFinite(n) ? n : '#VALUE!'; }
      case 'TEXT': {
        const n = argNumber(args[0]);
        const fmt = String(argScalar(args[1]) ?? '');
        if (/0\.0/.test(fmt)) return n.toFixed((fmt.split('.')[1] || '').length);
        if (fmt.includes('%')) return (n * 100).toFixed(2) + '%';
        if (fmt.includes('$')) return '$' + n.toFixed(2);
        return String(n);
      }
      case 'NOW': return new Date().toISOString();
      case 'TODAY': return new Date().toISOString().slice(0, 10);
      case 'YEAR': return new Date(argScalar(args[0]) || Date.now()).getFullYear();
      case 'MONTH': return new Date(argScalar(args[0]) || Date.now()).getMonth() + 1;
      case 'DAY': return new Date(argScalar(args[0]) || Date.now()).getDate();
      case 'HOUR': return new Date(argScalar(args[0]) || Date.now()).getHours();
      case 'MINUTE': return new Date(argScalar(args[0]) || Date.now()).getMinutes();
      case 'SECOND': return new Date(argScalar(args[0]) || Date.now()).getSeconds();
      case 'DATE': return new Date(argNumber(args[0]), argNumber(args[1]) - 1, argNumber(args[2])).toISOString().slice(0, 10);
      case 'WEEKDAY': return new Date(argScalar(args[0]) || Date.now()).getDay() || 7;
      case 'DAYS': return Math.round((new Date(argScalar(args[0])).getTime() - new Date(argScalar(args[1])).getTime()) / 86400000);
      case 'EOMONTH': {
        const d = new Date(argScalar(args[0]));
        d.setMonth(d.getMonth() + argNumber(args[1]) + 1, 0);
        return d.toISOString().slice(0, 10);
      }
      case 'NETWORKDAYS': {
        const start = new Date(argScalar(args[0]));
        const end = new Date(argScalar(args[1]));
        let count = 0;
        for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
          if (d.getDay() !== 0 && d.getDay() !== 6) count++;
        }
        return count;
      }
      case 'PMT': {
        const rate = argNumber(args[0]);
        const periods = argNumber(args[1]);
        const present = argNumber(args[2]);
        if (!rate) return -present / periods;
        return -(present * rate * Math.pow(1 + rate, periods)) / (Math.pow(1 + rate, periods) - 1);
      }
      case 'FV': {
        const rate = argNumber(args[0]);
        const periods = argNumber(args[1]);
        const pmt = argNumber(args[2]);
        const present = argNumber(args[3]);
        if (!rate) return -(present + pmt * periods);
        return -(present * Math.pow(1 + rate, periods) + pmt * (Math.pow(1 + rate, periods) - 1) / rate);
      }
      case 'PV': {
        const rate = argNumber(args[0]);
        const periods = argNumber(args[1]);
        const pmt = argNumber(args[2]);
        if (!rate) return -pmt * periods;
        return -(pmt * (1 - Math.pow(1 + rate, -periods)) / rate);
      }
      case 'NPV': {
        const rate = argNumber(args[0]);
        const flow = args.slice(1).flatMap(rangeNumbers);
        return flow.reduce((sum, v, i) => sum + v / Math.pow(1 + rate, i + 1), 0);
      }
      case 'ROW': return args[0]?.type === 'cell' ? args[0].row + 1 : (args[0]?.type === 'range' ? args[0].start.row + 1 : activeCell.row + 1);
      case 'COLUMN': return args[0]?.type === 'cell' ? args[0].col + 1 : (args[0]?.type === 'range' ? args[0].start.col + 1 : activeCell.col + 1);
      case 'ROWS': return args[0]?.type === 'range' ? Math.abs(args[0].end.row - args[0].start.row) + 1 : 1;
      case 'COLUMNS': return args[0]?.type === 'range' ? Math.abs(args[0].end.col - args[0].start.col) + 1 : 1;
      case 'INDIRECT': {
        const ref = String(argScalar(args[0]) ?? '');
        const m = ref.match(/^([A-Z]+)(\d+)$/i);
        if (!m) return '#REF!';
        const idx = cellRefToIndex(ref);
        return rawValueAt(idx.row, idx.col);
      }
      case 'INDEX': {
        if (args[0]?.type !== 'range') return '';
        const cells = rangeCells(args[0]);
        const rowIdx = argNumber(args[1]) - 1;
        const colIdx = argNumber(args[2]) - 1;
        const width = Math.abs(args[0].end.col - args[0].start.col) + 1;
        const cell = cells[rowIdx * width + colIdx];
        return cell ? rawValueAt(cell.row, cell.col) : '';
      }
      case 'MATCH': {
        const needle = String(argScalar(args[0]) ?? '');
        const values = rangeValues(args[1]);
        const idx = values.findIndex((v) => String(v) === needle);
        return idx === -1 ? '#NA' : idx + 1;
      }
      case 'VLOOKUP': {
        const needle = String(argScalar(args[0]) ?? '');
        if (args[1]?.type !== 'range') return '#NA';
        const cells = rangeCells(args[1]);
        const width = Math.abs(args[1].end.col - args[1].start.col) + 1;
        const colIdx = argNumber(args[2]) - 1;
        for (let i = 0; i < cells.length; i += width) {
          const lookup = rawValueAt(cells[i].row, cells[i].col);
          if (String(lookup) === needle) {
            const target = cells[i + colIdx];
            return target ? rawValueAt(target.row, target.col) : '#NA';
          }
        }
        return '#NA';
      }
      case 'HLOOKUP': {
        const needle = String(argScalar(args[0]) ?? '');
        if (args[1]?.type !== 'range') return '#NA';
        const start = args[1].start;
        const end = args[1].end;
        const width = Math.abs(end.col - start.col) + 1;
        const rowIdx = argNumber(args[2]) - 1;
        for (let cc = 0; cc < width; cc++) {
          if (String(rawValueAt(start.row, start.col + cc)) === needle) {
            return rawValueAt(start.row + rowIdx, start.col + cc);
          }
        }
        return '#NA';
      }
      case 'XLOOKUP': {
        const needle = String(argScalar(args[0]) ?? '');
        const lookupRange = rangeValues(args[1]);
        const returnRange = rangeValues(args[2]);
        const idx = lookupRange.findIndex((v) => String(v) === needle);
        if (idx === -1) return args[3] ? argScalar(args[3]) : '#NA';
        return returnRange[idx] ?? '';
      }
      case 'ISBLANK': { const v = argScalar(args[0]); return v === '' || v == null ? 1 : 0; }
      case 'ISERROR': return String(argScalar(args[0])).startsWith('#') ? 1 : 0;
      case 'ISNUMBER': return Number.isFinite(parseSheetNumber(argScalar(args[0]))) ? 1 : 0;
      case 'ISTEXT': { const v = argScalar(args[0]); return typeof v === 'string' && !Number.isFinite(parseSheetNumber(v)) ? 1 : 0; }
      case 'ISLOGICAL': { const v = argScalar(args[0]); return v === true || v === false || v === 1 || v === 0 ? 1 : 0; }
      case 'ISEVEN': return argNumber(args[0]) % 2 === 0 ? 1 : 0;
      case 'ISODD': return Math.abs(argNumber(args[0]) % 2) === 1 ? 1 : 0;
      case 'NA': return '#NA';
      case 'ERROR.TYPE': { const v = String(argScalar(args[0])); return v.startsWith('#') ? 1 : '#NA'; }
      default: return '#NAME?';
    }
  }
  function matchCriterion(value, criterion) {
    if (!criterion) return value !== '';
    const match = criterion.match(/^(>=|<=|<>|>|<|=)?(.*)$/);
    const op = match?.[1] || '=';
    const target = match?.[2] ?? '';
    const a = parseSheetNumber(value);
    const b = parseSheetNumber(target);
    if (Number.isFinite(a) && Number.isFinite(b)) {
      if (op === '>=') return a >= b;
      if (op === '<=') return a <= b;
      if (op === '>') return a > b;
      if (op === '<') return a < b;
      if (op === '<>') return a !== b;
      return a === b;
    }
    if (op === '<>') return String(value) !== target;
    return String(value) === target;
  }

  /* ---- Context menus ---- */

  let openMenu = null;
  let menuReturnFocus = null;
  function closeMenu({ restoreFocus = false } = {}) {
    if (!openMenu) return;
    openMenu.remove();
    openMenu = null;
    if (restoreFocus) menuReturnFocus?.focus?.({ preventScroll: true });
    menuReturnFocus = null;
  }
  document.addEventListener('click', (event) => { if (openMenu && !openMenu.contains(event.target)) closeMenu(); });
  // G4: Escape closes the context menu (top-most layer) and returns focus to the cell/header it was opened on;
  // arrow keys, Home and End move between the items.
  document.addEventListener('keydown', (event) => {
    if (!openMenu) return;
    const items = [...openMenu.querySelectorAll('button')];
    const index = items.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeMenu({ restoreFocus: true });
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = event.key === 'ArrowDown' ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
      items[next]?.focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      items[event.key === 'Home' ? 0 : items.length - 1]?.focus();
    } else if (event.key === 'Tab') {
      closeMenu({ restoreFocus: true });
    }
  }, true);
  function showMenu(menu, event) {
    menu.setAttribute('role', 'menu');
    menu.querySelectorAll('button').forEach((button) => { button.type = 'button'; button.setAttribute('role', 'menuitem'); button.tabIndex = -1; });
    menu.querySelectorAll('hr').forEach((hr) => hr.setAttribute('role', 'separator'));
    menuReturnFocus = event.target?.closest?.('td, th, [tabindex], [contenteditable]') || event.target || null;
    document.body.append(menu);
    openMenu = menu;
    // Keep the menu inside the viewport.
    const rect = menu.getBoundingClientRect();
    const maxLeft = window.scrollX + document.documentElement.clientWidth - rect.width - 8;
    const maxTop = window.scrollY + window.innerHeight - rect.height - 8;
    menu.style.left = `${Math.max(window.scrollX + 8, Math.min(event.pageX, maxLeft))}px`;
    menu.style.top = `${Math.max(window.scrollY + 8, Math.min(event.pageY, maxTop))}px`;
    menu.querySelector('button')?.focus({ preventScroll: true });
  }

  function openCellMenu(event, cell) {
    event.preventDefault();
    closeMenu();
    const menu = document.createElement('div');
    menu.className = 'oo-sheet-context-menu';
    menu.style.left = `${event.pageX}px`;
    menu.style.top = `${event.pageY}px`;
    menu.innerHTML = `
      <button data-action="cut">Cut</button>
      <button data-action="copy">Copy</button>
      <button data-action="paste">Paste</button>
      <hr>
      <button data-action="insert-row-above">Insert row above</button>
      <button data-action="insert-row-below">Insert row below</button>
      <button data-action="insert-col-left">Insert column left</button>
      <button data-action="insert-col-right">Insert column right</button>
      <hr>
      <button data-action="delete-row">Delete row</button>
      <button data-action="delete-col">Delete column</button>
      <hr>
      <button data-action="merge">Merge selection</button>
      <button data-action="unmerge">Unmerge</button>
    `;
    menu.addEventListener('click', (e) => {
      const action = e.target.closest('button')?.dataset.action;
      if (!action) return;
      const row = Number(cell.dataset.row);
      const col = Number(cell.dataset.col);
      closeMenu();
      switch (action) {
        case 'cut': copySelection(true); break;
        case 'copy': copySelection(false); break;
        case 'paste': pasteClipboard(); break;
        case 'insert-row-above': insertRowAt(row); break;
        case 'insert-row-below': insertRowAt(row + 1); break;
        case 'insert-col-left': insertColAt(col); break;
        case 'insert-col-right': insertColAt(col + 1); break;
        case 'delete-row': deleteRowAt(row); break;
        case 'delete-col': deleteColAt(col); break;
        case 'merge': mergeSelection(); break;
        case 'unmerge': unmergeSelection(); break;
      }
    });
    showMenu(menu, event);
  }
  function openRowMenu(event, row) {
    event.preventDefault();
    closeMenu();
    const menu = document.createElement('div');
    menu.className = 'oo-sheet-context-menu';
    menu.style.left = `${event.pageX}px`;
    menu.style.top = `${event.pageY}px`;
    menu.innerHTML = `
      <button data-action="row-above">Insert row above</button>
      <button data-action="row-below">Insert row below</button>
      <button data-action="row-del">Delete row</button>
    `;
    menu.addEventListener('click', (e) => {
      const action = e.target.closest('button')?.dataset.action;
      closeMenu();
      if (action === 'row-above') insertRowAt(row);
      else if (action === 'row-below') insertRowAt(row + 1);
      else if (action === 'row-del') deleteRowAt(row);
    });
    showMenu(menu, event);
  }
  function openColumnMenu(event, col) {
    event.preventDefault();
    closeMenu();
    const menu = document.createElement('div');
    menu.className = 'oo-sheet-context-menu';
    menu.style.left = `${event.pageX}px`;
    menu.style.top = `${event.pageY}px`;
    menu.innerHTML = `
      <button data-action="col-left">Insert column left</button>
      <button data-action="col-right">Insert column right</button>
      <button data-action="col-del">Delete column</button>
      <hr>
      <button data-action="sort-asc">Sort A→Z</button>
      <button data-action="sort-desc">Sort Z→A</button>
    `;
    menu.addEventListener('click', (e) => {
      const action = e.target.closest('button')?.dataset.action;
      closeMenu();
      if (action === 'col-left') insertColAt(col);
      else if (action === 'col-right') insertColAt(col + 1);
      else if (action === 'col-del') deleteColAt(col);
      else if (action === 'sort-asc') { setActiveCell(0, col); sortByActiveColumn(1); }
      else if (action === 'sort-desc') { setActiveCell(0, col); sortByActiveColumn(-1); }
    });
    showMenu(menu, event);
  }

  return {
    openFile: openSheetFile,
  };
}

/* ================================================================== *
 * Helpers shared by Docs + Sheets
 * ================================================================== */

const SHEET_DECIMAL_KEY = 'fw:sheet-decimal';
function readSheetDecimalComma() {
  try { return localStorage.getItem(SHEET_DECIMAL_KEY) === 'comma'; } catch { return false; }
}
function writeSheetDecimalComma(on) {
  try { localStorage.setItem(SHEET_DECIMAL_KEY, on ? 'comma' : 'point'); } catch { /* storage blocked: session only */ }
}

/**
 * Print the editor. Every viewer tab stays mounted on the Viewers page; the print CSS (office-canvas.css) shows only
 * the active tab and, inside it, only the paper / grid — never another viewer or UI chrome.
 */
function printActiveViewer() {
  window.print();
}

function createBlankSheet(name, rows, cols) {
  return {
    name,
    headerRow: false,
    headers: Array.from({ length: cols }, (_, i) => columnName(i)),
    rows: Array.from({ length: rows }, () => blankRow(cols)),
    styles: {},
    comments: {},
    hyperlinks: {},
    images: [],
    validations: {},
    conditionalRules: [],
    merges: [],
    frozenRows: 0,
    frozenCols: 0
  };
}
function blankRow(cols) {
  return Array.from({ length: cols }, () => '');
}
function cellKey(row, col) {
  return `${row}:${col}`;
}
/**
 * `headerRow`: the first line of a CSV/TSV/JSON file is the sheet's header (edited in the column heads, saved as the
 * first line). Workbooks and new sheets have none: the heads are the column letters and row 1 is the first row.
 */
function normalizeSheet(sheet) {
  const headerRow = sheet.headerRow !== false;
  const width = maxRowWidth(sheet.rows, Math.max(1, sheet.headers?.length || 0));
  const headers = Array.from({ length: width }, (_, i) => (headerRow ? String(sheet.headers?.[i] || columnName(i)) : columnName(i)));
  // Every grid render normalizes the active sheet: rows that already have the full width are kept as they are (copying
  // 150 000 rows took most of the time of each edit on big files); short or missing rows are padded with ''.
  const rows = (sheet.rows?.length ? sheet.rows : [blankRow(width)]).map((row) =>
    Array.isArray(row) && row.length === width && row.every((cell) => typeof cell === 'string')
      ? row
      : Array.from({ length: width }, (_, i) => row?.[i] == null ? '' : String(row[i]))
  );
  return {
    name: sheet.name || 'Sheet1',
    headerRow,
    headers,
    rows,
    styles: sheet.styles || {},
    comments: sheet.comments || {},
    hyperlinks: sheet.hyperlinks || {},
    images: sheet.images || [],
    validations: sheet.validations || {},
    conditionalRules: sheet.conditionalRules || [],
    merges: sheet.merges || [],
    frozenRows: sheet.frozenRows || 0,
    frozenCols: sheet.frozenCols || 0,
    kept: sheet.kept || null
  };
}
function rowsToSheet(name, rows) {
  const aoa = rows && rows.length ? rows : [[]];
  const width = maxRowWidth(aoa);
  const headers = Array.from({ length: width }, (_, i) => String(aoa[0]?.[i] || columnName(i)));
  const body = aoa.slice(1).map((row) => Array.from({ length: width }, (_, i) => row[i] == null ? '' : String(row[i])));
  return normalizeSheet({ name, headers, rows: body.length ? body : [blankRow(width)] });
}
function jsonToSheets(data) {
  if (SHEET_SNAPSHOT_TYPES.has(data?.type) && Array.isArray(data.sheets)) return data.sheets.map(normalizeSheet);
  if (Array.isArray(data)) return [recordsToSheet('Sheet1', data)];
  if (data && typeof data === 'object') {
    const entries = Object.entries(data).filter(([, value]) => Array.isArray(value));
    if (entries.length) return entries.map(([name, value]) => recordsToSheet(name, value));
  }
  throw new Error('JSON must be a Fernwork snapshot, array of records, or object of sheet arrays.');
}
function recordsToSheet(name, records) {
  if (!records.length) return createBlankSheet(name, 30, 12);
  if (Array.isArray(records[0])) return rowsToSheet(name, records);
  const headers = [...records.reduce((set, row) => {
    if (row && typeof row === 'object') Object.keys(row).forEach((key) => set.add(key));
    return set;
  }, new Set())];
  const rows = records.map((row) => headers.map((header) => row?.[header] == null ? '' : String(row[header])));
  return normalizeSheet({ name, headers, rows });
}
function sheetToDelimited(sheet, delimiter, eol = '\n') {
  const lines = sheet.headerRow === false ? sheet.rows : [sheet.headers, ...sheet.rows];
  // Trailing empty rows and columns of the grid are not data (a new 30 × 12 sheet with two cells saves two cells).
  let rows = lines.length;
  while (rows > 1 && lines[rows - 1].every((cell) => cell === '' || cell == null)) rows -= 1;
  let cols = 1;
  lines.slice(0, rows).forEach((row) => { for (let i = row.length - 1; i >= cols; i--) if (row[i] !== '' && row[i] != null) { cols = i + 1; break; } });
  return lines.slice(0, rows)
    .map((row) => Array.from({ length: cols }, (_, i) => escapeDelimited(row[i], delimiter)).join(delimiter))
    .join(eol) + eol;
}
function escapeDelimited(value, delimiter) {
  const text = String(value ?? '');
  if (text.includes('"') || text.includes('\n') || text.includes('\r') || text.includes(delimiter)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}
function columnName(index) {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}
function safeSheetName(name) {
  return String(name || 'Sheet1').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Sheet1';
}
function cellRefToIndex(ref) {
  const match = String(ref).match(/^([A-Z]+)(\d+)$/i);
  if (!match) throw new Error(`Invalid cell reference: ${ref}`);
  let col = 0;
  for (const ch of match[1].toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { row: Number(match[2]) - 1, col: col - 1 };
}

function buildChartSvg(type, items, title) {
  if (type === 'pie') return buildPieSvg(items, title);
  if (type === 'line') return buildLineSvg(items, title);
  if (type === 'column') return buildColumnSvg(items, title);
  return buildBarSvg(items, title);
}
// Chart series colours (the kit's --series-* in light; data colours, not the tool accent).
const CHART_COLORS = ['#2563eb', '#ea580c', '#7c3aed', '#dc2626', '#0d9488', '#ca8a04', '#db2777', '#4b5563', '#0891b2', '#a16207'];
function buildBarSvg(items, title) {
  const width = 920, height = 80 + items.length * 28, pad = 140;
  const max = Math.max(...items.map((item) => Math.abs(item.value)), 1);
  const bars = items.map((item, index) => {
    const y = 56 + index * 28;
    const w = Math.round((Math.abs(item.value) / max) * (width - pad - 60));
    return `<rect x="${pad}" y="${y - 12}" width="${w}" height="20" rx="4" fill="${CHART_COLORS[0]}"/><text x="${pad + w + 8}" y="${y + 4}" font-size="12" fill="#525252">${escapeHtml(formatLabelValue(item.value))}</text><text x="${pad - 8}" y="${y + 4}" font-size="12" text-anchor="end" fill="#171717">${escapeHtml(String(item.label)).slice(0, 18)}</text>`;
  }).join('');
  return svgWrap(width, height, title, `${bars}`);
}
function buildColumnSvg(items, title) {
  const width = 920, height = 520, pad = 70;
  const max = Math.max(...items.map((item) => Math.abs(item.value)), 1);
  const barWidth = Math.max(8, (width - pad * 2) / items.length - 8);
  const bars = items.map((item, index) => {
    const x = pad + index * ((width - pad * 2) / items.length);
    const h = Math.round((Math.abs(item.value) / max) * (height - pad * 2));
    const y = height - pad - h;
    return `<rect x="${x}" y="${y}" width="${barWidth}" height="${h}" rx="6" fill="${CHART_COLORS[0]}"/><text x="${x + barWidth / 2}" y="${height - 24}" font-size="11" text-anchor="middle" fill="#737373">${escapeHtml(String(item.label)).slice(0, 12)}</text>`;
  }).join('');
  return svgWrap(width, height, title, `<line x1="${pad}" y1="${height - pad}" x2="${width - pad}" y2="${height - pad}" stroke="#d4d4d4"/><line x1="${pad}" y1="${pad}" x2="${pad}" y2="${height - pad}" stroke="#d4d4d4"/>${bars}`);
}
function buildLineSvg(items, title) {
  const width = 920, height = 480, pad = 70;
  const max = Math.max(...items.map((item) => item.value), 1);
  const min = Math.min(...items.map((item) => item.value), 0);
  const span = max - min || 1;
  const stepX = (width - pad * 2) / Math.max(1, items.length - 1);
  const points = items.map((item, index) => `${pad + index * stepX},${height - pad - ((item.value - min) / span) * (height - pad * 2)}`).join(' ');
  const dots = items.map((item, index) => `<circle cx="${pad + index * stepX}" cy="${height - pad - ((item.value - min) / span) * (height - pad * 2)}" r="4" fill="${CHART_COLORS[0]}"/>`).join('');
  const labels = items.map((item, index) => `<text x="${pad + index * stepX}" y="${height - pad + 18}" font-size="11" text-anchor="middle" fill="#737373">${escapeHtml(String(item.label)).slice(0, 10)}</text>`).join('');
  return svgWrap(width, height, title, `<line x1="${pad}" y1="${height - pad}" x2="${width - pad}" y2="${height - pad}" stroke="#d4d4d4"/><line x1="${pad}" y1="${pad}" x2="${pad}" y2="${height - pad}" stroke="#d4d4d4"/><polyline fill="none" stroke="${CHART_COLORS[0]}" stroke-width="3" points="${points}"/>${dots}${labels}`);
}
function buildPieSvg(items, title) {
  const width = 600, height = 480, cx = 280, cy = 240, r = 180;
  const total = items.reduce((s, item) => s + Math.abs(item.value), 0) || 1;
  let acc = -Math.PI / 2;
  const palette = CHART_COLORS;
  const slices = items.map((item, index) => {
    const value = Math.abs(item.value);
    const angle = (value / total) * Math.PI * 2;
    const x1 = cx + Math.cos(acc) * r;
    const y1 = cy + Math.sin(acc) * r;
    const x2 = cx + Math.cos(acc + angle) * r;
    const y2 = cy + Math.sin(acc + angle) * r;
    const large = angle > Math.PI ? 1 : 0;
    acc += angle;
    return `<path d="M${cx},${cy} L${x1},${y1} A${r},${r} 0 ${large} 1 ${x2},${y2} Z" fill="${palette[index % palette.length]}" stroke="#fff" stroke-width="2"/>`;
  }).join('');
  const legend = items.map((item, index) => `<rect x="500" y="${60 + index * 22}" width="14" height="14" fill="${palette[index % palette.length]}"/><text x="520" y="${72 + index * 22}" font-size="12" fill="#171717">${escapeHtml(String(item.label)).slice(0, 18)} (${escapeHtml(formatLabelValue(item.value))})</text>`).join('');
  return svgWrap(width, height, title, slices + legend);
}
function svgWrap(width, height, title, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="#ffffff"/>
    ${title ? `<text x="36" y="36" font-size="22" font-family="Inter, system-ui, sans-serif" font-weight="700" fill="#171717">${escapeHtml(title)}</text>` : ''}
    ${body}
  </svg>`;
}
function formatLabelValue(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return String(value);
  return num.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function wrapHtmlDocument(body, title = 'document') {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(title)}</title>
  <style>
    body { font-family: Arial, sans-serif; line-height: 1.55; color: #111; max-width: 720px; margin: 24px auto; padding: 0 24px; }
    table { border-collapse: collapse; width: 100%; }
    th, td { border: 1px solid #ddd; padding: 6px 8px; }
  </style>
</head>
<body>${body}</body>
</html>`;
}
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;'
  }[ch]));
}

/**
 * Wires the ribbon tab buttons to switch the visible panel. Looks at
 * `[role="tab"][data-ribbon-target]` and toggles `.is-active` and
 * `aria-selected` on the matching `[data-ribbon-panel]` element.
 */
function setupRibbonTabs(root) {
  const tabs = root.querySelectorAll('.oo-ribbon-tab[data-ribbon-target]');
  const panels = root.querySelectorAll('.oo-ribbon-panel[data-ribbon-panel]');
  if (!tabs.length || !panels.length) return;
  const ribbon = tabs[0].closest('.oo-ribbon');
  const activate = (target) => {
    tabs.forEach((tab) => {
      const isActive = tab.dataset.ribbonTarget === target;
      tab.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });
    panels.forEach((panel) => {
      panel.classList.toggle('is-active', panel.dataset.ribbonPanel === target);
    });
  };
  // Phones: the ribbon starts as its tab row only (the document / sheet gets the screen). A tap on a tab opens its
  // tools, a tap on the open tab or on the chevron folds them away again. Wider screens always show the tools.
  const phone = window.matchMedia('(max-width: 767px)');
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'oo-ribbon-fold';
  toggle.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  tabs[tabs.length - 1].after(toggle);
  const setFolded = (folded) => {
    ribbon?.classList.toggle('is-folded', folded);
    toggle.setAttribute('aria-expanded', String(!folded));
    toggle.setAttribute('aria-label', folded ? 'Show the toolbar' : 'Hide the toolbar');
    toggle.title = toggle.getAttribute('aria-label');
  };
  setFolded(phone.matches);
  phone.addEventListener?.('change', (e) => setFolded(e.matches));
  toggle.addEventListener('click', () => setFolded(!ribbon?.classList.contains('is-folded')));
  tabs.forEach((tab) => {
    tab.addEventListener('click', (event) => {
      event.preventDefault();
      const folded = ribbon?.classList.contains('is-folded');
      if (phone.matches && !folded && tab.getAttribute('aria-selected') === 'true') { setFolded(true); return; }
      activate(tab.dataset.ribbonTarget);
      if (folded) setFolded(false);
    });
    tab.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault();
        const list = Array.from(tabs);
        const idx = list.indexOf(tab);
        const next = list[(idx + (event.key === 'ArrowRight' ? 1 : -1) + list.length) % list.length];
        next.focus();
        activate(next.dataset.ribbonTarget);
      }
    });
  });
}
