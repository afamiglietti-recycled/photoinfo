'use strict';

/* ---------------------------------------------------------------------------
 * Radar map layer (lower 48 US states), synced to the time slider.
 *
 *   Selected time in the past or now -> observed radar (NWS NEXRAD composite,
 *     5-minute steps, archive back to 2011) from the Iowa Environmental
 *     Mesonet's time-enabled WMS.
 *   Selected time in the future -> forecast radar from NOAA's HRRR model
 *     (simulated reflectivity), 15-minute steps up to 18 hours after the
 *     latest model run, from IEM's tile cache.
 *
 * The browser loads the images straight from IEM; nothing goes through this
 * site's server. Nothing is requested while the layer is switched off.
 * ------------------------------------------------------------------------- */

const RADAR_CONFIG = {
  observedWms: 'https://mesonet.agron.iastate.edu/cgi-bin/wms/nexrad/n0q-t.cgi',
  observedLayer: 'nexrad-n0q-wmst',
  forecastTiles: 'https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/hrrr::REFD-F{minute}-{run}/{z}/{x}/{y}.png',
  forecastInfo: 'https://mesonet.agron.iastate.edu/data/gis/images/4326/hrrr/refd_0000.json',
};

const Radar = (() => {
  const MIN = 60e3;
  const OBS_LAG_MS = 10 * MIN;           // newest observed frame is about this old
  const OBS_START = Date.UTC(2011, 0, 1);
  const FC_STEP_MIN = 15, FC_MAX_MIN = 18 * 60;
  const INFO_MAX_AGE_MS = 15 * MIN;
  const DEBOUNCE_MS = 350;
  const BOUNDS = L.latLngBounds([[18, -135], [56, -58]]);
  const ATTR = 'Radar: <a href="https://mesonet.agron.iastate.edu/" target="_blank" rel="noopener noreferrer">'
    + 'Iowa Environmental Mesonet</a> (NWS NEXRAD, NOAA HRRR)';

  const group = L.layerGroup();
  const common = { opacity: 0.7, zIndex: 5, bounds: BOUNDS, attribution: ATTR };
  const observed = L.tileLayer.wms(RADAR_CONFIG.observedWms, {
    ...common, layers: RADAR_CONFIG.observedLayer, format: 'image/png', transparent: true,
    version: '1.1.1', maxNativeZoom: 10, time: '',
  });
  // Forecast frames get a striped look (see .radar-forecast in style.css) so
  // they can't be mistaken for observed radar; colors keep the same meaning.
  const forecast = L.tileLayer('', { ...common, maxNativeZoom: 9, className: 'radar-forecast' });

  let map = null;
  let statusBox = null;
  let on = false;
  let when = new Date();
  let timer = null;
  let shownKey = null;
  let shownMatch = null;                 // text in the image URLs of the frame on show
  let run = null;                        // Date of the latest HRRR model run
  let runFetchedAt = 0;
  let runLoading = false;

  const floorTo = (t, ms) => Math.floor(t / ms) * ms;
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const fmt = (t) => new Date(t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  const runStamp = (d) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`
    + `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}`;

  // Until the run info arrives (or if it fails): runs appear about 1.7 h after
  // their start time.
  const guessRun = () => new Date(floorTo(Date.now() - 110 * MIN, 60 * MIN));

  async function loadRunInfo() {
    if (runLoading || (run && Date.now() - runFetchedAt < INFO_MAX_AGE_MS)) return;
    runLoading = true;
    try {
      const resp = await fetch(RADAR_CONFIG.forecastInfo, { credentials: 'omit', headers: { Accept: 'application/json' } });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const info = await resp.json();
      const t = Date.parse(info && info.model_init_utc);
      // Accept only a sensible, recent, whole-hour run time.
      if (!Number.isFinite(t) || t % (60 * MIN) || Date.now() - t > 12 * 60 * MIN || t > Date.now()) {
        throw new Error('Unexpected run time');
      }
      run = new Date(t);
    } catch (err) {
      run = null;
    } finally {
      runFetchedAt = Date.now();
      runLoading = false;
      refresh(true);
    }
  }

  // Which image to show for time t: { kind, key, label } or { kind: 'none', label }.
  function frameFor(t) {
    const now = Date.now();
    if (t <= now + 2.5 * MIN) {
      if (t < OBS_START) return { kind: 'none', label: 'No radar archive before 2011.' };
      const frame = Math.min(floorTo(t, 5 * MIN), floorTo(now - OBS_LAG_MS, 5 * MIN));
      return { kind: 'obs', key: `obs:${frame}`, time: frame, label: `Radar, observed ${fmt(frame)}` };
    }
    const r = run || guessRun();
    const minute = Math.round((t - r.getTime()) / (FC_STEP_MIN * MIN)) * FC_STEP_MIN;
    if (minute > FC_MAX_MIN) {
      return { kind: 'none', label: `Forecast radar goes up to ${fmt(r.getTime() + FC_MAX_MIN * MIN)}.` };
    }
    const m = Math.max(minute, 0);
    const time = r.getTime() + m * MIN;
    return { kind: 'fc', key: `fc:${runStamp(r)}:${m}`, run: r, minute: m, time,
      label: `Forecast radar (model, striped) for ${fmt(time)}` };
  }

  function setStatus(text, kind) {
    if (!statusBox) return;
    statusBox.textContent = text;
    statusBox.hidden = !text;
    if (kind) statusBox.classList.toggle('forecast', kind === 'fc');
  }

  function show(layer) {
    for (const l of [observed, forecast]) {
      if (l !== layer && group.hasLayer(l)) group.removeLayer(l);
    }
    if (layer && !group.hasLayer(layer)) group.addLayer(layer);
  }

  function refresh(force = false) {
    if (!on) return;
    const f = frameFor(when.getTime());
    setStatus(f.label, f.kind);
    if (f.kind === 'none') { show(null); shownKey = null; shownMatch = null; return; }
    if (!force && f.key === shownKey) return;
    shownKey = f.key;
    if (f.kind === 'obs') {
      shownMatch = new Date(f.time).toISOString().replace('.000Z', 'Z');
      observed.setParams({ time: shownMatch });
      show(observed);
    } else {
      shownMatch = `REFD-F${pad(f.minute, 4)}-${runStamp(f.run)}`;
      forecast.setUrl(RADAR_CONFIG.forecastTiles
        .replace('{minute}', pad(f.minute, 4))
        .replace('{run}', runStamp(f.run)));
      show(forecast);
    }
  }

  function init(theMap) {
    map = theMap;
    const Status = L.Control.extend({
      onAdd() {
        const div = L.DomUtil.create('div', 'radar-status');
        div.hidden = true;
        L.DomEvent.disableClickPropagation(div);
        statusBox = div;
        return div;
      },
    });
    new Status({ position: 'topleft' }).addTo(map);
    for (const l of [observed, forecast]) {
      l.on('tileerror', (e) => {
        // Ignore images from a frame that is no longer on show (cancelled requests).
        const src = e.tile && e.tile.src ? decodeURIComponent(e.tile.src) : '';
        if (!shownMatch || !src.includes(shownMatch)) return;
        const base = frameFor(when.getTime()).label;
        setStatus(`${base} · some images failed to load`);
      });
    }
    map.on('overlayadd', (e) => {
      if (e.layer !== group) return;
      on = true;
      shownKey = null;
      loadRunInfo();
      refresh(true);
    });
    map.on('overlayremove', (e) => {
      if (e.layer !== group) return;
      on = false;
      clearTimeout(timer);
      show(null);
      shownKey = null;
      setStatus('');
    });
  }

  // Called whenever the selected date/time changes. Debounced so dragging the
  // slider doesn't request a set of images for every minute passed.
  function setTime(date) {
    when = date;
    if (!on) return;
    const f = frameFor(when.getTime());
    setStatus(f.label, f.kind);
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (Date.now() - runFetchedAt > INFO_MAX_AGE_MS) loadRunInfo();
      refresh();
    }, DEBOUNCE_MS);
  }

  return { layer: group, init, setTime };
})();
