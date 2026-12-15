/**
 * 板书一行字 → 一笔一笔的折线（技术方案 4.1、第 6 节）。纯计算，浏览器里再把每一笔变成 freedraw 元素。
 *
 * - 一行先按 $...$ 切开：公式外面是文字；公式里简单的（AB = 10、∠ACB = 90°、R₁、CO₂）换成符号当文字写，
 *   复杂的（分式、根式、带条件的化学方程式）交给 MathJax 排成图片（tex 段）。
 * - 文字：汉字用笔画中线（服务端随课返回），字母数字符号用 Pebble 骨架和 symbols.ts；
 *   都没有的字记成 fallback，浏览器用手写字体的文字元素补上。
 * - 断行（产品需求 C7）：标点不在行首，「CD」「4.8」「R₁」「KMnO₄」这样的串不拆，公式整体不拆。
 * 坐标：一行的左上角为原点，x 向右、y 向下；size 是字号（场景单位）。
 */

import pebbleData from "./pebble-skeleton.json";
import { scriptGlyph, SYMBOLS } from "./symbols";

import type { Glyph } from "./symbols";

type Pt = [number, number];

const PEBBLE = pebbleData as unknown as {
  upm: number;
  space: number;
  glyphs: Record<string, Glyph>;
};
const BASE_GLYPHS: Record<string, Glyph> = { ...PEBBLE.glyphs, ...SYMBOLS };

/** 全角标点换成 Pebble 里有的半角 */
const NORMALIZE: Record<string, string> = {
  "：": ":",
  "，": ",",
  "。": ".",
  "（": "(",
  "）": ")",
  "＝": "=",
  "−": "-",
  "–": "-",
  "—": "-",
  "；": ";",
  "？": "?",
  "！": "!",
  "“": '"',
  "”": '"',
  "～": "~",
  "＋": "+",
  "＜": "<",
  "＞": ">",
  "％": "%",
  Ω: "Ω",
  ω: "Ω",
};

/** 中文标点占得比半角宽：，；：？！靠左写，（）居中 */
const WIDE_LEFT = new Set([..."，；：？！、"]);
const WIDE_MID = new Set([..."（）"]);
const shift = (g: Glyph, dx: number, adv: number): Glyph => ({
  adv,
  strokes: g.strokes.map((st) =>
    st.map(([x, y]) => [x + dx, y] as [number, number]),
  ),
});
/** 句号是小圆圈，顿号是一点 */
const CN_MARKS: Record<string, Glyph> = {
  "。": {
    adv: 640,
    strokes: [
      Array.from(
        { length: 13 },
        (_, i) =>
          [
            Math.round(170 + 80 * Math.cos((i / 12) * 2 * Math.PI)),
            Math.round(110 + 80 * Math.sin((i / 12) * 2 * Math.PI)),
          ] as [number, number],
      ),
    ],
  },
  "、": {
    adv: 640,
    strokes: [
      [
        [140, 190],
        [250, 60],
      ],
    ],
  },
};

export const glyphOf = (ch: string): Glyph | null => {
  if (CN_MARKS[ch]) {
    return CN_MARKS[ch];
  }
  const c = NORMALIZE[ch] ?? ch;
  const g = BASE_GLYPHS[c] ?? scriptGlyph(c, BASE_GLYPHS);
  if (g && WIDE_LEFT.has(ch)) {
    return shift(g, 40, Math.max(g.adv + 80, 600));
  }
  if (g && WIDE_MID.has(ch)) {
    const adv = Math.max(g.adv + 160, 520);
    return shift(g, (adv - g.adv) / 2, adv);
  }
  return g;
};

// ─────────────────────────── 公式 ───────────────────────────

