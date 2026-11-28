import json
import os
import shutil
import sys
from gradio_client import Client, handle_file
from psd_tools import PSDImage

ROOT = os.path.dirname(os.path.abspath(__file__))
SRC_IMG = os.path.join(ROOT, "source", "character.png")
OUT_DIR = os.path.join(ROOT, "see_through_raw")
os.makedirs(OUT_DIR, exist_ok=True)


def run_space(space_id: str, resolution: int = 1024):
    print(f"[See-Through] Connecting to {space_id} (resolution={resolution}, tblr_split=True)...")
    client = Client(space_id)
    result = client.predict(
        image=handle_file(SRC_IMG),
        resolution=resolution,
        seed=42,
        tblr_split=True,
        api_name="/inference",
    )
    return result


def inspect_psd(psd_path: str):
    psd = PSDImage.open(psd_path)
    print(f"[PSD] size={psd.size}, channels={psd.channels}, depth={psd.depth}, top_layers={len(psd)}")
    layer_meta = []

    def walk(layers, depth=0):
        for lyr in layers:
            info = {
                "name": lyr.name,
                "kind": str(lyr.kind),
                "visible": bool(lyr.visible),
                "bbox": list(lyr.bbox),
                "size": list(lyr.size),
                "opacity": int(lyr.opacity),
                "blend_mode": str(lyr.blend_mode),
                "depth": depth,
                "is_group": lyr.is_group(),
            }
            print("  " * depth + f"- {lyr.name} | kind={lyr.kind} | bbox={lyr.bbox} | size={lyr.size}")
            layer_meta.append(info)
            if lyr.is_group():
                walk(lyr, depth + 1)

    walk(psd)
    with open(os.path.join(OUT_DIR, "psd_structure.json"), "w", encoding="utf-8") as f:
        json.dump({"canvas": list(psd.size), "layers": layer_meta}, f, indent=2)


def main():
    if not os.path.exists(SRC_IMG):
        print(f"ERROR: Missing source image {SRC_IMG}")
        sys.exit(1)

    last_err = None
    for space_id in ["Afredzhou/see-through-demo", "24yearsold/see-through-demo"]:
        try:
            psd_file, gallery = run_space(space_id, resolution=1024)
            print(f"[See-Through] Success from {space_id}!")
            dst_psd = os.path.join(OUT_DIR, "character_see_through.psd")
            shutil.copy2(psd_file, dst_psd)
            print(f"[Saved PSD] {dst_psd}")

            gallery_dir = os.path.join(OUT_DIR, "gallery")
            os.makedirs(gallery_dir, exist_ok=True)
            saved_gallery = []
            for idx, item in enumerate(gallery or []):
                img_path = item.get("image") if isinstance(item, dict) else str(item)
                cap = item.get("caption") if isinstance(item, dict) else None
                if img_path and os.path.exists(img_path):
                    safe_cap = "".join(c if c.isalnum() or c in "-_" else "_" for c in (cap or f"layer_{idx}"))
                    dst_png = os.path.join(gallery_dir, f"{idx:02d}_{safe_cap}.png")
                    shutil.copy2(img_path, dst_png)
                    saved_gallery.append({"index": idx, "caption": cap, "file": dst_png})
            with open(os.path.join(OUT_DIR, "gallery_index.json"), "w", encoding="utf-8") as f:
                json.dump(saved_gallery, f, indent=2)

            inspect_psd(dst_psd)
            return
        except Exception as exc:
            last_err = f"{space_id}: {exc}"
            print(f"[WARN] {last_err}")

    print(f"ERROR: All See-Through spaces failed: {last_err}")
    sys.exit(2)


if __name__ == "__main__":
    main()
