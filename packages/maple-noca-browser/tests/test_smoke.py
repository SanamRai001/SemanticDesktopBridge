"""Offline stdlib unittest smoke tests for packages/maple-noca-browser."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

PKG_ROOT = Path(__file__).resolve().parents[1]
BROWSER_DIR = PKG_ROOT / "browser_controller"
for _p in (str(PKG_ROOT), str(BROWSER_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)


class NocaBrowserSmokeTests(unittest.TestCase):
    def test_fastapi_app_imports_and_omits_debug_routes(self) -> None:
        from main import app

        paths = {route.path for route in app.routes if hasattr(route, "path")}
        self.assertNotIn("/test", paths)
        self.assertNotIn("/test-browser", paths)

        for expected in (
            "/health",
            "/session/initiate",
            "/session/list",
            "/session/cleanup",
            "/state/get_current_state",
            "/interaction/send_keys",
            "/interaction/get_element_value",
        ):
            self.assertIn(expected, paths)


if __name__ == "__main__":
    unittest.main()
