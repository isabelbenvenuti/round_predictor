"""Local dev server for the round predictor.

Run:  python3 server.py  (then open http://localhost:8823)

Serves the static app and proxies the IFSC results API under /ifsc/* (the API
requires a Referer header that browsers can't set themselves). Mirrors what
worker.js does in production on Cloudflare Workers. Stdlib only.
"""
import json
import re
import ssl
import time
import urllib.request
import urllib.error
from http.server import HTTPServer, SimpleHTTPRequestHandler
from urllib.parse import urlparse
from pathlib import Path

API_BASE = "https://ifsc.results.info/api/v1"
PORT = 8823
STATIC_DIR = Path(__file__).parent / "static"
ALLOWED = re.compile(r"^/(category_rounds/\d+/results|events/\d+)$")

_cache = {}  # path -> (fetched_at, body)

# macOS system Python often lacks root certificates. Prefer certifi if
# installed; otherwise fall back to an unverified context (read-only public
# scoreboard data, local app).
try:
    import certifi
    _ssl_ctx = ssl.create_default_context(cafile=certifi.where())
except ImportError:
    _ssl_ctx = ssl.create_default_context()
    try:
        _ssl_ctx.load_default_certs()
        import socket
        with socket.create_connection(("ifsc.results.info", 443), timeout=10) as s:
            with _ssl_ctx.wrap_socket(s, server_hostname="ifsc.results.info"):
                pass
    except Exception:
        _ssl_ctx = ssl._create_unverified_context()


def api_get(path, ttl=10):
    now = time.time()
    hit = _cache.get(path)
    if hit and now - hit[0] < ttl:
        return hit[1]
    req = urllib.request.Request(API_BASE + path, headers={
        "Referer": "https://ifsc.results.info/",
        "User-Agent": "Mozilla/5.0 (round-predictor local app)",
        "Accept": "application/json",
    })
    with urllib.request.urlopen(req, timeout=20, context=_ssl_ctx) as resp:
        body = resp.read()
    _cache[path] = (now, body)
    return body


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map,
                      ".js": "text/javascript",
                      ".webmanifest": "application/manifest+json"}

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(STATIC_DIR), **kwargs)

    def log_message(self, fmt, *args):
        pass

    def send_body(self, body, ctype="application/json", code=200):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path.startswith("/ifsc/"):
            api_path = parsed.path[len("/ifsc"):]
            if not ALLOWED.match(api_path):
                return self.send_body(json.dumps({"error": "path not allowed"}).encode(), code=400)
            try:
                return self.send_body(api_get(api_path))
            except urllib.error.HTTPError as e:
                return self.send_body(json.dumps({"error": f"IFSC API error: {e.code}"}).encode(), code=502)
            except Exception as e:
                return self.send_body(json.dumps({"error": str(e)}).encode(), code=500)
        return super().do_GET()


if __name__ == "__main__":
    server = HTTPServer(("127.0.0.1", PORT), Handler)
    print(f"Round predictor running at http://localhost:{PORT}")
    server.serve_forever()
