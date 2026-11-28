import json
import math
import os
import numpy as np
from PIL import Image, ImageDraw
from psd_tools import PSDImage

ROOT = os.path.dirname(os.path.abspath(__file__))
PSD_PATH = os.path.join(ROOT, "see_through_raw", "character_see_through.psd")
SRC_PATH = os.path.join(ROOT, "source", "character.png")
OUT_RAW = os.path.join(ROOT, "see_through_raw", "extracted")
os.makedirs(OUT_RAW, exist_ok=True)


def main():
    psd = PSDImage.open(PSD_PATH)
    w, h = psd.size
    canvas_comp = Image.new("RGBA", (w, h), (0, 0, 0, 0))

    thumbs = []
    meta = []

    for idx, layer in enumerate(psd):
        img = layer.topil()
        full = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        if img is not None:
            img_rgba = img.convert("RGBA")
            full.paste(img_rgba, (layer.left, layer.top), img_rgba)
            canvas_comp = Image.alpha_composite(canvas_comp, full)

        safe_name = f"{idx:02d}_{layer.name.replace('/', '_')}"
        out_file = os.path.join(OUT_RAW, f"{safe_name}.png")
        if img is not None:
            img.convert("RGBA").save(out_file)

        # Compute checkerboard thumb with label for visual verification
        tile_w, tile_h = 260, 290
        tile = Image.new("RGBA", (tile_w, tile_h), (24, 28, 42, 255))
        draw = ImageDraw.Draw(tile)
        # Checkerboard in image region (0..250, 0..250)
        for y in range(10, 240, 16):
            for x in range(10, 250, 16):
                c = (52, 58, 78, 255) if ((x // 16 + y // 16) % 2 == 0) else (38, 42, 60, 255)
                draw.rectangle([x, y, min(x + 15, 250), min(y + 15, 240)], fill=c)
        if img is not None:
            rgba = img.convert("RGBA")
            fit = rgba.copy()
            fit.thumbnail((236, 224), Image.Resampling.LANCZOS)
            ox = 10 + (240 - fit.width) // 2
            oy = 10 + (230 - fit.height) // 2
            tile.paste(fit, (ox, oy), fit)
        draw.text((12, 252), f"{idx:02d}: {layer.name} ({layer.width}x{layer.height})", fill=(220, 240, 255, 255))
        draw.text((12, 268), f"bbox=({layer.left},{layer.top},{layer.right},{layer.bottom})", fill=(150, 180, 210, 255))
        thumbs.append(tile)

        alpha_frac = 0.0
        white_fringe = 0
        if img is not None:
            arr = np.array(img.convert("RGBA"))
            a = arr[:, :, 3]
            non_zero = int((a > 10).sum())
            alpha_frac = round(non_zero / max(1, arr.shape[0] * arr.shape[1]), 4)
            semi = (a > 8) & (a < 200) & (arr[:, :, 0] > 235) & (arr[:, :, 1] > 235) & (arr[:, :, 2] > 235)
            white_fringe = int(semi.sum())

        meta.append({
            "index": idx,
            "name": layer.name,
            "left": layer.left,
            "top": layer.top,
            "right": layer.right,
            "bottom": layer.bottom,
            "width": layer.width,
            "height": layer.height,
            "alpha_fill": alpha_frac,
            "white_fringe_pixels": white_fringe,
        })

    cols = 5
    rows = math.ceil(len(thumbs) / cols)
    sheet = Image.new("RGBA", (cols * 260, rows * 290), (14, 16, 26, 255))
    for i, t in enumerate(thumbs):
        r, c = divmod(i, cols)
        sheet.paste(t, (c * 260, r * 290))
    sheet_path = os.path.join(ROOT, "see_through_raw", "contact_sheet_raw.png")
    sheet.save(sheet_path)

    # Side-by-side comparison of padded original vs PSD composite reconstruction
    src = Image.open(SRC_PATH).convert("RGBA")
    side = max(src.width, src.height)
    padded_src = Image.new("RGBA", (side, side), (255, 255, 255, 255))
    padded_src.paste(src, ((side - src.width) // 2, (side - src.height) // 2), src)
    padded_src = padded_src.resize((w, h), Image.Resampling.LANCZOS)

    comp_white = Image.new("RGBA", (w, h), (255, 255, 255, 255))
    comp_white = Image.alpha_composite(comp_white, canvas_comp)

    diff_arr = np.abs(np.array(padded_src.convert("RGB"), dtype=np.float32) - np.array(comp_white.convert("RGB"), dtype=np.float32))
    mae = float(diff_arr.mean())
    print(f"Reconstruction MAE vs padded source (0..255): {mae:.2f}")

    comp_pair = Image.new("RGBA", (w * 2, h), (20, 22, 32, 255))
    comp_pair.paste(padded_src, (0, 0))
    comp_pair.paste(comp_white, (w, 0))
    comp_pair.save(os.path.join(ROOT, "see_through_raw", "reconstruction_compare.png"))

    # Zoomed face & arms inspection
    zoom = Image.new("RGBA", (900, 600), (30, 34, 48, 255))
    face_crop = canvas_comp.crop((430, 10, 600, 180)).resize((300, 300), Image.Resampling.NEAREST)
    arm_r_crop = Image.open(os.path.join(OUT_RAW, "02_handwear-r.png")).resize((280, 600), Image.Resampling.LANCZOS)
    arm_l_crop = Image.open(os.path.join(OUT_RAW, "01_handwear-l.png")).resize((280, 600), Image.Resampling.LANCZOS)
    # Draw checkerboard under face_crop
    for y in range(0, 300, 15):
        for x in range(0, 300, 15):
            c = (65, 70, 90, 255) if ((x // 15 + y // 15) % 2 == 0) else (45, 50, 70, 255)
            ImageDraw.Draw(zoom).rectangle([x, y, x + 14, y + 14], fill=c)
    zoom.paste(face_crop, (0, 0), face_crop)
    zoom.paste(arm_r_crop, (310, 0), arm_r_crop)
    zoom.paste(arm_l_crop, (600, 0), arm_l_crop)
    zoom.save(os.path.join(ROOT, "see_through_raw", "detail_face_arms.png"))

    with open(os.path.join(ROOT, "see_through_raw", "raw_audit.json"), "w", encoding="utf-8") as f:
        json.dump({"mae": mae, "layers": meta}, f, indent=2)
    print("Saved contact_sheet_raw.png, reconstruction_compare.png, detail_face_arms.png")


if __name__ == "__main__":
    main()
