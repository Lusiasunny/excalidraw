"""Pebble —— 原创单线圆头无衬线字体（字体 agent 生成）。

一条命令从头生成（在 ~/fontlab 下）：
  uv run --python 3.12 --with fonttools --with brotli --with skia-pathops python build.py

做法：每个字写成骨架笔画（中心线：直线、椭圆弧、三次贝塞尔），
用 skia-pathops 的 Path.stroke 按笔宽扩成轮廓（圆头圆角），
再把一个字的所有笔画 union 成互不交叠、方向一致（外轮廓顺时针）的轮廓；
三次曲线用 fontTools 的 Cu2QuPen 转成二次，写进 TrueType glyf 表。
不读取、不描摹任何现有字体文件。

发出去的文件永不覆盖：progress.jsonl 里这个版本已经 ready，就拒绝再写 dist/。
"""
import json
import math
import os
import sys
from datetime import datetime, timezone

import pathops
from pathops import LineCap, LineJoin, Path
from fontTools.fontBuilder import FontBuilder
from fontTools.misc.timeTools import timestampSinceEpoch
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.ttGlyphPen import TTGlyphPen

# ───────────────────────── 字体名与度量 ─────────────────────────
FAMILY = "Pebble"
STYLE = "Regular"
VERSION = "0.2"
UPM = 1000
CAP = 700          # 大写高
XH = 500           # x 高
ASC = 750          # 上伸（b d f h k l 的顶）
DESC = -210        # 下伸（g j p q y 的底）
STROKE = 88        # 笔宽
OVERSHOOT = 10     # 圆形字上下的超出量
DOT_R = 52         # i j ! ? . , 的圆点半径
TRACK = 0          # 整体字距（加到每个字两侧）
SPACE = 250        # 空格宽
# 侧距（从轮廓边界算起）：直边 / 圆边 / 斜边
UC_S, UC_R = 84, 62
LC_S, LC_R = 68, 52
DIAG = 22
# l、t 底部右弯尾巴：从 TAIL_Y 处离开竖笔，向右弯到基线，水平走 TAIL_X
TAIL_Y, TAIL_X = 230, 165
# 时间戳固定（取自 date -u），保证每次构建逐字节一致：created = 0.1 开工，modified = 本版开工
CREATED_UTC = "2026-12-09T07:06:32Z"
MODIFIED_UTC = "2026-12-09T08:23:44Z"

ROOT = os.path.dirname(os.path.abspath(__file__))
DIST = os.path.join(ROOT, "dist")

# 骨架（中心线）上的参考高度
HW = STROKE / 2
YB = HW                    # 基线
YC = CAP - HW              # 大写顶
YX = XH - HW               # x 高
YA = ASC - HW              # 上伸
YD = DESC + HW             # 下伸
RB = YB - OVERSHOOT        # 圆形的底
RC = YC + OVERSHOOT        # 圆形大写的顶
RX = YX + OVERSHOOT        # 圆形小写的顶
K = 0.5523                 # 四分之一椭圆的控制柄比例


# ───────────────────────── 骨架工具 ─────────────────────────
def epoint(cx, cy, rx, ry, a):
    t = math.radians(a)
    return (cx + rx * math.cos(t), cy + ry * math.sin(t))


def arc_cubics(cx, cy, rx, ry, a0, a1):
    """椭圆弧 a0→a1（度，逆时针为正）拆成不超过 90° 的三次贝塞尔。"""
    n = max(1, math.ceil(abs(a1 - a0) / 90 - 1e-9))
    out = []
    for i in range(n):
        t1 = math.radians(a0 + (a1 - a0) * i / n)
        t2 = math.radians(a0 + (a1 - a0) * (i + 1) / n)
        k = 4 / 3 * math.tan((t2 - t1) / 4)
        p0 = (cx + rx * math.cos(t1), cy + ry * math.sin(t1))
        p3 = (cx + rx * math.cos(t2), cy + ry * math.sin(t2))
        p1 = (p0[0] - k * rx * math.sin(t1), p0[1] + k * ry * math.cos(t1))
        p2 = (p3[0] + k * rx * math.sin(t2), p3[1] - k * ry * math.cos(t2))
        out.append((p1, p2, p3))
    return out