const TEX_SYMBOLS: [RegExp, string][] = [
  [/\\(?:times)(?![a-zA-Z])/g, "×"],
  [/\\cdot(?![a-zA-Z])/g, "·"],
  [/\\div(?![a-zA-Z])/g, "÷"],
  [/\\pm(?![a-zA-Z])/g, "±"],
  [/\\angle(?![a-zA-Z])\s*/g, "∠"],
  [/\\triangle(?![a-zA-Z])\s*/g, "△"],
  [/\\perp(?![a-zA-Z])/g, "⊥"],
  [/\\parallel(?![a-zA-Z])/g, "∥"],
  [/\\odot(?![a-zA-Z])\s*/g, "⊙"],
  [/\^\s*\{?\\circ\}?/g, "°"],
  [/\\circ(?![a-zA-Z])/g, "°"],
  [/\\degree(?![a-zA-Z])/g, "°"],
  [/\\Omega(?![a-zA-Z])/g, "Ω"],
  [/\\pi(?![a-zA-Z])/g, "π"],
  [/\\alpha(?![a-zA-Z])/g, "α"],
  [/\\beta(?![a-zA-Z])/g, "β"],
  [/\\theta(?![a-zA-Z])/g, "θ"],
  [/\\rho(?![a-zA-Z])/g, "ρ"],
  [/\\mu(?![a-zA-Z])/g, "μ"],
  [/\\Delta(?![a-zA-Z])/g, "Δ"],
  [/\\(?:le|leq|leqslant)(?![a-zA-Z])/g, "≤"],
  [/\\(?:ge|geq|geqslant)(?![a-zA-Z])/g, "≥"],
  [/\\(?:ne|neq)(?![a-zA-Z])/g, "≠"],
  [/\\approx(?![a-zA-Z])/g, "≈"],
  [/\\because(?![a-zA-Z])/g, "∵"],
  [/\\therefore(?![a-zA-Z])/g, "∴"],
  [/\\(?:Rightarrow|implies)(?![a-zA-Z])/g, "⇒"],
  [/\\(?:to|rightarrow)(?![a-zA-Z])/g, "→"],
  [/\\uparrow(?![a-zA-Z])/g, "↑"],
  [/\\downarrow(?![a-zA-Z])/g, "↓"],
  [/\\%/g, "%"],
  [/\\(?:quad|qquad)(?![a-zA-Z])/g, "  "],
  [/\\[,;:! ]/g, " "],
  [/\\(?:left|right)\s*([()[\]|.])/g, "$1"],
  [/\\(?:left|right)\\([{}])/g, "$1"],
  [/\\\{/g, "{"],
  [/\\\}/g, "}"],
  [/\\(?:text|mathrm|textrm|mathit|operatorname)\s*\{([^{}]*)\}/g, "$1"],
];

const SUP: Record<string, string> = {
  "0": "⁰",
  "1": "¹",
  "2": "²",
  "3": "³",
  "4": "⁴",
  "5": "⁵",
  "6": "⁶",
  "7": "⁷",
  "8": "⁸",
  "9": "⁹",
  "-": "⁻",
  "+": "⁺",
};
const SUBS: Record<string, string> = {
  "0": "₀",
  "1": "₁",
  "2": "₂",
  "3": "₃",
  "4": "₄",
  "5": "₅",
  "6": "₆",
  "7": "₇",
  "8": "₈",
  "9": "₉",
};

/** 化学式里元素后面的数字写成下标：KMnO4 → KMnO₄（系数 2KMnO4 的 2 不动） */
export const chemSubscripts = (s: string) =>
  s.replace(
    /([A-Za-z)])(\d+)/g,
    (_, a: string, d: string) => a + [...d].map((x) => SUBS[x]).join(""),
  );

/** 简单的公式换成可以直接写的文字；有分式、根式、复杂上下标的返回 null（排成图片） */
export const texToPlain = (tex: string): string | null => {
  let s = tex.trim();
  const ce = /^\\ce\s*\{([\s\S]*)\}$/.exec(s);
  if (ce) {
    // 带箭头、条件、↑↓、可逆号的方程式排成图片；只有化学式的直接写
    return /->|<-|=|\^|\bv\b|\[|\\/.test(ce[1])
      ? null
      : chemSubscripts(ce[1].trim());
  }
  for (const [re, to] of TEX_SYMBOLS) {
    s = s.replace(re, to);
  }
  s = s
    .replace(/\^\s*\{([-+]?\d+)\}/g, (_, d: string) =>
      [...d].map((x) => SUP[x]).join(""),
    )
    .replace(/\^\s*([0-9])/g, (_, d: string) => SUP[d])
    .replace(/_\s*\{(\d+)\}/g, (_, d: string) =>
      [...d].map((x) => SUBS[x]).join(""),
    )
    .replace(/_\s*([0-9])/g, (_, d: string) => SUBS[d])
    .replace(/_\s*\{([A-Za-z]{1,3})\}/g, "$1")
    .replace(/_\s*([A-Za-z])/g, "$1");
  if (/[\\^_{}]/.test(s)) {
    return null;
  }
  return s.replace(/\s+/g, " ").trim();
};

export type Seg = { kind: "text"; s: string } | { kind: "tex"; tex: string };

/** 一行板书按 $...$ 切开；简单公式并进文字 */
export const segments = (line: string): Seg[] => {
  const out: Seg[] = [];
  const push = (s: string) => {
    if (!s) {
      return;
    }
    const last = out[out.length - 1];
    if (last?.kind === "text") {
      last.s += s;
    } else {
      out.push({ kind: "text", s });
    }
  };
  const parts = line.split(/(\$\$?[^$]+\$\$?)/);
  for (const p of parts) {
    const m = /^\$\$?([^$]+)\$\$?$/.exec(p);
    if (!m) {
      push(p);
      continue;
    }
    const plain = texToPlain(m[1]);
    if (plain !== null) {
      push(plain);
    } else {
      out.push({ kind: "tex", tex: m[1].trim() });
    }
  }
  // 公式外面也可能直接写了「KMnO4」「x^2」「2*1」：化学式数字下标、^2 换成上标、* 换成 ×（老师不写星号）
  for (const s of out) {
    if (s.kind === "text") {
      s.s = s.s
        .replace(/\^([0-9])/g, (_, d: string) => SUP[d])
        .replace(/([\w)\]²³])\s*\*\s*(?=[\w([-])/g, "$1×")
        .replace(/\s+/g, " ");
    }
  }
  return out.filter((s) => s.kind === "tex" || s.s.trim());
};

// ─────────────────────────── 笔画 ───────────────────────────

export interface StrokeOut {
  pts: Pt[];
  /** 属于哪个字（统计、调试用） */
  ch: string;
}

export interface TextRun {
  strokes: StrokeOut[];
  /** 没有笔画数据的字：浏览器用文字元素补（x 是这个字的左边） */
  fallback: { ch: string; x: number }[];
  width: number;
  height: number;
}

const parseMedians = (s: string): Pt[][] =>
  s
    .split("|")
    .map((st) => st.split(" ").map((p) => p.split(",").map(Number) as Pt));

const densify = (pts: Pt[], step: number): Pt[] => {
  const out: Pt[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1];
    const [x1, y1] = pts[i];
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / step));
    for (let k = 1; k <= n; k++) {
      out.push([x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n]);
    }
  }
  return out;
};

