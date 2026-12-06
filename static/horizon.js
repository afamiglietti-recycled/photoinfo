'use strict';

/* ---------------------------------------------------------------------------
 * Terrain horizon at the pin: when are the sun and moon hidden by hills?
 *
 * 1. Horizon profile. From the pin we look out in 720 directions (every
 *    0.5°). Along each line we sample the ground every elevation pixel, out
 *    to 150 km, using finer elevation data near the pin and coarser data far
 *    away:  0-3 km zoom 13 (~15-30 m), 3-20 km zoom 11, 20-60 km zoom 9,
 *    60-150 km zoom 8. For each sample the angle above level is
 *        atan((ground - eye - d² / 2R') / d)
 *    where eye = ground at the pin + 2 m and d²/2R' is how far the ground
 *    drops away because the earth is curved (R' = earth radius / (1 - 0.13),
 *    the usual allowance for light bending in the air near the ground).
 *    The horizon in that direction is the highest such angle. Ground below
 *    sea level counts as sea level (the data has ocean depths), unless the
 *    pin itself is below sea level.
 *
 * 2. Sun and moon. The sun's geometric altitude (SunCalc) gets atmospheric
 *    refraction added. The moon's (SunCalc already adds refraction) gets
 *    parallax taken off: seen from the surface rather than the earth's
 *    center, the moon sits up to ~1° lower. A body counts as visible while
 *    its upper edge is above the terrain horizon in its direction; on flat
 *    ground this gives the usual sunrise/sunset times.
 *
 * Checked against a separate Python version and real places: Rjukan, Norway
 * (no sun ~30 Sep - 14 Mar; the town says late September to mid-March) and
 * Viganella, Italy (no sun ~6 Nov - 5 Feb; reported 11 Nov - 2 Feb); flat
 * Kansas matches US Naval Observatory sunrise/sunset to the minute and
 * moonrise/moonset within ~4 minutes.
 *
 * Not included: trees, buildings, and anything within 60 m of the pin.
 * ------------------------------------------------------------------------- */

