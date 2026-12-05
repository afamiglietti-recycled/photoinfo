'use strict';

/* ---------------------------------------------------------------------------
 * Weather display: 48-hour cloud chart, hour strip above the time slider,
 * sun/moon ray through the cloud layers, and a conditions table.
 * All drawing uses DOM/SVG APIs with textContent (no innerHTML with data).
 * ------------------------------------------------------------------------- */

const WeatherView = (() => {
  const NS = 'http://www.w3.org/2000/svg';
  const Y_MAX_M = 12200;            // ~40,000 ft
  const CLOUD_FILL = '#5f6672';
  const FOG_FILL = '#8e6bbf';
  const FOG_MIN = 20;               // fog chance (%) worth mentioning
  let metric = false;
  let rayBody = 'sun';
  let onPick = () => {};
  let lastCtx = null;

  const $ = (id) => document.getElementById(id);

  /* ------------------------------ units --------------------------------- */
  const round = (v, step) => Math.round(v / step) * step;
  const U = {
    alt: (m) => metric ? `${round(m, 50).toLocaleString()} m` : `${round(m * 3.28084, 100).toLocaleString()} ft`,
    dist: (km) => {
      const v = metric ? km : km * 0.621371;
      return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${metric ? 'km' : 'mi'}`;
    },
    temp: (c) => metric ? `${Math.round(c)}°C` : `${Math.round(c * 9 / 5 + 32)}°F`,
    speed: (kmh) => metric ? `${Math.round(kmh)} km/h` : `${Math.round(kmh * 0.621371)} mph`,
    vis: (m) => {
      if (metric) return m >= 10000 ? `${Math.round(m / 1000)} km` : `${(m / 1000).toFixed(1)} km`;
      const mi = m / 1609.34;
      return mi >= 10 ? `${Math.round(mi)} mi` : `${mi.toFixed(1)} mi`;
    },
    precip: (mm) => metric ? `${mm.toFixed(1)} mm` : `${(mm / 25.4).toFixed(2)} in`,
  };

  /* ------------------------------ helpers ------------------------------- */
  function el(tag, attrs, parent) {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, String(v));
    if (parent) parent.appendChild(e);
    return e;
  }
  function label(parent, x, y, s, anchor = 'start', cls = 'wx-axis') {
    const t = el('text', { x, y, 'text-anchor': anchor, class: cls }, parent);
    t.textContent = s;
    return t;
  }
  function tip(node, s) { el('title', {}, node).textContent = s; }
  function clearNode(n) { while (n.firstChild) n.removeChild(n.firstChild); }

  // Vertical band (bottom, top in meters) represented by level j at hour i.
  function band(heights, j) {
    const valid = heights.map((h, k) => (h == null ? -1 : k)).filter(k => k >= 0);
    const pos = valid.indexOf(j);
    if (pos < 0) return null;
    const h = heights[j];
    const prev = pos > 0 ? heights[valid[pos - 1]] : null;
    const next = pos < valid.length - 1 ? heights[valid[pos + 1]] : null;
    const lo = prev == null ? 0 : (h + prev) / 2;
    const hi = next == null ? h + (prev == null ? 300 : (h - prev) / 2) : (h + next) / 2;
    return [lo, Math.min(hi, Y_MAX_M)];
  }

  function altTicks() {
    return metric
      ? [0, 3000, 6000, 9000, 12000].map(m => [m, `${m / 1000} km`])
      : [0, 10000, 20000, 30000, 40000].map(ft => [ft / 3.28084, ft ? `${ft / 1000}k ft` : '0']);
  }

  const WMO = {
    0: 'Clear', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Freezing fog',
    51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 56: 'Freezing drizzle', 57: 'Freezing drizzle',
    61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Freezing rain',
    71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains',
    80: 'Rain showers', 81: 'Rain showers', 82: 'Heavy showers', 85: 'Snow showers', 86: 'Snow showers',
    95: 'Thunderstorm', 96: 'Thunderstorm, hail', 99: 'Thunderstorm, hail',
  };

  function fogWords(pct) {
    if (pct >= 70) return 'Fog likely';
    if (pct >= 45) return 'Fog possible';
    return 'Slight chance of fog';
  }

  function hazeText(aod) {
    if (aod < 0.1) return 'very clear air';
    if (aod < 0.2) return 'clear';
    if (aod < 0.4) return 'light haze';
    if (aod < 0.7) return 'hazy';
    return 'heavy haze / smoke';
  }

  /* ------------------------- 48-hour cloud chart ------------------------ */
  function drawChart(data, when, point) {
    const box = $('wxChart');
    clearNode(box);
    const W = 332, H = 168, L = 44, R = 4, T = 6, B = 26, pw = W - L - R, ph = H - T - B;
    const n = data.times.length;
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'wx-svg', role: 'img',
      'aria-label': 'Cloud cover by altitude over the next 48 hours' }, box);
    const x = (i) => L + (pw * i) / n;
    const y = (m) => T + ph * (1 - Math.min(m, Y_MAX_M) / Y_MAX_M);

    for (let i = 0; i < n; i++) {
      const t = new Date(data.times[i] + 30 * 60e3);
      const night = SunCalc.getPosition(t, point.lat, point.lng).altitude < 0;
      el('rect', { x: x(i), y: T, width: pw / n + 0.3, height: ph, fill: night ? '#e2e6f3' : '#eef5fd' }, svg);
      if (night) el('rect', { x: x(i), y: T + ph, width: pw / n + 0.3, height: 4, fill: '#3d4a66' }, svg);
      data.heights[i].forEach((h, j) => {
        const c = data.cover[i][j];
        const b = band(data.heights[i], j);
        if (!b || c < 3) return;
        const r = el('rect', { x: x(i), y: y(b[1]), width: pw / n + 0.3, height: Math.max(0.5, y(b[0]) - y(b[1])),
          fill: CLOUD_FILL, 'fill-opacity': (c / 100) * 0.9 }, svg);
        tip(r, `${new Date(data.times[i]).toLocaleString([], { weekday: 'short', hour: 'numeric' })}: ${Math.round(c)}% at ${U.alt(h)}`);
      });
      const fog = Weather.fogAt(i);
      if (fog.pct >= FOG_MIN) {
        const r = el('rect', { x: x(i), y: T + ph - 6, width: pw / n + 0.3, height: 6,
          fill: FOG_FILL, 'fill-opacity': fog.pct / 100 }, svg);
        tip(r, `${new Date(data.times[i]).toLocaleString([], { weekday: 'short', hour: 'numeric' })}: ${fogWords(fog.pct).toLowerCase()} (${fog.pct}%)`);
      }
    }
    for (const [m, s] of altTicks()) {
      el('line', { x1: L - 3, x2: L, y1: y(m), y2: y(m), stroke: '#8a8a94' }, svg);
      label(svg, L - 5, y(m) + 3, s, 'end');
    }
    for (let i = 0; i < n; i++) {
      const d = new Date(data.times[i]);
      if (d.getMinutes() !== 0 || d.getHours() % 6 !== 0) continue;
      el('line', { x1: x(i), x2: x(i), y1: T + ph + 4, y2: T + ph + 7, stroke: '#8a8a94' }, svg);
      const s = d.getHours() === 0
        ? d.toLocaleDateString([], { weekday: 'short' })
        : d.toLocaleTimeString([], { hour: 'numeric' });
      label(svg, x(i), T + ph + 17, s, 'middle', d.getHours() === 0 ? 'wx-axis wx-bold' : 'wx-axis');
    }
    const tx = (t) => L + pw * ((t - data.times[0]) / 3600e3 + 0.5) / n;
    const nowX = tx(Date.now());
    if (nowX >= L && nowX <= L + pw) {
      el('line', { x1: nowX, x2: nowX, y1: T, y2: T + ph, stroke: '#2f6fde', 'stroke-dasharray': '3 3' }, svg);
    }
    const selX = tx(when.getTime());
    if (selX >= L && selX <= L + pw) {
      el('line', { x1: selX, x2: selX, y1: T - 2, y2: T + ph + 4, stroke: '#f39c12', 'stroke-width': 2.5 }, svg);
    }
    el('rect', { x: L, y: T, width: pw, height: ph, fill: 'none', stroke: '#b9bec8' }, svg);
    // Click a column to jump to that hour.
    svg.addEventListener('click', (ev) => {
      const pt = svg.getBoundingClientRect();
      const fx = ((ev.clientX - pt.left) / pt.width) * W;
      const i = Math.floor(((fx - L) / pw) * n);
      if (i >= 0 && i < n) onPick(new Date(data.times[i]));
    });
  }

  /* ---------------------- hour strip above the slider ------------------- */
  function drawStrip(when) {
    const box = $('wxStrip');
    clearNode(box);
    const st = Weather.state;
    if (!st.data) { box.hidden = true; return; }
    const data = st.data;
    const svg = el('svg', { viewBox: '0 0 24 10', preserveAspectRatio: 'none', class: 'wx-strip-svg' });
    let any = false;
    for (let h = 0; h < 24; h++) {
      const t = new Date(when.getFullYear(), when.getMonth(), when.getDate(), h, 0);
      if (!Weather.inWindow(t)) continue;
      const i = Weather.hourIndex(t);
      if (i < 0) continue;
      any = true;
      const cloud = data.surface.cloud_cover[i] ?? 0;
      const pop = data.surface.precipitation_probability[i] ?? 0;
      const g = el('g', {}, svg);
      el('rect', { x: h, y: 0, width: 1.02, height: 10, fill: '#e3eefa' }, g);
      el('rect', { x: h, y: 0, width: 1.02, height: 10, fill: CLOUD_FILL, 'fill-opacity': (cloud / 100) * 0.85 }, g);
      if (pop > 0) el('rect', { x: h + 0.15, y: 10 - (6 * pop) / 100, width: 0.7, height: (6 * pop) / 100, fill: '#2f6fde' }, g);
      const fog = Weather.fogAt(i);
      if (fog.pct >= FOG_MIN) el('rect', { x: h, y: 0, width: 1.02, height: 3, fill: FOG_FILL, 'fill-opacity': fog.pct / 100 }, g);
      const fogTxt = fog.pct >= FOG_MIN ? `, ${fog.pct}% chance of fog` : '';
      tip(g, `${t.toLocaleTimeString([], { hour: 'numeric' })}: ${Math.round(cloud)}% cloud, ${Math.round(pop)}% chance of rain${fogTxt}`);
    }
    box.hidden = !any;
    if (any) box.appendChild(svg);
  }

  /* -------------------- ray through the cloud layers -------------------- */
  function drawRay(data, i, body, bodyName, color) {
    const box = $('wxRay');
    const textBox = $('wxRayText');
    clearNode(box);
    clearNode(textBox);
    const line = (s, cls) => {
      const p = document.createElement('div');
      if (cls) p.className = cls;
      p.textContent = s;
      textBox.appendChild(p);
    };
    if (body.altDeg <= 0) {
      line(`The ${bodyName} is below the horizon at this time.`);
      return;
    }
    const alt = body.altDeg;
    const dTop = Weather.rayDistanceKm(alt, Y_MAX_M);
    const maxD = [5, 10, 20, 30, 50, 75, 100, 150].find(v => v >= dTop * 1.05) || 150;
    const W = 332, H = 186, L = 44, R = 10, T = 6, B = 30, pw = W - L - R, ph = H - T - B;
    const x = (km) => L + (pw * km) / maxD;
    const y = (m) => T + ph * (1 - Math.min(m, Y_MAX_M) / Y_MAX_M);
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'wx-svg', role: 'img',
      'aria-label': `Side view toward the ${bodyName} showing cloud layers along its ray` }, box);
    el('rect', { x: L, y: T, width: pw, height: ph, fill: '#e3eefa' }, svg);

    const N = 40;
    for (let b = 0; b < N; b++) {
      const d0 = (maxD * b) / N, dm = (maxD * (b + 0.5)) / N;
      data.heights[i].forEach((h, j) => {
        const bd = band(data.heights[i], j);
        if (!bd) return;
        const c = Weather.coverAt(i, j, body.bearing, dm);
        if (c == null || c < 3) return;
        el('rect', { x: x(d0), y: y(bd[1]), width: pw / N + 0.3, height: Math.max(0.5, y(bd[0]) - y(bd[1])),
          fill: CLOUD_FILL, 'fill-opacity': (c / 100) * 0.9 }, svg);
      });
    }
    const cross = Weather.rayCrossings(i, body.bearing, alt);
    const fog = cross.fog;
    if (fog.pct >= FOG_MIN) {
      // Fog at the pin, fading out with distance (we only know the pin). It is
      // drawn taller than its real depth so it shows at this scale.
      const fh = Math.max(13, y(0) - y(fog.depthM));
      for (let k = 0; k < 8; k++) {
        el('rect', { x: x((maxD * 0.3 * k) / 8), y: T + ph - fh, width: (pw * 0.3) / 8 + 0.3, height: fh,
          fill: FOG_FILL, 'fill-opacity': (fog.pct / 100) * 0.9 * (1 - k / 9) }, svg);
      }
      label(svg, L + 3, T + ph - fh - 3, 'fog?', 'start', 'wx-axis wx-bold');
    }
    // The ray (curves upward relative to the ground because the earth curves away).
    const pts = [];
    let end = null;
    for (let s = 0; s <= 80; s++) {
      const km = (maxD * s) / 80;
      const m = Weather.rayHeightM(alt, km);
      if (m >= Y_MAX_M) {
        const kmTop = Weather.rayDistanceKm(alt, Y_MAX_M);
        pts.push(`${x(kmTop).toFixed(1)},${y(Y_MAX_M).toFixed(1)}`);
        end = [x(kmTop), y(Y_MAX_M)];
        break;
      }
      pts.push(`${x(km).toFixed(1)},${y(m).toFixed(1)}`);
      end = [x(km), y(m)];
    }
    el('polyline', { points: pts.join(' '), fill: 'none', stroke: color, 'stroke-width': 2.5, 'stroke-linecap': 'round' }, svg);
    el('circle', { cx: end[0], cy: end[1], r: 6, fill: color, stroke: '#fff', 'stroke-width': 1.5 }, svg);

    for (const l of cross.layers) {
      if (l.km == null || l.km > maxD) continue;
      el('circle', { cx: x(l.km), cy: y(l.base), r: 3.5, fill: '#fff', stroke: '#b9770e', 'stroke-width': 1.5 }, svg);
    }
    for (const [m, s] of altTicks()) {
      el('line', { x1: L - 3, x2: L, y1: y(m), y2: y(m), stroke: '#8a8a94' }, svg);
      label(svg, L - 5, y(m) + 3, s, 'end');
    }
    for (const km of [0, maxD / 2, maxD]) {
      el('line', { x1: x(km), x2: x(km), y1: T + ph, y2: T + ph + 3, stroke: '#8a8a94' }, svg);
      label(svg, x(km), T + ph + 14, km === 0 ? 'Pin' : U.dist(km), km === maxD ? 'end' : km === 0 ? 'start' : 'middle');
    }
    label(svg, L + pw / 2, T + ph + 26, `Distance toward the ${bodyName} (heights not to scale)`, 'middle');
    el('rect', { x: L, y: T, width: pw, height: ph, fill: 'none', stroke: '#b9bec8' }, svg);

    line(`Looking ${body.bearing.toFixed(0)}° ${compass(body.bearing)}, ${bodyName} ${alt.toFixed(1)}° above the horizon.`);
    const hasFog = fog.pct >= FOG_MIN;
    if (hasFog) {
      line(`${fogWords(fog.pct)} at the pin (${fog.pct}%): ${fog.reasons.join(', ')}.`, 'wx-strong wx-fog');
      const ifForms = fog.pct >= 70 ? '' : 'If it forms, ';
      const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
      line(fog.blocks >= 0.8 ? cap(`${ifForms}it would hide the ${bodyName}.`)
        : fog.blocks >= 0.35 ? cap(`${ifForms}the ${bodyName} would be dim or hidden.`)
          : `The ${bodyName} is high enough that it would likely show through shallow fog.`, 'wx-item');
    }
    if (!cross.layers.length) {
      line('No cloud forecast along the line of sight.');
    } else {
      for (const l of cross.layers.slice(0, 5)) {
        line(`Crosses ${l.type} (${Math.round(l.cover)}%) at ${U.alt(l.base)}, ${U.dist(l.km)} away`, 'wx-item');
      }
    }
    if (cross.layers.length || hasFog) {
      line(`Rough chance the ${bodyName} is hidden: ${cross.hiddenPct}%`, 'wx-strong');
    }
    if (hasFog) {
      line(`Fog is judged from forecast visibility, humidity and wind at the pin, and assumed about ${U.alt(fog.depthM)} deep.`, 'hint');
    }
    if (cross.tooFar) line(`Higher levels are crossed more than ${U.dist(Weather.MAX_KM)} away and aren't counted.`, 'hint');
  }

  /* ---------------------------- conditions ------------------------------ */
  function drawConditions(data, i) {
    const table = $('wxTable');
    clearNode(table);
    const s = data.surface;
    const row = (k, v) => {
      if (v == null) return;
      const tr = document.createElement('tr');
      const a = document.createElement('td'); a.textContent = k;
      const b = document.createElement('td'); b.textContent = v;
      tr.append(a, b);
      table.appendChild(tr);
    };
    const code = s.weather_code[i];
    const vis = s.visibility[i];
    const cloud = s.cloud_cover[i];
    const fog = Weather.fogAt(i);
    // Codes 0-3 only describe cloudiness; describe it from the same cloud model
    // as the charts so the panel doesn't contradict itself.
    let cond = code != null ? (WMO[code] || `Code ${code}`) : null;
    if ((code == null || code <= 3) && cloud != null) {
      cond = cloud < 10 ? 'Clear' : cloud < 30 ? 'Mostly clear' : cloud < 60 ? 'Partly cloudy'
        : cloud < 90 ? 'Mostly cloudy' : 'Overcast';
    }
    row('Conditions', cond);
    row('Temperature', s.temperature_2m[i] != null ? U.temp(s.temperature_2m[i]) : null);
    row('Total cloud', s.cloud_cover[i] != null ? `${Math.round(s.cloud_cover[i])}%` : null);
    if (s.precipitation_probability[i] != null) {
      const amt = s.precipitation[i] ? `, ${U.precip(s.precipitation[i])}` : '';
      row('Rain/snow', `${Math.round(s.precipitation_probability[i])}% chance${amt}`);
    }
    row('Visibility', vis != null ? U.vis(vis) : null);
    const fogLevel = fog.pct >= 70 ? 'Likely' : fog.pct >= 45 ? 'Possible' : 'Slight chance';
    row('Fog', fog.pct >= FOG_MIN ? `${fogLevel} (${fog.pct}%)` : 'Unlikely');
    if (s.wind_speed_10m[i] != null) {
      const dir = s.wind_direction_10m[i] != null ? `from ${compass(s.wind_direction_10m[i])} ` : '';
      const gust = s.wind_gusts_10m[i] != null ? `, gusts ${U.speed(s.wind_gusts_10m[i])}` : '';
      row('Wind', `${dir}${U.speed(s.wind_speed_10m[i])}${gust}`);
    }
    if (data.air && data.air.aod[i] != null) {
      const pm = data.air.pm25[i] != null ? `, PM2.5 ${Math.round(data.air.pm25[i])} µg/m³` : '';
      row('Haze/smoke', `${hazeText(data.air.aod[i])} (AOD ${data.air.aod[i].toFixed(2)}${pm})`);
    }
  }

  /* ------------------------------ render -------------------------------- */
  function status(msg, retryPoint) {
    const box = $('wxStatus');
    clearNode(box);
    box.hidden = !msg;
    if (!msg) return;
    box.appendChild(document.createTextNode(msg));
    if (retryPoint) {
      const btn = document.createElement('button');
      btn.textContent = 'Retry';
      btn.className = 'wx-retry';
      btn.addEventListener('click', () => Weather.load(retryPoint, true));
      box.appendChild(btn);
    }
  }

  function render(ctx) {
    lastCtx = ctx;
    if (!ctx) { $('wxStrip').hidden = true; return; }
    const { when, point } = ctx;
    const st = Weather.state;
    $('wxBody').hidden = true;
    // While the pin is being dragged, the data still belongs to the old spot.
    const dp = st.data && st.data.point;
    if (dp && (Math.abs(dp.lat - point.lat) > 1e-4 || Math.abs(dp.lng - point.lng) > 1e-4) && st.status !== 'loading') {
      $('wxStrip').hidden = true;
      status('Drop the pin to update the forecast.');
      return;
    }
    drawStrip(when);

    if (!Weather.inWindow(when)) {
      status(`Weather is shown for ${Weather.windowText()}. Sun and moon work for any time.`);
      return;
    }
    if (st.status === 'error') { status(`Couldn't load the forecast (${st.error}). `, point); return; }
    if (!st.data) { status('Loading forecast…'); return; }
    const i = Weather.hourIndex(when);
    if (i < 0) { status('No forecast for this hour.'); return; }

    status(st.status === 'loading' ? 'Updating forecast…' : '');
    $('wxBody').hidden = false;
    const data = st.data;
    drawChart(data, when, point);

    const layers = Weather.layersAt(i);
    const fogNow = Weather.fogAt(i);
    const parts = layers.map(l => `${l.type} ${U.alt(l.base)}`);
    if (fogNow.pct >= FOG_MIN) parts.unshift(`${fogWords(fogNow.pct).toLowerCase()} at the ground`);
    $('wxLayers').textContent = parts.length ? `Over the pin: ${parts.join(' · ')}` : 'Over the pin: no cloud layers';

    const body = rayBody === 'moon' ? ctx.moon : ctx.sun;
    drawRay(data, i, body, rayBody, rayBody === 'moon' ? '#4c6ef5' : '#f39c12');
    drawConditions(data, i);
  }

  function setUnits(m) {
    metric = m;
    $('unitImperial').classList.toggle('on', !m);
    $('unitMetric').classList.toggle('on', m);
    render(lastCtx);
  }
  function setBody(b) {
    rayBody = b;
    $('raySun').classList.toggle('on', b === 'sun');
    $('rayMoon').classList.toggle('on', b === 'moon');
    render(lastCtx);
  }

  $('unitImperial').addEventListener('click', () => setUnits(false));
  $('unitMetric').addEventListener('click', () => setUnits(true));
  $('raySun').addEventListener('click', () => setBody('sun'));
  $('rayMoon').addEventListener('click', () => setBody('moon'));

  return {
    render,
    onPick(fn) { onPick = fn; },
  };
})();
