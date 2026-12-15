/**
 * 数学图和题目、答案对一下。内核只查图程序自己写的条件，查不出「图程序自己没错、但和题目不一样」：
 * 12-15 手机测试 M4 题目说 ∠ABC=30°，模型写「角 A B C 30」（顶点在前读成 ∠BAC）又按这个算了 C 的位置，
 * 30° 画在了 A 处，AC 成了长边，检查全过；M1 原图只有抛物线，模型自己连了 AC、BC、AD、BD、CD 五条线段。
 *
 * - figureConflicts：题目写了度数的角、题目给的长度、答案里的长度，按图上的比例量出来要对得上；
 *   对不上的发回给模型改图。
 * - pruneSegments：函数图里点和点之间的线段，题目和识题的图描述里都没说到就不画（直接从图程序里删掉）。
 * - prunePoints：函数图里题目、图描述、讲解里都没出现的点（模型自己加的），连同用到它的语句一起删掉。
 * - addCircles：题目说到 ⊙O、图程序没写「圆 O」（只写了「点 C 圆上 O」）就补上这个圆。
 * - repairAngles：题目给的角对不上、角的一边是「圆上」的点，就把这个点沿圆挪到角对上的位置（不再调模型）。
 */

import { angleAt } from "../figure/geom.js";

import { numericValue } from "./verify.js";

import type { Anchor, BuiltFigure, P } from "../figure/types.js";

const plain = (s: string) =>
  s
    .replace(/\$/g, " ")
    .replace(/\\angle\s*/g, "∠")
    .replace(/\\triangle\s*/g, "△")
    .replace(/\^\s*\{?\s*\\circ\s*\}?/g, "°")
    .replace(/\\circ/g, "°")
    .replace(/(\d)\s*度/g, "$1°")
    .replace(/＝/g, "=");

const NAME = "[A-Z][0-9'′]*";

const fmt = (v: number) => String(Math.round(v * 100) / 100);

/** 题目里写了度数的角「∠ABC = 30°」 */
const ANGLE_GIVEN = new RegExp(
  `∠\\s*(${NAME})(${NAME})(${NAME})\\s*=\\s*(\\d+(?:\\.\\d+)?)\\s*°`,
  "g",
);

const degOf = (a: Anchor) =>
  a.kind === "angle" ? angleAt(a.at, a.a, a.b) : NaN;

/** 题目里给的长度：「AC = 3」「AB = AC = 5」「AC = 6 cm」；「AB = 2BC」「AB = 2x」不算 */
const givenLengths = (t: string) => {
  const out: { a: string; b: string; v: number }[] = [];
  const re = new RegExp(
    `((?:(?<![A-Z∠△⊙])${NAME}${NAME}(?![A-Z])\\s*=\\s*)+)(\\d+(?:\\.\\d+)?)(?:\\s*(?:cm|mm|dm|km|m)(?![A-Za-z]))?(?![\\d.A-Za-z(（√])`,
    "g",
  );
  for (const m of t.matchAll(re)) {
    for (const nm of m[1].matchAll(new RegExp(`(${NAME})(${NAME})`, "g"))) {
      out.push({ a: nm[1], b: nm[2], v: Number(m[2]) });
    }
  }
  return out;
};

