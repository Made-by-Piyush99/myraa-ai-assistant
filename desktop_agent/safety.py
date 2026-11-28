"""
MYRAA Safety Guardrails, Emergency Kill Switch & Confirmation Gate.

Provides process-wide safety controls across OS mouse/keyboard and Browser automation:
  1. Emergency Stop (Kill Switch):
     - Global keyboard hotkey listener via pynput (`Ctrl+Shift+Esc` anytime, or
       `Esc` while automation is active / double-Esc within 0.8s).
     - Screen corner fail-safe check (`(0, 0)` top-left corner) aligned with PyAutoGUI.
     - Explicit programmatic abort / resume API + FastAPI / Node endpoints + UI trigger.
  2. Sensitive Action Confirmation Gate:
     - Single-use short-lived tokens for destructive or high-stakes actions
       (shutdown/restart/sleep/lock, permanent delete, payments, password/login submit,
       system settings changes).
  3. Anti-Bot / CAPTCHA Guard:
     - Detects CAPTCHAs and human-verification gates on web pages so MYRAA immediately
       pauses and hands control to the user rather than attempting any bypass.
"""

from __future__ import annotations

import contextlib
import logging
import os
import platform
import secrets
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

from .registry import STATE, ToolError

log = logging.getLogger("myraa.safety")

# ---------------------------------------------------------------------------
# Emergency Stop (Kill Switch) State
# ---------------------------------------------------------------------------

_SAFETY_LOCK = threading.Lock()
_EMERGENCY_STOP = False
_STOP_REASON = ""
_STOP_TIMESTAMP: float = 0.0
_ACTIVE_AUTOMATION_COUNT = 0
_CORNER_FAILSAFE_ENABLED = True
_LISTENER_STARTED = False
_LISTENER_REF = None
_LAST_ESC_TIME = 0.0


def _cursor_in_failsafe_corner() -> bool:
    """True when the physical pointer rests inside the top-left (0..2, 0..2) corner."""
    if not _CORNER_FAILSAFE_ENABLED:
        return False
    if platform.system() != "Windows":
        return False
    try:
        import ctypes

        class _POINT(ctypes.Structure):
            _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]

        pt = _POINT()
        if ctypes.windll.user32.GetCursorPos(ctypes.byref(pt)):
            return pt.x <= 2 and pt.y <= 2
    except Exception:
        pass
    return False


def trigger_emergency_stop(reason: str = "User triggered Emergency Stop Kill Switch.") -> Dict[str, Any]:
    """Immediately halt all ongoing and subsequent OS/browser automation."""
    global _EMERGENCY_STOP, _STOP_REASON, _STOP_TIMESTAMP
    with _SAFETY_LOCK:
        _EMERGENCY_STOP = True
        _STOP_REASON = reason
        _STOP_TIMESTAMP = time.time()
    log.warning("EMERGENCY STOP TRIGGERED: %s", reason)
    return get_safety_status()


def resume_automation() -> Dict[str, Any]:
    """Clear Emergency Stop state and re-enable automation tools."""
    global _EMERGENCY_STOP, _STOP_REASON, _STOP_TIMESTAMP
    with _SAFETY_LOCK:
        _EMERGENCY_STOP = False
        _STOP_REASON = ""
        _STOP_TIMESTAMP = 0.0
    log.info("Automation resumed (Emergency Stop cleared).")
    return get_safety_status()


def get_safety_status() -> Dict[str, Any]:
    """Return current Emergency Stop, hotkey listener, and confirmation token status."""
    with _SAFETY_LOCK:
        return {
            "emergency_stopped": _EMERGENCY_STOP,
            "reason": _STOP_REASON,
            "stopped_at": _STOP_TIMESTAMP,
            "active_automations": _ACTIVE_AUTOMATION_COUNT,
            "corner_failsafe_enabled": _CORNER_FAILSAFE_ENABLED,
            "hotkey_listener_active": _LISTENER_STARTED,
            "hotkeys": ["Ctrl+Shift+Esc", "Double-Esc (or Esc during automation)", "Move mouse to (0,0) top-left corner"],
        }


def is_emergency_stopped() -> bool:
    with _SAFETY_LOCK:
        return _EMERGENCY_STOP


def check_abort(*, check_corner: bool = False) -> None:
    """Raise ToolError immediately if Emergency Stop or corner fail-safe is triggered."""
    with _SAFETY_LOCK:
        stopped = _EMERGENCY_STOP
        reason = _STOP_REASON
    if stopped:
        raise ToolError(
            f"EMERGENCY STOP ACTIVE: {reason or 'Automation halted by Kill Switch.'} "
            "Say 'resume automation' or click Resume in MYRAA Settings before continuing."
        )
    if check_corner and _cursor_in_failsafe_corner():
        trigger_emergency_stop("Mouse moved to top-left (0,0) fail-safe corner.")
        raise ToolError(
            "EMERGENCY STOP TRIGGERED: Mouse detected in top-left (0,0) fail-safe corner. "
            "Move the mouse away and say 'resume automation' to continue."
        )