def arc_tangent_to(cx, cy, rx, ry, a0, a1, target):
    """从 a0 走向 a1 的弧上，找切线正好穿过 target 的角度（二分）。"""
    sgn = 1 if a1 > a0 else -1

    def f(a):
        t = math.radians(a)
        px, py = cx + rx * math.cos(t), cy + ry * math.sin(t)
        tx, ty = -sgn * rx * math.sin(t), sgn * ry * math.cos(t)
        dx, dy = target[0] - px, target[1] - py
        return tx * dy - ty * dx

    steps = 400
    prev_a, prev_f = a0, f(a0)
    for i in range(1, steps + 1):
        a = a0 + (a1 - a0) * i / steps
        fa = f(a)
        if (fa > 0) != (prev_f > 0):
            lo, hi = prev_a, a
            for _ in range(60):
                mid = (lo + hi) / 2
                if (f(mid) > 0) == (f(lo) > 0):
                    lo = mid
                else:
                    hi = mid
            return (lo + hi) / 2
        prev_a, prev_f = a, fa
    raise ValueError("no tangent")


class Stroke:
    """一条骨架笔画（中心线），按 STROKE 扩成圆头圆角的轮廓。"""

    def __init__(self, x=None, y=None):
        self.segs = []
        self.closed = False
        if x is not None:
            self.segs.append(("M", (x, y)))

    @property
    def cur(self):
        return self.segs[-1][-1]

    def L(self, x, y):
        self.segs.append(("L", (x, y)))
        return self

    def C(self, x1, y1, x2, y2, x, y):
        self.segs.append(("C", (x1, y1), (x2, y2), (x, y)))
        return self

    def q(self, x, y, first):
        """四分之一椭圆到 (x, y)：first='h' 先水平出发，'v' 先竖直出发。"""
        x0, y0 = self.cur
        if first == "h":
            return self.C(x0 + K * (x - x0), y0, x, y - K * (y - y0), x, y)
        return self.C(x0, y0 + K * (y - y0), x - K * (x - x0), y, x, y)

    def arc(self, cx, cy, rx, ry, a0, a1):
        p0 = epoint(cx, cy, rx, ry, a0)
        if not self.segs:
            self.segs.append(("M", p0))
        elif math.dist(self.cur, p0) > 0.01:
            self.L(*p0)
        for p1, p2, p3 in arc_cubics(cx, cy, rx, ry, a0, a1):
            self.segs.append(("C", p1, p2, p3))
        return self

    def close(self):
        self.closed = True
        return self

    def mapped(self, fn):
        s = Stroke()
        s.closed = self.closed
        s.segs = [(seg[0],) + tuple(fn(*p) for p in seg[1:]) for seg in self.segs]
        return s

    def to_path(self):
        p = Path()
        for seg in self.segs:
            if seg[0] == "M":
                p.moveTo(*seg[1])
            elif seg[0] == "L":
                p.lineTo(*seg[1])
            else:
                p.cubicTo(*seg[1], *seg[2], *seg[3])
        if self.closed:
            p.close()
        p.stroke(STROKE, LineCap.ROUND_CAP, LineJoin.ROUND_JOIN, 4)
        p.convertConicsToQuads(0.1)
        return p


class Dot:
    """实心圆点（不扩笔，直接是轮廓）。"""

    def __init__(self, x, y, r=DOT_R):
        self.x, self.y, self.r = x, y, r

    def mapped(self, fn):
        x, y = fn(self.x, self.y)
        return Dot(x, y, self.r)

    def to_path(self):
        s = Stroke().arc(self.x, self.y, self.r, self.r, 0, 360)
        p = Path()
        p.moveTo(*s.segs[0][1])
        for seg in s.segs[1:]:
            p.cubicTo(*seg[1], *seg[2], *seg[3])
        p.close()
        return p


def line(*pts):
    s = Stroke(*pts[0])
    for p in pts[1:]:
        s.L(*p)
    return s


def ellipse(cx, cy, rx, ry):
    return Stroke().arc(cx, cy, rx, ry, 90, 450).close()


def arc(cx, cy, rx, ry, a0, a1):
    return Stroke().arc(cx, cy, rx, ry, a0, a1)


