'use strict';

/* ---------------------------------------------------------------------------
 * Elevation data shared by the contour layer and the terrain horizon.
 *
 * Source: the free AWS Terrain Tiles (Terrarium format, made by Mapzen). Each
 * pixel's red/green/blue values encode its height in meters. Tiles are
 * decoded, cleaned of seams and spikes, and kept in a small in-memory cache.
 * The images load straight from the AWS bucket; nothing goes through this
 * site's server.
 * ------------------------------------------------------------------------- */

const ELEVATION_CONFIG = {
  demUrl: 'https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png',
};

const Elevation = (() => {
  const CACHE_MAX = 128;                 // decoded tiles kept in memory (256 KB each)
  const ATTR = 'Elevation: <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" '
    + 'target="_blank" rel="noopener noreferrer">Mapzen Terrain Tiles</a> (AWS Open Data)';
  const cache = new Map();               // key -> Promise<Float32Array|null>

  // Clean up glitches in the source data. Some tiles
  // have seams where two elevation datasets meet, with a thin stripe (1-2
  // pixels wide) of values up to ~200 m off, which shows up as an impossible
  // wall or spire.
  //  1. Spike filter: a pixel is replaced by the median of the 24 pixels
  //     around it (5x5) when it differs by more than 20 m + 2 pixels' worth of
  //     45° slope. A 2-pixel stripe fills at most 10 of the 25 cells, so the
  //     median ignores it; summits and cliff edges have enough similar
  //     neighbors to be kept (checked on Mount Washington and El Capitan).
  //  2. Light 3x3 smoothing, which removes what's left of such stripes and
  //     makes the lines less jagged.
  function cleanDem(dem, pixelM) {
    const S = 256;
    const limit = 20 + 2 * pixelM;
    const at = (x, y) => dem[Math.min(S - 1, Math.max(0, y)) * S + Math.min(S - 1, Math.max(0, x))];
    const fixed = new Float32Array(dem);
    const win = new Float32Array(24);
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const v = dem[y * S + x];
        // Cheap check first: the 5x5 median only runs for suspicious pixels.
        let sum = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dx || dy) sum += at(x + dx, y + dy);
        if (Math.abs(v - sum / 8) < 0.3 * limit) continue;
        let k = 0;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (dx || dy) win[k++] = at(x + dx, y + dy);
        win.sort();
        const median = (win[11] + win[12]) / 2;
        if (Math.abs(v - median) > limit) fixed[y * S + x] = median;
      }
    }
    // 3x3 smoothing with weights 1-2-1.
    const out = new Float32Array(S * S);
    const f = (x, y) => fixed[Math.min(S - 1, Math.max(0, y)) * S + Math.min(S - 1, Math.max(0, x))];
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        out[y * S + x] = (
          f(x - 1, y - 1) + 2 * f(x, y - 1) + f(x + 1, y - 1)
          + 2 * f(x - 1, y) + 4 * f(x, y) + 2 * f(x + 1, y)
          + f(x - 1, y + 1) + 2 * f(x, y + 1) + f(x + 1, y + 1)) / 16;
      }
    }
    return out;
  }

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

  // Ground size of one elevation pixel (m) for tile row y at zoom z.
  function pixelMeters(z, y) {
    const n = Math.PI - (2 * Math.PI * (y + 0.5)) / 2 ** z;
    const lat = Math.atan(Math.sinh(n));
    return (156543.03 * Math.cos(lat)) / 2 ** z;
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
      img.onload = () => {
        try { resolve(cleanDem(decode(img), pixelMeters(z, y))); } catch (e) { resolve(null); }
      };
      img.onerror = () => resolve(null);
      img.src = ELEVATION_CONFIG.demUrl.replace('{z}', z).replace('{x}', wx).replace('{y}', y);
    });
    p.then((v) => { if (v === null) cache.delete(key); });   // retry failures later
    cache.set(key, p);
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    return p;
  }

  return { tile: demTile, pixelMeters, ATTR };
})();
