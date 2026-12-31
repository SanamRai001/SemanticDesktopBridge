"""Focused unit tests for NOCA browser P0/P1 fixes (R1-R4)."""

from __future__ import annotations

import asyncio
import contextlib
import os
import sys
import tempfile
import time
import types
import unittest
from pathlib import Path
from unittest.mock import patch

from browser_use.dom.views import EnhancedDOMTreeNode, NodeType
from fastapi.testclient import TestClient

PKG_ROOT = Path(__file__).resolve().parents[1]
BROWSER_DIR = PKG_ROOT / "browser_controller"
for _p in (str(PKG_ROOT), str(BROWSER_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from core import lifespan  # noqa: E402
from core.config import config  # noqa: E402
from main import app  # noqa: E402
from services.browser_controller import BrowserUseUtil  # noqa: E402


def _make_dom_node(
    backend_node_id: int,
    node_name: str = "button",
    attributes: dict[str, str] | None = None,
) -> EnhancedDOMTreeNode:
    return EnhancedDOMTreeNode(
        node_id=backend_node_id,
        backend_node_id=backend_node_id,
        node_type=NodeType.ELEMENT_NODE,
        node_name=node_name,
        node_value="",
        attributes=attributes or {},
        is_scrollable=False,
        is_visible=True,
        absolute_position=None,
        target_id="tgt_1",
        frame_id=None,
        session_id="sess_1",
        content_document=None,
        shadow_root_type=None,
        shadow_roots=None,
        parent_node=None,
        children_nodes=None,
        ax_node=None,
        snapshot_node=None,
    )


@contextlib.contextmanager
def _temp_service_auth_headers():
    with tempfile.TemporaryDirectory() as tmpdir:
        token_path = Path(tmpdir) / "service-token.txt"
        test_token = "test-service-auth-token-local-only"
        token_path.write_text(test_token + "\n", encoding="utf-8")
        with patch.dict(os.environ, {"NOCA_SERVICE_AUTH_TOKEN_FILE": str(token_path)}):
            yield {"Authorization": f"Bearer {test_token}"}


class _MockDomainNamespace:
    def __init__(self, cdp_client, domain: str) -> None:
        self._cdp_client = cdp_client
        self._domain = domain

    def __getattr__(self, method: str):
        full_method = f"{self._domain}.{method}"

        async def _send(params=None, session_id=None, **kwargs):
            return await self._cdp_client.send_raw(
                full_method,
                params or kwargs,
                session_id=session_id,
            )

        return _send


class _MockSendNamespace:
    def __init__(self, cdp_client) -> None:
        self._cdp_client = cdp_client

    def __getattr__(self, domain: str):
        return _MockDomainNamespace(self._cdp_client, domain)


class _MockRegisterDomain:
    def __init__(self, cdp_client, domain: str) -> None:
        self._cdp_client = cdp_client
        self._domain = domain

    def __getattr__(self, event_name: str):
        full_method = f"{self._domain}.{event_name}"

        def _reg(cb):
            self._cdp_client._handlers[full_method] = cb

        return _reg


class _MockRegisterNamespace:
    def __init__(self, cdp_client) -> None:
        self._cdp_client = cdp_client

    def __getattr__(self, domain: str):
        return _MockRegisterDomain(self._cdp_client, domain)


class _FakeCDPClient:
    """Simulates cdp_use.client.CDPClient single-loop message dispatch & response handling."""

    def __init__(self, *, single_loop_block_on_send: bool = False) -> None:
        self._handlers: dict[str, object] = {}
        self.sent_calls: list[dict] = []
        self.single_loop_block_on_send = single_loop_block_on_send
        self._in_dispatch = False
        self.evaluate_handler = None
        self.resolve_node_handler = None
        self.call_function_handler = None
        self.handle_dialog_handler = None
        self.send = _MockSendNamespace(self)
        self.register = _MockRegisterNamespace(self)

    async def send_raw(self, method: str, params=None, session_id=None):
        if self.single_loop_block_on_send and self._in_dispatch:
            raise TimeoutError(
                f"Single-loop deadlock: {method} awaited inline during CDP event dispatch"
            )
        call = {"method": method, "params": dict(params or {}), "session_id": session_id}
        self.sent_calls.append(call)
        if method == "Page.handleJavaScriptDialog" and self.handle_dialog_handler:
            return await self.handle_dialog_handler(call["params"], session_id)
        if method == "Runtime.evaluate" and self.evaluate_handler:
            return await self.evaluate_handler(call["params"], session_id)
        if method == "DOM.resolveNode" and self.resolve_node_handler:
            return await self.resolve_node_handler(call["params"], session_id)
        if method == "Runtime.callFunctionOn" and self.call_function_handler:
            return await self.call_function_handler(call["params"], session_id)
        return {}

    async def dispatch_event(self, method: str, params: dict, session_id: str | None = None):
        handler = self._handlers.get(method)
        if not handler:
            return False
        self._in_dispatch = True
        try:
            res = handler(params, session_id)
            if asyncio.iscoroutine(res):
                await res
            return True
        finally:
            self._in_dispatch = False


class _FakeCDPSession:
    def __init__(self, cdp_client: _FakeCDPClient, session_id: str, target_id: str = "tgt_1") -> None:
        self.cdp_client = cdp_client
        self.session_id = session_id
        self.target_id = target_id


class _FakeEventResult:
    def __init__(self, event) -> None:
        self._event = event

    async def event_result(self, raise_if_any: bool = True, raise_if_none: bool = False):
        return {"clicked": True}


class _FakeEventBus:
    def __init__(self) -> None:
        self.handlers: dict[str, list] = {}
        self.dispatched: list = []
        self.stopped = False
        self.waited_for_idle = False

    def dispatch(self, event):
        self.dispatched.append(event)
        return _FakeEventResult(event)

    async def wait_until_idle(self, timeout: float = 2.0):
        self.waited_for_idle = True
        for h in list(self.handlers.get("TabCreatedEvent", [])):
            res = h(types.SimpleNamespace(target_id="tgt_1"))
            if asyncio.iscoroutine(res):
                await res

    async def wait_for_idle(self, timeout: float = 2.0):
        await self.wait_until_idle(timeout=timeout)

    async def stop(self, clear: bool = True, timeout: float = 0.5):
        self.stopped = True
        if clear:
            self.handlers.clear()


class _FakeBrowser:
    def __init__(self, cdp_client: _FakeCDPClient, root_client: _FakeCDPClient | None = None) -> None:
        self._cdp_client_root = root_client or cdp_client
        self.agent_focus = _FakeCDPSession(cdp_client, session_id="sess_1", target_id="tgt_1")
        self._cdp_session_pool = {"tgt_1": self.agent_focus}
        self.event_bus = _FakeEventBus()
        self.downloaded_files: list[str] = []
        self._downloads_watchdog = None
        self._popups_watchdog = types.SimpleNamespace(_dialog_listeners_registered=set())
        self._local_browser_watchdog = None
        self.stop_called = False
        self.reset_called = False
        self.elements: dict[int, object] = {}
        self.state_summary = None

    async def start(self):
        return None

    async def get_or_create_cdp_session(self, target_id=None, focus: bool = True):
        return self.agent_focus

    async def get_dom_element_by_index(self, index: int):
        return self.elements.get(index)

    async def cdp_client_for_node(self, element):
        return self.agent_focus

    async def get_browser_state_summary(self, include_screenshot: bool = True):
        return self.state_summary

    async def stop(self):
        self.stop_called = True

    async def reset(self):
        self.reset_called = True


class _FakePopupsWatchdog:
    def __init__(self, browser: _FakeBrowser) -> None:
        self._browser = browser
        self._dialog_listeners_registered: set[str] = set()
        self.ran_after_start = False

    async def on_TabCreatedEvent(self, event):
        self.ran_after_start = True
        # Simulate upstream PopupsWatchdog overwriting Page.javascriptDialogOpening
        async def upstream_accept(data, session_id=None):
            return None

        self._browser.agent_focus.cdp_client.register.Page.javascriptDialogOpening(upstream_accept)
        self._browser._cdp_client_root.register.Page.javascriptDialogOpening(upstream_accept)
        self._dialog_listeners_registered.add(event.target_id)


class TestR1DialogHandling(unittest.IsolatedAsyncioTestCase):
    async def test_default_dismiss_configurable_accept_and_monotonic_seq_slicing(self) -> None:
        cdp = _FakeCDPClient(single_loop_block_on_send=True)
        browser = _FakeBrowser(cdp)
        util = BrowserUseUtil(session_id="s_r1", browser=browser)
        util._ensure_dialog_handlers(browser)

        # 1. Default auto-dismiss on alert
        await cdp.dispatch_event(
            "Page.javascriptDialogOpening",
            {"type": "alert", "message": "Hello world"},
            session_id="sess_1",
        )
        await asyncio.sleep(0.02)

        dialog_calls = [c for c in cdp.sent_calls if c["method"] == "Page.handleJavaScriptDialog"]
        self.assertEqual(len(dialog_calls), 1)
        self.assertEqual(dialog_calls[0]["params"], {"accept": False})
        self.assertEqual(len(util.dialog_history), 1)
        rec = util.dialog_history[0]
        self.assertEqual(rec["type"], "alert")
        self.assertEqual(rec["message"], "Hello world")
        self.assertEqual(rec["actionTaken"], "dismissed")
        self.assertIn("timestamp", rec)
        self.assertNotIn("_seq", rec)

        # 2. Click with accept + promptText override on prompt & confirm
        browser.elements[1] = _make_dom_node(11, node_name="button")
        cdp.sent_calls.clear()

        async def _dispatch_with_prompt(event):
            await cdp.dispatch_event(
                "Page.javascriptDialogOpening",
                {"type": "prompt", "message": "Enter code"},
                session_id="sess_1",
            )
            await asyncio.sleep(0.02)
            return _FakeEventResult(event)

        with patch.object(browser.event_bus, "dispatch", side_effect=_dispatch_with_prompt):
            res = await util.click_element(
                1, dialog_action="accept", dialog_prompt_text="4242"
            )

        self.assertIsNone(res.error)
        dialog_calls = [c for c in cdp.sent_calls if c["method"] == "Page.handleJavaScriptDialog"]
        self.assertEqual(len(dialog_calls), 1)
        self.assertEqual(
            dialog_calls[0]["params"],
            {"accept": True, "promptText": "4242"},
        )
        self.assertEqual(len(res.dialogs), 1)
        self.assertEqual(res.dialogs[0]["type"], "prompt")
        self.assertEqual(res.dialogs[0]["actionTaken"], "accepted")
        # Session default restored to dismiss after override
        self.assertEqual(util.dialog_policy, "dismiss")
        self.assertIsNone(util.dialog_prompt_text)

        # 3. Monotonic _dialog_seq slicing after >50 dialogs
        for i in range(55):
            await cdp.dispatch_event(
                "Page.javascriptDialogOpening",
                {"type": "confirm", "message": f"Msg {i}"},
                session_id="sess_1",
            )
            await asyncio.sleep(0.005)
        self.assertEqual(len(util.dialog_history), 50)

        async def _dispatch_two_more(event):
            for tag in ("A", "B"):
                await cdp.dispatch_event(
                    "Page.javascriptDialogOpening",
                    {"type": "alert", "message": f"Action {tag}"},
                    session_id="sess_1",
                )
                await asyncio.sleep(0.01)
            return _FakeEventResult(event)

        with patch.object(browser.event_bus, "dispatch", side_effect=_dispatch_two_more):
            res2 = await util.click_element(1)

        self.assertEqual(len(util.dialog_history), 50)
        self.assertEqual([d["message"] for d in res2.dialogs], ["Action A", "Action B"])
        for entry in util.dialog_history:
            self.assertEqual(set(entry.keys()), {"type", "message", "actionTaken", "timestamp"})

    async def test_duplicate_event_dedup_across_root_and_session_clients(self) -> None:
        session_cdp = _FakeCDPClient(single_loop_block_on_send=True)
        root_cdp = _FakeCDPClient(single_loop_block_on_send=True)
        browser = _FakeBrowser(session_cdp, root_client=root_cdp)
        util = BrowserUseUtil(session_id="s_dedup", browser=browser)
        util._ensure_dialog_handlers(browser)

        payload = {"type": "confirm", "message": "Delete item?"}
        await asyncio.gather(
            session_cdp.dispatch_event("Page.javascriptDialogOpening", payload, session_id="sess_1"),
            root_cdp.dispatch_event("Page.javascriptDialogOpening", payload, session_id="sess_1"),
        )
        await asyncio.sleep(0.03)

        total_handled = len(
            [c for c in session_cdp.sent_calls if c["method"] == "Page.handleJavaScriptDialog"]
        ) + len(
            [c for c in root_cdp.sent_calls if c["method"] == "Page.handleJavaScriptDialog"]
        )
        self.assertEqual(total_handled, 1)
        self.assertEqual(len(util.dialog_history), 1)
        self.assertEqual(util.dialog_history[0]["actionTaken"], "dismissed")

    async def test_popups_watchdog_drain_and_overwrite_prevention(self) -> None:
        cdp = _FakeCDPClient(single_loop_block_on_send=True)
        browser = _FakeBrowser(cdp)
        watchdog = _FakePopupsWatchdog(browser)
        browser._popups_watchdog = watchdog
        browser.event_bus.handlers["TabCreatedEvent"] = [watchdog.on_TabCreatedEvent]

        util = BrowserUseUtil(session_id="s_pw")
        with patch("services.browser_controller.Browser", return_value=browser):
            await util._ensure_browser()

        # After _ensure_browser(), PopupsWatchdog must be removed from TabCreatedEvent
        # and tgt_1 marked registered, while our handler remains active.
        self.assertNotIn(
            watchdog.on_TabCreatedEvent,
            browser.event_bus.handlers.get("TabCreatedEvent", []),
        )
        self.assertIn("tgt_1", watchdog._dialog_listeners_registered)

        await cdp.dispatch_event(
            "Page.javascriptDialogOpening",
            {"type": "alert", "message": "Post-start alert"},
            session_id="sess_1",
        )
        await asyncio.sleep(0.02)
        dialog_calls = [c for c in cdp.sent_calls if c["method"] == "Page.handleJavaScriptDialog"]
        self.assertEqual(len(dialog_calls), 1)
        self.assertEqual(dialog_calls[0]["params"], {"accept": False})
        self.assertEqual(len(util.dialog_history), 1)


class TestR2CleanupDeadlockAndEviction(unittest.IsolatedAsyncioTestCase):
    async def test_cleanup_completes_under_2s_when_lock_held_and_kills_subprocess(self) -> None:
        cdp = _FakeCDPClient()
        browser = _FakeBrowser(cdp)

        class _FakeProc:
            def __init__(self) -> None:
                self.returncode = None
                self.terminated = False
                self.killed = False

            def poll(self):
                return self.returncode

            def terminate(self):
                self.terminated = True

            def wait(self, timeout=None):
                raise TimeoutError("still alive")

            def kill(self):
                self.killed = True
                self.returncode = -9

        fake_proc = _FakeProc()
        browser._local_browser_watchdog = types.SimpleNamespace(_subprocess=fake_proc)

        # Ensure browser.stop() would hang if mistakenly called while lock is stuck
        async def _stuck_stop():
            await asyncio.sleep(10)

        browser.stop = _stuck_stop

        util = BrowserUseUtil(session_id="s_lock", browser=browser)

        async def _never_complete():
            await asyncio.sleep(10)

        dl_task = asyncio.create_task(_never_complete())
        util.active_downloads["dl_1"] = {"status": "started", "_task": dl_task}

        # Hold self.lock indefinitely
        await util.lock.acquire()
        t0 = time.monotonic()
        await util.cleanup()
        elapsed = time.monotonic() - t0

        self.assertLess(elapsed, 2.0)
        self.assertTrue(util._disposed)
        self.assertIsNone(util.browser)
        self.assertEqual(util.active_downloads, {})
        self.assertTrue(dl_task.cancelled() or dl_task.done())
        self.assertTrue(fake_proc.killed)
        self.assertTrue(browser.event_bus.stopped)
        self.assertTrue(browser.reset_called)

        with self.assertRaises(RuntimeError):
            await util._ensure_browser()

    async def test_session_routes_remove_session_in_finally_on_cleanup_and_eviction(self) -> None:
        lifespan.sessions.clear()

        class _ExplodingCleanup:
            def __init__(self, sid: str) -> None:
                self.session_id = sid
                self.active_downloads = {}
                self.browser = None

            async def cleanup(self):
                raise RuntimeError("boom during cleanup")

        try:
            lifespan.add_session("s_fail_cleanup", _ExplodingCleanup("s_fail_cleanup"))
            with _temp_service_auth_headers() as headers, TestClient(app) as client:
                resp = client.post(
                    "/session/cleanup",
                    json={"session_id": "s_fail_cleanup"},
                    headers=headers,
                )
                self.assertEqual(resp.status_code, 500)
                self.assertNotIn("s_fail_cleanup", lifespan.sessions)

                # Fill up to config.max_sessions with exploding oldest session, verify eviction removes it
                lifespan.sessions.clear()
                lifespan.add_session("s_oldest_boom", _ExplodingCleanup("s_oldest_boom"))
                for idx in range(1, config.max_sessions):
                    lifespan.add_session(f"s_pad_{idx}", BrowserUseUtil(session_id=f"s_pad_{idx}"))

                resp2 = client.post("/session/initiate", json={}, headers=headers)
                self.assertEqual(resp2.status_code, 500)
                self.assertNotIn("s_oldest_boom", lifespan.sessions)
        finally:
            lifespan.sessions.clear()


class TestR3GetElementValue(unittest.IsolatedAsyncioTestCase):
    async def test_get_element_value_reads_live_props_redacts_passwords_scrubs_and_truncates(self) -> None:
        cdp = _FakeCDPClient()
        browser = _FakeBrowser(cdp)

        async def _resolve(params, session_id=None):
            return {"object": {"objectId": f"obj_{params['backendNodeId']}"}}

        node_payloads = {
            "obj_10": {
                "tagName": "input",
                "inputType": "text",
                "isSensitive": False,
                "value": "Bearer supersecret-token-1234567890",
                "valueLength": 37,
                "disabled": False,
                "checked": None,
                "readOnly": False,
            },
            "obj_11": {
                "tagName": "input",
                "inputType": "password",
                "isSensitive": True,
                "value": "my-real-password",
                "valueLength": 16,
                "disabled": False,
                "checked": None,
                "readOnly": False,
            },
            "obj_12": {
                "tagName": "input",
                "inputType": "text",
                "isSensitive": True,  # autocomplete="current-password"
                "value": "another-pw",
                "valueLength": 10,
                "disabled": True,
                "checked": None,
                "readOnly": True,
            },
            "obj_13": {
                "tagName": "input",
                "inputType": "checkbox",
                "isSensitive": False,
                "value": "on",
                "valueLength": 2,
                "disabled": True,
                "checked": True,
                "readOnly": False,
            },
            "obj_14": {
                "tagName": "textarea",
                "inputType": None,
                "isSensitive": False,
                "value": "A" * 1500,
                "valueLength": 1500,
                "disabled": False,
                "checked": None,
                "readOnly": False,
            },
            "obj_15": {
                "tagName": "div",
                "inputType": None,
                "isSensitive": False,
                "value": "editable-body",
                "valueLength": 13,
                "disabled": False,
                "checked": None,
                "readOnly": False,
            },
        }

        async def _call_fn(params, session_id=None):
            oid = params["objectId"]
            return {"result": {"value": dict(node_payloads[oid])}}

        cdp.resolve_node_handler = _resolve
        cdp.call_function_handler = _call_fn

        for idx, bnode in [(10, 10), (11, 11), (12, 12), (13, 13), (14, 14), (15, 15)]:
            browser.elements[idx] = _make_dom_node(bnode, node_name="input")

        util = BrowserUseUtil(session_id="s_r3", browser=browser)

        # 1. Secret scrubbing
        res10 = await util.get_element_value(10)
        self.assertIsNone(res10.error)
        self.assertTrue(res10.output["redacted"])
        self.assertNotIn("supersecret-token-1234567890", res10.output["value"])
        self.assertIn("[REDACTED]", res10.output["value"])

        # 2. Password redaction & autocomplete=current-password redaction
        for pw_idx in (11, 12):
            res_pw = await util.get_element_value(pw_idx)
            self.assertIsNone(res_pw.output["value"])
            self.assertTrue(res_pw.output["redacted"])
            self.assertEqual(res_pw.output["redactionReason"], "sensitive_input")

        # 3. Disabled checkbox
        res13 = await util.get_element_value(13)
        self.assertEqual(res13.output["disabled"], True)
        self.assertEqual(res13.output["checked"], True)
        self.assertEqual(res13.output["readOnly"], False)

        # 4. >1024 char truncation
        res14 = await util.get_element_value(14)
        self.assertTrue(res14.output["truncated"])
        self.assertEqual(len(res14.output["value"]), 1024)
        self.assertEqual(res14.output["valueLength"], 1500)

        # 5. Contenteditable
        res15 = await util.get_element_value(15)
        self.assertEqual(res15.output["value"], "editable-body")
        self.assertFalse(res15.output["truncated"])

        # 6. Missing element -> 404
        res_missing = await util.get_element_value(999)
        self.assertEqual(res_missing.status_code, 404)

        # 7. FastAPI route /interaction/get_element_value
        lifespan.sessions.clear()
        lifespan.add_session("s_r3", util)
        try:
            with _temp_service_auth_headers() as headers, TestClient(app) as client:
                http_res = client.post(
                    "/interaction/get_element_value",
                    json={"session_id": "s_r3", "index": 13},
                    headers=headers,
                )
                self.assertEqual(http_res.status_code, 200)
                self.assertEqual(http_res.json()["result"]["checked"], True)
                self.assertEqual(http_res.json()["result"]["disabled"], True)
        finally:
            lifespan.sessions.clear()


class TestR4SettleAndClickTimeout(unittest.IsolatedAsyncioTestCase):
    async def test_click_element_passes_event_timeout_and_state_settle_probe_is_truthful(self) -> None:
        cdp = _FakeCDPClient()
        browser = _FakeBrowser(cdp)
        browser.elements[0] = _make_dom_node(1, node_name="button")
        browser.state_summary = types.SimpleNamespace(
            url="https://example.com/app",
            title="App",
            tabs=[],
            page_info=types.SimpleNamespace(viewport_height=800),
            dom_state=types.SimpleNamespace(llm_representation=lambda: "[0] button Submit"),
            pixels_above=0,
            pixels_below=0,
            screenshot=None,
        )

        util = BrowserUseUtil(session_id="s_r4", browser=browser)

        # ClickElementEvent carries bounded event_timeout
        res_click = await util.click_element(0)
        self.assertIsNone(res_click.error)
        self.assertEqual(len(browser.event_bus.dispatched), 1)
        click_evt = browser.event_bus.dispatched[0]
        self.assertIsNotNone(click_evt.event_timeout)
        self.assertLessEqual(click_evt.event_timeout, 15.0)
        self.assertGreaterEqual(click_evt.event_timeout, 1.0)

        # Probe returning pending request -> state_settled=False
        probe_sequence = [
            {"ready_state": "interactive", "pending_request_count": 2},
            {"ready_state": "complete", "pending_request_count": 1},
        ]

        async def _eval_probe(params, session_id=None):
            val = probe_sequence.pop(0) if probe_sequence else {"ready_state": "complete", "pending_request_count": 0}
            return {"result": {"value": val}}

        cdp.evaluate_handler = _eval_probe
        unsettled = await util.get_current_state(settle_ms=0)
        self.assertFalse(unsettled.output["state_settled"])
        self.assertEqual(unsettled.output["ready_state"], "interactive")
        self.assertEqual(unsettled.output["pending_request_count"], 2)

        # Reset probe to transition from pending -> settled within settle_ms
        probe_sequence = [
            {"ready_state": "interactive", "pending_request_count": 1},
            {"ready_state": "complete", "pending_request_count": 0},
            {"ready_state": "complete", "pending_request_count": 0},
        ]
        settled = await util.get_current_state(settle_ms=300)
        self.assertTrue(settled.output["state_settled"])
        self.assertEqual(settled.output["ready_state"], "complete")
        self.assertEqual(settled.output["pending_request_count"], 0)
        self.assertIn("recent_dialogs", settled.output)

    async def test_cdp_network_domain_tracks_inflight_fetch_and_filters_websocket_and_ads(
        self,
    ) -> None:
        cdp = _FakeCDPClient()
        browser = _FakeBrowser(cdp)
        browser.state_summary = types.SimpleNamespace(
            url="https://example.com/spa",
            title="SPA",
            tabs=[],
            page_info=types.SimpleNamespace(viewport_height=800),
            dom_state=types.SimpleNamespace(llm_representation=lambda: "[0] button Load"),
            pixels_above=0,
            pixels_below=0,
            screenshot=None,
        )

        # Simulate performance.getEntriesByType('resource') returning 0 while document.readyState == 'complete'
        async def _eval_complete_zero(params, session_id=None):
            return {"result": {"value": {"ready_state": "complete", "pending_request_count": 0}}}

        cdp.evaluate_handler = _eval_complete_zero

        util = BrowserUseUtil(session_id="s_r4_net")
        with patch("services.browser_controller.Browser", return_value=browser):
            await util._ensure_browser()

        self.assertTrue(
            any(c["method"] == "Network.enable" for c in cdp.sent_calls),
            "expected Network.enable to be called on CDP client",
        )

        # 1. In-flight Fetch request -> pending_request_count == 1, state_settled == False
        await cdp.dispatch_event(
            "Network.requestWillBeSent",
            {
                "requestId": "req_fetch_1",
                "type": "Fetch",
                "request": {"url": "https://example.com/slow"},
            },
            session_id="sess_1",
        )
        probe_pending = await util._probe_ui_readiness(browser)
        self.assertEqual(probe_pending["ready_state"], "complete")
        self.assertEqual(probe_pending["pending_request_count"], 1)

        state_pending = await util.get_current_state(settle_ms=0)
        self.assertFalse(state_pending.output["state_settled"])
        self.assertEqual(state_pending.output["pending_request_count"], 1)

        # 2. Network.loadingFinished -> pending_request_count == 0, state_settled == True
        await cdp.dispatch_event(
            "Network.loadingFinished",
            {"requestId": "req_fetch_1"},
            session_id="sess_1",
        )
        state_done = await util.get_current_state(settle_ms=0)
        self.assertTrue(state_done.output["state_settled"])
        self.assertEqual(state_done.output["pending_request_count"], 0)

        # 3. XHR + loadingFailed clears pending count
        await cdp.dispatch_event(
            "Network.requestWillBeSent",
            {
                "requestId": "req_xhr_2",
                "type": "XHR",
                "request": {"url": "https://example.com/api/items"},
            },
            session_id="sess_1",
        )
        self.assertEqual((await util._probe_ui_readiness(browser))["pending_request_count"], 1)
        await cdp.dispatch_event(
            "Network.loadingFailed",
            {"requestId": "req_xhr_2"},
            session_id="sess_1",
        )
        state_after_fail = await util.get_current_state(settle_ms=0)
        self.assertTrue(state_after_fail.output["state_settled"])
        self.assertEqual(state_after_fail.output["pending_request_count"], 0)

        # 4. WebSocket and ad-domain/telemetry requests are filtered out
        await cdp.dispatch_event(
            "Network.requestWillBeSent",
            {
                "requestId": "req_ws_1",
                "type": "WebSocket",
                "request": {"url": "wss://example.com/socket"},
            },
            session_id="sess_1",
        )
        await cdp.dispatch_event(
            "Network.requestWillBeSent",
            {
                "requestId": "req_ad_1",
                "type": "Fetch",
                "request": {"url": "https://www.google-analytics.com/collect"},
            },
            session_id="sess_1",
        )
        state_filtered = await util.get_current_state(settle_ms=0)
        self.assertTrue(state_filtered.output["state_settled"])
        self.assertEqual(state_filtered.output["pending_request_count"], 0)


if __name__ == "__main__":
    unittest.main()