export const figureConflicts = (
  fig: BuiltFigure,
  problem: string,
  answers: string[],
): string[] => {
  const w = fig.world;
  if (!Object.keys(w).length) {
    return [];
  }
  const t = plain(problem);
  const errs: string[] = [];

  // ── 题目写了度数的角 ──
  for (const m of t.matchAll(ANGLE_GIVEN)) {
    const [, a, v, b, d] = m;
    if (!w[a] || !w[v] || !w[b]) {
      continue;
    }
    const got = angleAt(w[v], w[a], w[b]);
    if (Math.abs(got - Number(d)) > 1) {
      errs.push(
        `题目说 ∠${a}${v}${b}=${d}°（顶点是 ${v}），图上 ∠${a}${v}${b} 是 ${fmt(
          got,
        )}°；图程序里 ${v} 处的角写「角 ${v} ${a} ${b} ${d}」，并改点的位置让 ${v} 处是 ${d}°`,
      );
    }
  }
  // 「∠B = 30°」：几何图里顶点 B 处只有一个角时才查
  if (fig.kind === "几何") {
    for (const m of t.matchAll(
      new RegExp(
        `∠\\s*(${NAME})(?![A-Z])\\s*=\\s*(\\d+(?:\\.\\d+)?)\\s*°`,
        "g",
      ),
    )) {
      const [, v, d] = m;
      const degs = new Set(
        Object.entries(fig.anchors)
          .filter(
            ([k, a]) =>
              k.startsWith("∠") &&
              a.kind === "angle" &&
              (k.slice(1).match(new RegExp(NAME, "g")) ?? [])[1] === v,
          )
          .map(([, a]) => Math.round(degOf(a))),
      );
      if (degs.size === 1) {
        const got = [...degs][0];
        if (Math.abs(got - Number(d)) > 1) {
          errs.push(`题目说 ∠${v}=${d}°，图上 ∠${v} 是 ${got}°`);
        }
      }
    }
  }

  // ── 长度：函数图按坐标量；几何图按题目给的长度定比例（没给长度就不查） ──
  const dist = (p: P, q: P) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  const given = givenLengths(t).filter((l) => w[l.a] && w[l.b]);
  let k: number | null = null;
  if (fig.kind === "函数") {
    k = 1;
  } else if (given.length) {
    const ratios = given
      .map((l) => l.v / dist(w[l.a], w[l.b]))
      .filter((r) => Number.isFinite(r) && r > 0)
      .sort((p, q) => p - q);
    k = ratios.length ? ratios[Math.floor(ratios.length / 2)] : null;
  }
  if (k === null) {
    return errs;
  }
  const off = (got: number, v: number) =>
    Math.abs(got - v) > 0.02 * Math.max(1, Math.abs(v));
  for (const l of given) {
    const got = dist(w[l.a], w[l.b]) * k;
    if (off(got, l.v)) {
      errs.push(
        `题目说 ${l.a}${l.b}=${fmt(l.v)}，按图上的比例 ${l.a}${l.b} 是 ${fmt(
          got,
        )}`,
      );
    }
  }
  for (const ans of answers) {
    for (const m of plain(ans).matchAll(
      new RegExp(
        `(?<![A-Z∠△⊙])(${NAME})(${NAME})(?![A-Z])\\s*=\\s*([^，,；;=]+)`,
        "g",
      ),
    )) {
      const [, a, b, raw] = m;
      const v = numericValue(raw);
      if (!w[a] || !w[b] || v === null) {
        continue;
      }
      const got = dist(w[a], w[b]) * k;
      if (off(got, v)) {
        errs.push(
          `答案 ${a}${b}=${raw.trim()}（约 ${fmt(
            v,
          )}），按图上的比例量出来是 ${fmt(got)}`,
        );
      }
    }
  }
  return errs;
};

