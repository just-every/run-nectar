"""Use the checkout's local RER owner/member sessions for a Nectar rehearsal."""

import http.client
import json
import re
from pathlib import Path
from urllib.parse import urlencode, urlsplit


class LocalNectar:
    def __init__(self, origin, checkout=None, member="owner"):
        parsed = urlsplit(origin)
        if (parsed.scheme != "http" or parsed.hostname not in ("127.0.0.1", "localhost", "::1")
                or parsed.username is not None or parsed.password is not None
                or parsed.path or parsed.query or parsed.fragment):
            raise ValueError("Use the HTTP loopback origin printed in RER_READY")
        self.origin = origin
        self.host = parsed.hostname
        self.port = parsed.port or 80
        self.cookie = ""
        if member is None:
            return
        checkout = checkout or Path.cwd()
        # RER records the installation origin during setup. Bind the local
        # sign-in to that origin before sending the checkout's private header.
        with (checkout / ".dev.vars").open() as settings:
            saved_origin = next((line.strip().partition("=")[2] for line in settings
                                 if line.startswith("AUTH_ORIGIN=")), None)
        if saved_origin != origin:
            raise ValueError("Use the RER_READY origin for this installation checkout")
        key_file = checkout / ".rer/local/dev-key.env"
        key = re.search(r"^RER_DEV_KEY=([A-Za-z0-9_-]+)$", key_file.read_text(), re.M)
        if not key:
            raise ValueError("Start rer dev in the installation checkout first")
        path = "/auth/dev/enter?" + urlencode({"as": member, "returnTo": "/app"})
        _, headers = self.request(path, headers={"x-rer-dev-key": key[1]}, expected=303)
        self.cookie = "; ".join(value.split(";", 1)[0] for value in headers.get_all("Set-Cookie", []))
        if not self.cookie:
            raise ValueError("Local sign-in did not establish a session")

    def request(self, path, *, data=None, content_type=None, headers=None, expected=200):
        # Always connect to the configured loopback server. Keep cookies and
        # private URLs out of errors, proxies and redirect destinations.
        if not path.startswith("/") or path.startswith("//"):
            raise ValueError("Expected a local path")
        conn = http.client.HTTPConnection(self.host, self.port, timeout=60)
        try:
            fields = dict(headers or {})
            if self.cookie:
                fields["Cookie"] = self.cookie
            if data is not None:
                fields.update({"Origin": self.origin, "Content-Type": content_type})
            conn.request("GET" if data is None else "POST", path, body=data, headers=fields)
            response = conn.getresponse()
            body = response.read()
            if response.status != expected:
                raise ValueError(f"Nectar returned HTTP {response.status} (expected {expected}) for {path.split('?')[0]}")
            return body, response.headers
        finally:
            conn.close()

    def api(self, door, body=None, expected=200):
        data = json.dumps(body).encode() if body is not None else None
        result, _ = self.request("/api/nectar/" + door, data=data, content_type="application/json", expected=expected)
        return json.loads(result)
