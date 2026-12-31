"""
Browser service for handling browser operations.
"""

import asyncio
import inspect
import json
import logging
import os
import platform
import re
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal, Optional, Union
from urllib.error import URLError
from urllib.parse import urlparse
from urllib.request import urlopen

from browser_use import Browser, BrowserProfile
from browser_use.browser.events import (
    ClickElementEvent,
    CloseTabEvent,
    GetDropdownOptionsEvent,
    GoBackEvent,
    NavigateToUrlEvent,
    RefreshEvent,
    ScrollEvent,
    ScrollToTextEvent,
    SelectDropdownOptionEvent,
    TypeTextEvent,
)
from bs4 import BeautifulSoup
from cleantext import clean
from core.config import config
from pydantic import BaseModel, Field, PrivateAttr

logger = logging.getLogger(__name__)
_global_cdp_tab_lock: Optional[asyncio.Lock] = None
_global_chromium_start_lock: Optional[asyncio.Lock] = None

MAX_DIALOG_HISTORY = 50
MAX_DIALOG_MESSAGE_CHARS = 500
MAX_DIALOG_PROMPT_CHARS = 512
MAX_ELEMENT_VALUE_CHARS = 1024
CLEANUP_LOCK_TIMEOUT_SEC = 1.0
FORCE_STOP_TIMEOUT_SEC = 2.0
FORCE_KILL_SUBPROCESS_TIMEOUT_SEC = 0.5
DEFAULT_CLICK_TIMEOUT_SEC = 8.0
DIALOG_DEDUP_WINDOW_SEC = 0.25
MAX_INFLIGHT_REQUESTS = 500
NETWORK_ENABLE_TIMEOUT_SEC = 0.5

_AD_TRACKING_PATTERNS: tuple[str, ...] = (
    "doubleclick.net",
    "googlesyndication.com",
    "googletagmanager.com",
    "facebook.net",
    "analytics",
    "ads",
    "tracking",
    "pixel",
    "hotjar.com",
    "clarity.ms",
    "mixpanel.com",
    "segment.com",
    "demdex.net",
    "omtrdc.net",
    "adobedtm.com",
    "ensighten.com",
    "newrelic.com",
    "nr-data.net",
    "google-analytics.com",
    "connect.facebook.net",
    "platform.twitter.com",
    "platform.linkedin.com",
    ".cloudfront.net/image/",
    ".akamaized.net/image/",
    "/tracker/",
    "/collector/",
    "/beacon/",
    "/telemetry/",
    "/log/",
    "/events/",
    "/eventBatch",
    "/track.",
    "/metrics/",
)
_IMAGE_EXT_RE = re.compile(r"\.(?:jpg|jpeg|png|gif|webp|svg|ico)(?:\?|$)", re.IGNORECASE)

