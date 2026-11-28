"""
OS-Level Cursor, Mouse, Keyboard & Screen Controller for MYRAA.

Provides physical PC automation for desktop applications, OS dialogs, and non-DOM UI:
  - Fast hardware-accelerated screen capture via `mss` (with PIL ImageGrab fallback)
  - Full Windows Per-Monitor V2 DPI Awareness so coordinates match 1:1 on
    100%, 125%, 150%, and 200% display scaling without offset drift
  - Smooth interruptible cursor movement (`pyautogui` / Win32 `SetCursorPos`)
  - Mouse clicking, dragging (`start_x, start_y -> end_x, end_y`), scrolling
  - Unicode-safe keyboard typing (`pynput` / `pyautogui` / clipboard paste) & hotkeys
  - Integrated with `safety.py` Kill Switch (`Ctrl+Shift+Esc`, `Esc`, `(0,0)` corner)
"""

from __future__ import annotations

import base64
import ctypes
import io
import math
import platform
import time
from typing import Any, Dict, List, Optional, Tuple

from .registry import ToolError
from .safety import automation_guard, check_abort

# ─── Windows Per-Monitor V2 DPI Awareness ────────────────────────────────────

def ensure_dpi_awareness() -> None:
    """Configure Per-Monitor V2 DPI awareness so Win32 & mss coordinates match 1:1."""
    if platform.system() != "Windows":
        return
    try:
        # DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
        ctypes.windll.user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
        return
    except Exception:
        pass
    try:
        # PROCESS_PER_MONITOR_DPI_AWARE = 2
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
        return
    except Exception:
        pass
    try:
        ctypes.windll.user32.SetProcessDPIAware()
    except Exception:
        pass


ensure_dpi_awareness()

# Configure PyAutoGUI built-in failsafe cleanly (top-left corner check)
try:
    import pyautogui  # type: ignore

    pyautogui.FAILSAFE = True
    pyautogui.PAUSE = 0.02
except Exception:
    pass


# Win32 Constants
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
MOUSEEVENTF_RIGHTDOWN = 0x0008
MOUSEEVENTF_RIGHTUP = 0x0010
MOUSEEVENTF_MIDDLEDOWN = 0x0020
MOUSEEVENTF_MIDDLEUP = 0x0040
MOUSEEVENTF_WHEEL = 0x0800
KEYEVENTF_KEYUP = 0x0002


class POINT(ctypes.Structure):
    _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]


def get_dpi_info() -> Dict[str, Any]:
    """Return physical resolution, Windows DPI scaling %, and logical size."""
    ensure_dpi_awareness()
    phys_w, phys_h = get_screen_size()
    dpi = 96
    if platform.system() == "Windows":
        try:
            dpi = int(ctypes.windll.user32.GetDpiForSystem()) or 96
        except Exception:
            try:
                hdc = ctypes.windll.user32.GetDC(0)
                if hdc:
                    dpi = int(ctypes.windll.gdi32.GetDeviceCaps(hdc, 88)) or 96
                    ctypes.windll.user32.ReleaseDC(0, hdc)
            except Exception:
                dpi = 96
    scale = round(dpi / 96.0, 2)
    return {
        "width": phys_w,
        "height": phys_h,
        "logical_width": int(round(phys_w / scale)) if scale > 0 else phys_w,
        "logical_height": int(round(phys_h / scale)) if scale > 0 else phys_h,
        "dpi": dpi,
        "scale_factor": scale,
        "scaling_percent": int(round(scale * 100)),
        "dpi_aware": True,
    }


def get_screen_size() -> Tuple[int, int]:
    """Primary screen (width, height) in true hardware pixels."""
    if platform.system() == "Windows":
        try:
            u32 = ctypes.windll.user32
            w = int(u32.GetSystemMetrics(0))
            h = int(u32.GetSystemMetrics(1))
            if w > 0 and h > 0:
                return w, h
        except Exception:
            pass
    try:
        import pyautogui

        w, h = pyautogui.size()
        return int(w), int(h)
    except Exception:
        pass
    return 1920, 1080


