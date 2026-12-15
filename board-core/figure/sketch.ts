/**
 * 画图元的小工具：数学图和物理化学模板共用。记住当前的组、步、画法，按顺序编号。
 */

import { bbox } from "./geom.js";

import type { Anchor, P, Pen, Prim } from "./types.js";

export const INK = "#1e1e1e";
export const GREY = "#495057";
/** 讲解层（老师后画的）用蓝色，标注用红色 */
export const BLUE = "#1971c2";
export const RED = "#e03131";
export const GREEN = "#2f9e44";
export const ORANGE = "#f08c00";
export const PURPLE = "#862e9c";
export const WATER = "#4dabf7";

export const ink = (width = 2, color = INK): Pen => ({
  color,
  width,
  rough: 0,
});
export const dashed = (color = INK, width = 1.6): Pen => ({
  color,
  width,
  dash: true,
  rough: 0,
});

/** 文字大约多宽（中文按 1 个字号，其他按 0.6 个） */
export const textWidth = (s: string, size: number) => {
  let w = 0;
  for (const ch of s) {
    w += /[　-鿿＀-￯]/.test(ch) ? size : size * 0.6;
  }
  return w;
};

/** R1 → R₁、KMnO4 → KMnO₄（图上的标签用 Unicode 下标，写字时不用再排版） */
export const subscript = (s: string) =>
  s.replace(
    /([A-Za-z一-龥)])(\d+)/g,
    (_, a: string, d: string) =>
      a + d.replace(/\d/g, (c) => String.fromCharCode(0x2080 + Number(c))),
  );

export class Sketch {
  prims: Prim[] = [];
  anchors: Record<string, Anchor> = {};
  group = 0;
  step = 0;
  reveal: "draw" | "appear" = "draw";
  layer: string | undefined;
  /** 每件器材的图元范围 [from, to)，标签的引线要连到器材的线上 */
  parts: Record<string, [number, number]> = {};
  private n = 0;

  private base() {
    const b: {
      id: string;
      step: number;
      reveal: "draw" | "appear";
      group: number;
      layer?: string;
    } = {
      id: `f${++this.n}`,
      step: this.step,
      reveal: this.reveal,
      group: this.group,
    };
    if (this.layer) {
      b.layer = this.layer;
    }
    return b;
  }

  path(pts: P[], pen: Pen, opt: { arrow?: boolean; hand?: boolean } = {}) {
    if (
      pts.length < 2 ||
      pts.some((p) => !Number.isFinite(p[0]) || !Number.isFinite(p[1]))
    ) {
      return;
    }
    this.prims.push({ ...this.base(), kind: "path", pts, pen, ...opt });
  }

  text(at: P, text: string, size = 18, color = INK, anchor: "c" | "l" = "c") {
    if (!text) {
      return;
    }
    this.prims.push({
      ...this.base(),
      kind: "text",
      at,
      text,
      size,
      color,
      anchor,
    });
  }

  /** 一件器材：单独一组，画完记下外框作为锚点 */
  part(name: string | null, draw: () => void) {
    this.group++;
    const from = this.prims.length;
    draw();
    if (name) {
      this.parts[name] = [from, this.prims.length];
      const box = boxOf(this.prims.slice(from));
      if (box) {
        this.anchors[name] = box;
      }
    }
  }
}

/** 一组图元的外框（锚点用） */
export const boxOf = (prims: Prim[]): Anchor | null => {
  const pts: P[] = [];
  for (const p of prims) {
    if (p.kind === "path") {
      pts.push(...p.pts);
    } else {
      const w = textWidth(p.text, p.size);
      const x = p.anchor === "l" ? p.at[0] + w / 2 : p.at[0];
      pts.push(
        [x - w / 2, p.at[1] - p.size / 2],
        [x + w / 2, p.at[1] + p.size / 2],
      );
    }
  }
  if (!pts.length) {
    return null;
  }
  const b = bbox(pts);
  return {
    kind: "box",
    at: [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2],
    w: b.x1 - b.x0,
    h: b.y1 - b.y0,
  };
};

/** 所有图元的外框，用来把图挪到 (pad, pad) 开始 */
export const shiftPrims = (
  prims: Prim[],
  anchors: Record<string, Anchor>,
  d: P,
) => {
  const t = (p: P): P => [p[0] + d[0], p[1] + d[1]];
  for (const p of prims) {
    if (p.kind === "path") {
      p.pts = p.pts.map(t);
    } else {
      p.at = t(p.at);
    }
  }
  // 别名（「透镜」=「凸透镜」）指向同一个对象，只挪一次
  for (const a of new Set(Object.values(anchors))) {
    if (a.kind === "segment") {
      a.a = t(a.a);
      a.b = t(a.b);
    } else if (a.kind === "angle") {
      a.at = t(a.at);
      a.a = t(a.a);
      a.b = t(a.b);
    } else if (a.kind === "path") {
      a.parts = a.parts.map((part) => part.map(t));
      a.at = t(a.at);
    } else {
      a.at = t(a.at);
    }
  }
};
