/**
 * 数学图：点、线段、圆、角、函数图像。坐标用题目里的单位（y 向上），最后缩放到像素（y 向下）。
 *
 * 顺序：语句按写的顺序编组（group = 语句序号），播放时「读到哪个条件画哪部分」。
 * 检查：直角是不是 90°、标的角度对不对、标的长度是否成比例、坐标轴上的点在不在图像上。
 */

import { compileExpr, evalExpr, ExprError } from "./expr.js";
import {
  add,
  angleArc,
  bbox,
  angleAt,
  bisector,
  circlePts,
  dist,
  distToSegment,
  dot,
  foot,
  intersect,
  mul,
  rightMark,
  segmentHitsBox,
  sub,
  unit,
} from "./geom.js";
import { parseRange } from "./parse.js";
import {
  BLUE,
  dashed,
  ink,
  INK,
  shiftPrims,
  Sketch,
  textWidth,
} from "./sketch.js";

import type { Stmt } from "./parse.js";
import type { BuiltFigure, FigureCheck, P } from "./types.js";

type Base = { step: number; group: number };
type Op = Base &
  (
    | { t: "seg"; a: string; b: string; dash: boolean; implied?: boolean }
    | { t: "xy"; a: P; b: P; dash: boolean }
    | { t: "circle"; c: string; r: number; dash: boolean }
    | { t: "right"; v: string; a: string; b: string }
    | { t: "angle"; v: string; a: string; b: string; deg: number | null }
    | {
        t: "curve";
        f: (x: number) => number;
        lo: number | null;
        hi: number | null;
        src: string;
        dash: boolean;
      }
  );