def get_current_pos() -> Tuple[int, int]:
    """Current physical cursor (x, y) in hardware pixels."""
    if platform.system() == "Windows":
        try:
            pt = POINT()
            ctypes.windll.user32.GetCursorPos(ctypes.byref(pt))
            return int(pt.x), int(pt.y)
        except Exception:
            pass
    try:
        import pyautogui

        x, y = pyautogui.position()
        return int(x), int(y)
    except Exception:
        pass
    return 0, 0


def parse_coordinate(val: Any, total_dim: int, current_val: int) -> int:
    """Resolve ints, floats, 0..1 normalized fractions, or percentage strings ('50%')."""
    if val is None:
        return current_val
    if isinstance(val, (int, float)):
        if 0.0 < val < 1.0:
            return int(val * total_dim)
        return int(round(val))
    if isinstance(val, str):
        v = val.strip()
        if v.endswith("%"):
            try:
                pct = float(v[:-1].strip())
                return int((pct / 100.0) * total_dim)
            except Exception:
                pass
        try:
            f = float(v)
            if 0.0 < f < 1.0:
                return int(f * total_dim)
            return int(round(f))
        except Exception:
            pass
    return current_val


def clamp_coords(x: Any, y: Any) -> Tuple[int, int]:
    """Clamp target coordinates strictly inside valid physical screen bounds."""
    sw, sh = get_screen_size()
    cx, cy = get_current_pos()
    tx = max(0, min(sw - 1, parse_coordinate(x, sw, cx)))
    ty = max(0, min(sh - 1, parse_coordinate(y, sh, cy)))
    return tx, ty


def normalize_input_coords(x: Any, y: Any, *, logical_coords: bool = False) -> Tuple[int, int]:
    """Convert optional DPI-scaled logical coordinates into physical pixels if requested."""
    if not logical_coords:
        return clamp_coords(x, y)
    info = get_dpi_info()
    scale = float(info.get("scale_factor", 1.0)) or 1.0
    sw, sh = info["width"], info["height"]
    cx, cy = get_current_pos()
    px = parse_coordinate(x, info["logical_width"], int(cx / scale)) * scale
    py = parse_coordinate(y, info["logical_height"], int(cy / scale)) * scale
    return max(0, min(sw - 1, int(round(px)))), max(0, min(sh - 1, int(round(py))))


# ─── Fast Screen Capture (mss + PIL fallback) ────────────────────────────────

def capture_screen_pil(monitor_index: int = 1):
    """Capture desktop screenshot rapidly using mss (all monitors=0, primary=1)."""
    from PIL import Image, ImageGrab

    try:
        import mss

        with mss.mss() as sct:
            idx = monitor_index if 0 <= monitor_index < len(sct.monitors) else 1
            raw = sct.grab(sct.monitors[idx])
            return Image.frombytes("RGB", raw.size, raw.bgra, "raw", "BGRX")
    except Exception:
        # Fallback cleanly to Pillow ImageGrab
        return ImageGrab.grab(all_screens=(monitor_index == 0))


def screen_capture(
    *,
    include_image: bool = True,
    max_dim: int = 1280,
    monitor: int = 1,
    quality: int = 65,
) -> Dict[str, Any]:
    """Capture full screen using mss, returning DPI metadata and optional compact base64 JPEG."""
    check_abort(check_corner=False)
    ensure_dpi_awareness()
    try:
        img = capture_screen_pil(monitor_index=monitor)
    except Exception as e:
        raise ToolError(f"Screen capture failed: {e}") from e

    dpi_meta = get_dpi_info()
    result: Dict[str, Any] = {
        "result": f"Captured screen ({img.width}x{img.height}, DPI {dpi_meta['scaling_percent']}%).",
        "width": img.width,
        "height": img.height,
        "dpi_scale": dpi_meta["scale_factor"],
        "scaling_percent": dpi_meta["scaling_percent"],
        "logical_width": dpi_meta["logical_width"],
        "logical_height": dpi_meta["logical_height"],
    }

    if include_image:
        max_d = max(320, min(2560, int(max_dim or 1280)))
        if max(img.size) > max_d:
            ratio = max_d / max(img.size)
            small = img.resize((max(1, int(img.width * ratio)), max(1, int(img.height * ratio))))
        else:
            small = img
        buf = io.BytesIO()
        small.convert("RGB").save(buf, format="JPEG", quality=int(quality))
        result["image_base64"] = base64.b64encode(buf.getvalue()).decode("ascii")
        result["image_mime"] = "image/jpeg"
        result["encoded_width"] = small.width
        result["encoded_height"] = small.height
    return result


