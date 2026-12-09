"""自检 1、2、4（3 是 Chromium 截图，见 preview/shot.mjs）。另出一张字形总览图 preview/grid.png。

uv run --python 3.12 --with fonttools --with brotli --with skia-python --with numpy python src/check.py [版本]
"""
import json
import os
import sys

import numpy as np
import skia
from fontTools.pens.basePen import BasePen
from fontTools.ttLib import TTFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FAMILY = "Pebble"
VERSION = sys.argv[1] if len(sys.argv) > 1 else "0.1"
CHARS = ([chr(c) for c in range(ord("A"), ord("Z") + 1)] + [chr(c) for c in range(ord("a"), ord("z") + 1)]
         + [chr(c) for c in range(ord("0"), ord("9") + 1)] + list(" .,!?-")
         + (list(":;'\"()/&@#_+=") if VERSION != "0.1" else []))


class SkPen(BasePen):
    def __init__(self, gs):
        super().__init__(gs)
        self.path = skia.Path()

    def _moveTo(self, p):
        self.path.moveTo(*p)

    def _lineTo(self, p):
        self.path.lineTo(*p)

    def _qCurveToOne(self, p1, p2):
        self.path.quadTo(*p1, *p2)

    def _curveToOne(self, p1, p2, p3):
        self.path.cubicTo(*p1, *p2, *p3)

    def _closePath(self):
        self.path.close()


def raster(path, fill, scale, w, h, x0, y0, aa):
    surf = skia.Surface(w, h)
    c = surf.getCanvas()
    c.clear(skia.ColorWHITE)
    c.translate(-x0 * scale, (y0) * scale)
    c.scale(scale, -scale)
    p = skia.Path(path)
    p.setFillType(fill)
    c.drawPath(p, skia.Paint(Color=skia.ColorBLACK, AntiAlias=aa))
    return np.array(surf.makeImageSnapshot())  # H×W×4


