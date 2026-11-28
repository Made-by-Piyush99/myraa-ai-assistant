"""
Unified Dual Browser Controller for MYRAA Desktop Agent (Built-in + External Chrome CDP).

Supports two seamless modes under one unified API:
  1. Mode `builtin`:
     Launches MYRAA's isolated headed Chromium via Playwright (`headless=False`)
     so the user can watch every action on screen cleanly.
  2. Mode `external`:
     Connects via Chrome DevTools Protocol (`connect_over_cdp("http://127.0.0.1:9222")`)
     to the user's real Google Chrome session so logged-in accounts and cookies work.
     Includes port 9222 probe + one-click/command launcher helper.

Token-efficient DOM + Accessibility inspection:
  `get_elements()` assigns temporary `data-myraa-id="m1"`, `"m2"`, ... handles to
  visible interactive controls and returns a compact structured list without bloating
  LLM context windows.

Safety integration:
  - Enforces Emergency Kill Switch before/during actions (`safety.automation_guard`).
  - Enforces CAPTCHA / anti-bot gate detection — never bypasses, pauses for user.
  - Enforces Confirmation Gate on payment/checkout/delete/login submissions.
"""

from __future__ import annotations

import asyncio
import base64
import json
import os
import platform
import subprocess
import threading
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional
from urllib.parse import quote_plus

from .registry import STATE, ToolError
from .safety import (
    automation_guard,
    check_abort,
    classify_sensitive_ui_action,
    consume_confirmation_token,
    detect_captcha_in_page_data,
    mint_confirmation_token,
)
from .tools_websites import find_chrome_path

BrowserMode = Literal["builtin", "external"]

DEFAULT_CDP_PORT = 9222
_GET_ELEMENTS_JS = r"""
(maxElements) => {
  const INTERACTIVE_SEL = [
    'a[href]',
    'button',
    'input:not([type="hidden"])',
    'textarea',
    'select',
    '[role="button"]',
    '[role="link"]',
    '[role="textbox"]',
    '[role="searchbox"]',
    '[role="combobox"]',
    '[role="menuitem"]',
    '[role="tab"]',
    '[role="checkbox"]',
    '[contenteditable="true"]'
  ].join(',');

  // Check for CAPTCHA widgets in main DOM first
  const captchaDetected = Boolean(
    document.querySelector(
      'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], .g-recaptcha, .h-captcha, .cf-turnstile, #cf-challenge-running'
    )
  );

  // Clean old markers safely
  document.querySelectorAll('[data-myraa-id]').forEach((el) => {
    el.removeAttribute('data-myraa-id');
  });

  const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
  const vh = window.innerHeight || document.documentElement.clientHeight || 720;

  const isVisible = (el) => {
    const style = window.getComputedStyle(el);
    if (!style || style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') === 0) {
      return false;
    }
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    // Prefer elements near or inside viewport (allow slightly outside for scrollable pages)
    if (r.bottom < -300 || r.top > vh + 900) return false;
    return true;
  };

  const escapeAttr = (v) => String(v || '').replace(/"/g, '\\"');
  const buildSelector = (el, idToken) => {
    if (el.id && /^[A-Za-z_][\w-]*$/.test(el.id)) {
      return `#${el.id}`;
    }
    return `[data-myraa-id="${escapeAttr(idToken)}"]`;
  };

  const candidates = Array.from(document.querySelectorAll(INTERACTIVE_SEL));
  const results = [];
  let counter = 1;

  for (const el of candidates) {
    if (results.length >= maxElements) break;
    if (!isVisible(el)) continue;

    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'button' ? 'button' : tag === 'input' ? (el.type || 'textbox') : tag);
    const idToken = 'm' + counter++;
    el.setAttribute('data-myraa-id', idToken);

    const rect = el.getBoundingClientRect();
    const aria = el.getAttribute('aria-label') || '';
    const title = el.getAttribute('title') || '';
    const placeholder = el.getAttribute('placeholder') || '';
    const nameAttr = el.getAttribute('name') || '';
    const inner = (el.innerText || el.value || '').replace(/\s+/g, ' ').trim();
    const label = (aria || inner || placeholder || title || nameAttr || '').slice(0, 90);
    const href = tag === 'a' ? (el.getAttribute('href') || '').slice(0, 120) : '';
    const inputType = tag === 'input' ? (el.getAttribute('type') || 'text') : '';

    // Skip empty meaningless links unless they have aria/title
    if (!label && !href && tag === 'a') continue;

    const item = {
      id: idToken,
      tag,
      role,
      text: label,
      selector: buildSelector(el, idToken),
      bbox: {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        w: Math.round(rect.width),
        h: Math.round(rect.height),
      },
    };
    if (inputType) item.type = inputType;
    if (placeholder) item.placeholder = placeholder.slice(0, 60);
    if (nameAttr) item.name = nameAttr.slice(0, 50);
    if (href) item.href = href;
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      item.value = inputType === 'password' ? '***' : String(el.value || '').slice(0, 40);
    }
    results.push(item);
  }

  return {
    title: document.title || '',
    url: window.location.href || '',
    viewport: { width: vw, height: vh },
    scrollY: Math.round(window.scrollY || 0),
    captchaDetected,
    bodySnippet: (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 600),
    elements: results,
  };
}
"""


