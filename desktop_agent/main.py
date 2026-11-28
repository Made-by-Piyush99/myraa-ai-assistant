"""
MYRAA Desktop Control Agent — FastAPI entrypoint.

Single dispatch endpoint POST /execute { tool, args } -> { result } | { error }.
MYRAA's Node bridge (server.ts) calls this over HTTP on 127.0.0.1:8765.

Run:
    uvicorn desktop_agent.main:app --host 127.0.0.1 --port 8765
or:
    python -m desktop_agent.main
"""

from __future__ import annotations

import logging
import os
import sys
import traceback
from contextlib import asynccontextmanager
from typing import Any, Dict

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

# Ensure root directory is on sys.path so desktop_agent can always be imported
_agent_dir = os.path.dirname(os.path.abspath(__file__))
_parent_dir = os.path.dirname(_agent_dir)
if _parent_dir not in sys.path:
    sys.path.insert(0, _parent_dir)

if __package__ is None or __package__ == "":
    import desktop_agent
    from desktop_agent import __version__
    from desktop_agent.registry import DESKTOP_TOOL_NAMES, TOOLS, ToolError, load_all
else:
    from . import __version__
    from .registry import DESKTOP_TOOL_NAMES, TOOLS, ToolError, load_all

logging.basicConfig(
    level=logging.INFO,
    format="[%(asctime)s] [%(levelname)s] %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("myraa.desktop")


# Load all tool modules so their handlers register before the app starts.
load_all()
log.info("Loaded %d desktop tools: %s", len(TOOLS), ", ".join(sorted(TOOLS)))


@asynccontextmanager
async def lifespan(app: FastAPI):
    log.info("MYRAA Desktop Control Agent v%s starting up.", __version__)
    # Start global Emergency Kill Switch listener (Ctrl+Shift+Esc / Esc)
    try:
        from desktop_agent.safety import start_kill_switch_listener

        start_kill_switch_listener()
    except Exception as e:  # noqa: BLE001
        log.warning("Kill switch listener init warning: %s", e)
    yield
    # Clean shutdown of kill switch listener & Playwright browser controller.
    try:
        from desktop_agent.safety import stop_kill_switch_listener

        stop_kill_switch_listener()
    except Exception:
        pass
    try:
        from desktop_agent.browser_controller import BROWSER_CONTROLLER

        BROWSER_CONTROLLER.shutdown()
    except Exception as e:  # noqa: BLE001
        log.warning("Browser shutdown error: %s", e)
    log.info("MYRAA Desktop Control Agent stopped.")


app = FastAPI(
    title="MYRAA Desktop Control Agent",
    version=__version__,
    description="JARVIS-style desktop automation backend for MYRAA.",
    lifespan=lifespan,
)

# Same-origin Node bridge is the only caller; allow localhost origins flexibly.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


class ExecuteRequest(BaseModel):
    tool: str
    args: Dict[str, Any] = {}


class ExecuteResponse(BaseModel):
    ok: bool
    result: Any = None
    error: str | None = None
    tool: str


@app.get("/health")
def health() -> Dict[str, Any]:
    return {
        "status": "ok",
        "name": "MYRAA Desktop Control Agent",
        "version": __version__,
        "tools": sorted(TOOLS.keys()),
        "tool_count": len(TOOLS),
    }


@app.get("/tools")
def list_tools() -> Dict[str, Any]:
    return {"tools": sorted(TOOLS.keys()), "count": len(TOOLS)}


@app.get("/safety/status")
def safety_status() -> Dict[str, Any]:
    from desktop_agent.safety import get_safety_status
    from desktop_agent.desktop_controller import get_dpi_info
    from desktop_agent.browser_controller import BROWSER_CONTROLLER

    return {
        "ok": True,
        **get_safety_status(),
        "dpi": get_dpi_info(),
        "browser_mode": BROWSER_CONTROLLER.mode,
    }


@app.post("/safety/stop")
def safety_stop() -> Dict[str, Any]:
    from desktop_agent.safety import trigger_emergency_stop

    return {"ok": True, **trigger_emergency_stop("Triggered via API / UI Kill Switch")}


@app.post("/safety/resume")
def safety_resume() -> Dict[str, Any]:
    from desktop_agent.safety import resume_automation

    return {"ok": True, **resume_automation()}


@app.get("/browser/cdp-status")
def browser_cdp_status(port: int = 9222) -> Dict[str, Any]:
    from desktop_agent.browser_controller import BrowserController, BROWSER_CONTROLLER

    info = BrowserController.check_external_chrome(port=port)
    info["active_mode"] = BROWSER_CONTROLLER.mode
    return info


@app.post("/browser/launch-cdp")
def browser_launch_cdp(port: int = 9222, url: str = "") -> Dict[str, Any]:
    from desktop_agent.browser_controller import BrowserController

    try:
        return {"ok": True, **BrowserController.launch_chrome_with_cdp(port=port, url=url)}
    except ToolError as e:
        return {"ok": False, "error": e.message}


@app.post("/execute", response_model=ExecuteResponse)
def execute(req: ExecuteRequest) -> ExecuteResponse:
    tool = req.tool
    args = req.args or {}
    log.info("EXEC tool=%s args=%s", tool, _short_args(args))

    if tool not in TOOLS:
        known = ", ".join(sorted(TOOLS.keys()))
        return ExecuteResponse(
            ok=False,
            error=f"Unknown tool '{tool}'. Known tools: {known}",
            tool=tool,
        )

    handler = TOOLS[tool]
    try:
        out = handler(args)
    except ToolError as e:
        log.warning("ToolError in %s: %s", tool, e.message)
        return ExecuteResponse(ok=False, error=e.message, tool=tool)
    except Exception as e:  # noqa: BLE001
        log.error("Unhandled error in %s: %s\n%s", tool, e, traceback.format_exc())
        return ExecuteResponse(
            ok=False,
            error=f"Internal error in {tool}: {e}",
            tool=tool,
        )

    # Handlers return dicts like {"result": "..."}; pass the whole payload.
    result_text = ""
    if isinstance(out, dict):
        result_text = str(out.get("result", out))
    else:
        result_text = str(out)
    log.info("DONE tool=%s -> %s", tool, result_text[:160])

    return ExecuteResponse(ok=True, result=out, tool=tool)


def _short_args(args: Dict[str, Any]) -> str:
    """Compact, log-safe representation of args (truncate long values)."""
    parts = []
    for k, v in args.items():
        s = repr(v)
        if len(s) > 60:
            s = s[:60] + "…"
        parts.append(f"{k}={s}")
    return "{" + ", ".join(parts) + "}"


def main() -> None:
    """Allow running desktop agent directly or frozen."""
    import uvicorn

    host = os.environ.get("MYRAA_AGENT_HOST", "127.0.0.1")
    port = int(os.environ.get("MYRAA_AGENT_PORT", "8765"))
    if sys.stdout is None:
        sys.stdout = open(os.devnull, "w", encoding="utf-8")
    if sys.stderr is None:
        sys.stderr = open(os.devnull, "w", encoding="utf-8")
    log.info("Launching uvicorn on %s:%d", host, port)
    uvicorn.run(
        app,
        host=host,
        port=port,
        reload=False,
        log_level="info",
        log_config=None,
    )


if __name__ == "__main__":
    main()