def on_line(p, q, y):
    """线段 p→q 上 y 处的 x。"""
    t = (y - p[1]) / (q[1] - p[1])
    return p[0] + t * (q[0] - p[0])


def s_shape(top, bot, a_top, a_bot, theta, phi, h0, h1):
    """S / s：上弧（a_top 逆时针到 theta，越过 180°）→ 斜脊（三次，两端与弧相切）
    → 下弧（phi 顺时针到 a_bot）。top/bot = (cx, cy, rx, ry)；h0/h1 是脊线两端的控制柄长。"""
    tcx, tcy, trx, try_ = top
    bcx, bcy, brx, bry = bot
    s = Stroke().arc(tcx, tcy, trx, try_, a_top, theta)
    x0, y0 = s.cur
    t = math.radians(theta)
    d0 = (-trx * math.sin(t), try_ * math.cos(t))       # 逆时针切向
    n0 = math.hypot(*d0)
    p = math.radians(phi)
    d1 = (brx * math.sin(p), -bry * math.cos(p))         # 顺时针切向
    n1 = math.hypot(*d1)
    x3, y3 = epoint(bcx, bcy, brx, bry, phi)
    s.C(x0 + h0 * d0[0] / n0, y0 + h0 * d0[1] / n0,
        x3 - h1 * d1[0] / n1, y3 - h1 * d1[1] / n1, x3, y3)
    s.arc(bcx, bcy, brx, bry, phi, a_bot)
    return [s]


# ───────────────────────── 字形 ─────────────────────────
GLYPHS = {}   # name -> (char, func, lsb, rsb)


def glyph(name, char, lsb, rsb):
    def deco(f):
        GLYPHS[name] = (char, f, lsb, rsb)
        return f
    return deco


# ── 大写 ──
@glyph("A", "A", DIAG, DIAG)
def g_A():
    l, top, r = (0, YB), (265, YC), (530, YB)
    yb = 232
    return [line(l, top, r), line((on_line(l, top, yb), yb), (on_line(r, top, yb), yb))]


@glyph("B", "B", UC_S, UC_R)
def g_B():
    ym = 362
    up = Stroke(0, YB).L(0, YC).L(240, YC).q(240 + (YC - ym) / 2, (YC + ym) / 2, "h").q(240, ym, "v").L(0, ym)
    rl = (ym - YB) / 2
    lo = Stroke(0, ym).L(262, ym).q(262 + rl + 6, (ym + YB) / 2, "h").q(262, YB, "v").L(0, YB)
    return [up, lo]


@glyph("C", "C", UC_R, 44)
def g_C():
    return [arc(305, 350, 305, RC - 350, 44, 316)]


@glyph("D", "D", UC_S, UC_R)
def g_D():
    return [Stroke(0, YB).L(0, YC).L(190, YC).q(495, 350, "h").q(190, YB, "v").L(0, YB)]


@glyph("E", "E", UC_S, 50)
def g_E():
    return [line((405, YC), (0, YC), (0, YB), (415, YB)), line((0, 360), (365, 360))]


@glyph("F", "F", UC_S, 46)
def g_F():
    return [line((405, YC), (0, YC), (0, YB)), line((0, 352), (360, 352))]


@glyph("G", "G", UC_R, 70)
def g_G():
    return [arc(315, 350, 315, RC - 350, 44, 360).L(375, 350)]


@glyph("H", "H", UC_S, UC_S)
def g_H():
    return [line((0, YB), (0, YC)), line((450, YB), (450, YC)), line((0, 360), (450, 360))]


@glyph("I", "I", UC_S, UC_S)
def g_I():
    return [line((0, YB), (0, YC))]


@glyph("J", "J", 34, UC_S)
def g_J():
    return [Stroke(370, YC).L(370, 235).arc(190, 235, 180, 235 - RB, 0, -155)]


@glyph("K", "K", UC_S, DIAG)
def g_K():
    a0, a1 = (420, YC), (0, 246)
    x = 150
    y = a0[1] + (a1[1] - a0[1]) * (a0[0] - x) / (a0[0] - a1[0])
    return [line((0, YB), (0, YC)), line(a0, a1), line((x, y), (450, YB))]


@glyph("L", "L", UC_S, 30)
def g_L():
    return [line((0, YC), (0, YB), (390, YB))]


