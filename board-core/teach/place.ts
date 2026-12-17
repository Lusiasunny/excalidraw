/**
 * 图放到白板上：整体缩放、平移；讲解时的标注按锚点算出形状（产品需求 C4）。纯计算。
 *
 * 标注颜色有固定含义（产品需求 4.3）：红色圈重点，黄色荧光笔表示「正在说这里」，
 * 回答提问时用紫色，和讲解的标注分开。
 */
import {
  add,
  angleArc,
  bbox,
  bisector,
  circlePts,
  mul,
  ring,
  rightMark,
  sub,
  unit,
} from "../figure/geom";
import { textWidth } from "../figure/sketch";

import type { Anchor, BuiltFigure, P, Prim } from "../figure/types";
import type { Mark } from "../lesson/script";

export interface Placed {
  prims: Prim[];
  anchors: Record<string, Anchor>;
  w: number;
  h: number;
  scale: number;
}

const tp = (p: P, at: P, s: number): P => [at[0] + p[0] * s, at[1] + p[1] * s];

export const placeAnchor = (a: Anchor, at: P, s: number): Anchor => {
  switch (a.kind) {
    case "point":
      return { kind: "point", at: tp(a.at, at, s) };
    case "segment":
      return { kind: "segment", a: tp(a.a, at, s), b: tp(a.b, at, s) };
    case "angle":
      return {
        kind: "angle",
        at: tp(a.at, at, s),
        a: tp(a.a, at, s),
        b: tp(a.b, at, s),
      };
    case "box":
      return { kind: "box", at: tp(a.at, at, s), w: a.w * s, h: a.h * s };
    case "circle":
      return { kind: "circle", at: tp(a.at, at, s), r: a.r * s };
    case "path":
      return {
        kind: "path",
        parts: a.parts.map((part) => part.map((q) => tp(q, at, s))),
        at: tp(a.at, at, s),
      };
  }
};

/** 图缩放到不超过 maxW 宽（不放大），左上角放在 at */
export const placeFigure = (
  fig: BuiltFigure,
  at: P,
  maxW: number,
  maxScale = 1,
): Placed => {
  const s = Math.min(maxScale, maxW / Math.max(1, fig.w));
  const prims = fig.prims.map((p): Prim => {
    if (p.kind === "path") {
      return { ...p, pts: p.pts.map((q) => tp(q, at, s)), pen: { ...p.pen } };
    }
    return { ...p, at: tp(p.at, at, s), size: Math.max(11, p.size * s) };
  });
  const anchors: Record<string, Anchor> = {};
  for (const [k, a] of Object.entries(fig.anchors)) {
    anchors[k] = placeAnchor(a, at, s);
  }
  return { prims, anchors, w: fig.w * s, h: fig.h * s, scale: s };
};

/** v2 的颜色（v2 文档第 8 节）：板书字 #13173A、红 #E2607A、蓝 #4F7FE0；读题标的长度、直角用板书色 */
export const MARK_COLORS = {
  ring: "#E2607A",
  glow: "#FFD43B",
  arrow: "#4F7FE0",
  note: "#E2607A",
  answer: "#3EA7DC",
  ink: "#13173A",
  trace: "#E2607A",
};

let seq = 0;

/**
 * 一个标注的形状（场景坐标）。color 不给就按动作的固定颜色；回答提问时传紫色。
 * 锚点对不上动作时（例如「直角」标在点上）退回到圈。
 */
