"""
Mouse pointer and keyboard input automation for MYRAA Desktop Agent (v2.0).

Provides real-time OS-level mouse pointer control (move, click, double click,
right click, scroll, drag, cursor coordinates) and keyboard control (typing
arbitrary text with unicode/paste fallback, pressing keys, hotkeys).

DPI-Aware: Automatically configures Windows Per-Monitor DPI Awareness so
screen pixel coordinates match 1:1 regardless of display scaling (125%, 150%, 200%).
"""

from __future__ import annotations

import ctypes
import os
import platform
import subprocess
import time
from typing import Any, Dict, List, Optional, Tuple, Union

from .desktop_controller import (
    clamp_coords as _clamp_coords,
    click_mouse,
    drag_mouse,
    ensure_dpi_awareness,
    get_current_pos as _get_current_pos,
    get_dpi_info,
    get_screen_size as _get_screen_size,
    move_mouse,
    parse_coordinate as _parse_coordinate,
    press_key,
    scroll_mouse,
    trigger_hotkey,
    type_text,
)
from .registry import ToolError, register

ensure_dpi_awareness()


# ─── MOUSE TOOLS ─────────────────────────────────────────────────────────────

@register("mouseMove")
def mouse_move(args: Dict[str, Any]) -> Dict[str, Any]:
    """Move the mouse pointer to (x, y) coordinates with smooth acceleration."""
    if "x" not in args or "y" not in args:
        raise ToolError("Parameters 'x' and 'y' (pixel coordinates) are required.")
    return move_mouse(
        args.get("x"),
        args.get("y"),
        smooth=bool(args.get("smooth", True)),
        duration=float(args.get("duration", 0.15)),
        logical_coords=bool(args.get("logical_coords", False)),
    )


@register("mouseClick")
def mouse_click(args: Dict[str, Any]) -> Dict[str, Any]:
    """
    Click mouse at (x, y) or at current cursor position.
    button: 'left' (default), 'right', 'middle'
    clicks: 1 (default) or 2 (double click)
    """
    return click_mouse(
        x=args.get("x"),
        y=args.get("y"),
        button=str(args.get("button", "left")),
        clicks=int(args.get("clicks", 1)),
        logical_coords=bool(args.get("logical_coords", False)),
    )


@register("mouseDoubleClick")
def mouse_double_click(args: Dict[str, Any]) -> Dict[str, Any]:
    """Double-click the left mouse button at (x, y) or current position."""
    return click_mouse(
        x=args.get("x"),
        y=args.get("y"),
        button="left",
        clicks=2,
        logical_coords=bool(args.get("logical_coords", False)),
    )


@register("mouseRightClick")
def mouse_right_click(args: Dict[str, Any]) -> Dict[str, Any]:
    """Right-click at (x, y) or current cursor position (opens context menu)."""
    return click_mouse(
        x=args.get("x"),
        y=args.get("y"),
        button="right",
        clicks=1,
        logical_coords=bool(args.get("logical_coords", False)),
    )


@register("mouseScroll")
def mouse_scroll(args: Dict[str, Any]) -> Dict[str, Any]:
    """
    Scroll mouse wheel.
    amount: positive = up, negative = down. Default: -5 (scroll down).
    direction: 'up' or 'down' (optional alternate helper).
    """
    direction = str(args.get("direction", "")).lower()
    amount = args.get("amount") if args.get("amount") is not None else args.get("clicks")
    if amount is None:
        amount = 5 if direction == "up" else -5
    return scroll_mouse(clicks=int(amount), direction=direction)


@register("mouseDrag")
def mouse_drag(args: Dict[str, Any]) -> Dict[str, Any]:
    """Drag mouse from (start_x, start_y) or current position to (end_x/to_x, end_y/to_y)."""
    end_x = args.get("end_x") if "end_x" in args else args.get("to_x")
    end_y = args.get("end_y") if "end_y" in args else args.get("to_y")
    if end_x is None or end_y is None:
        raise ToolError("Parameters 'end_x'/'to_x' and 'end_y'/'to_y' are required.")
    res = drag_mouse(
        start_x=args.get("start_x"),
        start_y=args.get("start_y"),
        end_x=end_x,
        end_y=end_y,
        duration=float(args.get("duration", 0.5)),
        button=str(args.get("button", "left")),
        logical_coords=bool(args.get("logical_coords", False)),
    )
    res["to_x"] = res.get("end_x")
    res["to_y"] = res.get("end_y")
    return res


@register("mouseGetPosition")
def mouse_get_position(args: Dict[str, Any]) -> Dict[str, Any]:
    """Get the current mouse pointer coordinates and primary screen resolution with DPI info."""
    x, y = _get_current_pos()
    dpi = get_dpi_info()
    return {
        "x": x,
        "y": y,
        "screenWidth": dpi["width"],
        "screenHeight": dpi["height"],
        "dpiScale": dpi["scale_factor"],
        "scalingPercent": dpi["scaling_percent"],
    }


# ─── KEYBOARD TOOLS ──────────────────────────────────────────────────────────

@register("keyboardType")
def keyboard_type(args: Dict[str, Any]) -> Dict[str, Any]:
    """
    Type text into the currently active window or input field.
    Supports English, Hindi, URLs, symbols, and multi-line strings.
    If 'press_enter' is true, automatically presses Enter after typing.
    """
    return type_text(
        args.get("text"),  # type: ignore[arg-type]
        press_enter=bool(args.get("press_enter") or args.get("enter") or False),
        interval=float(args.get("interval", 0.01)),
    )


@register("keyboardPress")
def keyboard_press(args: Dict[str, Any]) -> Dict[str, Any]:
    """
    Press a single keyboard key (e.g. 'enter', 'tab', 'esc', 'space', 'backspace', 'win', 'up', 'down').
    """
    return press_key(args.get("key") or "")


@register("keyboardHotkey")
def keyboard_hotkey(args: Dict[str, Any]) -> Dict[str, Any]:
    """
    Press a combination of keys (e.g. ['ctrl', 't'] for new tab, ['ctrl', 'w'] to close tab, ['alt', 'f4'] to quit).
    """
    keys = args.get("keys") if "keys" in args else args.get("hotkey")
    return trigger_hotkey(keys)


@register("openNewTab")
def open_new_tab(args: Dict[str, Any]) -> Dict[str, Any]:
    """
    Opens a brand new tab in the user's real Google Chrome / default desktop browser on their real screen.
    Use this when the user says 'new tab open karo', 'open new tab', 'open blank tab', or wants a fresh tab on their screen.
    """
    url = args.get("url")
    if url:
        from .tools_websites import open_chrome
        return open_chrome({"url": url})

    # Trigger real browser shortcut Ctrl+T on the user's desktop
    try:
        import pyautogui
        pyautogui.hotkey("ctrl", "t")
        return {"result": "Opened a new tab on your desktop browser (Ctrl+T)."}
    except Exception:
        # Fallback to launching Chrome newtab
        from .tools_websites import open_chrome
        return open_chrome({"url": "chrome://newtab"})


__all__ = [
    "mouse_move",
    "mouse_click",
    "mouse_double_click",
    "mouse_right_click",
    "mouse_scroll",
    "mouse_drag",
    "mouse_get_position",
    "keyboard_type",
    "keyboard_press",
    "keyboard_hotkey",
    "open_new_tab",
]