# ─── OS Mouse Operations (Interruptible + DPI-aware) ──────────────────────────

def _smooth_move_steps(target_x: int, target_y: int, duration: float) -> None:
    """Smoothly interpolate cursor towards (target_x, target_y) with kill-switch checks."""
    start_x, start_y = get_current_pos()
    dx = target_x - start_x
    dy = target_y - start_y
    if duration <= 0.02 or (abs(dx) <= 2 and abs(dy) <= 2):
        if platform.system() == "Windows":
            ctypes.windll.user32.SetCursorPos(int(target_x), int(target_y))
        else:
            import pyautogui
            pyautogui.moveTo(target_x, target_y, duration=0)
        return

    steps = max(4, min(40, int(duration / 0.015)))
    sleep_step = duration / steps
    for i in range(1, steps + 1):
        # Only trip corner failsafe if moving away from (0,0) and user slams pointer back into top-left corner
        check_abort(check_corner=(i > 2 and (target_x > 10 or target_y > 10)))
        # Smooth ease-out quadratic interpolation
        t = i / steps
        ease = 1 - (1 - t) * (1 - t)
        nx = int(round(start_x + dx * ease))
        ny = int(round(start_y + dy * ease))
        if platform.system() == "Windows":
            ctypes.windll.user32.SetCursorPos(nx, ny)
        else:
            import pyautogui
            pyautogui.moveTo(nx, ny, duration=0)
        time.sleep(sleep_step)


def move_mouse(
    x: Any,
    y: Any,
    *,
    smooth: bool = True,
    duration: float = 0.2,
    logical_coords: bool = False,
) -> Dict[str, Any]:
    with automation_guard(check_corner=False):
        tx, ty = normalize_input_coords(x, y, logical_coords=logical_coords)
        dur = max(0.0, min(2.0, float(duration))) if smooth else 0.0
        _smooth_move_steps(tx, ty, dur)
        cx, cy = get_current_pos()
        return {"result": f"Mouse moved cleanly to ({cx}, {cy}).", "x": cx, "y": cy}


def click_mouse(
    x: Any = None,
    y: Any = None,
    *,
    button: str = "left",
    clicks: int = 1,
    logical_coords: bool = False,
) -> Dict[str, Any]:
    with automation_guard(check_corner=True):
        btn = str(button or "left").lower().strip()
        cnt = max(1, min(3, int(clicks or 1)))
        if btn == "double":
            btn = "left"
            cnt = 2

        if x is not None and y is not None:
            tx, ty = normalize_input_coords(x, y, logical_coords=logical_coords)
            _smooth_move_steps(tx, ty, 0.12)
            time.sleep(0.03)
        else:
            tx, ty = get_current_pos()

        check_abort(check_corner=True)

        if platform.system() == "Windows":
            u32 = ctypes.windll.user32
            u32.SetCursorPos(tx, ty)
            time.sleep(0.02)
            for i in range(cnt):
                check_abort(check_corner=True)
                if btn == "right":
                    u32.mouse_event(MOUSEEVENTF_RIGHTDOWN, 0, 0, 0, 0)
                    time.sleep(0.03)
                    u32.mouse_event(MOUSEEVENTF_RIGHTUP, 0, 0, 0, 0)
                elif btn == "middle":
                    u32.mouse_event(MOUSEEVENTF_MIDDLEDOWN, 0, 0, 0, 0)
                    time.sleep(0.03)
                    u32.mouse_event(MOUSEEVENTF_MIDDLEUP, 0, 0, 0, 0)
                else:
                    u32.mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0)
                    time.sleep(0.03)
                    u32.mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0)
                if i < cnt - 1:
                    time.sleep(0.06)
        else:
            import pyautogui
            pyautogui.click(x=tx, y=ty, clicks=cnt, button=btn)

        return {
            "result": f"Clicked {btn} mouse button ({cnt}x) at ({tx}, {ty}).",
            "x": tx,
            "y": ty,
            "button": btn,
            "clicks": cnt,
        }


