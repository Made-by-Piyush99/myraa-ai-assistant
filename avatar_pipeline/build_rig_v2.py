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
BACKUP_ASSETS = os.path.join(ROOT, "backup_v1", "assets_avatar")
V1_LAYERS = os.path.join(BACKUP_ASSETS, "layers")
V1_MANIFEST = os.path.join(BACKUP_ASSETS, "rig_manifest.json")

OUT_BASE = os.path.join(REPO, "assets", "avatar")
OUT_LAYERS = os.path.join(OUT_BASE, "layers")
OUT_QA = os.path.join(ROOT, "qa_v2")
os.makedirs(OUT_LAYERS, exist_ok=True)
os.makedirs(OUT_QA, exist_ok=True)

TARGET = 1536


def crop_tight(full_img: Image.Image, pad: int = 3) -> tuple[Image.Image, list[int]]:
    arr = np.array(full_img)
    ys, xs = np.where(arr[:, :, 3] > 6)
    if len(xs) == 0:
        return full_img.crop((0, 0, 8, 8)), [0, 0, 8, 8]
    x0 = max(0, int(xs.min()) - pad)
    y0 = max(0, int(ys.min()) - pad)
    x1 = min(full_img.width, int(xs.max()) + 1 + pad)
    y1 = min(full_img.height, int(ys.max()) + 1 + pad)
    return full_img.crop((x0, y0, x1, y1)), [x0, y0, x1 - x0, y1 - y0]


def load_v1_full(by_id: dict, part_id: str) -> Image.Image:
    m = by_id[part_id]
    im = Image.open(os.path.join(BACKUP_ASSETS, m["file"])).convert("RGBA")
    full = Image.new("RGBA", (TARGET, TARGET), (0, 0, 0, 0))
    full.paste(im, (m["x"], m["y"]), im)
    return full


def extract_tie_and_inpaint_top(top_full: Image.Image, neck_pt: list[int]) -> tuple[Image.Image, Image.Image, list[int]]:
    """Segment the necktie blade & knot from clothes_top and cleanly inpaint underlying white shirt."""
    arr = np.array(top_full)
    a = arr[:, :, 3]
    rgb = arr[:, :, :3].astype(np.int16)
    yy, xx = np.mgrid[0:TARGET, 0:TARGET]

    # Collar knot starts around neck base (y ~ 260..308), blade goes down to y ~ 468 centered near x=769
    cx = int(neck_pt[0])
    # Detect dark navy/blue pixels strictly in center tie strip (x in [cx-22..cx+22], y in [255..472])
    # Exclude white/light gray shirt folds (lum > 135 unless cyan stripe on tie!)
    in_strip = (xx >= cx - 26) & (xx <= cx + 26) & (yy >= 256) & (yy <= 472) & (a > 120)
    is_dark_tie = in_strip & (
        ((rgb[:, :, 0] < 92) & (rgb[:, :, 1] < 98) & (rgb[:, :, 2] < 130)) |
        ((rgb[:, :, 2] - rgb[:, :, 0] > 28) & (rgb[:, :, 2] > 110) & (yy >= 280) & (yy <= 465))  # light blue V/diamond on tie
    )
    # Keep tie strictly narrow on blade rows (y=302..470 -> width narrows to ~30px inside white blouse gap between vest straps!)
    # Check where vest straps open: white blouse sits on left/right of tie above y=420!
    tie_u8 = is_dark_tie.astype(np.uint8) * 255
    # Morph close tiny internal stripe highlights
    tie_u8 = cv2.morphologyEx(tie_u8, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))

    # Extract largest connected tie component inside strip near (cx, 355)
    num_l, lbl, stats, _ = cv2.connectedComponentsWithStats(tie_u8, connectivity=8)
    best_lbl = 0
    best_area = 0
    for idx in range(1, num_l):
        bx, by, bw, bh, area = stats[idx]
        # Must overlap vertical tie centerline around x=cx, y=320..420
        if bx <= cx <= bx + bw and by < 340 and (by + bh) > 410 and area > best_area:
            best_area = area
            best_lbl = idx

    tie_mask = (lbl == best_lbl).astype(np.uint8) * 255 if best_lbl > 0 else np.zeros((TARGET, TARGET), np.uint8)
    # Keep tie strictly inside pointed blade tip below y=434 and trim stray collar outline ticks above y=268
    pointed_lim = np.maximum(2.0, (466.0 - yy) * 0.58)
    corset_clip = np.where(((yy > 432) & (np.abs(xx - cx) > pointed_lim)) | (yy < 268), 0, 255).astype(np.uint8)
    tie_mask = cv2.bitwise_and(tie_mask, corset_clip)
    # Remove detached tiny corner specks from tie
    nl_t, lbl_t, st_t, _ = cv2.connectedComponentsWithStats(tie_mask, connectivity=8)
    if nl_t > 1:
        best_t = 1 + int(np.argmax(st_t[1:, cv2.CC_STAT_AREA]))
        tie_mask = np.where(lbl_t == best_t, 255, 0).astype(np.uint8)

    # Anti-aliased outer tie border
    tie_dil = cv2.dilate(tie_mask, np.ones((3, 3), np.uint8), iterations=1)
    tie_alpha = cv2.GaussianBlur(tie_mask.astype(np.float32), (3, 3), 0.7)
    tie_alpha = np.where(tie_mask > 0, 255.0, np.where(tie_dil > 0, tie_alpha * 0.65, 0.0))

    tie_arr = np.zeros_like(arr)
    tie_arr[:, :, :3] = arr[:, :, :3]
    tie_arr[:, :, 3] = np.clip(tie_alpha * (a.astype(np.float32) / 255.0), 0, 255).astype(np.uint8)

    # Inpaint removed tie region on clothes_top (shirt under tie knot & blade) using surrounding shirt shading!
    inpaint_mask = cv2.dilate(tie_mask, np.ones((5, 5), np.uint8), iterations=1)
    # Only inpaint where topwear was originally opaque
    inpaint_mask = np.where((a > 120) & (inpaint_mask > 0), 255, 0).astype(np.uint8)
    top_bgr = cv2.cvtColor(arr[:, :, :3], cv2.COLOR_RGB2BGR)
    top_inpainted_bgr = cv2.inpaint(top_bgr, inpaint_mask, 5, cv2.INPAINT_TELEA)
    top_inpainted = arr.copy()
    top_inpainted[:, :, :3] = cv2.cvtColor(top_inpainted_bgr, cv2.COLOR_BGR2RGB)
    # Smoothly blend inpainted shirt region
    blur_top = cv2.GaussianBlur(top_inpainted[:, :, :3], (5, 5), 1.0)
    top_inpainted[inpaint_mask > 0, :3] = (0.65 * top_inpainted[inpaint_mask > 0, :3] + 0.35 * blur_top[inpaint_mask > 0]).astype(np.uint8)

    # Tie pivot right under collar knot
    tys, txs = np.where(tie_arr[:, :, 3] > 60)
    tie_pivot = [int(np.mean(txs)) if len(txs) else cx, int(tys.min()) + 12 if len(tys) else 270]
    return Image.fromarray(top_inpainted), Image.fromarray(tie_arr), tie_pivot


