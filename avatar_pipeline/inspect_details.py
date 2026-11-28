import os
import numpy as np
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.abspath(__file__))
EXT = os.path.join(ROOT, "see_through_raw", "extracted")
ORIG = os.path.join(ROOT, "source", "character.png")


def pad_to_1024_square(path):
    src = Image.open(path).convert("RGBA")
    side = max(src.width, src.height)
    sq = Image.new("RGBA", (side, side), (255, 255, 255, 255))
    sq.paste(src, ((side - src.width) // 2, (side - src.height) // 2), src)
    return sq.resize((1024, 1024), Image.Resampling.LANCZOS)


def main():
    orig_sq = pad_to_1024_square(ORIG)
    panel = Image.new("RGBA", (1200, 600), (24, 28, 42, 255))

    # 1. Original face vs See-Through inpainted face vs composited face
    orig_face = orig_sq.crop((455, 80, 570, 170)).resize((280, 220), Image.Resampling.NEAREST)
    face_img = Image.open(os.path.join(EXT, "12_face.png")).resize((280, 280), Image.Resampling.NEAREST)
    nose_img = Image.open(os.path.join(EXT, "13_nose.png")).resize((120, 180), Image.Resampling.NEAREST)
    mouth_img = Image.open(os.path.join(EXT, "14_mouth.png")).resize((180, 150), Image.Resampling.NEAREST)
    back_hair = Image.open(os.path.join(EXT, "00_back hair.png")).resize((280, 360), Image.Resampling.LANCZOS)
    front_hair = Image.open(os.path.join(EXT, "21_front hair.png")).resize((260, 260), Image.Resampling.LANCZOS)
    hand_l = Image.open(os.path.join(EXT, "01_handwear-l.png")).crop((70, 240, 160, 349)).resize((260, 310), Image.Resampling.NEAREST)
    shoes_orig = orig_sq.crop((440, 910, 585, 1020)).resize((260, 200), Image.Resampling.NEAREST)
    shoes_raw = Image.open(os.path.join(EXT, "03_legwear.png")).crop((20, 410, 165, 522)).resize((260, 200), Image.Resampling.NEAREST)

    panel.paste(orig_face, (10, 20), orig_face)
    panel.paste(face_img, (300, 20), face_img)
    panel.paste(nose_img, (595, 20), nose_img)
    panel.paste(mouth_img, (725, 20), mouth_img)
    panel.paste(hand_l, (920, 20), hand_l)

    panel.paste(back_hair, (10, 230), back_hair)
    panel.paste(front_hair, (300, 310), front_hair)
    panel.paste(shoes_orig, (590, 230), shoes_orig)
    panel.paste(shoes_raw, (880, 360), shoes_raw)

    d = ImageDraw.Draw(panel)
    d.text((10, 4), "Orig Face Crop", fill=(220, 240, 255))
    d.text((300, 4), "Inpainted Face", fill=(220, 240, 255))
    d.text((595, 4), "Nose Patch", fill=(220, 240, 255))
    d.text((725, 4), "Mouth Patch", fill=(220, 240, 255))
    d.text((920, 4), "Left Hand + Cuff", fill=(220, 240, 255))
    d.text((590, 212), "Orig Shoes (Crisp)", fill=(220, 240, 255))
    d.text((880, 342), "Raw Legwear Shoes (Dark)", fill=(255, 180, 180))

    out = os.path.join(ROOT, "see_through_raw", "zoom_inspection.png")
    panel.save(out)
    print("Saved", out)

    # Also measure background color / skin palette on face and mouth
    f_arr = np.array(Image.open(os.path.join(EXT, "12_face.png")))
    m_arr = np.array(Image.open(os.path.join(EXT, "14_mouth.png")))
    # Skin around lower-center face
    skin_patch = f_arr[85:105, 42:62, :3]
    print("Mean face skin RGB around mouth:", skin_patch.mean(axis=(0, 1)).round(1).tolist())
    # Mouth darkest outline pixels
    dark_m = m_arr[(m_arr[:, :, 3] > 200) & (m_arr[:, :, 0] < 160)]
    if len(dark_m):
        print("Mean mouth stroke RGB:", dark_m[:, :3].mean(axis=0).round(1).tolist())
    # Check cuff Y in handwear-l
    arm_l = np.array(Image.open(os.path.join(EXT, "01_handwear-l.png")))
    dark_cuff = np.where((arm_l[:, :, 3] > 180) & (arm_l[:, :, 0] < 55) & (arm_l[:, :, 1] < 60) & (arm_l[:, :, 2] < 85))
    if len(dark_cuff[0]):
        print("Left arm cuff Y range:", int(dark_cuff[0].min()), int(dark_cuff[0].max()))
        # Print X span at mid-cuff
        yc = int(np.median(dark_cuff[0]))
        xs = np.where(arm_l[yc, :, 3] > 180)[0]
        print("Left cuff mid Y:", yc, "X range:", int(xs.min()), int(xs.max()))


if __name__ == "__main__":
    main()