@glyph("M", "M", UC_S, UC_S)
def g_M():
    return [line((0, YB), (0, YC), (285, 190), (570, YC), (570, YB))]


@glyph("N", "N", UC_S, UC_S)
def g_N():
    return [line((0, YB), (0, YC), (465, YB), (465, YC))]


@glyph("O", "O", UC_R, UC_R)
def g_O():
    return [ellipse(325, 350, 325, RC - 350)]


@glyph("P", "P", UC_S, UC_R)
def g_P():
    yb = 322
    r = (YC - yb) / 2
    return [Stroke(0, YB).L(0, YC).L(235, YC).q(235 + r + 6, (YC + yb) / 2, "h").q(235, yb, "v").L(0, yb)]


@glyph("Q", "Q", UC_R, UC_R - 10)
def g_Q():
    return [ellipse(325, 350, 325, RC - 350), line((420, 175), (640, -20))]


@glyph("R", "R", UC_S, DIAG + 2)
def g_R():
    yb = 330
    r = (YC - yb) / 2
    bowl = Stroke(0, YB).L(0, YC).L(235, YC).q(235 + r + 6, (YC + yb) / 2, "h").q(235, yb, "v").L(0, yb)
    return [bowl, line((235, yb), (455, YB))]


@glyph("S", "S", 52, 52)
def g_S():
    return s_shape((245, 350 + (RC - 350) / 2, 195, (RC - 350) / 2),
                   (250, 350 - (350 - RB) / 2, 215, (350 - RB) / 2), 32, -150, 210, 30, 110, 110)


@glyph("T", "T", 24, 24)
def g_T():
    return [line((0, YC), (510, YC)), line((255, YC), (255, YB))]


@glyph("U", "U", UC_S - 4, UC_S - 4)
def g_U():
    return [Stroke(0, YC).L(0, 255).arc(232, 255, 232, 255 - RB, 180, 360).L(464, YC)]


@glyph("V", "V", 20, 20)
def g_V():
    return [line((0, YC), (260, YB), (520, YC))]


@glyph("W", "W", 20, 20)
def g_W():
    return [line((0, YC), (190, YB), (385, 600), (580, YB), (770, YC))]


@glyph("X", "X", 24, 24)
def g_X():
    return [line((22, YC), (480, YB)), line((458, YC), (0, YB))]


@glyph("Y", "Y", 20, 20)
def g_Y():
    return [line((0, YC), (260, 320), (520, YC)), line((260, 320), (260, YB))]


@glyph("Z", "Z", 36, 36)
def g_Z():
    return [line((28, YC), (455, YC), (0, YB), (470, YB))]


# ── 小写 ──
BOWL = (215, 250, 215, RX - 250)      # a b d g p q 的碗


@glyph("a", "a", LC_R, LC_S)
def g_a():
    return [ellipse(*BOWL), line((430, YX), (430, YB))]


@glyph("b", "b", LC_S, LC_R)
def g_b():
    return [line((0, YA), (0, YB)), ellipse(*BOWL)]


@glyph("c", "c", LC_R, 40)
def g_c():
    return [arc(220, 250, 220, RX - 250, 46, 314)]


@glyph("d", "d", LC_R, LC_S)
def g_d():
    return [ellipse(*BOWL), line((430, YA), (430, YB))]


@glyph("e", "e", LC_R, 44)
def g_e():
    cx, cy, rx, ry = 228, 250, 228, RX - 250
    yb = 262
    a = math.degrees(math.asin((yb - cy) / ry))
    x0 = cx - rx * math.cos(math.radians(a))
    return [Stroke(x0, yb).arc(cx, cy, rx, ry, a, 360 - 42)]


@glyph("f", "f", 26, 22)
def g_f():
    x = 110
    hook = Stroke(x, YB).L(x, 556).q(x + 145, YA, "v").L(x + 205, YA)
    return [hook, line((10, YX), (x + 160, YX))]


@glyph("g", "g", LC_R, LC_S)
def g_g():
    return [ellipse(*BOWL), Stroke(430, YX).L(430, -24).arc(215, -24, 215, -24 - YD, 0, -158)]


@glyph("h", "h", LC_S, LC_S)
def g_h():
    return [line((0, YA), (0, YB)), Stroke(0, 290).q(215, RX, "v").q(430, 290, "h").L(430, YB)]