const NAME = /^[A-Z][0-9'′]*$/;
const FILLER = new Set([
  "到",
  "和",
  "与",
  "、",
  "点",
  "线段",
  "直线",
  "上",
  "的",
  "过",
  "于",
]);

/** 「AB」「ABC」拆成点名；拆不开返回 null */
const splitNames = (tok: string): string[] | null => {
  const t = tok.replace(/^[∠△⊙]/, "");
  if (NAME.test(t)) {
    return [t];
  }
  const parts = t.match(/[A-Z][0-9'′]*/g);
  return parts && parts.join("") === t ? parts : null;
};

const toNumber = (s: string | undefined): number | null => {
  if (s === undefined || s === "") {
    return null;
  }
  try {
    const v = evalExpr(s.replace(/°|度|cm|m$/g, ""));
    return Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
};

const fmt = (v: number) => String(Math.round(v * 100) / 100);

/** ∠ABC 的写法：顶点放中间 */
const angleName = (v: string, a: string, b: string) => `∠${a}${v}${b}`;

export const buildMath = (stmts: Stmt[], ignored: string[]): BuiltFigure => {
  const errors: string[] = [];
  const checks: FigureCheck[] = [];
  const pts: Record<string, P> = {};
  const ptStep: Record<string, number> = {};
  const ptGroup: Record<string, number> = {};
  const labelText: Record<string, string> = {};
  const ops: Op[] = [];
  const lengths: { a: string; b: string; v: number; group: number }[] = [];
  let axes: { x: [number, number]; y: [number, number]; group: number } | null =
    null;

  // 先找圆的半径：「点 C 圆上 O」可能写在「圆 O r=3」前面
  const radius: Record<string, number> = {};
  for (const s of stmts) {
    if (s.kw === "圆" && s.args[0]) {
      const r =
        toNumber(s.kv.r ?? s.kv.半径) ??
        toNumber(s.args.slice(1).find((a) => toNumber(a) !== null));
      if (r !== null) {
        radius[s.args[0]] = r;
      }
    }
  }

  const need = (names: string[], line: string) => {
    for (const n of names) {
      if (!pts[n]) {
        errors.push(`${line} → 没有点 ${n}`);
        return false;
      }
    }
    return true;
  };

  /** 语句里的点名（去掉「到」「和」这类词，拆开连写的 AB） */
  const namesOf = (args: string[]) => {
    const out: string[] = [];
    for (const a of args) {
      if (FILLER.has(a)) {
        continue;
      }
      const parts = splitNames(a);
      if (!parts) {
        return null;
      }
      out.push(...parts);
    }
    return out;
  };

  stmts.forEach((s, group) => {
    const line = s.raw;
    const step = s.step;
    switch (s.kw) {
      case "点": {
        let [name, ...rest] = s.args;
        const inline = /^([A-Z][0-9'′]*)\s*[(（](.+)[)）]$/.exec(name ?? "");
        if (inline) {
          name = inline[1];
          rest = [inline[2], ...rest];
        }
        if (!name || !NAME.test(name)) {
          errors.push(`${line} → 点名要是大写字母`);
          return;
        }
        const how = rest[0];
        let at: P | null = null;
        if (how === "垂足") {
          const ns = namesOf(rest.slice(1));
          if (!ns || ns.length !== 3) {
            errors.push(`${line} → 垂足要写成「点 D 垂足 C 到 A B」`);
            return;
          }
          if (!need(ns, line)) {
            return;
          }
          at = foot(pts[ns[0]], pts[ns[1]], pts[ns[2]]);
        } else if (how === "中点") {
          const ns = namesOf(rest.slice(1));
          if (!ns || ns.length !== 2) {
            errors.push(`${line} → 中点要写成「点 M 中点 A B」`);
            return;
          }
          if (!need(ns, line)) {
            return;
          }
          at = mul(add(pts[ns[0]], pts[ns[1]]), 0.5);
        } else if (how === "交点") {
          const ns = namesOf(rest.slice(1));
          if (!ns || ns.length !== 4) {
            errors.push(`${line} → 交点要写成「点 P 交点 A B 和 C D」`);
            return;
          }
          if (!need(ns, line)) {
            return;
          }
          at = intersect(pts[ns[0]], pts[ns[1]], pts[ns[2]], pts[ns[3]]);
          if (!at) {
            errors.push(
              `${line} → ${ns[0]}${ns[1]} 和 ${ns[2]}${ns[3]} 平行，没有交点`,
            );
            return;
          }
        } else if (how === "圆上") {
          const c = rest[1];
          if (!c || !pts[c]) {
            errors.push(`${line} → 没有圆心 ${c ?? ""}`);
            return;
          }
          const nums = rest
            .slice(2)
            .filter((a) => !/^(半径|角度?|度数)$/.test(a))
            .map(toNumber);
          let r = toNumber(s.kv.r ?? s.kv.半径);
          let deg = toNumber(s.kv.角 ?? s.kv.角度);
          if (nums.some((n) => n === null)) {
            errors.push(`${line} → 圆上的点要写成「点 C 圆上 O r=3 角=60」`);
            return;
          }
          if (deg === null && nums.length) {
            deg = nums[nums.length - 1];
          }
          if (r === null && nums.length === 2) {
            r = nums[0];
          }
          r ??= radius[c] ?? null;
          if (r === null || deg === null) {
            errors.push(`${line} → 圆上的点要写成「点 C 圆上 O r=3 角=60」`);
            return;
          }
          const rad = (deg * Math.PI) / 180;
          at = add(pts[c], [r * Math.cos(rad), r * Math.sin(rad)]);
        } else {
          const raw = rest
            .join(" ")
            .replace(/[(（)）]/g, " ")
            .split(/[\s,，]+/)
            .filter(Boolean);
          const xy = raw.map(toNumber);
          if (raw.length !== 2 || xy.some((v) => v === null)) {
            errors.push(`${line} → 坐标不是数：${rest.join(" ")}`);
            return;
          }
          at = [xy[0]!, xy[1]!];
        }
        pts[name] = at;
        ptStep[name] = step;
        ptGroup[name] = group;
        return;
      }
      case "线段":
      case "虚线": {
        const dash = s.kw === "虚线";
        const nums = s.args.map(toNumber);
        if (s.args.length === 4 && nums.every((v) => v !== null)) {
          ops.push({
            t: "xy",
            a: [nums[0]!, nums[1]!],
            b: [nums[2]!, nums[3]!],
            dash,
            step,
            group,
          });
          return;
        }
        const ns = namesOf(s.args);
        if (!ns || ns.length < 2) {
          errors.push(`${line} → 线段要写成「线段 A B」`);
          return;
        }
        if (!need(ns, line)) {
          return;
        }
        for (let i = 0; i + 1 < ns.length; i++) {
          ops.push({ t: "seg", a: ns[i], b: ns[i + 1], dash, step, group });
        }
        return;
      }
      case "圆": {
        const c = s.args[0];
        if (!c || !pts[c]) {
          errors.push(`${line} → 没有圆心 ${c ?? ""}`);
          return;
        }
        let r = radius[c] ?? null;
        const through = s.args.slice(1).find((a) => NAME.test(a) && pts[a]);
        if (r === null && through) {
          r = dist(pts[c], pts[through]);
        }
        if (r === null || r <= 0) {
          errors.push(`${line} → 半径不是数：${s.raw}`);
          return;
        }
        ops.push({ t: "circle", c, r, dash: false, step, group });
        return;
      }
      case "直角":
      case "角": {
        const deg =
          s.kw === "直角"
            ? 90
            : toNumber(s.kv.度数 ?? s.kv.角 ?? s.kv.度) ??
              toNumber(
                s.args.find((a) => /^[\d.]/.test(a) && toNumber(a) !== null),
              );
        const ns = namesOf(
          s.args.filter((a) => !/^[\d.]/.test(a) && !/^(度数|角度?)$/.test(a)),
        );
        if (!ns || ns.length !== 3) {
          errors.push(`${line} → 要写三个点，顶点在前：「${s.kw} C A B」`);
          return;
        }
        if (!need(ns, line)) {
          return;
        }
        let [v, a, b] = ns;
        if (deg !== null) {
          // 容忍「顶点在中间」的写法：按度数看哪种读法对
          const first = angleAt(pts[v], pts[a], pts[b]);
          const mid = angleAt(pts[a], pts[v], pts[b]);
          if (Math.abs(first - deg) > 0.5 && Math.abs(mid - deg) <= 0.5) {
            [v, a] = [a, v];
          }
          const got = angleAt(pts[v], pts[a], pts[b]);
          const ok = Math.abs(got - deg) <= 0.5;
          checks.push({ what: `${angleName(v, a, b)}=${fmt(deg)}°`, ok });
          if (!ok) {
            errors.push(
              `${angleName(v, a, b)}=${fmt(deg)}°（图上 ${fmt(got)}°）`,
            );
          }
        }
        if (s.kw === "直角") {
          ops.push({ t: "right", v, a, b, step, group });
        } else {
          ops.push({ t: "angle", v, a, b, deg, step, group });
        }
        return;
      }
      case "长": {
        const valTok = s.args.find(
          (a) => toNumber(a) !== null && !splitNames(a),
        );
        const ns = namesOf(s.args.filter((a) => a !== valTok));
        const v = toNumber(valTok);
        if (!ns || ns.length !== 2 || v === null || v <= 0) {
          errors.push(`${line} → 长度要写成「长 A C 6」`);
          return;
        }
        if (!need(ns, line)) {
          return;
        }
        lengths.push({ a: ns[0], b: ns[1], v, group });
        return;
      }
      case "坐标系": {
        let x: [number, number] | null = null;
        let y: [number, number] | null = null;
        const rest: string[] = [];
        for (const a of s.args) {
          const m = /^([xy])\s*[=＝]\s*(.+)$/i.exec(a);
          if (m) {
            const r = parseRange(m[2]);
            if (m[1].toLowerCase() === "x") {
              x = r;
            } else {
              y = r;
            }
          } else {
            rest.push(a);
          }
        }
        const nums = rest.map(toNumber);
        if (!x && !y && nums.length === 4 && nums.every((n) => n !== null)) {
          x = [Math.min(nums[0]!, nums[1]!), Math.max(nums[0]!, nums[1]!)];
          y = [Math.min(nums[2]!, nums[3]!), Math.max(nums[2]!, nums[3]!)];
        }
        if (!x || !y) {
          errors.push(`${line} → 坐标系要写成「坐标系 x=-3..6 y=-5..5」`);
          return;
        }
        axes = { x, y, group };
        return;
      }
      case "曲线":
      case "直线": {
        const ns = s.args.length === 2 ? namesOf(s.args) : null;
        if (ns && ns.length === 2 && ns.every((n) => pts[n])) {
          // 直线 A B：过两点的直线，画到坐标系边上
          const [p, q] = [pts[ns[0]], pts[ns[1]]];
          if (Math.abs(q[0] - p[0]) < 1e-9) {
            ops.push({
              t: "xy",
              a: [p[0], -1e3],
              b: [p[0], 1e3],
              dash: false,
              step,
              group,
            });
            return;
          }
          const k = (q[1] - p[1]) / (q[0] - p[0]);
          ops.push({
            t: "curve",
            f: (x) => p[1] + k * (x - p[0]),
            lo: null,
            hi: null,
            src: `${ns[0]}${ns[1]}`,
            dash: false,
            step,
            group,
          });
          return;
        }
        const four = s.args.map(toNumber);
        if (s.args.length === 4 && four.every((v) => v !== null)) {
          // 旧写法「直线 0 -5 0 1」：两个坐标点之间的线段（模型常用它画坐标轴，和坐标轴重合的不画）
          const a: P = [four[0]!, four[1]!];
          const b: P = [four[2]!, four[3]!];
          const onAxis =
            (a[0] === 0 && b[0] === 0) || (a[1] === 0 && b[1] === 0);
          if (!onAxis || !stmts.some((x) => x.kw === "坐标系")) {
            ops.push({ t: "xy", a, b, dash: false, step, group });
          }
          return;
        }
        let lo: number | null = null;
        let hi: number | null = null;
        const rest: string[] = [];
        for (const a of s.args) {
          const m = /^x\s*[=＝∈]\s*(.+)$/i.exec(a);
          const r = m ? parseRange(m[1]) : null;
          if (r) {
            [lo, hi] = r;
          } else {
            rest.push(a);
          }
        }
        if (lo === null && rest.length >= 3) {
          const a = toNumber(rest[rest.length - 2]);
          const b = toNumber(rest[rest.length - 1]);
          if (
            a !== null &&
            b !== null &&
            /^-?[\d.]+$/.test(rest[rest.length - 1])
          ) {
            lo = Math.min(a, b);
            hi = Math.max(a, b);
            rest.splice(rest.length - 2, 2);
          }
        }
        const src = rest.join("").replace(/^y\s*[=＝]/i, "");
        try {
          const g = compileExpr(src);
          const f = (x: number) => g({ x });
          ops.push({ t: "curve", f, lo, hi, src, dash: false, step, group });
        } catch (e) {
          errors.push(
            `${line} → ${
              e instanceof ExprError ? e.message : "表达式看不懂"
            }（要写成「曲线 y=x^2-2*x-3 x=-1.8..3.8」）`,
          );
        }
        return;
      }
      case "标签": {
        // 数学图的点名会自动标上；「标签 A(0,2) A」这种改写点的标签
        const words = s.args
          .filter((a) => !/^(文字|指向|点)$/.test(a))
          .map((a) => a.replace(/^["“”'‘’「」]+|["“”'‘’「」]+$/g, ""));
        if (words.length === 2 && pts[words[1]] && words[0] !== words[1]) {
          labelText[words[1]] = words[0];
        } else if (
          !(words.length >= 1 && words.every((w) => pts[w] || w === words[0]))
        ) {
          ignored.push(s.raw);
        }
        return;
      }
      default:
        ignored.push(s.raw);
    }
  });

  // ── 题目条件：标的长度要成比例；有坐标系时就该相等 ──
  if (lengths.length) {
    const ratios = lengths.map((l) => dist(pts[l.a], pts[l.b]) / l.v);
    const ref = axes ? 1 : ratios[0];
    lengths.forEach((l, i) => {
      const ok = Math.abs(ratios[i] / ref - 1) <= 0.01;
      checks.push({ what: `${l.a}${l.b}=${fmt(l.v)}`, ok });
      if (!ok) {
        errors.push(
          `${l.a}${l.b}=${fmt(l.v)}（按别的长度算，图上是 ${fmt(
            (ratios[i] / ref) * l.v,
          )}）`,
        );
      }
    });
  }

  // 「长」「直角」「角」说到的边没画的话补上（实测 M2 漏画 AC、BC）
  const segOps = () =>
    ops.filter((o): o is Extract<Op, { t: "seg" }> => o.t === "seg");
  const scaleHint =
    Math.max(
      1e-9,
      ...Object.values(pts).map((p) =>
        Math.max(Math.abs(p[0]), Math.abs(p[1])),
      ),
    ) * 1e-3;
  const covered = (a: string, b: string) => {
    const pa = pts[a];
    const pb = pts[b];
    if (
      axes &&
      ((Math.abs(pa[1]) < scaleHint && Math.abs(pb[1]) < scaleHint) ||
        (Math.abs(pa[0]) < scaleHint && Math.abs(pb[0]) < scaleHint))
    ) {
      return true;
    }
    return segOps().some(
      (o) =>
        distToSegment(pa, pts[o.a], pts[o.b]) < scaleHint &&
        distToSegment(pb, pts[o.a], pts[o.b]) < scaleHint,
    );
  };
  const stepOfSeg = (a: string, b: string) => {
    const hit = segOps().filter(
      (o) =>
        distToSegment(pts[a], pts[o.a], pts[o.b]) < scaleHint &&
        distToSegment(pts[b], pts[o.a], pts[o.b]) < scaleHint,
    );
    return hit.length ? Math.min(...hit.map((o) => o.step)) : 0;
  };
  const implied: Op[] = [];
  for (const l of lengths) {
    if (!covered(l.a, l.b)) {
      implied.push({
        t: "seg",
        a: l.a,
        b: l.b,
        dash: false,
        implied: true,
        step: 0,
        group: l.group,
      });
    }
  }
  for (const o of ops) {
    if (o.t === "right" || o.t === "angle") {
      for (const e of [o.a, o.b]) {
        if (
          !covered(o.v, e) &&
          !implied.some(
            (i) =>
              i.t === "seg" &&
              ((i.a === o.v && i.b === e) || (i.a === e && i.b === o.v)),
          )
        ) {
          implied.push({
            t: "seg",
            a: o.v,
            b: e,
            dash: false,
            implied: true,
            step: o.step,
            group: o.group,
          });
        }
      }
    }
  }
  ops.push(...implied);
  // 直角、角跟着它的边：边是第 2 步才画的，符号也第 2 步画
  for (const o of ops) {
    if (o.t === "right" || o.t === "angle") {
      o.step = Math.max(o.step, stepOfSeg(o.v, o.a), stepOfSeg(o.v, o.b));
    }
  }

  // ── 坐标范围 ──
  const allPts = Object.values(pts);
  if (axes) {
    const ax = axes as {
      x: [number, number];
      y: [number, number];
      group: number;
    };
    for (const p of allPts) {
      ax.x = [Math.min(ax.x[0], p[0] - 0.5), Math.max(ax.x[1], p[0] + 0.5)];
      ax.y = [Math.min(ax.y[0], p[1] - 0.5), Math.max(ax.y[1], p[1] + 0.5)];
    }
    // 原点要在里面
    ax.x = [Math.min(ax.x[0], -0.5), Math.max(ax.x[1], 0.5)];
    ax.y = [Math.min(ax.y[0], -0.5), Math.max(ax.y[1], 0.5)];
  }
  const ax = axes as {
    x: [number, number];
    y: [number, number];
    group: number;
  } | null;
  if (!ax && ops.some((o) => o.t === "curve")) {
    errors.push("画函数图像要先写「坐标系 x=-3..6 y=-5..5」");
  }

  // ── 坐标轴上的点要在图像上 ──
  const curves = ops.filter(
    (o): o is Extract<Op, { t: "curve" }> => o.t === "curve",
  );
  if (ax && curves.length) {
    const yspan = ax.y[1] - ax.y[0];
    for (const [n, p] of Object.entries(pts)) {
      const onAxis = Math.abs(p[0]) < 1e-9 || Math.abs(p[1]) < 1e-9;
      if (!onAxis || (Math.abs(p[0]) < 1e-9 && Math.abs(p[1]) < 1e-9)) {
        continue;
      }
      const ok = curves.some((c) => {
        try {
          return Math.abs(c.f(p[0]) - p[1]) <= 0.01 * yspan;
        } catch {
          return false;
        }
      });
      checks.push({ what: `${n}(${fmt(p[0])}, ${fmt(p[1])}) 在图像上`, ok });
      if (!ok) {
        errors.push(`点 ${n}(${fmt(p[0])}, ${fmt(p[1])}) 不在图像上`);
      }
    }
  }

  // ── 世界坐标 → 像素 ──
  const MAXW = 440;
  const MAXH = 360;
  const PAD = 30;
  let wx0: number;
  let wx1: number;
  let wy0: number;
  let wy1: number;
  if (ax) {
    [wx0, wx1] = ax.x;
    [wy0, wy1] = ax.y;
  } else {
    const ext: P[] = [...allPts];
    for (const o of ops) {
      if (o.t === "circle") {
        const c = pts[o.c];
        ext.push([c[0] - o.r, c[1] - o.r], [c[0] + o.r, c[1] + o.r]);
      } else if (o.t === "xy") {
        ext.push(o.a, o.b);
      }
    }
    if (!ext.length) {
      ext.push([0, 0], [1, 1]);
    }
    wx0 = Math.min(...ext.map((p) => p[0]));
    wx1 = Math.max(...ext.map((p) => p[0]));
    wy0 = Math.min(...ext.map((p) => p[1]));
    wy1 = Math.max(...ext.map((p) => p[1]));
  }
  const ww = Math.max(wx1 - wx0, 1e-6);
  const wh = Math.max(wy1 - wy0, 1e-6);
  let sx = Math.min((MAXW - 2 * PAD) / ww, (MAXH - 2 * PAD) / wh);
  let sy = sx;
  if (ax) {
    // 坐标系两个方向差太多时分开缩放（例如 y 到 100、x 到 5）
    const fx = (MAXW - 2 * PAD) / ww;
    const fy = (MAXH - 2 * PAD) / wh;
    if (Math.max(fx, fy) / Math.min(fx, fy) > 3) {
      sx = fx;
      sy = fy;
    }
  }
  // 太小的图（只有一条线段）也别放得太大
  sx = Math.min(sx, 120);
  sy = Math.min(sy, 120);
  const T = (p: P): P => [PAD + (p[0] - wx0) * sx, PAD + (wy1 - p[1]) * sy];
  const px: Record<string, P> = {};
  for (const [n, p] of Object.entries(pts)) {
    px[n] = T(p);
  }

  // ── 画 ──
  const sk = new Sketch();
  const layerPen = (step: number, dash: boolean) =>
    dash ? dashed(step > 0 ? BLUE : INK) : ink(2, step > 0 ? BLUE : INK);
  const at = (o: Base, layer?: string) => {
    sk.group = o.group;
    sk.step = o.step;
    sk.layer = o.step > 0 ? layer : undefined;
  };

  if (ax) {
    sk.group = ax.group;
    sk.step = 0;
    sk.layer = undefined;
    const o = T([0, 0]);
    const left = T([wx0, 0]);
    const right = T([wx1, 0]);
    const bottom = T([0, wy0]);
    const top = T([0, wy1]);
    sk.path([add(left, [-10, 0]), add(right, [14, 0])], ink(1.6), {
      arrow: true,
    });
    sk.path([add(bottom, [0, 10]), add(top, [0, -14])], ink(1.6), {
      arrow: true,
    });
    sk.text(add(right, [16, 14]), "x", 18, INK);
    sk.text(add(top, [14, -10]), "y", 18, INK);
    if (
      !Object.entries(pts).some(
        ([, p]) => Math.abs(p[0]) < 1e-9 && Math.abs(p[1]) < 1e-9,
      )
    ) {
      sk.text(add(o, [-12, 13]), "O", 18, INK);
    }
  }

  const pathsForCurve = (o: Extract<Op, { t: "curve" }>) => {
    const lo = Math.max(o.lo ?? wx0, wx0);
    const hi = Math.min(o.hi ?? wx1, wx1);
    const N = 200;
    const runs: P[][] = [];
    let cur: P[] = [];
    const yMin = wy0 - 0.02 * wh;
    const yMax = wy1 + 0.02 * wh;
    let prev: number | null = null;
    for (let i = 0; i <= N; i++) {
      const x = lo + ((hi - lo) * i) / N;
      let y: number;
      try {
        y = o.f(x);
      } catch {
        y = NaN;
      }
      const ok =
        Number.isFinite(y) &&
        y >= yMin &&
        y <= yMax &&
        (prev === null || Math.abs(y - prev) < wh);
      if (ok) {
        cur.push(T([x, y]));
      } else if (cur.length) {
        runs.push(cur);
        cur = [];
      }
      prev = Number.isFinite(y) ? y : null;
    }
    if (cur.length) {
      runs.push(cur);
    }
    return runs.filter((r) => r.length >= 2);
  };

  const sorted = [...ops].sort((p, q) => p.group - q.group);
  const curvePx: P[][] = [];
  for (const o of sorted) {
    if (o.t === "seg") {
      at(o, `${o.a}${o.b}`);
      sk.path([px[o.a], px[o.b]], layerPen(o.step, o.dash));
    } else if (o.t === "xy") {
      at(o);
      const clampY = (p: P): P => [p[0], Math.max(wy0, Math.min(wy1, p[1]))];
      sk.path([T(clampY(o.a)), T(clampY(o.b))], layerPen(o.step, o.dash));
    } else if (o.t === "circle") {
      at(o, `⊙${o.c}`);
      sk.path(circlePts(px[o.c], o.r * sx, 72), layerPen(o.step, o.dash));
    } else if (o.t === "curve") {
      at(o, "图像");
      for (const run of pathsForCurve(o)) {
        sk.path(run, {
          ...layerPen(o.step, o.dash),
          width: o.step > 0 ? 3 : 2,
        });
        curvePx.push(run);
      }
    }
  }
  // 符号画在线上面
  for (const o of sorted) {
    if (o.t === "right") {
      at(o, angleName(o.v, o.a, o.b));
      const s = Math.min(
        12,
        dist(px[o.v], px[o.a]) / 3,
        dist(px[o.v], px[o.b]) / 3,
      );
      sk.path(
        rightMark(px[o.v], px[o.a], px[o.b], s),
        ink(1.5, o.step > 0 ? BLUE : INK),
      );
    } else if (o.t === "angle") {
      at(o, angleName(o.v, o.a, o.b));
      const r = Math.min(
        24,
        dist(px[o.v], px[o.a]) / 3,
        dist(px[o.v], px[o.b]) / 3,
      );
      sk.path(
        angleArc(px[o.v], px[o.a], px[o.b], r),
        ink(1.5, o.step > 0 ? BLUE : INK),
      );
      if (o.deg !== null) {
        const d = bisector(px[o.v], px[o.a], px[o.b]);
        const txt = `${fmt(o.deg)}°`;
        sk.text(
          add(px[o.v], mul(d, r + 8 + textWidth(txt, 16) / 2)),
          txt,
          16,
          o.step > 0 ? BLUE : INK,
        );
      }
    }
  }

  // ── 点名：放在没有线的方向，彼此不挡 ──
  const usedBy: Record<string, { step: number; group: number }> = {};
  const touch = (n: string, o: Base) => {
    const u = usedBy[n];
    if (!u || o.step < u.step || (o.step === u.step && o.group < u.group)) {
      usedBy[n] = { step: o.step, group: o.group };
    }
  };
  for (const o of ops) {
    if (o.t === "seg") {
      touch(o.a, o);
      touch(o.b, o);
    } else if (o.t === "circle") {
      touch(o.c, o);
    } else if (o.t === "right" || o.t === "angle") {
      touch(o.v, o);
    }
  }
  const centroid: P = allPts.length
    ? mul(
        Object.values(px).reduce((s, p) => add(s, p), [0, 0] as P),
        1 / allPts.length,
      )
    : [0, 0];
  const linePairs: [P, P][] = [];
  for (const p of sk.prims) {
    if (p.kind === "path") {
      for (let i = 0; i + 1 < p.pts.length; i++) {
        linePairs.push([p.pts[i], p.pts[i + 1]]);
      }
    }
  }
  const boxes: { c: P; hw: number; hh: number }[] = sk.prims
    .filter((p) => p.kind === "text")
    .map((p) => {
      const t = p as Extract<typeof p, { kind: "text" }>;
      return { c: t.at, hw: textWidth(t.text, t.size) / 2, hh: t.size / 2 };
    });
  const names = Object.keys(pts).sort((a, b) => {
    const ua = usedBy[a] ?? { step: ptStep[a], group: ptGroup[a] };
    const ub = usedBy[b] ?? { step: ptStep[b], group: ptGroup[b] };
    return ua.step - ub.step || ua.group - ub.group;
  });
  for (const n of names) {
    const p = px[n];
    const label = labelText[n] ?? n;
    const size = 18;
    const hw = textWidth(label, size) / 2 + 1;
    const hh = size / 2;
    // 已经有线的方向
    const occ: P[] = [];
    for (const [a, b] of linePairs) {
      if (distToSegment(p, a, b) < 2) {
        const da = dist(p, a);
        const db = dist(p, b);
        if (da > 3) {
          occ.push(unit(sub(a, p)));
        }
        if (db > 3) {
          occ.push(unit(sub(b, p)));
        }
      }
    }
    const out = unit(sub(p, centroid));
    let best: P = [0, -1];
    let bestScore = -Infinity;
    for (let k = 0; k < 16; k++) {
      const a = (k * Math.PI * 2) / 16;
      const d: P = [Math.cos(a), Math.sin(a)];
      const gap = occ.length
        ? Math.min(
            ...occ.map(
              (o) =>
                (Math.acos(Math.max(-1, Math.min(1, dot(o, d)))) * 180) /
                Math.PI,
            ),
          )
        : 90;
      const reach = Math.abs(d[0]) * hw + Math.abs(d[1]) * hh + 4;
      const c = add(p, mul(d, reach));
      let score = Math.min(gap, 70) + 20 * dot(d, out);
      if (n === "O" && ax) {
        score += 30 * dot(d, unit([-1, 1]));
      }
      if (linePairs.some(([a, b]) => segmentHitsBox(a, b, c, hw - 1, hh - 1))) {
        score -= 200;
      }
      if (
        boxes.some(
          (b) =>
            Math.abs(b.c[0] - c[0]) < b.hw + hw &&
            Math.abs(b.c[1] - c[1]) < b.hh + hh,
        )
      ) {
        score -= 300;
      }
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    const u = usedBy[n] ?? { step: ptStep[n], group: ptGroup[n] };
    sk.group = u.group;
    sk.step = Math.max(u.step, ptStep[n]);
    sk.layer = sk.step > 0 ? n : undefined;
    if (
      ax &&
      !(n === "O" && Math.abs(pts[n][0]) < 1e-9 && Math.abs(pts[n][1]) < 1e-9)
    ) {
      sk.path(circlePts(p, 2.4, 10), ink(3, sk.step > 0 ? BLUE : INK));
    }
    sk.text(best, label, size, sk.step > 0 ? BLUE : INK);
    boxes.push({ c: best, hw, hh });
    sk.anchors[n] = { kind: "point", at: p };
  }

  // ── 锚点：线段（含被别的线段盖住的子线段，如 AD）、角、圆 ──
  const keys = Object.keys(pts);
  for (let i = 0; i < keys.length; i++) {
    for (let j = 0; j < keys.length; j++) {
      if (i !== j && covered(keys[i], keys[j])) {
        sk.anchors[`${keys[i]}${keys[j]}`] = {
          kind: "segment",
          a: px[keys[i]],
          b: px[keys[j]],
        };
      }
    }
  }
  for (const o of ops) {
    if (o.t === "right" || o.t === "angle") {
      const an = {
        kind: "angle" as const,
        at: px[o.v],
        a: px[o.a],
        b: px[o.b],
      };
      sk.anchors[angleName(o.v, o.a, o.b)] = an;
      sk.anchors[angleName(o.v, o.b, o.a)] = an;
    } else if (o.t === "circle") {
      sk.anchors[`⊙${o.c}`] = { kind: "circle", at: px[o.c], r: o.r * sx };
    }
  }
  // 三条边都在图上的三角形（△AOB：讲面积时描一圈）
  const area2 = (a: P, b: P, c: P) =>
    Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  const big = Math.max(1e-9, scaleHint * 1e3) ** 2 * 1e-4;
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      for (let k = j + 1; k < keys.length; k++) {
        const [a, b, c] = [keys[i], keys[j], keys[k]];
        if (
          covered(a, b) &&
          covered(b, c) &&
          covered(a, c) &&
          area2(pts[a], pts[b], pts[c]) > big
        ) {
          sk.anchors[`△${a}${b}${c}`] = {
            kind: "path",
            parts: [[px[a], px[b], px[c], px[a]]],
            at: mul(add(add(px[a], px[b]), px[c]), 1 / 3),
          };
        }
      }
    }
  }
  // 几何图：两条画出来的线在一个点相交就有角（∠ACB 没写「直角」语句也能标直角）
  if (!ax) {
    const drawn = (a: string, b: string) =>
      segOps().some(
        (o) =>
          distToSegment(pts[a], pts[o.a], pts[o.b]) < scaleHint &&
          distToSegment(pts[b], pts[o.a], pts[o.b]) < scaleHint,
      );
    for (const v of keys) {
      const ends = keys.filter((x) => x !== v && drawn(v, x));
      for (let i = 0; i < ends.length; i++) {
        for (let j = i + 1; j < ends.length; j++) {
          // 两边的点按字母排（∠ACB，不写 ∠BCA）
          const [x, y] = [ends[i], ends[j]].sort();
          const deg = angleAt(pts[v], pts[x], pts[y]);
          const name = angleName(v, x, y);
          if (
            deg > 1 &&
            deg < 179 &&
            !sk.anchors[name] &&
            !sk.anchors[angleName(v, y, x)]
          ) {
            sk.anchors[name] = { kind: "angle", at: px[v], a: px[x], b: px[y] };
          }
        }
      }
    }
  }
  // 函数图像在 x 轴下方、上方的部分（讲「y<0 时」用荧光笔描出来）；只有一条图像时才有
  if (ax && curves.length === 1) {
    const c = curves[0];
    const lo = Math.max(c.lo ?? wx0, wx0);
    const hi = Math.min(c.hi ?? wx1, wx1);
    const parts: Record<"below" | "above", P[][]> = { below: [], above: [] };
    let cur: P[] = [];
    let sign = 0;
    let prev: P | null = null;
    const flush = () => {
      if (cur.length >= 2 && sign !== 0) {
        parts[sign < 0 ? "below" : "above"].push(cur);
      }
      cur = [];
    };
    const N = 240;
    for (let i = 0; i <= N; i++) {
      const x = lo + ((hi - lo) * i) / N;
      let y: number;
      try {
        y = c.f(x);
      } catch {
        y = NaN;
      }
      if (!Number.isFinite(y) || y < wy0 || y > wy1) {
        flush();
        sign = 0;
        prev = null;
        continue;
      }
      const sg = y < 0 ? -1 : y > 0 ? 1 : 0;
      if (prev && sg !== 0 && sign !== 0 && sg !== sign) {
        // 过 x 轴：在交点处断开，两边都画到 x 轴上
        const xz = prev[0] + ((x - prev[0]) * prev[1]) / (prev[1] - y);
        cur.push(T([xz, 0]));
        flush();
        cur.push(T([xz, 0]));
      }
      if (sg !== 0) {
        sign = sg;
      }
      cur.push(T([x, y]));
      prev = [x, y];
    }
    flush();
    const longest = (ps: P[][]) =>
      ps.reduce((a, b) => (b.length > a.length ? b : a));
    if (parts.below.length) {
      const l = longest(parts.below);
      sk.anchors["x轴下方"] = {
        kind: "path",
        parts: parts.below,
        at: l[Math.floor(l.length / 2)],
      };
    }
    if (parts.above.length) {
      const l = longest(parts.above);
      sk.anchors["x轴上方"] = {
        kind: "path",
        parts: parts.above,
        at: l[Math.floor(l.length / 2)],
      };
    }
  }

  // 量出实际外框，挪到 (8, 8) 开始
  const extent: P[] = [];
  for (const p of sk.prims) {
    if (p.kind === "path") {
      extent.push(...p.pts);
    } else {
      const w = textWidth(p.text, p.size) / 2;
      extent.push(
        [p.at[0] - w, p.at[1] - p.size / 2],
        [p.at[0] + w, p.at[1] + p.size / 2],
      );
    }
  }
  const b = extent.length ? bbox(extent) : { x0: 0, y0: 0, x1: 0, y1: 0 };
  shiftPrims(sk.prims, sk.anchors, [8 - b.x0, 8 - b.y0]);

  return {
    kind: ax ? "函数" : "几何",
    w: Math.ceil(b.x1 - b.x0 + 16),
    h: Math.ceil(b.y1 - b.y0 + 16),
    prims: sk.prims,
    anchors: sk.anchors,
    checks,
    errors,
    ignored,
    directions: {},
    world: pts,
  };
};
