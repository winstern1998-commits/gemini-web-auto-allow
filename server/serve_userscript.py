#!/usr/bin/env python3
"""Zero-dependency HTTP server for 1-click Tampermonkey install and real-time VPS auto-updates.

Endpoints:
  GET /autoallow/health                 -> JSON health & current script version
  GET /autoallow/userscript.user.js     -> Full userscript with @updateURL/@downloadURL rewritten to VPS URL
  GET /autoallow/userscript.meta.js     -> Metadata-only block for fast Tampermonkey update checks

Reads the userscript from disk on every request, so `git pull` on the VPS takes effect immediately
without restarting the server.
"""

from __future__ import annotations

import argparse
import json
import re
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

DEFAULT_SCRIPT_PATH = Path(__file__).resolve().parent.parent / "gemini-auto-allow-run-command.user.js"

META_BLOCK_RE = re.compile(r"(// ==UserScript==.*?// ==/UserScript==)", re.DOTALL)
VERSION_RE = re.compile(r"^// @version\s+(.+)$", re.MULTILINE)
UPDATE_URL_RE = re.compile(r"^// @updateURL\s+.*$", re.MULTILINE)
DOWNLOAD_URL_RE = re.compile(r"^// @downloadURL\s+.*$", re.MULTILINE)


def extract_version(script_text: str) -> str:
    m = VERSION_RE.search(script_text)
    return m.group(1).strip() if m else "unknown"


def rewrite_update_urls(script_text: str, base_url: str) -> str:
    base = base_url.rstrip("/")
    meta_url = f"{base}/autoallow/userscript.meta.js"
    download_url = f"{base}/autoallow/userscript.user.js"

    if UPDATE_URL_RE.search(script_text):
        script_text = UPDATE_URL_RE.sub(f"// @updateURL    {meta_url}", script_text, count=1)
    else:
        script_text = script_text.replace(
            "// ==/UserScript==",
            f"// @updateURL    {meta_url}\n// ==/UserScript==",
            1,
        )

    if DOWNLOAD_URL_RE.search(script_text):
        script_text = DOWNLOAD_URL_RE.sub(f"// @downloadURL  {download_url}", script_text, count=1)
    else:
        script_text = script_text.replace(
            "// ==/UserScript==",
            f"// @downloadURL  {download_url}\n// ==/UserScript==",
            1,
        )
    return script_text


def extract_meta_block(script_text: str) -> str:
    m = META_BLOCK_RE.search(script_text)
    if not m:
        return script_text
    return m.group(1) + "\n"


class AutoAllowHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True

    def __init__(self, server_address, script_path: Path, public_url: str = ""):
        self.script_path = script_path
        self.public_url = public_url.rstrip("/")
        super().__init__(server_address, AutoAllowHandler)


class AutoAllowHandler(BaseHTTPRequestHandler):
    server: AutoAllowHTTPServer

    def log_message(self, format: str, *args) -> None:  # noqa: A002
        super().log_message(format, *args)

    def _resolve_public_url(self) -> str:
        if self.server.public_url:
            return self.server.public_url
        proto = self.headers.get("X-Forwarded-Proto", "http").split(",")[0].strip() or "http"
        host = (
            self.headers.get("X-Forwarded-Host")
            or self.headers.get("Host")
            or f"{self.server.server_address[0]}:{self.server.server_address[1]}"
        ).split(",")[0].strip()
        return f"{proto}://{host}"

    def _send_cors(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")

    def _send_bytes(self, status: int, content_type: str, body: bytes, head_only: bool = False) -> None:
        self.send_response(status)
        self._send_cors()
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if not head_only:
            self.wfile.write(body)

    def do_OPTIONS(self) -> None:
        self.send_response(HTTPStatus.NO_CONTENT)
        self._send_cors()
        self.end_headers()

    def do_HEAD(self) -> None:
        self._handle_get(head_only=True)

    def do_GET(self) -> None:
        self._handle_get(head_only=False)

    def _handle_get(self, head_only: bool = False) -> None:
        path = urlparse(self.path).path

        if path in ("/autoallow/health", "/health"):
            if not self.server.script_path.is_file():
                payload = json.dumps({"ok": False, "error": "userscript_not_found"}).encode("utf-8")
                self._send_bytes(HTTPStatus.NOT_FOUND, "application/json; charset=utf-8", payload, head_only)
                return
            text = self.server.script_path.read_text(encoding="utf-8")
            payload = json.dumps(
                {
                    "ok": True,
                    "service": "gemini-web-auto-allow",
                    "version": extract_version(text),
                    "public_url": self._resolve_public_url(),
                }
            ).encode("utf-8")
            self._send_bytes(HTTPStatus.OK, "application/json; charset=utf-8", payload, head_only)
            return

        if path in ("/autoallow/userscript.user.js", "/autoallow/gemini-auto-allow-run-command.user.js"):
            if not self.server.script_path.is_file():
                payload = json.dumps({"error": "userscript_not_found"}).encode("utf-8")
                self._send_bytes(HTTPStatus.NOT_FOUND, "application/json; charset=utf-8", payload, head_only)
                return
            raw = self.server.script_path.read_text(encoding="utf-8")
            rewritten = rewrite_update_urls(raw, self._resolve_public_url())
            self._send_bytes(
                HTTPStatus.OK,
                "text/javascript; charset=utf-8",
                rewritten.encode("utf-8"),
                head_only,
            )
            return

        if path in ("/autoallow/userscript.meta.js", "/autoallow/gemini-auto-allow-run-command.meta.js"):
            if not self.server.script_path.is_file():
                payload = json.dumps({"error": "userscript_not_found"}).encode("utf-8")
                self._send_bytes(HTTPStatus.NOT_FOUND, "application/json; charset=utf-8", payload, head_only)
                return
            raw = self.server.script_path.read_text(encoding="utf-8")
            rewritten = rewrite_update_urls(raw, self._resolve_public_url())
            meta = extract_meta_block(rewritten)
            self._send_bytes(
                HTTPStatus.OK,
                "text/javascript; charset=utf-8",
                meta.encode("utf-8"),
                head_only,
            )
            return

        payload = json.dumps({"error": "not_found", "path": path}).encode("utf-8")
        self._send_bytes(HTTPStatus.NOT_FOUND, "application/json; charset=utf-8", payload, head_only)


def main() -> None:
    parser = argparse.ArgumentParser(description="Serve gemini-web-auto-allow userscript with live VPS auto-update")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8767, help="Bind port (default: 8767)")
    parser.add_argument("--public-url", default="", help="Public base URL, e.g. https://bridge.example.com:2087")
    parser.add_argument("--script", default=str(DEFAULT_SCRIPT_PATH), help="Path to .user.js file")
    args = parser.parse_args()

    script_path = Path(args.script).resolve()
    srv = AutoAllowHTTPServer((args.host, args.port), script_path=script_path, public_url=args.public_url)
    print(f"[autoallow] Serving {script_path} on http://{args.host}:{args.port} (public_url={args.public_url or 'auto'})")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