@glyph("i", "i", LC_S, LC_S)
def g_i():
    return [line((0, YX), (0, YB)), Dot(0, 652)]


@glyph("j", "j", 14, LC_S)
def g_j():
    return [Stroke(190, YX).L(190, -36).arc(60, -36, 130, -36 - YD, 0, -112), Dot(190, 652)]


@glyph("k", "k", LC_S, DIAG)
def g_k():
    a0, a1 = (390, YX), (0, 172)
    x = 135
    y = a0[1] + (a1[1] - a0[1]) * (a0[0] - x) / (a0[0] - a1[0])
    return [line((0, YA), (0, YB)), line(a0, a1), line((x, y), (405, YB))]


@glyph("l", "l", LC_S, 26)
def g_l():
    return [Stroke(0, YA).L(0, TAIL_Y).q(TAIL_X, YB, "v")]


@glyph("m", "m", LC_S, LC_S)
def g_m():
    w = 360
    return [line((0, YX), (0, YB)),
            Stroke(0, 290).q(w / 2, RX, "v").q(w, 290, "h").L(w, YB),
            Stroke(w, 290).q(w * 1.5, RX, "v").q(2 * w, 290, "h").L(2 * w, YB)]


@glyph("n", "n", LC_S, LC_S)
def g_n():
    return [line((0, YX), (0, YB)), Stroke(0, 290).q(215, RX, "v").q(430, 290, "h").L(430, YB)]


@glyph("o", "o", LC_R, LC_R)
def g_o():
    return [ellipse(232, 250, 232, RX - 250)]


@glyph("p", "p", LC_S, LC_R)
def g_p():
    return [line((0, YX), (0, YD)), ellipse(*BOWL)]


@glyph("q", "q", LC_R, LC_S)
def g_q():
    return [ellipse(*BOWL), line((430, YX), (430, YD))]


@glyph("r", "r", LC_S, 16)
def g_r():
    return [line((0, YX), (0, YB)), Stroke(0, 290).q(200, RX, "v")]


@glyph("s", "s", 46, 46)
def g_s():
    return s_shape((200, 250 + (RX - 250) / 2, 158, (RX - 250) / 2),
                   (205, 250 - (250 - RB) / 2, 175, (250 - RB) / 2), 32, -150, 210, 30, 72, 72)


@glyph("t", "t", 22, 26)
def g_t():
    x = 100
    return [Stroke(x, 636).L(x, TAIL_Y).q(x + TAIL_X, YB, "v"), line((0, YX), (x + 160, YX))]


@glyph("u", "u", LC_S, LC_S)
def g_u():
    return [Stroke(0, YX).L(0, 210).q(215, RB, "v").q(430, 210, "h"), line((430, YX), (430, YB))]


@glyph("v", "v", DIAG, DIAG)
def g_v():
    return [line((0, YX), (228, YB), (456, YX))]


@glyph("w", "w", DIAG, DIAG)
def g_w():
    return [line((0, YX), (168, YB), (336, 424), (504, YB), (672, YX))]


@glyph("x", "x", DIAG, DIAG)
def g_x():
    return [line((14, YX), (430, YB)), line((416, YX), (0, YB))]


@glyph("y", "y", DIAG, DIAG)
def g_y():
    r0, r1 = (456, YX), (120, YD)
    return [line(r0, r1), line((0, YX), (on_line(r0, r1, YB), YB))]


@glyph("z", "z", 36, 36)
def g_z():
    return [line((22, YX), (412, YX), (0, YB), (424, YB))]


# ── 数字 ──
@glyph("zero", "0", 58, 58)
def g_zero():
    return [ellipse(245, 350, 245, RC - 350)]


@glyph("one", "1", 56, 84)
def g_one():
    return [line((0, 536), (180, YC), (180, YB))]


@glyph("two", "2", 52, 52)
def g_two():
    cx, cy, rx, ry = 220, 480, 205, RC - 480
    tgt = (0, YB)
    a = arc_tangent_to(cx, cy, rx, ry, 155, -90, tgt)
    return [arc(cx, cy, rx, ry, 155, a).L(*tgt).L(450, YB)]


