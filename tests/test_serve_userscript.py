import json
import threading
import unittest
import urllib.request
from pathlib import Path

from server.serve_userscript import AutoAllowHTTPServer, DEFAULT_SCRIPT_PATH


class TestServeUserscript(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.public_url = "https://bridge.example.com:2087"
        cls.srv = AutoAllowHTTPServer(
            ("127.0.0.1", 0),
            script_path=DEFAULT_SCRIPT_PATH,
            public_url=cls.public_url,
        )
        cls.port = cls.srv.server_address[1]
        cls.thread = threading.Thread(target=cls.srv.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()

    def _get(self, path: str):
        with urllib.request.urlopen(f"http://127.0.0.1:{self.port}{path}", timeout=5) as resp:
            return resp.status, dict(resp.headers), resp.read().decode("utf-8")

    def test_health(self):
        status, headers, body = self._get("/autoallow/health")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Cache-Control"), "no-store")
        data = json.loads(body)
        self.assertTrue(data["ok"])
        self.assertEqual(data["version"], "2.4.2")

    def test_full_userscript_rewrites_urls(self):
        status, headers, body = self._get("/autoallow/userscript.user.js")
        self.assertEqual(status, 200)
        self.assertIn("text/javascript", headers.get("Content-Type", ""))
        self.assertEqual(headers.get("Cache-Control"), "no-store")
        self.assertIn(f"// @updateURL    {self.public_url}/autoallow/userscript.meta.js", body)
        self.assertIn(f"// @downloadURL  {self.public_url}/autoallow/userscript.user.js", body)
        self.assertIn("findBreakModalDismissButton", body)

    def test_meta_only_endpoint(self):
        status, headers, body = self._get("/autoallow/userscript.meta.js")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Cache-Control"), "no-store")
        self.assertTrue(body.startswith("// ==UserScript=="))
        self.assertTrue(body.strip().endswith("// ==/UserScript=="))
        self.assertNotIn("findBreakModalDismissButton", body)


if __name__ == "__main__":
    unittest.main()
