// The paper world of the site: the home page's scene, the product models, the mark and the small stages. All shapes are original. The heading or link next to an object supplies its name, so they are decorative.
const INK = '#1b1a18', RED = '#c81e1e';
const round = (n) => Math.round(n * 10) / 10;

/** A sheet: one filled polygon from a flat list of points. */
const cut = (fill, points, more = '') => `<path fill="${fill}" d="M${points}Z"${more}/>`;

// A fir of two folded halves; the ground is at y.
const fir = (x, y, h, tone = 0) => {
  const [light, dark] = [['#6b7a69', '#4d5b4e'], ['#55645a', '#3b483f']][tone];
  return `<g transform="translate(${x} ${y}) scale(${round(h / 100)})"><path fill="#6f5237" d="M-4-12h8V2h-8z"/><path fill="${light}" d="M0-100-15-68l6-2-15 27 8-2-17 34H0Z"/><path fill="${dark}" d="M0-100 15-68l-6-2 15 27-8-2 17 34H0Z"/></g>`;
};

/* ---- The mark: Schlägel und Eisen, crossed. The upper hammer leaves a gap in the lower one, like two sheets.
   Each hammer is drawn upright around the crossing and turned by 45°. ---- */
const crossed = (schlaegel, eisen, more = '') => `${more}<g transform="translate(128 126) rotate(45)">${eisen}</g><g transform="translate(128 126) rotate(-45)">${schlaegel}</g>`;
const HEAD = 'M-54-110H54V-56H-54Z', PICK = 'M-44-110H16L86-60 16-56H-44Z';
export const MARK_BOX = '12 2 226 226';
export const MARKS = {
  // Between the handles stands a red peak.
  peak: crossed(`<path fill="${INK}" d="${HEAD}M-13-50h26v168h-26z"/>`, `<path fill="${INK}" d="${PICK}M-13-50h26v28h-26zM-13 22h26v96h-26z"/>`, `<path fill="${RED}" d="M128 160 188 220H68Z"/>`),
  // Every part folded once along its length, the Schlägel in red.
  fold: crossed(`<path fill="${RED}" d="M-54-110H54L40-83h-80z"/><path fill="#941414" d="M-54-56H54L40-83h-80z"/><path fill="#ad1919" d="M-54-110-40-83-54-56z"/><path fill="#7d1010" d="M54-110 40-83 54-56z"/><path fill="#57534f" d="M-14-50H0v168h-14z"/><path fill="${INK}" d="M0-50h14v168H0z"/>`,
    '<path fill="#6a6662" d="M-44-110H16L82-62-30-83z"/><path fill="#1b1a18" d="M-44-56H16L82-62-30-83z"/><path fill="#3a3835" d="M-44-110-30-83-44-56z"/><path fill="#57534f" d="M-14-50H0v28h-14zM-14 22H0v96h-14z"/><path fill="#1b1a18" d="M0-50h14v28H0zM0 22h14v96H0z"/>'),
  // Cut out of a sheet of graphite card.
  tile: `<rect x="6" y="6" width="244" height="244" rx="46" fill="${INK}"/><g transform="translate(128 131) scale(.76) translate(-128 -128)">${crossed(`<path fill="#fff" d="${HEAD}M-15-50h30v168h-30z"/>`, `<path fill="#e0312f" d="${PICK}"/><path fill="#fff" d="M-15-50h30v26h-30zM-15 24h30v94h-30z"/>`)}</g>`,
};

export const mark = `<svg class="mark" aria-hidden="true" viewBox="${MARK_BOX}">${MARKS.peak}</svg>`;

/* ---- The home page's scene: pictures of craft paper from media/hero/scene.py, placed by scene.css. ---- */
export const stage = (hero) => `<div class="art" aria-hidden="true"><span class="sheet far"></span><span class="pole"></span><span class="flag"><svg viewBox="0 0 46 58"><path fill="#c81e1e" d="M5 4 44 11 31 19 42 29 5 31Z"/><path fill="#a01515" d="M5 4 20 6.700 18 30.300 5 31Z"/></svg></span><span class="cloud"><img src="${hero.cloud}" alt="" width="230" height="120" /></span><span class="sheet hills"></span><span class="sheet front"></span></div>`;

