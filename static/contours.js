'use strict';

/* ---------------------------------------------------------------------------
 * Elevation contour layer, drawn in the browser.
 *
 * Elevation comes from the free AWS Terrain Tiles (Terrarium format, made by
 * Mapzen): each pixel's red/green/blue values encode its height. For every map
 * tile we sample those heights on a grid and trace contour lines with
 * "marching squares", then draw them on a canvas. Neighboring tiles share
 * their edge samples, so lines join up across tile borders.
 *
 * The images load straight from the AWS bucket (nothing goes through this
 * site's server), and only while the layer is on and zoomed in far enough.
 * ------------------------------------------------------------------------- */

const CONTOUR_CONFIG = {
  demUrl: 'https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png',
};

const Contours = (() => {
  const MIN_ZOOM = 8;
  const MAX_DEM_ZOOM = 13;               // ~19 m per pixel; finer data gets noisy
  const STEP = 2;                        // sample every 2 screen pixels
  const CACHE_MAX = 96;                  // decoded elevation tiles kept in memory
  const FT = 3.28084;
  const ATTR = 'Elevation: <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" '
    + 'target="_blank" rel="noopener noreferrer">Mapzen Terrain Tiles</a> (AWS Open Data)';

  // Contour interval and major-line spacing by zoom, in meters or feet.
  const INTERVALS = {
    m: { 8: [200, 1000], 9: [100, 500], 10: [50, 250], 11: [50, 250], 12: [25, 100], 13: [20, 100], 14: [10, 50] },
    ft: { 8: [500, 2500], 9: [250, 1000], 10: [200, 1000], 11: [100, 500], 12: [80, 400], 13: [50, 250], 14: [20, 100] },
  };

  const THEMES = {
    // Street map: brown, like a topo map.
    light: { minor: 'rgba(150, 95, 40, 0.55)', major: 'rgba(125, 70, 25, 0.9)', casing: null,
      label: '#7a4515', halo: 'rgba(255, 255, 255, 0.9)' },
    // Satellite: light lines with a dark edge so they show on dark and bright ground.
    dark: { minor: 'rgba(255, 244, 214, 0.55)', major: 'rgba(255, 238, 190, 0.95)', casing: 'rgba(0, 0, 0, 0.4)',
      label: '#fff4d6', halo: 'rgba(0, 0, 0, 0.75)' },
  };

  let metric = false;
  let theme = 'light';

  /* ------------------------- elevation tiles ---------------------------- */
  const cache = new Map();               // key -> Promise<Float32Array|null>

  function decode(img) {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const px = ctx.getImageData(0, 0, 256, 256).data;
    const out = new Float32Array(256 * 256);
    for (let i = 0; i < out.length; i++) {
      out[i] = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768;
    }
    return out;
  }

  function demTile(z, x, y) {
    const n = 2 ** z;
    if (y < 0 || y >= n) return Promise.resolve(null);
    const wx = ((x % n) + n) % n;
    const key = `${z}/${wx}/${y}`;
    if (cache.has(key)) {
      const p = cache.get(key);
      cache.delete(key);
      cache.set(key, p);                 // mark as recently used
      return p;
    }
    const p = new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';     // needed to read the pixels; the bucket allows it
      img.onload = () => { try { resolve(decode(img)); } catch (e) { resolve(null); } };
      img.onerror = () => resolve(null);
      img.src = CONTOUR_CONFIG.demUrl.replace('{z}', z).replace('{x}', wx).replace('{y}', y);
    });
    p.then((v) => { if (v === null) cache.delete(key); });   // retry failures later
    cache.set(key, p);
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    return p;
  }

  // Heights (in display units) on a (N+1) x (N+1) grid covering map tile
  // (z, x, y). Sample i sits at screen pixel i*STEP, so the last row/column
  // equals the first of the next tile.
  async function heightGrid(z, x, y) {
    const dz = Math.min(z - 1, MAX_DEM_ZOOM);
    const f = 2 ** (z - dz);             // screen pixels per elevation pixel
    const N = 256 / STEP;
    const toDem = (screen) => screen / f - 0.5;   // global elevation-pixel coordinate
    const lo = (v) => Math.floor((toDem(v * 256) - 1) / 256);
    const hi = (v) => Math.floor((toDem((v + 1) * 256) + 2) / 256);
    const tiles = new Map();
    const jobs = [];
    for (let ty = lo(y); ty <= hi(y); ty++) {
      for (let tx = lo(x); tx <= hi(x); tx++) {
        jobs.push(demTile(dz, tx, ty).then((d) => tiles.set(`${tx},${ty}`, d)));
      }
    }
    await Promise.all(jobs);
    const at = (ix, iy) => {
      const tx = Math.floor(ix / 256), ty = Math.floor(iy / 256);
      const d = tiles.get(`${tx},${ty}`);
      return d ? d[(iy - ty * 256) * 256 + (ix - tx * 256)] : NaN;
    };
    const scale = metric ? 1 : FT;
    const grid = new Float32Array((N + 1) * (N + 1));
    for (let j = 0; j <= N; j++) {
      const gy = toDem(y * 256 + j * STEP);
      const iy = Math.floor(gy), fy = gy - iy;
      for (let i = 0; i <= N; i++) {
        const gx = toDem(x * 256 + i * STEP);
        const ix = Math.floor(gx), fx = gx - ix;
        const v = (at(ix, iy) * (1 - fx) + at(ix + 1, iy) * fx) * (1 - fy)
          + (at(ix, iy + 1) * (1 - fx) + at(ix + 1, iy + 1) * fx) * fy;
        grid[j * (N + 1) + i] = v * scale;
      }
    }
    return { grid, N };
  }

  /* --------------------------- marching squares -------------------------- */
  // Corner bits: top-left 8, top-right 4, bottom-right 2, bottom-left 1.
  // Edges: 0 top, 1 right, 2 bottom, 3 left.
  const CASES = [[], [[3, 2]], [[2, 1]], [[3, 1]], [[0, 1]], [[0, 1], [3, 2]], [[0, 2]], [[0, 3]],
    [[0, 3]], [[0, 2]], [[0, 3], [2, 1]], [[0, 1]], [[3, 1]], [[2, 1]], [[3, 2]], []];

  function trace({ grid, N }, interval, major) {
    const minor = new Path2D(), majorPath = new Path2D();
    const labels = new Map();            // level -> best segment for a label
    const W = N + 1;
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const a = grid[j * W + i], b = grid[j * W + i + 1];
        const c = grid[(j + 1) * W + i + 1], d = grid[(j + 1) * W + i];
        if (Number.isNaN(a + b + c + d)) continue;
        const lo = Math.min(a, b, c, d), hi = Math.max(a, b, c, d);
        for (let L = Math.ceil(lo / interval) * interval; L < hi; L += interval) {
          if (L <= 0) continue;          // the coastline is already on the map
          const idx = (a > L ? 8 : 0) | (b > L ? 4 : 0) | (c > L ? 2 : 0) | (d > L ? 1 : 0);
          const edge = (e) => {
            if (e === 0) return [i + (L - a) / (b - a), j];
            if (e === 1) return [i + 1, j + (L - b) / (c - b)];
            if (e === 2) return [i + (L - d) / (c - d), j + 1];
            return [i, j + (L - a) / (d - a)];
          };
          const isMajor = L % major === 0;
          const path = isMajor ? majorPath : minor;
          for (const [e1, e2] of CASES[idx]) {
            const p = edge(e1), q = edge(e2);
            path.moveTo(p[0] * STEP, p[1] * STEP);
            path.lineTo(q[0] * STEP, q[1] * STEP);
            if (isMajor) {
              // Label near the tile's middle, one per level per tile.
              const mx = (p[0] + q[0]) / 2 * STEP, my = (p[1] + q[1]) / 2 * STEP;
              const dist = Math.hypot(mx - 128, my - 128);
              const best = labels.get(L);
              if (dist < 90 && (!best || dist < best.dist)) {
                labels.set(L, { x: mx, y: my, dist, angle: Math.atan2(q[1] - p[1], q[0] - p[0]) });
              }
            }
          }
        }
      }
    }
    return { minor, major: majorPath, labels };
  }

  /* -------------------------------- layer -------------------------------- */
  const Layer = L.GridLayer.extend({
    createTile(coords, done) {
      const canvas = document.createElement('canvas');
      // Too far out: draw nothing (a note asks to zoom in). The layer itself has
      // no minZoom, because Leaflet would then grey out its checkbox.
      if (coords.z < MIN_ZOOM) { setTimeout(() => done(null, canvas), 0); return canvas; }
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = canvas.height = 256 * dpr;
      const units = metric ? 'm' : 'ft';
      const zKey = Math.max(MIN_ZOOM, Math.min(14, coords.z));
      const [interval, major] = INTERVALS[units][zKey];
      const t = THEMES[theme];
      heightGrid(coords.z, coords.x, coords.y).then((hg) => {
        const { minor, major: majorPath, labels } = trace(hg, interval, major);
        const ctx = canvas.getContext('2d');
        ctx.scale(dpr, dpr);
        ctx.lineJoin = ctx.lineCap = 'round';
        if (t.casing) {
          ctx.strokeStyle = t.casing;
          ctx.lineWidth = 2.2; ctx.stroke(minor);
          ctx.lineWidth = 3; ctx.stroke(majorPath);
        }
        ctx.strokeStyle = t.minor; ctx.lineWidth = 0.8; ctx.stroke(minor);
        ctx.strokeStyle = t.major; ctx.lineWidth = 1.4; ctx.stroke(majorPath);
        ctx.font = '600 10px "Segoe UI", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (const [level, s] of labels) {
          let ang = s.angle;
          if (ang > Math.PI / 2) ang -= Math.PI;
          if (ang < -Math.PI / 2) ang += Math.PI;
          ctx.save();
          ctx.translate(s.x, s.y);
          ctx.rotate(ang);
          const text = `${Math.round(level).toLocaleString()}${units === 'm' ? ' m' : ''}`;
          ctx.lineWidth = 3; ctx.strokeStyle = t.halo; ctx.strokeText(text, 0, 0);
          ctx.fillStyle = t.label; ctx.fillText(text, 0, 0);
          ctx.restore();
        }
        done(null, canvas);
      }).catch((err) => done(err, canvas));
      return canvas;
    },
  });

  const layer = new Layer({ maxZoom: 19, zIndex: 4, attribution: ATTR });

  function init(map) {
    // A note when zoomed out too far to show contours.
    const Note = L.Control.extend({
      onAdd() {
        const div = L.DomUtil.create('div', 'radar-status');
        div.textContent = 'Zoom in to see elevation contours.';
        div.hidden = true;
        return div;
      },
    });
    const note = new Note({ position: 'topleft' }).addTo(map);
    const sync = () => {
      note.getContainer().hidden = !(map.hasLayer(layer) && map.getZoom() < MIN_ZOOM);
    };
    map.on('zoomend overlayadd overlayremove', sync);
  }

  return {
    layer, init,
    setTheme(name) {
      if (name === theme || !THEMES[name]) return;
      theme = name;
      layer.redraw();
    },
    setMetric(m) {
      if (m === metric) return;
      metric = m;
      layer.redraw();
    },
  };
})();
