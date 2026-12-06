'use strict';

/* ---------------------------------------------------------------------------
 * Photo layer: geotagged, freely licensed photos from Wikimedia Commons.
 *
 * When the layer is on and the map shows about 5 km (3 mi) across or less,
 * the browser asks Commons for up to 50 photos inside the visible area and
 * shows them as clickable points. Each popup credits the photographer, names
 * the license and links to the original file page.
 *
 * The map area goes straight to Wikimedia; this site's server never sees it.
 * Text from Commons is inserted with textContent only.
 * ------------------------------------------------------------------------- */

const PHOTOS_CONFIG = {
  api: 'https://commons.wikimedia.org/w/api.php',
  // Wikimedia asks browser apps to identify themselves with this header.
  userAgent: 'SunMoonMap/1.0 (photo layer)',
};

const Photos = (() => {
  const MAX_WIDTH_M = 5000;              // only search when zoomed in this far
  const LIMIT = 50;                      // per search (the API's limit for thumbnails)
  const DEBOUNCE_MS = 600;
  const THUMB_W = 320;
  const IMG_HOSTS = ['thumb.wikimedia.org', 'upload.wikimedia.org'];
  const ATTR = 'Photos: <a href="https://commons.wikimedia.org/" target="_blank" rel="noopener noreferrer">'
    + 'Wikimedia Commons</a>';

  const group = L.layerGroup();
  let map = null;
  let note = null;
  let on = false;
  let timer = null;
  let controller = null;
  let lastKey = null;
  const cache = new Map();               // bbox key -> photos (this page visit only)


  function setNote(text) {
    if (!note) return;
    note.textContent = text;
    note.hidden = !text;
  }

  // Plain text from a Commons metadata value (which may contain HTML).
  function plain(html) {
    if (typeof html !== 'string' || !html) return '';
    const doc = new DOMParser().parseFromString(html, 'text/html');
    return (doc.body.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function safeUrl(u, hosts) {
    try {
      const url = new URL(u, 'https://commons.wikimedia.org');
      if (url.protocol !== 'https:') return null;
      if (hosts && !hosts.includes(url.hostname)) return null;
      return url.href;
    } catch (e) {
      return null;
    }
  }

  function parse(json) {
    const pages = json && json.query && Array.isArray(json.query.pages) ? json.query.pages : [];
    const out = [];
    for (const p of pages) {
      const c = Array.isArray(p.coordinates) && p.coordinates[0];
      const ii = Array.isArray(p.imageinfo) && p.imageinfo[0];
      if (!c || !ii) continue;
      const lat = Number(c.lat), lng = Number(c.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
      if (typeof ii.mime !== 'string' || !ii.mime.startsWith('image/')) continue;
      const thumb = safeUrl(ii.thumburl, IMG_HOSTS);
      const page = safeUrl(ii.descriptionurl, ['commons.wikimedia.org']);
      if (!thumb || !page) continue;
      const m = ii.extmetadata || {};
      const val = (k) => (m[k] && typeof m[k].value === 'string' ? m[k].value : '');
      const title = plain(val('ObjectName'))
        || String(p.title || '').replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, '');
      out.push({
        lat, lng, thumb, page, title: title.slice(0, 200),
        artist: plain(val('Artist')).slice(0, 120) || 'Unknown',
        license: plain(val('LicenseShortName')).slice(0, 60) || 'See file page',
        licenseUrl: safeUrl(val('LicenseUrl')),
        date: plain(val('DateTimeOriginal')).slice(0, 10),
      });
    }
    return out;
  }

  async function search(b, signal) {
    const params = new URLSearchParams({
      action: 'query', format: 'json', formatversion: '2', origin: '*',
      generator: 'geosearch',
      ggsbbox: [b.getNorth(), b.getWest(), b.getSouth(), b.getEast()].map(v => v.toFixed(5)).join('|'),
      ggsnamespace: '6', ggslimit: String(LIMIT),
      prop: 'coordinates|imageinfo', colimit: 'max',
      iiprop: 'url|extmetadata|mime', iiurlwidth: String(THUMB_W),
      iiextmetadatafilter: 'Artist|LicenseShortName|LicenseUrl|ObjectName|DateTimeOriginal',
    });
    const resp = await fetch(`${PHOTOS_CONFIG.api}?${params}`, {
      signal, credentials: 'omit',
      headers: { Accept: 'application/json', 'Api-User-Agent': PHOTOS_CONFIG.userAgent },
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return parse(await resp.json());
  }

  /* ------------------------------- popup -------------------------------- */
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function link(href, text) {
    const a = el('a', null, text);
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    return a;
  }

  // Popup for one spot; several photos taken at the same spot get prev/next.
  function popupFor(photos) {
    const box = el('div', 'photo-popup');
    let k = 0;
    const render = () => {
      while (box.firstChild) box.removeChild(box.firstChild);
      const p = photos[k];
      const imgLink = link(p.page, '');
      const img = el('img', 'photo-thumb');
      img.src = p.thumb;
      img.alt = p.title;
      img.loading = 'lazy';
      imgLink.appendChild(img);
      box.appendChild(imgLink);
      box.appendChild(el('div', 'photo-title', p.title));
      const credit = el('div', 'photo-credit');
      credit.append(`© ${p.artist} · `);
      credit.appendChild(p.licenseUrl ? link(p.licenseUrl, p.license) : el('span', null, p.license));
      if (p.date) credit.append(` · ${p.date}`);
      box.appendChild(credit);
      const foot = el('div', 'photo-foot');
      foot.appendChild(link(p.page, 'View original on Wikimedia Commons'));
      if (photos.length > 1) {
        const nav = el('span', 'photo-nav');
        const prev = el('button', null, '◀');
        const next = el('button', null, '▶');
        prev.type = next.type = 'button';
        // Stop the click here: render() detaches the button, and Leaflet would
        // then treat the click as a map click (closing the popup, dropping a pin).
        prev.addEventListener('click', (e) => { L.DomEvent.stop(e); k = (k + photos.length - 1) % photos.length; render(); });
        next.addEventListener('click', (e) => { L.DomEvent.stop(e); k = (k + 1) % photos.length; render(); });
        nav.append(prev, ` ${k + 1} of ${photos.length} `, next);
        foot.appendChild(nav);
      }
      box.appendChild(foot);
    };
    render();
    L.DomEvent.disableClickPropagation(box);
    return box;
  }

  function draw(photos) {
    group.clearLayers();
    const spots = new Map();             // photos at the same spot share one point
    for (const p of photos) {
      const key = `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`;
      if (!spots.has(key)) spots.set(key, []);
      spots.get(key).push(p);
    }
    for (const list of spots.values()) {
      const m = L.circleMarker([list[0].lat, list[0].lng], {
        radius: list.length > 1 ? 7 : 6, color: '#fff', weight: 2,
        fillColor: '#c2255c', fillOpacity: 0.9, bubblingMouseEvents: false,
      });
      m.bindTooltip(list.length > 1 ? `${list.length} photos` : list[0].title, { direction: 'top' });
      m.bindPopup(() => popupFor(list), { maxWidth: 340, minWidth: 240 });
      group.addLayer(m);
    }
  }

  /* ------------------------------- loading ------------------------------- */
  function viewWidthM() {
    const b = map.getBounds(), c = b.getCenter();
    return map.distance([c.lat, b.getWest()], [c.lat, b.getEast()]);
  }

  async function refresh() {
    if (!on) return;
    if (viewWidthM() > MAX_WIDTH_M) {
      if (controller) controller.abort();
      group.clearLayers();
      lastKey = null;
      setNote('Zoom in to about 3 miles (5 km) across to see photos.');
      return;
    }
    const b = map.getBounds();
    const key = [b.getNorth(), b.getWest(), b.getSouth(), b.getEast()].map(v => v.toFixed(4)).join(',');
    if (key === lastKey) return;
    lastKey = key;
    if (cache.has(key)) { show(cache.get(key)); return; }
    if (controller) controller.abort();
    controller = new AbortController();
    const mine = controller;
    setNote('Loading photos…');
    try {
      const photos = await search(b, mine.signal);
      if (mine !== controller) return;
      cache.set(key, photos);
      if (cache.size > 30) cache.delete(cache.keys().next().value);
      show(photos);
    } catch (err) {
      if (mine !== controller || err.name === 'AbortError') return;
      lastKey = null;
      setNote('Couldn’t load photos. Move the map to try again.');
    }
  }

  function show(photos) {
    draw(photos);
    setNote(photos.length
      ? `${photos.length}${photos.length >= LIMIT ? '+' : ''} photos here · Wikimedia Commons`
      : 'No geotagged Commons photos in this area.');
  }

  function init(theMap) {
    map = theMap;
    const Note = L.Control.extend({
      onAdd() {
        const div = L.DomUtil.create('div', 'radar-status');
        div.hidden = true;
        L.DomEvent.disableClickPropagation(div);
        note = div;
        return div;
      },
    });
    new Note({ position: 'topleft' }).addTo(map);
    map.on('overlayadd', (e) => {
      if (e.layer !== group) return;
      on = true;
      map.attributionControl.addAttribution(ATTR);
      lastKey = null;
      refresh();
    });
    map.on('overlayremove', (e) => {
      if (e.layer !== group) return;
      on = false;
      clearTimeout(timer);
      if (controller) controller.abort();
      group.clearLayers();
      map.attributionControl.removeAttribution(ATTR);
      setNote('');
    });
    map.on('moveend', () => {
      if (!on) return;
      clearTimeout(timer);
      timer = setTimeout(refresh, DEBOUNCE_MS);
    });
  }

  return { layer: group, init };
})();
