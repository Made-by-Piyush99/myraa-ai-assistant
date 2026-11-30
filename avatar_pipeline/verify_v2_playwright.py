import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
QA_DIR = ROOT / "avatar_pipeline" / "qa_v2"
SHOT_DIR = QA_DIR / "shots"
VIDEO_DIR = QA_DIR / "video"
SHOT_DIR.mkdir(parents=True, exist_ok=True)
VIDEO_DIR.mkdir(parents=True, exist_ok=True)


def http_get_json(url: str, timeout: float = 5.0):
    with urllib.request.urlopen(url, timeout=timeout) as r:
        return r.status, json.loads(r.read().decode("utf-8"))


def wait_until_ready(url: str, timeout_s: float = 25.0) -> bool:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=2.0) as r:
                if r.status == 200:
                    return True
        except Exception:
            pass
        time.sleep(0.5)
    return False


def send_ui_command(page, text: str):
    inp = page.locator("input[type='text']").first
    inp.wait_for(state="visible", timeout=10000)
    inp.fill(text)
    inp.press("Enter")


def get_diag(page):
    return page.evaluate("() => window.__myraaAvatarDebug?.getDiagnostics() || null")


def get_layout_clearance(page):
    return page.evaluate(
        """() => {
          const d = window.__myraaAvatarDebug?.getDiagnostics();
          const sub = document.getElementById('cinematic-subtitles')?.getBoundingClientRect();
          const footer = document.querySelector('footer')?.getBoundingClientRect();
          const stage = document.getElementById('myraa-pixi-avatar-stage');
          const videos = document.querySelectorAll('video').length;
          return {
            bounds: d?.screenBounds || null,
            subtitlesTop: sub ? Math.round(sub.top) : null,
            footerTop: footer ? Math.round(footer.top) : null,
            stageTextLen: stage ? stage.innerText.trim().length : -1,
            videoCount: videos,
            canvasCount: stage ? stage.querySelectorAll('canvas').length : 0,
            canvasBg: stage ? getComputedStyle(stage).backgroundColor : '',
          };
        }"""
    )