def split_leg_articulated(leg_full: Image.Image, side_label: str) -> dict:
    """Split each leg into UpperLeg (hip->knee cap), LowerLeg (knee socket->ankle cap), and Foot (ankle plug->loafer)."""
    arr = np.array(leg_full.convert("RGBA"))
    a = arr[:, :, 3]
    ys, xs = np.where(a > 20)
    top_y, bot_y = int(ys.min()), int(ys.max())

    # From empirical profile: knee narrows at ~y=1058, ankle narrows at ~y=1358!
    # Detect narrowest calf-thigh waist for knee (between top_y + 260 and top_y + 390) & ankle (between top_y + 570 and top_y + 660)
    def find_joint_in_band(y_lo: int, y_hi: int, default_y: int):
        best_y, best_w, best_cx = default_y, 9999, int(np.median(xs))
        for ry in range(max(top_y, y_lo), min(bot_y, y_hi)):
            rxs = np.where(a[ry, :] > 120)[0]
            if len(rxs) > 10:
                w = int(rxs.max() - rxs.min())
                if w < best_w:
                    best_w = w
                    best_y = ry
                    best_cx = int(round((rxs.min() + rxs.max()) * 0.5))
        return best_cx, best_y, best_w

    hip_xs = xs[ys <= top_y + 30]
    hip_cx = int(np.median(hip_xs)) if len(hip_xs) else int(np.median(xs))
    hip_cy = top_y + 18

    knee_cx, knee_y, knee_w = find_joint_in_band(1015, 1105, 1058)
    ankle_cx, ankle_y, ankle_w = find_joint_in_band(1320, 1395, 1358)

    yy, xx = np.mgrid[0:TARGET, 0:TARGET].astype(np.float32)

    # 1. Smooth circular patella cap at knee (radius ~ 55% of knee width)
    cap_k = max(28.0, knee_w * 0.56)
    dist_k = np.hypot(xx - knee_cx, yy - knee_y)
    dy_k = yy - knee_y

    # Upper leg goes cleanly down into rounded skin patella cap (inward-eroded dark outlines on overlap tab!)
    m_thigh = np.clip(1.0 - np.maximum(dy_k - 6.0, 0.0) / 14.0, 0.0, 1.0)
    m_thigh = np.maximum(m_thigh, np.clip(1.0 - np.maximum(dist_k - cap_k * 0.72, 0.0) / 8.0, 0.0, 1.0) * (dy_k < cap_k * 0.8))
    m_thigh = np.where(dy_k > 20.0, 0.0, m_thigh)

    # Trim dark leg-contour outline inside overlap plug zones so rotated knees show ZERO curved outline crease
    opaque_leg = (a > 120).astype(np.uint8)
    eroded_inner = cv2.erode(opaque_leg, np.ones((7, 7), np.uint8), iterations=1)
    is_outline = (opaque_leg > 0) & (eroded_inner == 0)

    m_calf_top = np.clip((dy_k + 14.0) / 16.0, 0.0, 1.0)
    m_calf_top = np.maximum(m_calf_top, np.clip(1.0 - np.maximum(dist_k - cap_k * 0.72, 0.0) / 8.0, 0.0, 1.0) * (dy_k > -cap_k * 0.8))
    m_calf_top = np.where(dy_k < -20.0, 0.0, m_calf_top)
    # Remove dark left/right outer contour line on calf top overlap tab (dy_k < -2)
    m_calf_top = np.where((dy_k < 2.0) & is_outline, 0.0, m_calf_top)

    cap_a = max(18.0, ankle_w * 0.56)
    dist_a = np.hypot(xx - ankle_cx, yy - ankle_y)
    dy_a = yy - ankle_y

    m_calf_bot = np.clip(1.0 - np.maximum(dy_a - 4.0, 0.0) / 12.0, 0.0, 1.0)
    m_calf_bot = np.maximum(m_calf_bot, np.clip(1.0 - np.maximum(dist_a - cap_a * 0.72, 0.0) / 7.0, 0.0, 1.0) * (dy_a < cap_a * 0.8))
    m_calf_bot = np.where(dy_a > 14.0, 0.0, m_calf_bot)

    m_foot_top = np.clip((dy_a + 12.0) / 14.0, 0.0, 1.0)
    m_foot_top = np.maximum(m_foot_top, np.clip(1.0 - np.maximum(dist_a - cap_a * 0.72, 0.0) / 7.0, 0.0, 1.0) * (dy_a > -cap_a * 0.8))
    m_foot_top = np.where(dy_a < -14.0, 0.0, m_foot_top)
    m_foot_top = np.where((dy_a < 1.0) & is_outline, 0.0, m_foot_top)

    def apply_mask(mask):
        out = arr.copy()
        out[:, :, 3] = np.clip(arr[:, :, 3].astype(np.float32) * mask, 0, 255).astype(np.uint8)
        return Image.fromarray(out)

    return {
        "upper_leg": apply_mask(m_thigh),
        "lower_leg": apply_mask(m_calf_top * m_calf_bot),
        "foot": apply_mask(m_foot_top),
        "hip_pivot": [hip_cx, hip_cy],
        "knee_pivot": [knee_cx, knee_y],
        "ankle_pivot": [ankle_cx, ankle_y],
        "toe_point": [ankle_cx, bot_y],
    }


