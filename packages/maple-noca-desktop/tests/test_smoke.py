"""Offline stdlib unittest smoke tests for packages/maple-noca-desktop."""

from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path
from unittest import mock

PKG_ROOT = Path(__file__).resolve().parents[1]
if str(PKG_ROOT) not in sys.path:
    sys.path.insert(0, str(PKG_ROOT))


class NocaDesktopSmokeTests(unittest.TestCase):
    def test_default_log_dir_outside_repo_and_respects_env(self) -> None:
        from computer_controller.core.runtime import _default_log_base_dir

        with mock.patch.dict(os.environ, {"NOCA_LOG_DIR": "", "COMPUTER_INTERACTION_LOG_DIR": ""}, clear=False):
            default_dir = _default_log_base_dir()
            self.assertNotIn(str(PKG_ROOT).lower(), str(default_dir).lower())
            self.assertIn("maple", str(default_dir).lower())

        custom = str(PKG_ROOT / "__should_not_be_created__")
        with mock.patch.dict(os.environ, {"NOCA_LOG_DIR": custom}, clear=False):
            self.assertEqual(_default_log_base_dir(), Path(custom))

    def test_fastapi_app_imports_and_exposes_core_routes(self) -> None:
        from computer_controller.main import app

        paths = {route.path for route in app.routes if hasattr(route, "path")}
        for expected in (
            "/health/live",
            "/health/ready",
            "/accessibility/windows",
            "/accessibility/snapshot",
            "/screenshot/",
            "/actions",
        ):
            self.assertIn(expected, paths)


if __name__ == "__main__":
    unittest.main()
