# Sun & Moon Map

A web page that shows the direction of the sun and moon from any point on a map, for any
date and time, plus sunrise/sunset, moonrise/moonset, the sun's path, moon phase, and
golden/blue hour.

## Privacy by design
- All astronomy runs in the visitor's browser. The server never receives the chosen
  location, date or time.
- The server stores nothing: no database, cookies, sessions, local storage or uploads.
- Outside services the browser talks to directly: OpenStreetMap (street tiles), Esri
  (satellite tiles) and OpenStreetMap Nominatim (place search, only when you search).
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
- `static/vendor/` – Leaflet 1.9.4 and SunCalc 1.9.0, bundled so no third-party script
  CDN is involved (BSD-2 licenses included)
- `tests/` – checks for debug mode, path traversal, methods, headers, error pages

## Security rules for future changes
- Never turn on Flask debug mode or run `flask --debug` on the server.
- Don't add `'unsafe-inline'` or `'unsafe-eval'` to the Content-Security-Policy; no inline
  `<script>` or `style="..."` in HTML.
- Insert outside text into the page with `textContent`, never `innerHTML`.
- Keep `requirements.txt` pinned; merge Dependabot updates after `pytest` passes.
