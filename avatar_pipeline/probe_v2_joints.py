import os
import json
import numpy as np
from PIL import Image

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS = os.path.join(REPO, "assets", "avatar")
manifest = json.load(open(os.path.join(ASSETS, "rig_manifest.json")))
by_id = {l["id"]: l for l in manifest["layers"]}

# 1. Inspect topwear (clothes_top) for waist seam & necktie bounds
top_m = by_id["clothes_top"]
top_arr = np.array(Image.open(os.path.join(ASSETS, top_m["file"])).convert("RGBA"))
rgb = top_arr[:, :, :3].astype(np.int16)
a = top_arr[:, :, 3]
# Vest lower corset starts where bright white shirt ends near center around chest
h, w = a.shape
cx = w // 2
mid_band = rgb[:, cx - 35:cx + 35, :]
# Print row brightness profile across chest center to spot shirt->vest waist transition & tie X range
for ry in range(40, min(h, 240), 12):
    row_mean = top_arr[ry, cx - 25:cx + 25, :3].mean()
    # tie pixels (dark navy inside white blouse region around y=40..175)
    dark_tie = np.where((a[ry, cx - 30:cx + 30] > 180) & (top_arr[ry, cx - 30:cx + 30, 0] < 95))[0]
    tx = (int(dark_tie.min()) + cx - 30, int(dark_tie.max()) + cx - 30) if len(dark_tie) else None
    print(f"top y_local={ry:3d} (global={top_m['y']+ry:4d}) | center_lum={row_mean:5.1f} | tie_x={tx}")

# 2. Inspect leg_l for thigh top, knee contour, sock cuff, ankle/shoe top, foot bottom
for side in ["l", "r"]:
    lm = by_id[f"leg_{side}"]
    la = np.array(Image.open(os.path.join(ASSETS, lm["file"])).convert("RGBA"))
    lh, lw, _ = la.shape
    la_a = la[:, :, 3]
    l_rgb = la[:, :, :3].astype(np.int16)
    # Find where sock starts (dark blue/gray pixels after peach leg!)
    is_dark = (la_a > 160) & (l_rgb.mean(axis=2) < 95)
    dark_rows = np.where(is_dark.sum(axis=1) > 12)[0]
    sock_top = int(dark_rows.min()) if len(dark_rows) else int(lh * 0.6)
    # Width profile along leg from thigh to ankle
    widths = []
    for y in range(20, lh - 10, 40):
        xs = np.where(la_a[y, :] > 120)[0]
        widths.append((y, lm["y"] + y, int(xs.max() - xs.min()) if len(xs) else 0, int(xs.mean()) if len(xs) else 0))
    print(f"\nleg_{side}: global=({lm['x']},{lm['y']}) size=({lw}x{lh}), sock_top_local={sock_top} (global={lm['y']+sock_top})")
    for row in widths:
        print("  y_loc=%3d y_glob=%4d width=%3d cx_loc=%3d" % row)