def main():
    woff2 = os.path.join(ROOT, "dist", f"{FAMILY}-{VERSION}.woff2")
    ttf = os.path.join(ROOT, "dist", f"{FAMILY}-{VERSION}.ttf")
    ok = True

    # ── 4. woff2 能重新打开、大小 ──
    f = TTFont(woff2)
    size = os.path.getsize(woff2)
    print(f"[4] woff2 flavor={f.flavor} glyphs={len(f.getGlyphOrder())} size={size} bytes "
          f"ttf={os.path.getsize(ttf)} bytes")
    ok4 = f.flavor == "woff2" and size < 1_000_000
    print("    family:", f["name"].getDebugName(1), "| nameID5:", f["name"].getDebugName(5),
          "| head.fontRevision:", round(f["head"].fontRevision, 4))
    print("[4]", "PASS" if ok4 else "FAIL")
    ok &= ok4

    # ── 1. cmap / 轮廓 / 字宽 ──
    cmap = f.getBestCmap()
    gs = f.getGlyphSet()
    glyf = f["glyf"]
    hmtx = f["hmtx"]
    missing = [c for c in CHARS if ord(c) not in cmap]
    empty, badw, widths = [], [], {}
    for c in CHARS:
        if ord(c) not in cmap:
            continue
        name = cmap[ord(c)]
        g = glyf[name]
        adv = hmtx[name][0]
        widths[c] = adv
        if c != " " and g.numberOfContours <= 0:
            empty.append(c)
        lo, hi = (150, 400) if c == " " else (150, 1000)
        if not lo <= adv <= hi:
            badw.append((c, adv))
        if c != " ":
            g.recalcBounds(glyf)
            if g.xMin < -40 or g.xMax > adv + 40:
                badw.append((c, f"bbox {g.xMin}..{g.xMax} vs adv {adv}"))
    # 轮廓方向：TrueType 外轮廓顺时针 → AreaPen 面积为负
    from fontTools.pens.areaPen import AreaPen
    ccw = []
    for c in CHARS:
        if c == " " or ord(c) not in cmap:
            continue
        ap = AreaPen(gs)
        gs[cmap[ord(c)]].draw(ap)
        if ap.value >= 0:
            ccw.append(c)
    print(f"[1] missing={missing} empty={empty} badwidth={badw} not-clockwise={ccw}")
    print("    widths:", " ".join(f"{c}={w}" for c, w in widths.items()))
    with open(os.path.join(ROOT, "preview", "advances.json"), "w") as fh:
        json.dump({c: w * 1000 / f["head"].unitsPerEm for c, w in widths.items()}, fh)
    ok1 = not missing and not empty and not badw and not ccw
    print("[1]", "PASS" if ok1 else "FAIL")
    ok &= ok1

    # ── 2. nonzero vs evenodd 逐像素 ──
    total_px, total_diff, worst = 0, 0, []
    for scale, aa in ((0.25, False), (1.0, False), (1.0, True)):
        sdiff = 0
        for c in CHARS:
            if c == " ":
                continue
            name = cmap[ord(c)]
            pen = SkPen(gs)
            gs[name].draw(pen)
            w = int(1200 * scale)
            h = int(1100 * scale)
            a = raster(pen.path, skia.PathFillType.kWinding, scale, w, h, -100, 850, aa)
            b = raster(pen.path, skia.PathFillType.kEvenOdd, scale, w, h, -100, 850, aa)
            d = int(np.any(a != b, axis=2).sum())
            ink = int((a[..., 0] < 128).sum())
            if ink == 0:
                print("    no ink:", c)
                ok = False
            total_px += w * h
            sdiff += d
            if d:
                worst.append((c, scale, aa, d))
        total_diff += sdiff
        print(f"    scale={scale} aa={aa}: diff={sdiff} px")
    print(f"[2] nonzero vs evenodd: {total_diff} px differ of {total_px} compared; worst={worst[:10]}")
    ok2 = total_diff == 0
    print("[2]", "PASS" if ok2 else "FAIL")
    ok &= ok2

    # ── 总览图（nonzero，带度量线）──
    S = 0.16
    cell_w, cell_h = int(1000 * S), int(1150 * S)
    cols = 13
    rows = (len(CHARS) + cols - 1) // cols
    surf = skia.Surface(cols * cell_w, rows * cell_h)
    cv = surf.getCanvas()
    cv.clear(skia.ColorWHITE)
    line_paint = skia.Paint(Color=skia.Color(200, 220, 255), StrokeWidth=1)
    adv_paint = skia.Paint(Color=skia.Color(255, 190, 190), StrokeWidth=1)
    for i, c in enumerate(CHARS):
        cx, cy = (i % cols) * cell_w, (i // cols) * cell_h
        base = cy + int(880 * S)
        for yy in (0, 500, 700, 750, -210):
            cv.drawLine(cx, base - yy * S, cx + cell_w, base - yy * S, line_paint)
        name = cmap[ord(c)]
        adv = hmtx[name][0]
        ox = cx + (cell_w - adv * S) / 2
        cv.drawLine(ox, cy, ox, cy + cell_h, adv_paint)
        cv.drawLine(ox + adv * S, cy, ox + adv * S, cy + cell_h, adv_paint)
        pen = SkPen(gs)
        gs[name].draw(pen)
        cv.save()
        cv.translate(ox, base)
        cv.scale(S, -S)
        cv.drawPath(pen.path, skia.Paint(Color=skia.ColorBLACK, AntiAlias=True))
        cv.restore()
    os.makedirs(os.path.join(ROOT, "preview"), exist_ok=True)
    surf.makeImageSnapshot().save(os.path.join(ROOT, "preview", "grid.png"), skia.kPNG)
    print("grid -> preview/grid.png")
    print("ALL(1,2,4):", "PASS" if ok else "FAIL")


if __name__ == "__main__":
    main()