/** 文字里说到的线段：「AC」「连接 BD」「△AOB」的三条边、「四边形 ABCD」的四条边 */
const saidPairs = (text: string) => {
  const pairs = new Set<string>();
  const t = plain(text);
  for (const m of t.matchAll(
    /(?<![A-Za-z])((?:[A-Z][0-9'′]*){2,})(?![a-z])/g,
  )) {
    const ps = m[1].match(new RegExp(NAME, "g")) ?? [];
    for (let i = 0; i + 1 < ps.length; i++) {
      pairs.add(ps[i] + ps[i + 1]);
      pairs.add(ps[i + 1] + ps[i]);
    }
    if (ps.length >= 3) {
      pairs.add(ps[ps.length - 1] + ps[0]);
      pairs.add(ps[0] + ps[ps.length - 1]);
    }
  }
  return pairs;
};

export const pruneSegments = (
  program: string,
  said: string,
): { program: string; dropped: string[] } => {
  const lines = program.split(/\r?\n/);
  if (!lines.some((l) => /^\s*坐标系/.test(l))) {
    return { program, dropped: [] };
  }
  const ok = saidPairs(said);
  const dropped: string[] = [];
  const kept = lines.filter((l) => {
    const m = new RegExp(
      `^\\s*(?:线段|虚线)\\s+(${NAME})\\s*(${NAME})\\s*$`,
    ).exec(l);
    if (!m || ok.has(m[1] + m[2])) {
      return true;
    }
    dropped.push(`${m[1]}${m[2]}`);
    return false;
  });
  return { program: kept.join("\n"), dropped };
};

/**
 * 「长」只能写题目给的长度（提示词里写了，模型不总照做）：数值在题目里没出现过的「长」删掉。
 * 「长」不画出来，只用来查比例，删掉不改图；答案的长度另由 figureConflicts 按题目给的长度量。
 * 12-15 预览手机 M4：模型两次都写了「长 A B 6」「长 B C 5.2」（答案），和题目给的 AC=3 比例对不上，
 * 内核报错，图退回照片，直角标不上。值写成式子（「长 A B 2*sqrt(3)」）的不动。
 */
export const pruneLengths = (
  program: string,
  problem: string,
): { program: string; dropped: string[] } => {
  const nums = (plain(problem).match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  const dropped: string[] = [];
  const kept = program.split(/\r?\n/).filter((l) => {
    const m = /^\s*长\s+(.+)$/.exec(l);
    if (!m) {
      return true;
    }
    const toks = m[1].trim().split(/\s+/);
    const vi = toks.findIndex((t) =>
      /^\d+(?:\.\d+)?(?:cm|mm|dm|km|m)?$/.test(t),
    );
    if (vi < 0) {
      return true;
    }
    const v = parseFloat(toks[vi]);
    if (nums.some((n) => Math.abs(n - v) < 1e-9)) {
      return true;
    }
    dropped.push(`${toks.filter((_, i) => i !== vi).join("")}=${toks[vi]}`);
    return false;
  });
  return { program: kept.join("\n"), dropped };
};

/** 文字里说到的点名：「D(1, -4)」的 D，「AB」拆成 A、B */
const saidPoints = (text: string) => {
  const out = new Set<string>();
  for (const m of plain(text).matchAll(
    /(?<![A-Za-z])((?:[A-Z][0-9'′]*)+)(?![a-z])/g,
  )) {
    for (const n of m[1].match(new RegExp(NAME, "g")) ?? []) {
      out.add(n);
    }
  }
  return out;
};

/** 一行图程序用到的点名（第一个词是语句名，不算） */
const namesIn = (line: string) =>
  line
    .trim()
    .split(/\s+/)
    .slice(1)
    .flatMap((tok) => {
      const t = tok.replace(/^[∠△⊙]/, "");
      const parts = t.match(new RegExp(NAME, "g"));
      return parts && parts.join("") === t ? parts : [];
    });

/**
 * 函数图里模型自己加的点：题目、识题的图描述、图上的字、讲解里都没出现过，就连同用到它的语句一起删掉
 * （原点 O 不删）。12-15 第 5 轮 M1 模型加了「点 M 1 0」（对称轴和 x 轴的交点）和「直角 M D C」，
 * 两次都过不了检查，图退回照片，4 个标注全丢。
 */
export const prunePoints = (
  program: string,
  said: string,
): { program: string; dropped: string[] } => {
  let lines = program.split(/\r?\n/);
  if (!lines.some((l) => /^\s*坐标系/.test(l))) {
    return { program, dropped: [] };
  }
  const ok = saidPoints(said);
  ok.add("O");
  const defRe = new RegExp(`^\\s*点\\s+(${NAME})(?=\\s)`);
  const gone = new Set<string>();
  for (const l of lines) {
    const n = defRe.exec(l)?.[1];
    if (n && !ok.has(n)) {
      gone.add(n);
    }
  }
  if (!gone.size) {
    return { program, dropped: [] };
  }
  // 由删掉的点定义出来的点也删（「点 N 中点 M D」）
  for (let changed = true; changed; ) {
    changed = false;
    lines = lines.filter((l) => {
      if (!namesIn(l).some((n) => gone.has(n))) {
        return true;
      }
      const n = defRe.exec(l)?.[1];
      if (n && !gone.has(n)) {
        gone.add(n);
        changed = true;
      }
      return false;
    });
  }
  return { program: lines.join("\n"), dropped: [...gone] };
};

/**
 * 题目说到 ⊙O，图程序却没写「圆 O」：补一行「圆 O C」（过圆上的点 C）。
 * 12-15 实测 M4 一半的图只写了「点 C 圆上 O r=3 角=60」没画圆。只看题目里的 ⊙，
 * 模型拿「圆上」当极坐标摆点（题目没有圆）时不补。
 */
export const addCircles = (
  program: string,
  said: string,
): { program: string; added: string[] } => {
  const t = plain(said);
  const lines = program.split(/\r?\n/);
  const added: string[] = [];
  const centers = new Set(
    [...t.matchAll(new RegExp(`⊙\\s*(${NAME})`, "g"))].map((m) => m[1]),
  );
  for (const o of centers) {
    if (lines.some((l) => new RegExp(`^\\s*圆\\s+${o}(?:\\s|$)`).test(l))) {
      continue;
    }
    if (!lines.some((l) => new RegExp(`^\\s*点\\s+${o}\\s`).test(l))) {
      continue;
    }
    // 过哪个点：图程序里「点 C 圆上 O」的 C，没有就看题目「C 在 ⊙O 上」「AB 是 ⊙O 的直径」
    const onRe = new RegExp(`^\\s*点\\s+(${NAME})\\s+圆上\\s+${o}(?:\\s|$)`);
    const onLine = lines.find((l) => onRe.test(l));
    const p =
      (onLine && onRe.exec(onLine)?.[1]) ??
      (new RegExp(`(${NAME})\\s*在\\s*⊙\\s*${o}\\s*上`).exec(t) ??
        new RegExp(`(${NAME})${NAME}\\s*(?:是|为)\\s*⊙\\s*${o}\\s*的直径`).exec(
          t,
        ))?.[1];
    if (!p || !lines.some((l) => new RegExp(`^\\s*点\\s+${p}\\s`).test(l))) {
      continue;
    }
    const step = onLine?.match(/第\s*\d+\s*步/)?.[0];
    lines.push(`圆 ${o} ${p}${step ? ` ${step}` : ""}`);
    added.push(`⊙${o}`);
  }
  return { program: lines.join("\n"), added };
};

/** 圆上的点 p（圆心 c、半径 r）转到几度时，顶点 v 处、另一边是 q 的角等于 deg；取离原来位置最近的解 */
const solveOnCircle = (
  c: P,
  r: number,
  from: number,
  v: P,
  q: P,
  deg: number,
): number | null => {
  const f = (t: number) => {
    const rad = (t * Math.PI) / 180;
    return (
      angleAt(v, [c[0] + r * Math.cos(rad), c[1] + r * Math.sin(rad)], q) - deg
    );
  };
  const roots: number[] = [];
  for (let t = 0; t < 360; t += 0.5) {
    let [lo, hi] = [t, t + 0.5];
    let [flo, fhi] = [f(lo), f(hi)];
    if (!Number.isFinite(flo) || !Number.isFinite(fhi) || flo * fhi > 0) {
      continue;
    }
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      const fm = f(mid);
      if (flo * fm <= 0) {
        [hi, fhi] = [mid, fm];
      } else {
        [lo, flo] = [mid, fm];
      }
    }
    const t0 = (lo + hi) / 2;
    if (Math.abs(f(t0)) < 0.01) {
      roots.push(t0);
    }
  }
  const gap = (t: number) => {
    const g = Math.abs(t - from) % 360;
    return Math.min(g, 360 - g);
  };
  roots.sort((x, y) => gap(x) - gap(y));
  return roots.length ? roots[0] : null;
};

/**
 * 题目写了度数的角对不上、角的一边端点是「点 C 圆上 O …」：把 C 沿圆挪到角对上的位置。
 * 12-15 M4：模型把「∠ABC = 30°」写成「角 A B C 30」（图程序里是 A 处的角），C 放在了 B 那边，
 * 把错误发回去三次都改不对；圆上的点只有一个自由度，程序直接解出来。
 * 「角 A B C 30」这行不用改：内核按度数认读法，C 挪对以后它自己读成 B 处的角。
 */
export const repairAngles = (
  program: string,
  fig: BuiltFigure,
  problem: string,
): { program: string; moved: string[] } | null => {
  const w: Record<string, P> = { ...fig.world };
  const lines = program.split(/\r?\n/);
  const moved: string[] = [];
  for (const m of plain(problem).matchAll(ANGLE_GIVEN)) {
    const [, a, v, b, d] = m;
    if (!w[a] || !w[v] || !w[b]) {
      continue;
    }
    const deg = Number(d);
    if (Math.abs(angleAt(w[v], w[a], w[b]) - deg) <= 1) {
      continue;
    }
    for (const [p, q] of [
      [a, b],
      [b, a],
    ]) {
      const i = lines.findIndex((l) =>
        new RegExp(`^\\s*点\\s+${p}\\s+圆上\\s`).test(l),
      );
      const o = i < 0 ? null : /圆上\s+(\S+)/.exec(lines[i])?.[1];
      if (!o || !w[o]) {
        continue;
      }
      const r = Math.hypot(w[p][0] - w[o][0], w[p][1] - w[o][1]);
      const from =
        (Math.atan2(w[p][1] - w[o][1], w[p][0] - w[o][0]) * 180) / Math.PI;
      const t = r > 1e-9 ? solveOnCircle(w[o], r, from, w[v], w[q], deg) : null;
      if (t === null) {
        continue;
      }
      const step = lines[i].match(/第\s*\d+\s*步/)?.[0];
      const deg2 = Math.round(t * 100) / 100;
      lines[i] = `点 ${p} 圆上 ${o} r=${
        Math.round(r * 10000) / 10000
      } 角=${deg2}${step ? ` ${step}` : ""}`;
      const rad = (deg2 * Math.PI) / 180;
      w[p] = [w[o][0] + r * Math.cos(rad), w[o][1] + r * Math.sin(rad)];
      moved.push(`${p}（按 ∠${a}${v}${b}=${d}°）`);
      break;
    }
  }
  return moved.length ? { program: lines.join("\n"), moved } : null;
};
