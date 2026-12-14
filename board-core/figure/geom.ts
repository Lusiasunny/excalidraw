/** 图用到的平面几何小工具：向量、垂足、交点、弧、粉笔圈、直角符号、箭头 */
import type { P } from "./types.js";

export const add = (a: P, b: P): P => [a[0] + b[0], a[1] + b[1]];
export const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1]];
export const mul = (a: P, k: number): P => [a[0] * k, a[1] * k];
export const dot = (a: P, b: P) => a[0] * b[0] + a[1] * b[1];
export const len = (a: P) => Math.hypot(a[0], a[1]);
export const dist = (a: P, b: P) => len(sub(a, b));
export const unit = (a: P): P => {
  const l = len(a);
  return l > 1e-12 ? mul(a, 1 / l) : [0, 0];
};
export const lerp = (a: P, b: P, t: number): P => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
];
export const rot = (v: P, deg: number): P => {
  const r = (deg * Math.PI) / 180;
  return [
    v[0] * Math.cos(r) - v[1] * Math.sin(r),
    v[0] * Math.sin(r) + v[1] * Math.cos(r),
  ];
};
/** 左手法线（y 向下的坐标里是「逆时针转 90°」看起来的那一边） */
export const normal = (v: P): P => [v[1], -v[0]];

/** 点 p 在直线 ab 上的垂足 */
export const foot = (p: P, a: P, b: P): P => {
  const ab = sub(b, a);
  const d = dot(ab, ab);
  if (d < 1e-12) {
    return a;
  }
  return add(a, mul(ab, dot(sub(p, a), ab) / d));
};

/** 直线 ab 与 cd 的交点；平行返回 null */
export const intersect = (a: P, b: P, c: P, d: P): P | null => {
  const r = sub(b, a);
  const s = sub(d, c);
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-12) {
    return null;
  }
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den;
  return add(a, mul(r, t));
};

/** ∠AVB 的度数（0–180） */
export const angleAt = (v: P, a: P, b: P) => {
  const u = sub(a, v);
  const w = sub(b, v);
  const c = dot(u, w) / (len(u) * len(w) || 1);
  return (Math.acos(Math.max(-1, Math.min(1, c))) * 180) / Math.PI;
};

/** 圆弧上的点，角度按屏幕方向（y 向下时顺时针为正） */
export const arcPts = (
  c: P,
  r: number,
  a0: number,
  a1: number,
  n = 32,
): P[] => {
  const out: P[] = [];
  for (let i = 0; i <= n; i++) {
    const a = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180;
    out.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
  }
  return out;
};

export const circlePts = (c: P, r: number, n = 48) => arcPts(c, r, 0, 360, n);

/** 粉笔圈：比整圈多画一点，起笔和收笔错开，像老师随手一圈 */
export const ring = (c: P, rx: number, ry = rx * 0.85): P[] => {
  const out: P[] = [];
  const n = 44;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const a = ((-120 + 400 * t) * Math.PI) / 180;
    const k = 1 + 0.12 * t;
    out.push([c[0] + rx * k * Math.cos(a), c[1] + ry * k * Math.sin(a)]);
  }
  return out;
};

/** 直角符号：在顶点 v 处、沿 v→a 和 v→b 两个方向各走 s */
export const rightMark = (v: P, a: P, b: P, s = 12): P[] => {
  const u1 = mul(unit(sub(a, v)), s);
  const u2 = mul(unit(sub(b, v)), s);
  return [add(v, u1), add(add(v, u1), u2), add(v, u2)];
};

/** ∠AVB 的角弧（半径 r），从 VA 转到 VB 走较小的那一边 */
export const angleArc = (v: P, a: P, b: P, r = 22): P[] => {
  let a0 = (Math.atan2(a[1] - v[1], a[0] - v[0]) * 180) / Math.PI;
  let a1 = (Math.atan2(b[1] - v[1], b[0] - v[0]) * 180) / Math.PI;
  let d = a1 - a0;
  while (d > 180) {
    d -= 360;
  }
  while (d < -180) {
    d += 360;
  }
  a1 = a0 + d;
  if (a1 < a0) {
    [a0, a1] = [a1, a0];
  }
  return arcPts(v, r, a0, a1, 16);
};

/** 角平分线方向（单位向量），用来放角的标注 */
export const bisector = (v: P, a: P, b: P): P =>
  unit(add(unit(sub(a, v)), unit(sub(b, v))));

/** 点到线段的距离 */
export const distToSegment = (p: P, a: P, b: P) => {
  const ab = sub(b, a);
  const d = dot(ab, ab);
  const t = d < 1e-12 ? 0 : Math.max(0, Math.min(1, dot(sub(p, a), ab) / d));
  return dist(p, add(a, mul(ab, t)));
};

/** 线段 ab 和矩形（中心 c、半宽 hw、半高 hh）是否相交（用来让文字避开线条） */
export const segmentHitsBox = (a: P, b: P, c: P, hw: number, hh: number) => {
  // 采样足够密就够用（标注文字很小）
  const n = Math.max(2, Math.ceil(dist(a, b) / 3));
  for (let i = 0; i <= n; i++) {
    const p = lerp(a, b, i / n);
    if (Math.abs(p[0] - c[0]) <= hw && Math.abs(p[1] - c[1]) <= hh) {
      return true;
    }
  }
  return false;
};

export const bbox = (pts: P[]) => {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of pts) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  return { x0, y0, x1, y1 };
};
