// The parts of an appearance the editor writes itself (measurements, polylines, clouds: engine/measure-annotations.js,
// engine/markup-annotations.js) as SVG parts, from the very operators that go into the file: what moves with the pointer
// is what the page shows after the release. Not a PDF reader: it knows the operators those writers use.

const WINDOWS = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';
const winAnsiText = hex => (hex.match(/../gu) || []).map(pair => {
  const code = Number.parseInt(pair, 16);
  return code >= 0x80 && code < 0xa0 ? WINDOWS[code - 0x80] : String.fromCharCode(code);
}).join('');
const colour = values => `rgb(${values.map(value => Math.round(Math.max(0, Math.min(1, value)) * 255)).join(' ')})`;
const CAPS = ['butt', 'round', 'square'];
const JOINS = ['miter', 'round', 'bevel'];
// The writers' graphics states (OWN_APPEARANCE_RESOURCES).
const FILL_OPACITY = { GSbox: 0.92, GSfill: 0.14 };

/**
 * Parts in the appearance's own space (PDF, y up): `{ d, matrix, fill, stroke, … }` for a path,
 * `{ text, matrix, font, size, fill }` for a text (its origin on the baseline).
 */
export function appearanceParts(content) {
  const parts = [];
  let state = { matrix: null, fill: 'rgb(0 0 0)', stroke: 'rgb(0 0 0)', width: 1, cap: 0, join: 0, fillOpacity: 1 };
  const stack = [];
  let operands = [], d = '', text = null;
  const flush = (fill, stroke) => {
    if (d) {
      parts.push({ d, matrix: state.matrix, fill: fill ? state.fill : 'none', fillOpacity: state.fillOpacity,
        stroke: stroke ? state.stroke : 'none', width: state.width, cap: CAPS[state.cap], join: JOINS[state.join] });
    }
    d = '';
  };
  for (const token of String(content).match(/<[0-9a-f]*>|\/\S+|[^\s<>/]+/giu) || []) {
    if (/^[<\-+.\d/]/u.test(token)) { operands.push(token); continue; }
    const values = operands.map(Number);
    const name = operands.find(operand => operand.startsWith('/'))?.slice(1) || '';
    switch (token) {
      case 'q': stack.push({ ...state }); break;
      case 'Q': state = stack.pop() || state; break;
      case 'cm': state.matrix = values; break; // the writers use it once, right after q
      case 'RG': state.stroke = colour(values); break;
      case 'rg': state.fill = colour(values); break;
      case 'w': state.width = values[0]; break;
      case 'J': state.cap = values[0]; break;
      case 'j': state.join = values[0]; break;
      case 'gs': state.fillOpacity = FILL_OPACITY[name] ?? 1; break;
      case 'm': d += `M${values.join(' ')}`; break;
      case 'l': d += `L${values.join(' ')}`; break;
      case 'c': d += `C${values.join(' ')}`; break;
      case 'h': d += 'Z'; break;
      case 're': d += `M${values[0]} ${values[1]}h${values[2]}v${values[3]}h${-values[2]}Z`; break;
      case 'S': flush(false, true); break;
      case 'f': flush(true, false); break;
      case 'BT': text = { font: '', size: 12, matrix: [1, 0, 0, 1, 0, 0] }; break;
      case 'Tf': if (text) Object.assign(text, { font: name, size: Number(operands.at(-1)) }); break;
      case 'Tm': if (text) text.matrix = values; break;
      case 'Tj': if (text) parts.push({ ...text, text: winAnsiText(operands.at(-1).slice(1, -1)), fill: state.fill }); break;
      default: break;
    }
    operands = [];
  }
  return parts;
}
