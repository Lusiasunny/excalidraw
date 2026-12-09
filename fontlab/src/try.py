"""设计实验：并排渲染几个字形方案（只出 preview/try.png，不碰 dist）。
uv run --python 3.12 --with fonttools --with skia-pathops --with skia-python python src/try.py
"""
import os
import sys

import skia

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import build as B  # noqa: E402


class SkPen:
    def __init__(self):
        self.path = skia.Path()

    def moveTo(self, p):
        self.path.moveTo(*p)

    def lineTo(self, p):
        self.path.lineTo(*p)

    def curveTo(self, *pts):
        self.path.cubicTo(*pts[0], *pts[1], *pts[2])

    def qCurveTo(self, *pts):
        from fontTools.pens.basePen import decomposeQuadraticSegment
        for a, b in decomposeQuadraticSegment(pts):
            self.path.quadTo(*a, *b)

    def closePath(self):
        self.path.close()

    def endPath(self):
        pass


def render(rows, out, scale=0.22):
    cell = 1000 * scale
    cols = max(len(r) for r in rows)
    w, h = int(cols * cell * 0.85 + 40), int(len(rows) * 1150 * scale)
    surf = skia.Surface(w, h)
    cv = surf.getCanvas()
    cv.clear(skia.ColorWHITE)
    guide = skia.Paint(Color=skia.Color(200, 220, 255), StrokeWidth=1)
    font = skia.Font(None, 14)
    for r, row in enumerate(rows):
        base = r * 1150 * scale + 860 * scale
        for yy in (0, 250, 350, 500, 700):
            cv.drawLine(0, base - yy * scale, w, base - yy * scale, guide)
        for c, (label, items) in enumerate(row):
            x = 20 + c * cell * 0.85
            pen = SkPen()
            B.outline(items).draw(pen)
            cv.save()
            cv.translate(x + 40 * scale, base)
            cv.scale(scale, -scale)
            cv.drawPath(pen.path, skia.Paint(Color=skia.ColorBLACK, AntiAlias=True))
            cv.restore()
            cv.drawString(label, x, base + 190 * scale, font, skia.Paint(Color=skia.Color(180, 0, 0)))
    surf.makeImageSnapshot().save(out, skia.kPNG)


def S(t_rx, b_rx, a_top, a_bot, theta, phi, h0, h1, cx=245):
    yt = 350 + (B.RC - 350) / 2
    yb = 350 - (350 - B.RB) / 2
    return B.s_shape((cx, yt, t_rx, (B.RC - 350) / 2), (cx + 5, yb, b_rx, (350 - B.RB) / 2),
                     a_top, a_bot, theta, phi, h0, h1)


def s(t_rx, b_rx, a_top, a_bot, theta, phi, h0, h1, cx=200):
    yt = 250 + (B.RX - 250) / 2
    yb = 250 - (250 - B.RB) / 2
    return B.s_shape((cx, yt, t_rx, (B.RX - 250) / 2), (cx + 5, yb, b_rx, (250 - B.RB) / 2),
                     a_top, a_bot, theta, phi, h0, h1)


def comma_rows():
    D, L, St = B.Dot, B.line, B.Stroke
    ctx = B.g_n()
    return [[("n", ctx),
             ("old", [D(0, 52), L((22, 40), (-34, -118))]),
             ("v1", [D(0, 52), L((6, 34), (-42, -122))]),
             ("v2", [D(0, 52), St(16, 40).C(16, -20, -8, -76, -44, -120)]),
             ("v3", [D(0, 52), L((0, 52), (-40, -126))]),
             ("v4", [D(0, 52), St(12, 50).C(12, -10, -10, -70, -46, -118)]),
             ("n", ctx)]]


