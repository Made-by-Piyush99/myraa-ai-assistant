"""
Unified Tool Registry Bridge for Dual Browser, OS Desktop Controller & Safety Guardrails.

Registers the exact clean tool interface exposed to Gemini LLM & REST dispatch:
  Browser Tools (Unified Built-in Playwright + External Chrome CDP):
    - browser_switch_mode(mode: "builtin" | "external", port=9222)
    - browser_check_external_chrome(port=9222, launch=False)
    - browser_navigate(url)
    - browser_get_elements(max_elements=60)
    - browser_click(element_id_or_selector, confirmed=False, confirm_token=None)
    - browser_type(element_id_or_selector, text, submit=False, confirmed=False, confirm_token=None)
    - browser_scroll(direction="down", amount=500)
    - browser_screenshot(include_image=True, full_page=False)

  OS-Level Screen, Mouse & Keyboard Tools (DPI-aware + mss + pynput Kill Switch):
    - screen_capture(include_image=True, max_dim=1280, monitor=1)
    - mouse_move(x, y, smooth=True)
    - mouse_click(x, y, button="left", clicks=1)
    - mouse_drag(start_x, start_y, end_x, end_y)
    - mouse_scroll(clicks=-5, direction="")
    - keyboard_type(text, press_enter=False)
    - keyboard_hotkey(keys)

  Safety & Kill Switch Tools:
    - emergency_stop(reason="")
    - resume_automation()
    - get_safety_status()
"""

from __future__ import annotations

from typing import Any, Dict

from .browser_controller import BROWSER_CONTROLLER, DEFAULT_CDP_PORT
from .desktop_controller import (
    click_mouse,
    drag_mouse,
    get_current_pos,
    get_dpi_info,
    move_mouse,
    press_key,
    screen_capture,
    scroll_mouse,
    trigger_hotkey,
    type_text,
)
from .registry import ToolError, register
from .safety import (
    consume_confirmation_token,
    get_safety_status,
    mint_confirmation_token,
    resume_automation as _resume_automation,
    trigger_emergency_stop as _trigger_emergency_stop,
)


# ─── Unified Dual Browser Tools ──────────────────────────────────────────────

@register("browser_switch_mode")
def tool_browser_switch_mode(args: Dict[str, Any]) -> Dict[str, Any]:
    mode = str(args.get("mode") or "").strip().lower()
    port = int(args.get("port") or DEFAULT_CDP_PORT)
    if not mode:
        raise ToolError("Parameter 'mode' ('builtin' or 'external') is required.")
    return BROWSER_CONTROLLER.switch_mode(mode, port=port)


@register("browser_check_external_chrome")
def tool_browser_check_external_chrome(args: Dict[str, Any]) -> Dict[str, Any]:
    port = int(args.get("port") or DEFAULT_CDP_PORT)
    launch = bool(args.get("launch", False))
    url = str(args.get("url") or "")
    if launch:
        return BROWSER_CONTROLLER.launch_chrome_with_cdp(port=port, url=url)
    info = BROWSER_CONTROLLER.check_external_chrome(port=port)
    info["result"] = (
        f"External Chrome CDP is ONLINE on port {port} ({info.get('open_tabs', 0)} tab(s) open)."
        if info.get("running")
        else f"External Chrome CDP is NOT running on port {port}. Launch command: {info['recommended_command']}"
    )
    return info


@register("browser_navigate")
def tool_browser_navigate(args: Dict[str, Any]) -> Dict[str, Any]:
    url = args.get("url")
    if not url:
        raise ToolError("Parameter 'url' is required.")
    return BROWSER_CONTROLLER.navigate(str(url))


@register("browser_get_elements")
def tool_browser_get_elements(args: Dict[str, Any]) -> Dict[str, Any]:
    max_el = int(args.get("max_elements") or 60)
    return BROWSER_CONTROLLER.get_elements(max_elements=max_el)


@register("browser_click")
def tool_browser_click(args: Dict[str, Any]) -> Dict[str, Any]:
    target = args.get("element_id_or_selector") or args.get("selector") or args.get("element_id")
    if not target:
        raise ToolError("Parameter 'element_id_or_selector' is required.")
    return BROWSER_CONTROLLER.click(
        str(target),
        confirmed=bool(args.get("confirmed", False)),
        confirm_token=args.get("confirm_token"),
    )


@register("browser_type")
def tool_browser_type(args: Dict[str, Any]) -> Dict[str, Any]:
    target = args.get("element_id_or_selector") or args.get("selector") or args.get("element_id")
    text = args.get("text")
    if not target:
        raise ToolError("Parameter 'element_id_or_selector' is required.")
    if text is None:
        raise ToolError("Parameter 'text' is required.")
    return BROWSER_CONTROLLER.type_text(
        str(target),
        str(text),
        submit=bool(args.get("submit", False)),
        clear=bool(args.get("clear", True)),
        confirmed=bool(args.get("confirmed", False)),
        confirm_token=args.get("confirm_token"),
    )


@register("browser_scroll")
def tool_browser_scroll(args: Dict[str, Any]) -> Dict[str, Any]:
    direction = str(args.get("direction") or "down")
    amount = int(args.get("amount") or 500)
    return BROWSER_CONTROLLER.scroll(direction=direction, amount=amount)