@contextlib.contextmanager
def automation_guard(*, check_corner: bool = True):
    """Track active automation scope so Esc aborts reliably while idle Esc does not."""
    global _ACTIVE_AUTOMATION_COUNT
    check_abort(check_corner=check_corner)
    with _SAFETY_LOCK:
        _ACTIVE_AUTOMATION_COUNT += 1
    try:
        yield
        check_abort(check_corner=False)
    finally:
        with _SAFETY_LOCK:
            _ACTIVE_AUTOMATION_COUNT = max(0, _ACTIVE_AUTOMATION_COUNT - 1)


def start_kill_switch_listener() -> bool:
    """Start daemon global keyboard hook for Emergency Stop (`Ctrl+Shift+Esc` / `Esc`)."""
    global _LISTENER_STARTED, _LISTENER_REF
    with _SAFETY_LOCK:
        if _LISTENER_STARTED:
            return True
    try:
        from pynput import keyboard  # type: ignore

        pressed_keys = set()

        def _is_ctrl(k: Any) -> bool:
            return k in (keyboard.Key.ctrl, keyboard.Key.ctrl_l, keyboard.Key.ctrl_r)

        def _is_shift(k: Any) -> bool:
            return k in (keyboard.Key.shift, keyboard.Key.shift_l, keyboard.Key.shift_r)

        def on_press(key: Any) -> None:
            global _LAST_ESC_TIME
            try:
                pressed_keys.add(key)
                if key == keyboard.Key.esc:
                    has_ctrl = any(_is_ctrl(k) for k in pressed_keys)
                    has_shift = any(_is_shift(k) for k in pressed_keys)
                    now = time.time()
                    with _SAFETY_LOCK:
                        active = _ACTIVE_AUTOMATION_COUNT > 0
                        double_esc = (now - _LAST_ESC_TIME) <= 0.8
                        _LAST_ESC_TIME = now

                    if has_ctrl and has_shift:
                        trigger_emergency_stop("Global Kill Switch hotkey (Ctrl+Shift+Esc) pressed.")
                    elif active:
                        trigger_emergency_stop("Emergency Stop hotkey (Esc) pressed during automation.")
                    elif double_esc:
                        trigger_emergency_stop("Emergency Stop hotkey (Double-Esc) pressed.")
            except Exception:
                pass

        def on_release(key: Any) -> None:
            try:
                pressed_keys.discard(key)
            except Exception:
                pass

        listener = keyboard.Listener(on_press=on_press, on_release=on_release, daemon=True)
        listener.start()
        with _SAFETY_LOCK:
            _LISTENER_REF = listener
            _LISTENER_STARTED = True
        log.info("Global Emergency Kill Switch listener active (Ctrl+Shift+Esc / Esc).")
        return True
    except Exception as e:  # noqa: BLE001
        log.warning("Could not start pynput global hotkey listener: %s", e)
        return False


def stop_kill_switch_listener() -> None:
    global _LISTENER_STARTED, _LISTENER_REF
    with _SAFETY_LOCK:
        listener = _LISTENER_REF
        _LISTENER_REF = None
        _LISTENER_STARTED = False
    if listener is not None:
        try:
            listener.stop()
        except Exception:
            pass


# ---------------------------------------------------------------------------
# Sensitive Action Confirmation Gate
# ---------------------------------------------------------------------------

SENSITIVE_CONFIRMATION_TTL = 90.0

SENSITIVE_CATEGORIES = {
    "payment",
    "delete",
    "login_submit",
    "system_settings",
    "execute_file",
    "power",
}

_PAYMENT_KEYWORDS = (
    "pay now", "place order", "complete purchase", "checkout", "buy now",
    "make payment", "confirm order", "authorize payment", "pay ₹", "pay $",
    "submit payment", "proceed to pay",
)

_DESTRUCTIVE_KEYWORDS = (
    "delete account", "remove account", "permanently delete", "delete permanently",
    "erase all", "format", "factory reset", "unsubscribe all", "delete repository",
    "close account",
)

_LOGIN_SUBMIT_KEYWORDS = (
    "sign in", "log in", "login", "submit password", "authorize", "allow access",
)


def classify_sensitive_ui_action(
    *,
    action_type: str,
    label: str = "",
    selector: str = "",
    input_type: str = "",
    submit: bool = False,
) -> Optional[Tuple[str, str]]:
    """
    Inspect a browser/UI action to decide whether user confirmation is required.
    Returns (category, reason) if confirmation should be gated, else None.
    """
    blob = f"{label} {selector}".lower().strip()
    in_type = (input_type or "").lower().strip()

    for kw in _PAYMENT_KEYWORDS:
        if kw in blob:
            return ("payment", f"Detected high-stakes payment/checkout action ('{label or selector}').")

    for kw in _DESTRUCTIVE_KEYWORDS:
        if kw in blob:
            return ("delete", f"Detected destructive delete action ('{label or selector}').")

    if action_type == "type" and (in_type == "password" or "password" in blob) and submit:
        return ("login_submit", f"Detected login/password submission on '{label or selector}'.")

    if action_type == "click":
        for kw in _LOGIN_SUBMIT_KEYWORDS:
            if kw == blob.strip() or (len(blob) < 40 and kw in blob):
                return ("login_submit", f"Detected account sign-in/authorization click ('{label or selector}').")

    return None