def generate_pastel_mouth_viseme(shape: str, stroke_rgb: tuple[int, int, int], skin_rgb: tuple[int, int, int],
                                 center_xy: tuple[int, int], canvas_box: int = 84) -> Image.Image:
    """
    Generate compact, delicate, cute anime mouth visemes matched cleanly to character palette.
    Fixes overly large dark cavities spotted in live recording while providing all 9 shapes:
    neutral, smile, A, E, I, O, U, MBP, FV.
    """
    ss = 4
    S = canvas_box * ss
    im = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    cx = S // 2
    cy = S // 2

    lip = (*stroke_rgb, 255)
    # Softer pastel berry cavity instead of harsh black hole!
    cavity = (142, 66, 76, 255)
    cavity_deep = (104, 42, 52, 255)
    tongue = (232, 136, 144, 255)
    teeth = (252, 246, 248, 255)
    hi_tint = (min(255, skin_rgb[0] + 5), min(255, skin_rgb[1] + 15), min(255, skin_rgb[2] + 18), 165)
    lw = int(2.2 * ss)

    if shape == "neutral":
        pts = [
            (cx - 10 * ss, cy),
            (cx - 4 * ss, cy + 1.0 * ss),
            (cx, cy + 0.6 * ss),
            (cx + 4 * ss, cy + 1.0 * ss),
            (cx + 10 * ss, cy),
        ]
        d.line(pts, fill=lip, width=lw, joint="curve")
        d.ellipse([cx - 3.5 * ss, cy + 3.2 * ss, cx + 3.5 * ss, cy + 5.5 * ss], fill=hi_tint)

    elif shape == "MBP":
        # Soft pressed closed lips (slightly wider & gently compressed M/B/P beat)
        pts = [
            (cx - 11.5 * ss, cy + 0.5 * ss),
            (cx - 5 * ss, cy - 0.8 * ss),
            (cx, cy + 0.2 * ss),
            (cx + 5 * ss, cy - 0.8 * ss),
            (cx + 11.5 * ss, cy + 0.5 * ss),
        ]
        d.line(pts, fill=lip, width=int(2.4 * ss), joint="curve")
        d.ellipse([cx - 4 * ss, cy + 2.8 * ss, cx + 4 * ss, cy + 5.2 * ss], fill=hi_tint)

    elif shape == "FV":
        # Upper teeth subtly brushing lower lip (delicate narrow horizontal ivory strip + lip curve)
        teeth_poly = [
            (cx - 8.5 * ss, cy - 1.5 * ss),
            (cx + 8.5 * ss, cy - 1.5 * ss),
            (cx + 7.5 * ss, cy + 2.2 * ss),
            (cx - 7.5 * ss, cy + 2.2 * ss),
        ]
        d.polygon(teeth_poly, fill=teeth)
        d.line([(cx - 9.5 * ss, cy - 1.2 * ss), (cx, cy - 2.0 * ss), (cx + 9.5 * ss, cy - 1.2 * ss)], fill=lip, width=lw)
        d.line([(cx - 8.5 * ss, cy + 2.2 * ss), (cx, cy + 3.2 * ss), (cx + 8.5 * ss, cy + 2.2 * ss)], fill=lip, width=lw)

    else:
        # Delicate compact vowel cavities (~28% smaller than v1 so face stays dainty!)
        if shape == "A":
            rx, ry_top, ry_bot = 10.5 * ss, 2.2 * ss, 10.2 * ss
            teeth_h, tongue_frac = 3.2 * ss, 0.48
        elif shape == "E":
            rx, ry_top, ry_bot = 12.0 * ss, 1.8 * ss, 6.2 * ss
            teeth_h, tongue_frac = 3.0 * ss, 0.38
        elif shape == "I":
            rx, ry_top, ry_bot = 11.5 * ss, 1.4 * ss, 4.4 * ss
            teeth_h, tongue_frac = 3.0 * ss, 0.28
        elif shape == "O":
            rx, ry_top, ry_bot = 6.8 * ss, 6.4 * ss, 7.6 * ss
            teeth_h, tongue_frac = 0.0, 0.36
        else:  # U
            rx, ry_top, ry_bot = 4.8 * ss, 4.6 * ss, 5.4 * ss
            teeth_h, tongue_frac = 0.0, 0.30

        cav_mask = Image.new("L", (S, S), 0)
        cm = ImageDraw.Draw(cav_mask)
        if shape in ("O", "U"):
            cm.ellipse([cx - rx, cy - ry_top, cx + rx, cy + ry_bot], fill=255)
        else:
            poly = [
                (cx - rx, cy - ry_top),
                (cx, cy - ry_top - 1.0 * ss),
                (cx + rx, cy - ry_top),
                (cx + rx * 0.84, cy + ry_bot * 0.55),
                (cx + rx * 0.44, cy + ry_bot),
                (cx, cy + ry_bot + 0.8 * ss),
                (cx - rx * 0.44, cy + ry_bot),
                (cx - rx * 0.84, cy + ry_bot * 0.55),
            ]
            cm.polygon(poly, fill=255)

        interior = Image.new("RGBA", (S, S), cavity)
        di = ImageDraw.Draw(interior)
        di.rectangle([0, 0, S, cy + 1 * ss], fill=cavity_deep)
        if tongue_frac > 0:
            ty = cy + ry_bot * (1.0 - tongue_frac) - 1.5 * ss
            di.ellipse([cx - rx * 0.9, ty, cx + rx * 0.9, cy + ry_bot + 7 * ss], fill=tongue)
        if teeth_h > 0:
            di.rectangle([0, cy - ry_top - 3 * ss, S, cy - ry_top + teeth_h], fill=teeth)

        im.paste(interior, (0, 0), cav_mask)
        m_np = np.array(cav_mask)
        dil = cv2.dilate(m_np, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (int(lw * 2.0), int(lw * 2.0))))
        ring = np.clip(dil.astype(np.int16) - m_np.astype(np.int16), 0, 255).astype(np.uint8)
        im.paste(Image.new("RGBA", (S, S), lip), (0, 0), Image.fromarray(ring))

    small = im.resize((canvas_box, canvas_box), Image.Resampling.LANCZOS)
    full = Image.new("RGBA", (TARGET, TARGET), (0, 0, 0, 0))
    full.paste(small, (center_xy[0] - canvas_box // 2, center_xy[1] - canvas_box // 2), small)
    return full


def generate_cheek_blush(face_full: Image.Image) -> Image.Image:
    """Create delicate translucent cheekbone blush strokes matched to face bounds."""
    _, fb = crop_tight(face_full, pad=0)
    fx, fy, fw, fh = fb
    full = Image.new("RGBA", (TARGET, TARGET), (0, 0, 0, 0))
    # Subtle soft coral ellipses on left and right cheeks under eyes
    ov = Image.new("RGBA", (TARGET, TARGET), (0, 0, 0, 0))
    d = ImageDraw.Draw(ov)
    cy = fy + int(fh * 0.65)
    lx = fx + int(fw * 0.25)
    rx = fx + int(fw * 0.75)
    d.ellipse([lx - 13, cy - 6, lx + 13, cy + 6], fill=(255, 118, 138, 68))
    d.ellipse([rx - 13, cy - 6, rx + 13, cy + 6], fill=(255, 118, 138, 68))
    arr = np.array(ov).astype(np.float32)
    arr[:, :, 3] = cv2.GaussianBlur(arr[:, :, 3], (25, 25), 7.5)
    full = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
    return full


def main():
    manifest_v1 = json.load(open(V1_MANIFEST))
    by_id = {l["id"]: l for l in manifest_v1["layers"]}
    sk1 = manifest_v1["skeleton"]

    # Load all existing clean 1536 layers from backup_v1
    parts = {l["id"]: load_v1_full(by_id, l["id"]) for l in manifest_v1["layers"]}

    # 1. Separate Tie from ClothesTop + cleanly inpaint blouse beneath tie
    top_inpainted, tie_img, tie_pivot = extract_tie_and_inpaint_top(parts["clothes_top"], sk1["neck"])

    # 2. Split Legs into articulated UpperLeg -> Knee -> LowerLeg -> Ankle -> Foot
    leg_l_segs = split_leg_articulated(parts["leg_l"], "l")
    leg_r_segs = split_leg_articulated(parts["leg_r"], "r")

    # 3. Extract face metrics for delicate pastel mouth visemes & blush overlay
    face_full = parts["face_base"]
    _, fbox = crop_tight(face_full, pad=0)
    fa = np.array(face_full.crop((fbox[0], fbox[1], fbox[0] + fbox[2], fbox[1] + fbox[3])))
    skin_patch = fa[int(fbox[3] * 0.7):int(fbox[3] * 0.88), int(fbox[2] * 0.35):int(fbox[2] * 0.65), :3]
    skin_rgb = tuple(int(v) for v in np.median(skin_patch, axis=(0, 1)))

    smile_img = parts["mouth_smile"]
    sa = np.array(smile_img)
    dark_s = sa[(sa[:, :, 3] > 140) & (sa[:, :, 0] < 180)]
    stroke_rgb = tuple(int(v) for v in np.median(dark_s[:, :3], axis=0)) if len(dark_s) else (130, 82, 76)
    mouth_pt = tuple(sk1["mouth"])

    mouths = {
        "mouth_smile": smile_img,
        "mouth_neutral": generate_pastel_mouth_viseme("neutral", stroke_rgb, skin_rgb, mouth_pt),
        "mouth_A": generate_pastel_mouth_viseme("A", stroke_rgb, skin_rgb, mouth_pt),
        "mouth_E": generate_pastel_mouth_viseme("E", stroke_rgb, skin_rgb, mouth_pt),
        "mouth_I": generate_pastel_mouth_viseme("I", stroke_rgb, skin_rgb, mouth_pt),
        "mouth_O": generate_pastel_mouth_viseme("O", stroke_rgb, skin_rgb, mouth_pt),
        "mouth_U": generate_pastel_mouth_viseme("U", stroke_rgb, skin_rgb, mouth_pt),
        "mouth_MBP": generate_pastel_mouth_viseme("MBP", stroke_rgb, skin_rgb, mouth_pt),
        "mouth_FV": generate_pastel_mouth_viseme("FV", stroke_rgb, skin_rgb, mouth_pt),
    }

    blush_img = generate_cheek_blush(face_full)

    # Compute Spine / Chest / Pelvis skeleton anchors inside torso
    pelvis_pt = [sk1["root"][0], 586]
    spine_pt = [sk1["torso"][0], 492]
    chest_pt = [sk1["torso"][0], 392]
    neck_pt = sk1["neck"]
    head_pt = sk1["head"]

    # Ordered rig registry (back to front)
    rig_specs = [
        ("back_hair", parts["back_hair"], "hair", by_id["back_hair"]["pivotGlobal"], "head"),
        ("side_hair_l", parts["side_hair_l"], "hair", by_id["side_hair_l"]["pivotGlobal"], "head"),
        ("side_hair_r", parts["side_hair_r"], "hair", by_id["side_hair_r"]["pivotGlobal"], "head"),
        ("hand_l", parts["hand_l"], "arm_l", sk1["wrist_l"], "wrist_l"),
        ("hand_r", parts["hand_r"], "arm_r", sk1["wrist_r"], "wrist_r"),
        ("forearm_l", parts["forearm_l"], "arm_l", sk1["elbow_l"], "elbow_l"),
        ("forearm_r", parts["forearm_r"], "arm_r", sk1["elbow_r"], "elbow_r"),
        ("upper_arm_l", parts["upper_arm_l"], "arm_l", sk1["shoulder_l"], "shoulder_l"),
        ("upper_arm_r", parts["upper_arm_r"], "arm_r", sk1["shoulder_r"], "shoulder_r"),
        ("foot_l", leg_l_segs["foot"], "legs", leg_l_segs["ankle_pivot"], "ankle_l"),
        ("foot_r", leg_r_segs["foot"], "legs", leg_r_segs["ankle_pivot"], "ankle_r"),
        ("lower_leg_l", leg_l_segs["lower_leg"], "legs", leg_l_segs["knee_pivot"], "knee_l"),
        ("lower_leg_r", leg_r_segs["lower_leg"], "legs", leg_r_segs["knee_pivot"], "knee_r"),
        ("upper_leg_l", leg_l_segs["upper_leg"], "legs", leg_l_segs["hip_pivot"], "hip_l"),
        ("upper_leg_r", leg_r_segs["upper_leg"], "legs", leg_r_segs["hip_pivot"], "hip_r"),
        ("neck_torso", parts["neck_torso"], "torso", neck_pt, "chest"),
        ("clothes_skirt", parts["clothes_skirt"], "clothes", pelvis_pt, "pelvis"),
        ("clothes_top", top_inpainted, "clothes", chest_pt, "chest"),
        ("tie", tie_img, "clothes", tie_pivot, "chest"),
        ("ear_l", parts["ear_l"], "head", head_pt, "head"),
        ("ear_r", parts["ear_r"], "head", head_pt, "head"),
        ("face_base", face_full, "head", head_pt, "head"),
        ("cheek_blush", blush_img, "head", head_pt, "head"),
        ("eye_white_l", parts["eye_white_l"], "eyes", None, "head"),
        ("eye_white_r", parts["eye_white_r"], "eyes", None, "head"),
        ("pupil_l", parts["pupil_l"], "eyes", None, "head"),
        ("pupil_r", parts["pupil_r"], "eyes", None, "head"),
        ("eyelash_l", parts["eyelash_l"], "eyes", None, "head"),
        ("eyelash_r", parts["eyelash_r"], "eyes", None, "head"),
        ("eye_closed_l", parts["eye_closed_l"], "eyes", None, "head"),
        ("eye_closed_r", parts["eye_closed_r"], "eyes", None, "head"),
        ("eyebrow_l", parts["eyebrow_l"], "eyes", None, "head"),
        ("eyebrow_r", parts["eyebrow_r"], "eyes", None, "head"),
        ("nose", parts["nose"], "head", None, "head"),
        ("mouth_smile", mouths["mouth_smile"], "mouth", list(mouth_pt), "head"),
        ("mouth_neutral", mouths["mouth_neutral"], "mouth", list(mouth_pt), "head"),
        ("mouth_A", mouths["mouth_A"], "mouth", list(mouth_pt), "head"),
        ("mouth_E", mouths["mouth_E"], "mouth", list(mouth_pt), "head"),
        ("mouth_I", mouths["mouth_I"], "mouth", list(mouth_pt), "head"),
        ("mouth_O", mouths["mouth_O"], "mouth", list(mouth_pt), "head"),
        ("mouth_U", mouths["mouth_U"], "mouth", list(mouth_pt), "head"),
        ("mouth_MBP", mouths["mouth_MBP"], "mouth", list(mouth_pt), "head"),
        ("mouth_FV", mouths["mouth_FV"], "mouth", list(mouth_pt), "head"),
        ("front_hair", parts["front_hair"], "hair", by_id["front_hair"]["pivotGlobal"], "head"),
        ("hair_ribbon", parts["hair_ribbon"], "hair", by_id["hair_ribbon"]["pivotGlobal"], "head"),
    ]

    # Clean out stale leg_l/leg_r pngs in OUT_LAYERS? Replace cleanly
    for old in ["leg_l.png", "leg_r.png"]:
        p = os.path.join(OUT_LAYERS, old)
        if os.path.exists(p):
            os.remove(p)

    psd_out = PSDImage.new("RGBA", (TARGET, TARGET))
    psd_groups = {}
    manifest_layers = []

    default_visible = {
        "back_hair", "side_hair_l", "side_hair_r",
        "hand_l", "hand_r", "forearm_l", "forearm_r", "upper_arm_l", "upper_arm_r",
        "foot_l", "foot_r", "lower_leg_l", "lower_leg_r", "upper_leg_l", "upper_leg_r",
        "neck_torso", "clothes_skirt", "clothes_top", "tie",
        "ear_l", "ear_r", "face_base",
        "eye_white_l", "eye_white_r", "pupil_l", "pupil_r", "eyelash_l", "eyelash_r",
        "eyebrow_l", "eyebrow_r", "nose", "mouth_smile", "front_hair", "hair_ribbon",
    }

    reconstructed = Image.new("RGBA", (TARGET, TARGET), (0, 0, 0, 0))

    for z_idx, (part_id, full_img, group_name, pivot_pt, parent_bone) in enumerate(rig_specs):
        tight, bbox = crop_tight(full_img, pad=2)
        x, y, w, h = bbox
        rel = f"layers/{part_id}.png"
        tight.save(os.path.join(OUT_LAYERS, f"{part_id}.png"))

        px, py = (int(pivot_pt[0]), int(pivot_pt[1])) if pivot_pt else (x + w // 2, y + h // 2)
        vis = part_id in default_visible
        if vis:
            placed = Image.new("RGBA", (TARGET, TARGET), (0, 0, 0, 0))
            placed.paste(tight, (x, y), tight)
            reconstructed = Image.alpha_composite(reconstructed, placed)

        if group_name not in psd_groups:
            psd_groups[group_name] = psd_out.create_group(name=group_name)
        pl = PixelLayer.frompil(tight, parent=psd_groups[group_name], name=part_id, top=y, left=x)
        pl.visible = vis

        manifest_layers.append({
            "id": part_id,
            "file": rel,
            "group": group_name,
            "zIndex": z_idx,
            "parentBone": parent_bone,
            "visibleByDefault": vis,
            "x": x,
            "y": y,
            "width": w,
            "height": h,
            "pivotGlobal": [px, py],
            "pivotLocal": [px - x, py - y],
        })

    psd_out.save(os.path.join(OUT_BASE, "myraa_rig_layers.psd"))

    manifest = {
        "version": "2.0.0",
        "canvas": {"width": TARGET, "height": TARGET},
        "source": "avatar_pipeline/source/character.png + See-Through PSD + v2 Articulation",
        "skeleton": {
            "root": [pelvis_pt[0], leg_l_segs["toe_point"][1]],
            "pelvis": pelvis_pt,
            "spine": spine_pt,
            "chest": chest_pt,
            "neck": neck_pt,
            "head": head_pt,
            "tie": tie_pivot,
            "shoulder_l": sk1["shoulder_l"],
            "elbow_l": sk1["elbow_l"],
            "wrist_l": sk1["wrist_l"],
            "shoulder_r": sk1["shoulder_r"],
            "elbow_r": sk1["elbow_r"],
            "wrist_r": sk1["wrist_r"],
            "hip_l": leg_l_segs["hip_pivot"],
            "knee_l": leg_l_segs["knee_pivot"],
            "ankle_l": leg_l_segs["ankle_pivot"],
            "foot_tip_l": leg_l_segs["toe_point"],
            "hip_r": leg_r_segs["hip_pivot"],
            "knee_r": leg_r_segs["knee_pivot"],
            "ankle_r": leg_r_segs["ankle_pivot"],
            "foot_tip_r": leg_r_segs["toe_point"],
            "mouth": list(mouth_pt),
        },
        "jointLimitsDeg": {
            "spine": [-14, 14],
            "chest": [-16, 16],
            "neck": [-18, 18],
            "head": [-24, 24],
            "shoulder_l": [-145, 32],
            "elbow_l": [-115, 25],
            "wrist_l": [-42, 42],
            "shoulder_r": [-32, 145],
            "elbow_r": [-25, 115],
            "wrist_r": [-42, 42],
            "hip_l": [-48, 35],
            "knee_l": [-10, 82],
            "ankle_l": [-28, 32],
            "hip_r": [-35, 48],
            "knee_r": [-82, 10],
            "ankle_r": [-32, 28],
        },
        "fingersDetected": manifest_v1.get("fingersDetected", {}),
        "layers": manifest_layers,
    }

    with open(os.path.join(OUT_BASE, "rig_manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)

    # QA Visual Checks: Bent Knee + Ankle + Tie Inpaint + All 9 Visemes!
    run_v2_qa(manifest, reconstructed, by_id)


def run_v2_qa(manifest: dict, reconstructed: Image.Image, _by_id: dict):
    layers = manifest["layers"]
    by_id = {l["id"]: l for l in layers}

    # 1. Original v1 source reconstruction comparison
    orig_src = Image.open(os.path.join(ROOT, "source", "character.png")).convert("RGBA")
    side = max(orig_src.width, orig_src.height)
    sq = Image.new("RGBA", (side, side), (255, 255, 255, 255))
    sq.paste(orig_src, ((side - orig_src.width) // 2, (side - orig_src.height) // 2), orig_src)
    recon_w = Image.new("RGBA", (TARGET, TARGET), (255, 255, 255, 255))
    recon_w = Image.alpha_composite(recon_w, reconstructed)
    diff = np.abs(np.array(sq.convert("RGB"), dtype=np.float32) - np.array(recon_w.convert("RGB"), dtype=np.float32))
    mae = float(diff.mean())
    print(f"[QA v2] Total layers={len(layers)}, MAE vs source={mae:.2f}")

    # 2. All 9 Visemes + Blush Grid
    def render_face(mid: str, blush: bool = False):
        c = Image.new("RGBA", (TARGET, TARGET), (20, 24, 38, 255))
        ids = ["back_hair", "neck_torso", "clothes_top", "tie", "ear_l", "ear_r", "face_base"]
        if blush:
            ids.append("cheek_blush")
        ids += ["eye_white_l", "eye_white_r", "pupil_l", "pupil_r", "eyelash_l", "eyelash_r",
                "eyebrow_l", "eyebrow_r", "nose", mid, "front_hair", "hair_ribbon"]
        for lid in ids:
            m = by_id[lid]
            im = Image.open(os.path.join(OUT_BASE, m["file"])).convert("RGBA")
            c.paste(im, (m["x"], m["y"]), im)
        return c.crop((610, 30, 926, 330)).resize((220, 208), Image.Resampling.LANCZOS)

    vlist = [
        ("Smile", "mouth_smile", True),
        ("Neutral", "mouth_neutral", False),
        ("MBP", "mouth_MBP", False),
        ("FV", "mouth_FV", False),
        ("A", "mouth_A", False),
        ("E", "mouth_E", False),
        ("I", "mouth_I", False),
        ("O", "mouth_O", False),
        ("U", "mouth_U", False),
    ]
    vgrid = Image.new("RGBA", (5 * 226, 2 * 234), (12, 14, 24, 255))
    dv = ImageDraw.Draw(vgrid)
    for idx, (lbl, mid, bl) in enumerate(vlist):
        r, col = divmod(idx, 5)
        vgrid.paste(render_face(mid, bl), (col * 226 + 3, r * 234 + 22))
        dv.text((col * 226 + 8, r * 234 + 4), lbl, fill=(220, 245, 255))
    vgrid.save(os.path.join(OUT_QA, "qa_v2_visemes_and_tie.png"))

    # 3. Leg Knee & Ankle Joint Articulation Check (test +32 deg knee bend + -18 deg ankle flex + tie swing!)
    lcheck = Image.new("RGBA", (880, 760), (20, 24, 38, 255))
    dl = ImageDraw.Draw(lcheck)

    def place_rot(lid, deg, center_pt):
        m = by_id[lid]
        im = Image.open(os.path.join(OUT_BASE, m["file"])).convert("RGBA")
        full = Image.new("RGBA", (TARGET, TARGET), (0, 0, 0, 0))
        full.paste(im, (m["x"], m["y"]), im)
        return full.rotate(deg, resample=Image.Resampling.BICUBIC, center=tuple(center_pt))

    for i, (side, ang_k, ang_a) in enumerate([("r", -32, 18), ("l", 32, -18)]):
        # Bend foot around ankle, composite onto calf, bend calf+foot around knee, composite under thigh!
        foot = place_rot(f"foot_{side}", ang_a, by_id[f"foot_{side}"]["pivotGlobal"])
        calf = Image.new("RGBA", (TARGET, TARGET), (0, 0, 0, 0))
        cm = by_id[f"lower_leg_{side}"]
        calf.paste(Image.open(os.path.join(OUT_BASE, cm["file"])).convert("RGBA"), (cm["x"], cm["y"]), Image.open(os.path.join(OUT_BASE, cm["file"])).convert("RGBA"))
        cf = Image.alpha_composite(foot, calf).rotate(ang_k, resample=Image.Resampling.BICUBIC, center=tuple(cm["pivotGlobal"]))
        thigh = Image.new("RGBA", (TARGET, TARGET), (0, 0, 0, 0))
        tm = by_id[f"upper_leg_{side}"]
        thigh.paste(Image.open(os.path.join(OUT_BASE, tm["file"])).convert("RGBA"), (tm["x"], tm["y"]), Image.open(os.path.join(OUT_BASE, tm["file"])).convert("RGBA"))
        # Render upper thigh smoothly OVER lower leg plug so bent knee shows clean thigh silhouette!
        comb = Image.alpha_composite(cf, thigh)
        crop = comb.crop((540, 710, 990, 1536)).resize((410, 700), Image.Resampling.LANCZOS)
        lcheck.paste(crop, (i * 440 + 15, 42), crop)
        dl.text((i * 440 + 20, 12), f"Leg {side.upper()} Joint Bend (Knee {ang_k}deg, Ankle {ang_a}deg)", fill=(220, 245, 255))

    lcheck.save(os.path.join(OUT_QA, "qa_v2_leg_joints.png"))

    # 4. Inpainted clothes_top (without tie) + tie sprite check
    tcheck = Image.new("RGBA", (540, 440), (20, 24, 38, 255))
    dt = ImageDraw.Draw(tcheck)
    ct = Image.open(os.path.join(OUT_BASE, by_id["clothes_top"]["file"])).convert("RGBA")
    ti = Image.open(os.path.join(OUT_BASE, by_id["tie"]["file"])).convert("RGBA")
    tcheck.paste(ct, (20, 28), ct)
    tcheck.paste(ti.resize((ti.width * 2, ti.height * 2), Image.Resampling.NEAREST), (320, 40), ti.resize((ti.width * 2, ti.height * 2), Image.Resampling.NEAREST))
    dt.text((20, 8), "clothes_top (Tie Removed & Inpainted)", fill=(220, 245, 255))
    dt.text((310, 8), "tie.png (2x Zoom)", fill=(220, 245, 255))
    tcheck.save(os.path.join(OUT_QA, "qa_v2_tie_split.png"))
    print("Saved v2 QA sheets in", OUT_QA)


if __name__ == "__main__":
    main()
