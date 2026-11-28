import json
import math
import os
import cv2
import numpy as np
from PIL import Image, ImageDraw
from psd_tools import PSDImage
from psd_tools.api.layers import PixelLayer

ROOT = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(ROOT)
PSD_IN = os.path.join(ROOT, "see_through_raw", "character_see_through.psd")
ORIG_IN = os.path.join(ROOT, "source", "character.png")

OUT_BASE = os.path.join(REPO, "assets", "avatar")
OUT_LAYERS = os.path.join(OUT_BASE, "layers")
OUT_FINGERS = os.path.join(OUT_LAYERS, "fingers")
OUT_QA = os.path.join(ROOT, "qa_output")
os.makedirs(OUT_LAYERS, exist_ok=True)
os.makedirs(OUT_FINGERS, exist_ok=True)
os.makedirs(OUT_QA, exist_ok=True)

TARGET = 1536
SCALE = 1.5  # 1024 -> 1536


def extract_clean_orig_1536() -> Image.Image:
    """Convert original 1024x1536 white-bg PNG into crisp 1536x1536 RGBA with dust removal and white exterior matte cleanup."""
    src = Image.open(ORIG_IN).convert("RGBA")
    side = max(src.width, src.height)
    sq = Image.new("RGBA", (side, side), (255, 255, 255, 255))
    sq.paste(src, ((side - src.width) // 2, (side - src.height) // 2), src)
    if side != TARGET:
        sq = sq.resize((TARGET, TARGET), Image.Resampling.LANCZOS)

    arr = np.array(sq)
    rgb = arr[:, :, :3].astype(np.int16)

    # Flood-fill from corners to find true EXTERIOR white background (protects white shirt inside dark outline!)
    is_near_white = ((rgb[:, :, 0] >= 244) & (rgb[:, :, 1] >= 244) & (rgb[:, :, 2] >= 244)).astype(np.uint8)
    ff = is_near_white.copy()
    h, w = ff.shape
    mask_ff = np.zeros((h + 2, w + 2), np.uint8)
    cv2.floodFill(ff, mask_ff, (0, 0), 2)
    cv2.floodFill(ff, mask_ff, (w - 1, 0), 2)
    cv2.floodFill(ff, mask_ff, (w // 2, h - 1), 2)
    cv2.floodFill(ff, mask_ff, (0, h - 1), 2)
    cv2.floodFill(ff, mask_ff, (w - 1, h - 1), 2)
    # Also remove pure bright-white narrow pockets between calves/shoes below skirt
    if ff[min(h - 10, int(h * 0.88)), w // 2] == 1:
        cv2.floodFill(ff, mask_ff, (w // 2, int(h * 0.88)), 2)
    ext_bg = (ff == 2).astype(np.uint8)

    # Remove tiny detached background noise specks outside character
    fg_raw = (1 - ext_bg).astype(np.uint8)
    num_l, lbl, stats, _ = cv2.connectedComponentsWithStats(fg_raw, connectivity=8)
    fg_clean = np.zeros_like(fg_raw)
    for idx in range(1, num_l):
        if stats[idx, cv2.CC_STAT_AREA] >= 60:
            fg_clean[lbl == idx] = 255

    # Feather 1px alpha along exterior contour and de-fringe bright edge bleed
    dist_outside = cv2.distanceTransform((255 - fg_clean).astype(np.uint8), cv2.DIST_L2, 3)
    alpha = np.where(fg_clean > 0, 255, 0).astype(np.uint8)
    # Softly remove white color halo on immediate 1.5px border
    arr_out = arr.copy()
    arr_out[:, :, 3] = alpha

    # Gently clean pale edge halo on exterior contour
    eroded = cv2.erode(fg_clean, np.ones((3, 3), np.uint8), iterations=1)
    border = (fg_clean > 0) & (eroded == 0)
    rgb_f = arr_out[:, :, :3].astype(np.float32)
    blur_in = cv2.GaussianBlur(np.where(eroded[:, :, None] > 0, rgb_f, 0), (5, 5), 1.2)
    w_in = cv2.GaussianBlur((eroded > 0).astype(np.float32), (5, 5), 1.2)
    inward_rgb = np.divide(blur_in, np.maximum(w_in[:, :, None], 1e-4))
    bright_edge = border & (rgb_f.mean(axis=2) > 195)
    arr_out[bright_edge, :3] = np.clip(inward_rgb[bright_edge], 0, 255).astype(np.uint8)
    # Trim residual near-white exterior edge pixels that barely touch background
    pure_halo = border & (rgb_f.mean(axis=2) > 238)
    arr_out[pure_halo, 3] = 0

    return Image.fromarray(arr_out)


def defringe_rgba(img: Image.Image) -> Image.Image:
    """Clean white/gray border matte bleed while preserving crisp interior pixels."""
    arr = np.array(img.convert("RGBA"))
    a = arr[:, :, 3]
    if a.max() == 0:
        return img
    opaque = (a > 210).astype(np.uint8)
    semi = (a > 5) & (a <= 210)
    if semi.any() and opaque.any():
        rgb = arr[:, :, :3].astype(np.float32)
        num = cv2.GaussianBlur(np.where(opaque[:, :, None] > 0, rgb, 0), (5, 5), 1.2)
        den = cv2.GaussianBlur(opaque.astype(np.float32), (5, 5), 1.2)
        est = np.divide(num, np.maximum(den[:, :, None], 1e-4))
        # Unmix bright white background bleed on semi-transparent edge pixels
        bright_semi = semi & (rgb.mean(axis=2) > 205) & (den > 0.08)
        arr[bright_semi, :3] = np.clip(est[bright_semi], 0, 255).astype(np.uint8)
    # Clean stray dust specks < 8px alpha > 10
    fg = (arr[:, :, 3] > 18).astype(np.uint8)
    num_l, lbl, stats, _ = cv2.connectedComponentsWithStats(fg, connectivity=8)
    if num_l > 2:
        for idx in range(1, num_l):
            if stats[idx, cv2.CC_STAT_AREA] < 10:
                arr[lbl == idx, 3] = 0
    return Image.fromarray(arr)


def crop_tight(full_img: Image.Image, pad: int = 4) -> tuple[Image.Image, list[int]]:
    arr = np.array(full_img)
    ys, xs = np.where(arr[:, :, 3] > 8)
    if len(xs) == 0:
        return full_img.crop((0, 0, 8, 8)), [0, 0, 8, 8]
    x0 = max(0, int(xs.min()) - pad)
    y0 = max(0, int(ys.min()) - pad)
    x1 = min(full_img.width, int(xs.max()) + 1 + pad)
    y1 = min(full_img.height, int(ys.max()) + 1 + pad)
    return full_img.crop((x0, y0, x1, y1)), [x0, y0, x1 - x0, y1 - y0]


def restore_highres_detail(layer_full: Image.Image, orig_fg: Image.Image, occ_above: np.ndarray,
                           max_delta: float = 48.0, blend: float = 0.85, y_min: int = 0) -> Image.Image:
    """Blend crisp 1536x1536 original RGB details onto unoccluded visible areas of an upscaled layer."""
    la = np.array(layer_full.convert("RGBA")).astype(np.float32)
    oa = np.array(orig_fg.convert("RGBA")).astype(np.float32)
    diff = np.abs(la[:, :, :3] - oa[:, :, :3]).mean(axis=2)
    valid = (la[:, :, 3] > 150) & (oa[:, :, 3] > 180) & (occ_above < 25) & (diff < max_delta)
    if y_min > 0:
        ys = np.arange(TARGET)[:, None]
        valid = valid & (ys >= y_min)
    out = la.copy()
    out[valid, :3] = blend * oa[valid, :3] + (1.0 - blend) * la[valid, :3]
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8))


def extract_crisp_nose(orig_fg: Image.Image, face_full: Image.Image, nose_bbox_1536: list[int]) -> Image.Image:
    """Extract only the thin nose highlight/shadow without rectangular skin halo."""
    x0, y0, w, h = nose_bbox_1536
    pad = 6
    x0 = max(0, x0 - pad)
    y0 = max(0, y0 - pad)
    x1 = min(TARGET, x0 + w + 2 * pad)
    y1 = min(TARGET, y0 + h + 2 * pad)

    oa = np.array(orig_fg.crop((x0, y0, x1, y1))).astype(np.float32)
    fa = np.array(face_full.crop((x0, y0, x1, y1))).astype(np.float32)
    # Local skin average just beside nose
    skin_ref = np.median(fa[:, :, :3], axis=(0, 1))
    # Nose has either brighter highlight (> skin_ref + 14) or darker nostril/shadow line (< skin_ref - 12)
    lum_o = oa[:, :, :3].mean(axis=2)
    lum_s = float(skin_ref.mean())
    delta = np.abs(oa[:, :, :3] - skin_ref).max(axis=2)
    is_hi = (lum_o - lum_s) > 12
    is_sh = (lum_s - lum_o) > 10
    score = np.where(is_hi | is_sh, np.clip((delta - 8.0) / 14.0, 0.0, 1.0), 0.0)
    # Restrict cleanly inside central nose ellipse so cheek blush isn't picked up
    yy, xx = np.mgrid[0:oa.shape[0], 0:oa.shape[1]]
    cx, cy = oa.shape[1] / 2.0, oa.shape[0] / 2.0
    ell = ((xx - cx) / max(w * 0.45, 5.0)) ** 2 + ((yy - cy) / max(h * 0.48, 8.0)) ** 2
    falloff = np.clip(1.0 - np.maximum(ell - 0.55, 0.0) / 0.45, 0.0, 1.0)
    alpha = (score * falloff * 255.0).astype(np.uint8)

    out_crop = np.zeros_like(oa, dtype=np.uint8)
    out_crop[:, :, :3] = np.clip(oa[:, :, :3], 0, 255).astype(np.uint8)
    out_crop[:, :, 3] = alpha

    full = Image.new("RGBA", (TARGET, TARGET), (0, 0, 0, 0))
    full.paste(Image.fromarray(out_crop), (x0, y0))
    return full


def extract_smile_mouth_transparent(orig_fg: Image.Image, mouth_bbox_1536: list[int],
                                    skin_rgb: tuple[int, int, int]) -> tuple[Image.Image, int, int]:
    """Extract crisp transparent-alpha smile lip curve from original image + find mouth center in 1536."""
    x0, y0, w, h = mouth_bbox_1536
    oa = np.array(orig_fg.crop((x0, y0, x0 + w, y0 + h))).astype(np.float32)
    # Find stroke darkness relative to local skin
    skin_arr = np.array(skin_rgb, dtype=np.float32)
    darkness = np.maximum(0.0, skin_arr.mean() - oa[:, :, :3].mean(axis=2))
    highlight = np.maximum(0.0, oa[:, :, :3].mean(axis=2) - skin_arr.mean())
    # Restrict to center oval away from patch edges
    yy, xx = np.mgrid[0:h, 0:w]
    cx_l, cy_l = w / 2.0, h / 2.0
    ell = ((xx - cx_l) / (w * 0.42)) ** 2 + ((yy - cy_l) / (h * 0.36)) ** 2
    inner = np.clip(1.0 - np.maximum(ell - 0.5, 0.0) / 0.5, 0.0, 1.0)
    alpha = np.clip(((darkness - 12.0) / 28.0 + (highlight - 14.0) / 35.0) * inner * 255.0, 0.0, 255.0).astype(np.uint8)

    # Locate stroke centroid accurately
    ys_s, xs_s = np.where(darkness * inner > 22)
    if len(xs_s) > 0:
        mcx = int(round(x0 + xs_s.mean()))
        mcy = int(round(y0 + ys_s.mean()))
    else:
        mcx = x0 + w // 2
        mcy = y0 + h // 2

    out = np.zeros_like(oa, dtype=np.uint8)
    out[:, :, :3] = np.clip(oa[:, :, :3], 0, 255).astype(np.uint8)
    out[:, :, 3] = alpha
    full = Image.new("RGBA", (TARGET, TARGET), (0, 0, 0, 0))
    full.paste(Image.fromarray(out), (x0, y0))
    return full, mcx, mcy


def generate_mouth_viseme(shape: str, stroke_rgb: tuple[int, int, int], skin_rgb: tuple[int, int, int],
                          center_xy: tuple[int, int], canvas_box: int = 96) -> Image.Image:
    """Synthesize clean 4x-supersampled transparent-alpha anime mouth visemes matched to character palette."""
    ss = 4
    S = canvas_box * ss
    im = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    cx = S // 2
    cy = S // 2

    lip = (*stroke_rgb, 255)
    cavity = (92, 34, 46, 255)
    cavity_deep = (64, 20, 30, 255)
    tongue = (222, 118, 128, 255)
    teeth = (250, 244, 246, 255)
    hi_tint = (min(255, skin_rgb[0] + 6), min(255, skin_rgb[1] + 18), min(255, skin_rgb[2] + 22), 185)
    lw = int(2.6 * ss)

    if shape == "neutral":
        # Calm relaxed horizontal mouth with subtle natural contour
        pts = [
            (cx - 12 * ss, cy),
            (cx - 5 * ss, cy + 1.5 * ss),
            (cx, cy + 1.0 * ss),
            (cx + 5 * ss, cy + 1.5 * ss),
            (cx + 12 * ss, cy),
        ]
        d.line(pts, fill=lip, width=lw, joint="curve")
        d.ellipse([cx - 4 * ss, cy + 4 * ss, cx + 4 * ss, cy + 7 * ss], fill=hi_tint)

    elif shape == "smile":
        # Gentle cheerful closed smile
        pts = [
            (cx - 14 * ss, cy - 2.5 * ss),
            (cx - 7 * ss, cy + 2.5 * ss),
            (cx, cy + 3.5 * ss),
            (cx + 7 * ss, cy + 2.5 * ss),
            (cx + 14 * ss, cy - 2.5 * ss),
        ]
        d.line(pts, fill=lip, width=lw, joint="curve")
        d.ellipse([cx - 5 * ss, cy + 6 * ss, cx + 5 * ss, cy + 9 * ss], fill=hi_tint)

    elif shape in ("A", "E", "I", "O", "U"):
        if shape == "A":
            rx, ry_top, ry_bot = 14 * ss, 3 * ss, 15 * ss
            teeth_h, tongue_frac = 4.5 * ss, 0.45
        elif shape == "E":
            rx, ry_top, ry_bot = 16 * ss, 2 * ss, 9 * ss
            teeth_h, tongue_frac = 4.0 * ss, 0.35
        elif shape == "I":
            rx, ry_top, ry_bot = 15 * ss, 1.5 * ss, 6 * ss
            teeth_h, tongue_frac = 4.2 * ss, 0.25
        elif shape == "O":
            rx, ry_top, ry_bot = 9.5 * ss, 9.5 * ss, 11.5 * ss
            teeth_h, tongue_frac = 0.0, 0.35
        else:  # U
            rx, ry_top, ry_bot = 6.5 * ss, 6.5 * ss, 7.5 * ss
            teeth_h, tongue_frac = 0.0, 0.3

        # Build crisp cavity mask so teeth/tongue clip seamlessly inside mouth interior
        cav_mask = Image.new("L", (S, S), 0)
        cm = ImageDraw.Draw(cav_mask)
        if shape in ("O", "U"):
            cm.ellipse([cx - rx, cy - ry_top, cx + rx, cy + ry_bot], fill=255)
        else:
            # Smooth anime D/rounded-trapezoid open mouth curve
            poly = [
                (cx - rx, cy - ry_top),
                (cx, cy - ry_top - 1.5 * ss),
                (cx + rx, cy - ry_top),
                (cx + rx * 0.85, cy + ry_bot * 0.55),
                (cx + rx * 0.45, cy + ry_bot),
                (cx, cy + ry_bot + 1 * ss),
                (cx - rx * 0.45, cy + ry_bot),
                (cx - rx * 0.85, cy + ry_bot * 0.55),
            ]
            cm.polygon(poly, fill=255)

        interior = Image.new("RGBA", (S, S), cavity)
        di = ImageDraw.Draw(interior)
        # Upper deep shadow + tongue lower dome + upper ivory teeth strip
        di.rectangle([0, 0, S, cy + 2 * ss], fill=cavity_deep)
        if tongue_frac > 0:
            ty = cy + ry_bot * (1.0 - tongue_frac) - 2 * ss
            di.ellipse([cx - rx * 0.9, ty, cx + rx * 0.9, cy + ry_bot + 10 * ss], fill=tongue)
        if teeth_h > 0:
            di.rectangle([0, cy - ry_top - 4 * ss, S, cy - ry_top + teeth_h], fill=teeth)

        im.paste(interior, (0, 0), cav_mask)
        # Clean outline along boundary of cav_mask
        m_np = np.array(cav_mask)
        dil = cv2.dilate(m_np, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (int(lw * 2.1), int(lw * 2.1))))
        ring = np.clip(dil.astype(np.int16) - m_np.astype(np.int16), 0, 255).astype(np.uint8)
        outline_layer = Image.new("RGBA", (S, S), lip)
        im.paste(outline_layer, (0, 0), Image.fromarray(ring))

    small = im.resize((canvas_box, canvas_box), Image.Resampling.LANCZOS)
    full = Image.new("RGBA", (TARGET, TARGET), (0, 0, 0, 0))
    full.paste(small, (center_xy[0] - canvas_box // 2, center_xy[1] - canvas_box // 2), small)
    return full


def generate_closed_eye(eyelash_full: Image.Image, eye_bbox: list[int], is_left: bool) -> Image.Image:
    """Create crisp closed-eye curved lash matched pixel-precisely to eyelash position & width."""
    x0, y0, w, h = eye_bbox
    # Anchor closed lash near lower 65% of open eye so lid visibly closes downward
    ss = 4
    cw = max(w + 16, 48)
    ch = max(h + 16, 36)
    im = Image.new("RGBA", (cw * ss, ch * ss), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)

    # Sample lash color from actual eyelash layer
    ea = np.array(eyelash_full.crop((x0, y0, x0 + w, y0 + h)))
    dark_px = ea[(ea[:, :, 3] > 180) & (ea[:, :, 0] < 110)]
    lash_col = tuple(int(v) for v in np.median(dark_px[:, :3], axis=0)) if len(dark_px) else (62, 42, 46)
    lash_rgba = (*lash_col, 255)

    cx = (cw * ss) // 2
    cy = int(ch * ss * 0.62)
    half_w = int(w * ss * 0.44)
    # Subtle relaxed smile/sleep downward curve + slight outer corner wing
    pts = []
    steps = 20
    for i in range(steps + 1):
        t = (i / steps) * 2.0 - 1.0  # -1..1
        px = cx + t * half_w
        # Gentle shallow U-arc dipping slightly in middle like calm anime closed eye
        py = cy + (1.0 - t * t) * (3.8 * ss)
        pts.append((px, py))
    d.line(pts, fill=lash_rgba, width=int(2.7 * ss), joint="curve")

    # Delicate outer wing flick
    if is_left:  # viewer right outer corner
        d.line([(cx + half_w - 2 * ss, cy + 0.5 * ss), (cx + half_w + 3.5 * ss, cy - 2.0 * ss)],
               fill=lash_rgba, width=int(2.0 * ss))
    else:  # viewer left outer corner
        d.line([(cx - half_w + 2 * ss, cy + 0.5 * ss), (cx - half_w - 3.5 * ss, cy - 2.0 * ss)],
               fill=lash_rgba, width=int(2.0 * ss))

    # Faint upper crease line
    crease = (*lash_col, 110)
    d.line([(cx - half_w * 0.6, cy - 5.5 * ss), (cx, cy - 7.0 * ss), (cx + half_w * 0.6, cy - 5.5 * ss)],
           fill=crease, width=int(1.2 * ss), joint="curve")

    small = im.resize((cw, ch), Image.Resampling.LANCZOS)
    full = Image.new("RGBA", (TARGET, TARGET), (0, 0, 0, 0))
    px = x0 + w // 2 - cw // 2
    py = y0 + int(h * 0.52) - ch // 2
    full.paste(small, (px, py), small)
    return full


def split_arm_segments(arm_full: Image.Image, side_label: str) -> dict:
    """Split a full arm (shoulder -> sleeve -> navy cuff -> open palm & fingers) into Upper Arm, Forearm, Hand (with narrow wrist plug)."""
    arr = np.array(arm_full.convert("RGBA"))
    a = arr[:, :, 3]
    ys, xs = np.where(a > 20)
    top_y, bot_y = int(ys.min()), int(ys.max())

    # 1. Restrict cuff search to LOWER 40% of arm (so blue bicep ribbon near top is ignored!)
    rgb = arr[:, :, :3].astype(np.int16)
    cuff_search_start = top_y + int((bot_y - top_y) * 0.62)
    is_navy = (a > 140) & (rgb[:, :, 0] < 78) & (rgb[:, :, 1] < 80) & (rgb[:, :, 2] < 115)
    navy_ys, navy_xs = np.where(is_navy[cuff_search_start:, :])
    navy_ys = navy_ys + cuff_search_start
    if len(navy_ys) < 20:
        raise RuntimeError(f"Could not detect navy wrist cuff on arm {side_label}")

    # Find connected component of navy cuff (largest near y~72%..85% of arm)
    cuff_mask_u8 = np.zeros_like(a, dtype=np.uint8)
    cuff_mask_u8[navy_ys, navy_xs] = 255
    n_c, c_lbl, c_stats, _ = cv2.connectedComponentsWithStats(cuff_mask_u8, connectivity=8)
    best_c = 1 + int(np.argmax(c_stats[1:, cv2.CC_STAT_AREA]))
    c_ys, c_xs = np.where(c_lbl == best_c)
    cuff_top_y = int(c_ys.min())
    cuff_bot_y = int(c_ys.max())
    cuff_mid_y = (cuff_top_y + cuff_bot_y) // 2
    wrist_cx = int(np.median(c_xs))
    wrist_cy = cuff_bot_y - 4

    # 2. Estimate arm centerline: shoulder -> elbow -> wrist
    sh_xs = xs[ys <= top_y + 24]
    sh_cx = int(np.median(sh_xs)) if len(sh_xs) else wrist_cx
    sh_cy = top_y + 18

    # True anatomical elbow sits cleanly ~44% between shoulder top and wrist cuff top
    elbow_y = top_y + int((cuff_top_y - top_y) * 0.45)
    el_band_ys, el_band_xs = np.where(a[elbow_y - 12:elbow_y + 12, :] > 120)
    elbow_cx = int(np.median(el_band_xs)) if len(el_band_xs) else (sh_cx + wrist_cx) // 2
    elbow_w = int(el_band_xs.max() - el_band_xs.min()) if len(el_band_xs) else 56
    cap_r = max(26.0, elbow_w * 0.54)

    vx = wrist_cx - elbow_cx
    vy = max(1.0, wrist_cy - elbow_y)
    norm = math.hypot(vx, vy)
    ux, uy = vx / norm, vy / norm

    yy, xx = np.mgrid[0:TARGET, 0:TARGET].astype(np.float32)

    proj_el = (xx - elbow_cx) * ux + (yy - elbow_y) * uy
    dist_el = np.hypot(xx - elbow_cx, yy - elbow_y)
    fade_upper = np.clip(1.0 - np.maximum(proj_el - 6.0, 0.0) / 16.0, 0.0, 1.0)
    fade_upper = np.maximum(fade_upper, np.clip(1.0 - np.maximum(dist_el - cap_r * 0.72, 0.0) / 10.0, 0.0, 1.0) * (proj_el < cap_r * 0.85))
    fade_upper = np.where(proj_el > 20.0, 0.0, fade_upper)

    fade_forearm_top = np.clip((proj_el + 16.0) / 18.0, 0.0, 1.0)
    fade_forearm_top = np.maximum(fade_forearm_top, np.clip(1.0 - np.maximum(dist_el - cap_r * 0.72, 0.0) / 10.0, 0.0, 1.0) * (proj_el > -cap_r * 0.85))
    fade_forearm_top = np.where(proj_el < -20.0, 0.0, fade_forearm_top)

    # 3. Slanted geometric cuff plane separating Forearm from Hand cleanly (zero ghost finger outlines!)
    # Find bottom edge curve of navy cuff column-by-column inside cuff X range
    # Project along forearm axis from wrist_center!
    proj_wrist = (xx - wrist_cx) * ux + (yy - wrist_cy) * uy
    # Cuff ends right where navy lower edge meets peach skin along ux/uy: compute max projection of cuff pixels
    cuff_proj_vals = (c_xs.astype(np.float32) - wrist_cx) * ux + (c_ys.astype(np.float32) - wrist_cy) * uy
    cut_p = float(np.percentile(cuff_proj_vals, 96))

    forearm_cut = np.where(proj_wrist <= cut_p + 0.5, 1.0, 0.0)
    is_cuff_dark = (rgb[:, :, 0] < 90) & (rgb[:, :, 1] < 95) & (rgb[:, :, 2] < 130) & (proj_wrist <= cut_p + 5.0)
    hand_cut = np.where((proj_wrist >= cut_p + 0.5) & (~is_cuff_dark), 1.0, 0.0)

    forearm_mask = fade_forearm_top * forearm_cut
    hand_arr = arr.copy()
    hand_arr[:, :, 3] = np.clip(arr[:, :, 3].astype(np.float32) * hand_cut, 0, 255).astype(np.uint8)

    # Narrow anatomically sized wrist plug (<= 13px radius, stays completely hidden inside navy cuff!)
    hand_orig = Image.fromarray(hand_arr)
    wr_ys, wr_xs = np.where((hand_arr[:, :, 3] > 160) & (proj_wrist <= cut_p + 10.0))
    if len(wr_xs) > 4:
        wr_cx = float(np.mean(wr_xs))
        wr_cy = float(np.mean(wr_ys))
        wr_col = np.median(hand_arr[wr_ys, wr_xs, :3], axis=0).astype(np.uint8)
        wr_radius = min(13.0, max(8.0, (float(wr_xs.max()) - float(wr_xs.min())) * 0.34))
        plug_img = Image.new("RGBA", (TARGET, TARGET), (0, 0, 0, 0))
        dp = ImageDraw.Draw(plug_img)
        p0 = (wr_cx, wr_cy)
        p1 = (wr_cx - ux * 15.0, wr_cy - uy * 15.0)
        dp.line([p0, p1], fill=(*wr_col.tolist(), 255), width=int(wr_radius * 1.9))
        dp.ellipse([p1[0] - wr_radius, p1[1] - wr_radius, p1[0] + wr_radius, p1[1] + wr_radius],
                   fill=(*wr_col.tolist(), 255))
        plug_img.paste(hand_orig, (0, 0), hand_orig)
        hand_arr = np.array(plug_img)

    upper_arr = arr.copy()
    upper_arr[:, :, 3] = np.clip(arr[:, :, 3].astype(np.float32) * fade_upper, 0, 255).astype(np.uint8)

    fore_arr = arr.copy()
    fore_arr[:, :, 3] = np.clip(arr[:, :, 3].astype(np.float32) * forearm_mask, 0, 255).astype(np.uint8)

    fingers_meta = extract_finger_subassets(Image.fromarray(hand_arr), side_label, (wrist_cx, wrist_cy))

    return {
        "upper_arm": Image.fromarray(upper_arr),
        "forearm": Image.fromarray(fore_arr),
        "hand": Image.fromarray(hand_arr),
        "shoulder_pivot": [sh_cx, sh_cy],
        "elbow_pivot": [elbow_cx, elbow_y],
        "wrist_pivot": [wrist_cx, wrist_cy],
        "fingers": fingers_meta,
    }


def extract_finger_subassets(hand_full: Image.Image, side_label: str, wrist_pt: tuple[int, int]) -> list:
    """Segment distinct protruding finger shapes cleanly for articulated inspection & optional sub-rigging."""
    arr = np.array(hand_full)
    ys, xs = np.where(arr[:, :, 3] > 100)
    if len(xs) == 0:
        return []
    x0, y0, x1, y1 = int(xs.min()) - 4, int(ys.min()) - 4, int(xs.max()) + 5, int(ys.max()) + 5
    crop_arr = arr[y0:y1, x0:x1]
    mask = (crop_arr[:, :, 3] > 90).astype(np.uint8) * 255

    # Palm core via morphological opening with medium disk kernel
    palm_core = cv2.morphologyEx(mask, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (23, 23)))
    palm_dil = cv2.dilate(palm_core, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)))
    finger_only = np.where((mask > 0) & (palm_dil == 0), 255, 0).astype(np.uint8)

    num_l, lbl, stats, cents = cv2.connectedComponentsWithStats(finger_only, connectivity=8)
    items = []
    # Sort candidate finger blobs left-to-right or top-to-bottom
    candidates = []
    for idx in range(1, num_l):
        area = int(stats[idx, cv2.CC_STAT_AREA])
        if area >= 35:
            candidates.append((float(cents[idx][0]), float(cents[idx][1]), idx, area))
    candidates.sort(key=lambda c: c[0])

    # Name left-to-right based on side (L hand: pinky->thumb; R hand: thumb->pinky? Wait: look at zoom_inspection!)
    # On character's LEFT arm (viewer right), fingers splay down-right; thumb is INNER/UPPER-RIGHT or LEFTmost! Let's sort by Y then X cleanly as finger_0..4
    for k, (_, _, idx, area) in enumerate(candidates):
        fmask = (lbl == idx).astype(np.uint8)
        fmask = cv2.dilate(fmask, np.ones((3, 3), np.uint8), iterations=1)
        f_crop = crop_arr.copy()
        f_crop[:, :, 3] = np.where(fmask > 0, crop_arr[:, :, 3], 0)
        f_img, fbox = crop_tight(Image.fromarray(f_crop), pad=2)
        fname = f"finger_{side_label}_{k}.png"
        f_img.save(os.path.join(OUT_FINGERS, fname))
        items.append({
            "file": f"fingers/{fname}",
            "bbox_global": [x0 + fbox[0], y0 + fbox[1], fbox[2], fbox[3]],
            "area": area,
        })
    return items


def split_back_and_side_hair(back_hair_full: Image.Image) -> tuple[Image.Image, Image.Image, Image.Image]:
    """Separate flowing outer left/right shoulder side locks cleanly from center rear cloak with smooth feathered overlap."""
    arr = np.array(back_hair_full.convert("RGBA")).astype(np.float32)
    yy, xx = np.mgrid[0:TARGET, 0:TARGET].astype(np.float32)

    # Torso shoulder spans approx x=654..882 at y >= 240 in 1536px space
    cut_r_x = 676.0  # viewer-left side lock edge
    cut_l_x = 860.0  # viewer-right side lock edge
    y_split = 210.0  # split below head crown / ear line cleanly

    # Side locks active below y_split fading cleanly upward over [175..235]
    y_fade = np.clip((yy - 175.0) / 60.0, 0.0, 1.0)

    # Viewer-left side hair (`side_hair_r` = character's right side)
    r_horiz = np.clip((cut_r_x + 18.0 - xx) / 36.0, 0.0, 1.0)
    mask_sr = y_fade * r_horiz

    # Viewer-right side hair (`side_hair_l` = character's left side)
    l_horiz = np.clip((xx - (cut_l_x - 18.0)) / 36.0, 0.0, 1.0)
    mask_sl = y_fade * l_horiz

    # Back hair keeps crown + center cloak + subtle 24px overlap behind side hair locks
    mask_bh = np.clip(1.0 - np.maximum(
        np.clip((cut_r_x - 24.0 - xx) / 28.0, 0.0, 1.0),
        np.clip((xx - (cut_l_x + 24.0)) / 28.0, 0.0, 1.0)
    ) * np.clip((yy - 230.0) / 50.0, 0.0, 1.0), 0.0, 1.0)

    def apply_mask(m):
        out = arr.copy()
        out[:, :, 3] = np.clip(arr[:, :, 3] * m, 0, 255)
        return Image.fromarray(out.astype(np.uint8))

    return apply_mask(mask_bh), apply_mask(mask_sr), apply_mask(mask_sl)


def split_legs(legwear_full: Image.Image, orig_fg: Image.Image) -> tuple[Image.Image, Image.Image]:
    """Restore crisp glossy loafers from original 1536px art and split left vs right leg cleanly."""
    # Blend crisp original lower shoes & socks where y >= 1340
    la = np.array(legwear_full.convert("RGBA")).astype(np.float32)
    oa = np.array(orig_fg.convert("RGBA")).astype(np.float32)
    yy, xx = np.mgrid[0:TARGET, 0:TARGET].astype(np.float32)

    # Shoes + ankle sock transition in 1320..1536
    shoe_t = np.clip((yy - 1340.0) / 28.0, 0.0, 1.0)
    has_orig = oa[:, :, 3] > 25
    blend_rgb = shoe_t[:, :, None] * np.where(has_orig[:, :, None], 1.0, 0.0)
    la[:, :, :3] = (1.0 - blend_rgb) * la[:, :, :3] + blend_rgb * oa[:, :, :3]
    la[:, :, 3] = np.where(yy >= 1365.0, oa[:, :, 3], la[:, :, 3])
    bright_fringe = (yy >= 1300.0) & (la[:, :, :3].mean(axis=2) > 218)
    la[bright_fringe, 3] = 0

    # Find exact vertical center valley between left and right thighs/calves (y=900..1350)
    col_sums = la[900:1350, 680:856, 3].mean(axis=0)
    mid_x = 680 + int(np.argmin(col_sums))
    print(f"[Legs split] vertical valley x={mid_x}")

    fade_r = np.clip((mid_x + 4.0 - xx) / 8.0, 0.0, 1.0)
    fade_l = np.clip((xx - (mid_x - 4.0)) / 8.0, 0.0, 1.0)

    def make_leg(m):
        out = la.copy()
        out[:, :, 3] = np.clip(la[:, :, 3] * m, 0, 255)
        return defringe_rgba(Image.fromarray(out.astype(np.uint8)))

    return make_leg(fade_r), make_leg(fade_l)


def main():
    psd_raw = PSDImage.open(PSD_IN)
    orig_fg = extract_clean_orig_1536()

    # Load all raw layers at 1536x1536
    raw_layers = {}
    layer_order = []
    for lyr in psd_raw:
        img = lyr.topil().convert("RGBA")
        full_1024 = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0))
        full_1024.paste(img, (lyr.left, lyr.top), img)
        full_1536 = defringe_rgba(full_1024.resize((TARGET, TARGET), Image.Resampling.LANCZOS))
        raw_layers[lyr.name] = full_1536
        layer_order.append(lyr.name)

    # Precompute cumulative occluder map above each layer for crisp 1536 detail recovery
    occ_above = {}
    above_accum = np.zeros((TARGET, TARGET), dtype=np.float32)
    for name in reversed(layer_order):
        occ_above[name] = above_accum.copy()
        a = np.array(raw_layers[name])[:, :, 3].astype(np.float32)
        above_accum = np.maximum(above_accum, a)

    # Enhance visible unoccluded parts with crisp original 1536 RGB detail
    for name in ["front hair", "headwear", "topwear", "bottomwear", "handwear-l", "handwear-r",
                 "eyelash-l", "eyelash-r", "irides-l", "irides-r", "eyebrow-l", "eyebrow-r",
                 "ears-l", "ears-r", "neck", "legwear"]:
        raw_layers[name] = restore_highres_detail(
            raw_layers[name], orig_fg, occ_above[name], max_delta=55.0, blend=0.82
        )

    # Inspect clean face skin tone and mouth stroke color from 1536
    face_full = raw_layers["face"]
    _, fbox = crop_tight(face_full, pad=0)
    fa_crop = np.array(face_full.crop((fbox[0], fbox[1], fbox[0] + fbox[2], fbox[1] + fbox[3])))
    skin_patch = fa_crop[int(fbox[3] * 0.7):int(fbox[3] * 0.88), int(fbox[2] * 0.35):int(fbox[2] * 0.65), :3]
    skin_rgb = tuple(int(v) for v in np.median(skin_patch, axis=(0, 1)))

    # Measure nose and mouth 1536 bounding boxes from raw PSD
    _, nose_box = crop_tight(raw_layers["nose"], pad=0)
    _, mouth_box = crop_tight(raw_layers["mouth"], pad=0)
    nose_clean = extract_crisp_nose(orig_fg, face_full, nose_box)
    mouth_smile, mouth_cx, mouth_cy = extract_smile_mouth_transparent(orig_fg, mouth_box, skin_rgb)
    print(f"[Face metrics] skin_rgb={skin_rgb}, mouth_center=({mouth_cx}, {mouth_cy})")

    # Extract clean lip stroke color
    ma = np.array(mouth_smile)
    dark_m = ma[(ma[:, :, 3] > 140) & (ma[:, :, 0] < 180)]
    stroke_rgb = tuple(int(v) for v in np.median(dark_m[:, :3], axis=0)) if len(dark_m) else (128, 84, 78)

    # Visemes + neutral/smile
    mouth_neutral = generate_mouth_viseme("neutral", stroke_rgb, skin_rgb, (mouth_cx, mouth_cy))
    mouth_A = generate_mouth_viseme("A", stroke_rgb, skin_rgb, (mouth_cx, mouth_cy))
    mouth_E = generate_mouth_viseme("E", stroke_rgb, skin_rgb, (mouth_cx, mouth_cy))
    mouth_I = generate_mouth_viseme("I", stroke_rgb, skin_rgb, (mouth_cx, mouth_cy))
    mouth_O = generate_mouth_viseme("O", stroke_rgb, skin_rgb, (mouth_cx, mouth_cy))
    mouth_U = generate_mouth_viseme("U", stroke_rgb, skin_rgb, (mouth_cx, mouth_cy))

    # Closed eye layers
    _, eyel_box = crop_tight(raw_layers["eyelash-l"], pad=0)
    _, eyer_box = crop_tight(raw_layers["eyelash-r"], pad=0)
    eye_closed_l = generate_closed_eye(raw_layers["eyelash-l"], eyel_box, is_left=True)
    eye_closed_r = generate_closed_eye(raw_layers["eyelash-r"], eyer_box, is_left=False)

    # Split hair: back_hair + side_hair_r + side_hair_l
    back_hair, side_hair_r, side_hair_l = split_back_and_side_hair(raw_layers["back hair"])

    # Split arms: upper_arm, forearm, hand (+ wrist tab)
    arm_l = split_arm_segments(raw_layers["handwear-l"], "l")
    arm_r = split_arm_segments(raw_layers["handwear-r"], "r")

    # Split legs with crisp shoes
    leg_r, leg_l = split_legs(raw_layers["legwear"], orig_fg)

    # Neck & Torso combined under-base (so neck+collar tilt shows solid torso skin)
    torso_base = raw_layers["neck"].copy()
    # Compute subtle torso skin collar extend cleanly behind topwear
    # Also compute key skeletal pivots in 1536 global space
    _, fbox_pad = crop_tight(face_full, pad=4)
    head_pivot = [fbox_pad[0] + fbox_pad[2] // 2, fbox_pad[1] + int(fbox_pad[3] * 0.92)]
    _, neck_box = crop_tight(raw_layers["neck"], pad=2)
    neck_pivot = [neck_box[0] + neck_box[2] // 2, neck_box[1] + neck_box[3] - 12]
    _, top_box = crop_tight(raw_layers["topwear"], pad=4)
    hip_pivot = [top_box[0] + top_box[2] // 2, top_box[1] + int(top_box[3] * 0.85)]

    # Ordered rig layer registry (back-to-front Z-order!)
    # Note: back_hair & flowing side_hair_l/r drape BEHIND arms/clothes just like original illustration!
    # And hand sits BEHIND forearm navy cuff; eye_white -> pupil -> eyelash!
    rig_specs = [
        ("back_hair", back_hair, "hair", [head_pivot[0], fbox_pad[1] + int(fbox_pad[3] * 0.35)], "head"),
        ("side_hair_l", side_hair_l, "hair", [fbox_pad[0] + int(fbox_pad[2] * 0.9), fbox_pad[1] + int(fbox_pad[3] * 0.45)], "head"),
        ("side_hair_r", side_hair_r, "hair", [fbox_pad[0] + int(fbox_pad[2] * 0.1), fbox_pad[1] + int(fbox_pad[3] * 0.45)], "head"),
        ("hand_l", arm_l["hand"], "arm_l", arm_l["wrist_pivot"], "forearm_l"),
        ("hand_r", arm_r["hand"], "arm_r", arm_r["wrist_pivot"], "forearm_r"),
        ("forearm_l", arm_l["forearm"], "arm_l", arm_l["elbow_pivot"], "upper_arm_l"),
        ("forearm_r", arm_r["forearm"], "arm_r", arm_r["elbow_pivot"], "upper_arm_r"),
        ("upper_arm_l", arm_l["upper_arm"], "arm_l", arm_l["shoulder_pivot"], "torso"),
        ("upper_arm_r", arm_r["upper_arm"], "arm_r", arm_r["shoulder_pivot"], "torso"),
        ("leg_l", leg_l, "legs", [hip_pivot[0] + 45, hip_pivot[1]], "hips"),
        ("leg_r", leg_r, "legs", [hip_pivot[0] - 45, hip_pivot[1]], "hips"),
        ("neck_torso", torso_base, "torso", neck_pivot, "torso"),
        ("clothes_skirt", raw_layers["bottomwear"], "clothes", [hip_pivot[0], top_box[1] + top_box[3] - 20], "hips"),
        ("clothes_top", raw_layers["topwear"], "clothes", hip_pivot, "torso"),
        ("ear_l", raw_layers["ears-l"], "head", head_pivot, "head"),
        ("ear_r", raw_layers["ears-r"], "head", head_pivot, "head"),
        ("face_base", face_full, "head", head_pivot, "head"),
        ("eye_white_l", raw_layers["eyewhite-l"], "eyes", None, "head"),
        ("eye_white_r", raw_layers["eyewhite-r"], "eyes", None, "head"),
        ("pupil_l", raw_layers["irides-l"], "eyes", None, "head"),
        ("pupil_r", raw_layers["irides-r"], "eyes", None, "head"),
        ("eyelash_l", raw_layers["eyelash-l"], "eyes", None, "head"),
        ("eyelash_r", raw_layers["eyelash-r"], "eyes", None, "head"),
        ("eye_closed_l", eye_closed_l, "eyes", None, "head"),
        ("eye_closed_r", eye_closed_r, "eyes", None, "head"),
        ("eyebrow_l", raw_layers["eyebrow-l"], "eyes", None, "head"),
        ("eyebrow_r", raw_layers["eyebrow-r"], "eyes", None, "head"),
        ("nose", nose_clean, "head", None, "head"),
        ("mouth_smile", mouth_smile, "mouth", [mouth_cx, mouth_cy], "head"),
        ("mouth_neutral", mouth_neutral, "mouth", [mouth_cx, mouth_cy], "head"),
        ("mouth_A", mouth_A, "mouth", [mouth_cx, mouth_cy], "head"),
        ("mouth_E", mouth_E, "mouth", [mouth_cx, mouth_cy], "head"),
        ("mouth_I", mouth_I, "mouth", [mouth_cx, mouth_cy], "head"),
        ("mouth_O", mouth_O, "mouth", [mouth_cx, mouth_cy], "head"),
        ("mouth_U", mouth_U, "mouth", [mouth_cx, mouth_cy], "head"),
        ("front_hair", raw_layers["front hair"], "hair", [head_pivot[0], fbox_pad[1] + 24], "head"),
        ("hair_ribbon", raw_layers["headwear"], "hair", [head_pivot[0] - 85, fbox_pad[1] + 55], "head"),
    ]

    # Build final multi-layer PSD and export tight PNGs + JSON manifest
    psd_out = PSDImage.new("RGBA", (TARGET, TARGET))
    psd_groups = {}
    manifest_layers = []

    default_visible_set = {
        "back_hair", "hand_l", "hand_r", "forearm_l", "forearm_r", "upper_arm_l", "upper_arm_r",
        "leg_l", "leg_r", "neck_torso", "clothes_skirt", "clothes_top",
        "side_hair_l", "side_hair_r", "ear_l", "ear_r", "face_base",
        "eye_white_l", "eye_white_r", "pupil_l", "pupil_r", "eyelash_l", "eyelash_r",
        "eyebrow_l", "eyebrow_r", "nose", "mouth_smile", "front_hair", "hair_ribbon",
    }

    reconstructed = Image.new("RGBA", (TARGET, TARGET), (0, 0, 0, 0))

    for z_idx, (part_id, full_img, group_name, pivot_pt, parent_bone) in enumerate(rig_specs):
        tight, bbox = crop_tight(full_img, pad=2)
        x, y, w, h = bbox
        png_rel = f"layers/{part_id}.png"
        tight.save(os.path.join(OUT_LAYERS, f"{part_id}.png"))

        if pivot_pt is None:
            px, py = x + w // 2, y + h // 2
        else:
            px, py = int(pivot_pt[0]), int(pivot_pt[1])

        visible_default = part_id in default_visible_set
        if visible_default:
            placed = Image.new("RGBA", (TARGET, TARGET), (0, 0, 0, 0))
            placed.paste(tight, (x, y), tight)
            reconstructed = Image.alpha_composite(reconstructed, placed)

        if group_name not in psd_groups:
            psd_groups[group_name] = psd_out.create_group(name=group_name)
        pl = PixelLayer.frompil(tight, parent=psd_groups[group_name], name=part_id, top=y, left=x)
        pl.visible = visible_default

        manifest_layers.append({
            "id": part_id,
            "file": png_rel,
            "group": group_name,
            "zIndex": z_idx,
            "parentBone": parent_bone,
            "visibleByDefault": visible_default,
            "x": x,
            "y": y,
            "width": w,
            "height": h,
            "pivotGlobal": [px, py],
            "pivotLocal": [px - x, py - y],
        })

    psd_out_path = os.path.join(OUT_BASE, "myraa_rig_layers.psd")
    psd_out.save(psd_out_path)
    print(f"[Saved Rig PSD] {psd_out_path}")

    manifest = {
        "version": "1.0.0",
        "canvas": {"width": TARGET, "height": TARGET},
        "source": "avatar_pipeline/source/character.png + See-Through PSD",
        "skeleton": {
            "root": [hip_pivot[0], hip_pivot[1]],
            "torso": hip_pivot,
            "neck": neck_pivot,
            "head": head_pivot,
            "shoulder_l": arm_l["shoulder_pivot"],
            "elbow_l": arm_l["elbow_pivot"],
            "wrist_l": arm_l["wrist_pivot"],
            "shoulder_r": arm_r["shoulder_pivot"],
            "elbow_r": arm_r["elbow_pivot"],
            "wrist_r": arm_r["wrist_pivot"],
            "mouth": [mouth_cx, mouth_cy],
        },
        "fingersDetected": {
            "left": arm_l["fingers"],
            "right": arm_r["fingers"],
        },
        "layers": manifest_layers,
    }
    manifest_path = os.path.join(OUT_BASE, "rig_manifest.json")
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)
    print(f"[Saved Manifest] {manifest_path} ({len(manifest_layers)} layers)")

    # Save visual reconstruction & quality check comparison
    recon_white = Image.new("RGBA", (TARGET, TARGET), (255, 255, 255, 255))
    recon_white = Image.alpha_composite(recon_white, reconstructed)
    orig_white = Image.new("RGBA", (TARGET, TARGET), (255, 255, 255, 255))
    orig_white = Image.alpha_composite(orig_white, orig_fg)

    diff = np.abs(np.array(orig_white.convert("RGB"), dtype=np.float32) - np.array(recon_white.convert("RGB"), dtype=np.float32))
    mae = float(diff.mean())
    mse = float((diff ** 2).mean())
    psnr = 20.0 * math.log10(255.0 / max(1e-4, math.sqrt(mse)))
    print(f"[QA Reconstruction] MAE={mae:.2f}, PSNR={psnr:.2f} dB")

    comp = Image.new("RGBA", (TARGET * 2, TARGET), (20, 22, 32, 255))
    comp.paste(orig_white, (0, 0))
    comp.paste(recon_white, (TARGET, 0))
    comp.save(os.path.join(OUT_QA, "qa_reconstruction_vs_original.png"))

    # Zoomed QA check: Face with smile, neutral, A, E, I, O, U + closed eyes + bent elbow/wrist preview!
    build_qa_sheets(manifest, reconstructed)


def build_qa_sheets(manifest: dict, reconstructed: Image.Image):
    """Render visual QA preview grids: all exported transparent layers, expression test (blink + visemes), and original vs rigged joint test."""
    # 1. All layers checkerboard contact sheet
    layers = manifest["layers"]
    cols = 6
    tw, th = 220, 250
    rows = math.ceil(len(layers) / cols)
    sheet = Image.new("RGBA", (cols * tw, rows * th), (14, 16, 26, 255))
    for i, lyr in enumerate(layers):
        r, c = divmod(i, cols)
        ox, oy = c * tw, r * th
        tile = Image.new("RGBA", (tw, th), (24, 28, 42, 255))
        d = ImageDraw.Draw(tile)
        for yy in range(8, 204, 14):
            for xx in range(8, 212, 14):
                col = (52, 58, 76, 255) if ((xx // 14 + yy // 14) % 2 == 0) else (38, 42, 58, 255)
                d.rectangle([xx, yy, min(xx + 13, 212), min(yy + 13, 204)], fill=col)
        im = Image.open(os.path.join(OUT_BASE, lyr["file"])).convert("RGBA")
        im.thumbnail((200, 192), Image.Resampling.LANCZOS)
        tile.paste(im, (10 + (200 - im.width) // 2, 10 + (192 - im.height) // 2), im)
        d.text((8, 212), f"{lyr['id']}", fill=(230, 245, 255))
        d.text((8, 228), f"{lyr['width']}x{lyr['height']} ({lyr['group']})", fill=(150, 185, 215))
        sheet.paste(tile, (ox, oy))
    sheet.save(os.path.join(OUT_QA, "qa_all_layers.png"))

    # 2. Expression & Viseme QA Grid (Smile, Neutral, Blink, A, E, I, O, U composited cleanly on Head!)
    # Helper to composite head layers cleanly
    by_id = {l["id"]: l for l in layers}

    def render_face_variant(mouth_id: str, blink: bool = False) -> Image.Image:
        c = Image.new("RGBA", (TARGET, TARGET), (24, 28, 42, 255))
        base_ids = ["back_hair", "neck_torso", "clothes_top", "side_hair_l", "side_hair_r", "ear_l", "ear_r", "face_base"]
        if not blink:
            base_ids += ["eye_white_l", "eye_white_r", "pupil_l", "pupil_r", "eyelash_l", "eyelash_r"]
        else:
            base_ids += ["eye_closed_l", "eye_closed_r"]
        base_ids += ["eyebrow_l", "eyebrow_r", "nose", mouth_id, "front_hair", "hair_ribbon"]
        for lid in base_ids:
            m = by_id[lid]
            im = Image.open(os.path.join(OUT_BASE, m["file"])).convert("RGBA")
            c.paste(im, (m["x"], m["y"]), im)
        # Tight face crop
        return c.crop((580, 10, 956, 360)).resize((260, 240), Image.Resampling.LANCZOS)

    variants = [
        ("Smile (Default)", render_face_variant("mouth_smile", False)),
        ("Neutral", render_face_variant("mouth_neutral", False)),
        ("Blink + Smile", render_face_variant("mouth_smile", True)),
        ("Viseme A", render_face_variant("mouth_A", False)),
        ("Viseme E", render_face_variant("mouth_E", False)),
        ("Viseme I", render_face_variant("mouth_I", False)),
        ("Viseme O", render_face_variant("mouth_O", False)),
        ("Viseme U", render_face_variant("mouth_U", False)),
    ]
    egrid = Image.new("RGBA", (4 * 270, 2 * 270), (14, 16, 26, 255))
    de = ImageDraw.Draw(egrid)
    for i, (label, vimg) in enumerate(variants):
        r, col = divmod(i, 4)
        egrid.paste(vimg, (col * 270 + 5, r * 270 + 24))
        de.text((col * 270 + 12, r * 270 + 6), label, fill=(220, 245, 255))
    egrid.save(os.path.join(OUT_QA, "qa_expressions_preview.png"))

    # 3. Arm joint bend check (test -30 deg forearm rotation at elbow + +22 deg hand at wrist)
    arm_check = Image.new("RGBA", (900, 760), (24, 28, 42, 255))
    da = ImageDraw.Draw(arm_check)
    # Render bent Left Arm & Right Arm cleanly to verify ZERO elbow/wrist tearing!
    for idx_side, (side, ang_el, ang_wr) in enumerate([("r", 32, -20), ("l", -34, 22)]):
        sub_c = Image.new("RGBA", (TARGET, TARGET), (0, 0, 0, 0))
        ua = by_id[f"upper_arm_{side}"]
        fa = by_id[f"forearm_{side}"]
        ha = by_id[f"hand_{side}"]
        im_ua = Image.open(os.path.join(OUT_BASE, ua["file"])).convert("RGBA")
        im_fa = Image.open(os.path.join(OUT_BASE, fa["file"])).convert("RGBA")
        im_ha = Image.open(os.path.join(OUT_BASE, ha["file"])).convert("RGBA")

        # Put hand + forearm rotated around elbow pivot!
        # Simple rigid 2D composite check for forearm + hand around wrist, then elbow
        def rotate_around(img_tight, meta, piv_x, piv_y, deg):
            full = Image.new("RGBA", (TARGET, TARGET), (0, 0, 0, 0))
            full.paste(img_tight, (meta["x"], meta["y"]), img_tight)
            return full.rotate(deg, resample=Image.Resampling.BICUBIC, center=(piv_x, piv_y))

        h_rot = rotate_around(im_ha, ha, ha["pivotGlobal"][0], ha["pivotGlobal"][1], ang_wr)
        comb_fh = Image.alpha_composite(h_rot, Image.new("RGBA", (TARGET, TARGET), (0, 0, 0, 0)))
        fa_full = Image.new("RGBA", (TARGET, TARGET), (0, 0, 0, 0))
        fa_full.paste(im_fa, (fa["x"], fa["y"]), im_fa)
        comb_fh = Image.alpha_composite(comb_fh, fa_full)
        fh_rot = comb_fh.rotate(ang_el, resample=Image.Resampling.BICUBIC, center=tuple(fa["pivotGlobal"]))

        sub_c.paste(im_ua, (ua["x"], ua["y"]), im_ua)
        sub_c = Image.alpha_composite(sub_c, fh_rot)
        # Draw pivot markers (green=shoulder, cyan=elbow, amber=wrist)
        crop_arm = sub_c.crop((320 if side == "r" else 760, 260, 740 if side == "r" else 1200, 860))
        arm_check.paste(crop_arm.resize((420, 620), Image.Resampling.LANCZOS), (idx_side * 440 + 15, 50), crop_arm.resize((420, 620), Image.Resampling.LANCZOS))
        da.text((idx_side * 440 + 20, 18), f"Arm {side.upper()} Articulation Test (elbow {ang_el}deg, wrist {ang_wr}deg)", fill=(220, 245, 255))

    arm_check.save(os.path.join(OUT_QA, "qa_arm_articulation.png"))

    # 4. Run quantitative quality audit
    issues = []
    for lyr in layers:
        im = Image.open(os.path.join(OUT_BASE, lyr["file"])).convert("RGBA")
        arr = np.array(im)
        a = arr[:, :, 3]
        if (a > 10).sum() == 0:
            issues.append({"layer": lyr["id"], "issue": "empty_layer"})
        border_white = ((a > 10) & (a < 180) & (arr[:, :, 0] > 235) & (arr[:, :, 1] > 235) & (arr[:, :, 2] > 235)).sum()
        if border_white > 40:
            issues.append({"layer": lyr["id"], "issue": "white_halo_pixels", "count": int(border_white)})

    qa_report = {
        "total_layers": len(layers),
        "finger_crops_left": len(manifest["fingersDetected"]["left"]),
        "finger_crops_right": len(manifest["fingersDetected"]["right"]),
        "issues": issues,
    }
    with open(os.path.join(OUT_QA, "qa_report.json"), "w", encoding="utf-8") as f:
        json.dump(qa_report, f, indent=2)
    print(f"[QA Report] layers={len(layers)}, L_fingers={qa_report['finger_crops_left']}, R_fingers={qa_report['finger_crops_right']}, issues={len(issues)}")
    for iss in issues:
        print("  QA ISSUE:", iss)


if __name__ == "__main__":
    main()
