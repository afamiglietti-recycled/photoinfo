"""Security and basic behaviour tests. Run with:  python -m pytest"""

import pytest

from app import CSP, app


@pytest.fixture
def client():
    return app.test_client()


def test_debug_is_off():
    assert app.debug is False
    assert app.config["DEBUG"] is False


def test_index_served_with_security_headers(client):
    r = client.get("/")
    assert r.status_code == 200
    assert b"Sun &amp; Moon Map" in r.data
    assert r.headers["Content-Security-Policy"] == CSP
    assert "script-src 'self'" in CSP and "unsafe" not in CSP
    assert r.headers["X-Content-Type-Options"] == "nosniff"
    assert r.headers["X-Frame-Options"] == "DENY"
    assert "Set-Cookie" not in r.headers


def test_csp_allows_only_expected_outside_hosts():
    connect = next(p for p in CSP.split("; ") if p.startswith("connect-src"))
    assert set(connect.split()[1:]) == {
        "https://nominatim.openstreetmap.org",
        "https://api.open-meteo.com",
        "https://air-quality-api.open-meteo.com",
        "https://mesonet.agron.iastate.edu",
        "https://commons.wikimedia.org",
    }


def test_csp_images_only_from_expected_hosts():
    img = next(p for p in CSP.split("; ") if p.startswith("img-src"))
    assert set(img.split()[1:]) == {
        "'self'", "data:",
        "https://tile.openstreetmap.org",
        "https://server.arcgisonline.com",
        "https://mesonet.agron.iastate.edu",
        "https://elevation-tiles-prod.s3.amazonaws.com",
        "https://thumb.wikimedia.org",
        "https://upload.wikimedia.org",
    }


def test_permissions_policy_allows_only_own_geolocation(client):
    policy = client.get("/").headers["Permissions-Policy"]
    assert "geolocation=(self)" in policy
    for feature in ("camera", "microphone", "payment", "usb"):
        assert f"{feature}=()" in policy


@pytest.mark.parametrize("path", [
    "/static/app.js",
    "/static/weather.js",
    "/static/weatherview.js",
    "/static/radar.js",
    "/static/elevation.js",
    "/static/contours.js",
    "/static/horizon.js",
    "/static/horizonview.js",
    "/static/photos.js",
    "/static/style.css",
    "/static/vendor/leaflet/leaflet.js",
    "/static/vendor/leaflet/leaflet.css",
    "/static/vendor/leaflet/images/marker-icon.png",
    "/static/vendor/suncalc/suncalc.js",
])
def test_static_files(client, path):
    r = client.get(path)
    assert r.status_code == 200
    assert "Content-Security-Policy" in r.headers


@pytest.mark.parametrize("path", [
    "/app.py",
    "/wsgi.py",
    "/requirements.txt",
    "/static/../app.py",
    "/static/..%2fapp.py",
    "/static/%2e%2e/app.py",
    "/static/..%5capp.py",
    "/static/vendor/../../app.py",
    "/static//etc/passwd",
    "/static/C:/Windows/win.ini",
    "/.git/config",
    "/.env",
    "/console",  # Werkzeug debugger console must not exist
])
def test_no_access_outside_static(client, path):
    r = client.get(path, follow_redirects=True)  # "//" is first redirected to "/"
    assert r.status_code == 404
    assert b"import" not in r.data and b"Flask" not in r.data


@pytest.mark.parametrize("method", ["post", "put", "delete", "patch"])
def test_only_get_allowed(client, method):
    assert getattr(client, method)("/", data="x").status_code == 405
    assert getattr(client, method)("/static/app.js", data="x").status_code == 405


# Registered at import time: Flask refuses new routes after the first request.
@app.get("/__boom_test")
def _boom():
    raise RuntimeError("secret detail")


def test_errors_reveal_nothing(client):
    r = client.get("/__boom_test")
    assert r.status_code == 500
    assert b"secret detail" not in r.data
    assert b"Traceback" not in r.data