export const markPrims = (
  m: Mark,
  a: Anchor,
  color?: string,
  /** 图的中心：「长」写在线段远离中心的那一侧 */
  center?: P,
): Prim[] => {
  const id = (k: string) => `mk_${++seq}_${k}`;
  const base = { step: 0, reveal: "draw" as const, group: 0 };
  const hand = (pts: P[], c: string, width = 2.4): Prim => ({
    ...base,
    id: id("h"),
    kind: "path",
    pts,
    pen: { color: c, width, rough: 0 },
    hand: true,
  });
  const ringAround = (): Prim[] => {
    const c = color ?? MARK_COLORS.ring;
    switch (a.kind) {
      case "point":
        return [hand(ring(a.at, 15), c)];
      case "angle":
        return [hand(ring(a.at, 20), c)];
      case "circle":
        return [hand(ring(a.at, a.r + 10, a.r + 10), c)];
      case "box":
        return [hand(ring(a.at, a.w / 2 + 12, a.h / 2 + 12), c)];
      case "segment": {
        const mid: P = [(a.a[0] + a.b[0]) / 2, (a.a[1] + a.b[1]) / 2];
        return [hand(ring(mid, 16), c)];
      }
      case "path": {
        const b = bbox(a.parts.flat());
        return [
          hand(
            ring(
              [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2],
              (b.x1 - b.x0) / 2 + 12,
              (b.y1 - b.y0) / 2 + 12,
            ),
            c,
          ),
        ];
      }
    }
  };
  switch (m.act) {
    case "荧光": {
      const c = color ?? MARK_COLORS.glow;
      const glow = (pts: P[]): Prim => ({
        ...base,
        id: id("g"),
        kind: "path",
        pts,
        pen: { color: c, width: 14, rough: 0, opacity: color ? 35 : 45 },
      });
      if (a.kind === "segment") {
        return [glow([a.a, a.b])];
      }
      if (a.kind === "circle") {
        return [glow(circlePts(a.at, a.r, 48))];
      }
      if (a.kind === "path") {
        return a.parts.filter((part) => part.length >= 2).map(glow);
      }
      if (a.kind === "box") {
        const y = a.at[1] + a.h / 2 + 4;
        return [
          glow([
            [a.at[0] - a.w / 2, y],
            [a.at[0] + a.w / 2, y],
          ]),
        ];
      }
      return ringAround();
    }
    case "箭头": {
      const c = color ?? MARK_COLORS.arrow;
      if (a.kind === "segment") {
        // 沿线段方向、在线段旁边画一支箭头（电流方向、气体流向）
        const d = unit(sub(a.b, a.a));
        const n: P = [-d[1] * 14, d[0] * 14];
        const mid: P = [(a.a[0] + a.b[0]) / 2, (a.a[1] + a.b[1]) / 2];
        const from = add(add(mid, n), mul(d, -24));
        const to = add(add(mid, n), mul(d, 24));
        return [
          {
            ...base,
            id: id("a"),
            kind: "path",
            pts: [from, to],
            pen: { color: c, width: 2.4, rough: 0 },
            arrow: true,
          },
        ];
      }
      const target: P =
        a.kind === "box" ? [a.at[0] - a.w / 2, a.at[1] - a.h / 2] : a.at;
      const from = add(target, [-46, -40]);
      const to = add(target, [-8, -7]);
      return [
        {
          ...base,
          id: id("a"),
          kind: "path",
          pts: [from, to],
          pen: { color: c, width: 2.4, rough: 0 },
          arrow: true,
        },
      ];
    }
    case "直角": {
      if (a.kind !== "angle") {
        return ringAround();
      }
      // 直角符号是图的一部分：板书色、细线（原型 08 页）
      const c = color ?? MARK_COLORS.ink;
      return [
        {
          ...base,
          id: id("r"),
          kind: "path",
          pts: rightMark(a.at, a.a, a.b, 13),
          pen: { color: c, width: 1.8, rough: 0 },
        },
      ];
    }
    case "描": {
      // 描红：沿线段（或折线）再画一遍，红色加粗（原型 08 页 CD 描红）
      const c = color ?? MARK_COLORS.trace;
      const line = (pts: P[]): Prim => ({
        ...base,
        id: id("d"),
        kind: "path",
        pts,
        pen: { color: c, width: 3, rough: 0 },
      });
      if (a.kind === "segment") {
        return [line([a.a, a.b])];
      }
      if (a.kind === "path") {
        return a.parts.filter((part) => part.length >= 2).map(line);
      }
      if (a.kind === "circle") {
        return [line(circlePts(a.at, a.r, 48))];
      }
      return ringAround();
    }
    case "长": {
      // 标长度：在线段外侧写数（AC 边写 6），板书色
      const text = (m.text ?? "").slice(0, 10);
      if (a.kind !== "segment" || !text) {
        return text
          ? markPrims({ ...m, act: "注" }, a, color, center)
          : ringAround();
      }
      const mid: P = [(a.a[0] + a.b[0]) / 2, (a.a[1] + a.b[1]) / 2];
      const d = unit(sub(a.b, a.a));
      // 法向朝外：两个方向里离图中心远的那个（不知道中心时写在下面 / 左边）
      const n: P = [-d[1], d[0]];
      const away = center
        ? (mid[0] - center[0]) * n[0] + (mid[1] - center[1]) * n[1]
        : n[1] !== 0
        ? n[1]
        : -n[0];
      const side = away >= 0 ? 1 : -1;
      return [
        {
          ...base,
          id: id("l"),
          kind: "text",
          at: add(mid, mul(n, 18 * side)),
          text,
          size: 19,
          color: color ?? MARK_COLORS.ink,
          anchor: "c",
        },
      ];
    }
    case "注": {
      const c = color ?? MARK_COLORS.note;
      const text = (m.text ?? "").slice(0, 16);
      if (!text) {
        return ringAround();
      }
      let at: P;
      if (a.kind === "angle") {
        const d = bisector(a.at, a.a, a.b);
        at = add(a.at, mul(d, 40));
      } else if (a.kind === "segment") {
        const mid: P = [(a.a[0] + a.b[0]) / 2, (a.a[1] + a.b[1]) / 2];
        const d = unit(sub(a.b, a.a));
        at = add(mid, [-d[1] * 22, d[0] * 22]);
      } else if (a.kind === "box") {
        at = [a.at[0], a.at[1] - a.h / 2 - 16];
      } else if (a.kind === "circle") {
        at = [a.at[0] + a.r + 18, a.at[1] - a.r];
      } else {
        at = add(a.at, [20, -20]);
      }
      const extra: Prim[] =
        a.kind === "angle"
          ? [
              {
                ...base,
                id: id("c"),
                kind: "path",
                pts: angleArc(a.at, a.a, a.b, 24),
                pen: { color: c, width: 2, rough: 0 },
              },
            ]
          : [];
      return [
        ...extra,
        {
          ...base,
          id: id("t"),
          kind: "text",
          at,
          text,
          size: 16,
          color: c,
          anchor: "c",
        },
      ];
    }
    default:
      return ringAround();
  }
};

/** 一组图元的外框（场景坐标），排版和镜头用 */
export const primsBox = (prims: Prim[]) => {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of prims) {
    let pts: P[];
    if (p.kind === "path") {
      pts = p.pts;
    } else {
      const w = textWidth(p.text, p.size);
      const x = (p.anchor ?? "c") === "c" ? p.at[0] - w / 2 : p.at[0];
      const y = (p.anchor ?? "c") === "c" ? p.at[1] - p.size / 2 : p.at[1];
      pts = [
        [x, y],
        [x + w, y + p.size * 1.2],
      ];
    }
    for (const [x, y] of pts) {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  return Number.isFinite(x0) ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
};
