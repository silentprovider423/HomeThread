#!/usr/bin/env python3
"""Entwicklungs-Server für die Web-App: liefert web/ aus und reicht /api und /auth an einen HomeThread-Server weiter.
   python3 tools/web-dev.py [--port 8765] [--server https://dein-server]"""
import argparse, base64, hashlib, hmac, http.server, json, os, struct, time, urllib.request, urllib.error

ap = argparse.ArgumentParser()
ap.add_argument("--port", type=int, default=8765)
ap.add_argument("--server", default=os.environ.get("THREAD_SERVER", "http://127.0.0.1:8080"))
a = ap.parse_args()
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "web")
HOP = {"connection", "keep-alive", "transfer-encoding", "te", "trailer", "upgrade", "host", "content-length"}

class H(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *x, **k): super().__init__(*x, directory=ROOT, **k)
    def log_message(self, f, *x): pass
    def end_headers(self):
        if not self.path.startswith(("/api/", "/auth/")):
            self.send_header("Cache-Control", "no-store")
            if self.path != "/__devlogin":
                # dieselbe Regel wie auf dem Server (server/Caddyfile), damit Verstöße schon hier auffallen
                self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; "
                                 "media-src 'self' blob:; connect-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        super().end_headers()
    def proxy(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n) if n else None
        req = urllib.request.Request(a.server + self.path, data=body, method=self.command,
                                     headers={k: v for k, v in self.headers.items() if k.lower() not in HOP})
        try:
            r = urllib.request.urlopen(req, timeout=120)
        except urllib.error.HTTPError as e:
            r = e
        data = r.read()
        self.send_response(r.status if hasattr(r, "status") else r.code)
        for k, v in r.headers.items():
            if k.lower() not in HOP: self.send_header(k, v)
        self.send_header("Content-Length", str(len(data)))
        super(http.server.SimpleHTTPRequestHandler, self).end_headers()
        self.wfile.write(data)
    def dev_login(self):
        """Nur zum Testen: meldet das Testkonto (.test-account) an, ohne dass Passwort/Code im Browser getippt werden."""
        env = dict(l.strip().split("=", 1) for l in open(os.path.join(ROOT, "..", ".test-account")) if "=" in l)
        key = base64.b32decode(env["THREAD_TOTP_SECRET"].upper() + "=" * (-len(env["THREAD_TOTP_SECRET"]) % 8))
        h = hmac.new(key, struct.pack(">Q", int(time.time() // 30)), hashlib.sha1).digest()
        o = h[-1] & 15
        code = "%06d" % ((struct.unpack(">I", h[o:o + 4])[0] & 0x7FFFFFFF) % 1000000)
        body = json.dumps({"username": env["THREAD_USER"], "password": env["THREAD_PASSWORD"], "code": code,
                           "device_name": "Web-Test", "platform": "web"}).encode()
        req = urllib.request.Request(a.server + "/auth/login", data=body, method="POST", headers={"Content-Type": "application/json", "User-Agent": "Mozilla/5.0 HomeThread-Web-Dev"})
        try:
            r = json.loads(urllib.request.urlopen(req, timeout=20).read())
            out = json.dumps({"token": r["token"], "device_id": r["device_id"], "user": r["user"]})
            page = "<script>localStorage.setItem('ht.session', %s); location.replace('/');</script>" % json.dumps(out)
        except urllib.error.HTTPError as e:
            page = "Anmeldung fehlgeschlagen: %s" % e.read().decode()[:200]
        data = page.encode()
        self.send_response(200); self.send_header("Content-Type", "text/html"); self.send_header("Content-Length", str(len(data)))
        super(http.server.SimpleHTTPRequestHandler, self).end_headers(); self.wfile.write(data)
    def do_GET(self):
        if self.path == "/__devlogin": return self.dev_login()
        if self.path.startswith(("/api/", "/auth/")): return self.proxy()
        return super().do_GET()
    do_POST = do_PUT = do_PATCH = do_DELETE = proxy

http.server.ThreadingHTTPServer(("127.0.0.1", a.port), H).serve_forever()
