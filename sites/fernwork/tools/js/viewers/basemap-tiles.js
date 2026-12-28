// Small synchronous adapter. Neither the map engine nor a provider is
// contacted while the drawing is using a flat colour.
export const BASEMAP_STYLES = {
  streets: 'Streets',
  satellite: 'Satellite',
  'satellite-labels': 'Satellite + labels',
  outdoors: 'Outdoors',
  light: 'Light streets',
  dark: 'Dark streets',
};
export const isMapStyle = style => Object.hasOwn(BASEMAP_STYLES, style);

export function migrateBackground({ backgroundStyle, version }) {
  if (typeof backgroundStyle !== 'string') return null;
  let key = backgroundStyle;
  if (version !== 2 && (key === 'dark' || key === 'light')) key = 'flat-' + key;
  if (key.startsWith('mapbox-')) {
    key = key.slice(7);
    if (key === 'satellite-streets') key = 'satellite-labels';
  }
  return isMapStyle(key) || key === 'flat-dark' || key === 'flat-light' ? key : null;
}

export class BasemapRenderer {
  state = 'off';
  attribution = null;
  opacity = 0.7;

  constructor({ onChange }) { this.onChange = onChange; }
  isActive() { return !!this.crs && isMapStyle(this.style); }
  setOpacity(value) { this.opacity = value; }
  setStyle(style) {
    if (style !== this.style || this.failed) this.clear();
    this.style = style;
  }
  setCrs(crs) {
    if (this.crs !== crs) this.clear();
    this.crs = crs;
  }
  reset() {
    this.clear();
    this.style = this.crs = null;
  }
  clear() {
    clearTimeout(this.timer);
    clearTimeout(this.deadline);
    const old = this.surface;
    this.surface = this.view = this.frame = null;
    this.state = 'off';
    this.attribution = null;
    this.failed = this.overview = false;
    old?.remove();
  }
  fail(reason) {
    this.clear();
    this.state = reason;
    this.failed = true; // Retry only after explicit user action, never on a repaint.
    this.onChange();
  }

  async load(view) {
    const fail = reason => {
      // Defer removal out of MapLibre event dispatch.
      queueMicrotask(() => { if (view === this.view) this.fail(reason); });
    };
    this.deadline = setTimeout(() => fail('error'), 18_000);
    try {
      const { MapSurface, creditedPng } = await import('./basemap-map.js');
      if (view !== this.view) return;
      this.creditedPng = creditedPng;
      if (!this.surface) {
        const surface = new MapSurface(this.style, (current, image, attribution, overview) => {
          if (current !== this.view) return;
          clearTimeout(this.deadline);
          this.frame = { image, view: current };
          this.state = 'ready';
          this.attribution = attribution;
          this.overview = overview;
          this.onChange();
        }, reason => queueMicrotask(() => { if (surface === this.surface) this.fail(reason); }));
        this.surface = surface;
      }
      await this.surface.render(view);
    } catch (error) {
      fail(/webgl/i.test(error.message) ? 'webgl' : 'error');
    }
  }

  draw(ctx, { w, h, dpr }, _worldToScreen, screenToWorld, origin) {
    if (!this.isActive() || this.failed || !w || !h) return;
    const corner = screenToWorld(0, 0);
    const units = (screenToWorld(w, 0).x - corner.x) / w;
    const left = corner.x + origin.x, top = corner.y + origin.y;
    const old = this.view;
    if (!old || w !== old.w || h !== old.h || dpr !== old.dpr || left !== old.left || top !== old.top || units !== old.units) {
      clearTimeout(this.timer);
      clearTimeout(this.deadline);
      const view = this.view = { w, h, dpr, left, top, units, crs: this.crs };
      this.state = 'loading';
      // Coalesce resize, fit, and wheel events before contacting a provider.
      this.timer = setTimeout(() => this.load(view), 90);
    }
    if (!this.frame) return;
    // Keep the previous image aligned in drawing space while panning.
    const { image, view } = this.frame;
    ctx.save();
    ctx.globalAlpha = this.opacity;
    ctx.drawImage(image, (view.left - left) / units, (top - view.top) / units,
      view.w * view.units / units, view.h * view.units / units);
    ctx.restore();
  }

  forExport(canvas, dpr) {
    return this.frame ? this.creditedPng(canvas, this.attribution, dpr) : canvas;
  }
}
