/**
 * 图程序内核的入口：文本 → 图元、锚点、检查结果。浏览器、服务端、单测用同一份。
 */

import { buildMath } from "./math.js";
import { parseProgram } from "./parse.js";
import { boxOf, shiftPrims } from "./sketch.js";
import { buildTemplate } from "./templates.js";

import type { BuiltFigure } from "./types.js";

export type { BuiltFigure, Prim, Anchor, P, Pen, FigureKind } from "./types.js";

export interface BuildOptions {
  /** 识题时读到的图上标签（物理化学的器材名能对上的自动标出来） */
  labels?: string[];
}

export const buildFigure = (
  program: string,
  opts: BuildOptions = {},
): BuiltFigure => {
  const parsed = parseProgram(program);
  const ignored = [...parsed.ignored];
  const ti = parsed.stmts.findIndex((s) => s.kw === "模板");
  if (ti < 0) {
    const fig = buildMath(parsed.stmts, ignored);
    if (!parsed.stmts.length) {
      fig.errors.push("图程序是空的");
    }
    return fig;
  }
  for (const s of parsed.stmts.slice(0, ti)) {
    ignored.push(s.raw);
  }
  const r = buildTemplate(parsed.stmts.slice(ti), ignored, opts.labels ?? []);
  const box = boxOf(r.sk.prims);
  let w = 0;
  let h = 0;
  if (box && box.kind === "box") {
    shiftPrims(r.sk.prims, r.sk.anchors, [
      8 - (box.at[0] - box.w / 2),
      8 - (box.at[1] - box.h / 2),
    ]);
    w = Math.ceil(box.w + 16);
    h = Math.ceil(box.h + 16);
  }
  return {
    kind: r.kind,
    w,
    h,
    prims: r.sk.prims,
    anchors: r.sk.anchors,
    checks: r.checks,
    errors: r.errors,
    ignored: r.ignored,
    directions: r.directions,
    world: {},
  };
};

/** 量两个点在题目坐标里的距离（数学图），和答案对照用 */
export const measure = (
  fig: BuiltFigure,
  a: string,
  b: string,
): number | null => {
  const p = fig.world[a];
  const q = fig.world[b];
  return p && q ? Math.hypot(p[0] - q[0], p[1] - q[1]) : null;
};
