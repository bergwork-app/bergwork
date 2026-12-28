import '../../vendor/maplibre-gl-5.15.0/maplibre-gl.js';
import { credits, makeStyle, TileRequests } from './basemap-sources.js';
import { mapView, projectImage } from './basemap-projection.js';

let nextId = 0;

// One off-screen, non-interactive map per active viewer. Keep the WebGL
// context and MapLibre tile cache across pans. Only publish complete frames.
export class MapSurface {
  protocol = 'fwtiles' + ++nextId;
  requests = new TileRequests();
  host = document.createElement('div');
  controller = new AbortController();

  constructor(style, publish, fail) {
    this.attribution = credits(style);
    this.fail = fail;
    this.publish = publish;
    this.spec = makeStyle(style, document.documentElement.lang || 'en', this.controller.signal);
    globalThis.maplibregl.addProtocol(this.protocol, (request, controller) => this.requests.load(request, controller));
    this.host.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;overflow:hidden';
    this.host.setAttribute('aria-hidden', 'true');
    document.body.append(this.host);
  }

  async render(view) {
    this.view = view;
    const style = await this.spec;
    if (this.controller.signal.aborted || this.view !== view) return;
    const previous = this.camera;
    const camera = this.camera = mapView(view);
    this.host.style.width = camera.width + 'px';
    this.host.style.height = camera.height + 'px';
    const { center, zoom, pixelRatio } = camera;
    if (this.map) {
      // setPixelRatio also resizes the canvas. Panning alone needs neither.
      if (previous.width !== camera.width || previous.height !== camera.height || previous.pixelRatio !== pixelRatio) {
        this.map.setPixelRatio(pixelRatio);
      }
      this.map.jumpTo({ center, zoom });
      return;
    }
    const map = this.map = new globalThis.maplibregl.Map({
      container: this.host, style, center, zoom, pixelRatio, maxZoom: 24,
      canvasContextAttributes: { contextType: 'webgl2', preserveDrawingBuffer: true, antialias: true },
      interactive: false, trackResize: false, renderWorldCopies: false, refreshExpiredTiles: false,
      attributionControl: false, fadeDuration: 0,
      transformRequest: url => {
        if (!url.startsWith('https://')) throw new Error('Unsupported map request');
        return { url: url.replace('https:', this.protocol + ':') };
      },
    });
    map.on('error', () => this.fail(this.requests.limited ? 'limited' : 'error'));
    map.on('webglcontextlost', () => this.fail('webgl'));
    map.on('idle', () => {
      if (!this.view || this.controller.signal.aborted) return;
      const current = this.view;
      this.view = null;
      try {
        this.publish(current, projectImage(map, this.camera, current), this.attribution, this.requests.overviewOnly(map));
      } catch {
        this.fail('error');
      }
    });
  }

  remove() {
    this.controller.abort();
    this.map?.remove();
    globalThis.maplibregl.removeProtocol(this.protocol);
    this.host.remove();
  }
}

// A PNG has no clickable links. Print the applicable data URLs on one line
// below the drawing. Keep the original pixels even on very narrow exports.
export function creditedPng(source, attribution, dpr) {
  const target = document.createElement('canvas');
  const ctx = target.getContext('2d');
  const line = attribution.print;
  const padding = Math.ceil(5 * dpr);
  const preferred = Math.ceil(11 * dpr);
  ctx.font = preferred + 'px sans-serif';
  const fit = Math.floor(preferred * (source.width - 2 * padding) / ctx.measureText(line).width);
  const size = Math.max(10, Math.min(preferred, fit));
  const font = size + 'px sans-serif';
  ctx.font = font;
  // Only for a credit longer than the canvas at 10 px, add transparent side
  // margins rather than shrinking the text further or clipping any URL.
  target.width = Math.max(source.width, Math.ceil(ctx.measureText(line).width) + 2 * padding);
  target.height = source.height + Math.ceil(size * 1.3) + padding * 2;
  ctx.drawImage(source, Math.floor((target.width - source.width) / 2), 0);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, source.height, target.width, target.height - source.height);
  ctx.fillStyle = '#333';
  ctx.font = font;
  ctx.textBaseline = 'middle';
  ctx.fillText(line, padding, (source.height + target.height) / 2);
  return target;
}
