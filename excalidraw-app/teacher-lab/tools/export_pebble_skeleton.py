"""把 Pebble 字体的骨架笔画（中心线）导出成点列，给讲题实验 2「一笔一笔写字母和数字」用。

在仓库根目录运行：
  uv run --python 3.12 --with fonttools --with brotli --with skia-pathops \
    python excalidraw-app/teacher-lab/tools/export_pebble_skeleton.py

输出 excalidraw-app/teacher-lab/data/pebble-skeleton.json：
  { "upm": 1000, "stroke": 88, "glyphs": { "A": { "adv": 宽, "strokes": [[[x, y], ...], ...] } } }
坐标是字体单位，y 向上（基线 y=0）；x 已经按字体的左侧距平移好，可以直接按 adv 往右排。
圆点（i、j 的点、句号）导出成一小圈点列，笔画顺序就是骨架里写的顺序。
"""
import json
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
sys.path.insert(0, os.path.join(REPO, "fontlab"))

import build  # noqa: E402  只用它的 GLYPHS 和骨架类，不调用 main()


def cubic(p0, p1, p2, p3, n):
    pts = []
    for i in range(1, n + 1):
        t = i / n
        u = 1 - t
        x = u**3 * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t**3 * p3[0]
        y = u**3 * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t**3 * p3[1]
        pts.append((x, y))
    return pts


def sample_stroke(s):
    pts = []
    cur = None
    for seg in s.segs:
        if seg[0] == "M":
            cur = seg[1]
            pts.append(cur)
        elif seg[0] == "L":
            a, b = cur, seg[1]
            n = max(1, int(math.dist(a, b) / 40))
            for i in range(1, n + 1):
                t = i / n
                pts.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
            cur = b
        else:
            p1, p2, p3 = seg[1], seg[2], seg[3]
            approx = math.dist(cur, p1) + math.dist(p1, p2) + math.dist(p2, p3)
            pts.extend(cubic(cur, p1, p2, p3, max(4, int(approx / 30))))
            cur = p3
    if s.closed and pts and math.dist(pts[0], pts[-1]) > 1:
        pts.append(pts[0])
    return pts


def dot_points(d):
    return [
        (d.x + d.r * 0.6 * math.cos(a / 8 * 2 * math.pi), d.y + d.r * 0.6 * math.sin(a / 8 * 2 * math.pi))
        for a in range(9)
    ]


def main():
    out = {"upm": build.UPM, "stroke": build.STROKE, "space": build.SPACE, "glyphs": {}}
    for name, (ch, fn, lsb, rsb) in build.GLYPHS.items():
        items = fn()
        strokes = []
        for it in items:
            if isinstance(it, build.Dot):
                strokes.append(dot_points(it))
            else:
                strokes.append(sample_stroke(it))
        if not strokes:
            out["glyphs"][ch] = {"adv": build.SPACE, "strokes": []}
            continue
        xs = [p[0] for s in strokes for p in s]
        hw = build.STROKE / 2
        xmin, xmax = min(xs) - hw, max(xs) + hw
        dx = lsb - xmin
        out["glyphs"][ch] = {
            "adv": round(xmax - xmin + lsb + rsb),
            "strokes": [[[round(x + dx, 1), round(y, 1)] for x, y in s] for s in strokes],
        }
    dest = os.path.join(HERE, "..", "data", "pebble-skeleton.json")
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    with open(dest, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    print(f"wrote {dest}: {len(out['glyphs'])} glyphs, {os.path.getsize(dest)} bytes")


if __name__ == "__main__":
    main()
