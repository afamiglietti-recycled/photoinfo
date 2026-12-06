'use strict';

/* ---------------------------------------------------------------------------
 * Sun & Moon Map
 * Astronomy: SunCalc (azimuth/altitude, rise/set, moon phase).
 * Drawing: lines are built in screen space from the chosen point, so they are
 * always the same on-screen length and point in the true compass direction
 * (Web Mercator keeps local angles correct).
 * ------------------------------------------------------------------------- */

const RAD = Math.PI / 180;
let LINE_PX = 260;            // length of direction lines on screen (shrinks on small maps)
const PATH_STEP_MIN = 5;      // sampling interval for sun/moon path arcs

// Extra sun-angle events for blue hour (SunCalc already has dawn/dusk at -6°
// and golden-hour boundaries at +6°).
SunCalc.addTime(-4, 'blueHourMorningEnd', 'blueHourEveningStart');

const COLORS = {
  sun: '#f39c12', sunrise: '#e8590c', moon: '#4c6ef5', moonrise: '#91a7ff', ring: '#868e96',
};

const LAYERS = [
  { key: 'sun',        label: 'Sun line',          color: COLORS.sun,      on: true },
  { key: 'moon',       label: 'Moon line',         color: COLORS.moon,     on: true },
  { key: 'sunRiseSet', label: 'Sunrise/set',       color: COLORS.sunrise,  on: true },
  { key: 'moonRiseSet',label: 'Moonrise/set',      color: COLORS.moonrise, on: true },
  { key: 'sunPath',    label: 'Sun path',          color: COLORS.sun,      on: true },
  { key: 'moonPath',   label: 'Moon path',         color: COLORS.moon,     on: false },
  { key: 'ring',       label: 'Horizon ring',      color: COLORS.ring,     on: true },
];

/* ----------------------------- helpers ---------------------------------- */

const $ = (id) => document.getElementById(id);

const valid = (d) => d instanceof Date && !isNaN(d);
const fmtTime = (d) => valid(d) ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '—';
const fmtRange = (a, b) => (valid(a) && valid(b)) ? `${fmtTime(a)} – ${fmtTime(b)}` : '—';
const pad = (n) => String(n).padStart(2, '0');

// SunCalc azimuth is measured from south, positive toward west (radians).
// Convert to a compass bearing in degrees (0 = north, 90 = east).
const bearing = (az) => ((az / RAD) + 180 + 360) % 360;

function compass(deg) {
  const names = ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'];
  return names[Math.round(deg / 22.5) % 16];
}
const fmtBearing = (deg) => `${deg.toFixed(1)}° ${compass(deg)}`;
const fmtAlt = (rad) => {
  const deg = rad / RAD;
  return `${deg.toFixed(1)}°${deg < 0 ? ' (below horizon)' : ''}`;
};

function moonPhaseName(p) {
  if (p < 0.02 || p > 0.98) return '🌑 New moon';
  if (p < 0.23) return '🌒 Waxing crescent';
  if (p < 0.27) return '🌓 First quarter';
  if (p < 0.48) return '🌔 Waxing gibbous';
  if (p < 0.52) return '🌕 Full moon';
  if (p < 0.73) return '🌖 Waning gibbous';
  if (p < 0.77) return '🌗 Last quarter';
  return '🌘 Waning crescent';
}

/* ------------------------------- map ------------------------------------ */

const ESRI_ATTR = 'Imagery &copy; Esri, Maxar, Earthstar Geographics, and the GIS User Community';
const streets = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
});
const esri = () => L.tileLayer(
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  { maxZoom: 19, maxNativeZoom: 18, attribution: ESRI_ATTR });
const esriLabels = L.tileLayer(
  'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
  { maxZoom: 19, maxNativeZoom: 18 });

const map = L.map('map', { worldCopyJump: true }).setView([39.5, -98.35], 4);
streets.addTo(map);
L.control.layers({
  'Street map': streets,
  'Satellite': esri(),
  'Satellite + labels': L.layerGroup([esri(), esriLabels]),
}, {
  'Elevation contours': Contours.layer,
  'Radar (US)': Radar.layer,
  'Photos (Wikimedia Commons)': Photos.layer,
}, { collapsed: false }).addTo(map);
L.control.scale().addTo(map);
Radar.init(map);
Contours.init(map);
Photos.init(map);
// Contour colors follow the base map: brown on streets, light on satellite.
map.on('baselayerchange', (e) => Contours.setTheme(e.layer === streets ? 'light' : 'dark'));
// Contour units follow the weather panel's ft/m switch.
$('unitImperial').addEventListener('click', () => Contours.setMetric(false));
$('unitMetric').addEventListener('click', () => Contours.setMetric(true));

