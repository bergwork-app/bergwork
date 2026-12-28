// All drawing coordinates have already been recentered for 3D precision.
// Reapply the file origin before asking the drawing's CRS for geographic positions.
export function mapView({ w, h, dpr, left, top, units, crs }) {
  const mercator = globalThis.maplibregl.MercatorCoordinate;
  function sample(x, y) {
    const { lon, lat } = crs.toWGS84({ x: left + x * units, y: top - y * units });
    if (!Number.isFinite(lon + lat) || Math.abs(lat) > 85.05113 || Math.abs(lon) > 180) {
      throw new Error('Outside the map');
    }
    return mercator.fromLngLat([lon, lat]);
  }
  // Estimate the local pixel scale at the centre, then fit a single north-up
  // image around the drawing. A rotated grid north needs extra room at the edges.
  const a = sample(w / 2, h / 2);
  const b = sample(w / 2 + 1, h / 2);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i <= 4; i++) {
    for (let j = 0; j <= 4; j++) {
      const p = sample(w * i / 4, h * j / 4);
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
  }
  const spanX = maxX - minX, spanY = maxY - minY;
  if (!spanX || !spanY || spanX > 0.5) throw new Error('Invalid map extent');
  const scale = Math.min(1 / Math.hypot(b.x - a.x, b.y - a.y), 512 * 2 ** 24,
    Math.max(w, h) * 2 / Math.max(spanX, spanY));
  const width = Math.ceil(spanX * scale) + 8;
  const height = Math.ceil(spanY * scale) + 8;
  const center = new mercator((minX + maxX) / 2, (minY + maxY) / 2).toLngLat();
  return { width, height, center, zoom: Math.log2(scale / 512), pixelRatio: dpr, sample };
}

// Inverse affine transform of the triangle with right angle at p. The clip
// overlaps its neighbours by two device pixels. We always sample the *whole*
// opaque source, including beyond a triangle edge. Only the complete result
// will have opacity applied by the drawing viewer.
function triangle(ctx, image, x, y, w, h, p, q, r, clip) {
  const u = q.x - p.x, v = q.y - p.y, s = r.x - p.x, t = r.y - p.y;
  const determinant = u * t - s * v;
  if (!determinant) throw new Error('Invalid projection');
  const a = w * t / determinant, b = -h * v / determinant;
  const c = -w * s / determinant, d = h * u / determinant;
  ctx.save();
  if (clip) {
    const pad = 2 * Math.sign(w);
    ctx.beginPath();
    ctx.moveTo(x - pad, y - pad);
    ctx.lineTo(x + w + pad * (1 + 2 * w / h), y - pad);
    ctx.lineTo(x - pad, y + h + pad * (1 + 2 * h / w));
    ctx.closePath();
    ctx.clip();
  }
  ctx.setTransform(a, b, c, d, x - a * p.x - c * p.y, y - b * p.x - d * p.y);
  ctx.drawImage(image, 0, 0);
  ctx.restore();
}

export function projectImage(map, camera, view) {
  const image = map.getCanvas();
  const canvas = document.createElement('canvas');
  const w = canvas.width = Math.round(view.w * view.dpr);
  const h = canvas.height = Math.round(view.h * view.dpr);
  const ctx = canvas.getContext('2d');
  const project = (x, y) => {
    const ll = camera.sample(x / w * view.w, y / h * view.h).toLngLat();
    const p = map.project(ll);
    return { x: p.x * image.width / camera.width, y: p.y * image.height / camera.height };
  };
  // Most drawings fit a single affine transform. Subdivide only where the
  // projected diagonal or the fourth corner would miss by a fraction of a pixel.
  function patch(x, y, width, height, depth) {
    const p = project(x, y), q = project(x + width, y);
    const r = project(x, y + height), s = project(x + width, y + height);
    const m = project(x + width / 2, y + height / 2);
    const error = Math.max(Math.hypot(p.x + s.x - q.x - r.x, p.y + s.y - q.y - r.y),
      Math.hypot(2 * m.x - q.x - r.x, 2 * m.y - q.y - r.y));
    if (error > 0.35 && depth < 5) {
      for (const dx of [0, width / 2]) {
        for (const dy of [0, height / 2]) patch(x + dx, y + dy, width / 2, height / 2, depth + 1);
      }
    } else {
      triangle(ctx, image, x, y, width, height, p, q, r, depth !== 0);
      if (depth) triangle(ctx, image, x + width, y + height, -width, -height, s, r, q, true);
    }
  }
  patch(0, 0, w, h, 0);
  return canvas;
}