def mint_confirmation_token(
    action: str,
    target: str = "",
    details: str = "",
) -> Dict[str, Any]:
    """Mint a single-use confirmation token for any sensitive action."""
    now = time.time()
    # Purge expired entries
    with STATE.lock:
        expired = [k for k, v in STATE.confirmations.items() if v.get("expires", 0) < now]
        for k in expired:
            STATE.confirmations.pop(k, None)

        token = secrets.token_urlsafe(8)
        STATE.confirmations[token] = {
            "action": action,
            "target": target,
            "details": details,
            "expires": now + SENSITIVE_CONFIRMATION_TTL,
            "confirmed": False,
        }

    return {
        "requires_confirmation": True,
        "status": "confirmation_required",
        "confirm_token": token,
        "action": action,
        "target": target,
        "details": details,
        "expires_in_seconds": int(SENSITIVE_CONFIRMATION_TTL),
        "result": (
            f"CONFIRMATION REQUIRED [{action}]: {details or target}. "
            f"Ask TECH clearly out loud to confirm before proceeding. "
            f"Once TECH confirms, retry with confirmed=true and confirm_token='{token}' "
            f"(expires in {int(SENSITIVE_CONFIRMATION_TTL)}s)."
        ),
    }


def consume_confirmation_token(
    token: Optional[str],
    expected_action: Optional[str] = None,
) -> Dict[str, Any]:
    """Validate and consume a single-use confirmation token."""
    if not token:
        raise ToolError(
            "Sensitive action blocked: confirmation token missing. "
            "Ask the user to confirm first and pass confirm_token."
        )
    now = time.time()
    with STATE.lock:
        entry = STATE.confirmations.get(token)
        if not entry:
            raise ToolError("Confirmation token is invalid, already used, or expired.")
        if entry.get("expires", 0) < now:
            STATE.confirmations.pop(token, None)
            raise ToolError("Confirmation token expired. Ask the user to confirm again.")
        if expected_action and entry.get("action") != expected_action:
            raise ToolError(
                f"Confirmation token mismatch (expected '{expected_action}', got '{entry.get('action')}')."
            )
        STATE.confirmations.pop(token, None)
        return entry


# ---------------------------------------------------------------------------
# Anti-Bot / CAPTCHA Detection Guard (No Bypass Rule)
# ---------------------------------------------------------------------------

CAPTCHA_URL_PATTERNS = (
    "recaptcha",
    "hcaptcha",
    "challenges.cloudflare.com",
    "turnstile",
    "arkoselabs",
    "funcaptcha",
    "geetest",
    "/cdn-cgi/challenge-platform",
)

CAPTCHA_TEXT_PATTERNS = (
    "verify you are human",
    "i'm not a robot",
    "i am not a robot",
    "complete the security check",
    "checking if the site connection is secure",
    "just a moment...",
    "select all images with",
    "please solve the captcha",
    "attention required! | cloudflare",
)


def detect_captcha_in_page_data(
    *,
    url: str = "",
    title: str = "",
    body_text: str = "",
    frame_urls: Optional[List[str]] = None,
    has_captcha_dom: bool = False,
) -> Optional[str]:
    """
    Detect CAPTCHA / human-verification gates cleanly without ever attempting bypass.
    Returns a descriptive message if detected, otherwise None.
    """
    if has_captcha_dom:
        return "Detected CAPTCHA/anti-bot widget on the page."

    for f_url in (frame_urls or []):
        low = (f_url or "").lower()
        for pat in CAPTCHA_URL_PATTERNS:
            if pat in low:
                return f"Detected CAPTCHA challenge frame ({pat})."

    low_url = (url or "").lower()
    for pat in CAPTCHA_URL_PATTERNS:
        if pat in low_url:
            return f"Page is gated behind anti-bot verification ({pat})."

    combined = f"{title} {body_text[:1500]}".lower()
    for pat in CAPTCHA_TEXT_PATTERNS:
        if pat in combined:
            return f"Human verification prompt detected ('{pat}')."

    return None


__all__ = [
    "trigger_emergency_stop",
    "resume_automation",
    "get_safety_status",
    "is_emergency_stopped",
    "check_abort",
    "automation_guard",
    "start_kill_switch_listener",
    "stop_kill_switch_listener",
    "classify_sensitive_ui_action",
    "mint_confirmation_token",
    "consume_confirmation_token",
    "detect_captcha_in_page_data",
]
