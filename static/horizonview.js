'use strict';

/* ---------------------------------------------------------------------------
 * Terrain horizon display: rows in the Sun and Moon tables and a panorama of
 * the local horizon with today's sun and moon paths. Text via textContent.
 * ------------------------------------------------------------------------- */

const HorizonView = (() => {
  const NS = 'http://www.w3.org/2000/svg';
  const SUN = '#f39c12', MOON = '#4c6ef5', TERRAIN = '#8a6d4b';
  let metricUnits = false;
  let lastCtx = null;

  const $ = (id) => document.getElementById(id);
  const fmtT = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  function el(tag, attrs, parent) {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, String(v));
    if (parent) parent.appendChild(e);
    return e;
  }
  function text(parent, x, y, s, anchor = 'middle') {
    const t = el('text', { x, y, 'text-anchor': anchor, class: 'wx-axis' }, parent);
    t.textContent = s;
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  function distText(m) {
    if (metricUnits) return m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
    const mi = m / 1609.34;
    return mi < 0.2 ? `${Math.round(m * 3.28084 / 10) * 10} ft` : `${mi.toFixed(mi < 10 ? 1 : 0)} mi`;
  }

  function spansText(res, name) {
    if (!res) return '—';
    const { spans, upAtAll } = res;
    if (!spans.length) return upAtAll ? 'None: hidden by terrain all day' : `The ${name} doesn't rise`;
    const dayMs = 86400e3 - 60e3;
    if (spans.length === 1 && spans[0][1] - spans[0][0] >= dayMs) return 'All day';
    // Spans run from/to the day's edges when the body is already up at midnight.
    const day0 = new Date(spans[0][0]); day0.setHours(0, 0, 0, 0);
    const edge = (d, isEnd) => ((isEnd ? d.getTime() !== day0.getTime() && d.getHours() === 0 && d.getMinutes() === 0
      : d.getTime() === day0.getTime()) ? 'midnight' : fmtT(d));
    return spans.map(([a, b]) => `${edge(a, false)} – ${edge(b, true)}`).join(', ');
  }

  // Row text for the terrain horizon toward a body.
  function horizonText(s, name) {
    const st = Horizon.state;
    if (st.status === 'loading') return 'Calculating…';
    if (st.status === 'error') return 'Unavailable';
    if (!st.data || s.horizon == null) return '—';
    const d = Horizon.distanceAt(s.bearing);
    const where = s.horizon > 0.3 && d ? `, ridge ${distText(d)} away` : '';
    return `${s.horizon.toFixed(1)}° toward the ${name}${where}`;
  }

  /* --------------------------- panorama chart --------------------------- */
  function drawChart(ctx) {
    const box = $('hzChart');
    clear(box);
    const { when, point } = ctx;
    const d = Horizon.state.data;
    const W = 332, H = 150, L = 30, R = 6, T = 6, B = 22, pw = W - L - R, ph = H - T - B;
    // Path of a body through the selected day, every 5 minutes.
    const day0 = new Date(when.getFullYear(), when.getMonth(), when.getDate()).getTime();
    const path = (at) => {
      const pts = [];
      for (let m = 0; m <= 1440; m += 5) {
        const t = new Date(day0 + m * 60e3);
        const s = at(t, point.lat, point.lng);
        pts.push({ t, m, az: s.bearing, alt: s.alt, vis: s.visible });
      }
      return pts;
    };
    const sunPts = path(Horizon.sunAt);
    const moonPts = path(Horizon.moonAt);
    let maxT = -90;
    for (const a of d.ang) if (a > maxT) maxT = a;
    const sunMax = Math.max(...sunPts.map(p => p.alt));
    const yMin = -2;
    const yMax = Math.min(90, Math.max(10, maxT + 5, sunMax + 3));
    const x = (az) => L + (pw * az) / 360;
    const y = (a) => T + ph * (1 - (Math.max(yMin, Math.min(yMax, a)) - yMin) / (yMax - yMin));

    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'wx-svg', role: 'img',
      'aria-label': 'Local horizon seen from the pin, with the sun and moon paths for the day' }, box);
    el('rect', { x: L, y: T, width: pw, height: ph, fill: '#eef5fd' }, svg);
    // Level line (0°).
    el('line', { x1: L, x2: L + pw, y1: y(0), y2: y(0), stroke: '#b9bec8', 'stroke-dasharray': '3 3' }, svg);

    // Terrain silhouette.
    let dPath = `M ${x(0)} ${y(yMin)}`;
    for (let az = 0; az <= 360; az += 1) dPath += ` L ${x(az).toFixed(1)} ${y(Horizon.angleAt(az % 360)).toFixed(1)}`;
    dPath += ` L ${x(360)} ${y(yMin)} Z`;
    el('path', { d: dPath, fill: TERRAIN, 'fill-opacity': 0.55, stroke: TERRAIN, 'stroke-width': 1 }, svg);

    // A body's path: solid while visible, faint dashed while behind terrain;
    // breaks where it wraps around north or drops out of the chart.
    const drawPath = (pts, color, width) => {
      let seg = [], vis = null;
      const flush = () => {
        if (seg.length > 1) {
          el('polyline', { points: seg.map(p => `${x(p.az).toFixed(1)},${y(p.alt).toFixed(1)}`).join(' '),
            fill: 'none', stroke: color, 'stroke-width': vis ? width : width * 0.7,
            'stroke-opacity': vis ? 0.95 : 0.45, 'stroke-dasharray': vis ? null : '3 3' }, svg);
        }
        seg = [];
      };
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i], prev = pts[i - 1];
        if (p.alt < yMin) { flush(); vis = null; continue; }            // out of the chart
        if (prev && Math.abs(p.az - prev.az) > 180) {
          flush();                                                       // wraps past north
        } else if (vis !== null && p.vis !== vis) {
          const last = seg[seg.length - 1];                              // style changes: keep
          flush();                                                       // the line joined up
          if (last) seg.push(last);
        }
        seg.push(p);
        vis = p.vis;
      }
      flush();
      // Hour marks.
      for (const p of pts) {
        if (p.m % 60 || p.alt < yMin) continue;
        const c = el('circle', { cx: x(p.az), cy: y(p.alt), r: 1.8, fill: '#fff', stroke: color, 'stroke-width': 1 }, svg);
        el('title', {}, c).textContent = fmtT(p.t);
      }
    };
    drawPath(moonPts, MOON, 1.5);
    drawPath(sunPts, SUN, 2.2);

    // Bodies at the selected time.
    const dot = (s, color, label) => {
      if (s.alt < yMin || s.alt > yMax) return;
      const c = el('circle', { cx: x(s.bearing), cy: y(s.alt), r: 5, fill: color, stroke: '#fff', 'stroke-width': 1.5,
        'fill-opacity': s.visible ? 1 : 0.45 }, svg);
      el('title', {}, c).textContent = `${label} ${s.alt.toFixed(1)}°${s.visible ? '' : ' (behind terrain)'}`;
    };
    dot(Horizon.moonAt(when, point.lat, point.lng), MOON, 'Moon');
    dot(Horizon.sunAt(when, point.lat, point.lng), SUN, 'Sun');

    // Axes.
    for (const [az, s] of [[0, 'N'], [45, 'NE'], [90, 'E'], [135, 'SE'], [180, 'S'], [225, 'SW'], [270, 'W'], [315, 'NW'], [360, 'N']]) {
      el('line', { x1: x(az), x2: x(az), y1: T + ph, y2: T + ph + 3, stroke: '#8a8a94' }, svg);
      text(svg, x(az), T + ph + 13, s);
    }
    const tickStep = yMax - yMin > 40 ? 20 : yMax - yMin > 20 ? 10 : 5;
    for (let a = 0; a <= yMax; a += tickStep) {
      el('line', { x1: L - 3, x2: L, y1: y(a), y2: y(a), stroke: '#8a8a94' }, svg);
      text(svg, L - 5, y(a) + 3, `${a}°`, 'end');
    }
    el('rect', { x: L, y: T, width: pw, height: ph, fill: 'none', stroke: '#b9bec8' }, svg);
  }

  /* ------------------------------- render ------------------------------- */
  function setRows(ids, value) { for (const id of ids) $(id).textContent = value; }

  function render(ctx) {
    lastCtx = ctx;
    const status = $('hzStatus');
    const body = $('hzBody');
    if (!ctx) return;
    const { when, point } = ctx;
    const st = Horizon.state;
    const matches = st.key === `${point.lat.toFixed(4)},${point.lng.toFixed(4)}`;
    status.hidden = false;
    body.hidden = true;
    clear(status);

    if (!matches) {
      status.textContent = 'Drop the pin to work out its horizon.';
      setRows(['sunHz', 'sunTerrain', 'moonHz', 'moonTerrain'], '—');
      return;
    }
    if (st.status === 'loading') {
      status.textContent = 'Working out the horizon from elevation data…';
      setRows(['sunHz', 'sunTerrain', 'moonHz', 'moonTerrain'], 'Calculating…');
      return;
    }
    if (st.status === 'error' || !st.data) {
      status.textContent = `Couldn't work out the horizon (${st.error || 'no data'}). `;
      const btn = document.createElement('button');
      btn.className = 'wx-retry';
      btn.type = 'button';
      btn.textContent = 'Retry';
      btn.addEventListener('click', () => Horizon.load(point, true));
      status.appendChild(btn);
      setRows(['sunHz', 'sunTerrain', 'moonHz', 'moonTerrain'], 'Unavailable');
      return;
    }

    const sun = Horizon.sunAt(when, point.lat, point.lng);
    const moon = Horizon.moonAt(when, point.lat, point.lng);
    $('sunHz').textContent = horizonText(sun, 'sun');
    $('moonHz').textContent = horizonText(moon, 'moon');
    $('sunTerrain').textContent = spansText(Horizon.daySpans('sun', when, point.lat, point.lng), 'sun');
    $('moonTerrain').textContent = spansText(Horizon.daySpans('moon', when, point.lat, point.lng), 'moon');

    status.hidden = !st.data.incomplete;
    if (st.data.incomplete) status.textContent = 'Some elevation data didn’t load; distant hills may be missing.';
    body.hidden = false;
    drawChart(ctx);
  }

  // Used by app.js: is the body above the flat horizon but hidden by terrain?
  function behindTerrain(which, when, point) {
    const st = Horizon.state;
    if (!st.data || st.key !== `${point.lat.toFixed(4)},${point.lng.toFixed(4)}`) return false;
    const s = which === 'moon' ? Horizon.moonAt(when, point.lat, point.lng) : Horizon.sunAt(when, point.lat, point.lng);
    return s.aboveFlat && !s.visible;
  }

  $('unitImperial').addEventListener('click', () => { metricUnits = false; if (lastCtx) render(lastCtx); });
  $('unitMetric').addEventListener('click', () => { metricUnits = true; if (lastCtx) render(lastCtx); });

  return { render, behindTerrain };
})();
