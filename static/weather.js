'use strict';

/* ---------------------------------------------------------------------------
 * Weather data (Open-Meteo), fetched directly by the browser.
 *
 * Per pin drop: 4 requests
 *   1. Cloud profile at the pin: cloud cover at 10 pressure levels with their
 *      heights, plus total cloud (ECMWF model).
 *   2. Cloud cover at the same levels for 32 points around the pin
 *      (8 compass directions x 4 distances), so we can see clouds along the
 *      sun's line of sight, not only overhead (ECMWF model).
 *   3. Surface weather at the pin (best local model).
 *   4. Air quality (haze / smoke) at the pin.
 * Nothing is stored; data lives in memory until the next pin or page reload.
 *
 * PAID PLAN: Open-Meteo's free API is for non-commercial use. To switch to a
 * paid plan, point both URLs below at routes on this site (e.g.
 * '/api/weather/forecast') that forward the request with the API key added on
 * the server, so the key never reaches browsers. See DEPLOY.md.
 * ------------------------------------------------------------------------- */

const WEATHER_CONFIG = {
  forecastUrl: 'https://api.open-meteo.com/v1/forecast',
  airQualityUrl: 'https://air-quality-api.open-meteo.com/v1/air-quality',
  // Clouds by altitude come from ECMWF: its per-level cloud cover matches its own
  // total/low/mid/high cloud. (GFS, the default in the US, derives per-level cloud
  // from humidity and can show clear levels under a 100% overcast total.)
  // Surface weather (rain, wind, temperature, visibility) uses Open-Meteo's
  // default "best match", which picks high-resolution local models.
  cloudModel: 'ecmwf_ifs025',
};

