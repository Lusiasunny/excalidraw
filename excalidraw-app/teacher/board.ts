/**
 * 讲题白板：把板书、图、标注变成 Excalidraw 元素，一笔一笔画出来；镜头跟着老师写的地方走。
 *
 * - 画法沿用实验 1 选定的方案 A：每一帧给正在画的元素换一份更长的点列，updateScene 重画；
 *   器材、装置用方案 C 整个出现（技术方案第 4 节）。
 * - Ctl 控制暂停 / 继续 / 中止：暂停时停在当前这一帧（E1），继续时从停下的地方接着画（E6）；
 *   中止（重听这一步、离开）时所有等待都抛出中止原因，播放器据此回滚。
 * - 公式用 MathJax 排成 SVG 图片（自托管在 /teacher-assets/mathjax/），开讲前先排好（实验 2：现排会卡一下）。
 */
import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
  FONT_FAMILY,
  newElementWith,
  sceneCoordsToViewportCoords,
} from "@excalidraw/excalidraw";

import type { ExcalidrawElement, FileId } from "@excalidraw/element/types";
import type {
  BinaryFileData,
  DataURL,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";

import { boardWidth, COLUMNS } from "../../board-core/teach/layout";

import { TIME_SCALE } from "./testKnob";

import type { Mode, Rect } from "../../board-core/teach/layout";
import type { TextRun } from "../../board-core/teach/write";
import type { P, Prim } from "../../board-core/figure/types";

type Skeleton = NonNullable<
  Parameters<typeof convertToExcalidrawElements>[0]
>[number];
type Pt = readonly [number, number];

/** Excalifont：手写风，中文自动退到小赖手写体（图上的标签用） */
export const HAND_FONT = FONT_FAMILY.Excalifont;
/** 题目、问答卡：普通字体（系统字体，不用下载） */
export const PLAIN_FONT = FONT_FAMILY.Helvetica;

export const INK = "#1e1e1e";
export const BLUE = "#1971c2";
export const RED = "#e03131";
export const GREY = "#495057";
export const ORANGE = "#e8590c";
export const PURPLE = "#862e9c";

// ───────────────────────── 暂停 / 继续 / 中止 ─────────────────────────

export class Ctl {
  paused = false;
  /** 快进（v2 接着听、回看）：所有帧循环直接跳到最后一帧 */
  instant = false;
  reason: Error | null = null;
  private waiters: Array<{ res: () => void; rej: (e: Error) => void }> = [];
  private abortWaiters: Array<(e: Error) => void> = [];

  pause() {
    this.paused = true;
  }

  resume() {
    this.paused = false;
    const w = this.waiters;
    this.waiters = [];
    w.forEach((x) => x.res());
  }

  /** 中止：正在等的、以后再等的都抛出 reason，直到 reset() */
  abort(reason: Error) {
    this.reason = reason;
    this.paused = false;
    const w = this.waiters;
    this.waiters = [];
    w.forEach((x) => x.rej(reason));
    const a = this.abortWaiters;
    this.abortWaiters = [];
    a.forEach((f) => f(reason));
  }

  /** 中止时 reject（和别的等待一起 race，用来在中止时跳出） */
  whenAborted(): Promise<never> {
    return new Promise<never>((_, rej) => {
      if (this.reason) {
        rej(this.reason);
      } else {
        this.abortWaiters.push(rej);
      }
    });
  }

  reset() {
    this.reason = null;
  }

  check() {
    if (this.reason) {
      throw this.reason;
    }
  }

  /** 暂停时等到继续；中止时抛出 */
  async gate() {
    this.check();
    if (this.paused) {
      await new Promise<void>((res, rej) => this.waiters.push({ res, rej }));
    }
    this.check();
  }
}

/** 按时间推进的帧循环：暂停时时间不走；一帧最多算 100 ms（切到后台再回来不会一下跳过去） */
export const runFor = (
  ctl: Ctl,
  ms: number,
  onFrame: (t: number) => void,
): Promise<void> =>
  new Promise((resolve, reject) => {
    if (ctl.instant) {
      if (ctl.reason) {
        reject(ctl.reason);
        return;
      }
      onFrame(1);
      resolve();
      return;
    }
    ms /= TIME_SCALE;
    let elapsed = 0;
    let last = performance.now();
    const tick = (now: number) => {
      if (ctl.reason) {
        reject(ctl.reason);
        return;
      }
      if (ctl.paused) {
        ctl.gate().then(() => {
          last = performance.now();
          requestAnimationFrame(tick);
        }, reject);
        return;
      }
      elapsed += Math.min(100, Math.max(0, now - last));
      last = now;
      const t = ms <= 0 ? 1 : Math.min(1, elapsed / ms);
      onFrame(t);
      if (t >= 1) {
        resolve();
      } else {
        requestAnimationFrame(tick);
      }
    };
    requestAnimationFrame(tick);
  });

/** 可暂停的等待 */
export const wait = (ctl: Ctl, ms: number) => runFor(ctl, ms, () => {});

// ───────────────────────── 几何小工具 ─────────────────────────

const plen = (pts: readonly Pt[]) => {
  let l = 0;
  for (let i = 1; i < pts.length; i++) {
    l += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  return l;
};

/** 折线从起点走 d 的那一段 */
export const cutPolyline = (pts: readonly Pt[], d: number): Pt[] => {
  if (pts.length < 2) {
    return [...pts];
  }
  const out: Pt[] = [pts[0]];
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(
      pts[i][0] - pts[i - 1][0],
      pts[i][1] - pts[i - 1][1],
    );
    if (acc + seg >= d) {
      const t = seg ? (d - acc) / seg : 0;
      out.push([
        pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t,
        pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t,
      ]);
      return out.length < 2 ? [pts[0], pts[0]] : out;
    }
    acc += seg;
    out.push(pts[i]);
  }
  return out;
};

const isLinear = (el: ExcalidrawElement) =>
  el.type === "line" || el.type === "arrow" || el.type === "freedraw";

const pointsOf = (el: ExcalidrawElement): readonly Pt[] =>
  (el as unknown as { points: readonly Pt[] }).points;

const sizeOf = (pts: readonly Pt[]) => {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return {
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
  };
};

/** 元素画到 t（0..1）时的样子 */
export const partialOf = (
  el: ExcalidrawElement,
  t: number,
): ExcalidrawElement => {
  if (t >= 1) {
    return el;
  }
  if (el.type === "text") {
    const chars = [...(el as unknown as { text: string }).text];
    const s = chars.slice(0, Math.max(1, Math.ceil(chars.length * t))).join("");
    return newElementWith(el, { text: s, originalText: s } as never);
  }
  if (isLinear(el)) {
    const pts = pointsOf(el);
    const cut = cutPolyline(pts, plen(pts) * t);
    const extra: Record<string, unknown> = { points: cut, ...sizeOf(cut) };
    if (el.type === "arrow") {
      extra.endArrowhead = null;
    }
    if (el.type === "freedraw") {
      extra.pressures = [];
    }
    return newElementWith(el, extra as never);
  }
  if (el.type === "image") {
    const natW = el.width * TEX_SCALE;
    const natH = el.height * TEX_SCALE;
    const w = Math.max(1, el.width * t);
    return newElementWith(el, {
      width: w,
      crop: {
        x: 0,
        y: 0,
        width: Math.max(1, natW * t),
        height: natH,
        naturalWidth: natW,
        naturalHeight: natH,
      },
    } as never);
  }
  return el;
};

const penAt = (el: ExcalidrawElement, t: number): Pt => {
  if (isLinear(el)) {
    const pts = pointsOf(el);
    const c = cutPolyline(pts, plen(pts) * Math.min(1, t));
    const last = c[c.length - 1];
    return [el.x + last[0], el.y + last[1]];
  }
  return [el.x + el.width * Math.min(1, t), el.y + el.height];
};

// ───────────────────────── 元素 ─────────────────────────

let sid = 0;
export const nextId = (p: string) => `${p}_${Date.now().toString(36)}_${++sid}`;

const convert = (sk: Skeleton[]) =>
  convertToExcalidrawElements(sk, {
    regenerateIds: false,
  }) as ExcalidrawElement[];

const rel = (pts: readonly Pt[]) => {
  const [x0, y0] = pts[0];
  return pts.map(([x, y]) => [x - x0, y - y0] as [number, number]);
};

/** 一段手写字 → 每一笔一个 freedraw 元素；没有笔画数据的字用手写字体的文字元素补 */
export const strokeEls = (
  run: TextRun,
  at: P,
  size: number,
  color: string,
): ExcalidrawElement[] => {
  const width = Math.max(0.35, size / 64);
  const sk: Skeleton[] = [];
  const fallback = new Map(run.fallback.map((f) => [f.x, f.ch]));
  // 按书写顺序：笔画和补字按 x 交错
  const items: Array<{ x: number; sk: Skeleton }> = [];
  for (const st of run.strokes) {
    const abs = st.pts.map(([x, y]) => [at[0] + x, at[1] + y] as Pt);
    const pts = rel(abs);
    items.push({
      x: abs[0][0],
      sk: {
        type: "freedraw",
        id: nextId("stk"),
        x: abs[0][0],
        y: abs[0][1],
        points: pts,
        simulatePressure: true,
        strokeColor: color,
        strokeWidth: width,
        ...sizeOf(pts),
      } as unknown as Skeleton,
    });
  }
  for (const [x, ch] of fallback) {
    items.push({
      x: at[0] + x,
      sk: {
        type: "text",
        id: nextId("fb"),
        x: at[0] + x,
        y: at[1] + size * 0.05,
        text: ch,
        fontSize: size * 0.95,
        fontFamily: HAND_FONT,
        strokeColor: color,
      } as Skeleton,
    });
  }
  // 笔画本来就按顺序；补字插到它 x 位置之前的笔画后面
  const strokesOnly = items.filter((i) => i.sk.type === "freedraw");
  const texts = items
    .filter((i) => i.sk.type === "text")
    .sort((a, b) => a.x - b.x);
  for (const it of strokesOnly) {
    while (texts.length && texts[0].x <= it.x) {
      sk.push(texts.shift()!.sk);
    }
    sk.push(it.sk);
  }
  sk.push(...texts.map((t) => t.sk));
  return convert(sk);
};

export const textEl = (
  text: string,
  x: number,
  y: number,
  size: number,
  color = INK,
  family: number = PLAIN_FONT,
): ExcalidrawElement =>
  convert([
    {
      type: "text",
      id: nextId("txt"),
      x,
      y,
      text,
      fontSize: size,
      fontFamily: family,
      strokeColor: color,
      lineHeight: 1.35,
    } as unknown as Skeleton,
  ])[0];

export const rectEl = (
  r: Rect,
  stroke: string,
  bg = "transparent",
  opts: {
    width?: number;
    dashed?: boolean;
    opacity?: number;
    round?: boolean;
  } = {},
): ExcalidrawElement =>
  convert([
    {
      type: "rectangle",
      id: nextId("box"),
      x: r.x,
      y: r.y,
      width: r.w,
      height: r.h,
      strokeColor: stroke,
      backgroundColor: bg,
      fillStyle: "solid",
      strokeWidth: opts.width ?? 1.5,
      strokeStyle: opts.dashed ? "dashed" : "solid",
      roughness: 0,
      opacity: opts.opacity ?? 100,
      roundness: opts.round === false ? null : { type: 3 },
    } as unknown as Skeleton,
  ])[0];

export const ellipseEl = (
  cx: number,
  cy: number,
  r: number,
  stroke: string,
  bg: string,
) =>
  convert([
    {
      type: "ellipse",
      id: nextId("dot"),
      x: cx - r,
      y: cy - r,
      width: r * 2,
      height: r * 2,
      strokeColor: stroke,
      backgroundColor: bg,
      fillStyle: "solid",
      strokeWidth: 1.5,
      roughness: 0,
    } as unknown as Skeleton,
  ])[0];

/** 图元（图、标注）→ 元素 */
export const primEls = (prims: Prim[]): ExcalidrawElement[] => {
  const sk: Skeleton[] = prims.map((pr) => {
    if (pr.kind === "text") {
      return {
        type: "text",
        id: pr.id,
        x: pr.at[0],
        y: pr.at[1],
        text: pr.text,
        fontSize: pr.size,
        fontFamily: HAND_FONT,
        strokeColor: pr.color,
      } as Skeleton;
    }
    const pts = rel(pr.pts);
    const common = {
      id: pr.id,
      x: pr.pts[0][0],
      y: pr.pts[0][1],
      strokeColor: pr.pen.color,
      strokeWidth: pr.pen.width,
      strokeStyle: pr.pen.dash ? "dashed" : "solid",
      roughness: pr.pen.rough ?? 0,
      opacity: pr.pen.opacity ?? 100,
      ...sizeOf(pts),
    };
    if (pr.hand) {
      return {
        ...common,
        type: "freedraw",
        points: pts,
        simulatePressure: true,
        strokeWidth: Math.max(0.6, pr.pen.width / 2.6),
      } as unknown as Skeleton;
    }
    if (pr.arrow) {
      return {
        ...common,
        type: "arrow",
        points: pts,
        endArrowhead: "triangle",
        startArrowhead: null,
      } as unknown as Skeleton;
    }
    return { ...common, type: "line", points: pts } as unknown as Skeleton;
  });
  const els = convert(sk);
  const byId = new Map(prims.map((p) => [p.id, p]));
  return els.map((el) => {
    const pr = byId.get(el.id);
    if (pr && pr.kind === "text" && (pr.anchor ?? "c") === "c") {
      return {
        ...el,
        x: el.x - el.width / 2,
        y: el.y - el.height / 2,
      } as ExcalidrawElement;
    }
    return el;
  });
};

// ───────────────────────── 公式（MathJax） ─────────────────────────

declare global {
  interface Window {
    MathJax?: {
      tex2svg?: (tex: string, o?: { display?: boolean }) => HTMLElement;
      startup?: { promise: Promise<void> };
    };
  }
}

const MATHJAX_URL = "/teacher-assets/mathjax/tex-svg-full.js";
let mathjax: Promise<void> | null = null;

export const loadMathJax = () => {
  if (window.MathJax?.tex2svg) {
    return Promise.resolve();
  }
  mathjax ??= new Promise<void>((resolve, reject) => {
    (window as unknown as { MathJax: object }).MathJax = {
      svg: { fontCache: "none" },
      startup: { typeset: false },
    };
    const sc = document.createElement("script");
    sc.src = MATHJAX_URL;
    sc.async = true;
    sc.onload = () => resolve();
    sc.onerror = () => {
      mathjax = null;
      reject(new Error("公式排版工具没加载上"));
    };
    document.head.appendChild(sc);
  }).then(() => window.MathJax?.startup?.promise);
  return mathjax;
};

/** 图片按几倍分辨率生成（放大看也清楚） */
const TEX_SCALE = 3;

export interface TexImage {
  fileId: FileId;
  dataURL: DataURL;
  w: number;
  h: number;
}

/** 页面字体的 ex 高度 ÷ 字号。量一次就缓存（量要把整页重排一遍） */
let exPerPx = 0;
const exRatio = () => {
  if (!exPerPx) {
    const probe = document.createElement("div");
    Object.assign(probe.style, {
      position: "fixed",
      left: "-9999px",
      top: "0",
      fontSize: "100px",
      width: "1000ex",
      height: "0",
      visibility: "hidden",
    });
    document.body.appendChild(probe);
    exPerPx = probe.getBoundingClientRect().width / 100_000;
    probe.remove();
  }
  return exPerPx;
};

const exLength = (v: string | null) => {
  const m = /^([\d.]+)ex$/.exec(v ?? "");
  return m ? Number(m[1]) : NaN;
};

/** 空闲时先排一个样例：第一次用到 \ce、\frac 要初始化，顺便量好 ex 高度 */
export const warmMathJax = () => {
  try {
    window.MathJax?.tex2svg?.(
      "\\displaystyle \\frac{1}{2}\\sqrt{3}\\ce{2H2O \\xlongequal{\\Delta} 2H2 ^ + O2 ^}",
      { display: false },
    );
  } catch {
    // 热身失败不影响开讲：第一次排公式时再初始化
  }
  exRatio();
};

/** 一个公式排成 SVG 图片；size 是字号（场景单位） */
export const typesetTex = (
  tex: string,
  size: number,
  color: string,
): TexImage | null => {
  const mj = window.MathJax;
  if (!mj?.tex2svg) {
    return null;
  }
  let node: HTMLElement;
  try {
    // \displaystyle：分数和手写一样大（行内样式的分数只有字号的 70%，答案框里看不清）
    node = mj.tex2svg(`\\displaystyle ${tex}`, { display: false });
  } catch {
    return null;
  }
  const svg = node.querySelector("svg");
  if (!svg || node.querySelector("[data-mjx-error], merror")) {
    return null;
  }
  // 不挂进页面量尺寸：量一次要把整页重排一遍（12-15 手机讲化学题，一帧卡了 58 ms）。
  // SVG 的宽高以 ex 为单位，乘上字体的 ex 高度就是像素（和挂进页面量出来的一样）
  const scale = node.style.fontSize.endsWith("%")
    ? parseFloat(node.style.fontSize) / 100
    : 1;
  const px = size * scale * exRatio();
  // 浏览器排版按 1/64 像素截断，先截断再取整，才和量出来的一样（576 个公式和字号全对上）
  const toPx = (ex: number) => Math.ceil(Math.floor(ex * px * 64) / 64);
  const w = toPx(exLength(svg.getAttribute("width")));
  const h = toPx(exLength(svg.getAttribute("height")));
  if (!(w > 0) || !(h > 0)) {
    return null;
  }
  svg.setAttribute("width", String(w * TEX_SCALE));
  svg.setAttribute("height", String(h * TEX_SCALE));
  svg.setAttribute("color", color);
  svg.style.color = color;
  const xml = new XMLSerializer().serializeToString(svg);
  const dataURL = `data:image/svg+xml;base64,${btoa(
    unescape(encodeURIComponent(xml)),
  )}` as DataURL;
  return { fileId: nextId("tex") as FileId, dataURL, w, h };
};

export const imageEl = (
  fileId: FileId,
  x: number,
  y: number,
  w: number,
  h: number,
): ExcalidrawElement =>
  convert([
    {
      type: "image",
      id: nextId("img"),
      x,
      y,
      width: w,
      height: h,
      fileId,
      status: "saved",
    } as unknown as Skeleton,
  ])[0];

// ───────────────────────── 白板 ─────────────────────────

export interface DrawSpeed {
  /** 线条：场景单位 / 秒 */
  line: number;
  /** 手写：每秒写几个字号长的笔画 */
  hand: number;
  /** 语速倍数，画的速度跟着变 */
  rate: number;
}

export class Board {
  /** 垫在下面的：荧光笔、当前这一步的底色 */
  under: ExcalidrawElement[] = [];
  done: ExcalidrawElement[] = [];
  /** 正在画的元素：每次 draw 调用一份（问答卡和停住的那一笔可以同时在板上） */
  live = new Map<number, ExcalidrawElement>();
  private liveSeq = 0;
  ctl = new Ctl();
  speed: DrawSpeed = { line: 420, hand: 22, rate: 1 };
  private pointerEl: HTMLDivElement | null = null;
  private expected: { x: number; y: number; z: number } | null = null;
  private camAnim = 0;
  /** 学生自己拖动、缩放过：不再自动跟随 */
  follow = true;
  onUserMove: (() => void) | null = null;
  private lastFocus: Rect | null = null;
  private unsub: (() => void) | null = null;

  constructor(public api: ExcalidrawImperativeAPI, public mode: Mode) {
    this.unsub = api.onScrollChange((x, y, zoom) => {
      const e = this.expected;
      if (!e) {
        return;
      }
      if (
        Math.abs(x - e.x) > 1 ||
        Math.abs(y - e.y) > 1 ||
        Math.abs(zoom.value - e.z) > 0.001
      ) {
        if (this.follow) {
          this.follow = false;
          this.stopCam();
          this.onUserMove?.();
        }
      }
    });
  }

  destroy() {
    this.unsub?.();
    this.stopCam();
    this.pointerEl?.remove();
    this.pointerEl = null;
  }

  render() {
    this.api.updateScene({
      elements: [...this.under, ...this.done, ...this.live.values()],
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  }

  /** 板上所有元素（存图用） */
  all() {
    return [...this.under, ...this.done];
  }

  /** 放一个垫底的元素；同 id 的换掉 */
  setUnder(el: ExcalidrawElement) {
    const i = this.under.findIndex((e) => e.id === el.id);
    if (i >= 0) {
      this.under[i] = el;
    } else {
      this.under.push(el);
    }
    this.render();
  }

  addFiles(imgs: TexImage[]) {
    if (imgs.length) {
      this.api.addFiles(
        imgs.map(
          (i) =>
            ({
              id: i.fileId,
              dataURL: i.dataURL,
              mimeType: "image/svg+xml",
              created: Date.now(),
            } as BinaryFileData),
        ),
      );
    }
  }

  put(els: ExcalidrawElement[]) {
    this.done.push(...els);
    this.render();
  }

  remove(ids: Set<string>) {
    this.under = this.under.filter((e) => !ids.has(e.id));
    this.done = this.done.filter((e) => !ids.has(e.id));
    for (const [k, e] of this.live) {
      if (ids.has(e.id)) {
        this.live.delete(k);
      }
    }
    this.render();
  }

  replace(els: ExcalidrawElement[]) {
    const m = new Map(els.map((e) => [e.id, e]));
    this.done = this.done.map((e) => m.get(e.id) ?? e);
    this.under = this.under.map((e) => m.get(e.id) ?? e);
    this.render();
  }

  clear() {
    this.under = [];
    this.done = [];
    this.live.clear();
    this.render();
  }

  // ── 画 ──

  durationOf(el: ExcalidrawElement, size = 24) {
    const r = this.speed.rate;
    if (el.type === "freedraw" && el.id.startsWith("stk")) {
      return (
        Math.max(28, (plen(pointsOf(el)) / (size * this.speed.hand)) * 1000) / r
      );
    }
    if (isLinear(el)) {
      return Math.max(120, (plen(pointsOf(el)) / this.speed.line) * 1000) / r;
    }
    if (el.type === "image") {
      return Math.max(300, el.width * 7) / r;
    }
    if (el.type === "text") {
      return (
        Math.max(
          150,
          [...(el as unknown as { text: string }).text].length * 90,
        ) / r
      );
    }
    return 120 / r;
  }

  /** 一笔一笔画（方案 A）。gapMs：两笔之间抬笔的时间 */
  async draw(
    els: ExcalidrawElement[],
    opts: {
      size?: number;
      gapMs?: number;
      pointer?: boolean;
      under?: boolean;
      ctl?: Ctl;
      fast?: number;
    } = {},
  ) {
    const pointer = opts.pointer ?? true;
    const ctl = opts.ctl ?? this.ctl;
    const key = ++this.liveSeq;
    for (const el of els) {
      await ctl.gate();
      const ms = this.durationOf(el, opts.size) / (opts.fast ?? 1);
      try {
        await runFor(ctl, ms, (t) => {
          this.live.set(key, partialOf(el, t));
          this.render();
          if (pointer) {
            this.showPointer(penAt(el, t));
          }
        });
      } catch (e) {
        this.live.delete(key);
        this.render();
        throw e;
      }
      this.live.delete(key);
      (opts.under ? this.under : this.done).push(el);
      this.render();
      if (opts.gapMs) {
        await wait(ctl, opts.gapMs / this.speed.rate);
      }
    }
    if (pointer) {
      this.showPointer(null);
    }
  }

  /** 整个出现（方案 C）：一组一组地放上去，每组之间停 ms */
  async appear(groups: ExcalidrawElement[][], ms = 300, ctl: Ctl = this.ctl) {
    for (const g of groups) {
      await ctl.gate();
      this.put(g);
      await wait(ctl, ms / this.speed.rate);
    }
  }

  // ── 粉笔 ──

  showPointer(p: Pt | null) {
    if (!p) {
      if (this.pointerEl) {
        this.pointerEl.style.display = "none";
      }
      return;
    }
    if (!this.pointerEl) {
      const d = document.createElement("div");
      d.className = "teacher-chalk";
      d.innerHTML =
        '<svg width="30" height="30" viewBox="0 0 34 34"><g transform="rotate(35 17 17)"><rect x="13" y="2" width="8" height="24" rx="2" fill="#fff4e6" stroke="#868e96"/><rect x="13" y="22" width="8" height="5" rx="1" fill="#ffd8a8" stroke="#868e96"/></g></svg>';
      document.body.appendChild(d);
      this.pointerEl = d;
    }
    const st = this.api.getAppState();
    const v = sceneCoordsToViewportCoords(
      { sceneX: p[0], sceneY: p[1] },
      {
        zoom: st.zoom,
        offsetLeft: st.offsetLeft,
        offsetTop: st.offsetTop,
        scrollX: st.scrollX,
        scrollY: st.scrollY,
      },
    );
    this.pointerEl.style.display = "block";
    this.pointerEl.style.transform = `translate(${v.x - 4}px, ${v.y - 26}px)`;
  }

  // ── 镜头 ──

  zoomFor() {
    const st = this.api.getAppState();
    if (this.mode === "phone") {
      return Math.max(
        0.6,
        Math.min(2.2, (st.width - 16) / COLUMNS.phone.steps.w),
      );
    }
    return Math.max(0.4, Math.min(1.15, (st.width - 40) / boardWidth("desk")));
  }

  private stopCam() {
    if (this.camAnim) {
      cancelAnimationFrame(this.camAnim);
      this.camAnim = 0;
    }
  }

  private setCam(x: number, y: number, z: number) {
    this.expected = { x, y, z };
    this.api.updateScene({
      appState: { scrollX: x, scrollY: y, zoom: { value: z as never } },
    });
  }

  /** 把场景里 top 这个高度放到视口顶部（留边），平滑移动 */
  private moveTo(top: number, animate = true) {
    const st = this.api.getAppState();
    const z = this.zoomFor();
    const pad = this.mode === "phone" ? 8 : 20;
    // 桌面上屏幕比板宽时居中
    const x = Math.max(pad / z, (st.width / z - boardWidth(this.mode)) / 2);
    const y = 12 / z - top;
    this.stopCam();
    if (!animate || Math.abs(st.zoom.value - z) > 0.01) {
      this.setCam(x, y, z);
      return;
    }
    const y0 = st.scrollY;
    const x0 = st.scrollX;
    const t0 = performance.now();
    const dur = 320;
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / dur);
      const e = 1 - (1 - t) ** 3;
      this.setCam(x0 + (x - x0) * e, y0 + (y - y0) * e, z);
      if (t < 1) {
        this.camAnim = requestAnimationFrame(step);
      } else {
        this.camAnim = 0;
      }
    };
    this.camAnim = requestAnimationFrame(step);
  }

  /** 视口里能看到的场景范围 */
  visible() {
    const st = this.api.getAppState();
    const z = st.zoom.value;
    return { top: -st.scrollY, h: st.height / z };
  }

  /** 让 r 出现在视口里（跟随模式下）；force：学生点了「回到老师这里」 */
  focus(r: Rect, force = false) {
    this.lastFocus = r;
    if (!this.follow && !force) {
      return;
    }
    if (force) {
      this.follow = true;
    }
    const z = this.zoomFor();
    const st = this.api.getAppState();
    const visH = st.height / z;
    const top = -st.scrollY;
    const margin = Math.min(60, visH * 0.12);
    const zoomChanged = Math.abs(st.zoom.value - z) > 0.01;
    if (
      !zoomChanged &&
      !force &&
      r.y >= top + 4 &&
      r.y + r.h <= top + visH - margin
    ) {
      return;
    }
    let newTop: number;
    if (r.h > visH * 0.8) {
      newTop = r.y - 10;
    } else if (r.y + r.h > top + visH - margin) {
      newTop = r.y + r.h - visH * 0.72;
    } else {
      newTop = r.y - visH * 0.25;
    }
    this.moveTo(Math.max(-10, newTop), !zoomChanged);
  }

  /** 屏幕大小变了：重新算缩放，回到刚才看的地方 */
  relayout() {
    if (this.lastFocus) {
      this.focus(this.lastFocus, this.follow);
    } else {
      this.moveTo(0, false);
    }
  }

  backToTeacher() {
    if (this.lastFocus) {
      this.focus(this.lastFocus, true);
    } else {
      this.follow = true;
      this.moveTo(0);
    }
  }
}