def drag_mouse(
    *,
    start_x: Any = None,
    start_y: Any = None,
    end_x: Any = None,
    end_y: Any = None,
    duration: float = 0.45,
    button: str = "left",
    logical_coords: bool = False,
) -> Dict[str, Any]:
    with automation_guard(check_corner=True):
        if end_x is None or end_y is None:
            raise ToolError("Parameters 'end_x' and 'end_y' are required for mouse drag.")
        if start_x is not None and start_y is not None:
            sx, sy = normalize_input_coords(start_x, start_y, logical_coords=logical_coords)
            _smooth_move_steps(sx, sy, 0.12)
            time.sleep(0.03)
        else:
            sx, sy = get_current_pos()

        ex, ey = normalize_input_coords(end_x, end_y, logical_coords=logical_coords)
        btn = str(button or "left").lower().strip()
        dur = max(0.05, min(3.0, float(duration or 0.45)))

        if platform.system() == "Windows":
            u32 = ctypes.windll.user32
            down_flag = MOUSEEVENTF_RIGHTDOWN if btn == "right" else MOUSEEVENTF_LEFTDOWN
            up_flag = MOUSEEVENTF_RIGHTUP if btn == "right" else MOUSEEVENTF_LEFTUP
            u32.SetCursorPos(sx, sy)
            u32.mouse_event(down_flag, 0, 0, 0, 0)
            time.sleep(0.04)
            try:
                _smooth_move_steps(ex, ey, dur)
            finally:
                # Always release mouse button even if kill switch interrupts mid-drag!
                u32.mouse_event(up_flag, 0, 0, 0, 0)
        else:
            import pyautogui
            pyautogui.moveTo(sx, sy)
            pyautogui.dragTo(ex, ey, duration=dur, button=btn)

        return {
            "result": f"Dragged {btn} button from ({sx}, {sy}) to ({ex}, {ey}).",
            "start_x": sx,
            "start_y": sy,
            "end_x": ex,
            "end_y": ey,
        }


def scroll_mouse(clicks: int = -5, direction: str = "") -> Dict[str, Any]:
    with automation_guard(check_corner=True):
        dir_norm = str(direction or "").lower().strip()
        amt = int(clicks)
        if dir_norm == "down" and amt > 0:
            amt = -amt
        elif dir_norm == "up" and amt < 0:
            amt = abs(amt)

        if platform.system() == "Windows":
            ctypes.windll.user32.mouse_event(MOUSEEVENTF_WHEEL, 0, 0, amt * 120, 0)
        else:
            import pyautogui
            pyautogui.scroll(amt)
        return {"result": f"Scrolled mouse wheel by {amt} clicks.", "clicks": amt}


# ─── OS Keyboard Operations ───────────────────────────────────────────────────

_KEY_ALIASES: Dict[str, str] = {
    "return": "enter",
    "ret": "enter",
    "escape": "esc",
    "spacebar": "space",
    "control": "ctrl",
    "windows": "win",
    "super": "win",
    "del": "delete",
    "ins": "insert",
    "pgup": "pageup",
    "pgdn": "pagedown",
    "arrowup": "up",
    "arrowdown": "down",
    "arrowleft": "left",
    "arrowright": "right",
}

_VK_MAP: Dict[str, int] = {
    "enter": 0x0D,
    "tab": 0x09,
    "esc": 0x1B,
    "space": 0x20,
    "backspace": 0x08,
    "delete": 0x2E,
    "up": 0x26,
    "down": 0x28,
    "left": 0x25,
    "right": 0x27,
    "win": 0x5B,
    "home": 0x24,
    "end": 0x23,
    "pageup": 0x21,
    "pagedown": 0x22,
}