const drawLayer = L.layerGroup().addTo(map);
let marker = null;
let point = null;               // L.LatLng
const layerOn = Object.fromEntries(LAYERS.map(l => [l.key, l.on]));

/* --------------------------- date / time -------------------------------- */

function setDateTime(d) {
  $('date').value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const mins = d.getHours() * 60 + d.getMinutes();
  $('slider').value = mins;
  $('time').value = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function getDateTime() {
  const [y, m, d] = ($('date').value || '').split('-').map(Number);
  const mins = Number($('slider').value);
  if (!y) return new Date();
  return new Date(y, m - 1, d, Math.floor(mins / 60), mins % 60);
}

function shiftDay(n) {
  const d = getDateTime();
  d.setDate(d.getDate() + n);
  setDateTime(d);
  update();
}

$('slider').addEventListener('input', () => {
  const m = Number($('slider').value);
  $('time').value = `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
  update();
});
$('time').addEventListener('input', () => {
  const [h, m] = ($('time').value || '').split(':').map(Number);
  if (isNaN(h) || isNaN(m)) return;
  $('slider').value = h * 60 + m;
  update();
});
$('date').addEventListener('change', update);
$('prevDay').addEventListener('click', () => shiftDay(-1));
$('nextDay').addEventListener('click', () => shiftDay(1));
$('nowBtn').addEventListener('click', () => { setDateTime(new Date()); update(); });

/* ------------------------------ drawing --------------------------------- */

// Screen-space point at a compass bearing and pixel distance from the chosen point.
function offset(bearingDeg, px) {
  const p = map.latLngToLayerPoint(point);
  const b = bearingDeg * RAD;
  return map.layerPointToLatLng(L.point(p.x + px * Math.sin(b), p.y - px * Math.cos(b)));
}

// `hidden`: above the horizon but behind the terrain (dotted line).
function directionLine(bearingDeg, alt, color, weight, label, withDot, hidden = false) {
  const end = offset(bearingDeg, LINE_PX);
  const below = alt < 0;
  L.polyline([point, end], {
    color, weight, opacity: below || hidden ? 0.7 : 0.95,
    dashArray: below ? '8 8' : hidden ? '2 7' : null, lineCap: hidden ? 'round' : 'butt', interactive: false,
  }).addTo(drawLayer);
  if (withDot) {
    L.circleMarker(end, {
      radius: 8, color: '#fff', weight: 2, fillColor: color, fillOpacity: below || hidden ? 0.5 : 1,
    }).bindTooltip(label).addTo(drawLayer);
  } else {
    L.circleMarker(end, { radius: 4, color, weight: 2, fillColor: '#fff', fillOpacity: 1 })
      .bindTooltip(label).addTo(drawLayer);
  }
}

// Polar sky projection: center = straight overhead, ring = horizon.
const skyRadius = (altRad) => LINE_PX * (90 - altRad / RAD) / 90;

function drawRing() {
  const pts = [];
  for (let b = 0; b <= 360; b += 5) pts.push(offset(b, LINE_PX));
  L.polyline(pts, { color: COLORS.ring, weight: 1, dashArray: '3 5', opacity: 0.8, interactive: false })
    .addTo(drawLayer);
  // The terrain's horizon on the same sky projection, once worked out.
  if (Horizon.state.data
      && Horizon.state.key === `${point.lat.toFixed(4)},${point.lng.toFixed(4)}`) {
    const hz = [];
    for (let b = 0; b <= 360; b += 2) hz.push(offset(b, skyRadius(Math.max(0, Horizon.angleAt(b % 360)) * RAD)));
    L.polyline(hz, { color: '#8a6d4b', weight: 2, opacity: 0.85, interactive: false }).addTo(drawLayer);
  }
  for (const [b, t] of [[0, 'N'], [90, 'E'], [180, 'S'], [270, 'W']]) {
    L.marker(offset(b, LINE_PX + 12), {
      interactive: false,
      icon: L.divIcon({ className: 'compass-label', html: t, iconSize: [12, 12], iconAnchor: [5, 7] }),
    }).addTo(drawLayer);
  }
}

function drawPath(getPos, day, color, hourLabels) {
  const start = new Date(day.getFullYear(), day.getMonth(), day.getDate());
  let segment = [];
  const flush = () => {
    if (segment.length > 1) {
      L.polyline(segment, { color, weight: 3, opacity: 0.8, interactive: false }).addTo(drawLayer);
    }
    segment = [];
  };
  for (let m = 0; m <= 1440; m += PATH_STEP_MIN) {
    const t = new Date(start.getTime() + m * 60000);
    const pos = getPos(t, point.lat, point.lng);
    if (pos.altitude < 0) { flush(); continue; }
    const ll = offset(bearing(pos.azimuth), skyRadius(pos.altitude));
    segment.push(ll);
    if (m % 60 === 0 && m < 1440) {
      const dot = L.circleMarker(ll, { radius: 3, color, weight: 1, fillColor: '#fff', fillOpacity: 1 })
        .addTo(drawLayer);
      const label = t.toLocaleTimeString([], { hour: 'numeric' });
      if (hourLabels) {
        dot.bindTooltip(label, { permanent: true, direction: 'right', offset: [4, 0], className: 'hour-label' });
      } else {
        dot.bindTooltip(label);
      }
    }
  }
  flush();
}

function drawBodyOnPath(pos, color) {
  if (pos.altitude < 0) return;
  L.circleMarker(offset(bearing(pos.azimuth), skyRadius(pos.altitude)), {
    radius: 6, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1, interactive: false,
  }).addTo(drawLayer);
}

/* ------------------------------- update --------------------------------- */

function update() {
  const size = map.getSize();
  LINE_PX = Math.max(80, Math.min(260, 0.4 * Math.min(size.x, size.y)));
  drawLayer.clearLayers();
  Radar.setTime(getDateTime());
  $('noPoint').hidden = !!point;
  $('info').hidden = !point;
  if (!point) { WeatherView.render(null); return; }

  const when = getDateTime();
  const { lat, lng } = point;

  const sun = SunCalc.getPosition(when, lat, lng);
  const moon = SunCalc.getMoonPosition(when, lat, lng);
  const illum = SunCalc.getMoonIllumination(when);
  const st = SunCalc.getTimes(when, lat, lng);
  const mt = SunCalc.getMoonTimes(when, lat, lng);

  const sunB = bearing(sun.azimuth), moonB = bearing(moon.azimuth);

  // ---- info panel ----
  $('sunAz').textContent = fmtBearing(sunB);
  const sunHidden = HorizonView.behindTerrain('sun', when, point);
  const moonHidden = HorizonView.behindTerrain('moon', when, point);
  $('sunAlt').textContent = fmtAlt(sun.altitude) + (sunHidden ? ' · behind terrain' : '');
  $('moonAz').textContent = fmtBearing(moonB);
  $('moonAlt').textContent = fmtAlt(moon.altitude) + (moonHidden ? ' · behind terrain' : '');
  $('solarNoon').textContent = fmtTime(st.solarNoon);
  $('moonPhase').textContent = moonPhaseName(illum.phase);
  $('moonIllum').textContent = `${(illum.fraction * 100).toFixed(0)}%`;

  const riseText = (t, getPos) => {
    if (!valid(t)) return null;
    const b = bearing(getPos(t, lat, lng).azimuth);
    return { text: `${fmtTime(t)} at ${fmtBearing(b)}`, b, t };
  };
  const sunrise = riseText(st.sunrise, SunCalc.getPosition);
  const sunset = riseText(st.sunset, SunCalc.getPosition);
  const noSunEvent = valid(st.solarNoon) && SunCalc.getPosition(st.solarNoon, lat, lng).altitude > 0
    ? 'Sun up all day' : 'Sun down all day';
  $('sunrise').textContent = sunrise ? sunrise.text : noSunEvent;
  $('sunset').textContent = sunset ? sunset.text : noSunEvent;

  const moonrise = riseText(mt.rise, SunCalc.getMoonPosition);
  const moonset = riseText(mt.set, SunCalc.getMoonPosition);
  const noMoonEvent = mt.alwaysUp ? 'Up all day' : mt.alwaysDown ? 'Down all day' : 'None this day';
  $('moonrise').textContent = moonrise ? moonrise.text : noMoonEvent;
  $('moonset').textContent = moonset ? moonset.text : noMoonEvent;

  $('blueAM').textContent = fmtRange(st.dawn, st.blueHourMorningEnd);
  $('goldenAM').textContent = fmtRange(st.blueHourMorningEnd, st.goldenHourEnd);
  $('goldenPM').textContent = fmtRange(st.goldenHour, st.blueHourEveningStart);
  $('bluePM').textContent = fmtRange(st.blueHourEveningStart, st.dusk);

  // ---- map drawing (back to front) ----
  if (layerOn.ring) drawRing();
  if (layerOn.moonPath) { drawPath(SunCalc.getMoonPosition, when, COLORS.moonrise, false); drawBodyOnPath(moon, COLORS.moon); }
  if (layerOn.sunPath) { drawPath(SunCalc.getPosition, when, COLORS.sun, true); drawBodyOnPath(sun, COLORS.sun); }
  if (layerOn.moonRiseSet) {
    if (moonrise) directionLine(moonrise.b, 0, COLORS.moonrise, 2, `Moonrise ${fmtTime(moonrise.t)}`);
    if (moonset) directionLine(moonset.b, 0, COLORS.moonrise, 2, `Moonset ${fmtTime(moonset.t)}`);
  }
  if (layerOn.sunRiseSet) {
    if (sunrise) directionLine(sunrise.b, 0, COLORS.sunrise, 2, `Sunrise ${fmtTime(sunrise.t)}`);
    if (sunset) directionLine(sunset.b, 0, COLORS.sunrise, 2, `Sunset ${fmtTime(sunset.t)}`);
  }
  if (layerOn.moon) {
    directionLine(moonB, moon.altitude, COLORS.moon, 4,
      `Moon: ${fmtBearing(moonB)}, altitude ${(moon.altitude / RAD).toFixed(1)}°${moonHidden ? ', behind terrain' : ''}`,
      true, moonHidden);
  }
  if (layerOn.sun) {
    directionLine(sunB, sun.altitude, COLORS.sun, 4,
      `Sun: ${fmtBearing(sunB)}, altitude ${(sun.altitude / RAD).toFixed(1)}°${sunHidden ? ', behind terrain' : ''}`,
      true, sunHidden);
  }

  // ---- weather ----
  WeatherView.render({
    when, point,
    sun: { bearing: sunB, altDeg: sun.altitude / RAD },
    moon: { bearing: moonB, altDeg: moon.altitude / RAD },
  });
  if (Weather.isStale() && Weather.inWindow(when)) Weather.load(point);
  HorizonView.render({ when, point });
}

map.on('zoomend resize', update);
Weather.onChange(update);
Horizon.onChange(update);
WeatherView.onPick((d) => { setDateTime(d); update(); });

/* ----------------------------- the point -------------------------------- */

function setPoint(latlng, zoom) {
  point = L.latLng(latlng.lat, L.Util.wrapNum(latlng.lng, [-180, 180], true));
  if (!marker) {
    marker = L.marker(point, { draggable: true }).addTo(map);
    marker.on('drag', () => { point = marker.getLatLng(); update(); });
    marker.on('dragend', () => { setPoint(marker.getLatLng()); });
  } else {
    marker.setLatLng(point);
  }
  $('coords').value = `${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}`;
  if (zoom != null) map.setView(point, zoom);
  Weather.load(point);
  Horizon.load(point);
  update();
}

map.on('click', (e) => setPoint(e.latlng));

$('coordForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const parts = $('coords').value.split(/[,\s]+/).filter(Boolean).map(Number);
  if (parts.length !== 2 || parts.some(isNaN) || Math.abs(parts[0]) > 90 || Math.abs(parts[1]) > 180) {
    alert('Enter coordinates as "latitude, longitude", e.g. 40.7128, -74.0060');
    return;
  }
  setPoint({ lat: parts[0], lng: parts[1] }, Math.max(map.getZoom(), 13));
});

$('coordToggle').addEventListener('click', () => {
  const form = $('coordForm');
  form.hidden = !form.hidden;
  $('coordToggle').setAttribute('aria-expanded', String(!form.hidden));
  $('coordToggle').textContent = form.hidden ? 'Enter latitude / longitude' : 'Hide latitude / longitude';
  if (!form.hidden) $('coords').focus();
});

/* --------------------------- use my location ---------------------------- */

// The browser asks the visitor for permission. The position stays in the page:
// it is used like a dropped pin and never sent to this site's server.
function locMessage(text) {
  $('locMsg').textContent = text;
  $('locMsg').hidden = !text;
}

$('locateBtn').addEventListener('click', () => {
  const btn = $('locateBtn');
  if (btn.classList.contains('busy')) return;
  if (!('geolocation' in navigator)) { locMessage('Your browser cannot share its location.'); return; }
  btn.classList.add('busy');
  locMessage('');
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      btn.classList.remove('busy');
      const lat = Number(pos.coords.latitude), lng = Number(pos.coords.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) { locMessage('Could not get your location.'); return; }
      setPoint({ lat, lng }, Math.max(map.getZoom(), 14));
    },
    (err) => {
      btn.classList.remove('busy');
      locMessage(err.code === err.PERMISSION_DENIED
        ? 'Location access was blocked. You can allow it in your browser settings.'
        : 'Could not get your location. Please try again.');
    },
    { enableHighAccuracy: false, timeout: 15000, maximumAge: 60000 },
  );
});

/* ------------------------------ search ---------------------------------- */

function listMessage(ul, text) {
  ul.innerHTML = '';
  const li = document.createElement('li');
  li.className = 'msg';
  li.textContent = text;
  ul.appendChild(li);
}

// Search goes straight from the browser to OpenStreetMap Nominatim; this site's
// server never sees it. Nominatim's usage policy allows at most 1 request per
// second and no search-as-you-type, so we search only on submit and throttle.
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
let lastSearch = 0;
let searching = false;

async function geocode(q) {
  const url = `${NOMINATIM}?${new URLSearchParams({ q, format: 'jsonv2', limit: '6' })}`;
  const resp = await fetch(url, { headers: { Accept: 'application/json' }, credentials: 'omit' });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const raw = await resp.json();
  if (!Array.isArray(raw)) return [];
  return raw
    .map(r => ({ name: String(r.display_name || '?'), lat: Number(r.lat), lng: Number(r.lon) }))
    .filter(r => Number.isFinite(r.lat) && Number.isFinite(r.lng));
}

$('searchForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('search').value.trim().slice(0, 200);
  const ul = $('searchResults');
  if (!q) { ul.innerHTML = ''; return; }
  if (searching || Date.now() - lastSearch < 1100) return;
  searching = true;
  lastSearch = Date.now();
  listMessage(ul, 'Searching…');
  let results;
  try {
    results = await geocode(q);
  } catch (err) {
    listMessage(ul, 'Search failed. Please try again in a moment.');
    return;
  } finally {
    searching = false;
  }
  if (!results.length) { listMessage(ul, 'No matches found.'); return; }
  ul.innerHTML = '';
  for (const r of results) {
    const li = document.createElement('li');
    const span = document.createElement('span');
    span.className = 'name';
    span.textContent = r.name;
    span.title = r.name;
    li.appendChild(span);
    li.addEventListener('click', () => { setPoint(r, 15); ul.innerHTML = ''; });
    ul.appendChild(li);
  }
});

/* ---------------------------- layer toggles ----------------------------- */

function renderToggles() {
  const box = $('layerToggles');
  box.innerHTML = '';
  for (const l of LAYERS) {
    const label = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = layerOn[l.key];
    cb.addEventListener('change', () => {
      layerOn[l.key] = cb.checked;
      update();
    });
    const sw = document.createElement('span');
    sw.className = 'swatch';
    sw.style.background = l.color;
    label.append(cb, sw, document.createTextNode(l.label));
    box.appendChild(label);
  }
}

/* -------------------------------- init ---------------------------------- */

// Nothing is saved between visits: no cookies, no local storage.
setDateTime(new Date());
renderToggles();
update();