/* ---- The three products as paper models. They stand on y = 190. ---- */
export const models = {
  projects: `<svg aria-hidden="true" class="model" viewBox="0 0 210 190" xmlns="http://www.w3.org/2000/svg">
    <path fill="#a97c4c" d="M14 46h58l12 14h110v130H14Z"/><path fill="#8f673c" d="M14 184h180v6H14z"/>
    <g class="pops"><path fill="#dfe3e4" d="M31 34h62v84H31z" transform="rotate(-5 62 80)"/><path fill="#fff" d="M29 31h62v84H29z" transform="rotate(-5 60 80)"/><path d="m36 50 4 4 7-8m-11 21 4 4 7-8M54 49h27M55 66h22" fill="none" stroke="${INK}" stroke-width="4" transform="rotate(-5 60 80)"/>
      <path fill="${INK}" d="M88 10h56v36h-32l-14 13V46H88z"/><path d="M97 22h38M97 32h25" stroke="#fbfaf7" stroke-width="4"/>
      <path fill="#d5dadb" d="M131 45h60v66h-60z" transform="rotate(6 160 78)"/><path fill="#fff" d="M129 42h60v66h-60z" transform="rotate(6 160 78)"/><path fill="${RED}" d="M129 42h60v17h-60z" transform="rotate(6 160 78)"/><path fill="#8b8883" d="M137 68h10v9h-10zm15 0h10v9h-10zm15 0h10v9h-10zm-30 15h10v9h-10zm30 0h10v9h-10z" transform="rotate(6 160 78)"/><path fill="${RED}" d="M152 83h10v9h-10z" transform="rotate(6 160 78)"/>
      <path fill="#e6e8e7" d="M66 71h78v56H66z" transform="rotate(-2 105 99)"/><path fill="#fff" d="m66 71 39 31 39-31z" transform="rotate(-2 105 99)"/><path d="m66 71 39 31 39-31" fill="none" stroke="#a9afb0" stroke-width="2" transform="rotate(-2 105 99)"/></g>
    <path fill="#b98957" d="M4 103h202l-9 87H13z"/><path fill="#dcb27e" d="M4 99h202l-9 87H13z"/><path fill="#e9c697" d="M4 99h202l-.500 5H4.500z"/><path fill="#fbfaf7" d="M35 122h84v35H35z"/><path d="M44 134h50M44 145h33" stroke="${INK}" stroke-width="4.500"/><path fill="${RED}" d="M104 122h15v35h-15z"/></svg>`,
  pdf: `<svg aria-hidden="true" class="model" viewBox="0 0 210 190" xmlns="http://www.w3.org/2000/svg">
    <path fill="#a97c4c" d="m126 60 66 130h-22L112 82z"/><path fill="${INK}" d="M50 20h114v158H50z" transform="rotate(9 108 180)"/>
    <path fill="#d5dadb" d="M43 14h86l34 34v142H43z"/><path fill="#fff" d="M39 10h86l34 34v144H39z"/><path fill="#c3cacc" d="M125 10v34h34z"/><path fill="#eceeed" d="M125 10v34l11-9z"/>
    <path fill="#c6c9c8" d="M56 97h84v7H56zm0 17h76v7H56zm0 17h84v7H56zm0 17h50v7H56z"/><path fill="#ecedeb" d="M56 40h52v7H56zM56 56h84v22H56z"/>
    <g class="lift"><path fill="#7d1010" d="M70 57h98v25H70z" transform="rotate(-4 119 69)"/><path fill="${RED}" d="M68 53h98v25H68z" transform="rotate(-4 117 65)"/><path d="M78 65.500h64" stroke="#fff" stroke-width="6" transform="rotate(-4 117 65)"/><path fill="#fff" stroke="${INK}" stroke-width="2.500" d="M64 49h8v8h-8zm98 0h8v8h-8zM64 74h8v8h-8zm98 0h8v8h-8z" transform="rotate(-4 117 65)"/></g></svg>`,
  image: `<svg aria-hidden="true" class="model" viewBox="0 0 210 190" xmlns="http://www.w3.org/2000/svg">
    <path fill="#a97c4c" d="M30 184h46v6H30zm104 0h46v6h-46z"/><g class="fan"><path fill="#8d9599" d="M50 14h146v112H50z"/><path fill="#b7c0c3" d="M40 28h146v112H40z"/></g>
    <path fill="#0f0e0d" d="M14 46h156v142H14z"/><path fill="${INK}" d="M10 42h156v142H10z"/><path fill="#fbfaf7" d="M20 52h136v122H20z"/><path fill="#c5d0d5" d="M32 64h112v98H32z"/><circle cx="114" cy="92" r="17" fill="${RED}"/>
    <path fill="#8d9599" d="m32 128 28-29 22 25 24-19 38 32v25H32z"/><path fill="#3a3835" d="m44 162 38-60 37 60z"/><path fill="${INK}" d="m82 102 37 60H88z"/><path fill="#fff" d="m82 102-16 25 9-4 6 9 7-10 9 3z"/><path fill="#8b9682" d="M32 152q50-12 112 1v9H32z"/></svg>`,
};