@glyph("three", "3", 46, 56)
def g_three():
    ym = 352
    top = arc(215, (RC + ym) / 2, 195, (RC - ym) / 2, 150, -90).L(150, ym)
    bot = Stroke(150, ym).L(225, ym).arc(225, (ym + RB) / 2, 228, (ym - RB) / 2, 90, -152)
    return [top, bot]


@glyph("four", "4", 30, 60)
def g_four():
    return [line((345, YB), (345, YC), (0, 218), (475, 218))]


@glyph("five", "5", 50, 52)
def g_five():
    cx, cy, rx, ry = 232, 220, 222, 220 - RB
    a0 = 142
    p = epoint(cx, cy, rx, ry, a0)
    return [Stroke(415, YC).L(72, YC).L(*p).arc(cx, cy, rx, ry, a0, -150)]


def six_strokes():
    cx, cy, rx, ry = 235, 214, 224, 214 - RB
    x0 = cx - rx
    up = Stroke(x0, cy).C(x0, 470, 140, RC, 305, RC).C(350, RC, 390, RC - 6, 420, RC - 22)
    return [ellipse(cx, cy, rx, ry), up]


@glyph("six", "6", 56, 50)
def g_six():
    return six_strokes()


@glyph("seven", "7", 40, 30)
def g_seven():
    return [line((0, YC), (450, YC), (155, YB))]


@glyph("eight", "8", 56, 56)
def g_eight():
    ym = 356
    return [ellipse(232, (RC + ym) / 2, 192, (RC - ym) / 2),
            ellipse(232, (ym + RB) / 2, 228, (ym - RB) / 2)]


@glyph("nine", "9", 50, 56)
def g_nine():
    # 6 旋转 180°
    return [s.mapped(lambda x, y: (470 - x, CAP - y)) for s in six_strokes()]


# ── 标点 ──
@glyph("space", " ", 0, 0)
def g_space():
    return []


@glyph("period", ".", 64, 64)
def g_period():
    return [Dot(0, DOT_R)]


@glyph("comma", ",", 64, 64)
def g_comma():
    return [Dot(0, DOT_R), Stroke(16, 40).C(16, -20, -8, -76, -44, -120)]


@glyph("exclam", "!", 72, 72)
def g_exclam():
    return [line((0, YC), (0, 244)), Dot(0, DOT_R)]


@glyph("question", "?", 46, 52)
def g_question():
    cx, cy, rx, ry = 200, 495, 188, RC - 495
    a1 = -48
    s = arc(cx, cy, rx, ry, 160, a1)
    x0, y0 = s.cur
    s.C(x0 - 60, y0 - 42, 200, 340, 200, 300).L(200, 244)
    return [s, Dot(200, DOT_R)]


@glyph("hyphen", "-", 46, 46)
def g_hyphen():
    return [line((0, MATH_Y), (230, MATH_Y))]


# ── 0.2 新加：网址、路径、代码常用符号 ──
MATH_Y = 272       # 数学轴：- + = 的中线


def comma_tail(x=0):
    return Stroke(x + 16, 40).C(x + 16, -20, x - 8, -76, x - 44, -120)


@glyph("colon", ":", 70, 70)
def g_colon():
    return [Dot(0, DOT_R), Dot(0, XH - DOT_R)]


@glyph("semicolon", ";", 64, 64)
def g_semicolon():
    return [Dot(0, DOT_R), comma_tail(), Dot(0, XH - DOT_R)]


QUOTE_BOTTOM = 492


@glyph("quotesingle", "'", 70, 70)
def g_quotesingle():
    return [line((0, YC), (0, QUOTE_BOTTOM))]


@glyph("quotedbl", '"', 64, 64)
def g_quotedbl():
    return [line((0, YC), (0, QUOTE_BOTTOM)), line((150, YC), (150, QUOTE_BOTTOM))]


def paren_strokes():
    # 椭圆弧，上下端落在上伸 / 下伸附近
    top, bot = YA, -136
    cy = (top + bot) / 2
    a = 68
    ry = (top - cy) / math.sin(math.radians(a))
    rx = 220
    return [arc(rx, cy, rx, ry, 180 - a, 180 + a)], rx * (1 - math.cos(math.radians(a)))


@glyph("parenleft", "(", 70, 26)
def g_parenleft():
    return paren_strokes()[0]