class BrowserController:
    """Unified controller supporting both Playwright isolated Chromium and external Chrome CDP."""

    def __init__(self) -> None:
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._loop_thread: Optional[threading.Thread] = None
        self._loop_lock = threading.Lock()
        self._mode: BrowserMode = "builtin"
        self._cdp_port: int = DEFAULT_CDP_PORT

    # --- Event loop marshaling (Playwright async runs cleanly on 1 dedicated thread) ---

    def _get_loop(self) -> asyncio.AbstractEventLoop:
        with self._loop_lock:
            if self._loop is None or self._loop.is_closed():
                self._loop = asyncio.new_event_loop()
                self._loop_thread = threading.Thread(
                    target=self._run_loop, name="myraa-playwright-loop", daemon=True
                )
                self._loop_thread.start()
            return self._loop

    def _run_loop(self) -> None:
        loop = self._loop
        assert loop is not None
        asyncio.set_event_loop(loop)
        try:
            loop.run_forever()
        finally:
            try:
                loop.close()
            except Exception:
                pass

    def run_sync(self, coro, timeout: float = 60.0):
        loop = self._get_loop()
        future = asyncio.run_coroutine_threadsafe(coro, loop)
        return future.result(timeout=timeout)

    @property
    def mode(self) -> BrowserMode:
        return self._mode

    @property
    def cdp_port(self) -> int:
        return self._cdp_port

    # --- Chrome CDP helpers (no Playwright required just to probe port 9222) ---

    @staticmethod
    def build_chrome_debug_command(port: int = DEFAULT_CDP_PORT) -> Dict[str, str]:
        chrome_exe = find_chrome_path() or r"C:\Program Files\Google\Chrome\Application\chrome.exe"
        profile_dir = str(Path(os.path.expandvars(r"%LOCALAPPDATA%")) / "MYRAA" / "ChromeDebugProfile")
        cmd_with_profile = f'"{chrome_exe}" --remote-debugging-port={port} --user-data-dir="{profile_dir}"'
        cmd_default = f'"{chrome_exe}" --remote-debugging-port={port}'
        return {
            "chrome_exe": chrome_exe,
            "profile_dir": profile_dir,
            "recommended_command": cmd_with_profile,
            "default_profile_command": cmd_default,
        }

    @classmethod
    def check_external_chrome(cls, port: int = DEFAULT_CDP_PORT) -> Dict[str, Any]:
        """Probe http://127.0.0.1:<port>/json/version + /json/list to verify external Chrome CDP."""
        cmds = cls.build_chrome_debug_command(port)
        endpoint = f"http://127.0.0.1:{port}"
        try:
            with urllib.request.urlopen(f"{endpoint}/json/version", timeout=1.5) as resp:
                version_info = json.loads(resp.read().decode("utf-8", errors="ignore"))
            tabs_count = 0
            active_urls: List[str] = []
            try:
                with urllib.request.urlopen(f"{endpoint}/json/list", timeout=1.5) as t_resp:
                    targets = json.loads(t_resp.read().decode("utf-8", errors="ignore"))
                    page_targets = [t for t in targets if t.get("type") == "page"]
                    tabs_count = len(page_targets)
                    active_urls = [t.get("url", "") for t in page_targets[:5]]
            except Exception:
                pass
            return {
                "running": True,
                "port": port,
                "cdp_url": endpoint,
                "browser": version_info.get("Browser", "Chrome"),
                "protocol_version": version_info.get("Protocol-Version", ""),
                "ws_endpoint": version_info.get("webSocketDebuggerUrl", ""),
                "open_tabs": tabs_count,
                "sample_urls": active_urls,
                **cmds,
            }
        except Exception as e:
            return {
                "running": False,
                "port": port,
                "cdp_url": endpoint,
                "error": str(e),
                **cmds,
                "instructions": (
                    f"Chrome remote debugging is not active on port {port}. "
                    f"Launch Chrome cleanly using: {cmds['recommended_command']}"
                ),
            }

    @classmethod
    def launch_chrome_with_cdp(cls, port: int = DEFAULT_CDP_PORT, url: str = "") -> Dict[str, Any]:
        """Launch external Chrome with remote debugging enabled on `port`."""
        status = cls.check_external_chrome(port)
        if status.get("running"):
            return {
                "launched": False,
                "already_running": True,
                **status,
                "result": f"External Chrome is already listening on CDP port {port}.",
            }
        chrome_exe = find_chrome_path()
        if not chrome_exe:
            raise ToolError(
                "Google Chrome executable was not found on this PC. Install Chrome or switch to 'builtin' mode."
            )
        profile_dir = Path(status["profile_dir"])
        profile_dir.mkdir(parents=True, exist_ok=True)
        args = [
            chrome_exe,
            f"--remote-debugging-port={port}",
            f"--user-data-dir={str(profile_dir)}",
            "--no-first-run",
        ]
        if url:
            args.append(cls._normalize_url(url))
        creation_flags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(
            subprocess, "CREATE_NEW_PROCESS_GROUP", 0
        )
        subprocess.Popen(args, shell=False, close_fds=True, creationflags=creation_flags)
        import time

        for _ in range(15):
            time.sleep(0.4)
            probe = cls.check_external_chrome(port)
            if probe.get("running"):
                return {
                    "launched": True,
                    **probe,
                    "result": f"Launched Chrome with remote debugging on port {port}.",
                }
        return {
            "launched": True,
            **cls.check_external_chrome(port),
            "result": f"Started Chrome process with --remote-debugging-port={port} (waiting for port to bind).",
        }

    # --- Internal async Playwright connection lifecycle ---

    async def _teardown_current_async(self) -> None:
        """Cleanly release current Playwright handles without terminating external user Chrome."""
        old_mode = self._mode
        browser = STATE.browser
        STATE.page = None
        STATE.context = None
        STATE.browser = None
        if browser is not None:
            try:
                # For external CDP connections, close() in Playwright disconnects cleanly without closing Chrome;
                # however in builtin mode it closes our managed Chromium process cleanly.
                if old_mode == "builtin":
                    await browser.close()
                else:
                    # Detach cleanly
                    await browser.close()
            except Exception:
                pass

    async def _ensure_playwright(self) -> Any:
        if STATE.playwright is None:
            try:
                from playwright.async_api import async_playwright
            except ImportError as e:
                raise ToolError(
                    "Playwright Python library is not available. Run: pip install playwright && playwright install chromium"
                ) from e
            STATE.playwright = await async_playwright().start()
        return STATE.playwright

    async def _ensure_page_async(self) -> Any:
        check_abort()
        if STATE.page is not None:
            try:
                _ = STATE.page.url
                return STATE.page
            except Exception:
                # Active tab died or disconnected
                STATE.page = None
                if self._mode == "external":
                    STATE.browser = None
                    STATE.context = None

        pw = await self._ensure_playwright()

        if self._mode == "external":
            cdp_info = self.check_external_chrome(self._cdp_port)
            if not cdp_info.get("running"):
                raise ToolError(
                    f"External Chrome CDP is not listening on http://localhost:{self._cdp_port}. "
                    f"Run Chrome with: {cdp_info['recommended_command']} — OR switch to 'builtin' mode."
                )
            if STATE.browser is None:
                try:
                    STATE.browser = await pw.chromium.connect_over_cdp(f"http://127.0.0.1:{self._cdp_port}")
                except Exception as e:
                    raise ToolError(f"Failed connectOverCDP on port {self._cdp_port}: {e}") from e
            contexts = STATE.browser.contexts
            STATE.context = contexts[0] if contexts else await STATE.browser.new_context(viewport=None)
            pages = STATE.context.pages
            STATE.page = pages[-1] if pages else await STATE.context.new_page()
            try:
                await STATE.page.bring_to_front()
            except Exception:
                pass
            return STATE.page

        # Built-in isolated Playwright Chromium mode (headless=False so user sees it cleanly)
        if STATE.browser is None:
            launch_err = None
            # Prefer Playwright's isolated Chromium first so it never clashes with user's default Chrome
            for launch_kwargs in (
                {"headless": False, "args": ["--start-maximized", "--no-sandbox"]},
                {"channel": "chrome", "headless": False, "args": ["--start-maximized", "--no-sandbox"]},
            ):
                try:
                    STATE.browser = await pw.chromium.launch(**launch_kwargs)
                    break
                except Exception as e:
                    launch_err = e
            if STATE.browser is None:
                raise ToolError(
                    f"Could not launch Built-in Playwright Chromium: {launch_err}. "
                    "Ensure Chromium is installed (`playwright install chromium`) or switch to 'external' mode."
                )
            STATE.context = await STATE.browser.new_context(viewport=None)

        if STATE.context is None:
            STATE.context = await STATE.browser.new_context(viewport=None)

        pages = STATE.context.pages
        STATE.page = pages[-1] if pages else await STATE.context.new_page()
        return STATE.page

    @staticmethod
    def _normalize_url(raw: str) -> str:
        url = (raw or "").strip()
        if not url:
            raise ToolError("Parameter 'url' cannot be empty.")
        if "://" not in url and not url.startswith(("about:", "data:", "chrome:")):
            url = "https://" + url
        return url

    async def _check_captcha_guard(self, page: Any) -> Optional[str]:
        try:
            url = page.url or ""
            title = await page.title()
            frame_urls = [f.url for f in page.frames if f.url]
            snippet = await page.evaluate(
                "() => (document.body?.innerText || '').slice(0, 1000)"
            )
            has_dom = await page.evaluate(
                "() => Boolean(document.querySelector('iframe[src*=\"recaptcha\"], iframe[src*=\"hcaptcha\"], iframe[src*=\"turnstile\"], .g-recaptcha, .h-captcha, .cf-turnstile'))"
            )
            return detect_captcha_in_page_data(
                url=url,
                title=title,
                body_text=snippet,
                frame_urls=frame_urls,
                has_captcha_dom=bool(has_dom),
            )
        except Exception:
            return None

    # --- Unified Public Operations (Async) ---

    async def switch_mode_async(self, mode: str, port: int = DEFAULT_CDP_PORT) -> Dict[str, Any]:
        check_abort()
        norm_mode = (mode or "").strip().lower()
        if norm_mode not in ("builtin", "external"):
            raise ToolError(f"Invalid browser mode '{mode}'. Use 'builtin' or 'external'.")
        port = int(port or DEFAULT_CDP_PORT)

        if norm_mode == "external":
            cdp = self.check_external_chrome(port)
            if not cdp.get("running"):
                return {
                    "ok": False,
                    "switched": False,
                    "mode": self._mode,
                    "cdp_status": cdp,
                    "result": (
                        f"Cannot switch to 'external' mode yet: Chrome is not listening on CDP port {port}. "
                        f"Launch Chrome with: {cdp['recommended_command']}"
                    ),
                }

        await self._teardown_current_async()
        self._mode = norm_mode  # type: ignore[assignment]
        self._cdp_port = port
        page = await self._ensure_page_async()
        return {
            "ok": True,
            "switched": True,
            "mode": self._mode,
            "port": self._cdp_port if self._mode == "external" else None,
            "current_url": page.url,
            "result": f"Switched browser controller to '{self._mode}' mode cleanly (active URL: {page.url}).",
        }

    async def navigate_async(self, url: str) -> Dict[str, Any]:
        with automation_guard():
            target = self._normalize_url(url)
            page = await self._ensure_page_async()
            try:
                await page.goto(target, wait_until="domcontentloaded", timeout=25000)
            except Exception as e:
                raise ToolError(f"Navigation to {target} failed: {e}") from e
            captcha_msg = await self._check_captcha_guard(page)
            title = ""
            try:
                title = await page.title()
            except Exception:
                pass
            res: Dict[str, Any] = {
                "mode": self._mode,
                "url": page.url,
                "title": title,
                "result": f"[{self._mode}] Navigated to {page.url} (title: '{title}').",
            }
            if captcha_msg:
                res["captcha_detected"] = True
                res["captcha_message"] = captcha_msg
                res["result"] += f" WARNING: {captcha_msg} Please hand control over to the user to solve it manually."
            return res

    async def get_elements_async(self, max_elements: int = 60) -> Dict[str, Any]:
        with automation_guard():
            page = await self._ensure_page_async()
            max_el = max(5, min(150, int(max_elements or 60)))
            try:
                snapshot = await page.evaluate(_GET_ELEMENTS_JS, max_el)
            except Exception as e:
                raise ToolError(f"Could not extract page elements: {e}") from e

            frame_urls = [f.url for f in page.frames if f.url]
            captcha_msg = detect_captcha_in_page_data(
                url=snapshot.get("url", ""),
                title=snapshot.get("title", ""),
                body_text=snapshot.get("bodySnippet", ""),
                frame_urls=frame_urls,
                has_captcha_dom=bool(snapshot.get("captchaDetected")),
            )

            elements = snapshot.get("elements", [])
            out: Dict[str, Any] = {
                "mode": self._mode,
                "url": snapshot.get("url", page.url),
                "title": snapshot.get("title", ""),
                "viewport": snapshot.get("viewport"),
                "scrollY": snapshot.get("scrollY", 0),
                "count": len(elements),
                "elements": elements,
                "result": f"[{self._mode}] Found {len(elements)} interactive elements on '{snapshot.get('title') or page.url}'.",
            }
            if captcha_msg:
                out["captcha_detected"] = True
                out["captcha_message"] = captcha_msg
                out["result"] = f"CAPTCHA DETECTED: {captcha_msg} Stop and ask the user to solve it manually."
            return out

    async def _resolve_locator(self, page: Any, target: str) -> tuple[Any, Dict[str, str]]:
        """Resolve an element_id (e.g. 'm3'), CSS selector, or visible text to a Playwright Locator."""
        t = (target or "").strip()
        if not t:
            raise ToolError("Parameter 'element_id_or_selector' is required.")

        # 1. Exact m<N> ID assigned by browser_get_elements
        if t.startswith("m") and t[1:].isdigit():
            loc = page.locator(f'[data-myraa-id="{t}"]').first
            if await loc.count() > 0:
                meta = await loc.evaluate(
                    "el => ({text: (el.getAttribute('aria-label') || el.innerText || el.value || el.placeholder || '').trim().slice(0,80), tag: el.tagName.toLowerCase(), type: el.getAttribute('type') || ''})"
                )
                return loc, meta

        # 2. Direct CSS selector if valid and present
        try:
            loc = page.locator(t).first
            if await loc.count() > 0:
                meta = await loc.evaluate(
                    "el => ({text: (el.getAttribute('aria-label') || el.innerText || el.value || el.placeholder || '').trim().slice(0,80), tag: el.tagName.toLowerCase(), type: el.getAttribute('type') || ''})"
                )
                return loc, meta
        except Exception:
            pass

        # 3. Accessible text / placeholder fallback
        for fallback in (
            page.get_by_role("button", name=t),
            page.get_by_role("link", name=t),
            page.get_by_placeholder(t),
            page.get_by_text(t, exact=False),
        ):
            try:
                first = fallback.first
                if await first.count() > 0:
                    return first, {"text": t, "tag": "", "type": ""}
            except Exception:
                continue

        raise ToolError(
            f"Could not find element '{t}'. Call browser_get_elements() first to get exact element IDs (like 'm1', 'm5')."
        )

    async def click_async(
        self,
        element_id_or_selector: str,
        *,
        confirmed: bool = False,
        confirm_token: Optional[str] = None,
    ) -> Dict[str, Any]:
        with automation_guard():
            page = await self._ensure_page_async()
            captcha_msg = await self._check_captcha_guard(page)
            if captcha_msg:
                raise ToolError(
                    f"CAPTCHA GATE BLOCKED: {captcha_msg} Bypassing CAPTCHA is disallowed — hand control to the user."
                )

            loc, meta = await self._resolve_locator(page, element_id_or_selector)
            sensitive = classify_sensitive_ui_action(
                action_type="click",
                label=meta.get("text", ""),
                selector=element_id_or_selector,
                input_type=meta.get("type", ""),
            )
            if sensitive:
                cat, reason = sensitive
                if confirm_token:
                    consume_confirmation_token(confirm_token, expected_action=cat)
                elif not confirmed:
                    return mint_confirmation_token(
                        action=cat,
                        target=element_id_or_selector,
                        details=reason,
                    )

            try:
                await loc.scroll_into_view_if_needed(timeout=4000)
                await loc.click(timeout=6000)
            except Exception as e:
                raise ToolError(f"Browser click on '{element_id_or_selector}' failed: {e}") from e

            try:
                await page.wait_for_load_state("domcontentloaded", timeout=3500)
            except Exception:
                pass

            return {
                "mode": self._mode,
                "clicked": element_id_or_selector,
                "label": meta.get("text", ""),
                "url": page.url,
                "result": f"[{self._mode}] Clicked '{meta.get('text') or element_id_or_selector}'. Current URL: {page.url}",
            }

    async def type_async(
        self,
        element_id_or_selector: str,
        text: str,
        *,
        submit: bool = False,
        clear: bool = True,
        confirmed: bool = False,
        confirm_token: Optional[str] = None,
    ) -> Dict[str, Any]:
        with automation_guard():
            if text is None:
                raise ToolError("Parameter 'text' is required.")
            page = await self._ensure_page_async()
            captcha_msg = await self._check_captcha_guard(page)
            if captcha_msg:
                raise ToolError(
                    f"CAPTCHA GATE BLOCKED: {captcha_msg} Bypassing CAPTCHA is disallowed — hand control to the user."
                )

            loc, meta = await self._resolve_locator(page, element_id_or_selector)
            sensitive = classify_sensitive_ui_action(
                action_type="type",
                label=meta.get("text", ""),
                selector=element_id_or_selector,
                input_type=meta.get("type", ""),
                submit=bool(submit),
            )
            if sensitive:
                cat, reason = sensitive
                if confirm_token:
                    consume_confirmation_token(confirm_token, expected_action=cat)
                elif not confirmed:
                    return mint_confirmation_token(
                        action=cat,
                        target=element_id_or_selector,
                        details=reason,
                    )

            try:
                await loc.scroll_into_view_if_needed(timeout=4000)
                if clear:
                    await loc.fill(str(text), timeout=6000)
                else:
                    await loc.click(timeout=4000)
                    await loc.type(str(text), delay=15)
                if submit:
                    await loc.press("Enter", timeout=4000)
            except Exception as e:
                raise ToolError(f"Browser type on '{element_id_or_selector}' failed: {e}") from e

            masked = "***" if meta.get("type") == "password" else str(text)[:40]
            return {
                "mode": self._mode,
                "target": element_id_or_selector,
                "submitted": bool(submit),
                "url": page.url,
                "result": f"[{self._mode}] Typed '{masked}' into '{meta.get('text') or element_id_or_selector}'"
                + (" and submitted." if submit else "."),
            }

    async def scroll_async(self, direction: str = "down", amount: int = 500) -> Dict[str, Any]:
        with automation_guard():
            page = await self._ensure_page_async()
            dir_norm = (direction or "down").strip().lower()
            amt = abs(int(amount or 500))
            delta_y = -amt if dir_norm == "up" else amt
            delta_x = -amt if dir_norm == "left" else (amt if dir_norm == "right" else 0)
            if dir_norm in ("left", "right"):
                delta_y = 0
            try:
                await page.mouse.wheel(delta_x, delta_y)
                scroll_pos = await page.evaluate("() => Math.round(window.scrollY || 0)")
            except Exception as e:
                raise ToolError(f"Browser scroll failed: {e}") from e
            return {
                "mode": self._mode,
                "direction": dir_norm,
                "amount": amt,
                "scrollY": scroll_pos,
                "result": f"[{self._mode}] Scrolled {dir_norm} by {amt}px (scrollY={scroll_pos}).",
            }

    async def screenshot_async(self, *, include_image: bool = True, full_page: bool = False) -> Dict[str, Any]:
        with automation_guard():
            page = await self._ensure_page_async()
            try:
                raw_bytes = await page.screenshot(type="jpeg", quality=68, full_page=full_page)
                title = await page.title()
                vp = await page.evaluate("() => ({w: window.innerWidth, h: window.innerHeight})")
            except Exception as e:
                raise ToolError(f"Browser screenshot failed: {e}") from e

            out: Dict[str, Any] = {
                "mode": self._mode,
                "url": page.url,
                "title": title,
                "viewport": vp,
                "bytes": len(raw_bytes),
                "result": f"[{self._mode}] Captured screenshot of '{title or page.url}' ({len(raw_bytes) // 1024} KB).",
            }
            if include_image:
                out["image_base64"] = base64.b64encode(raw_bytes).decode("ascii")
                out["image_mime"] = "image/jpeg"
            return out

    # --- Synchronous wrappers called cleanly from FastAPI / tools_registry ---

    def switch_mode(self, mode: str, port: int = DEFAULT_CDP_PORT) -> Dict[str, Any]:
        return self.run_sync(self.switch_mode_async(mode, port=port))

    def navigate(self, url: str) -> Dict[str, Any]:
        return self.run_sync(self.navigate_async(url))

    def get_elements(self, max_elements: int = 60) -> Dict[str, Any]:
        return self.run_sync(self.get_elements_async(max_elements=max_elements))

    def click(
        self,
        element_id_or_selector: str,
        *,
        confirmed: bool = False,
        confirm_token: Optional[str] = None,
    ) -> Dict[str, Any]:
        return self.run_sync(
            self.click_async(
                element_id_or_selector,
                confirmed=confirmed,
                confirm_token=confirm_token,
            )
        )

    def type_text(
        self,
        element_id_or_selector: str,
        text: str,
        *,
        submit: bool = False,
        clear: bool = True,
        confirmed: bool = False,
        confirm_token: Optional[str] = None,
    ) -> Dict[str, Any]:
        return self.run_sync(
            self.type_async(
                element_id_or_selector,
                text,
                submit=submit,
                clear=clear,
                confirmed=confirmed,
                confirm_token=confirm_token,
            )
        )

    def scroll(self, direction: str = "down", amount: int = 500) -> Dict[str, Any]:
        return self.run_sync(self.scroll_async(direction=direction, amount=amount))

    def screenshot(self, *, include_image: bool = True, full_page: bool = False) -> Dict[str, Any]:
        return self.run_sync(
            self.screenshot_async(include_image=include_image, full_page=full_page)
        )

    def shutdown(self) -> None:
        if STATE.browser is None and STATE.playwright is None:
            return

        async def _stop():
            await self._teardown_current_async()
            if STATE.playwright is not None:
                try:
                    await STATE.playwright.stop()
                except Exception:
                    pass
                STATE.playwright = None

        try:
            self.run_sync(_stop(), timeout=10.0)
        except Exception:
            STATE.reset_playwright()


# Singleton instance shared across registry / tools
BROWSER_CONTROLLER = BrowserController()

__all__ = ["BrowserController", "BROWSER_CONTROLLER", "BrowserMode", "DEFAULT_CDP_PORT"]