const isHanzi = (ch: string) => /[㐀-鿿]/.test(ch);

/** 一个字有多宽（排版、断行用；和 strokeText 一致） */
export const charWidth = (ch: string, size: number) => {
  if (ch === " ") {
    return size * 0.35;
  }
  if (isHanzi(ch)) {
    return size * 1.02;
  }
  const g = glyphOf(ch);
  return g ? g.adv * ((size * 0.95) / PEBBLE.upm) : size;
};

export const textWidth = (s: string, size: number) =>
  [...s].reduce((w, ch) => w + charWidth(ch, size), 0);

/** 一段文字 → 笔画（汉字按笔顺；字母数字符号按 Pebble 骨架） */
export const strokeText = (
  s: string,
  size: number,
  hanzi: Record<string, string>,
): TextRun => {
  const strokes: StrokeOut[] = [];
  const fallback: TextRun["fallback"] = [];
  let x = 0;
  const baseline = size * 0.88;
  const k = (size * 0.95) / PEBBLE.upm;
  for (const ch of s) {
    if (ch === " ") {
      x += charWidth(ch, size);
      continue;
    }
    if (isHanzi(ch)) {
      const m = hanzi[ch];
      if (m) {
        const hk = size / 1024;
        const x0 = x;
        for (const med of parseMedians(m)) {
          strokes.push({
            ch,
            pts: densify(
              med.map(([mx, my]) => [x0 + mx * hk, (900 - my) * hk] as Pt),
              size / 14,
            ),
          });
        }
      } else {
        fallback.push({ ch, x });
      }
      x += charWidth(ch, size);
      continue;
    }
    const g = glyphOf(ch);
    if (g) {
      const x0 = x;
      for (const st of g.strokes) {
        strokes.push({
          ch,
          pts: st.map(([gx, gy]) => [x0 + gx * k, baseline - gy * k] as Pt),
        });
      }
    } else {
      fallback.push({ ch, x });
    }
    x += charWidth(ch, size);
  }
  return { strokes, fallback, width: x, height: size * 1.25 };
};

// ─────────────────────────── 断行 ───────────────────────────

/** 不能放在行首的标点 */
const NO_START = /^[，。、；：？！,.;:?!)）」』”’%°′]/;

export type Piece =
  | { kind: "text"; s: string; w: number }
  | { kind: "tex"; tex: string; w: number; h: number };

/**
 * 把一行切成若干行，每行不超过 maxW。texSize：公式图片的宽高（浏览器排好以后量出来的）。
 * 公式比 maxW 还宽时单独占一行（浏览器按比例缩小）。
 */