const Weather = (() => {
  const LEVELS = [1000, 925, 850, 700, 600, 500, 400, 300, 250, 200]; // hPa (levels ECMWF provides)
  const RING_DIRS = 8;                 // every 45°
  const RING_KM = [10, 25, 50, 100];   // distances of the surrounding points
  const MAX_KM = 150;                  // beyond this we don't guess
  const PAST_H = 2, FUTURE_H = 50;
  const SHOW_BEFORE_MS = 3600e3;       // show weather from 1 h ago...
  const SHOW_AFTER_MS = 48 * 3600e3;   // ...to 48 h ahead
  const STALE_MS = 30 * 60e3;
  const EARTH_R_KM = 6371;

  const SURFACE_VARS = ['visibility', 'precipitation_probability', 'precipitation',
    'weather_code', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'temperature_2m',
    'dew_point_2m', 'relative_humidity_2m'];
  const FOG_DEPTH_M = 150;             // typical depth of a fog bank (often 50-300 m)
  const CLOUD_VARS = LEVELS.map(p => `cloud_cover_${p}hPa`);
  const HEIGHT_VARS = LEVELS.map(p => `geopotential_height_${p}hPa`);

  let state = { status: 'idle', key: null, data: null, error: null };
  let controller = null;
  let timer = null;
  let listener = () => {};

  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const lerp = (a, b, t) => a + (b - a) * t;

  // Point at a bearing/distance from the pin (spherical earth).
  function destination(lat, lng, bearingDeg, km) {
    const r = Math.PI / 180, d = km / EARTH_R_KM, b = bearingDeg * r, p1 = lat * r, l1 = lng * r;
    const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
    const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
    return { lat: p2 / r, lng: ((l2 / r + 540) % 360) - 180 };
  }

  function buildUrl(base, pts, vars, model) {
    const params = new URLSearchParams({
      latitude: pts.map(p => p.lat.toFixed(4)).join(','),
      longitude: pts.map(p => p.lng.toFixed(4)).join(','),
      hourly: vars.join(','),
      timezone: 'GMT',
      timeformat: 'unixtime',
      past_hours: String(PAST_H),
      forecast_hours: String(FUTURE_H),
    });
    if (model) params.set('models', model);
    return `${base}?${params}`;
  }

  // Values of `name` from another response, lined up with our hourly `times`.
  function alignTo(times, other, name) {
    const h = other && other.hourly;
    if (!h || !Array.isArray(h.time) || !Array.isArray(h[name])) return times.map(() => null);
    const idx = new Map(h.time.map((t, i) => [num(t) * 1000, i]));
    return times.map(t => (idx.has(t) ? num(h[name][idx.get(t)]) : null));
  }

  async function getJson(url, signal) {
    const resp = await fetch(url, { signal, credentials: 'omit', headers: { Accept: 'application/json' } });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return resp.json();
  }

  // hourly[name] -> array of numbers/nulls with the expected length
  function series(hourly, name, n) {
    const arr = hourly && Array.isArray(hourly[name]) ? hourly[name] : [];
    return Array.from({ length: n }, (_, i) => num(arr[i]));
  }

  function parse(point, center, surfaceResp, ring, air) {
    const h = center && center.hourly;
    if (!h || !Array.isArray(h.time) || !h.time.length) throw new Error('Unexpected forecast data');
    const times = h.time.map(t => num(t) * 1000);
    const n = times.length;
    const elevation = num(center.elevation) ?? 0;

    const covers = CLOUD_VARS.map(v => series(h, v, n));
    const heightsRaw = HEIGHT_VARS.map(v => series(h, v, n));
    // [hour][level]: height above ground in meters (null if the level is underground)
    const heights = times.map((_, i) => LEVELS.map((_, j) => {
      const z = heightsRaw[j][i];
      return z == null ? null : (z - elevation > 30 ? z - elevation : null);
    }));
    const cover = times.map((_, i) => LEVELS.map((_, j) => (heights[i][j] == null ? 0 : covers[j][i] ?? 0)));
    // Cloud at levels within 200 m of the ground (cloud touching the ground is fog).
    const groundCloud = times.map((_, i) => LEVELS.reduce((m, _, j) => {
      const z = heightsRaw[j][i];
      const agl = z == null ? null : z - elevation;
      return agl != null && agl >= 0 && agl <= 200 ? Math.max(m, covers[j][i] ?? 0) : m;
    }, 0));

    // ring[dir][dist][hour][level]
    let ringData = null;
    if (Array.isArray(ring) && ring.length === RING_DIRS * RING_KM.length) {
      ringData = [];
      for (let k = 0; k < RING_DIRS; k++) {
        ringData.push(RING_KM.map((_, r) => {
          const loc = ring[k * RING_KM.length + r];
          const lh = loc && loc.hourly;
          if (!lh || !Array.isArray(lh.time) || lh.time[0] !== h.time[0]) return null;
          const cs = CLOUD_VARS.map(v => series(lh, v, n));
          return times.map((_, i) => LEVELS.map((_, j) => cs[j][i]));
        }));
      }
    }

    const surface = { cloud_cover: series(h, 'cloud_cover', n) };
    for (const v of SURFACE_VARS) surface[v] = alignTo(times, surfaceResp, v);

    const airData = air && air.hourly
      ? { aod: alignTo(times, air, 'aerosol_optical_depth'), pm25: alignTo(times, air, 'pm2_5') }
      : null;

    return { point, times, elevation, heights, cover, groundCloud, ring: ringData, surface, air: airData, fetchedAt: Date.now() };
  }

  async function fetchAll(point, signal) {
    const ringPts = [];
    for (let k = 0; k < RING_DIRS; k++) {
      for (const km of RING_KM) ringPts.push(destination(point.lat, point.lng, k * 360 / RING_DIRS, km));
    }
    const C = WEATHER_CONFIG;
    const [center, surface, ring, air] = await Promise.allSettled([
      getJson(buildUrl(C.forecastUrl, [point], ['cloud_cover', ...CLOUD_VARS, ...HEIGHT_VARS], C.cloudModel), signal),
      getJson(buildUrl(C.forecastUrl, [point], SURFACE_VARS), signal),
      getJson(buildUrl(C.forecastUrl, ringPts, CLOUD_VARS, C.cloudModel), signal),
      getJson(buildUrl(C.airQualityUrl, [point], ['aerosol_optical_depth', 'pm2_5']), signal),
    ]);
    if (center.status !== 'fulfilled') throw center.reason;
    const ok = (r) => (r.status === 'fulfilled' ? r.value : null);
    return parse(point, center.value, ok(surface), ok(ring), ok(air));
  }

  /* ------------------------------ public -------------------------------- */

  function load(point, force = false) {
    const key = `${point.lat.toFixed(4)},${point.lng.toFixed(4)}`;
    const fresh = state.data && Date.now() - state.data.fetchedAt < STALE_MS;
    if (!force && key === state.key && (state.status === 'loading' || (state.status === 'ready' && fresh))) return;
    clearTimeout(timer);
    if (controller) controller.abort();
    state = { status: 'loading', key, data: state.key === key ? state.data : null, error: null };
    listener();
    // Short delay so quick successive pin moves send only one set of requests.
    timer = setTimeout(async () => {
      controller = new AbortController();
      const mine = controller;
      try {
        const data = await fetchAll({ lat: point.lat, lng: point.lng }, mine.signal);
        if (mine !== controller) return;
        state = { status: 'ready', key, data, error: null };
      } catch (err) {
        if (mine !== controller || err.name === 'AbortError') return;
        state = { status: 'error', key, data: null, error: String(err.message || err) };
      }
      listener();
    }, 300);
  }

  function clear() {
    clearTimeout(timer);
    if (controller) controller.abort();
    state = { status: 'idle', key: null, data: null, error: null };
  }

  const isStale = () => !!(state.data && Date.now() - state.data.fetchedAt > STALE_MS);
  const inWindow = (date) => {
    const t = date.getTime(), now = Date.now();
    return t >= now - SHOW_BEFORE_MS && t <= now + SHOW_AFTER_MS;
  };

  // Index of the forecast hour nearest to `date`, or -1 if none within 30 min.
  function hourIndex(date) {
    const d = state.data;
    if (!d) return -1;
    const t = date.getTime();
    const i = Math.round((t - d.times[0]) / 3600e3);
    return i >= 0 && i < d.times.length && Math.abs(d.times[i] - t) <= 30 * 60e3 ? i : -1;
  }

  // Cloud cover (%) at level j, at a bearing/distance from the pin, for hour i.
  // Interpolates between the surrounding points. null = too far to judge.
  function coverAt(i, j, bearingDeg, km) {
    const d = state.data;
    const c0 = d.cover[i][j];
    if (d.heights[i][j] == null) return 0;
    if (km <= 0 || !d.ring) return km > MAX_KM ? null : c0;
    if (km > MAX_KM) return null;
    const f = (((bearingDeg % 360) + 360) % 360) / (360 / RING_DIRS);
    const k0 = Math.floor(f) % RING_DIRS, k1 = (k0 + 1) % RING_DIRS, t = f - Math.floor(f);
    const ringVal = (r) => {
      const a = d.ring[k0][r] ? d.ring[k0][r][i][j] : null;
      const b = d.ring[k1][r] ? d.ring[k1][r][i][j] : null;
      if (a == null && b == null) return c0;
      return lerp(a ?? b, b ?? a, t);
    };
    const dists = [0, ...RING_KM];
    const vals = [c0, ...RING_KM.map((_, r) => ringVal(r))];
    for (let s = 1; s < dists.length; s++) {
      if (km <= dists[s]) return lerp(vals[s - 1], vals[s], (km - dists[s - 1]) / (dists[s] - dists[s - 1]));
    }
    return vals[vals.length - 1];
  }

  function category(c) {
    if (c >= 87.5) return 'OVC';
    if (c >= 50) return 'BKN';
    if (c >= 25) return 'SCT';
    return 'FEW';
  }

  // Group consecutive cloudy levels into layers. `coverOf(j)` gives cover at level j.
  function groupLayers(i, coverOf) {
    const d = state.data;
    const layers = [];
    let cur = null;
    LEVELS.forEach((_, j) => {
      const h = d.heights[i][j];
      const c = h == null ? 0 : coverOf(j);
      if (c != null && c >= 10) {
        if (!cur) { cur = { base: h, top: h, cover: c, levels: [j] }; layers.push(cur); }
        else { cur.top = h; cur.cover = Math.max(cur.cover, c); cur.levels.push(j); }
      } else {
        cur = null;
      }
    });
    for (const l of layers) l.type = category(l.cover);
    return layers;
  }

  // Cloud layers directly over the pin.
  const layersAt = (i) => groupLayers(i, (j) => state.data.cover[i][j]);

  // Distance (km) at which a ray at `altDeg` reaches height `m` above the
  // ground, allowing for the earth's curvature.
  function rayDistanceKm(altDeg, m) {
    const tan = Math.tan(altDeg * Math.PI / 180), hk = m / 1000;
    return EARTH_R_KM * (-tan + Math.sqrt(tan * tan + 2 * hk / EARTH_R_KM));
  }
  // Height (m) of the ray above the ground at distance km.
  function rayHeightM(altDeg, km) {
    return (km * Math.tan(altDeg * Math.PI / 180) + (km * km) / (2 * EARTH_R_KM)) * 1000;
  }

  // Rough chance (%) of fog at the pin for hour i, from several signals:
  // forecast fog, low visibility not caused by rain/snow, air at or near
  // saturation with light wind, and cloud down to the ground in ECMWF.
  // visM: visibility to assume inside the fog (m).
  function fogAt(i) {
    const d = state.data, s = d.surface;
    const code = s.weather_code[i], vis = s.visibility[i], rh = s.relative_humidity_2m[i];
    const t = s.temperature_2m[i], td = s.dew_point_2m[i], wind = s.wind_speed_10m[i];
    const precip = code != null && code >= 51;   // low visibility from rain/snow isn't fog
    const signals = [];
    if (code === 45 || code === 48) signals.push([90, 'fog in the forecast']);
    if (vis != null && !precip) {
      if (vis < 1000) signals.push([90, 'very low visibility']);
      else if (vis < 2000) signals.push([55, 'low visibility (mist)']);
      else if (vis < 5000 && rh != null && rh >= 95) signals.push([30, 'reduced visibility, very humid air']);
    }
    const spread = t != null && td != null ? t - td : null;
    if (spread != null && !precip && (wind == null || wind <= 12)) {
      if (spread <= 0.5) signals.push([55, 'air almost saturated, light wind']);
      else if (spread <= 1.5) signals.push([30, 'air near saturation, light wind']);
    }
    if (d.groundCloud && d.groundCloud[i] >= 90) signals.push([55, 'cloud down to the ground']);
    const fog = { pct: 0, reasons: [], visM: 400, depthM: FOG_DEPTH_M };
    if (!signals.length) return fog;
    signals.sort((a, b) => b[0] - a[0]);
    fog.pct = signals[0][0];
    if (signals.filter(x => x[0] >= 30).length >= 2) fog.pct = Math.min(95, fog.pct + 15);
    fog.reasons = signals.map(x => x[1]);
    if (vis != null && vis < 5000 && !precip) fog.visM = Math.max(50, vis);
    return fog;
  }

  // Layers the ray to the sun/moon passes through, using the forecast at the
  // point where the ray crosses each level. Rough chance of being hidden:
  // layers treated as independent, each blocking with probability = cover.
  function rayCrossings(i, bearingDeg, altDeg) {
    const d = state.data;
    const crossKm = LEVELS.map((_, j) => (d.heights[i][j] == null ? null : rayDistanceKm(altDeg, d.heights[i][j])));
    const layers = groupLayers(i, (j) => (crossKm[j] == null ? 0 : coverAt(i, j, bearingDeg, crossKm[j])));
    let tooFar = false;
    LEVELS.forEach((_, j) => { if (crossKm[j] != null && crossKm[j] > MAX_KM) tooFar = true; });
    for (const l of layers) l.km = crossKm[l.levels[0]];
    let clear = layers.reduce((p, l) => p * (1 - l.cover / 100), 1);
    // Fog at the pin: the lower the body, the longer the path through the fog.
    // Optical depth from visibility (Koschmieder: extinction = 3.9 / visibility);
    // at an optical depth of about 3 the disk is lost.
    const fog = fogAt(i);
    fog.blocks = 0;
    if (fog.pct > 0 && altDeg > 0) {
      const pathM = fog.depthM / Math.max(Math.sin(altDeg * Math.PI / 180), 0.01);
      fog.blocks = Math.min(1, (3.912 * pathM / fog.visM) / 3);
      clear *= 1 - (fog.pct / 100) * fog.blocks;
    }
    return { layers, fog, hiddenPct: Math.round((1 - clear) * 100), tooFar };
  }

  return {
    LEVELS, MAX_KM,
    load, clear, isStale, inWindow, hourIndex, coverAt, layersAt, rayCrossings, fogAt,
    rayDistanceKm, rayHeightM,
    get state() { return state; },
    onChange(fn) { listener = fn; },
    windowText() {
      const fmt = (t) => new Date(t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
      const now = Date.now();
      return `${fmt(now - SHOW_BEFORE_MS)} – ${fmt(now + SHOW_AFTER_MS)}`;
    },
  };
})();