@glyph("parenright", ")", 26, 70)
def g_parenright():
    strokes, w = paren_strokes()
    return [s.mapped(lambda x, y: (w - x, y)) for s in strokes]


@glyph("slash", "/", 14, 14)
def g_slash():
    return [line((0, -120), (300, YA))]


@glyph("underscore", "_", 12, 12)
def g_underscore():
    return [line((0, -112), (470, -112))]


@glyph("plus", "+", 50, 50)
def g_plus():
    h = 210
    return [line((0, MATH_Y), (2 * h, MATH_Y)), line((h, MATH_Y - h), (h, MATH_Y + h))]


@glyph("equal", "=", 50, 50)
def g_equal():
    d = 92
    return [line((0, MATH_Y - d), (420, MATH_Y - d)), line((0, MATH_Y + d), (420, MATH_Y + d))]


@glyph("numbersign", "#", 30, 30)
def g_numbersign():
    y0, y1, sl = 60, 640, 60          # 竖笔微斜
    def vx(x, y):
        return x + sl * (y - y0) / (y1 - y0)
    ya, yb = 236, 464
    return [line((110, y0), (110 + sl, y1)), line((320, y0), (320 + sl, y1)),
            line((vx(110, ya) - 105, ya), (vx(320, ya) + 105, ya)),
            line((vx(110, yb) - 105, yb), (vx(320, yb) + 105, yb))]


@glyph("ampersand", "&", 40, 24)
def g_ampersand():
    bcx, bcy, brx, bry = 180, 200, 168, 200 - RB          # 下面的大碗
    tcx, tcy, trx, try_ = 200, 540, 118, YC - 540         # 上面的小圈
    end = (470, YB)                                       # 右下的腿
    # 直线臂从右上落到碗最右点（拐角藏在和斜腿的 X 交叉里）→ 碗底 → 左侧
    s = Stroke(455, 320).L(bcx + brx, bcy).arc(bcx, bcy, brx, bry, 0, -180)
    x0, y0 = s.cur
    a_in = -40
    t = math.radians(a_in)
    d = (-trx * math.sin(t), try_ * math.cos(t))
    n = math.hypot(*d)
    x3, y3 = epoint(tcx, tcy, trx, try_, a_in)
    s.C(x0, y0 + 130, x3 - 110 * d[0] / n, y3 - 110 * d[1] / n, x3, y3)
    a_out = arc_tangent_to(tcx, tcy, trx, try_, 150, 270, end)
    s.arc(tcx, tcy, trx, try_, a_in, a_out).L(*end)
    return [s]


@glyph("at", "@", 50, 50)
def g_at():
    ocx, ocy, orx, ory = 360, 280, 360, 340               # 外圈
    icx, icy, irx, iry = 348, 285, 122, 138               # 里面的 a
    sx = icx + irx
    s = Stroke(sx, icy + iry).L(sx, 215)
    s.C(sx, 120, ocx + orx, 130, ocx + orx, ocy)
    s.arc(ocx, ocy, orx, ory, 0, 302)
    return [ellipse(icx, icy, irx, iry), s]


# ───────────────────────── 字偶距（kern）─────────────────────────
LC_ROUND = "a c d e g o q s".split()
PUNCT_LOW = ["period", "comma"]
KERN = [
    (["A"], ["T"], -50), (["A"], ["V", "Y"], -45), (["A"], ["W"], -32),
    (["T"], ["A"], -50), (["V", "Y"], ["A"], -45), (["W"], ["A"], -32),
    (["F", "P"], ["A"], -38),
    (["L"], ["T", "Y"], -80), (["L"], ["V"], -60), (["L"], ["W"], -45),
    (["T"], LC_ROUND, -70), (["T"], ["u", "r", "v", "w", "x", "y", "z"], -50),
    (["Y"], LC_ROUND, -50), (["V"], LC_ROUND, -36), (["W"], LC_ROUND, -26),
    (["T", "V", "W", "Y", "F", "P"], PUNCT_LOW, -55),
    (["r"], PUNCT_LOW, -40),
]


def kern_fea():
    lines = ["languagesystem DFLT dflt;", "languagesystem latn dflt;", "feature kern {"]
    for lefts, rights, v in KERN:
        for a in lefts:
            for b in rights:
                lines.append(f"  pos {a} {b} {v};")
    lines.append("} kern;")
    return "\n".join(lines)