export const wrapLine = (
  segs: Seg[],
  size: number,
  maxW: number,
  texSize: (tex: string) => { w: number; h: number },
): Piece[][] => {
  // 拆成不可再分的小块：汉字一个一块，字母数字串一块，标点跟着前一块
  const atoms: Piece[] = [];
  for (const sg of segs) {
    if (sg.kind === "tex") {
      const { w, h } = texSize(sg.tex);
      atoms.push({ kind: "tex", tex: sg.tex, w, h });
      continue;
    }
    for (const m of sg.s.matchAll(/[A-Za-z0-9.₀-₉⁰-⁹′°]+|\s+|./gu)) {
      const t = m[0];
      const prev = atoms[atoms.length - 1];
      if (NO_START.test(t) && prev?.kind === "text") {
        prev.s += t;
        prev.w += textWidth(t, size);
      } else {
        atoms.push({ kind: "text", s: t, w: textWidth(t, size) });
      }
    }
  }
  const lines: Piece[][] = [[]];
  let w = 0;
  for (const a of atoms) {
    const cur = lines[lines.length - 1];
    const blank = a.kind === "text" && !a.s.trim();
    // 公式后面的句号、逗号挂在行尾（可以超出一点），不单独占一行（12-15 界面测试：C2 答案框）
    const hang =
      a.kind === "text" && [...a.s].length <= 2 && NO_START.test(a.s);
    if (cur.length && w + a.w > maxW && !hang) {
      if (blank) {
        continue;
      }
      lines.push([]);
      w = 0;
    }
    const line = lines[lines.length - 1];
    if (!line.length && a.kind === "text" && !a.s.trim()) {
      continue;
    }
    const last = line[line.length - 1];
    if (last?.kind === "text" && a.kind === "text") {
      last.s += a.s;
      last.w += a.w;
    } else {
      line.push({ ...a });
    }
    w += a.w;
  }
  return lines.filter((l) => l.length);
};

// ─────────────────────────── 印刷体（题目、问答卡） ───────────────────────────

/** 印刷体（系统无衬线字体）一个字大约多宽 */
export const plainCharWidth = (ch: string, size: number) =>
  /[⺀-鿿豈-﫿＀-￯　-〿“”‘’]/.test(ch)
    ? size
    : /[A-Z0-9]/.test(ch)
    ? size * 0.64
    : size * 0.52;

/** 印刷体断行：保留原来的换行；标点不在行首；字母数字串不拆 */
export const wrapPlain = (
  text: string,
  size: number,
  maxW: number,
): string[] => {
  const out: string[] = [];
  for (const para of text.replace(/\r/g, "").split("\n")) {
    const atoms = para.match(/[A-Za-z0-9.₀-₉⁰-⁹′°]+|\s+|./gu) ?? [];
    let cur = "";
    let w = 0;
    for (const a of atoms) {
      const aw = [...a].reduce((s, ch) => s + plainCharWidth(ch, size), 0);
      if (cur && w + aw > maxW && !NO_START.test(a) && a.trim()) {
        out.push(cur.trimEnd());
        cur = "";
        w = 0;
      }
      if (!cur && !a.trim()) {
        continue;
      }
      cur += a;
      w += aw;
    }
    out.push(cur.trimEnd());
  }
  while (out.length && !out[out.length - 1]) {
    out.pop();
  }
  return out;
};

/** 单个数或字母（24、AB、4.8）不用加括号 */
const wrapAtom = (x: string) =>
  /^[A-Za-z0-9.]+$/.test(x.trim()) ? x.trim() : `(${x})`;

/** MathJax 没加载上时，公式退成能手写的文字：\frac{a}{b} → (a)/(b)，\sqrt{x} → √(x)；单个数不加括号 */
export const texFallback = (tex: string) => {
  let s = tex;
  for (let i = 0; i < 4; i++) {
    s = s
      .replace(
        /\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g,
        (_, a: string, b: string) => `${wrapAtom(a)}/${wrapAtom(b)}`,
      )
      .replace(/\\sqrt\s*\{([^{}]*)\}/g, (_, x: string) => `√${wrapAtom(x)}`)
      .replace(/\\ce\s*\{([^{}]*)\}/g, (_, x: string) =>
        chemSubscripts(
          x.replace(/->(\[[^\]]*\])?/g, "→").replace(/\s\^/g, "↑"),
        ),
      );
  }
  return (
    texToPlain(s.replace(/\\[dt]?frac|\\sqrt/g, "")) ??
    s.replace(/\\[a-zA-Z]+/g, "").replace(/[{}\\^_]/g, "")
  );
};

/** 字幕、问答里的文字：$...$ 和 LaTeX 命令换成能直接读的样子 */
export const plainText = (s: string) => {
  let out = s.replace(/\$\$?([^$]+)\$\$?/g, (_, t: string) => texFallback(t));
  if (/\\[a-zA-Z]|\^\{|_\{/.test(out)) {
    out = texFallback(out);
  }
  return out;
};