_SECRET_SUBS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)"), "[REDACTED]"),
    (re.compile(r"\bBearer\s+[A-Za-z0-9\-._~+/]+=*", re.IGNORECASE), "Bearer [REDACTED]"),
    (re.compile(r"\bsk-[A-Za-z0-9_-]{8,}\b"), "[REDACTED]"),
    (re.compile(r"\bAIza[0-9A-Za-z_-]{12,}\b"), "[REDACTED]"),
    (re.compile(r"\bmhub_[A-Za-z0-9_-]{12,}\b"), "[REDACTED]"),
    (re.compile(r"\bmctl_[A-Za-z0-9_-]{12,}\b"), "[REDACTED]"),
    (re.compile(r"\br3g_[A-Za-z0-9_-]{12,}\b"), "[REDACTED]"),
    (re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{12,}\b"), "[REDACTED]"),
    (re.compile(r"\bgithub_pat_[A-Za-z0-9_]{16,}\b"), "[REDACTED]"),
    (re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b"), "[REDACTED]"),
    (re.compile(r"\bAKIA[0-9A-Z]{16}\b"), "[REDACTED]"),
)


def _scrub_sensitive_text(text: str) -> tuple[str, bool]:
    out = str(text or "")
    changed = False
    for pattern, replacement in _SECRET_SUBS:
        new_out, count = pattern.subn(replacement, out)
        if count > 0:
            changed = True
            out = new_out
    return out, changed


def _truncate_text(text: str, max_chars: int) -> tuple[str, bool]:
    if len(text) <= max_chars:
        return text, False
    return text[:max_chars], True


def _get_click_timeout() -> float:
    raw = os.getenv("NOCA_CLICK_TIMEOUT_SEC")
    if raw is not None:
        try:
            return max(1.0, min(15.0, float(raw)))
        except (TypeError, ValueError):
            pass
    return DEFAULT_CLICK_TIMEOUT_SEC


def _get_env_float(name: str, default: float, min_val: float = 0.0, max_val: float = 10.0) -> float:
    raw = os.getenv(name)
    if raw is not None:
        try:
            return max(min_val, min(max_val, float(raw)))
        except (TypeError, ValueError):
            pass
    return default


def _get_global_cdp_tab_lock() -> asyncio.Lock:
    global _global_cdp_tab_lock
    if _global_cdp_tab_lock is None:
        _global_cdp_tab_lock = asyncio.Lock()
    return _global_cdp_tab_lock


def _get_global_chromium_start_lock() -> asyncio.Lock:
    global _global_chromium_start_lock
    if _global_chromium_start_lock is None:
        _global_chromium_start_lock = asyncio.Lock()
    return _global_chromium_start_lock


def _cdp_version_ready(cdp_url: str, timeout: float = 1.0) -> bool:
    try:
        with urlopen(f"{cdp_url.rstrip('/')}/json/version", timeout=timeout) as response:
            return 200 <= response.status < 300
    except (OSError, URLError, ValueError):
        return False


def _downloads_dir(browser) -> Optional[Path]:
    profile = getattr(browser, "browser_profile", None)
    path = getattr(profile, "downloads_path", None)
    return Path(path).expanduser() if path else None


def _download_snapshot(browser) -> dict[str, float]:
    """Files in the session's downloads folder, by name, with their modification times."""
    folder = _downloads_dir(browser)
    try:
        return {item.name: item.stat().st_mtime for item in folder.iterdir() if item.is_file()} if folder else {}
    except OSError:
        return {}


def _new_downloads(browser, before: dict[str, float]) -> list[str]:
    """Completed files added or rewritten since ``before`` (browser partial files excluded)."""
    folder = _downloads_dir(browser)
    return sorted(
        str(folder / name)
        for name, mtime in _download_snapshot(browser).items()
        if before.get(name) != mtime and not name.endswith((".crdownload", ".part", ".tmp"))
    )


def _package_root() -> Path:
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path.cwd()


def _persistent_chromium_launcher() -> Optional[Path]:
    candidates = []
    if os.getenv("BROWSER_CDP_LAUNCHER"):
        candidates.append(Path(os.getenv("BROWSER_CDP_LAUNCHER")))

    root = _package_root()
    candidates.extend(
        [
            root / "launch-persistent-chromium.sh",
            root / "browser_controller" / "launch-persistent-chromium.sh",
        ]
    )

    for candidate in candidates:
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate

    return None


class BrowserOpsResult(BaseModel):
    status_code: int = 500
    output: Union[str, dict, Any] = Field(
        default="", description="Output of the operation"
    )
    error: Optional[str] = Field(
        default=None, description="Error message if the operation fails"
    )
    screenshot: Optional[str] = Field(
        default=None, description="Screenshot of the current page"
    )
    dialogs: list[dict[str, Any]] = Field(
        default_factory=list, description="JS dialogs handled during the operation"
    )

    class Config:
        arbitrary_types_allowed = True

    def __str__(self):
        return f"Error: {self.error}" if self.error else self.output


class BrowserUseUtil(BaseModel):
    lock: asyncio.Lock = Field(default_factory=asyncio.Lock)
    browser: Optional[Any] = Field(default=None, exclude=True)
    session_id: Optional[str] = Field(
        default=None, description="Unique session identifier"
    )
    downloads_path: Optional[str] = Field(
        default=None, description="Path where downloaded files will be stored"
    )
    active_downloads: dict = Field(
        default_factory=dict, description="Track active downloads"
    )
    browser_args: Optional[list] = Field(
        default=None, description="Additional browser arguments for Chromium"
    )
    session_target_id: Optional[str] = Field(
        default=None, description="Dedicated tab target for this API session"
    )
    dialog_policy: Literal["dismiss", "accept"] = Field(
        default="dismiss", description="Default JS dialog action policy"
    )
    dialog_prompt_text: Optional[str] = Field(
        default=None, description="Default prompt text for JS prompt() dialogs"
    )
    dialog_history: list[dict[str, Any]] = Field(
        default_factory=list, description="Bounded FIFO history of handled JS dialogs"
    )

    _dialog_seq: int = PrivateAttr(default=0)
    _dialog_records: list[dict[str, Any]] = PrivateAttr(default_factory=list)
    _dialog_tasks: set[asyncio.Task] = PrivateAttr(default_factory=set)
    _inflight_dialogs: dict[tuple[str, str, str], dict[str, Any]] = PrivateAttr(
        default_factory=dict
    )
    _inflight_requests: dict[tuple[str, str], dict[str, Any]] = PrivateAttr(
        default_factory=dict
    )
    _network_clients_attached: set[int] = PrivateAttr(default_factory=set)
    _network_sessions_enabled: set[tuple[int, str]] = PrivateAttr(default_factory=set)
    _disposed: bool = PrivateAttr(default=False)

    class Config:
        arbitrary_types_allowed = True

    def _begin_dialog_scope(
        self,
        dialog_action: Optional[str] = None,
        dialog_prompt_text: Optional[str] = None,
    ) -> tuple[int, Literal["dismiss", "accept"], Optional[str]]:
        before_seq = self._dialog_seq
        prev_policy = self.dialog_policy
        prev_prompt = self.dialog_prompt_text
        if dialog_action in ("dismiss", "accept"):
            self.dialog_policy = dialog_action
        if dialog_prompt_text is not None:
            self.dialog_prompt_text = str(dialog_prompt_text)[:MAX_DIALOG_PROMPT_CHARS]
        return before_seq, prev_policy, prev_prompt

    def _end_dialog_scope(
        self,
        prev_policy: Literal["dismiss", "accept"],
        prev_prompt: Optional[str],
    ) -> None:
        self.dialog_policy = prev_policy
        self.dialog_prompt_text = prev_prompt

    def _dialogs_since(self, before_seq: int) -> list[dict[str, Any]]:
        return [
            dict(item["record"])
            for item in self._dialog_records
            if item["_seq"] > before_seq
        ]

    async def _flush_pending_dialogs(self, timeout: float = 0.25) -> None:
        pending = [t for t in self._dialog_tasks if not t.done()]
        if pending:
            try:
                await asyncio.wait(pending, timeout=timeout)
            except Exception:
                pass

    def _record_dialog(
        self,
        dialog_type: str,
        raw_message: str,
        *,
        accept: bool,
        handled: bool,
    ) -> dict[str, Any]:
        scrubbed_msg, _ = _scrub_sensitive_text(raw_message)
        bounded_msg, _ = _truncate_text(scrubbed_msg, MAX_DIALOG_MESSAGE_CHARS)
        action_taken = (
            ("accepted" if handled else "accept_failed")
            if accept
            else ("dismissed" if handled else "dismiss_failed")
        )
        timestamp = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        clean_record = {
            "type": dialog_type,
            "message": bounded_msg,
            "actionTaken": action_taken,
            "timestamp": timestamp,
        }
        self._dialog_seq += 1
        self._dialog_records.append({"_seq": self._dialog_seq, "record": clean_record})
        if len(self._dialog_records) > MAX_DIALOG_HISTORY:
            del self._dialog_records[:-MAX_DIALOG_HISTORY]
        self.dialog_history.append(clean_record)
        if len(self.dialog_history) > MAX_DIALOG_HISTORY:
            del self.dialog_history[:-MAX_DIALOG_HISTORY]
        return clean_record

    def _resolve_dialog_target_key(self, browser: Any, session_id: Optional[str]) -> str:
        agent_focus = getattr(browser, "agent_focus", None)
        if session_id:
            if agent_focus is not None and getattr(agent_focus, "session_id", None) == session_id:
                tid = getattr(agent_focus, "target_id", None)
                if tid:
                    return str(tid)
            pool = getattr(browser, "_cdp_session_pool", None)
            if isinstance(pool, dict):
                for tid, sess in pool.items():
                    if getattr(sess, "session_id", None) == session_id:
                        return str(tid)
            return str(session_id)
        return str(
            getattr(agent_focus, "target_id", None)
            or self.session_target_id
            or "root"
        )

    def _disable_popups_watchdog(self, browser: Any) -> None:
        if browser is None:
            return
        popups_watchdog = getattr(browser, "_popups_watchdog", None)
        event_bus = getattr(browser, "event_bus", None)
        if event_bus is not None and hasattr(event_bus, "handlers"):
            handlers = event_bus.handlers.get("TabCreatedEvent")
            if isinstance(handlers, list):
                filtered = []
                for h in handlers:
                    owner = getattr(h, "__self__", None)
                    if popups_watchdog is not None and owner is popups_watchdog:
                        continue
                    if getattr(getattr(owner, "__class__", None), "__name__", None) == "PopupsWatchdog":
                        continue
                    if "PopupsWatchdog" in str(getattr(h, "__qualname__", "")):
                        continue
                    filtered.append(h)
                event_bus.handlers["TabCreatedEvent"] = filtered

        if popups_watchdog is not None:
            reg_set = getattr(popups_watchdog, "_dialog_listeners_registered", None)
            if isinstance(reg_set, set):
                if self.session_target_id:
                    reg_set.add(self.session_target_id)
                focus_tid = getattr(getattr(browser, "agent_focus", None), "target_id", None)
                if focus_tid:
                    reg_set.add(focus_tid)
                pool = getattr(browser, "_cdp_session_pool", None)
                if isinstance(pool, dict):
                    for tid in pool.keys():
                        if tid:
                            reg_set.add(tid)

    async def _send_handle_dialog(
        self, client: Any, params: dict[str, Any], session_id: Optional[str]
    ) -> None:
        send_api = getattr(client, "send", None)
        page_api = getattr(send_api, "Page", None) if send_api is not None else None
        handler_fn = getattr(page_api, "handleJavaScriptDialog", None) if page_api is not None else None
        if callable(handler_fn):
            await asyncio.wait_for(
                handler_fn(params=params, session_id=session_id),
                timeout=1.0,
            )
            return
        send_raw = getattr(client, "send_raw", None)
        if callable(send_raw):
            await asyncio.wait_for(
                send_raw("Page.handleJavaScriptDialog", params, session_id=session_id),
                timeout=1.0,
            )
            return
        raise RuntimeError("CDP client does not support Page.handleJavaScriptDialog")

    async def _handle_js_dialog(
        self,
        browser: Any,
        cdp_client: Any,
        event_data: dict[str, Any],
        session_id: Optional[str],
        dedup_key: tuple[str, str, str],
        dedup_entry: dict[str, Any],
    ) -> None:
        dialog_type = str(event_data.get("type") or "alert")
        raw_message = str(event_data.get("message") or "")
        accept = self.dialog_policy == "accept"
        params: dict[str, Any] = {"accept": accept}
        if accept and dialog_type == "prompt" and self.dialog_prompt_text is not None:
            params["promptText"] = str(self.dialog_prompt_text)[:MAX_DIALOG_PROMPT_CHARS]

        handled = False
        try:
            agent_focus = getattr(browser, "agent_focus", None)
            focus_client = getattr(agent_focus, "cdp_client", None) if agent_focus is not None else None
            focus_sid = getattr(agent_focus, "session_id", None) if agent_focus is not None else None
            root_client = getattr(browser, "_cdp_client_root", None)

            candidates: list[tuple[Any, Optional[str]]] = []
            seen_attempts: set[tuple[int, Optional[str]]] = set()

            def _add_candidate(client_obj: Any, sid: Optional[str]) -> None:
                if client_obj is None:
                    return
                key = (id(client_obj), sid)
                if key not in seen_attempts:
                    seen_attempts.add(key)
                    candidates.append((client_obj, sid))

            _add_candidate(cdp_client, session_id)
            if session_id is None and focus_sid is not None:
                _add_candidate(cdp_client, focus_sid)
            _add_candidate(focus_client, focus_sid)
            _add_candidate(root_client, session_id or focus_sid)
            if root_client is not None and (session_id or focus_sid) is not None:
                _add_candidate(root_client, None)

            for cand_client, cand_sid in candidates:
                try:
                    await self._send_handle_dialog(cand_client, params, cand_sid)
                    handled = True
                    break
                except Exception as exc:
                    logger.debug(
                        "Page.handleJavaScriptDialog attempt failed (sid=%s): %s",
                        cand_sid,
                        exc,
                    )
        finally:
            dedup_entry["in_flight"] = False
            dedup_entry["ts"] = time.monotonic()

        self._record_dialog(dialog_type, raw_message, accept=accept, handled=handled)

    def _attach_dialog_handler_to_client(self, browser: Any, cdp_client: Any) -> None:
        if cdp_client is None:
            return
        registry = getattr(cdp_client, "_event_registry", None)
        handlers = getattr(registry, "_handlers", None) if registry is not None else None
        if isinstance(handlers, dict):
            existing = handlers.get("Page.javascriptDialogOpening")
            if (
                existing is not None
                and getattr(existing, "_noca_dialog_owner", None) is self
                and getattr(existing, "_noca_client_id", None) == id(cdp_client)
            ):
                return

        reg = getattr(cdp_client, "register", None)
        page_reg = getattr(reg, "Page", None) if reg is not None else None
        register_fn = getattr(page_reg, "javascriptDialogOpening", None) if page_reg is not None else None
        if not callable(register_fn):
            return

        client_id = id(cdp_client)

        def _on_dialog(event_data: Any, session_id: Optional[str] = None) -> None:
            data = event_data if isinstance(event_data, dict) else {}
            dialog_type = str(data.get("type") or "alert")
            raw_message = str(data.get("message") or "")
            target_key = self._resolve_dialog_target_key(browser, session_id)
            dedup_key = (target_key, dialog_type, raw_message)

            now = time.monotonic()
            for k in list(self._inflight_dialogs.keys()):
                stale = self._inflight_dialogs[k]
                if not stale["in_flight"] and (now - stale["ts"]) >= DIALOG_DEDUP_WINDOW_SEC:
                    del self._inflight_dialogs[k]

            existing_entry = self._inflight_dialogs.get(dedup_key)
            if existing_entry is not None:
                if existing_entry["in_flight"]:
                    existing_entry["clients"].add(client_id)
                    return
                if (now - existing_entry["ts"]) < DIALOG_DEDUP_WINDOW_SEC and client_id not in existing_entry["clients"]:
                    existing_entry["clients"].add(client_id)
                    return

            entry = {"ts": now, "in_flight": True, "clients": {client_id}}
            self._inflight_dialogs[dedup_key] = entry
            try:
                task = asyncio.create_task(
                    self._handle_js_dialog(
                        browser, cdp_client, data, session_id, dedup_key, entry
                    )
                )
            except RuntimeError:
                entry["in_flight"] = False
                return
            self._dialog_tasks.add(task)
            task.add_done_callback(self._dialog_tasks.discard)

        _on_dialog._noca_dialog_owner = self
        _on_dialog._noca_client_id = client_id
        register_fn(_on_dialog)

    def _ensure_dialog_handlers(self, browser: Any) -> None:
        if browser is None:
            return
        self._disable_popups_watchdog(browser)
        seen_ids: set[int] = set()
        clients: list[Any] = []

        def _collect(client_obj: Any) -> None:
            if client_obj is not None and id(client_obj) not in seen_ids:
                seen_ids.add(id(client_obj))
                clients.append(client_obj)

        _collect(getattr(browser, "_cdp_client_root", None))
        agent_focus = getattr(browser, "agent_focus", None)
        if agent_focus is not None:
            _collect(getattr(agent_focus, "cdp_client", None))
        pool = getattr(browser, "_cdp_session_pool", None)
        if isinstance(pool, dict):
            for sess in list(pool.values()):
                _collect(getattr(sess, "cdp_client", None))

        for client_obj in clients:
            self._attach_dialog_handler_to_client(browser, client_obj)

    def _prune_inflight_requests(self, now: Optional[float] = None) -> None:
        current = time.monotonic() if now is None else now
        for key in list(self._inflight_requests.keys()):
            entry = self._inflight_requests.get(key)
            if not entry or (current - float(entry.get("started_at", 0.0))) > 10.0:
                self._inflight_requests.pop(key, None)

    def _attach_network_handlers_to_client(self, cdp_client: Any) -> None:
        if cdp_client is None:
            return
        client_id = id(cdp_client)
        if client_id in self._network_clients_attached:
            return
        reg = getattr(cdp_client, "register", None)
        net_reg = getattr(reg, "Network", None) if reg is not None else None
        if net_reg is None:
            return

        req_will_be_sent = getattr(net_reg, "requestWillBeSent", None)
        loading_finished = getattr(net_reg, "loadingFinished", None)
        loading_failed = getattr(net_reg, "loadingFailed", None)
        served_from_cache = getattr(net_reg, "requestServedFromCache", None)
        if not (
            callable(req_will_be_sent)
            and callable(loading_finished)
            and callable(loading_failed)
        ):
            return

        def _on_request_will_be_sent(event_data: Any, session_id: Optional[str] = None) -> None:
            data = event_data if isinstance(event_data, dict) else {}
            req_id = str(data.get("requestId") or "")
            if not req_id:
                return
            req_type = str(data.get("type") or "Other")
            if req_type in ("WebSocket", "EventSource"):
                return
            req_obj = data.get("request")
            url = str(req_obj.get("url") or "") if isinstance(req_obj, dict) else ""
            if not url or url.startswith(("data:", "blob:")) or len(url) > 500:
                return
            if any(pattern in url for pattern in _AD_TRACKING_PATTERNS):
                return
            now = time.monotonic()
            self._prune_inflight_requests(now)
            while len(self._inflight_requests) >= MAX_INFLIGHT_REQUESTS:
                oldest_key = next(iter(self._inflight_requests), None)
                if oldest_key is None:
                    break
                self._inflight_requests.pop(oldest_key, None)
            self._inflight_requests[(session_id or "", req_id)] = {
                "url": url,
                "type": req_type,
                "started_at": now,
            }

        def _on_request_done(event_data: Any, session_id: Optional[str] = None) -> None:
            data = event_data if isinstance(event_data, dict) else {}
            req_id = str(data.get("requestId") or "")
            if req_id:
                self._inflight_requests.pop((session_id or "", req_id), None)

        req_will_be_sent(_on_request_will_be_sent)
        loading_finished(_on_request_done)
        loading_failed(_on_request_done)
        if callable(served_from_cache):
            served_from_cache(_on_request_done)

        self._network_clients_attached.add(client_id)

    def _ensure_network_handlers(self, browser: Any) -> None:
        if browser is None:
            return
        seen_ids: set[int] = set()
        clients: list[Any] = []

        def _collect(client_obj: Any) -> None:
            if client_obj is not None and id(client_obj) not in seen_ids:
                seen_ids.add(id(client_obj))
                clients.append(client_obj)

        _collect(getattr(browser, "_cdp_client_root", None))
        agent_focus = getattr(browser, "agent_focus", None)
        if agent_focus is not None:
            _collect(getattr(agent_focus, "cdp_client", None))
        pool = getattr(browser, "_cdp_session_pool", None)
        if isinstance(pool, dict):
            for sess in list(pool.values()):
                _collect(getattr(sess, "cdp_client", None))

        for client_obj in clients:
            self._attach_network_handlers_to_client(client_obj)

    async def _ensure_network_enabled(self, browser: Any) -> None:
        if browser is None:
            return
        self._ensure_network_handlers(browser)
        focus = getattr(browser, "agent_focus", None)
        if focus is None and hasattr(browser, "get_or_create_cdp_session"):
            try:
                focus = await asyncio.wait_for(
                    browser.get_or_create_cdp_session(focus=False),
                    timeout=NETWORK_ENABLE_TIMEOUT_SEC,
                )
            except Exception:
                return
        if focus is None:
            return
        client = getattr(focus, "cdp_client", None)
        if client is None:
            return
        self._attach_network_handlers_to_client(client)
        sid = str(getattr(focus, "session_id", None) or "")
        key = (id(client), sid)
        if key in self._network_sessions_enabled:
            return
        send_api = getattr(client, "send", None)
        net_api = getattr(send_api, "Network", None) if send_api is not None else None
        enable_fn = getattr(net_api, "enable", None) if net_api is not None else None
        if callable(enable_fn):
            try:
                await asyncio.wait_for(
                    enable_fn(params={}, session_id=sid or None),
                    timeout=NETWORK_ENABLE_TIMEOUT_SEC,
                )
                self._network_sessions_enabled.add(key)
            except Exception as exc:
                logger.debug("Network.enable failed (sid=%s): %s", sid, exc)

    def _count_cdp_inflight_requests(self, session_id: Optional[str]) -> int:
        now = time.monotonic()
        self._prune_inflight_requests(now)
        target_sid = str(session_id or "")
        count = 0
        for (req_sid, _req_id), info in list(self._inflight_requests.items()):
            if req_sid != target_sid:
                continue
            age = now - float(info.get("started_at", now))
            if age > 10.0 or age < 0:
                continue
            req_type = str(info.get("type") or "").lower()
            url = str(info.get("url") or "")
            if req_type in ("image", "img", "font") and age > 3.0:
                continue
            if _IMAGE_EXT_RE.search(url) and age > 3.0:
                continue
            count += 1
        return count

    async def _probe_ui_readiness(self, browser: Any) -> dict[str, Any]:
        """Probe live document.readyState and non-ad pending resources via CDP + Network domain."""
        try:
            focus = getattr(browser, "agent_focus", None)
            if focus is None and hasattr(browser, "get_or_create_cdp_session"):
                focus = await asyncio.wait_for(
                    browser.get_or_create_cdp_session(focus=False), timeout=0.5
                )
            if not focus or not hasattr(focus, "cdp_client"):
                return {"ready_state": "unknown", "pending_request_count": -1}

            js_code = """
(function() {
    const readyState = (typeof document !== 'undefined' && document.readyState) ? String(document.readyState) : 'unknown';
    let pendingCount = 0;
    try {
        if (typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
            const now = performance.now();
            const resources = performance.getEntriesByType('resource') || [];
            const adDomains = [
                'doubleclick.net', 'googlesyndication.com', 'googletagmanager.com',
                'facebook.net', 'analytics', 'ads', 'tracking', 'pixel',
                'hotjar.com', 'clarity.ms', 'mixpanel.com', 'segment.com',
                'demdex.net', 'omtrdc.net', 'adobedtm.com', 'ensighten.com',
                'newrelic.com', 'nr-data.net', 'google-analytics.com',
                'connect.facebook.net', 'platform.twitter.com', 'platform.linkedin.com',
                '.cloudfront.net/image/', '.akamaized.net/image/',
                '/tracker/', '/collector/', '/beacon/', '/telemetry/', '/log/',
                '/events/', '/eventBatch', '/track.', '/metrics/'
            ];
            for (const entry of resources) {
                if (entry && entry.responseEnd === 0) {
                    const url = String(entry.name || '');
                    if (!url || url.startsWith('data:') || url.length > 500) continue;
                    if (adDomains.some(d => url.includes(d))) continue;
                    const loadingDuration = now - Number(entry.startTime || 0);
                    if (loadingDuration >= 10000 || loadingDuration < 0) continue;
                    const rType = String(entry.initiatorType || 'unknown').toLowerCase();
                    if (['img', 'image', 'icon', 'font'].includes(rType) && loadingDuration > 3000) continue;
                    if (/\\.(jpg|jpeg|png|gif|webp|svg|ico)(\\?|$)/i.test(url) && loadingDuration > 3000) continue;
                    pendingCount++;
                }
            }
        }
    } catch (e) {}
    return { ready_state: readyState, pending_request_count: pendingCount };
})()
"""
            ready_state = "unknown"
            js_pending_count = -1
            try:
                res = await asyncio.wait_for(
                    focus.cdp_client.send.Runtime.evaluate(
                        params={"expression": js_code, "returnByValue": True},
                        session_id=getattr(focus, "session_id", None),
                    ),
                    timeout=0.5,
                )
                if res and not res.get("exceptionDetails"):
                    val = (res.get("result") or {}).get("value")
                    if isinstance(val, dict):
                        ready_state = str(val.get("ready_state") or "unknown")
                        raw_js_count = val.get("pending_request_count", 0)
                        js_pending_count = (
                            raw_js_count
                            if isinstance(raw_js_count, int)
                            else int(raw_js_count)
                        )
            except Exception as exc:
                logger.debug("UI readiness JS probe failed: %s", exc)

            cdp_pending = self._count_cdp_inflight_requests(
                getattr(focus, "session_id", None)
            )
            pending_count = (
                max(js_pending_count, cdp_pending)
                if js_pending_count >= 0
                else cdp_pending
            )
            return {
                "ready_state": ready_state,
                "pending_request_count": pending_count,
            }
        except Exception as exc:
            logger.debug("UI readiness probe failed: %s", exc)
        return {"ready_state": "unknown", "pending_request_count": -1}

    async def _wait_for_ui_settle(self, browser: Any, settle_ms: int) -> int:
        clamped_ms = max(0, min(5000, int(settle_ms)))
        if clamped_ms <= 0:
            return 0
        loop = asyncio.get_running_loop()
        start = loop.time()
        deadline = start + (clamped_ms / 1000.0)
        while True:
            probe = await self._probe_ui_readiness(browser)
            if (
                probe.get("ready_state") == "complete"
                and probe.get("pending_request_count") == 0
            ):
                break
            remaining = deadline - loop.time()
            if remaining <= 0:
                break
            await asyncio.sleep(min(0.1, remaining))
        return max(0, int(round((loop.time() - start) * 1000)))

    def _is_linux_shared_cdp_mode(self) -> bool:
        return platform.system() == "Linux" and bool(self._shared_cdp_url())

    def _shared_cdp_url(self) -> Optional[str]:
        configured_cdp_url = (
            getattr(config.browser_config, "cdp_url", None)
            if config.browser_config
            else None
        )
        return configured_cdp_url or os.getenv("BROWSER_CDP_URL")

    async def _ensure_linux_shared_chromium(self) -> bool:
        if not self._is_linux_shared_cdp_mode():
            return False

        cdp_url = self._shared_cdp_url()
        if not cdp_url:
            return False

        if await asyncio.to_thread(_cdp_version_ready, cdp_url):
            return False

        async with _get_global_chromium_start_lock():
            if await asyncio.to_thread(_cdp_version_ready, cdp_url):
                return False

            launcher = _persistent_chromium_launcher()
            if launcher is None:
                raise RuntimeError(
                    "Linux shared Chromium is not reachable and launch-persistent-chromium.sh was not found"
                )

            parsed = urlparse(cdp_url)
            host = parsed.hostname or "127.0.0.1"
            port = parsed.port or 35427
            logs_dir = Path(os.getenv("NOCA_LOG_DIR", str(_package_root() / "logs")))
            logs_dir.mkdir(parents=True, exist_ok=True)
            log_path = logs_dir / "chromium-recovery.log"

            # Imported here: the service module is also loaded without the repository root on sys.path.
            from service_child_env import host_child_environment

            env = host_child_environment()
            env["NO_PROXY"] = "127.0.0.1,localhost"
            env["no_proxy"] = "127.0.0.1,localhost"

            logger.warning(
                "Linux shared Chromium at %s is not reachable; relaunching with %s",
                cdp_url,
                launcher,
            )
            with open(log_path, "ab") as log_file:
                subprocess.Popen(
                    [
                        str(launcher),
                        f"--remote-debugging-address={host}",
                        f"--remote-debugging-port={port}",
                        "about:blank",
                    ],
                    stdout=log_file,
                    stderr=subprocess.STDOUT,
                    env=env,
                    start_new_session=True,
                )

            for _ in range(30):
                if await asyncio.to_thread(_cdp_version_ready, cdp_url):
                    logger.info("Linux shared Chromium recovered at %s", cdp_url)
                    return True
                await asyncio.sleep(1)

            raise RuntimeError(
                f"Linux shared Chromium did not become ready at {cdp_url}; see {log_path}"
            )

    async def _ensure_session_tab_focus(self, browser: Browser) -> None:
        """Linux shared-CDP mode: keep one owned tab per API session."""
        if not self._is_linux_shared_cdp_mode():
            return

        async with _get_global_cdp_tab_lock():
            state = await browser.get_browser_state_summary()
            tabs = state.tabs if hasattr(state, "tabs") and state.tabs else []
            tab_ids = {tab.target_id for tab in tabs}

            # Reuse session tab if it still exists, else allocate a new one.
            target_id = self.session_target_id if self.session_target_id in tab_ids else None
            if target_id is None:
                cdp_session = await browser.get_or_create_cdp_session()
                cdp_client = cdp_session.cdp_client
                create_result = await cdp_client.send_raw(
                    "Target.createTarget", {"url": "about:blank"}
                )
                target_id = create_result.get("targetId")
                if not target_id:
                    raise RuntimeError("Failed to allocate session tab")
                logger.info(
                    f"Session {self.session_id}: allocated tab {target_id[-6:]}"
                )

            await browser.get_or_create_cdp_session(target_id=target_id, focus=True)
            self.session_target_id = target_id

    async def _ensure_browser(self):
        if self._disposed:
            raise RuntimeError("Session has been cleaned up")

        recovered_shared_chromium = await self._ensure_linux_shared_chromium()
        if self._disposed:
            raise RuntimeError("Session has been cleaned up")

        if recovered_shared_chromium and self.browser is not None:
            logger.info(
                "Discarding stale browser object after shared Chromium relaunch"
            )
            self.browser = None
            self.session_target_id = None

        if self.browser is None:
            browser_config_kwargs = {
                "headless": False,
                "disable_security": True,
                "keep_alive": False,
            }

            browser_root = os.getenv("NOCA_BROWSER_ROOT")
            if not browser_root:
                browser_root = (
                    r"C:\noca-browsers"
                    if platform.system() == "Windows"
                    else str(Path.home() / ".noca-browsers")
                )
            persistent_profile_dir = Path(
                os.getenv("BROWSER_USER_DATA_DIR")
                or str(Path(browser_root) / "profile" / "default")
            )

            # Linux persistent profile mode is fragile when connecting through CDP.
            # In Linux CDP mode, let the external Chromium process own profile lifecycle.
            linux_cdp_mode = self._is_linux_shared_cdp_mode()
            if linux_cdp_mode:
                logger.info(
                    "Linux CDP mode detected; skipping local user_data_dir to avoid profile lock contention"
                )
            else:
                browser_config_kwargs["user_data_dir"] = str(persistent_profile_dir)
                logger.info(
                    f"Using persistent profile directory: {persistent_profile_dir}"
                )

            # Set downloads path if specified
            if self.downloads_path:
                browser_config_kwargs["downloads_path"] = self.downloads_path
                logger.info(f"Using downloads_path: {self.downloads_path}")
            else:
                # Use a default downloads path in the persistent profile directory
                default_downloads_path = persistent_profile_dir / "downloads"
                browser_config_kwargs["downloads_path"] = str(default_downloads_path)
                logger.info(
                    f"Using default downloads_path: {default_downloads_path}"
                )

            if config.browser_config:
                browser_attrs = [
                    "headless",
                    "disable_security",
                    "bypass_csp",
                    "extra_chromium_args",
                    "executable_path",
                    "user_data_dir",
                    "wss_url",
                    "cdp_url",
                    "downloads_path",
                    "minimum_wait_page_load_time",
                    "wait_for_network_idle_page_load_time",
                    "wait_between_actions",
                ]

                for attr in browser_attrs:
                    value = getattr(config.browser_config, attr, None)
                    if value is not None:
                        if attr == "user_data_dir" and linux_cdp_mode:
                            logger.info(
                                "Ignoring configured user_data_dir in Linux CDP mode"
                            )
                            continue
                        if not isinstance(value, list) or value:
                            browser_config_kwargs[attr] = value

            # Add session-specific browser_args to extra_chromium_args
            if self.browser_args:
                existing_args = browser_config_kwargs.get("extra_chromium_args", [])
                if not isinstance(existing_args, list):
                    existing_args = []
                browser_config_kwargs["extra_chromium_args"] = (
                    existing_args + self.browser_args
                )
                logger.info(
                    f"Added browser_args to extra_chromium_args: {self.browser_args}"
                )
            elif "extra_chromium_args" not in browser_config_kwargs:
                # Ensure extra_chromium_args is always a list if not set
                browser_config_kwargs["extra_chromium_args"] = []

            # On Linux, prefer host Chromium. The packaged service does not bundle
            # Playwright browser binaries.
            if (
                platform.system() == "Linux"
                and not linux_cdp_mode
                and "executable_path" not in browser_config_kwargs
            ):
                browser_config_kwargs["chromium_sandbox"] = False
                linux_chromium_paths = [
                    "/usr/bin/chromium-browser",
                    "/usr/bin/chromium",
                    "/usr/bin/google-chrome",
                    "/usr/bin/google-chrome-stable",
                ]
                for chromium_path in linux_chromium_paths:
                    if Path(chromium_path).exists():
                        browser_config_kwargs["executable_path"] = chromium_path
                        logger.info(f"Linux: using system Chromium at {chromium_path}")
                        break
                else:
                    logger.warning(
                        "Linux: no system Chromium found at known paths; "
                        "falling back to browser-use default executable resolution. "
                        "Provision Chromium or set BROWSER_EXECUTABLE_PATH."
                    )

            # Debug output
            logger.info(f"Browser config kwargs: {browser_config_kwargs}")
            logger.info(
                f"CDP URL from config: {getattr(config.browser_config, 'cdp_url', None)}"
            )

            # Create browser profile with configuration
            # Map some parameters that may have different names in BrowserProfile
            profile_kwargs = {}

            # Map browser_config_kwargs to BrowserProfile parameters
            param_mapping = {
                "headless": "headless",
                "disable_security": "disable_security",
                "bypass_csp": "bypass_csp",
                "user_data_dir": "user_data_dir",
                "downloads_path": "downloads_path",
                "executable_path": "executable_path",
                "profile_directory": "profile_directory",
                "cdp_url": "cdp_url",
                "wss_url": "wss_url",
                "extra_chromium_args": "args",
                "chromium_sandbox": "chromium_sandbox",
                "keep_alive": "keep_alive",
                "minimum_wait_page_load_time": "minimum_wait_page_load_time",
                "wait_for_network_idle_page_load_time": "wait_for_network_idle_page_load_time",
                "wait_between_actions": "wait_between_actions",
            }

            for old_key, new_key in param_mapping.items():
                if old_key in browser_config_kwargs:
                    profile_kwargs[new_key] = browser_config_kwargs[old_key]

            profile_kwargs.setdefault(
                "minimum_wait_page_load_time",
                _get_env_float("NOCA_MINIMUM_WAIT_PAGE_LOAD_TIME", 0.05),
            )
            profile_kwargs.setdefault(
                "wait_for_network_idle_page_load_time",
                _get_env_float("NOCA_WAIT_FOR_NETWORK_IDLE_PAGE_LOAD_TIME", 0.1),
            )
            profile_kwargs.setdefault(
                "wait_between_actions",
                _get_env_float("NOCA_WAIT_BETWEEN_ACTIONS", 0.05),
            )

            # In Linux CDP mode, do not pass launch-only options that can trigger
            # profile contention with the external persistent Chromium process.
            if linux_cdp_mode:
                for key in ("user_data_dir", "executable_path", "chromium_sandbox"):
                    profile_kwargs.pop(key, None)

            logger.info(f"Browser profile kwargs: {profile_kwargs}")
            profile = BrowserProfile(**profile_kwargs)
            self.browser = Browser(browser_profile=profile)

            # Debug: Log available methods and attributes
            logger.info(f"Browser object type: {type(self.browser)}")
            logger.info(
                f"Browser methods: {[method for method in dir(self.browser) if not method.startswith('_')]}"
            )

            # Start the browser session
            await self.browser.start()
            logger.info("Browser session started successfully")

            # Drain startup TabCreatedEvents and disable PopupsWatchdog before attaching our handler.
            event_bus = getattr(self.browser, "event_bus", None)
            if event_bus is not None:
                wait_idle = getattr(event_bus, "wait_until_idle", None) or getattr(
                    event_bus, "wait_for_idle", None
                )
                if callable(wait_idle):
                    try:
                        await wait_idle(timeout=2.0)
                    except Exception:
                        pass
            self._ensure_dialog_handlers(self.browser)
            await self._ensure_network_enabled(self.browser)

        # In Linux shared-CDP mode, ensure this session always has a valid focused tab.
        await self._ensure_session_tab_focus(self.browser)
        self._ensure_dialog_handlers(self.browser)
        await self._ensure_network_enabled(self.browser)
        return self.browser

    async def _dispatch_event(
        self,
        browser: Any,
        event: Any,
        *,
        raise_if_any: bool = True,
        raise_if_none: bool = False,
    ) -> Any:
        dispatched = browser.event_bus.dispatch(event)
        if inspect.isawaitable(dispatched):
            dispatched = await dispatched
        target = dispatched if hasattr(dispatched, "event_result") else event
        return await target.event_result(
            raise_if_any=raise_if_any, raise_if_none=raise_if_none
        )

    async def go_to_url(
        self,
        url: str,
        dialog_action: Optional[str] = None,
        dialog_prompt_text: Optional[str] = None,
    ) -> BrowserOpsResult:
        async with self.lock:
            if not url:
                return BrowserOpsResult(status_code=422, error="URL is required")
            before_seq, prev_policy, prev_prompt = self._begin_dialog_scope(
                dialog_action, dialog_prompt_text
            )
            try:
                try:
                    browser = await self._ensure_browser()
                except Exception as e:
                    logger.error(f"Error navigating to URL: {e}")
                    return BrowserOpsResult(error=str(e))
                try:
                    navigate_event = NavigateToUrlEvent(url=url)
                    await self._dispatch_event(
                        browser, navigate_event, raise_if_any=True, raise_if_none=False
                    )
                    await self._flush_pending_dialogs()
                    return BrowserOpsResult(
                        output=f"Navigated to {url}",
                        dialogs=self._dialogs_since(before_seq),
                    )
                except Exception as e:
                    logger.error(f"Error navigating to URL: {e}")
                    await self._flush_pending_dialogs()
                    # Chrome refusing the URL itself is a client error, not a service failure.
                    invalid = "Cannot navigate to invalid URL" in str(e)
                    return BrowserOpsResult(
                        status_code=422 if invalid else 500,
                        error=str(e),
                        dialogs=self._dialogs_since(before_seq),
                    )
            finally:
                self._end_dialog_scope(prev_policy, prev_prompt)

    async def go_back(
        self,
        dialog_action: Optional[str] = None,
        dialog_prompt_text: Optional[str] = None,
    ) -> BrowserOpsResult:
        async with self.lock:
            before_seq, prev_policy, prev_prompt = self._begin_dialog_scope(
                dialog_action, dialog_prompt_text
            )
            try:
                browser = await self._ensure_browser()
                go_back_event = GoBackEvent()
                await self._dispatch_event(
                    browser, go_back_event, raise_if_any=True, raise_if_none=False
                )
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    output="Navigated back",
                    dialogs=self._dialogs_since(before_seq),
                )
            except Exception as e:
                logger.error(f"Error going back: {e}")
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    error=str(e),
                    dialogs=self._dialogs_since(before_seq),
                )
            finally:
                self._end_dialog_scope(prev_policy, prev_prompt)

    async def refresh(
        self,
        dialog_action: Optional[str] = None,
        dialog_prompt_text: Optional[str] = None,
    ) -> BrowserOpsResult:
        async with self.lock:
            before_seq, prev_policy, prev_prompt = self._begin_dialog_scope(
                dialog_action, dialog_prompt_text
            )
            try:
                browser = await self._ensure_browser()
                refresh_event = RefreshEvent()
                await self._dispatch_event(
                    browser, refresh_event, raise_if_any=True, raise_if_none=False
                )
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    output="Refreshed current page",
                    dialogs=self._dialogs_since(before_seq),
                )
            except Exception as e:
                logger.error(f"Error refreshing page: {e}")
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    error=str(e),
                    dialogs=self._dialogs_since(before_seq),
                )
            finally:
                self._end_dialog_scope(prev_policy, prev_prompt)

    async def _handle_download_async(self, download_task, download_id, initial_files):
        """Handle download completion asynchronously."""
        try:
            # Update status to in_progress
            if download_id in self.active_downloads:
                self.active_downloads[download_id]["status"] = "in_progress"

            # Wait for the download click to complete (this just initiates the download)
            path = await download_task
            if path:
                self.active_downloads[download_id].update(
                    status="completed", path=str(path),
                    completed_at=asyncio.get_event_loop().time(),
                )
                return

            # The click is done, but now we need to monitor for the actual file download
            await self._monitor_download_completion(download_id, initial_files)

        except Exception as e:
            self.active_downloads[download_id] = {
                **self.active_downloads.get(download_id, {}),  # Preserve original info
                "status": "failed",
                "error": str(e),
                "failed_at": asyncio.get_event_loop().time(),
            }
            logger.error(f"Download {download_id} failed: {e}")

    async def _monitor_download_completion(self, download_id, initial_files):
        """Monitor for actual download completion."""
        browser = await self._ensure_browser()
        max_wait_time = 300  # 5 minutes max wait
        check_interval = 2  # Check every 2 seconds
        elapsed_time = 0

        while elapsed_time < max_wait_time:
            await asyncio.sleep(check_interval)
            elapsed_time += check_interval

            # Check for new downloaded files
            current_files = set(getattr(browser, "downloaded_files", []))
            new_files = current_files - initial_files

            if new_files:
                # Found a new downloaded file
                path = list(new_files)[-1]  # Get the most recent
                self.active_downloads[download_id] = {
                    **self.active_downloads[download_id],
                    "status": "completed",
                    "path": str(path),
                    "completed_at": asyncio.get_event_loop().time(),
                }
                logger.info(f"Download {download_id} completed: {path}")
                return

            # Update the download as still in progress
            if download_id in self.active_downloads:
                self.active_downloads[download_id]["status"] = "in_progress"

        # A timeout without an observed file is not a completed download.
        self.active_downloads[download_id] = {
            **self.active_downloads[download_id],
            "status": "failed",
            "error": "Timed out waiting for the downloaded file",
            "failed_at": asyncio.get_event_loop().time(),
        }
        logger.warning(
            f"Download {download_id} timed out without an observed file"
        )

    async def click_element(
        self,
        index: int,
        dialog_action: Optional[str] = None,
        dialog_prompt_text: Optional[str] = None,
    ) -> BrowserOpsResult:
        async with self.lock:
            before_seq, prev_policy, prev_prompt = self._begin_dialog_scope(
                dialog_action, dialog_prompt_text
            )
            try:
                browser = await self._ensure_browser()
                element = await browser.get_dom_element_by_index(index)

                if not element:
                    await self._flush_pending_dialogs()
                    return BrowserOpsResult(
                        status_code=404,
                        error=f"Element with index {index} not found",
                        dialogs=self._dialogs_since(before_seq),
                    )

                # Check if the element might trigger a download by examining its attributes
                # We can get element info from the DOM element directly
                element_attrs = element.attributes or {}
                element_name = element.node_name.lower() if element.node_name else ""

                # Check if element has download-related attributes or looks like a download link
                has_download_attr = "download" in element_attrs
                is_link = element_name == "a"
                href = element_attrs.get("href", "")

                might_download = has_download_attr or (
                    is_link
                    and href
                    and any(
                        ext in href.lower()
                        for ext in [
                            ".pdf",
                            ".doc",
                            ".docx",
                            ".xls",
                            ".xlsx",
                            ".zip",
                            ".rar",
                            ".exe",
                            ".dmg",
                            ".pkg",
                        ]
                    )
                )

                if might_download:
                    # Start download asynchronously
                    download_id = f"download_{self.session_id}_{int(asyncio.get_event_loop().time() * 1000)}"
                    initial_files = set(getattr(browser, "downloaded_files", []))

                    # Create a task for the download
                    download_task = asyncio.create_task(
                        self._perform_download_click(browser, element)
                    )

                    # Track the download
                    self.active_downloads[download_id] = {
                        "status": "started",
                        "started_at": asyncio.get_event_loop().time(),
                        "element_info": {
                            "tagName": element_name.upper(),
                            "href": href,
                            "hasDownloadAttr": has_download_attr,
                            "isLink": is_link,
                            "attributes": element_attrs,
                        },
                    }

                    # Start background task to handle download completion
                    completion_task = asyncio.create_task(
                        self._handle_download_async(download_task, download_id, initial_files)
                    )
                    self.active_downloads[download_id]["_task"] = completion_task
                    completion_task.add_done_callback(
                        lambda task: self.active_downloads.get(download_id, {}).pop("_task", None)
                    )

                    await self._flush_pending_dialogs()
                    return BrowserOpsResult(
                        output=f"Clicked element with index {index} - Download initiated (ID: {download_id})",
                        dialogs=self._dialogs_since(before_seq),
                    )
                else:
                    # Regular click without download
                    downloads_before = _download_snapshot(browser)
                    click_event = ClickElementEvent(
                        node=element, event_timeout=_get_click_timeout()
                    )
                    try:
                        result = await self._dispatch_event(
                            browser, click_event, raise_if_any=True, raise_if_none=False
                        )
                    except TimeoutError:
                        # browser-use 0.11 can finish a link download without waking the
                        # click handler, which then times out; the click still worked.
                        new_files = _new_downloads(browser, downloads_before)
                        if not new_files:
                            raise
                        await self._flush_pending_dialogs()
                        return BrowserOpsResult(
                            output=f"Clicked element with index {index} - Downloaded file to {new_files[0]}",
                            dialogs=self._dialogs_since(before_seq),
                        )

                    output = f"Clicked element with index {index}"
                    # Check if the event result indicates a download occurred anyway
                    if result and isinstance(result, dict) and result.get("path"):
                        output += f" - Downloaded file to {result['path']}"

                    await self._flush_pending_dialogs()
                    return BrowserOpsResult(
                        output=output,
                        dialogs=self._dialogs_since(before_seq),
                    )
            except Exception as e:
                logger.error(f"Error clicking element: {e}")
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    error=str(e),
                    dialogs=self._dialogs_since(before_seq),
                )
            finally:
                self._end_dialog_scope(prev_policy, prev_prompt)

    async def _perform_download_click(self, browser, element):
        """Perform the actual download click operation."""
        try:
            # Use ClickElementEvent for browser-use 0.7.0
            click_event = ClickElementEvent(
                node=element, event_timeout=_get_click_timeout()
            )
            result = await self._dispatch_event(
                browser, click_event, raise_if_any=True, raise_if_none=False
            )
            return result.get("path") if result and isinstance(result, dict) else None
        except Exception as e:
            logger.error(f"Download click failed: {e}")
            raise

    async def get_download_status(self, download_id: str) -> BrowserOpsResult:
        """Get status of a specific download from browser session."""
        try:
            browser = await self._ensure_browser()

            # Check active downloads from watchdog first
            if browser._downloads_watchdog and hasattr(
                browser._downloads_watchdog, "_active_downloads"
            ):
                active_downloads = browser._downloads_watchdog._active_downloads
                if download_id in active_downloads:
                    download_obj = active_downloads[download_id]
                    return BrowserOpsResult(
                        output={
                            "id": download_id,
                            "status": "in_progress",
                            "url": getattr(download_obj, "url", "unknown"),
                            "suggested_filename": getattr(
                                download_obj, "suggested_filename", "unknown"
                            ),
                            "automatic": True,
                        }
                    )

            # Check completed downloads
            downloads = getattr(browser, "downloaded_files", [])

            # Parse download_id to get index for completed downloads
            if download_id.startswith("session_download_"):
                try:
                    index = int(download_id.replace("session_download_", ""))
                    if 0 <= index < len(downloads):
                        download_path = downloads[index]
                        return BrowserOpsResult(
                            output={
                                "id": download_id,
                                "path": str(download_path),
                                "status": "completed",
                                "automatic": True,
                                "file_name": Path(download_path).name
                                if download_path
                                else "unknown",
                            }
                        )
                    else:
                        return BrowserOpsResult(
                            error=f"Download {download_id} not found", status_code=404
                        )
                except ValueError:
                    return BrowserOpsResult(
                        error=f"Invalid download ID format: {download_id}"
                    )

            # Check by filename in completed downloads
            for i, download_path in enumerate(downloads):
                file_name = Path(download_path).name
                if download_id == file_name or download_id == f"session_download_{i}":
                    return BrowserOpsResult(
                        output={
                            "id": f"session_download_{i}",
                            "path": str(download_path),
                            "status": "completed",
                            "automatic": True,
                            "file_name": file_name,
                        }
                    )

            # Check legacy active_downloads for backward compatibility
            download_info = self.active_downloads.get(download_id)
            if download_info:
                return BrowserOpsResult(
                    output={key: value for key, value in download_info.items() if key != "_task"}
                )

            return BrowserOpsResult(error=f"Download {download_id} not found", status_code=404)
        except Exception as e:
            logger.error(f"Error getting download status: {e}")
            return BrowserOpsResult(error=str(e))

    async def get_all_downloads(self) -> BrowserOpsResult:
        """Get all downloads tracked by the browser session."""
        try:
            browser = await self._ensure_browser()
            all_downloads = []
            seen_paths = set()

            # Get active downloads from watchdog
            if browser._downloads_watchdog and hasattr(
                browser._downloads_watchdog, "_active_downloads"
            ):
                active_downloads = browser._downloads_watchdog._active_downloads
                for download_id, download_obj in active_downloads.items():
                    all_downloads.append(
                        {
                            "id": download_id,
                            "status": "in_progress",
                            "url": getattr(download_obj, "url", "unknown"),
                            "suggested_filename": getattr(
                                download_obj, "suggested_filename", "unknown"
                            ),
                            "automatic": True,
                        }
                    )

            # Get completed downloads from browser session (prefer legacy if more detailed)
            downloads = getattr(browser, "downloaded_files", [])
            for i, download_path in enumerate(downloads):
                str_path = str(download_path)
                seen_paths.add(str_path)

                # Check if this download has more detailed info in legacy tracking
                legacy_match = None
                for download_id, download_info in self.active_downloads.items():
                    if download_info.get("path") == str_path:
                        legacy_match = (download_id, download_info)
                        break

                if legacy_match:
                    # Use legacy tracking with more details
                    download_id, download_info = legacy_match
                    all_downloads.append({
                        "id": download_id,
                        **{key: value for key, value in download_info.items() if key != "_task"},
                    })
                else:
                    # Use basic browser session tracking
                    all_downloads.append(
                        {
                            "id": f"session_download_{i}",
                            "path": str_path,
                            "status": "completed",
                            "automatic": True,
                            "file_name": Path(download_path).name
                            if download_path
                            else "unknown",
                        }
                    )

            # Include remaining legacy downloads not already included
            for download_id, download_info in self.active_downloads.items():
                download_path = download_info.get("path")
                if download_path not in seen_paths:
                    all_downloads.append({
                        "id": download_id,
                        **{key: value for key, value in download_info.items() if key != "_task"},
                    })

            return BrowserOpsResult(output=all_downloads)
        except Exception as e:
            logger.error(f"Error getting all downloads: {e}")
            return BrowserOpsResult(error=str(e))

    async def input_text(
        self,
        index: int,
        text: str,
        dialog_action: Optional[str] = None,
        dialog_prompt_text: Optional[str] = None,
    ) -> BrowserOpsResult:
        async with self.lock:
            before_seq, prev_policy, prev_prompt = self._begin_dialog_scope(
                dialog_action, dialog_prompt_text
            )
            try:
                browser = await self._ensure_browser()
                element = await browser.get_dom_element_by_index(index)

                if not element:
                    await self._flush_pending_dialogs()
                    return BrowserOpsResult(
                        status_code=404,
                        error=f"Element with index {index} not found",
                        dialogs=self._dialogs_since(before_seq),
                    )

                # Use TypeTextEvent for browser-use 0.7.0
                type_event = TypeTextEvent(node=element, text=text)

                await self._dispatch_event(
                    browser, type_event, raise_if_any=True, raise_if_none=False
                )
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    output=f"Inputted {text} to element with index {index}",
                    dialogs=self._dialogs_since(before_seq),
                )

            except Exception as e:
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    error=str(e),
                    dialogs=self._dialogs_since(before_seq),
                )
            finally:
                self._end_dialog_scope(prev_policy, prev_prompt)

    async def send_key(
        self,
        key: str,
        dialog_action: Optional[str] = None,
        dialog_prompt_text: Optional[str] = None,
    ) -> BrowserOpsResult:
        allowed_keys = {
            "enter": ("Enter", "Enter", 13, "\r"),
            "return": ("Enter", "Enter", 13, "\r"),
            "tab": ("Tab", "Tab", 9, None),
            "escape": ("Escape", "Escape", 27, None),
            "esc": ("Escape", "Escape", 27, None),
            "backspace": ("Backspace", "Backspace", 8, None),
            "delete": ("Delete", "Delete", 46, None),
            "space": (" ", "Space", 32, " "),
            "arrowup": ("ArrowUp", "ArrowUp", 38, None),
            "arrowdown": ("ArrowDown", "ArrowDown", 40, None),
            "arrowleft": ("ArrowLeft", "ArrowLeft", 37, None),
            "arrowright": ("ArrowRight", "ArrowRight", 39, None),
            "home": ("Home", "Home", 36, None),
            "end": ("End", "End", 35, None),
        }
        norm = str(key or "").strip().lower()
        spec = allowed_keys.get(norm)
        if spec is None:
            return BrowserOpsResult(
                status_code=400,
                error=f"Unsupported key: {key}. Allowed: Enter, Tab, Escape, Backspace, Delete, Space, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Home, End",
            )
        cdp_key, code, vk, text_char = spec
        async with self.lock:
            before_seq, prev_policy, prev_prompt = self._begin_dialog_scope(
                dialog_action, dialog_prompt_text
            )
            try:
                browser = await self._ensure_browser()
                focus = getattr(browser, "agent_focus", None)
                if focus is None and hasattr(browser, "get_or_create_cdp_session"):
                    focus = await browser.get_or_create_cdp_session()
                if not focus or not hasattr(focus, "cdp_client"):
                    raise RuntimeError("CDP client not available for send_key")
                client, session_id = focus.cdp_client, getattr(focus, "session_id", None)
                await client.send.Page.bringToFront(session_id=session_id)
                down_params = {
                    "type": "rawKeyDown",
                    "key": cdp_key,
                    "code": code,
                    "windowsVirtualKeyCode": vk,
                    "nativeVirtualKeyCode": vk,
                }
                if text_char is not None:
                    down_params["text"] = text_char
                    down_params["unmodifiedText"] = text_char
                await client.send.Input.dispatchKeyEvent(params=down_params, session_id=session_id)
                if text_char is not None:
                    await client.send.Input.dispatchKeyEvent(
                        params={"type": "char", "text": text_char, "unmodifiedText": text_char},
                        session_id=session_id,
                    )
                await client.send.Input.dispatchKeyEvent(
                    params={
                        "type": "keyUp",
                        "key": cdp_key,
                        "code": code,
                        "windowsVirtualKeyCode": vk,
                        "nativeVirtualKeyCode": vk,
                    },
                    session_id=session_id,
                )
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    output=f"Pressed key {cdp_key}",
                    dialogs=self._dialogs_since(before_seq),
                )
            except Exception as e:
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    error=str(e),
                    dialogs=self._dialogs_since(before_seq),
                )
            finally:
                self._end_dialog_scope(prev_policy, prev_prompt)

    async def _clipboard_evaluate(self, browser, expression):
        """Focus the owned tab and propagate JavaScript clipboard failures."""
        # browser-use 0.9 exposes the focused tab's session as agent_focus;
        # 0.11 (Linux) only hands it out through get_or_create_cdp_session().
        focus = getattr(browser, "agent_focus", None)
        if focus is None and hasattr(browser, "get_or_create_cdp_session"):
            focus = await browser.get_or_create_cdp_session()
        if not focus or not hasattr(focus, "cdp_client"):
            raise RuntimeError("CDP client not available for clipboard operation")
        client, session_id = focus.cdp_client, getattr(focus, "session_id", None)
        await client.send.Page.bringToFront(session_id=session_id)

        async def evaluate(code):
            result = await client.send.Runtime.evaluate(params={
                "expression": code, "awaitPromise": True,
                "returnByValue": True, "userGesture": True,
            }, session_id=session_id)
            if result.get("exceptionDetails"):
                detail = result["exceptionDetails"]
                message = detail.get("exception", {}).get("description") or detail.get("text", "JavaScript failed")
                raise RuntimeError(message)
            return result.get("result", {}).get("value")

        origin = await evaluate("location.origin")
        if isinstance(origin, str) and origin.startswith(("https://", "http://")):
            await client.send.Browser.grantPermissions(params={
                "origin": origin, "permissions": ["clipboardReadWrite", "clipboardSanitizedWrite"],
            })
        # Native window activation can finish after Page.bringToFront returns.
        for _ in range(20):
            if await evaluate("document.hasFocus()"):
                return await evaluate(expression)
            await asyncio.sleep(0.05)
        raise RuntimeError("Browser tab did not receive focus for clipboard operation")

    async def copy_element_text(
        self,
        index: int,
        dialog_action: Optional[str] = None,
        dialog_prompt_text: Optional[str] = None,
    ) -> BrowserOpsResult:
        async with self.lock:
            before_seq, prev_policy, prev_prompt = self._begin_dialog_scope(
                dialog_action, dialog_prompt_text
            )
            try:
                browser = await self._ensure_browser()
                element = await browser.get_dom_element_by_index(index)
                if not element:
                    await self._flush_pending_dialogs()
                    return BrowserOpsResult(
                        status_code=404,
                        error=f"Element with index {index} not found",
                        dialogs=self._dialogs_since(before_seq),
                    )
                text = element.get_all_children_text()
                if not text:
                    await self._flush_pending_dialogs()
                    return BrowserOpsResult(
                        status_code=422,
                        error=f"No text content found in element with index {index}",
                        dialogs=self._dialogs_since(before_seq),
                    )
                actual = await self._clipboard_evaluate(
                    browser,
                    f"(async () => {{ await navigator.clipboard.writeText({json.dumps(text)}); return await navigator.clipboard.readText(); }})()",
                )
                if actual != text:
                    await self._flush_pending_dialogs()
                    return BrowserOpsResult(
                        error="Clipboard verification did not match copied text",
                        dialogs=self._dialogs_since(before_seq),
                    )
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    output=f"Copied text from element {index}: {text[:100]}",
                    dialogs=self._dialogs_since(before_seq),
                )
            except Exception as error:
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    error=f"Failed to copy text to clipboard: {error}",
                    dialogs=self._dialogs_since(before_seq),
                )
            finally:
                self._end_dialog_scope(prev_policy, prev_prompt)

    async def paste_text(
        self,
        index: int,
        dialog_action: Optional[str] = None,
        dialog_prompt_text: Optional[str] = None,
    ) -> BrowserOpsResult:
        async with self.lock:
            before_seq, prev_policy, prev_prompt = self._begin_dialog_scope(
                dialog_action, dialog_prompt_text
            )
            try:
                browser = await self._ensure_browser()
                element = await browser.get_dom_element_by_index(index)
                if not element:
                    await self._flush_pending_dialogs()
                    return BrowserOpsResult(
                        status_code=404,
                        error=f"Element with index {index} not found",
                        dialogs=self._dialogs_since(before_seq),
                    )
                click = ClickElementEvent(
                    node=element, event_timeout=_get_click_timeout()
                )
                await self._dispatch_event(
                    browser, click, raise_if_any=True, raise_if_none=False
                )
                result = await self._clipboard_evaluate(browser, """
                    (async () => {
                        const el = document.activeElement;
                        if (!el || !['INPUT', 'TEXTAREA'].includes(el.tagName))
                            throw new Error('No active input element');
                        const text = await navigator.clipboard.readText();
                        el.value = text;
                        el.dispatchEvent(new Event('input', {bubbles: true}));
                        el.dispatchEvent(new Event('change', {bubbles: true}));
                        if (el.value !== text) throw new Error('Paste verification failed');
                        return text;
                    })()
                """)
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    output=f"Pasted to element {index}: {str(result)[:100]}",
                    dialogs=self._dialogs_since(before_seq),
                )
            except Exception as error:
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    error=f"Failed to paste: {error}",
                    dialogs=self._dialogs_since(before_seq),
                )
            finally:
                self._end_dialog_scope(prev_policy, prev_prompt)

    async def get_clipboard(self) -> BrowserOpsResult:
        async with self.lock:
            try:
                text = await self._clipboard_evaluate(await self._ensure_browser(), "navigator.clipboard.readText()")
                return BrowserOpsResult(output=f"Clipboard content: '{text}'" if text else "Clipboard is empty")
            except Exception as error:
                return BrowserOpsResult(error=f"Failed to read clipboard: {error}")

    async def clear_clipboard(self) -> BrowserOpsResult:
        async with self.lock:
            try:
                actual = await self._clipboard_evaluate(await self._ensure_browser(),
                    "(async () => { await navigator.clipboard.writeText(''); return await navigator.clipboard.readText(); })()")
                if actual != "":
                    return BrowserOpsResult(error="Clipboard verification failed after clear")
                return BrowserOpsResult(output="Clipboard cleared")
            except Exception as error:
                return BrowserOpsResult(error=f"Failed to clear clipboard: {error}")

    async def scroll(
        self,
        scroll_x: Optional[int] = None,
        scroll_y: Optional[int] = None,
        dialog_action: Optional[str] = None,
        dialog_prompt_text: Optional[str] = None,
    ) -> BrowserOpsResult:
        async with self.lock:
            before_seq, prev_policy, prev_prompt = self._begin_dialog_scope(
                dialog_action, dialog_prompt_text
            )
            try:
                browser = await self._ensure_browser()
                sx = scroll_x or 0
                sy = scroll_y if scroll_y is not None else 500
                horizontal_direction = "right" if sx > 0 else "left"
                vertical_direction = "down" if sy > 0 else "up"

                # For page-level scrolling, set node=None to scroll the entire page
                scroll_event = ScrollEvent(
                    direction=vertical_direction.lower(),
                    amount=sy,
                    node=None,  # None means scroll the entire page
                )

                await self._dispatch_event(
                    browser, scroll_event, raise_if_any=True, raise_if_none=False
                )

                scroll_event = ScrollEvent(
                    direction=horizontal_direction.lower(),
                    amount=sx,
                    node=None,  # None means scroll the entire page
                )

                await self._dispatch_event(
                    browser, scroll_event, raise_if_any=True, raise_if_none=False
                )

                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    output=f"Scrolled {horizontal_direction} by {sx} and {vertical_direction} by {sy}",
                    dialogs=self._dialogs_since(before_seq),
                )
            except Exception as e:
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    error=str(e),
                    dialogs=self._dialogs_since(before_seq),
                )
            finally:
                self._end_dialog_scope(prev_policy, prev_prompt)

    async def get_page_content(
        self,
        dialog_action: Optional[str] = None,
        dialog_prompt_text: Optional[str] = None,
    ) -> BrowserOpsResult:
        async with self.lock:
            before_seq, prev_policy, prev_prompt = self._begin_dialog_scope(
                dialog_action, dialog_prompt_text
            )
            try:
                browser = await self._ensure_browser()

                # Get the browser state which contains DOM information by default
                state = await browser.get_browser_state_summary()

                await self._flush_pending_dialogs()
                # Get the DOM content from the state
                if hasattr(state, "dom_state") and state.dom_state:
                    # Use the LLM representation which is already formatted for readability
                    content = state.dom_state.llm_representation()
                    content = BeautifulSoup(clean(content), "lxml").text

                    return BrowserOpsResult(
                        output=content,
                        dialogs=self._dialogs_since(before_seq),
                    )
                else:
                    return BrowserOpsResult(
                        output="No content available",
                        dialogs=self._dialogs_since(before_seq),
                    )

            except Exception as e:
                logger.error(f"Error getting page content: {e}")
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    error=str(e),
                    dialogs=self._dialogs_since(before_seq),
                )
            finally:
                self._end_dialog_scope(prev_policy, prev_prompt)

    async def screenshot(self) -> BrowserOpsResult:
        async with self.lock:
            try:
                browser = await self._ensure_browser()
                # Get screenshot via browser state summary
                state = await browser.get_browser_state_summary(include_screenshot=True)
                screenshot_base64 = (
                    state.screenshot
                    if hasattr(state, "screenshot") and state.screenshot
                    else None
                )

                return BrowserOpsResult(
                    output="Screenshot captured", screenshot=screenshot_base64
                )
            except Exception as e:
                logger.error(f"Error taking screenshot: {e}")
                return BrowserOpsResult(error=str(e))

    async def get_current_state(
        self,
        settle_ms: Optional[int] = None,
        dialog_action: Optional[str] = None,
        dialog_prompt_text: Optional[str] = None,
    ) -> BrowserOpsResult:
        async with self.lock:
            before_seq, prev_policy, prev_prompt = self._begin_dialog_scope(
                dialog_action, dialog_prompt_text
            )
            try:
                browser = await self._ensure_browser()

                clamped_settle_ms = (
                    max(0, min(5000, int(settle_ms)))
                    if settle_ms is not None
                    else 0
                )
                settle_elapsed_ms = 0
                if clamped_settle_ms > 0:
                    settle_elapsed_ms = await self._wait_for_ui_settle(
                        browser, clamped_settle_ms
                    )

                # Use the direct method instead of event - include screenshot in state
                state = await browser.get_browser_state_summary(include_screenshot=True)

                # Always probe live CDP readiness after capture so state_settled is truthful.
                probe = await self._probe_ui_readiness(browser)
                ready_state = str(probe.get("ready_state") or "unknown")
                pending_request_count = int(probe.get("pending_request_count", -1))
                state_settled = bool(
                    ready_state == "complete" and pending_request_count == 0
                )

                # Screenshot is already included in the state
                screenshot = (
                    state.screenshot
                    if hasattr(state, "screenshot") and state.screenshot
                    else None
                )

                # Get current target ID
                agent_focus = getattr(browser, "agent_focus", None)
                current_target_id = agent_focus.target_id if agent_focus else None

                # Create a viewport_info dictionary if it doesn't exist
                viewport_height = 0
                if hasattr(state, "page_info") and state.page_info:
                    viewport_height = state.page_info.viewport_height

                await self._flush_pending_dialogs()
                state_info = {
                    "url": state.url,
                    "title": state.title,
                    "tabs": [tab.model_dump() for tab in state.tabs],
                    "current_target_id": current_target_id,
                    "help": "[0], [1], [2], etc., represent clickable indices corresponding to the elements listed. Clicking on these indices will navigate to or interact with the respective content behind them.",
                    "interactive_elements": (
                        state.dom_state.llm_representation()
                        if hasattr(state, "dom_state") and state.dom_state
                        else ""
                    ),
                    "scroll_info": {
                        "pixels_above": state.pixels_above,
                        "pixels_below": state.pixels_below,
                        "total_height": state.pixels_above
                        + state.pixels_below
                        + viewport_height,
                    },
                    "viewport_height": viewport_height,
                    "tab_count": len(state.tabs) if state.tabs else 0,
                    "ready_state": ready_state,
                    "pending_request_count": pending_request_count,
                    "state_settled": state_settled,
                    "settle_elapsed_ms": settle_elapsed_ms,
                    "recent_dialogs": [dict(entry) for entry in self.dialog_history[-10:]],
                }
                logger.info(f"State: {state_info}")

                return BrowserOpsResult(
                    status_code=200,
                    output=state_info,  # Return as dict for JSON serialization
                    screenshot=screenshot,
                    dialogs=self._dialogs_since(before_seq),
                )
            except Exception as e:
                logger.error(f"Error getting current state: {e}")
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    error=f"Failed to get current state: {str(e)}",
                    dialogs=self._dialogs_since(before_seq),
                )
            finally:
                self._end_dialog_scope(prev_policy, prev_prompt)

    async def get_dropdown_options(
        self,
        index: int,
        dialog_action: Optional[str] = None,
        dialog_prompt_text: Optional[str] = None,
    ) -> BrowserOpsResult:
        async with self.lock:
            before_seq, prev_policy, prev_prompt = self._begin_dialog_scope(
                dialog_action, dialog_prompt_text
            )
            try:
                browser = await self._ensure_browser()
                element = await browser.get_dom_element_by_index(index)
                if not element:
                    await self._flush_pending_dialogs()
                    return BrowserOpsResult(
                        status_code=404,
                        error=f"Element with index {index} not found",
                        dialogs=self._dialogs_since(before_seq),
                    )

                # Use GetDropdownOptionsEvent for browser-use 0.7.0
                dropdown_event = GetDropdownOptionsEvent(node=element)
                options = await self._dispatch_event(
                    browser, dropdown_event, raise_if_any=True, raise_if_none=True
                )
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    output=options,
                    dialogs=self._dialogs_since(before_seq),
                )
            except Exception as e:
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    error=f"Failed to get dropdown options: {str(e)}",
                    dialogs=self._dialogs_since(before_seq),
                )
            finally:
                self._end_dialog_scope(prev_policy, prev_prompt)

    async def get_element_value(
        self,
        index: int,
        dialog_action: Optional[str] = None,
        dialog_prompt_text: Optional[str] = None,
    ) -> BrowserOpsResult:
        async with self.lock:
            before_seq, prev_policy, prev_prompt = self._begin_dialog_scope(
                dialog_action, dialog_prompt_text
            )
            try:
                browser = await self._ensure_browser()
                element = await browser.get_dom_element_by_index(index)
                if not element:
                    await self._flush_pending_dialogs()
                    return BrowserOpsResult(
                        status_code=404,
                        error=f"Element with index {index} not found",
                        dialogs=self._dialogs_since(before_seq),
                    )

                if hasattr(browser, "cdp_client_for_node"):
                    cdp_session = await browser.cdp_client_for_node(element)
                else:
                    cdp_session = await browser.get_or_create_cdp_session()
                if not cdp_session or not hasattr(cdp_session, "cdp_client"):
                    raise RuntimeError("CDP session not available for get_element_value")

                session_id = getattr(cdp_session, "session_id", None)
                resolve_res = await asyncio.wait_for(
                    cdp_session.cdp_client.send.DOM.resolveNode(
                        params={"backendNodeId": element.backend_node_id},
                        session_id=session_id,
                    ),
                    timeout=5.0,
                )
                object_id = (resolve_res.get("object") or {}).get("objectId")
                if not object_id:
                    await self._flush_pending_dialogs()
                    return BrowserOpsResult(
                        status_code=404,
                        error=f"Element with index {index} could not be resolved in DOM",
                        dialogs=self._dialogs_since(before_seq),
                    )

                js_fn = """
function() {
    const el = this;
    const tagName = (el.tagName || '').toLowerCase();
    const rawType = typeof el.type === 'string' ? el.type : (el.getAttribute ? (el.getAttribute('type') || '') : '');
    const inputType = rawType ? String(rawType).toLowerCase() : null;
    const autocomplete = el.getAttribute ? String(el.getAttribute('autocomplete') || '').trim().toLowerCase() : '';
    const isSensitive = (tagName === 'input' && inputType === 'password') || autocomplete === 'current-password' || autocomplete === 'new-password';
    const disabled = Boolean(el.disabled || (el.getAttribute && el.getAttribute('aria-disabled') === 'true'));
    const readOnly = ('readOnly' in el) ? Boolean(el.readOnly) : null;
    let checked = null;
    if (tagName === 'input' && (inputType === 'checkbox' || inputType === 'radio' || 'checked' in el)) {
        checked = Boolean(el.checked);
    }
    let rawValue = null;
    if (!isSensitive) {
        if (tagName === 'select') {
            if (el.multiple && el.selectedOptions) {
                rawValue = Array.from(el.selectedOptions).map(o => o.value).join(',');
            } else if ('value' in el && el.value !== undefined && el.value !== null) {
                rawValue = String(el.value);
            } else if (el.selectedIndex >= 0 && el.options && el.options[el.selectedIndex]) {
                rawValue = String(el.options[el.selectedIndex].value);
            }
        } else if (el.isContentEditable) {
            rawValue = el.textContent !== undefined && el.textContent !== null ? String(el.textContent) : '';
        } else if ('value' in el && el.value !== undefined && el.value !== null) {
            rawValue = String(el.value);
        } else if (el.textContent !== undefined && el.textContent !== null) {
            rawValue = String(el.textContent);
        }
    }
    return {
        tagName,
        inputType,
        isSensitive,
        value: rawValue,
        valueLength: rawValue !== null ? rawValue.length : null,
        disabled,
        checked,
        readOnly
    };
}
"""
                call_res = await asyncio.wait_for(
                    cdp_session.cdp_client.send.Runtime.callFunctionOn(
                        params={
                            "objectId": object_id,
                            "functionDeclaration": js_fn,
                            "returnByValue": True,
                        },
                        session_id=session_id,
                    ),
                    timeout=5.0,
                )
                if call_res.get("exceptionDetails"):
                    detail = call_res["exceptionDetails"]
                    msg = detail.get("exception", {}).get("description") or detail.get(
                        "text", "Runtime.callFunctionOn failed"
                    )
                    raise RuntimeError(msg)

                data = (call_res.get("result") or {}).get("value") or {}
                is_sensitive = bool(data.get("isSensitive"))
                redacted = False
                redaction_reason: Optional[str] = None
                truncated = False
                value: Optional[str] = None
                value_length: Optional[int] = None

                if is_sensitive:
                    redacted = True
                    redaction_reason = "sensitive_input"
                else:
                    raw_val = data.get("value")
                    if raw_val is not None:
                        raw_str = str(raw_val)
                        value_length = (
                            data.get("valueLength")
                            if isinstance(data.get("valueLength"), int)
                            else len(raw_str)
                        )
                        scrubbed, was_scrubbed = _scrub_sensitive_text(raw_str)
                        if was_scrubbed:
                            redacted = True
                            redaction_reason = "secret_pattern"
                        value, truncated = _truncate_text(
                            scrubbed, MAX_ELEMENT_VALUE_CHARS
                        )

                payload: dict[str, Any] = {
                    "index": index,
                    "tagName": str(data.get("tagName") or ""),
                    "inputType": data.get("inputType"),
                    "value": value,
                    "valueLength": value_length,
                    "truncated": truncated,
                    "redacted": redacted,
                    "disabled": bool(data.get("disabled", False)),
                    "checked": data.get("checked"),
                    "readOnly": data.get("readOnly"),
                }
                if redaction_reason:
                    payload["redactionReason"] = redaction_reason

                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    status_code=200,
                    output=payload,
                    dialogs=self._dialogs_since(before_seq),
                )
            except Exception as e:
                logger.error(f"Error getting element value: {e}")
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    error=f"Failed to get element value: {str(e)}",
                    dialogs=self._dialogs_since(before_seq),
                )
            finally:
                self._end_dialog_scope(prev_policy, prev_prompt)

    async def select_dropdown_option(
        self,
        index: int,
        option_index: str,
        dialog_action: Optional[str] = None,
        dialog_prompt_text: Optional[str] = None,
    ) -> BrowserOpsResult:
        async with self.lock:
            before_seq, prev_policy, prev_prompt = self._begin_dialog_scope(
                dialog_action, dialog_prompt_text
            )
            try:
                browser = await self._ensure_browser()
                element = await browser.get_dom_element_by_index(index)
                if not element:
                    await self._flush_pending_dialogs()
                    return BrowserOpsResult(
                        status_code=404,
                        error=f"Element with index {index} not found",
                        dialogs=self._dialogs_since(before_seq),
                    )

                options_event = GetDropdownOptionsEvent(node=element)
                data = await self._dispatch_event(
                    browser, options_event, raise_if_any=True, raise_if_none=True
                )
                if isinstance(data, str):
                    try:
                        data = json.loads(data)
                    except (TypeError, json.JSONDecodeError):
                        data = None
                if not isinstance(data, dict):
                    await self._flush_pending_dialogs()
                    return BrowserOpsResult(
                        error="Invalid dropdown options response",
                        status_code=422,
                        dialogs=self._dialogs_since(before_seq),
                    )

                options = data.get("options")
                if isinstance(options, str):
                    try:
                        options = json.loads(options)
                    except (TypeError, json.JSONDecodeError):
                        options = None
                if not isinstance(options, list):
                    await self._flush_pending_dialogs()
                    return BrowserOpsResult(
                        error="Invalid dropdown options response",
                        status_code=422,
                        dialogs=self._dialogs_since(before_seq),
                    )

                option_text = next(
                    (
                        option.get("text")
                        for option in options
                        if isinstance(option, dict)
                        and option.get("index") is not None
                        and str(option.get("index")) == option_index
                        and isinstance(option.get("text"), str)
                    ),
                    None,
                )
                if option_text is None:
                    await self._flush_pending_dialogs()
                    return BrowserOpsResult(
                        error="Dropdown option index not found",
                        status_code=422,
                        dialogs=self._dialogs_since(before_seq),
                    )
                select_event = SelectDropdownOptionEvent(
                    node=element, text=option_text
                )
                result = await self._dispatch_event(
                    browser, select_event, raise_if_any=True, raise_if_none=True
                )

                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    output=result,
                    dialogs=self._dialogs_since(before_seq),
                )
            except Exception as e:
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    error=f"Failed to select dropdown option: {str(e)}",
                    dialogs=self._dialogs_since(before_seq),
                )
            finally:
                self._end_dialog_scope(prev_policy, prev_prompt)

    async def scroll_to_text(
        self,
        text: str,
        dialog_action: Optional[str] = None,
        dialog_prompt_text: Optional[str] = None,
    ) -> BrowserOpsResult:
        async with self.lock:
            before_seq, prev_policy, prev_prompt = self._begin_dialog_scope(
                dialog_action, dialog_prompt_text
            )
            try:
                browser = await self._ensure_browser()

                scroll_event = ScrollToTextEvent(text=text)
                await self._dispatch_event(
                    browser, scroll_event, raise_if_any=True, raise_if_none=False
                )
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    output=f"Scrolled to text: {text}",
                    dialogs=self._dialogs_since(before_seq),
                )

            except Exception as e:
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    error=str(e),
                    dialogs=self._dialogs_since(before_seq),
                )
            finally:
                self._end_dialog_scope(prev_policy, prev_prompt)

    async def create_new_tab(
        self,
        url: Optional[str] = None,
        dialog_action: Optional[str] = None,
        dialog_prompt_text: Optional[str] = None,
    ) -> BrowserOpsResult:
        """Create a new tab within the current browser session using CDP."""
        async with self.lock:
            before_seq, prev_policy, prev_prompt = self._begin_dialog_scope(
                dialog_action, dialog_prompt_text
            )
            try:
                browser = await self._ensure_browser()

                # Get initial state
                initial_state = await browser.get_browser_state_summary()
                initial_tab_count = (
                    len(initial_state.tabs) if hasattr(initial_state, "tabs") else 1
                )

                # Create new tab using CDP
                target_url = url or "about:blank"

                # Get CDP session
                cdp_session = await browser.get_or_create_cdp_session()
                cdp_client = cdp_session.cdp_client

                # Create new target (tab) using CDP createTarget
                new_target_result = await cdp_client.send_raw(
                    "Target.createTarget", {"url": target_url}
                )

                new_target_id = new_target_result.get("targetId")

                if new_target_id:
                    logger.info(f"Created new tab with target_id: {new_target_id}")
                    if self._is_linux_shared_cdp_mode():
                        async with _get_global_cdp_tab_lock():
                            await browser.get_or_create_cdp_session(
                                target_id=new_target_id, focus=True
                            )
                            self.session_target_id = new_target_id
                    self._ensure_dialog_handlers(browser)
                    await self._ensure_network_enabled(browser)

                    # Wait for tab to load
                    await asyncio.sleep(2)

                    # Get updated state
                    updated_state = await browser.get_browser_state_summary()
                    updated_tab_count = (
                        len(updated_state.tabs) if hasattr(updated_state, "tabs") else 1
                    )

                    await self._flush_pending_dialogs()
                    return BrowserOpsResult(
                        output={
                            "message": f"Successfully created new tab and navigated to {target_url}",
                            "initial_tab_count": initial_tab_count,
                            "current_tab_count": updated_tab_count,
                            "new_tab_url": target_url,
                            "target_id": new_target_id,
                            "all_tabs": [
                                {
                                    "target_id": tab.target_id,
                                    "url": tab.url,
                                    "title": tab.title,
                                }
                                for tab in updated_state.tabs
                            ]
                            if hasattr(updated_state, "tabs")
                            else [],
                            "success": True,
                        },
                        dialogs=self._dialogs_since(before_seq),
                    )
                else:
                    await self._flush_pending_dialogs()
                    return BrowserOpsResult(
                        error="Failed to create new tab - no target ID returned",
                        dialogs=self._dialogs_since(before_seq),
                    )

            except Exception as e:
                logger.error(f"Error creating new tab: {e}")
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    error=str(e),
                    dialogs=self._dialogs_since(before_seq),
                )
            finally:
                self._end_dialog_scope(prev_policy, prev_prompt)

    async def switch_tab(
        self,
        target_id: str,
        dialog_action: Optional[str] = None,
        dialog_prompt_text: Optional[str] = None,
    ) -> BrowserOpsResult:
        """Switch to a specific tab by target ID using SwitchTabEvent."""
        async with self.lock:
            before_seq, prev_policy, prev_prompt = self._begin_dialog_scope(
                dialog_action, dialog_prompt_text
            )
            try:
                browser = await self._ensure_browser()

                # Get current state to verify target exists
                state = await browser.get_browser_state_summary()
                available_tabs = state.tabs if hasattr(state, "tabs") else []

                # Find exact match or partial match for target_id
                full_target_id = target_id
                target_found = False
                for tab in available_tabs:
                    if target_id in tab.target_id or tab.target_id == target_id:
                        full_target_id = tab.target_id
                        target_found = True
                        break

                if not target_found:
                    await self._flush_pending_dialogs()
                    return BrowserOpsResult(
                        error=f"Tab with target_id {target_id} not found. Available tabs: {[tab.target_id for tab in available_tabs]}",
                        dialogs=self._dialogs_since(before_seq),
                    )

                # Update agent_focus to switch to the target tab
                async with _get_global_cdp_tab_lock():
                    await browser.get_or_create_cdp_session(
                        target_id=full_target_id, focus=True
                    )
                    if self._is_linux_shared_cdp_mode():
                        self.session_target_id = full_target_id
                self._ensure_dialog_handlers(browser)
                await self._ensure_network_enabled(browser)
                logger.info(f"Switched to Tab with ID {full_target_id[-4:]}")

                # Get updated state to confirm switch
                updated_state = await browser.get_browser_state_summary()
                current_tab = next(
                    (
                        tab
                        for tab in updated_state.tabs
                        if tab.target_id == full_target_id
                    ),
                    None,
                )

                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    output={
                        "message": f"Successfully switched to tab {target_id}",
                        "switched_to_target_id": full_target_id,
                        "current_tab": {
                            "target_id": full_target_id,
                            "url": current_tab.url if current_tab else "unknown",
                            "title": current_tab.title if current_tab else "unknown",
                        },
                        "available_tabs": [
                            {
                                "target_id": tab.target_id,
                                "url": tab.url,
                                "title": tab.title,
                            }
                            for tab in available_tabs
                        ],
                    },
                    dialogs=self._dialogs_since(before_seq),
                )

            except Exception as e:
                logger.error(f"Error switching tab: {e}")
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    error=str(e),
                    dialogs=self._dialogs_since(before_seq),
                )
            finally:
                self._end_dialog_scope(prev_policy, prev_prompt)

    async def close_tab(
        self,
        target_id: str,
        dialog_action: Optional[str] = None,
        dialog_prompt_text: Optional[str] = None,
    ) -> BrowserOpsResult:
        """Close a specific tab by target ID using CloseTabEvent."""
        async with self.lock:
            before_seq, prev_policy, prev_prompt = self._begin_dialog_scope(
                dialog_action, dialog_prompt_text
            )
            try:
                browser = await self._ensure_browser()

                # Get current state to verify target exists
                state = await browser.get_browser_state_summary()
                available_tabs = state.tabs if hasattr(state, "tabs") else []

                # Find exact match or partial match for target_id
                target_exists = any(
                    tab.target_id == target_id or target_id in tab.target_id
                    for tab in available_tabs
                )
                if not target_exists:
                    await self._flush_pending_dialogs()
                    return BrowserOpsResult(
                        error=f"Tab with target_id {target_id} not found. Available tabs: {[tab.target_id for tab in available_tabs]}",
                        dialogs=self._dialogs_since(before_seq),
                    )

                # Get the full target_id if partial match was provided
                full_target_id = target_id
                for tab in available_tabs:
                    if target_id in tab.target_id or tab.target_id == target_id:
                        full_target_id = tab.target_id
                        break

                # Get tab info before closing
                tab_to_close = next(
                    (tab for tab in available_tabs if tab.target_id == full_target_id),
                    None,
                )

                # Use CloseTabEvent - following the pattern from user's example
                if self._is_linux_shared_cdp_mode():
                    async with _get_global_cdp_tab_lock():
                        close_event = CloseTabEvent(target_id=full_target_id)
                        await self._dispatch_event(
                            browser, close_event, raise_if_any=True, raise_if_none=False
                        )
                else:
                    close_event = CloseTabEvent(target_id=full_target_id)
                    await self._dispatch_event(
                        browser, close_event, raise_if_any=True, raise_if_none=False
                    )

                tab_url = tab_to_close.url if tab_to_close else "unknown"
                logger.info(f"Closed tab {target_id[-4:]} ({tab_url})")
                if self._is_linux_shared_cdp_mode() and self.session_target_id == full_target_id:
                    self.session_target_id = None

                # Get updated state
                updated_state = await browser.get_browser_state_summary()
                remaining_tabs = (
                    updated_state.tabs if hasattr(updated_state, "tabs") else []
                )

                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    output={
                        "message": f"Successfully closed tab {target_id}",
                        "closed_tab": {
                            "target_id": target_id,
                            "url": tab_to_close.url if tab_to_close else "unknown",
                            "title": tab_to_close.title if tab_to_close else "unknown",
                        },
                        "remaining_tabs": [
                            {
                                "target_id": tab.target_id,
                                "url": tab.url,
                                "title": tab.title,
                            }
                            for tab in remaining_tabs
                        ],
                        "remaining_tab_count": len(remaining_tabs),
                    },
                    dialogs=self._dialogs_since(before_seq),
                )

            except Exception as e:
                logger.error(f"Error closing tab: {e}")
                await self._flush_pending_dialogs()
                return BrowserOpsResult(
                    error=str(e),
                    dialogs=self._dialogs_since(before_seq),
                )
            finally:
                self._end_dialog_scope(prev_policy, prev_prompt)

    @staticmethod
    def _is_subprocess_alive(proc: Any) -> bool:
        try:
            is_running = getattr(proc, "is_running", None)
            if callable(is_running):
                return bool(is_running())
            poll = getattr(proc, "poll", None)
            if callable(poll):
                return poll() is None
            if hasattr(proc, "returncode"):
                return proc.returncode is None
        except Exception:
            return False
        return False

    async def _force_kill_subprocess(self, browser: Any) -> None:
        watchdog = getattr(browser, "_local_browser_watchdog", None)
        proc = getattr(watchdog, "_subprocess", None) if watchdog is not None else None
        if proc is None:
            return
        try:
            if self._is_subprocess_alive(proc):
                terminate_fn = getattr(proc, "terminate", None)
                if callable(terminate_fn):
                    try:
                        terminate_fn()
                    except Exception:
                        pass
                deadline = asyncio.get_running_loop().time() + FORCE_KILL_SUBPROCESS_TIMEOUT_SEC
                while self._is_subprocess_alive(proc):
                    remaining = deadline - asyncio.get_running_loop().time()
                    if remaining <= 0:
                        break
                    await asyncio.sleep(min(0.05, remaining))
                if self._is_subprocess_alive(proc):
                    kill_fn = getattr(proc, "kill", None)
                    if callable(kill_fn):
                        try:
                            kill_fn()
                        except Exception:
                            pass
        except Exception as exc:
            logger.debug("Force subprocess kill encountered error: %s", exc)
        finally:
            try:
                if watchdog is not None and hasattr(watchdog, "_subprocess"):
                    watchdog._subprocess = None
            except Exception:
                pass

    async def _force_teardown_browser(self, browser: Any) -> None:
        event_bus = getattr(browser, "event_bus", None)
        if event_bus is not None and hasattr(event_bus, "stop"):
            try:
                await asyncio.wait_for(event_bus.stop(clear=True, timeout=0.5), timeout=0.5)
            except Exception as exc:
                logger.debug("Force event_bus.stop failed: %s", exc)

        await self._force_kill_subprocess(browser)

        if hasattr(browser, "reset"):
            try:
                await asyncio.wait_for(browser.reset(), timeout=0.4)
            except Exception as exc:
                logger.debug("Force browser.reset failed: %s", exc)

    async def cleanup(self):
        """Clean up browser resources without deadlocking on a stuck operation lock."""
        self._disposed = True
        lock_acquired = False
        try:
            await asyncio.wait_for(self.lock.acquire(), timeout=CLEANUP_LOCK_TIMEOUT_SEC)
            lock_acquired = True
        except (asyncio.TimeoutError, TimeoutError):
            logger.warning(
                "Session %s: cleanup lock acquisition timed out after %.1fs; forcing teardown",
                self.session_id,
                CLEANUP_LOCK_TIMEOUT_SEC,
            )

        try:
            for download_info in list(self.active_downloads.values()):
                if isinstance(download_info, dict):
                    task = download_info.get("_task")
                    if task is not None and not task.done():
                        task.cancel()
            self.active_downloads.clear()

            for task in list(self._dialog_tasks):
                if not task.done():
                    task.cancel()
            self._dialog_tasks.clear()
            self._inflight_dialogs.clear()
            self._inflight_requests.clear()
            self._network_clients_attached.clear()
            self._network_sessions_enabled.clear()

            browser = self.browser
            target_id = self.session_target_id
            self.browser = None
            self.session_target_id = None

            if browser is not None:
                linux_shared_cdp_mode = self._is_linux_shared_cdp_mode()
                if linux_shared_cdp_mode:
                    if target_id:
                        try:
                            async def _close_owned_tab():
                                async with _get_global_cdp_tab_lock():
                                    cdp_session = await browser.get_or_create_cdp_session()
                                    cdp_client = cdp_session.cdp_client
                                    await cdp_client.send_raw(
                                        "Target.closeTarget",
                                        {"targetId": target_id},
                                    )

                            await asyncio.wait_for(_close_owned_tab(), timeout=1.5)
                            logger.info(
                                f"Session {self.session_id}: closed owned tab {target_id[-6:]}"
                            )
                        except Exception as e:
                            logger.warning(
                                f"Session {self.session_id}: failed to close owned tab: {e}"
                            )
                    # Do not stop shared persistent Chromium in Linux CDP mode.
                    logger.info(
                        "Linux shared-CDP mode: keeping persistent Chromium process running"
                    )
                else:
                    stopped_cleanly = False
                    if lock_acquired:
                        try:
                            await asyncio.wait_for(
                                browser.stop(), timeout=FORCE_STOP_TIMEOUT_SEC
                            )
                            stopped_cleanly = True
                            logger.info("Browser session stopped successfully")
                        except Exception as e:
                            logger.warning(
                                f"Error or timeout stopping browser session: {e}"
                            )
                    if not stopped_cleanly:
                        await self._force_teardown_browser(browser)

            # Profile is persistent - do NOT delete
            logger.info("Browser profile persists for future sessions")
        finally:
            if lock_acquired and self.lock.locked():
                self.lock.release()

    def __del__(self):
        """Ensure cleanup when object is destroyed."""
        if getattr(self, "browser", None) is not None and not getattr(self, "_disposed", False):
            try:
                loop = asyncio.get_running_loop()
            except RuntimeError:
                loop = None

            if loop is not None and loop.is_running() and not loop.is_closed():
                coro = self.cleanup()
                try:
                    loop.create_task(coro)
                except Exception:
                    coro.close()
            else:
                coro = self.cleanup()
                try:
                    asyncio.run(coro)
                except Exception:
                    coro.close()

    async def get_download_progress(self, download_id: str) -> BrowserOpsResult:
        """Get detailed progress information for a download."""
        try:
            browser = await self._ensure_browser()

            # Check active downloads from watchdog first
            if browser._downloads_watchdog and hasattr(
                browser._downloads_watchdog, "_active_downloads"
            ):
                active_downloads = browser._downloads_watchdog._active_downloads
                if download_id in active_downloads:
                    download_obj = active_downloads[download_id]
                    return BrowserOpsResult(
                        output={
                            "id": download_id,
                            "status": "in_progress",
                            "progress_percent": "unknown",
                            "url": getattr(download_obj, "url", "unknown"),
                            "suggested_filename": getattr(
                                download_obj, "suggested_filename", "unknown"
                            ),
                            "automatic": True,
                        }
                    )

            # Check completed downloads
            downloads = getattr(browser, "downloaded_files", [])

            # Parse download_id to get index for completed downloads
            if download_id.startswith("session_download_"):
                try:
                    index = int(download_id.replace("session_download_", ""))
                    if 0 <= index < len(downloads):
                        download_path = downloads[index]
                        file_path = Path(download_path)

                        progress_info = {
                            "id": download_id,
                            "path": str(download_path),
                            "status": "completed",
                            "progress_percent": 100,
                            "automatic": True,
                            "file_name": file_path.name if download_path else "unknown",
                            "file_size": file_path.stat().st_size
                            if file_path.exists()
                            else 0,
                            "file_exists": file_path.exists(),
                        }
                        return BrowserOpsResult(output=progress_info)
                    else:
                        return BrowserOpsResult(
                            error=f"Download {download_id} not found", status_code=404
                        )
                except ValueError:
                    return BrowserOpsResult(
                        error=f"Invalid download ID format: {download_id}"
                    )

            # Check legacy active_downloads for backward compatibility
            if download_id in self.active_downloads:
                download_info = self.active_downloads[download_id]

                if download_info["status"] in ["started", "in_progress"]:
                    # Calculate time elapsed
                    elapsed_time = (
                        asyncio.get_event_loop().time() - download_info["started_at"]
                    )
                    progress_info = {
                        "download_id": download_id,
                        "status": download_info["status"],
                        "elapsed_time_seconds": round(elapsed_time, 2),
                        "started_at": download_info["started_at"],
                        "element_info": download_info.get("element_info", {}),
                    }
                elif download_info["status"] == "completed":
                    total_time = (
                        download_info["completed_at"] - download_info["started_at"]
                    )
                    progress_info = {
                        "download_id": download_id,
                        "status": "completed",
                        "total_time_seconds": round(total_time, 2),
                        "file_path": download_info["path"],
                        "completed_at": download_info["completed_at"],
                    }
                elif download_info["status"] == "failed":
                    total_time = (
                        download_info["failed_at"] - download_info["started_at"]
                    )
                    progress_info = {
                        "download_id": download_id,
                        "status": "failed",
                        "total_time_seconds": round(total_time, 2),
                        "error": download_info["error"],
                        "failed_at": download_info["failed_at"],
                    }
                else:
                    progress_info = download_info

                return BrowserOpsResult(output=progress_info)

            return BrowserOpsResult(error=f"Download ID {download_id} not found", status_code=404)
        except Exception as e:
            logger.error(f"Error getting download progress: {e}")
            return BrowserOpsResult(error=str(e))