@register("browser_screenshot")
def tool_browser_screenshot(args: Dict[str, Any]) -> Dict[str, Any]:
    include_image = bool(args.get("include_image", True))
    full_page = bool(args.get("full_page", False))
    return BROWSER_CONTROLLER.screenshot(include_image=include_image, full_page=full_page)


# ─── OS-Level Screen, Mouse & Keyboard Tools ──────────────────────────────────

@register("screen_capture")
def tool_screen_capture(args: Dict[str, Any]) -> Dict[str, Any]:
    return screen_capture(
        include_image=bool(args.get("include_image", True)),
        max_dim=int(args.get("max_dim") or 1280),
        monitor=int(args.get("monitor", 1)),
    )


@register("mouse_move")
def tool_mouse_move(args: Dict[str, Any]) -> Dict[str, Any]:
    if "x" not in args or "y" not in args:
        raise ToolError("Parameters 'x' and 'y' are required.")
    return move_mouse(
        args.get("x"),
        args.get("y"),
        smooth=bool(args.get("smooth", True)),
        duration=float(args.get("duration", 0.2)),
        logical_coords=bool(args.get("logical_coords", False)),
    )


@register("mouse_click")
def tool_mouse_click(args: Dict[str, Any]) -> Dict[str, Any]:
    return click_mouse(
        x=args.get("x"),
        y=args.get("y"),
        button=str(args.get("button") or "left"),
        clicks=int(args.get("clicks") or 1),
        logical_coords=bool(args.get("logical_coords", False)),
    )


@register("mouse_drag")
def tool_mouse_drag(args: Dict[str, Any]) -> Dict[str, Any]:
    end_x = args.get("end_x") if "end_x" in args else args.get("to_x")
    end_y = args.get("end_y") if "end_y" in args else args.get("to_y")
    return drag_mouse(
        start_x=args.get("start_x"),
        start_y=args.get("start_y"),
        end_x=end_x,
        end_y=end_y,
        duration=float(args.get("duration") or 0.45),
        button=str(args.get("button") or "left"),
        logical_coords=bool(args.get("logical_coords", False)),
    )


@register("mouse_scroll")
def tool_mouse_scroll(args: Dict[str, Any]) -> Dict[str, Any]:
    raw_clicks = args.get("clicks")
    if raw_clicks is None:
        raw_clicks = args.get("amount")
    direction = str(args.get("direction") or "")
    if raw_clicks is None:
        raw_clicks = 5 if direction.lower() == "up" else -5
    return scroll_mouse(clicks=int(raw_clicks), direction=direction)


@register("keyboard_type")
def tool_keyboard_type(args: Dict[str, Any]) -> Dict[str, Any]:
    return type_text(
        str(args.get("text") or ""),
        press_enter=bool(args.get("press_enter") or args.get("enter") or False),
        interval=float(args.get("interval") or 0.01),
    )


@register("keyboard_hotkey")
def tool_keyboard_hotkey(args: Dict[str, Any]) -> Dict[str, Any]:
    keys = args.get("keys") if "keys" in args else args.get("hotkey")
    return trigger_hotkey(keys)


# ─── Safety & Emergency Stop Tools ───────────────────────────────────────────

@register("emergency_stop")
def tool_emergency_stop(args: Dict[str, Any]) -> Dict[str, Any]:
    reason = str(args.get("reason") or "Emergency stop invoked via agent tool.")
    status = _trigger_emergency_stop(reason)
    return {"result": f"EMERGENCY STOP ACTIVATED: {reason}", **status}


@register("resume_automation")
def tool_resume_automation(args: Dict[str, Any]) -> Dict[str, Any]:
    status = _resume_automation()
    return {"result": "Emergency stop cleared. Automation resumed.", **status}


@register("get_safety_status")
def tool_get_safety_status(args: Dict[str, Any]) -> Dict[str, Any]:
    status = get_safety_status()
    pos = get_current_pos()
    dpi = get_dpi_info()
    return {
        "result": "Safety status active.",
        **status,
        "cursor": {"x": pos[0], "y": pos[1]},
        "dpi": dpi,
        "browser_mode": BROWSER_CONTROLLER.mode,
    }


@register("request_confirmation")
def tool_request_confirmation(args: Dict[str, Any]) -> Dict[str, Any]:
    action = str(args.get("action") or "sensitive_action").strip().lower()
    target = str(args.get("target") or "")
    details = str(args.get("details") or f"Confirm sensitive action '{action}' on '{target}'")
    return mint_confirmation_token(action=action, target=target, details=details)


__all__ = [
    "tool_browser_switch_mode",
    "tool_browser_check_external_chrome",
    "tool_browser_navigate",
    "tool_browser_get_elements",
    "tool_browser_click",
    "tool_browser_type",
    "tool_browser_scroll",
    "tool_browser_screenshot",
    "tool_screen_capture",
    "tool_mouse_move",
    "tool_mouse_click",
    "tool_mouse_drag",
    "tool_mouse_scroll",
    "tool_keyboard_type",
    "tool_keyboard_hotkey",
    "tool_emergency_stop",
    "tool_resume_automation",
    "tool_get_safety_status",
    "tool_request_confirmation",
]
