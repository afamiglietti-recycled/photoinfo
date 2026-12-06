"""Sun & Moon Map - web app.

The server only hands out the files in ./static. All astronomy runs in the
visitor's browser, so the server never receives the chosen location, date or
time, and it stores nothing: no database, no cookies, no sessions, no uploads.

Security notes:
- Never enable Flask debug mode on the server. Its error page gives anyone a
  Python console. DEBUG is forced off below, and app.run() is only for local use.
- Files are served with send_from_directory, which rejects paths that escape
  ./static (e.g. "../app.py").
- Only GET/HEAD/OPTIONS are routed; anything else gets 405.
- A strict Content-Security-Policy only lets the page run scripts from this site,
  and only lets it contact the map-tile and place-search services it uses.
"""

from pathlib import Path

from flask import Flask, send_from_directory

STATIC_DIR = Path(__file__).resolve().parent / "static"

app = Flask(__name__, static_folder=str(STATIC_DIR), static_url_path="/static")
app.config.update(
    DEBUG=False,
    TESTING=False,
    PROPAGATE_EXCEPTIONS=False,
    MAX_CONTENT_LENGTH=1024,  # the app accepts no uploads or form posts
)

CSP = "; ".join([
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: https://tile.openstreetmap.org https://server.arcgisonline.com"
    " https://mesonet.agron.iastate.edu https://elevation-tiles-prod.s3.amazonaws.com"
    " https://thumb.wikimedia.org https://upload.wikimedia.org",
    "connect-src https://nominatim.openstreetmap.org https://api.open-meteo.com"
    " https://air-quality-api.open-meteo.com https://mesonet.agron.iastate.edu"
    " https://commons.wikimedia.org",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
])

SECURITY_HEADERS = {
    "Content-Security-Policy": CSP,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    # OpenStreetMap's tile policy asks for a Referer; send only the site origin.
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "geolocation=(self), camera=(), microphone=(), payment=(), usb=()",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    # Browsers ignore this over plain HTTP, so it is safe to always send.
    "Strict-Transport-Security": "max-age=31536000",
}


@app.after_request
def add_security_headers(response):
    for name, value in SECURITY_HEADERS.items():
        response.headers[name] = value
    return response


@app.get("/")
def index():
    return send_from_directory(STATIC_DIR, "index.html", max_age=0)


@app.errorhandler(404)
def not_found(_err):
    return "Not found", 404, {"Content-Type": "text/plain; charset=utf-8"}


@app.errorhandler(405)
def method_not_allowed(_err):
    return "Method not allowed", 405, {"Content-Type": "text/plain; charset=utf-8"}


@app.errorhandler(500)
def server_error(_err):
    return "Server error", 500, {"Content-Type": "text/plain; charset=utf-8"}


if __name__ == "__main__":
    # Local testing only: http://127.0.0.1:5000  (the server uses wsgi.py instead)
    app.run(host="127.0.0.1", port=5000, debug=False)