const Horizon = (() => {
  const R = 6371000;
  const R_EFF = R / (1 - 0.13);
  const EYE_M = 2;
  const LEVELS = [[13, 3000], [11, 20000], [9, 60000], [8, 150000]];   // [zoom, max distance m]
  const AZ_STEP = 0.5;
  const N = 360 / AZ_STEP;
  const MIN_D = 60;
  const SUN_SEMI = 0.266, MOON_SEMI = 0.259;   // half the disk's width, degrees
  const DEG = 180 / Math.PI, RAD = Math.PI / 180;

  let state = { status: 'idle', key: null, data: null, error: null };
  let listener = () => {};
  let timer = null;
  let seq = 0;
  const dayCache = new Map();

  const keyOf = (p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`;
  const tileX = (lon, z) => ((lon + 180) / 360) * 2 ** z;
  const tileY = (lat, z) => ((1 - Math.asinh(Math.tan(lat * RAD)) / Math.PI) / 2) * 2 ** z;

  // Refraction (degrees) for a geometric altitude in degrees (Meeus 16.4,
  // the same formula SunCalc uses for the moon).
  function refraction(altDeg) {
    const h = Math.max(altDeg, 0) * RAD;
    return (0.0002967 / Math.tan(h + 0.00312536 / (h + 0.08901179))) * DEG;
  }

  /* -------------------------- horizon profile --------------------------- */
  async function compute(lat, lon, isCurrent) {
    // Load every elevation tile each level needs (plus a margin for interpolation).
    const levels = LEVELS.map(([z, maxD]) => ({ z, maxD, tiles: new Map(), missing: 0 }));
    const jobs = [];
    for (const lv of levels) {
      const dLat = (lv.maxD / R) * DEG;
      const dLon = (lv.maxD / (R * Math.cos(lat * RAD))) * DEG;
      const x0 = Math.floor(tileX(lon - dLon, lv.z) - 0.01), x1 = Math.floor(tileX(lon + dLon, lv.z) + 0.01);
      const y0 = Math.floor(tileY(Math.min(85, lat + dLat), lv.z) - 0.01);
      const y1 = Math.floor(tileY(Math.max(-85, lat - dLat), lv.z) + 0.01);
      for (let ty = y0; ty <= y1; ty++) {
        for (let tx = x0; tx <= x1; tx++) {
          jobs.push(Elevation.tile(lv.z, tx, ty).then((d) => {
            lv.tiles.set(`${tx},${ty}`, d);
            if (!d) lv.missing++;
          }));
        }
      }
    }
    await Promise.all(jobs);
    if (!isCurrent()) return null;

    // Ground height (m) at lat/lon from one level's tiles; pixel centers sit at
    // +0.5, as in the contour layer. NaN if the tile didn't load.
    const elev = (lv, la, lo) => {
      const n256 = 2 ** lv.z * 256;
      const X = ((lo + 180) / 360) * n256 - 0.5;
      const Y = ((1 - Math.asinh(Math.tan(la * RAD)) / Math.PI) / 2) * n256 - 0.5;
      const ix = Math.floor(X), iy = Math.floor(Y), fx = X - ix, fy = Y - iy;
      const at = (px, py) => {
        const tx = Math.floor(px / 256), ty = Math.floor(py / 256);
        const d = lv.tiles.get(`${tx},${ty}`);
        return d ? d[(py - ty * 256) * 256 + (px - tx * 256)] : NaN;
      };
      return (at(ix, iy) * (1 - fx) + at(ix + 1, iy) * fx) * (1 - fy)
        + (at(ix, iy + 1) * (1 - fx) + at(ix + 1, iy + 1) * fx) * fy;
    };

    const h0 = elev(levels[0], lat, lon);
    if (!Number.isFinite(h0)) throw new Error('No elevation data at the pin');
    const floor = Math.min(0, h0);
    const eye = h0 + EYE_M;
    const ang = new Float32Array(N), dist = new Float32Array(N);
    const steps = levels.map(lv => (156543.03 * Math.cos(lat * RAD)) / 2 ** lv.z);   // one pixel, m
    for (let k = 0; k < N; k++) {
      // Give the page a chance to stay responsive every 60 directions.
      if (k % 60 === 0 && k) {
        await new Promise(r => setTimeout(r, 0));
        if (!isCurrent()) return null;
      }
      const az = k * AZ_STEP * RAD, sinA = Math.sin(az), cosA = Math.cos(az);
      let best = -Math.PI / 2, bestD = 0, d = MIN_D, lo = 0;
      levels.forEach((lv, i) => {
        d = Math.max(d, lo);
        for (; d <= lv.maxD; d += steps[i]) {
          const lat2 = lat + ((d * cosA) / R) * DEG;
          const lon2 = lon + ((d * sinA) / (R * Math.cos(((lat + lat2) / 2) * RAD))) * DEG;
          let h = elev(lv, lat2, lon2);
          if (!(h === h)) continue;           // NaN: tile missing
          if (h < floor) h = floor;
          const a = Math.atan2(h - eye - (d * d) / (2 * R_EFF), d);
          if (a > best) { best = a; bestD = d; }
        }
        lo = lv.maxD;
      });
      ang[k] = best * DEG;
      dist[k] = bestD;
    }
    const missing = levels.reduce((s, lv) => s + lv.missing, 0);
    return { lat, lon, h0, ang, dist, incomplete: missing > 0 };
  }

  function load(point, force = false) {
    const key = keyOf(point);
    if (!force && key === state.key && (state.status === 'loading' || state.status === 'ready')) return;
    clearTimeout(timer);
    const mine = ++seq;
    state = { status: 'loading', key, data: null, error: null };
    dayCache.clear();
    listener();
    timer = setTimeout(async () => {
      try {
        const data = await compute(point.lat, point.lng, () => mine === seq);
        if (mine !== seq || !data) return;
        state = { status: 'ready', key, data, error: null };
      } catch (err) {
        if (mine !== seq) return;
        state = { status: 'error', key, data: null, error: String(err.message || err) };
      }
      listener();
    }, 300);
  }

  function clear() {
    clearTimeout(timer);
    seq++;
    state = { status: 'idle', key: null, data: null, error: null };
    dayCache.clear();
  }

  // Terrain horizon angle (degrees) toward compass bearing `az`.
  function angleAt(az) {
    const d = state.data;
    if (!d) return null;
    const f = (((az % 360) + 360) % 360) / AZ_STEP;
    const i = Math.floor(f) % N, j = (i + 1) % N, t = f - Math.floor(f);
    return d.ang[i] * (1 - t) + d.ang[j] * t;
  }
  function distanceAt(az) {
    const d = state.data;
    if (!d) return null;
    return d.dist[Math.round((((az % 360) + 360) % 360) / AZ_STEP) % N];
  }

  /* ----------------------- sun / moon vs terrain ------------------------ */
  // { bearing, alt (apparent, deg), horizon (deg), visible, aboveFlat }
  function sunAt(date, lat, lng) {
    const p = SunCalc.getPosition(date, lat, lng);
    const bearing = ((p.azimuth * DEG) + 540) % 360;
    const geo = p.altitude * DEG;
    const alt = geo + refraction(geo);
    const hz = angleAt(bearing);
    return { bearing, alt, horizon: hz, visible: hz != null && alt + SUN_SEMI > hz, aboveFlat: alt + SUN_SEMI > 0 };
  }
  function moonAt(date, lat, lng) {
    const p = SunCalc.getMoonPosition(date, lat, lng);   // includes refraction
    const bearing = ((p.azimuth * DEG) + 540) % 360;
    const hp = Math.asin(6378.14 / p.distance) * DEG;     // horizontal parallax
    const alt = p.altitude * DEG - hp * Math.cos(p.altitude);
    const hz = angleAt(bearing);
    return { bearing, alt, horizon: hz, visible: hz != null && alt + MOON_SEMI > hz, aboveFlat: alt + MOON_SEMI > 0 };
  }

  // Periods of the selected local day when the body is clear of the terrain,
  // checked every minute: { spans: [[start, end]], upAtAll }.
  function daySpans(body, day, lat, lng) {
    if (!state.data) return null;
    const start = new Date(day.getFullYear(), day.getMonth(), day.getDate());
    const key = `${body}|${start.getTime()}|${lat.toFixed(4)},${lng.toFixed(4)}`;
    if (dayCache.has(key)) return dayCache.get(key);
    const at = body === 'moon' ? moonAt : sunAt;
    const spans = [];
    let cur = null, upAtAll = false;
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1).getTime();
    for (let t = start.getTime(); t <= end; t += 60000) {
      const s = at(new Date(t), lat, lng);
      if (s.aboveFlat) upAtAll = true;
      if (s.visible && cur == null) cur = t;
      if (!s.visible && cur != null) { spans.push([new Date(cur), new Date(t)]); cur = null; }
    }
    if (cur != null) spans.push([new Date(cur), new Date(end)]);
    const res = { spans, upAtAll };
    dayCache.set(key, res);
    if (dayCache.size > 20) dayCache.delete(dayCache.keys().next().value);
    return res;
  }

  return {
    AZ_STEP,
    load, clear, angleAt, distanceAt, sunAt, moonAt, daySpans,
    get state() { return state; },
    onChange(fn) { listener = fn; },
  };
})();