# ───────────────────────── 构建 ─────────────────────────
def outline(items):
    paths = [it.to_path() for it in items]
    out = Path()
    if paths:
        pathops.union(paths, out.getPen(), fix_winding=True, keep_starting_points=False, clockwise=True)
    return out


def notdef_items():
    return [line((0, YB), (0, YC), (400, YC), (400, YB)).close()]


def tt_glyph(path, dx):
    pen = TTGlyphPen(None)
    path.draw(TransformPen(Cu2QuPen(pen, max_err=0.5, reverse_direction=False), (1, 0, 0, 1, dx, 0)))
    return pen.glyph()


def already_ready(version):
    p = os.path.join(ROOT, "progress.jsonl")
    if not os.path.exists(p):
        return False
    with open(p, encoding="utf-8") as f:
        for ln in f:
            ln = ln.strip()
            if not ln:
                continue
            rec = json.loads(ln)
            if rec.get("status") == "ready" and rec.get("version") == version and rec.get("font") == FAMILY:
                return True
    return False


def main():
    if already_ready(VERSION):
        sys.exit(f"{FAMILY} {VERSION} 已经 ready，dist 文件永不覆盖；要改请升版本号。")

    order = [".notdef"] + list(GLYPHS)
    cmap, glyf, hmtx = {}, {}, {}

    for name in order:
        if name == ".notdef":
            items, lsb, rsb = notdef_items(), 60, 60
        else:
            ch, fn, lsb, rsb = GLYPHS[name]
            items = fn()
            cmap[ord(ch)] = name
        if not items:
            glyf[name] = TTGlyphPen(None).glyph()
            hmtx[name] = (SPACE, 0)
            continue
        path = outline(items)
        xmin, _, xmax, _ = path.bounds
        lsb += TRACK
        rsb += TRACK
        dx = round(lsb - xmin)
        g = tt_glyph(path, dx)
        xs = [c[0] for c in g.coordinates]
        adv = round(xmax - xmin) + lsb + rsb
        glyf[name] = g
        hmtx[name] = (adv, min(xs))

    fb = FontBuilder(UPM, isTTF=True)
    fb.font.recalcTimestamp = False
    fb.setupGlyphOrder(order)
    fb.setupCharacterMap(cmap)
    fb.setupGlyf(glyf)
    fb.setupHorizontalMetrics(hmtx)
    asc, dsc, gap = 800, -250, 150
    fb.setupHorizontalHeader(ascent=asc, descent=dsc, lineGap=gap)
    fb.setupNameTable({
        "familyName": FAMILY,
        "styleName": STYLE,
        "uniqueFontIdentifier": f"{FAMILY}-{STYLE};{VERSION}",
        "fullName": f"{FAMILY} {STYLE}",
        "psName": f"{FAMILY}-{STYLE}",
        "version": f"Version {VERSION}",
    })
    fb.setupOS2(
        version=4, usWeightClass=400, sTypoAscender=asc, sTypoDescender=dsc, sTypoLineGap=gap,
        usWinAscent=900, usWinDescent=300, sxHeight=XH, sCapHeight=CAP,
        fsSelection=0x40 | 0x80, achVendID="NONE",
    )
    fb.setupPost()
    fb.addOpenTypeFeatures(kern_fea())
    head = fb.font["head"]
    head.fontRevision = float(VERSION)
    def ts(s):
        return timestampSinceEpoch(int(datetime.strptime(s, "%Y-%m-%dT%H:%M:%SZ")
                                       .replace(tzinfo=timezone.utc).timestamp()))
    head.created = ts(CREATED_UTC)
    head.modified = ts(MODIFIED_UTC)

    os.makedirs(DIST, exist_ok=True)
    base = os.path.join(DIST, f"{FAMILY}-{VERSION}")
    fb.font.save(base + ".ttf")
    fb.font.flavor = "woff2"
    fb.font.save(base + ".woff2")
    print(f"wrote {base}.ttf {os.path.getsize(base + '.ttf')} bytes")
    print(f"wrote {base}.woff2 {os.path.getsize(base + '.woff2')} bytes")


if __name__ == "__main__":
    main()