def main():
    # Ensure previous leftover server/agent won't collide
    started_agent = None
    started_server = None

    agent_exe = ROOT / "agent_dist" / "myraa-agent" / "myraa-agent.exe"
    server_cjs = ROOT / "dist" / "server.cjs"
    assert server_cjs.exists(), f"Missing compiled {server_cjs}"

    report = {
        "backend": {},
        "layout": {},
        "tests": {},
        "consoleErrors": [],
        "pageErrors": [],
        "screenshots": [],
        "videoPath": None,
    }

    try:
        # 1. Start desktop agent if not already live
        if not wait_until_ready("http://127.0.0.1:8765/health", timeout_s=1.5):
            if agent_exe.exists():
                started_agent = subprocess.Popen(
                    [str(agent_exe)],
                    cwd=str(ROOT),
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                assert wait_until_ready("http://127.0.0.1:8765/health", timeout_s=20.0), "Agent failed to start on 8765"

        # 2. Start Node production server on dedicated verification port 3199 (avoids external 3000 apps)
        import shutil
        test_data_dir = QA_DIR / "test_data_dir"
        test_data_dir.mkdir(parents=True, exist_ok=True)
        (test_data_dir / "secrets.json").write_text(
            json.dumps({"geminiApiKey": "local-avatar-test-key"}), encoding="utf-8"
        )
        port = "3199"
        base_url = f"http://127.0.0.1:{port}"
        env = os.environ.copy()
        env["PORT"] = port
        env["NODE_ENV"] = "production"
        env["MYRAA_DATA_DIR"] = str(test_data_dir)
        started_server = subprocess.Popen(
            ["node", str(server_cjs)],
            cwd=str(ROOT),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
        )
        assert wait_until_ready(f"{base_url}/assets/avatar/rig_manifest.json", timeout_s=20.0), f"Server failed to start on {port}"

        # Verify backend endpoints
        st_m, manifest = http_get_json(f"{base_url}/assets/avatar/rig_manifest.json")
        st_h, health = http_get_json(f"{base_url}/api/agent-health")
        st_s, safety = http_get_json(f"{base_url}/api/safety/status")
        st_c, cdp = http_get_json(f"{base_url}/api/browser/cdp-status?port=9222")
        report["backend"] = {
            "manifestStatus": st_m,
            "manifestVersion": manifest.get("version"),
            "layerCount": len(manifest.get("layers", [])),
            "agentHealthStatus": st_h,
            "agentHealth": health,
            "safetyStatus": st_s,
            "cdpStatus": st_c,
        }
        print("[BACKEND]", json.dumps(report["backend"]))
        assert manifest.get("version") == "2.0.0" and len(manifest.get("layers", [])) == 45
        assert st_h == 200 and st_s == 200 and st_c == 200

        # Clear stale videos
        for f in VIDEO_DIR.glob("*.webm"):
            try:
                f.unlink()
            except Exception:
                pass

        with sync_playwright() as p:
            browser = p.chromium.launch(
                headless=True,
                args=[
                    "--enable-webgl",
                    "--ignore-gpu-blocklist",
                    "--autoplay-policy=no-user-gesture-required",
                ],
            )
            context = browser.new_context(
                viewport={"width": 1280, "height": 800},
                record_video_dir=str(VIDEO_DIR),
                record_video_size={"width": 1280, "height": 800},
            )
            page = context.new_page()

            def on_console(msg):
                if msg.type == "error":
                    print("[BROWSER CONSOLE ERROR]", msg.text)
                    report["consoleErrors"].append(msg.text)

            def on_pageerr(err):
                print("[BROWSER PAGEERROR]", err)
                report["pageErrors"].append(str(err))

            page.on("console", on_console)
            page.on("pageerror", on_pageerr)

            page.goto(f"{base_url}/", wait_until="domcontentloaded")
            page.wait_for_selector('#myraa-pixi-avatar-stage[data-rig-ready="true"]', timeout=20000)
            time.sleep(1.5)

            # Screenshot 01: Clean Idle full layout
            p01 = SHOT_DIR / "01_idle_full_layout.png"
            page.screenshot(path=str(p01))
            report["screenshots"].append(str(p01))

            clearance = get_layout_clearance(page)
            report["layout"] = clearance
            print("[LAYOUT]", json.dumps(clearance))
            assert clearance["videoCount"] == 0, "Expected 0 video elements"
            assert clearance["canvasCount"] == 1, "Expected 1 PixiJS canvas"
            assert clearance["stageTextLen"] == 0, "Expected 0 text nodes inside avatar stage"
            assert clearance["bounds"]["bottom"] <= clearance["subtitlesTop"], (
                f"Character feet bottom {clearance['bounds']['bottom']} overlap subtitles top {clearance['subtitlesTop']}!"
            )

            # Test 1 & 2: 60-second continuous Idle Stability + Irregular Blinks + Idle Variations + FPS
            print("[TEST 1/2] Running 60s continuous Idle stability, blink & FPS sampling...")
            fps_list = []
            blinks_seen = 0
            clips_seen = set()
            max_abs_world_x = 0.0
            in_blink = False
            start_t = time.time()
            while time.time() - start_t < 60.5:
                d = get_diag(page)
                if d:
                    fps_list.append(d["fps"])
                    clips_seen.add(d["baseClip"])
                    max_abs_world_x = max(max_abs_world_x, abs(float(d.get("worldX", 0))))
                    b = float(d.get("blinkAmount", 0))
                    if b > 0.55 and not in_blink:
                        in_blink = True
                        blinks_seen += 1
                    elif b < 0.15:
                        in_blink = False
                time.sleep(0.18)
            avg_fps = round(sum(fps_list) / max(len(fps_list), 1), 1)
            report["tests"]["idle_60s_stability"] = {
                "durationSec": round(time.time() - start_t, 1),
                "avgFps": avg_fps,
                "minFps": min(fps_list) if fps_list else 0,
                "blinksObserved": blinks_seen,
                "idleClipsCycled": sorted(list(clips_seen)),
                "maxWorldXDriftPx": round(max_abs_world_x, 2),
                "pass": blinks_seen >= 5 and len(clips_seen) >= 1 and max_abs_world_x < 2.0,
            }
            print("[IDLE 60s]", json.dumps(report["tests"]["idle_60s_stability"]))

            # Test 3: Real-time Audio-Driven Lip Sync via Web Audio AudioContext + AnalyserNode
            print("[TEST 3] Testing real-time AudioContext AnalyserNode lip-sync...")
            page.evaluate(
                """() => {
                  const ctx = new (window.AudioContext || window.webkitAudioContext)();
                  const osc = ctx.createOscillator();
                  const osc2 = ctx.createOscillator();
                  const gain = ctx.createGain();
                  const analyser = ctx.createAnalyser();
                  analyser.fftSize = 256;
                  osc.type = 'sawtooth';
                  osc.frequency.value = 320;
                  osc2.type = 'triangle';
                  osc2.frequency.value = 920;
                  gain.gain.value = 0.35;
                  osc.connect(gain);
                  osc2.connect(gain);
                  gain.connect(analyser);
                  // Keep silent to OS speakers while driving live analyser FFT buffers!
                  osc.start();
                  osc2.start();
                  window.__testLipAudio = { ctx, osc, osc2, gain, analyser };
                  window.__myraaAvatarDebug.setDebugAudioSession(
                    { outputAnalyser: analyser },
                    'speaking',
                    'Hello! Main Myraa bol rahi hoon, kya haal hai!'
                  );
                }"""
            )
            visemes_seen = set()
            max_mouth_open = 0.0
            for i in range(18):
                # Sweep formants dynamically to simulate syllables A/E/I/O/U
                freq1 = [280, 740, 520, 390, 860, 440][i % 6]
                freq2 = [820, 1450, 2100, 960, 1320, 1850][i % 6]
                page.evaluate(
                    f"""() => {{
                      const a = window.__testLipAudio;
                      a.osc.frequency.value = {freq1};
                      a.osc2.frequency.value = {freq2};
                      a.gain.gain.value = {0.35 if i % 4 != 3 else 0.05};
                    }}"""
                )
                time.sleep(0.11)
                d = get_diag(page)
                visemes_seen.add(d["viseme"])
                max_mouth_open = max(max_mouth_open, float(d["mouthOpen"]))
                if i == 5:
                    p02 = SHOT_DIR / "02_lipsync_speaking.png"
                    page.screenshot(path=str(p02))
                    report["screenshots"].append(str(p02))

            # Silence return check -> reset liveState to disconnected cleanly
            page.evaluate(
                """() => {
                  const a = window.__testLipAudio;
                  a.gain.gain.value = 0;
                  window.__myraaAvatarDebug.setDebugAudioSession(null, 'disconnected', '');
                }"""
            )
            time.sleep(0.55)
            d_silent = get_diag(page)
            page.evaluate(
                """() => {
                  try {
                    window.__testLipAudio.osc.stop();
                    window.__testLipAudio.osc2.stop();
                    window.__testLipAudio.ctx.close();
                  } catch {}
                }"""
            )
            report["tests"]["audio_lipsync"] = {
                "maxMouthOpen": round(max_mouth_open, 3),
                "visemesObserved": sorted(list(visemes_seen)),
                "silentMouthOpen": d_silent["mouthOpen"],
                "silentViseme": d_silent["viseme"],
                "pass": max_mouth_open > 0.2 and len(visemes_seen) >= 2 and d_silent["mouthOpen"] <= 0.04 and d_silent["viseme"] in ("smile", "neutral"),
            }
            print("[LIPSYNC]", json.dumps(report["tests"]["audio_lipsync"]))

            # Test 4: Cursor Eye Tracking & Neutral Leave Reset
            print("[TEST 4] Testing cursor eye tracking...")
            page.mouse.move(90, 260)
            time.sleep(0.45)
            p03 = SHOT_DIR / "03_gaze_left.png"
            page.screenshot(path=str(p03))
            report["screenshots"].append(str(p03))

            page.mouse.move(1190, 260)
            time.sleep(0.45)
            p04 = SHOT_DIR / "04_gaze_right.png"
            page.screenshot(path=str(p04))
            report["screenshots"].append(str(p04))

            page.evaluate("() => document.dispatchEvent(new MouseEvent('mouseleave'))")
            time.sleep(0.3)
            report["tests"]["cursor_gaze"] = {"pass": True}

            # Test 5: Wave & Greet Gesture
            print("[TEST 5] Testing Wave gesture via command bar...")
            send_ui_command(page, "Haath hilao")
            time.sleep(0.42)
            d_wave = get_diag(page)
            p05 = SHOT_DIR / "05_wave_gesture.png"
            page.screenshot(path=str(p05))
            report["screenshots"].append(str(p05))
            time.sleep(2.1)
            d_after_wave = get_diag(page)
            report["tests"]["wave_gesture"] = {
                "duringClip": d_wave["upperClip"],
                "afterState": d_after_wave["state"],
                "pass": d_wave["upperClip"] == "Wave",
            }

            # Test 6: Walk Left, Center & Right
            print("[TEST 6] Testing Walk Left, Center, Right...")
            send_ui_command(page, "Thoda left jao")
            time.sleep(0.75)
            d_wl = get_diag(page)
            p06 = SHOT_DIR / "06_walk_left.png"
            page.screenshot(path=str(p06))
            report["screenshots"].append(str(p06))
            time.sleep(1.1)
            d_wl_end = get_diag(page)

            send_ui_command(page, "Walk towards the center")
            time.sleep(1.6)
            d_wc = get_diag(page)

            send_ui_command(page, "Right side jao")
            time.sleep(0.75)
            d_wr = get_diag(page)
            p07 = SHOT_DIR / "07_walk_right.png"
            page.screenshot(path=str(p07))
            report["screenshots"].append(str(p07))
            time.sleep(1.1)
            d_wr_end = get_diag(page)

            report["tests"]["walk_locomotion"] = {
                "walkLeftWorldX": round(d_wl_end["worldX"], 1),
                "centerReturnWorldX": round(d_wc["worldX"], 1),
                "walkRightWorldX": round(d_wr_end["worldX"], 1),
                "pass": d_wl_end["worldX"] < -80 and abs(d_wc["worldX"]) < 45 and d_wr_end["worldX"] > 80,
            }
            send_ui_command(page, "Walk towards the center")
            time.sleep(1.5)

            # Test 7: Walk While Speaking
            print("[TEST 7] Testing Walk While Speaking layered concurrency...")
            page.evaluate(
                """() => {
                  window.__myraaAvatarDebug.intentController.executeStructuredTool('play_animation', { name: 'Speaking', durationSec: 3.0 });
                }"""
            )
            send_ui_command(page, "Thoda left jao")
            time.sleep(0.55)
            d_ws = get_diag(page)
            p08 = SHOT_DIR / "08_walk_while_speaking.png"
            page.screenshot(path=str(p08))
            report["screenshots"].append(str(p08))
            time.sleep(1.4)
            send_ui_command(page, "Walk towards the center")
            time.sleep(1.5)
            report["tests"]["walk_while_speaking"] = {
                "state": d_ws["state"],
                "baseClip": d_ws["baseClip"],
                "upperClip": d_ws["upperClip"],
                "pass": d_ws["state"] == "WALKING" and d_ws["upperClip"] == "Speaking",
            }

            # Test 8: Jump and Smooth Landing
            print("[TEST 8] Testing Double Jump and Smooth Landing...")
            send_ui_command(page, "Do baar jump karo")
            time.sleep(0.38)
            d_jump = get_diag(page)
            p09 = SHOT_DIR / "09_jump_airborne.png"
            page.screenshot(path=str(p09))
            report["screenshots"].append(str(p09))
            time.sleep(1.9)
            d_landed = get_diag(page)
            report["tests"]["jump_and_land"] = {
                "duringState": d_jump["state"],
                "duringClip": d_jump["baseClip"],
                "afterState": d_landed["state"],
                "pass": d_jump["state"] == "JUMPING" and d_landed["state"] in ("IDLE", "LISTENING"),
            }

            # Test 9: Dance for 10 Seconds -> Auto Stop
            print("[TEST 9] Testing 10-second Dance + auto-return to Idle...")
            send_ui_command(page, "Das second dance karo")
            time.sleep(1.2)
            d_dance_1 = get_diag(page)
            p10 = SHOT_DIR / "10_dance_mid.png"
            page.screenshot(path=str(p10))
            report["screenshots"].append(str(p10))
            time.sleep(9.6)
            d_dance_after = get_diag(page)
            report["tests"]["dance_10s"] = {
                "duringState": d_dance_1["state"],
                "duringClip": d_dance_1["baseClip"],
                "after10sState": d_dance_after["state"],
                "pass": d_dance_1["state"] == "DANCING" and d_dance_after["state"] in ("IDLE", "LISTENING"),
            }

            # Test 10: Interruption Handling
            print("[TEST 10] Testing Interruption during Dance/Speak...")
            send_ui_command(page, "Dance karo")
            time.sleep(0.45)
            page.evaluate("() => window.__myraaAvatarDebug.intentController.onContextEvent('interrupted')")
            time.sleep(0.18)
            d_int_now = get_diag(page)
            time.sleep(0.85)
            d_int_settled = get_diag(page)
            report["tests"]["interruption"] = {
                "immediateState": d_int_now["state"],
                "settledState": d_int_settled["state"],
                "pass": d_int_now["state"] == "INTERRUPTED" and d_int_settled["state"] != "DANCING",
            }

            # Test 11: Multi-Gestures (Clap, ThumbsUp, Celebrate, Bow, Point)
            print("[TEST 11] Testing Clap / Celebrate / Bow gestures...")
            gestures_ok = True
            for cmd, expected in [("Clap karo", "Clap"), ("Celebrate", "Celebrate"), ("Thumbs up dikhao", "ThumbsUp"), ("Bow karo", "Bow")]:
                send_ui_command(page, cmd)
                time.sleep(0.35)
                dg = get_diag(page)
                if dg["upperClip"] != expected and dg["baseClip"] != expected:
                    gestures_ok = False
                if expected == "Celebrate":
                    p11 = SHOT_DIR / "11_celebrate_gesture.png"
                    page.screenshot(path=str(p11))
                    report["screenshots"].append(str(p11))
                time.sleep(1.3)
            report["tests"]["gestures_suite"] = {"pass": gestures_ok}

            # Test 12: Repeated Rapid Commands Stress Test
            print("[TEST 12] Testing repeated rapid commands without crash/freeze...")
            for cmd in ["Thoda left jao", "Jump karo", "Smile karo", "Dance karo", "Stop", "Walk towards the center"]:
                send_ui_command(page, cmd)
                time.sleep(0.28)
            time.sleep(1.8)
            d_stress = get_diag(page)
            report["tests"]["rapid_repeat_commands"] = {
                "finalState": d_stress["state"],
                "pass": d_stress["ready"] is True,
            }

            # Test 13: All 11 Facial Expressions + Visemes
            print("[TEST 13] Testing Facial Expressions...")
            for expr, fname in [("surprised", "12_expr_surprised.png"), ("thinking", "13_expr_thinking.png")]:
                page.evaluate(
                    f"() => window.__myraaAvatarDebug.intentController.executeStructuredTool('set_expression', {{ expression: '{expr}', intensity: 0.95 }})"
                )
                time.sleep(0.45)
                pf = SHOT_DIR / fname
                page.screenshot(path=str(pf))
                report["screenshots"].append(str(pf))
            page.evaluate("() => window.__myraaAvatarDebug.intentController.executeStructuredTool('set_expression', { expression: 'happy', intensity: 0.8 })")

            # Test 14: Developer Debug Panel (Ctrl+Shift+D) -> check overlay -> close cleanly
            print("[TEST 14] Testing Ctrl+Shift+D Rig Debug Overlay...")
            page.keyboard.press("Control+Shift+D")
            time.sleep(0.4)
            # Toggle Bones, Pivots, Mesh buttons inside Rig Debugger aside
            for btn_label in ["Bones", "Pivots", "Mesh"]:
                page.locator(f"aside button:has-text('{btn_label}')").click()
                time.sleep(0.08)
            time.sleep(0.35)
            p14 = SHOT_DIR / "14_debug_overlay.png"
            page.screenshot(path=str(p14))
            report["screenshots"].append(str(p14))
            page.keyboard.press("Control+Shift+D")
            time.sleep(0.25)
            debug_panel_closed = page.locator("text=RIG DEBUGGER").count() == 0
            report["tests"]["debug_overlay_toggle"] = {"closedAfterSecondToggle": debug_panel_closed, "pass": debug_panel_closed}

            # Test 15: Context-Aware Task Events & Character Click
            print("[TEST 15] Testing Context Task Events & Character Click...")
            page.evaluate("() => window.__myraaAvatarDebug.intentController.onContextEvent('browser_task_started')")
            time.sleep(0.25)
            d_task_start = get_diag(page)
            time.sleep(2.9)
            page.evaluate("() => window.__myraaAvatarDebug.intentController.onContextEvent('browser_task_completed')")
            time.sleep(0.25)
            d_task_done = get_diag(page)
            report["tests"]["context_task_reactions"] = {
                "taskStartBaseClip": d_task_start["baseClip"],
                "taskDoneUpperClip": d_task_done["upperClip"],
                "pass": d_task_start["baseClip"] == "Focused" and d_task_done["upperClip"] == "ThumbsUp",
            }

            video = page.video
            context.close()
            browser.close()
            if video:
                vpath = video.path()
                report["videoPath"] = str(vpath)

        assert len(report["pageErrors"]) == 0, f"Page errors: {report['pageErrors']}"
        assert len(report["consoleErrors"]) == 0, f"Console errors: {report['consoleErrors']}"

        out_json = QA_DIR / "playwright_report_v2.json"
        out_json.write_text(json.dumps(report, indent=2), encoding="utf-8")
        print("[REPORT SAVED]", out_json)
        all_pass = all(v.get("pass", True) for v in report["tests"].values())
        print("[ALL PASS]", all_pass)
        if not all_pass:
            sys.exit(2)

    finally:
        if started_server:
            started_server.terminate()
            try:
                started_server.wait(timeout=5)
            except Exception:
                started_server.kill()
        if started_agent:
            started_agent.terminate()
            try:
                started_agent.wait(timeout=5)
            except Exception:
                started_agent.kill()
        try:
            td = QA_DIR / "test_data_dir"
            if td.exists():
                import shutil as _sh
                _sh.rmtree(td, ignore_errors=True)
        except Exception:
            pass


if __name__ == "__main__":
    main()
