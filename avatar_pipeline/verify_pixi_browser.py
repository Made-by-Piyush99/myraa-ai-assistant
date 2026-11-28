import os
import sys
from PIL import Image
import numpy as np
from playwright.sync_api import sync_playwright

OUT_DIR = r"C:\Users\Administrator\.gemini\antigravity\brain\fb30c9d8-0cdc-48a7-9099-ee939dc0e8c5\scratch"
os.makedirs(OUT_DIR, exist_ok=True)

page_errors = []
console_errors = []

with sync_playwright() as p:
    browser = p.chromium.launch(
        headless=True,
        args=["--enable-webgl", "--ignore-gpu-blocklist"],
    )
    context = browser.new_context(viewport={"width": 1280, "height": 800})
    page = context.new_page()

    page.on("pageerror", lambda exc: page_errors.append(str(exc)))
    page.on(
        "console",
        lambda msg: console_errors.append(f"{msg.type}: {msg.text}")
        if msg.type in ("error",)
        else None,
    )

    page.goto("http://127.0.0.1:3000", wait_until="networkidle", timeout=25000)

    # Wait until PixiJS rig finishes loading manifest & 37 layer textures
    page.wait_for_selector('#myraa-pixi-avatar-stage[data-rig-ready="true"]', timeout=20000)
    page.wait_for_timeout(1200)

    # Assert purity & structural guarantees inside avatar component
    stage_stats = page.evaluate("""() => {
      const stage = document.getElementById('myraa-pixi-avatar-stage');
      const canvas = stage ? stage.querySelector('canvas') : null;
      const videos = stage ? stage.querySelectorAll('video').length : -1;
      const texts = stage ? stage.innerText.trim() : '';
      const childCount = stage ? stage.children.length : -1;
      const bgStyle = stage ? getComputedStyle(stage).backgroundColor : '';
      return {
        ready: stage?.dataset.rigReady,
        state: stage?.dataset.rigState,
        viseme: stage?.dataset.viseme,
        hasCanvas: !!canvas,
        canvasW: canvas?.width || 0,
        canvasH: canvas?.height || 0,
        videoCount: videos,
        innerTextLen: texts.length,
        childCount,
        bgStyle,
      };
    }""")
    print("stage_stats=", stage_stats)

    # Screenshot 1: Full MYRAA UI with PixiJS Rig Live
    full_shot = os.path.join(OUT_DIR, "pixi_avatar_full_app.png")
    page.screenshot(path=full_shot)

    # Screenshot 2: Verify cursor tracking & close-up head
    page.mouse.move(1080, 140)
    page.wait_for_timeout(450)

    # Screenshot 3: Character-only transparent background check (hide surrounding HUD chrome temporarily in browser check)
    page.evaluate("""() => {
      document.body.style.background = 'transparent';
      document.documentElement.style.background = 'transparent';
      const desktop = document.getElementById('myraa-holographic-desktop');
      if (desktop) {
        desktop.style.background = 'transparent';
        desktop.className = 'relative w-full h-screen overflow-hidden bg-transparent';
        for (const el of Array.from(desktop.children)) {
          if (!el.querySelector('#myraa-pixi-avatar-stage') && el.id !== 'myraa-pixi-avatar-stage') {
            el.style.display = 'none';
          }
        }
      }
    }""")
    page.wait_for_timeout(200)
    char_only_shot = os.path.join(OUT_DIR, "pixi_avatar_transparent_only.png")
    page.screenshot(path=char_only_shot, omit_background=True)

    # Verify true transparency around edges of avatar-only screenshot + opaque center character!
    im = Image.open(char_only_shot).convert("RGBA")
    arr = np.array(im)
    corner_alpha = int(arr[10, 10, 3]) + int(arr[10, arr.shape[1] - 10, 3])
    center_opaque = int((arr[:, :, 3] > 200).sum())
    print(f"transparent_corner_alpha={corner_alpha}, opaque_character_pixels={center_opaque}")

    # Close-up face crop from full app screenshot to inspect crispness
    full_im = Image.open(full_shot).convert("RGBA")
    face_zoom = full_im.crop((480, 15, 800, 340)).resize((480, 480), Image.Resampling.LANCZOS)
    face_zoom.save(os.path.join(OUT_DIR, "pixi_avatar_face_zoom.png"))

    # Close-up arms/hands crop to check zero tearing on articulated limbs
    arms_zoom = full_im.crop((380, 150, 900, 560))
    arms_zoom.save(os.path.join(OUT_DIR, "pixi_avatar_arms_zoom.png"))

    browser.close()

print(f"page_errors={len(page_errors)}")
for e in page_errors:
    print("  PAGEERROR:", e)
print(f"console_errors={len(console_errors)}")
for ce in console_errors:
    print("  CONSOLE_ERROR:", ce)

assert stage_stats["hasCanvas"], "Missing PixiJS canvas"
assert stage_stats["videoCount"] == 0, "Unexpected <video> elements inside avatar"
assert stage_stats["innerTextLen"] == 0, "Unexpected text/captions inside avatar"
assert corner_alpha == 0, f"Background not transparent (corner alpha={corner_alpha})"
assert center_opaque > 25000, f"Avatar pixels too small ({center_opaque})"
assert len(page_errors) == 0, "Page errors occurred"
assert len(console_errors) == 0, "Console errors occurred"
print("ALL_BROWSER_ASSERTIONS_PASSED")