def amp(bowl, loop, arm, end, neck=130, arm_line=None):
    """& 方案：臂 → 碗（顺时针）→ 颈（上到小圈右下）→ 小圈（逆时针）→ 斜腿到右下。"""
    import math
    bcx, bcy, brx, bry = bowl
    tcx, tcy, trx, try_ = loop
    if arm == "tan":   # 臂是沿碗切线的直线：碗上 arm_line[1]° 处切出，长 arm_line[0]
        ln, ang = arm_line
        p = B.epoint(bcx, bcy, brx, bry, ang)
        t = math.radians(ang)
        d = (-brx * math.sin(t), bry * math.cos(t))
        n = math.hypot(*d)
        s = B.Stroke(p[0] + ln * d[0] / n, p[1] + ln * d[1] / n).L(*p).arc(bcx, bcy, brx, bry, ang, -180)
    elif arm == "corner":   # 直线臂，拐角落在碗最右点
        s = B.Stroke(*arm_line).L(bcx + brx, bcy).arc(bcx, bcy, brx, bry, 0, -180)
    elif arm_line:   # 臂是一段曲线，从 arm_line 起，竖直落到碗最右点
        s = B.Stroke(*arm_line).C(arm_line[0] - 40, arm_line[1] - 30, bcx + brx, bcy + 70, bcx + brx, bcy)
        s.arc(bcx, bcy, brx, bry, 0, -180)
    else:
        s = B.Stroke().arc(bcx, bcy, brx, bry, arm, -180)
    x0, y0 = s.cur
    a_in = -40
    t = math.radians(a_in)
    d = (-trx * math.sin(t), try_ * math.cos(t))
    n = math.hypot(*d)
    x3, y3 = B.epoint(tcx, tcy, trx, try_, a_in)
    s.C(x0, y0 + neck, x3 - 110 * d[0] / n, y3 - 110 * d[1] / n, x3, y3)
    a_out = B.arc_tangent_to(tcx, tcy, trx, try_, 150, 270, end)
    s.arc(tcx, tcy, trx, try_, a_in, a_out).L(*end)
    return [s]


def amp_rows():
    L = (215, 540, 125, B.YC - 540)
    return [[("cur", amp((225, 205, 215, 205 - B.RB), L, 22, (488, B.YB))),
             ("B", amp((200, 200, 185, 200 - B.RB), L, 30, (490, B.YB))),
             ("C", amp((195, 200, 180, 200 - B.RB), (205, 540, 118, B.YC - 540), 40, (500, B.YB))),
             ("D", amp((180, 200, 168, 200 - B.RB), (200, 540, 118, B.YC - 540), 0, (470, B.YB),
                       arm_line=(470, 330))),
             ("F1", amp((185, 200, 172, 200 - B.RB), (200, 540, 118, B.YC - 540), "tan", (470, B.YB),
                        arm_line=(170, -25))),
             ("F2", amp((185, 200, 172, 200 - B.RB), (200, 540, 118, B.YC - 540), "tan", (480, B.YB),
                        arm_line=(150, -10))),
             ("G1", amp((180, 200, 168, 200 - B.RB), (200, 540, 118, B.YC - 540), "corner", (470, B.YB),
                        arm_line=(455, 320))),
             ("G2", amp((180, 200, 168, 200 - B.RB), (200, 540, 118, B.YC - 540), "corner", (480, B.YB),
                        arm_line=(480, 290)))]]


if __name__ == "__main__":
    if "amp" in sys.argv:
        render(amp_rows(), os.path.join(ROOT, "preview", "try.png"), scale=0.3)
        sys.exit()
    if "comma" in sys.argv:
        render(comma_rows(), os.path.join(ROOT, "preview", "try.png"), scale=0.35)
        sys.exit()
    rows = [
        [("old", S(212, 232, 30, -152, 180, 0, 112, 112)),
         ("A", S(200, 220, 32, -150, 200, 20, 120, 120)),
         ("B", S(195, 215, 32, -150, 210, 30, 110, 110)),
         ("C", S(195, 215, 34, -148, 215, 35, 90, 90)),
         ("D", S(190, 210, 34, -148, 205, 25, 140, 140)),
         ("E", S(200, 218, 30, -150, 220, 40, 70, 70))],
        [("old", s(168, 186, 30, -152, 180, 0, 78, 78)),
         ("A", s(160, 178, 32, -150, 200, 20, 80, 80)),
         ("B", s(158, 175, 32, -150, 210, 30, 72, 72)),
         ("C", s(158, 175, 34, -148, 215, 35, 60, 60)),
         ("D", s(155, 172, 34, -148, 205, 25, 95, 95)),
         ("E", s(160, 176, 30, -150, 220, 40, 45, 45))],
    ]
    render(rows, os.path.join(ROOT, "preview", "try.png"))
    print("preview/try.png")