def press_key(key: str) -> Dict[str, Any]:
    with automation_guard(check_corner=True):
        if not key:
            raise ToolError("Parameter 'key' is required.")
        k = _KEY_ALIASES.get(str(key).strip().lower(), str(key).strip().lower())
        if platform.system() == "Windows" and k in _VK_MAP:
            u32 = ctypes.windll.user32
            vk = _VK_MAP[k]
            u32.keybd_event(vk, 0, 0, 0)
            time.sleep(0.03)
            u32.keybd_event(vk, 0, KEYEVENTF_KEYUP, 0)
            return {"result": f"Pressed key '{k}'."}
        try:
            import pyautogui
            pyautogui.press(k)
            return {"result": f"Pressed key '{k}'."}
        except Exception as e:
            raise ToolError(f"Could not press key '{k}': {e}") from e


def type_text(text: str, *, press_enter: bool = False, interval: float = 0.01) -> Dict[str, Any]:
    with automation_guard(check_corner=True):
        if text is None:
            raise ToolError("Parameter 'text' is required.")
        s = str(text)
        if not s:
            return {"result": "Empty text provided."}

        typed = False
        # Short pure ASCII alphanumeric can type directly key-by-key
        if len(s) < 20 and s.isalnum():
            try:
                import pyautogui
                pyautogui.write(s, interval=max(0.0, float(interval)))
                typed = True
            except Exception:
                pass

        if not typed:
            # pynput Controller handles unicode or clipboard fallback reliably
            try:
                import pyperclip

                pyperclip.copy(s)
                time.sleep(0.04)
                if platform.system() == "Windows":
                    u32 = ctypes.windll.user32
                    u32.keybd_event(0x11, 0, 0, 0)  # CTRL
                    u32.keybd_event(0x56, 0, 0, 0)  # V
                    time.sleep(0.02)
                    u32.keybd_event(0x56, 0, KEYEVENTF_KEYUP, 0)
                    u32.keybd_event(0x11, 0, KEYEVENTF_KEYUP, 0)
                else:
                    import pyautogui
                    pyautogui.hotkey("ctrl", "v")
                typed = True
            except Exception:
                try:
                    from pynput.keyboard import Controller  # type: ignore

                    kb = Controller()
                    kb.type(s)
                    typed = True
                except Exception as e:
                    raise ToolError(f"Keyboard typing failed: {e}") from e

        if press_enter:
            time.sleep(0.05)
            press_key("enter")

        preview = s[:40] + ("..." if len(s) > 40 else "")
        return {
            "result": f"Typed '{preview}' ({len(s)} chars)" + (" [and pressed Enter]" if press_enter else "") + "."
        }


def trigger_hotkey(keys: Any) -> Dict[str, Any]:
    with automation_guard(check_corner=True):
        if isinstance(keys, str):
            raw_list = [p.strip() for p in keys.replace("+", " ").split() if p.strip()]
        elif isinstance(keys, list):
            raw_list = [str(k).strip() for k in keys if str(k).strip()]
        else:
            raise ToolError("Parameter 'keys' (e.g. ['ctrl', 'c']) is required.")

        if not raw_list:
            raise ToolError("Keys list cannot be empty.")

        normalized = [_KEY_ALIASES.get(k.lower(), k.lower()) for k in raw_list]
        try:
            import pyautogui
            pyautogui.hotkey(*normalized)
            return {"result": f"Triggered hotkey: {' + '.join(normalized)}."}
        except Exception as e:
            raise ToolError(f"Hotkey execution failed: {e}") from e


__all__ = [
    "ensure_dpi_awareness",
    "get_dpi_info",
    "get_screen_size",
    "get_current_pos",
    "parse_coordinate",
    "clamp_coords",
    "normalize_input_coords",
    "capture_screen_pil",
    "screen_capture",
    "move_mouse",
    "click_mouse",
    "drag_mouse",
    "scroll_mouse",
    "press_key",
    "type_text",
    "trigger_hotkey",
]
