# Sun & Moon Map

A web page that shows the direction of the sun and moon from any point on a map, for any
date and time, plus sunrise/sunset, moonrise/moonset, the sun's path, moon phase, and
golden/blue hour.

For the next 48 hours it also shows a weather forecast: cloud cover by altitude, a
side view of the sun's (or moon's) ray passing through the cloud layers toward the
horizon, an hour-by-hour strip above the time slider, and conditions (rain, visibility,
fog, wind, temperature, haze/smoke).

An optional radar layer (lower 48 US states) follows the time slider: observed radar for
past times (back to 2011) and forecast radar from the HRRR model up to about 16-18 hours
ahead. An elevation contour layer (worldwide) works over both the street and satellite maps.
A photo layer shows geotagged, freely licensed Wikimedia Commons photos when zoomed in to
about 3 miles across, with credit, license and a link to each original.

## Privacy by design
- All astronomy runs in the visitor's browser. The server never receives the chosen
  location, date or time.
- "Use my location" asks the browser for permission; the position is used only like a
  dropped pin and is never sent to this site's server.
- The server stores nothing: no database, cookies, sessions, local storage or uploads.
- Outside services the browser talks to directly: OpenStreetMap (street tiles), Esri
  (satellite tiles), OpenStreetMap Nominatim (place search, only when you search) and
  Open-Meteo (weather, when you drop a pin: the pin and 32 points up to 100 km around it),
  and the Iowa Environmental Mesonet (radar images for the map area, only when the radar
  layer is on) and AWS Terrain Tiles (elevation images for the map area, only when the
  contour layer is on), and Wikimedia Commons (the visible map area and photo thumbnails,
  only when the photo layer is on and zoomed in).
- The web server keeps its normal access logs (visitor IP, page requested).

## Run locally
```
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements-dev.txt
.venv\Scripts\python app.py          # http://127.0.0.1:5000
.venv\Scripts\python -m pytest       # security tests
```

## Deploy
See [DEPLOY.md](DEPLOY.md) (Reclaim Cloud, auto-deploy from GitHub).

## Files
- `app.py` – Flask app: serves `static/` with strict security headers
- `wsgi.py` – entry point for Apache/mod_wsgi on the server
- `static/` – the page (`index.html`, `app.js`, `style.css`)
- `static/weather.js` – fetches and interprets Open-Meteo data (clouds from the ECMWF
  model, surface weather from the best local model, haze from the air-quality API)
- `static/weatherview.js` – draws the cloud chart, hour strip, ray view and conditions
- `static/radar.js` – radar map layer: observed NEXRAD and HRRR forecast radar from the
  Iowa Environmental Mesonet, matched to the selected time
- `static/contours.js` – elevation contours traced in the browser from AWS Terrain Tiles
- `static/photos.js` – geotagged Wikimedia Commons photos with credit and license popups
- `static/vendor/` – Leaflet 1.9.4 and SunCalc 1.9.0, bundled so no third-party script
  CDN is involved (BSD-2 licenses included)
- `tests/` – checks for debug mode, path traversal, methods, headers, error pages

## Security rules for future changes
- Never turn on Flask debug mode or run `flask --debug` on the server.
- Don't add `'unsafe-inline'` or `'unsafe-eval'` to the Content-Security-Policy; no inline
  `<script>` or `style="..."` in HTML.
- Insert outside text into the page with `textContent`, never `innerHTML`.
- Keep `requirements.txt` pinned; merge Dependabot updates after `pytest` passes.
