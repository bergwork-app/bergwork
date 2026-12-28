// Only imported after the user chooses a map and the drawing has a CRS.
// No user-supplied URLs. Even URLs from a remote TileJSON go through the allowlist below.
const streets = 'https://tiles.openfreemap.org';
const images = 'https://tiles.versatiles.org';
const assets = new URL('../../vendor/openfreemap/', import.meta.url);
const satellite = images + '/tiles/satellite-raster/{z}/{x}/{y}';
const overviewZoom = 12;
const detailZoom = 19;
const pausedUntil = new Map();

export function credits(style) {
  const links = [], brief = [], print = [];
  if (style !== 'satellite') {
    links.push(['OpenFreeMap', 'https://openfreemap.org/'],
      ['© OpenMapTiles', 'https://openmaptiles.org/'],
      ['© OpenStreetMap contributors', 'https://www.openstreetmap.org/copyright']);
    brief.push('© OpenMapTiles © OpenStreetMap');
    print.push('© OpenMapTiles © OpenStreetMap openstreetmap.org/copyright');
  }
  if (style === 'outdoors' || style.startsWith('satellite')) {
    links.push(['VersaTiles sources', 'https://versatiles.org/sources/']);
    brief.push(style === 'satellite' ? 'VersaTiles sources' : 'VersaTiles');
    print.push(style === 'satellite' ? 'VersaTiles sources (https://versatiles.org/sources/)' : 'versatiles.org/sources');
    if (style === 'outdoors') {
      links.push(['© Mapterhorn', 'https://mapterhorn.com/attribution/']);
      print.push('mapterhorn.com/attribution');
    }
  }
  links.push(['Style & licences', style === 'satellite'
    ? 'https://docs.versatiles.org/basics/tilesets.html#satellite' : new URL('LICENSE.txt', assets).href]);
  return { links, brief: brief.join(' · '), print: print.join(' · ') };
}

async function localData(name, signal) {
  const response = await fetch(new URL(name + '.json', assets), { signal });
  if (!response.ok) throw new Error('Map style unavailable');
  return response.json();
}

export async function makeStyle(style, language, signal) {
  const sources = {};
  const spec = { version: 8, sources, layers: [] };
  if (style.startsWith('satellite')) {
    // At higher zooms detail can be transparent or absent. Keep the global
    // mosaic under it. A missing tile must never trigger a different provider.
    sources.overview = { type: 'raster', tileSize: 512, tiles: [satellite], maxzoom: overviewZoom };
    sources.detail = { ...sources.overview, minzoom: overviewZoom + 1, maxzoom: detailZoom };
    for (const id of ['overview', 'detail']) {
      spec.layers.push({ id, type: 'raster', source: id, paint: { 'raster-fade-duration': 0 } });
    }
    if (style === 'satellite') return spec;
  }

  sources.openmaptiles = { type: 'vector', url: streets + '/planet' };
  spec.glyphs = streets + '/fonts/{fontstack}/{range}.pbf';
  spec.sprite = streets + '/sprites/ofm_f384/ofm';
  const [layers, night] = await Promise.all([
    localData(style === 'streets' ? 'bright' : 'positron', signal),
    style === 'dark' ? localData('night', signal) : {},
  ]);
  const lang = language.split('-')[0].toLowerCase();
  const name = ['coalesce', ['get', 'name_' + lang], ['get', 'name:' + lang], ['get', 'name'], ['get', 'name:latin']];
  for (const layer of layers) {
    if (night[layer.id]) Object.assign(layer.paint, night[layer.id]);
    // Keep route numbers and the elevation after a summit name.
    const field = layer.layout?.['text-field'];
    if (field && field[0] !== 'to-string') {
      if (layer.id === 'peaks') field[1] = name;
      else layer.layout['text-field'] = name;
    }
    if (style === 'satellite-labels') {
      if (layer.type === 'symbol') {
        Object.assign(layer.paint, { 'text-color': '#ffffff', 'text-halo-color': 'rgba(8,15,20,0.87)',
          'text-halo-blur': 0.55, 'text-halo-width': 1.45 });
        layer.layout['text-padding'] = 3;
      } else if (['highway_major_inner', 'highway_motorway_inner', 'railway'].includes(layer.id)) {
        Object.assign(layer.paint, { 'line-color': layer.id === 'railway' ? '#fffbef' : '#ffdf95',
          'line-opacity': 0.68, 'line-width': 1.2 });
      } else continue;
    }
    if (style === 'outdoors' && layer.id === 'waterway') {
      sources.hill = { type: 'raster', tileSize: 512, maxzoom: 12, tiles: [images + '/tiles/hillshade-raster/{z}/{x}/{y}'] };
      spec.layers.push({ id: 'relief', type: 'raster', source: 'hill', maxzoom: 16, paint: {
        'raster-fade-duration': 0, 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 12, 0.78, 16, 0],
      } });
    }
    spec.layers.push(layer);
  }
  return spec;
}

function retryAt(value) {
  const now = Date.now();
  if (value && /^\d+$/.test(value)) return now + Number(value) * 1000;
  const date = Date.parse(value);
  // Cross-origin responses may not expose Retry-After to the browser.
  return Number.isFinite(date) ? date : now + 60_000;
}

// MapLibre routes custom protocols (including requests from its workers)
// back to this instance. One pause per origin across both viewers and modes.
export class TileRequests {
  missing = new Set();
  limited = false;

  async load({ url, type }, { signal }) {
    const remote = new URL(url.replace(/^[^:]+:/, 'https:'));
    const { origin, pathname } = remote;
    if (origin !== images && origin !== streets) throw new Error('Unknown map source');
    if (Date.now() < pausedUntil.get(origin)) {
      this.limited = true;
      throw new Error('Map requests paused');
    }
    const response = await fetch(remote, { signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
    if (response.status === 429) {
      this.limited = true;
      pausedUntil.set(origin, Math.max(pausedUntil.get(origin) || 0, retryAt(response.headers.get('Retry-After'))));
    }
    if ((response.status === 404 || response.status === 204) && origin === images && pathname.startsWith('/tiles/satellite-raster/')) {
      const [z, x, y] = pathname.split('/').slice(-3).map(Number);
      if (z > overviewZoom) {
        this.missing.add([z, x, y].join('/'));
        return { data: await createImageBitmap(new ImageData(1, 1)) };
      }
      throw new Error('Satellite overview unavailable');
    }
    if (!response.ok) throw new Error('Map request failed');
    return { data: type === 'json' ? await response.json() : await response.arrayBuffer() };
  }

  // A missing tile from a previous view must not leave the notice on screen.
  overviewOnly(map) {
    const z = Math.min(detailZoom, Math.round(map.getZoom()));
    if (z <= overviewZoom || !this.missing.size) return false;
    const bounds = map.getBounds();
    const tile = point => {
      const p = globalThis.maplibregl.MercatorCoordinate.fromLngLat(point);
      return [Math.floor(p.x * 2 ** z), Math.floor(p.y * 2 ** z)];
    };
    const [x0, y0] = tile(bounds.getNorthWest());
    const [x1, y1] = tile(bounds.getSouthEast());
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        if (this.missing.has([z, x, y].join('/'))) return true;
      }
    }
    return false;
  }
}