/** The product on its own small stage (product pages and downloads). */
export function scene(product) {
  const back = `<svg class="range" viewBox="0 0 640 400"><circle cx="452" cy="120" r="78" fill="${RED}"/><circle cx="452" cy="120" r="56" fill="#d42c28"/>
    <g class="cutout">${cut('#a9b5ba', '0 400 0 250 70 196 128 238 206 150 268 214 330 180 420 250 500 190 572 236 640 206 640 400')}${cut('#edf0f0', '206 150 176 184 192 182 204 200 218 180 238 184')}</g>
    <g class="cutout">${cut('#4a4743', '250 400 330 262 366 226 420 128 468 204 506 240 560 330 640 372 640 400')}${cut('#6a6662', '420 128 366 226 330 262 250 400 352 400 402 260')}${cut('#fbfaf7', '420 128 384 193 398 190 404 212 414 188 420 176')}${cut('#ccd2d4', '420 128 420 176 428 204 438 184 450 206 456 186')}</g>
    <g class="cutout">${cut('#fbfaf7', '0 400 0 306 60 262 120 226 176 270 214 300 268 372 300 400')}${cut('#dfe2e2', '120 226 176 270 214 300 268 372 300 400 196 400 150 300')}</g></svg>`;
  return `<div class="diorama diorama--${product}" aria-hidden="true">${back}${models[product]}<span class="board"></span></div>`;
}

export const devices = () => `<svg aria-hidden="true" class="devices" viewBox="0 0 340 216" xmlns="http://www.w3.org/2000/svg">
  <path fill="#0f0e0d" d="M44 16h210v144H44z"/><path fill="#3a3835" d="M40 12h210v144H40z"/><path fill="#c5d0d5" d="M50 22h190v122H50z"/><circle cx="188" cy="62" r="22" fill="${RED}"/><path fill="#8d9599" d="m50 112 42-42 32 34 38-28 78 56v12H50z"/><path fill="#4a4743" d="m84 144 56-82 52 82z"/><path fill="#fff" d="m140 62-20 29 11-3 8 11 8-13 11 5z"/>
  <path fill="#a9afb0" d="M12 160h268l-16 18H28z"/><path fill="#e3e5e4" d="M12 156h268l-14 16H26z"/><path fill="#c3cacc" d="M112 160h68l-4 6h-60z"/>
  <path fill="#0f0e0d" d="M262 66h62v128h-62z"/><path fill="${INK}" d="M258 62h62v128h-62z"/><path fill="#fbfaf7" d="M264 72h50v106h-50z"/><path fill="${RED}" d="M270 80h38v14h-38z"/><path fill="#c6c9c8" d="M270 102h38v6h-38zm0 13h30v6h-30zm0 13h38v6h-38zm0 13h22v6h-22z"/></svg>`;

/** The range along the foot of every page. */
export const footerRange = `<svg class="tree-line" aria-hidden="true" viewBox="0 0 1440 220" preserveAspectRatio="xMidYMax slice">
  <g class="cutout">${cut('#a9b5ba', '-600 220-600 110-200 60 60 130 210 70 330 118 470 52 600 122 780 64 930 130 1080 58 1240 118 1400 74 1700 130 2100 60 2100 220')}</g>
  <g class="cutout">${cut('#57534f', '-600 220-600 170-120 120 90 176 250 108 330 130 400 88 520 160 700 186 890 140 1010 92 1090 128 1160 84 1290 158 1440 136 2100 180 2100 220')}${cut('#fbfaf7', '400 88 364 109 382 112 398 126 412 110 436 110')}${cut('#fbfaf7', '1160 84 1122 108 1142 110 1158 126 1174 110 1204 109')}</g>
  <g class="cutout">${cut('#8b9682', '-600 220-600 196 100 176 520 202 900 184 1330 198 2100 180 2100 220')}${fir(70, 192, 84)}${fir(112, 190, 116, 1)}${fir(160, 192, 70)}${fir(824, 196, 72)}${fir(866, 194, 104, 1)}${fir(1306, 200, 96)}${fir(1352, 200, 128, 1)}${fir(1400, 200, 80)}</g></svg>`;
