import os
import json
import shutil
import numpy as np
from PIL import Image
from gradio_client import Client, handle_file
from psd_tools import PSDImage

ROOT = os.path.dirname(os.path.abspath(__file__))
ORIG = os.path.join(ROOT, "source", "character.png")
CLEAN_SQ = os.path.join(ROOT, "source", "character_clean_1280.png")
OUT_1280 = os.path.join(ROOT, "see_through_1280")
os.makedirs(OUT_1280, exist_ok=True)


def prepare_clean_square():
    img = Image.open(ORIG).convert("RGBA")
    arr = np.array(img)
    # Remove detached background specks: find pixels not pure white, keep main connected component
    import cv2
    not_white = ((arr[:, :, 0] < 245) | (arr[:, :, 1] < 245) | (arr[:, :, 2] < 245)).astype(np.uint8)
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(not_white, connectivity=8)
    best_label = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA])) if num_labels > 1 else 0
    # Keep large components (>= 40px) near the character (e.g. disconnected hair tips) vs 1-10px dust specks
    mask = np.zeros_like(not_white)
    for lbl in range(1, num_labels):
        if stats[lbl, cv2.CC_STAT_AREA] >= 35:
            mask[labels == lbl] = 255
    # Dilate mask slightly to preserve clean anti-aliased edge
    mask_dil = cv2.dilate(mask, np.ones((5, 5), np.uint8), iterations=1)
    cleaned = arr.copy()
    cleaned[mask_dil == 0] = [255, 255, 255, 255]

    ys, xs = np.where(mask > 0)
    x0, x1 = int(xs.min()), int(xs.max())
    y0, y1 = int(ys.min()), int(ys.max())
    # Tight 2% padding around character before placing into square
    bw, bh = x1 - x0 + 1, y1 - y0 + 1
    pad = int(max(bw, bh) * 0.02)
    crop = Image.fromarray(cleaned).crop((max(0, x0 - pad), max(0, y0 - pad), min(img.width, x1 + pad), min(img.height, y1 + pad)))

    side = max(crop.width, crop.height)
    sq = Image.new("RGBA", (side, side), (255, 255, 255, 255))
    sq.paste(crop, ((side - crop.width) // 2, (side - crop.height) // 2), crop)
    sq_1280 = sq.resize((1280, 1280), Image.Resampling.LANCZOS)
    sq_1280.save(CLEAN_SQ)
    print(f"[Prepared] {CLEAN_SQ} ({sq_1280.size}) from tight bbox ({x0},{y0})-({x1},{y1})")


def main():
    prepare_clean_square()
    for space_id in ["Afredzhou/see-through-demo", "24yearsold/see-through-demo"]:
        try:
            print(f"[See-Through 1280] Calling {space_id}...")
            client = Client(space_id)
            psd_file, _gallery = client.predict(
                image=handle_file(CLEAN_SQ),
                resolution=1280,
                seed=42,
                tblr_split=True,
                api_name="/inference",
            )
            dst_psd = os.path.join(OUT_1280, "character_1280.psd")
            shutil.copy2(psd_file, dst_psd)
            psd = PSDImage.open(dst_psd)
            print(f"[Saved 1280 PSD] {dst_psd} size={psd.size} layers={len(psd)}")
            for idx, lyr in enumerate(psd):
                print(f"  {idx:02d}: {lyr.name} bbox={lyr.bbox} size={lyr.size}")
            return
        except Exception as exc:
            print(f"[WARN] {space_id}: {exc}")
    raise RuntimeError("1280 run failed on all spaces")


if __name__ == "__main__":
    main()
