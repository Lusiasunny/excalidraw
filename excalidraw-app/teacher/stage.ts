/**
 * 讲题 v2 的板子（v2 文档 9.3）：Excalidraw 管板书、图、老师的标记、学生的笔；
 * 卡片层是盖在板上的一层普通 HTML，跟着板移动、缩放（屏幕位置 = (板上位置 + scroll) × zoom）。
 *
 * 板上每一样东西是一「块」：读题的标题、题目、图、作答，步骤小标题，一行式子，一张卡片。
 * 块的位置由排版内核（board-core/teach/layout2）算；插进一张卡就重算，下面的块整体平移，0.3 秒动画。
 * 每块的 Excalidraw 元素按「块内坐标」存，块挪了只换原点。
 *
 * 写字：鸿雷板书的文字元素一个字一个字加长（每字约 62 毫秒），老师的笔（挂「莫诺」名牌）跟在最后一个字后面；
 * 线、圈一笔一笔长出来（沿用 v1.0 的 partialOf）。镜头跟着笔走；学生挪开了板就不跟，出「跟随老师」。
 */
import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
  newElementWith,
} from "@excalidraw/excalidraw";
import { syncInvalidIndices } from "@excalidraw/element";

import type { ExcalidrawElement } from "@excalidraw/element/types";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { buildFigure } from "../../board-core/figure/index";
import {
  defaultMode,
  dimsFor,
  keepSpotShift,
  layout2,
  linkPath,
  placePop,
  widthOf,
} from "../../board-core/teach/layout2";
import { markPrims, placeFigure } from "../../board-core/teach/place";
import { spanBoxes, wrapEq, wrapHand } from "../../board-core/teach/text2";

import {
  Ctl,
  cutPolyline,
  imageEl,
  nextId,
  partialOf,
  primEls,
  runFor,
  wait,
} from "./board";
import { ensureChars, HONGLEI_ID, KID_ID, measureHand } from "./font";
import { I } from "./icons";

import type { Anchor, Prim } from "../../board-core/figure/types";
import type { LessonFigure } from "../../board-core/lesson/doc";
import type { Mark } from "../../board-core/lesson/script";
import type {
  Dims,
  LItem,
  LPos,
  LResult,
  Mode2,
  NoteType,
} from "../../board-core/teach/layout2";
import type { WLine } from "../../board-core/teach/text2";

type Skeleton = NonNullable<
  Parameters<typeof convertToExcalidrawElements>[0]
>[number];
type Pt = readonly [number, number];

export const C = {
  ink: "#13173A",
  red: "#E2607A",
  green: "#2FAE8F",
  blue: "#4F7FE0",
  tc: "#9B6BD6",
  soft: "#7F84A6",
  line: "rgba(42,50,99,.12)",
};

/** 字号（v2 文档第 8 节） */
const sizes = (phone: boolean) => ({
  sh0: phone ? 19 : 22,
  prob: phone ? 16 : 19,
  probLH: phone ? 1.85 : 1.9,
  head: phone ? 19 : 22,
  num: phone ? 14 : 16,
  circ: phone ? 24 : 28,
  eq: phone ? 22 : 26,
  eqLH: 1.4,
  kid: phone ? 21 : 25,
  work: phone ? 18 : 20,
});

// ─────────────────────────── 卡片 ───────────────────────────

export interface TqTry {
  a: string;
  ok: boolean;
}

export type NoteData =
  | {
      t: "tq";
      q: string;
      tries: TqTry[];
      hint?: string;
      /** 第二次答错时更小的一问 */
      smaller?: string;
      /** 看了答案（或设置里关了「停下来问我」） */
      answer?: string;
      wait?: boolean;
    }
  | { t: "key"; label?: string; title: string; body: string }
  | {
      t: "you";
      q: string;
      circled?: string;
      a: string;
      /** thinking：老师在想；done：写完了，出「懂了 / 还没懂」 */
      state: "thinking" | "writing" | "done";
      mark?: "got" | "not";
    };

const TYPE_LABEL: Record<NoteType, string> = {
  tq: "老师问你",
  key: "关键",
  you: "你问",
};
export const TYPE_SHORT: Record<NoteType, string> = {
  tq: "老师问",
  key: "关键",
  you: "你问",
};

export const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[
        c
      ]!),
  );

/** 一张卡的 HTML（第 6 轮 D「窗口」：彩色标题栏 + 白里透紫的正文） */
export const cardHTML = (d: NoteData) => {
  const t: NoteType = d.t;
  const label = d.t === "key" && d.label ? d.label : TYPE_LABEL[t];
  const hd = `<div class="hd">${I[t]}<span>${esc(label)}</span></div>`;
  let s = "";
  if (d.t === "tq") {
    s += `<p class="q">${esc(d.q)}</p>`;
    for (const r of d.tries) {
      s += `<p class="try${
        r.ok ? "" : " bad"
      }"><span class="who">你答</span>${esc(r.a)}${
        r.ok
          ? '<span class="ok">✓ 对</span>'
          : '<span class="no">✗ 再想想</span>'
      }</p>`;
    }
    if (d.hint) {
      s += `<p class="hint"><span class="who">提示</span>${esc(d.hint)}</p>`;
    }
    if (d.smaller) {
      s += `<p class="hint"><span class="who">换个问法</span>${esc(
        d.smaller,
      )}</p>`;
    }
    if (d.answer) {
      s += `<p class="try"><span class="who">答案</span>${esc(d.answer)}</p>`;
    }
    if (d.wait) {
      s +=
        '<p class="wait"><span class="who">等你回答</span><span class="dots"><i></i><i></i><i></i></span></p>';
    }
  } else if (d.t === "key") {
    s += `<p><b>${esc(d.title)}</b>${esc(d.body)}</p>`;
  } else {
    s += `<p class="q">${esc(d.q)}</p>`;
    if (d.circled) {
      s += `<p class="cir"><span class="who">圈了这里</span>${esc(
        d.circled,
      )}</p>`;
    }
    if (d.state === "thinking") {
      s +=
        '<p class="wait"><span class="who">老师在想</span><span class="dots"><i></i><i></i><i></i></span></p>';
    } else {
      s += `<p class="ans">${esc(d.a)}</p>`;
    }
    if (d.state === "done") {
      s += `<div class="fb"><button data-fb="got" class="${
        d.mark === "got" ? "on" : ""
      }">懂了</button><button data-fb="not" class="${
        d.mark === "not" ? "on" : ""
      }">还没懂</button></div>`;
    }
  }
  return `<div class="card">${hd}${s}</div>`;
};

// ─────────────────────────── 块 ───────────────────────────

export interface Block extends LItem {
  /** 块内坐标的元素（原点 = 块的左上角） */
  rel: ExcalidrawElement[];
  /** 垫在下面的（荧光笔） */
  under: ExcalidrawElement[];
  /** 现在的原点（动画中会变）和排版给的目标原点 */
  ox: number;
  oy: number;
  placed: boolean;
  w: number;
  /** 卡片 */
  el?: HTMLDivElement;
  data?: NoteData;
  /** 题目：折好的行、行高、字号 */
  lines?: WLine[];
  lineH?: number;
  size?: number;
  text?: string;
  /** 小标题：标题右边从哪开始放小标签 */
  pillX?: number;
  pills?: HTMLDivElement;
  here?: HTMLSpanElement;
  /** 图：锚点（块内坐标）、还没画的讲解层 */
  anchors?: Record<string, Anchor>;
  pending?: Prim[];
  figH?: number;
  /** 作答：每行的 y */
  workRows?: { y: number; w: number }[];
}

export interface StageOpts {
  onFollow?: (follow: boolean, penOut: boolean) => void;
  onFeedback?: (noteId: string, mark: "got" | "not") => void;
  onPill?: () => void;
}

const easeIO = (k: number) =>
  k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;

/** 手画的椭圆圈（一笔，首尾错开一点），点列从左上开始 */
export const ringPts = (
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  n = 44,
): Pt[] => {
  const out: Pt[] = [];
  const a0 = -2.6;
  for (let k = 0; k <= n; k++) {
    const a = a0 + (k / n) * (Math.PI * 2 + 0.5);
    const j = Math.sin(k * 1.7) * 1.4;
    out.push([
      cx + Math.cos(a) * (rx + j),
      cy + Math.sin(a) * (ry + j * 0.6) + k * 0.06,
    ]);
  }
  return out;
};

const convert = (sk: Skeleton[]) =>
  (
    convertToExcalidrawElements(sk, {
      regenerateIds: false,
    }) as ExcalidrawElement[]
  ).map((e) => ({ ...e, locked: true } as ExcalidrawElement));

const sizeOf = (pts: readonly Pt[]) => {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return {
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
  };
};

export const handTextEl = (
  text: string,
  x: number,
  y: number,
  size: number,
  color = C.ink,
  family: number = HONGLEI_ID,
) =>
  convert([
    {
      type: "text",
      id: nextId("t2t"),
      x,
      y,
      text,
      fontSize: size,
      fontFamily: family,
      strokeColor: color,
      lineHeight: 1.25,
    } as unknown as Skeleton,
  ])[0];

export const lineEl = (
  pts: readonly Pt[],
  color: string,
  width = 1.6,
  opts: { opacity?: number; rough?: number } = {},
) => {
  const [x0, y0] = pts[0];
  const rel = pts.map(([x, y]) => [x - x0, y - y0] as [number, number]);
  return convert([
    {
      type: "line",
      id: nextId("t2l"),
      x: x0,
      y: y0,
      points: rel,
      strokeColor: color,
      strokeWidth: width,
      roughness: opts.rough ?? 0,
      opacity: opts.opacity ?? 100,
      roundness: { type: 2 },
      ...sizeOf(rel),
    } as unknown as Skeleton,
  ])[0];
};

/**
 * 块里的元素（相对坐标）挪到板上的位置。同一个元素、同样的偏移就给回上次那个对象：
 * Excalidraw 按对象缓存每个元素画好的图（一个 canvas），每帧都给新对象，它就每帧把看得见的元素全重画一遍
 * （12-18 量到一道题 24 秒新建 2 万多个 canvas，手机上隔一阵来一次 50–80 ms 的垃圾回收）。
 */
const shifted = new WeakMap<
  ExcalidrawElement,
  { dx: number; dy: number; out: ExcalidrawElement }
>();
const shift = (el: ExcalidrawElement, dx: number, dy: number) => {
  if (!dx && !dy) {
    return el;
  }
  const c = shifted.get(el);
  if (c && c.dx === dx && c.dy === dy) {
    return c.out;
  }
  const out = newElementWith(el, { x: el.x + dx, y: el.y + dy });
  shifted.set(el, { dx, dy, out });
  return out;
};

// ─────────────────────────── 板子 ───────────────────────────

export class Stage {
  ctl = new Ctl();
  d: Dims;
  mode: Mode2;
  sz: ReturnType<typeof sizes>;
  blocks: Block[] = [];
  hidden = new Set<NoteType>();
  follow = true;
  /** 写字的速度倍数（设置里的语速） */
  rate = 1;

  private owned = new Set<string>();
  private live = new Map<number, { block: string; el: ExcalidrawElement }>();
  private liveSeq = 0;
  private layer: HTMLDivElement;
  private world: HTMLDivElement;
  private svg: SVGSVGElement;
  private pen: HTMLDivElement;
  private brk: HTMLDivElement;
  private pop: HTMLDivElement | null = null;
  private popFor: string | null = null;
  private last: LResult | null = null;
  private moveAnim = 0;
  private camAnim = 0;
  /** 正在走的那段镜头的 resolve：被新镜头、她拖板子打断时也要 resolve，不然等它的讲解 / 回答会一直卡住 */
  private camRes: (() => void) | null = null;
  private expected: { x: number; y: number; z: number } | null = null;
  private penPos: Pt | null = null;
  private idleTimer = 0;
  private unsub: (() => void) | null = null;
  private renderQueued = false;
  private screen = { w: 0, h: 0 };

  constructor(
    public api: ExcalidrawImperativeAPI,
    host: HTMLElement,
    private opts: StageOpts = {},
  ) {
    const st = api.getAppState();
    this.screen = { w: st.width, h: st.height };
    this.d = dimsFor(st.width, st.height);
    this.mode = defaultMode(this.d);
    this.sz = sizes(this.d.phone);

    this.layer = document.createElement("div");
    this.layer.className = "tv2-layer";
    this.world = document.createElement("div");
    this.world.className = "tv2-world";
    this.svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.svg.setAttribute("class", "tv2-svg");
    this.world.appendChild(this.svg);
    this.pen = document.createElement("div");
    this.pen.className = "tpen";
    this.pen.innerHTML = `${I.tpen}<em>莫诺</em>`;
    this.world.appendChild(this.pen);
    this.brk = document.createElement("div");
    this.brk.className = "brk";
    this.brk.innerHTML = "<i></i><i></i><i></i><i></i>";
    this.world.appendChild(this.brk);
    this.layer.appendChild(this.world);
    host.appendChild(this.layer);

    this.world.addEventListener("click", this.onWorldClick);

    this.unsub = api.onScrollChange((x, y, zoom) => {
      this.applyCam(x, y, zoom.value);
      const e = this.expected;
      if (
        e &&
        (Math.abs(x - e.x) > 1 ||
          Math.abs(y - e.y) > 1 ||
          Math.abs(zoom.value - e.z) > 0.001)
      ) {
        this.userMoved();
      }
    });
    this.setCam(0, 0, this.d.zoom);
    this.applyCam(0, 0, this.d.zoom);
  }

  destroy() {
    this.unsub?.();
    this.stopCam();
    cancelAnimationFrame(this.moveAnim);
    clearTimeout(this.idleTimer);
    this.world.removeEventListener("click", this.onWorldClick);
    this.layer.remove();
  }

  // ── 镜头 ──

  private applyCam(sx: number, sy: number, z: number) {
    this.world.style.transform = `scale(${z}) translate(${sx}px, ${sy}px)`;
  }

  private setCam(x: number, y: number, z: number) {
    this.expected = { x, y, z };
    this.api.updateScene({
      appState: { scrollX: x, scrollY: y, zoom: { value: z as never } },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  }

  private cam() {
    const st = this.api.getAppState();
    return { x: st.scrollX, y: st.scrollY, z: st.zoom.value };
  }

  /** 停下正在走的镜头（等它的照样往下走） */
  private stopCam() {
    cancelAnimationFrame(this.camAnim);
    this.camAnim = 0;
    const r = this.camRes;
    this.camRes = null;
    r?.();
  }

  camTo(t: { x: number; y: number; z?: number }, ms = 450) {
    this.stopCam();
    const f = this.cam();
    const z1 = t.z ?? f.z;
    if (this.ctl.instant) {
      // 快进：镜头直接到
      this.camAnim = 0;
      this.setCam(t.x, t.y, z1);
      return Promise.resolve();
    }
    const t0 = performance.now();
    return new Promise<void>((res) => {
      this.camRes = res;
      const step = (now: number) => {
        const k = Math.min(1, (now - t0) / ms);
        const e = easeIO(k);
        this.setCam(
          f.x + (t.x - f.x) * e,
          f.y + (t.y - f.y) * e,
          f.z + (z1 - f.z) * e,
        );
        if (k < 1) {
          this.camAnim = requestAnimationFrame(step);
        } else {
          this.camAnim = 0;
          this.camRes = null;
          res();
        }
      };
      this.camAnim = requestAnimationFrame(step);
    });
  }

  /** 屏幕坐标 ↔ 板上坐标 */
  s2w(x: number, y: number): Pt {
    const c = this.cam();
    return [x / c.z - c.x, y / c.z - c.y];
  }

  w2s(x: number, y: number): Pt {
    const c = this.cam();
    return [(x + c.x) * c.z, (y + c.y) * c.z];
  }

  /** 镜头里能放心写字的区域（屏幕坐标）：去掉顶栏、开关和下面的字幕、输入栏 */
  private band() {
    const top = this.d.phone ? 96 : 64;
    const dock = this.d.phone ? 132 : 150;
    return {
      t: top + 40,
      b: this.screen.h - dock - 30,
      l: 30,
      r: this.screen.w - 30,
      top,
      dock,
    };
  }

  private inView(x: number, y: number) {
    const [sx, sy] = this.w2s(x, y);
    const b = this.band();
    return sx > b.l && sx < b.r && sy > b.t && sy < b.b;
  }

  private followTarget(x: number, y: number) {
    const z = this.d.zoom;
    const b = this.band();
    if (this.d.phone) {
      return {
        x: 0,
        y: (b.top + (this.screen.h - b.top - b.dock) * 0.45) / z - y,
        z,
      };
    }
    // 电脑：一屏放得下（笔在原点镜头里）就回原点；否则把笔放在屏幕中间偏上
    const [sx, sy] = [(x + 0) * z, (y + 0) * z];
    if (sx < this.screen.w - 60 && sy > b.t - 20 && sy < b.b) {
      return { x: 0, y: 0, z };
    }
    return {
      x: (this.screen.w * 0.5) / z - x,
      y: (this.screen.h * 0.42) / z - y,
      z,
    };
  }

  private keepPen(x: number, y: number) {
    this.penPos = [x, y];
    if (!this.follow) {
      this.opts.onFollow?.(false, !this.inView(x, y));
      return;
    }
    if (this.camAnim) {
      return;
    }
    if (!this.inView(x, y)) {
      void this.camTo(this.followTarget(x, y), 500);
    }
  }

  /** 回看：从板子最上面开始看（手机上整块板放不进一屏，原来会把读题放到屏幕中间，上面空一大块） */
  async toTop(ms = 0) {
    if (!this.blocks.length) {
      return;
    }
    let y0 = Infinity;
    for (const b of this.blocks) {
      y0 = Math.min(y0, this.last?.pos[b.id]?.y ?? b.oy);
    }
    this.setFollow(true);
    const z = this.d.zoom;
    await this.camTo({ x: 0, y: (this.band().top + 12) / z - y0, z }, ms);
  }

  /** 讲完、回看：电脑上整块板缩进一屏（缩得不太小才缩），一眼看全；缩不进就不动，返回 false */
  async overview(ms = 600) {
    if (this.d.phone || !this.blocks.length) {
      return false;
    }
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const b of this.blocks) {
      const p = this.last?.pos[b.id];
      const x = p?.x ?? b.ox;
      const y = p?.y ?? b.oy;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x + b.w);
      y1 = Math.max(y1, y + b.h);
    }
    const top = this.band().top + 12;
    // 下面留出讲完卡的高度
    const bottom = this.screen.h - 240;
    const z0 = this.d.zoom;
    const z = Math.min(
      z0,
      (this.screen.w - 60) / Math.max(1, x1 - x0),
      (bottom - top) / Math.max(1, y1 - y0),
    );
    if (z < z0 * 0.62) {
      return false;
    }
    this.setFollow(true);
    await this.camTo({ x: 30 / z - x0, y: top / z - y0, z }, ms);
    return true;
  }

  async look(id: string, force = false) {
    const b = this.block(id);
    if (!b || (!this.follow && !force)) {
      return;
    }
    if (force) {
      this.setFollow(true);
    }
    const p = this.last?.pos[id];
    const x = p?.x ?? b.ox;
    const y = p?.y ?? b.oy;
    if (
      this.inView(x + 10, y + 10) &&
      this.inView(x + 10, y + Math.min(b.h, 200))
    ) {
      return;
    }
    await this.camTo(this.followTarget(x + 10, y + Math.min(b.h, 120)), 550);
  }

  private userMoved() {
    this.stopCam();
    this.expected = null;
    const st = this.api.getAppState();
    this.expected = { x: st.scrollX, y: st.scrollY, z: st.zoom.value };
    if (this.follow) {
      this.setFollow(false);
    }
    // 15 秒没动板子，自动跟回老师（v2 文档 09 页）
    clearTimeout(this.idleTimer);
    this.idleTimer = window.setTimeout(() => this.backToTeacher(), 15000);
  }

  setFollow(v: boolean) {
    this.follow = v;
    if (v) {
      clearTimeout(this.idleTimer);
    }
    const p = this.penPos;
    this.opts.onFollow?.(v, p ? !this.inView(p[0], p[1]) : false);
  }

  backToTeacher() {
    this.setFollow(true);
    const p = this.penPos;
    if (p) {
      void this.camTo(this.followTarget(p[0], p[1]), 550);
    } else {
      void this.camTo({ x: 0, y: 0, z: this.d.zoom }, 550);
    }
  }

  zoomBy(k: number) {
    const c = this.cam();
    const z = Math.max(0.4, Math.min(3, c.z * k));
    const cx = this.screen.w / 2;
    const cy = this.screen.h / 2;
    const [wx, wy] = this.s2w(cx, cy);
    this.userMoved();
    this.setCam(cx / z - wx, cy / z - wy, z);
  }

  /** 屏幕大小变了：重算尺寸，重新排版 */
  resize(w: number, h: number) {
    if (Math.abs(w - this.screen.w) < 1 && Math.abs(h - this.screen.h) < 1) {
      return;
    }
    const phoneBefore = this.d.phone;
    this.screen = { w, h };
    this.d = dimsFor(w, h);
    if (phoneBefore !== this.d.phone) {
      this.mode = defaultMode(this.d);
      this.sz = sizes(this.d.phone);
    }
    this.relayout(false);
    if (this.follow && this.penPos) {
      void this.camTo(this.followTarget(this.penPos[0], this.penPos[1]), 1);
    }
  }

  // ── 元素 ──

  block(id: string) {
    return this.blocks.find((b) => b.id === id);
  }

  private own(els: ExcalidrawElement[]) {
    els.forEach((e) => this.owned.add(e.id));
  }

  render = () => {
    const els: ExcalidrawElement[] = [];
    for (const b of this.blocks) {
      for (const e of b.under) {
        els.push(shift(e, b.ox, b.oy));
      }
    }
    for (const b of this.blocks) {
      for (const e of b.rel) {
        els.push(shift(e, b.ox, b.oy));
      }
    }
    for (const l of this.live.values()) {
      const b = this.block(l.block);
      els.push(b ? shift(l.el, b.ox, b.oy) : l.el);
    }
    const others = this.api
      .getSceneElementsIncludingDeleted()
      .filter((e) => !this.owned.has(e.id));
    const all = [...els, ...others];
    // 先自己把顺序号（fractional index）理好再交给 Excalidraw：新写的字插在中间，还没有合法的顺序号。
    // 正式版 Excalidraw 收到后自己理（只改不合法的那几个），结果一样；开发版每分钟先查一次，没理好就直接抛错，
    // 这一帧的 render 跟着抛出去（12-18 有声 e2e 讲到一分多钟撞到，之后讲题卡住）。
    syncInvalidIndices(all);
    this.api.updateScene({
      elements: all,
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  };

  /** 下一帧再画（同一帧里几处改动只画一次） */
  private queueRender() {
    if (this.renderQueued) {
      return;
    }
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      this.render();
    });
  }

  /** 学生自己画的（不是老师的元素） */
  studentEls() {
    return this.api
      .getSceneElements()
      .filter((e) => !this.owned.has(e.id) && !e.isDeleted);
  }

  // ── 块：加、排 ──

  private insertAt(b: Block) {
    if (b.step === 0) {
      // 读题这一栏：图紧跟在题目下面（图常常比作答晚到）；卡片放在作答前面
      if (b.id === "r-fig") {
        const prob = this.blocks.findIndex((x) => x.id === "r-prob");
        if (prob >= 0) {
          this.blocks.splice(prob + 1, 0, b);
          return;
        }
      }
      const work = this.blocks.findIndex((x) => x.id === "r-work");
      if (b.kind === "note" && work >= 0) {
        this.blocks.splice(work, 0, b);
        return;
      }
      let i = -1;
      this.blocks.forEach((x, k) => {
        if (x.step === 0) {
          i = k;
        }
      });
      this.blocks.splice(i + 1, 0, b);
      return;
    }
    let i = -1;
    this.blocks.forEach((x, k) => {
      if (x.step <= b.step) {
        i = k;
      }
    });
    this.blocks.splice(i + 1, 0, b);
  }

  private newBlock(
    p: Partial<Block> & Pick<Block, "id" | "kind" | "step" | "h" | "gap">,
  ): Block {
    const b: Block = {
      rel: [],
      under: [],
      ox: 0,
      oy: 0,
      placed: false,
      w: widthOf(this.d, this.mode, p),
      ...p,
    };
    this.insertAt(b);
    return b;
  }

  private items(): LItem[] {
    return this.blocks.map((b) => ({
      id: b.id,
      kind: b.kind,
      step: b.step,
      h: b.h,
      gap: b.gap,
      ntype: b.ntype,
      hidden: b.kind === "note" && !!b.ntype && this.hidden.has(b.ntype),
      textW: b.textW,
    }));
  }

  /** 重新排版：块挪到新位置（anim：0.3 秒动画），卡片、小标签、连线跟着走 */
  relayout(anim = true) {
    // 卡片宽跟着放法变；先按新宽量高
    for (const b of this.blocks) {
      if (b.kind === "note" && b.el) {
        const w = widthOf(this.d, this.mode, b);
        if (w !== b.w || !b.h) {
          b.w = w;
          b.el.style.width = `${w}px`;
        }
        b.h = b.el.offsetHeight || b.h;
      }
    }
    const items = this.items();
    const r = layout2(items, this.d, this.mode);
    this.last = r;
    const moves: {
      b: Block;
      fx: number;
      fy: number;
      tx: number;
      ty: number;
    }[] = [];
    for (const b of this.blocks) {
      const p = r.pos[b.id];
      const gone = !p;
      if (b.kind === "note") {
        this.placeNote(b, p, anim, gone);
        continue;
      }
      if (!p) {
        continue;
      }
      if (!b.placed || !anim) {
        b.ox = p.x;
        b.oy = p.y;
        b.placed = true;
      } else if (b.ox !== p.x || b.oy !== p.y) {
        moves.push({ b, fx: b.ox, fy: b.oy, tx: p.x, ty: p.y });
      }
    }
    this.placeDecor(r);
    cancelAnimationFrame(this.moveAnim);
    if (!moves.length) {
      this.queueRender();
      return;
    }
    const t0 = performance.now();
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / 300);
      const e = easeIO(k);
      for (const m of moves) {
        m.b.ox = m.fx + (m.tx - m.fx) * e;
        m.b.oy = m.fy + (m.ty - m.fy) * e;
      }
      this.render();
      if (k < 1) {
        this.moveAnim = requestAnimationFrame(step);
      } else {
        this.moveAnim = 0;
      }
    };
    this.moveAnim = requestAnimationFrame(step);
  }

  private placeNote(
    b: Block,
    p: LPos | undefined,
    anim: boolean,
    gone: boolean,
  ) {
    const el = b.el!;
    if (gone) {
      el.classList.add("gone");
      b.placed = b.placed && true;
      return;
    }
    const fresh = !b.placed || el.classList.contains("gone");
    if (fresh || !anim) {
      el.style.transition = "none";
    }
    el.style.left = `${p!.x}px`;
    el.style.top = `${p!.y}px`;
    b.ox = p!.x;
    b.oy = p!.y;
    if (fresh || !anim) {
      void el.offsetWidth;
      el.style.transition = "";
    }
    el.classList.remove("gone");
    if (fresh && anim) {
      el.classList.add("fresh");
      requestAnimationFrame(() =>
        requestAnimationFrame(() => el.classList.remove("fresh")),
      );
    }
    b.placed = true;
  }

  /** 小标签（挂在小标题后面）、「讲到这里」、分隔线、连线 */
  private placeDecor(r: LResult) {
    for (const b of this.blocks) {
      if (!b.pills) {
        continue;
      }
      const p = r.pos[b.id];
      if (!p) {
        continue;
      }
      b.pills.style.left = `${p.x + (b.pillX ?? 0)}px`;
      b.pills.style.top = `${p.y + (b.kind === "read" ? 2 : (b.h - 26) / 2)}px`;
    }
    const parts: string[] = [];
    for (const dv of r.dividers) {
      const h = dv.h;
      parts.push(
        `<path class="divd" d="M${dv.x + 4} ${dv.y} Q${dv.x + 2.5} ${
          dv.y + h * 0.3
        } ${dv.x + 4.5} ${dv.y + h * 0.55} T${dv.x + 3.5} ${dv.y + h}"/>`,
      );
    }
    for (const l of r.links) {
      parts.push(
        `<g class="lnk ty-${l.ntype}"><path d="${linkPath(
          l,
        )}"/><circle r="3" cx="${l.from[0].toFixed(1)}" cy="${l.from[1].toFixed(
          1,
        )}"/></g>`,
      );
    }
    this.svg.innerHTML = parts.join("");
    if (this.popFor) {
      this.placePopNow();
    }
  }

  setMode(m: Mode2) {
    if (this.d.phone || m === this.mode) {
      return;
    }
    this.closePop();
    this.keepSpot(() => {
      this.mode = m;
      for (const b of this.blocks) {
        if (b.kind === "eq" || b.kind === "head") {
          b.w = widthOf(this.d, m, b);
        }
      }
      this.relayout(true);
    });
  }

  /** 收起 / 放回一类卡片 */
  setHidden(t: NoteType, v: boolean) {
    if (v) {
      this.hidden.add(t);
    } else {
      this.hidden.delete(t);
    }
    if (this.popFor && this.block(this.popFor)?.ntype === t && !v) {
      this.closePop();
    }
    this.keepSpot(() => this.relayout(true));
  }

  /** 收起 / 放回、换放法时，屏幕中间那一行留在原地 */
  private keepSpot(fn: () => void) {
    const before = this.last?.pos ?? {};
    const items = this.items();
    const [, t] = this.s2w(0, this.band().t);
    const [, bt] = this.s2w(0, this.band().b);
    fn();
    const after = this.last?.pos ?? {};
    const dy = keepSpotShift(before, after, items, { top: t, bottom: bt });
    if (dy) {
      const c = this.cam();
      this.expected = null;
      void this.camTo({ x: c.x, y: c.y - dy, z: c.z }, 300).then(() => {
        const s = this.api.getAppState();
        this.expected = { x: s.scrollX, y: s.scrollY, z: s.zoom.value };
      });
    }
  }

  // ── 写 ──

  private penAt(x: number, y: number, jump: boolean) {
    this.pen.classList.add("on");
    this.pen.style.transition = jump
      ? "left .45s ease, top .45s ease, opacity .25s"
      : "left .06s linear, top .06s linear, opacity .25s";
    this.pen.style.left = `${x - 2}px`;
    this.pen.style.top = `${y - 27}px`;
  }

  penOff() {
    this.pen.classList.remove("on");
  }

  /** 一个文字元素（块内坐标）一个字一个字写出来 */
  async writeText(
    blockId: string,
    el: ExcalidrawElement,
    o: { dt?: number; ctl?: Ctl; pen?: boolean } = {},
  ) {
    const ctl = o.ctl ?? this.ctl;
    const b = this.block(blockId)!;
    const text = (el as unknown as { text: string }).text;
    const size = (el as unknown as { fontSize: number }).fontSize;
    const kid = (el as unknown as { fontFamily: number }).fontFamily === KID_ID;
    const measure = measureHand(size, kid);
    const chars = [...text];
    const key = ++this.liveSeq;
    const pen = o.pen ?? true;
    this.own([el]);
    if (ctl.instant) {
      // 快进（接着听、回看）：整行直接出来，不动笔
      b.rel.push(el);
      this.render();
      return;
    }
    try {
      for (let i = 1; i <= chars.length; i++) {
        await ctl.gate();
        const s = chars.slice(0, i).join("");
        this.live.set(key, {
          block: blockId,
          el: newElementWith(el, { text: s, originalText: s } as never),
        });
        this.render();
        if (pen) {
          const x = b.ox + el.x + measure(s);
          const y = b.oy + el.y + size * 1.08;
          if (i === 1) {
            this.penAt(b.ox + el.x, y, true);
            this.keepPen(b.ox + el.x, y);
            await wait(ctl, 480 / this.rate);
          }
          this.penAt(x, y, false);
          this.keepPen(x, y);
        }
        const ch = chars[i - 1];
        await wait(ctl, (ch.trim() ? o.dt ?? 62 : 16) / this.rate);
      }
    } finally {
      this.live.delete(key);
    }
    b.rel.push(el);
    this.render();
  }

  /** 一笔一笔画（线、圈），块内坐标 */
  async drawEls(
    blockId: string,
    els: ExcalidrawElement[],
    o: { ctl?: Ctl; pen?: boolean; under?: boolean; speed?: number } = {},
  ) {
    const ctl = o.ctl ?? this.ctl;
    const b = this.block(blockId)!;
    this.own(els);
    const key = ++this.liveSeq;
    for (const el of els) {
      await ctl.gate();
      if (el.type === "text") {
        (o.under ? b.under : b.rel).push(el);
        this.render();
        await wait(ctl, 60 / this.rate);
        continue;
      }
      const pts = (el as unknown as { points?: Pt[] }).points;
      let len = 120;
      if (pts) {
        len = 0;
        for (let i = 1; i < pts.length; i++) {
          len += Math.hypot(
            pts[i][0] - pts[i - 1][0],
            pts[i][1] - pts[i - 1][1],
          );
        }
      }
      const ms = Math.max(140, (len / (o.speed ?? 420)) * 1000) / this.rate;
      try {
        await runFor(ctl, ms, (t) => {
          this.live.set(key, { block: blockId, el: partialOf(el, t) });
          this.render();
          if (o.pen && pts) {
            const c = cutPolyline(pts, len * t);
            const q = c[c.length - 1];
            this.penAt(b.ox + el.x + q[0], b.oy + el.y + q[1], false);
          }
        });
      } finally {
        this.live.delete(key);
      }
      (o.under ? b.under : b.rel).push(el);
      this.render();
    }
  }

  /** 整块一下子出现（回看、读题时的题目） */
  private putEls(blockId: string, els: ExcalidrawElement[]) {
    const b = this.block(blockId)!;
    this.own(els);
    b.rel.push(...els);
    this.queueRender();
  }

  // ── 读题这一栏 ──

  addReadHead() {
    const s = this.sz.sh0;
    const b = this.newBlock({
      id: "r-head",
      kind: "read",
      step: 0,
      h: Math.round(s * 1.45),
      gap: 0,
    });
    const el = handTextEl("读题", 0, (b.h - s * 1.25) / 2, s);
    this.putEls(b.id, [el]);
    b.pillX = measureHand(s)("读题") + 12;
    this.addPills(b);
    this.relayout(false);
    return b;
  }

  /** 题目：按栏宽折行，一行一个文字元素；instant 就直接出现，否则一行一行快速写出 */
  async addProblem(text: string, keep: [number, number][], instant = false) {
    await ensureChars(text, this.sz.prob);
    const s = this.sz.prob;
    const lh = s * this.sz.probLH;
    const w = widthOf(this.d, this.mode, { kind: "read", step: 0 });
    const lines = wrapHand(text, w, measureHand(s), keep);
    const b = this.newBlock({
      id: "r-prob",
      kind: "read",
      step: 0,
      h: lines.length * lh,
      gap: 6,
      lines,
      lineH: lh,
      size: s,
      text,
    });
    this.relayout(false);
    const els = lines.map((l, i) =>
      handTextEl(l.text, 0, i * lh + (lh - s * 1.25) / 2, s),
    );
    if (instant) {
      this.putEls(b.id, els);
      return b;
    }
    for (const el of els) {
      await this.writeText(b.id, el, { dt: 14, pen: false });
    }
    return b;
  }

  /** 题干里 [start, end) 这段字底下划线（一行一笔） */
  async underline(start: number, end: number, color = C.ink, ctl?: Ctl) {
    const b = this.block("r-prob");
    if (!b?.lines) {
      return;
    }
    const s = b.size!;
    const lh = b.lineH!;
    const boxes = spanBoxes(b.lines, start, end, measureHand(s));
    const els = boxes.map((bx) => {
      const y = bx.line * lh + (lh + s * 1.25) / 2 + 1;
      return lineEl(
        [
          [bx.x, y],
          [bx.x + bx.w, y + 0.6],
        ],
        color,
        1.5,
      );
    });
    await this.drawEls(b.id, els, { ctl, speed: 260 });
  }

  /** 题干里「求 CD 的长」用红圈圈出来 */
  async ringSpan(start: number, end: number, color = C.red, ctl?: Ctl) {
    const b = this.block("r-prob");
    if (!b?.lines) {
      return;
    }
    const s = b.size!;
    const lh = b.lineH!;
    const boxes = spanBoxes(b.lines, start, end, measureHand(s));
    const els = boxes.map((bx) => {
      const cy = bx.line * lh + lh / 2;
      return lineEl(
        ringPts(bx.x + bx.w / 2, cy, bx.w / 2 + 8, s * 0.62 + 2),
        color,
        1.8,
      );
    });
    await this.drawEls(b.id, els, { ctl, speed: 520 });
  }

  /** 图：题目给的（第 0 步）一笔一笔画；讲解层留着，讲到时再画 */
  async addFigure(fig: LessonFigure, photo: string | null, ctl?: Ctl) {
    if (this.block("r-fig")) {
      return;
    }
    const w = widthOf(this.d, this.mode, { kind: "read", step: 0 });
    if (fig.how === "photo" || fig.how === "none" || !fig.program) {
      if (fig.how === "photo" && photo) {
        await this.addPhoto(photo, w);
      }
      return;
    }
    let built;
    try {
      built = buildFigure(fig.program, { labels: fig.labels });
    } catch {
      return;
    }
    const maxScale = this.d.phone ? 1.15 : 1.25;
    const probe = placeFigure(built, [0, 0], w - 20, maxScale);
    const at: Pt = [(w - probe.w) / 2, 8];
    const placed = placeFigure(built, [at[0], at[1]], w - 20, maxScale);
    const b = this.newBlock({
      id: "r-fig",
      kind: "read",
      step: 0,
      h: probe.h + 16,
      gap: 16,
      anchors: placed.anchors,
      figH: probe.h,
    });
    b.pending = placed.prims.filter((p) => p.step > 0);
    this.relayout(false);
    const given = [...placed.prims.filter((p) => p.step === 0)].sort(
      (p, q) => p.group - q.group,
    );
    const math = built.kind === "几何" || built.kind === "函数";
    const els = this.figEls(given);
    if (math) {
      await this.drawEls(
        b.id,
        els.filter((e) => e.type !== "text"),
        { ctl, speed: 520 },
      );
      await this.drawEls(
        b.id,
        els.filter((e) => e.type === "text"),
        { ctl },
      );
    } else {
      this.putEls(b.id, els);
    }
  }

  /** 图元 → 元素：图上的字用鸿雷板书，线用板书的墨色 */
  figEls(prims: Prim[]) {
    return primEls(prims).map((e) => {
      const patch: Record<string, unknown> = { locked: true };
      if (e.strokeColor === "#1e1e1e") {
        patch.strokeColor = C.ink;
      }
      if (e.type === "text") {
        patch.fontFamily = HONGLEI_ID;
      }
      return newElementWith(e, patch as never);
    });
  }

  private async addPhoto(photo: string, w: number) {
    const img = await new Promise<HTMLImageElement>((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = rej;
      im.src = photo;
    }).catch(() => null);
    if (!img) {
      return;
    }
    const k = Math.min(
      1,
      w / img.width,
      (this.d.phone ? 300 : 380) / img.height,
    );
    const iw = img.width * k;
    const ih = img.height * k;
    const fileId = `photo_${Date.now().toString(36)}` as never;
    this.api.addFiles([
      {
        id: fileId,
        dataURL: photo as never,
        mimeType: "image/jpeg",
        created: Date.now(),
      } as never,
    ]);
    const b = this.newBlock({
      id: "r-fig",
      kind: "read",
      step: 0,
      h: ih + 16,
      gap: 16,
      anchors: {},
      figH: ih,
    });
    this.relayout(false);
    this.putEls(b.id, [
      {
        ...imageEl(fileId, (w - iw) / 2, 8, iw, ih),
        locked: true,
      } as ExcalidrawElement,
    ]);
  }

  hasAnchor(name: string) {
    return !!this.block("r-fig")?.anchors?.[name];
  }

  /** 在图上标一处（读题时的条件、讲解时的「标」） */
  async markFigure(mk: Mark, color?: string, ctl?: Ctl) {
    const b = this.block("r-fig");
    const a = b?.anchors?.[mk.on];
    if (!b || !a) {
      return false;
    }
    // 「圈」一条线段或一段路径：圈在中点像在圈另一个点，改成荧光笔描（回答问题时的标记没经过 attachMarks）
    const m: Mark =
      mk.act === "圈" && (a.kind === "segment" || a.kind === "path")
        ? { ...mk, act: "荧光" }
        : mk;
    const center = this.figCenter();
    // 荧光笔一律黄色（回答时给的蓝色叠在黄色上会发灰）
    const els = this.figEls(
      markPrims(m, a, m.act === "荧光" ? undefined : color, center),
    );
    await this.lookFigure();
    await this.drawEls(b.id, els, { ctl, under: m.act === "荧光", speed: 360 });
    return true;
  }

  private figCenter(): [number, number] | undefined {
    const b = this.block("r-fig");
    if (!b?.anchors) {
      return undefined;
    }
    const pts = Object.values(b.anchors).flatMap((a) =>
      a.kind === "point" ? [a.at] : [],
    );
    if (!pts.length) {
      return undefined;
    }
    return [
      pts.reduce((s, p) => s + p[0], 0) / pts.length,
      pts.reduce((s, p) => s + p[1], 0) / pts.length,
    ];
  }

  /** 讲到图上的讲解层（辅助线、新加的点）：画出来 */
  async drawLayers(names: string[], ctl?: Ctl) {
    const b = this.block("r-fig");
    if (!b?.pending?.length || !names.length) {
      return;
    }
    const prims = b.pending.filter((p) => p.layer && names.includes(p.layer));
    if (!prims.length) {
      return;
    }
    b.pending = b.pending.filter((p) => !prims.includes(p));
    await this.lookFigure();
    await this.drawEls(
      b.id,
      this.figEls([...prims].sort((p, q) => p.group - q.group)),
      {
        ctl,
        speed: 420,
      },
    );
  }

  pendingLayers() {
    return [
      ...new Set(
        (this.block("r-fig")?.pending ?? []).flatMap((p) =>
          p.layer ? [p.layer] : [],
        ),
      ),
    ];
  }

  /** 手机上图在上面：要标图时镜头先回到图（跟随时），标完再回来由下一笔带回去 */
  private async lookFigure() {
    if (!this.d.phone || !this.follow) {
      return;
    }
    const b = this.block("r-fig");
    if (!b) {
      return;
    }
    if (
      this.inView(b.ox + 20, b.oy + 20) &&
      this.inView(b.ox + 20, b.oy + (b.figH ?? b.h) - 10)
    ) {
      return;
    }
    await this.camTo(
      this.followTarget(b.ox, b.oy + (b.figH ?? b.h) * 0.6),
      420,
    );
  }

  /** 学生的作答（照片里认出来的）：一块浅底，蓝色的学生字 */
  async addWork(lines: string[]) {
    if (!lines.length || this.block("r-work")) {
      return;
    }
    const s = this.sz.work;
    const w = widthOf(this.d, this.mode, { kind: "read", step: 0 });
    await ensureChars(lines.join(""), s);
    const rowH = s * 1.5;
    const rows: { y: number; w: number }[] = [];
    const kidMeasure = measureHand(s, true);
    const textEls: ExcalidrawElement[] = [];
    let y = 34;
    for (const l of lines) {
      const segs = wrapEq(l, w - 70, kidMeasure);
      for (let k = 0; k < segs.length; k++) {
        const sg = segs[k];
        textEls.push(
          handTextEl(
            sg,
            16 + (k ? 18 : 0),
            y + (rowH - s * 1.25) / 2,
            s,
            C.blue,
            KID_ID,
          ),
        );
        if (k === segs.length - 1) {
          rows.push({ y, w: 16 + (k ? 18 : 0) + kidMeasure(sg) });
        }
        y += rowH;
      }
    }
    const h = y + 10;
    const b = this.newBlock({
      id: "r-work",
      kind: "read",
      step: 0,
      h,
      gap: 18,
      workRows: rows,
    });
    const box = convert([
      {
        type: "rectangle",
        id: nextId("t2w"),
        x: 0,
        y: 0,
        width: w,
        height: h,
        strokeColor: "rgba(42,50,99,.14)",
        backgroundColor: "rgba(255,255,255,.55)",
        fillStyle: "solid",
        strokeWidth: 1,
        roughness: 0,
        roundness: { type: 3 },
      } as unknown as Skeleton,
    ]);
    const hd = handTextEl("你的作答", 16, 10, 13, C.ink, 2);
    const sub = handTextEl("照片里认出来的", 16 + 64, 11, 12, C.soft, 2);
    this.putEls(b.id, [...box, hd, sub, ...textEls]);
    this.relayout(true);
  }

  /** 作答第 i 行后面打 ✓ 或 ? */
  async markWork(i: number, ok: boolean) {
    const b = this.block("r-work");
    const row = b?.workRows?.[i];
    if (!b || !row) {
      return;
    }
    const s = this.sz.work;
    const x = row.w + 14;
    const cy = row.y + (s * 1.5) / 2;
    if (ok) {
      await this.drawEls(b.id, [
        handTextEl("✓", x, cy - s * 0.62, s * 0.95, C.green),
      ]);
      return;
    }
    const ring = lineEl(ringPts(x + 10, cy, 10, 10, 30), C.red, 1.6);
    await this.drawEls(b.id, [
      ring,
      handTextEl("?", x + 5, cy - 9, 15, C.red, 2),
    ]);
  }

  // ── 步骤 ──

  /** 步骤小标题：圈号一下子出现，标题一个字一个字写 */
  async addHead(
    step: number,
    title: string,
    o: { kid?: boolean; instant?: boolean; ctl?: Ctl } = {},
  ) {
    const s = this.sz.head;
    const cs = this.sz.circ;
    const h = cs + 8;
    await ensureChars(title + String(step), s);
    const first = !this.blocks.some((b) => b.step > 0);
    const b = this.newBlock({
      id: `h${step}`,
      kind: "head",
      step,
      h,
      gap: first ? 0 : 30,
    });
    const titleW = measureHand(s, o.kid)(title);
    b.pillX = cs + 10 + titleW + 12;
    b.textW = cs + 10 + titleW;
    this.addPills(b);
    this.relayout(true);
    const cy = h / 2;
    const ring = convert([
      {
        type: "ellipse",
        id: nextId("t2c"),
        x: 0,
        y: cy - cs / 2,
        width: cs,
        height: cs,
        strokeColor: C.ink,
        backgroundColor: "transparent",
        strokeWidth: 1.4,
        roughness: 1,
        seed: 7 + step,
      } as unknown as Skeleton,
    ])[0];
    const numS = this.sz.num;
    const numW = measureHand(numS)(String(step));
    const num = handTextEl(
      String(step),
      cs / 2 - numW / 2,
      cy - numS * 0.62,
      numS,
    );
    const t = handTextEl(
      title,
      cs + 10,
      cy - s * 0.62,
      s,
      o.kid ? C.blue : C.ink,
      o.kid ? KID_ID : HONGLEI_ID,
    );
    if (o.instant) {
      this.putEls(b.id, [ring, num, t]);
      return b;
    }
    this.putEls(b.id, [ring, num]);
    await this.look(b.id);
    await this.writeText(b.id, t, { ctl: o.ctl });
    return b;
  }

  /** 一行式子：写出来（太长在等号前面断成两行）；kid = 学生写的（蓝色、另一种手写体） */
  async addEq(
    step: number,
    text: string,
    o: {
      kid?: boolean;
      tick?: boolean;
      instant?: boolean;
      ctl?: Ctl;
      id?: string;
    } = {},
  ) {
    const s = o.kid ? this.sz.kid : this.sz.eq;
    await ensureChars(text, s);
    const lh = s * this.sz.eqLH;
    const ind = this.d.eqInd;
    const w = widthOf(this.d, this.mode, { kind: "eq", step });
    const measure = measureHand(s, o.kid);
    const segs = wrapEq(text, w - ind - (o.tick ? 30 : 0), measure);
    const n = this.blocks.filter(
      (b) => b.step === step && b.kind === "eq",
    ).length;
    const b = this.newBlock({
      id: o.id ?? `l${step}-${n}-${Date.now().toString(36)}`,
      kind: "eq",
      step,
      h: segs.length * lh,
      gap: 4,
      text,
      size: s,
    });
    const els = segs.map((sg, i) =>
      handTextEl(
        sg,
        ind + (i ? 26 : 0),
        i * lh + (lh - s * 1.25) / 2,
        s,
        o.kid ? C.blue : C.ink,
        o.kid ? KID_ID : HONGLEI_ID,
      ),
    );
    b.textW = Math.max(...segs.map((sg, i) => (i ? 26 : 0) + measure(sg)));
    this.relayout(true);
    if (o.instant) {
      this.putEls(b.id, els);
    } else {
      for (const el of els) {
        await this.writeText(b.id, el, { ctl: o.ctl });
      }
    }
    if (o.tick) {
      await this.drawEls(b.id, [
        handTextEl(
          "✓",
          ind + b.textW + 16,
          (segs.length - 1) * lh + (lh - s * 1.1) / 2,
          s * 0.9,
          C.green,
        ),
      ]);
    }
    return b;
  }

  /** 绿圈圈出最后的结果（或红圈圈出要注意的一处 token） */
  async ringEq(id: string, color = C.green, token?: string, ctl?: Ctl) {
    const b = this.block(id);
    if (!b || !b.text) {
      return;
    }
    const s = b.size!;
    const lh = s * this.sz.eqLH;
    const measure = measureHand(s, false);
    const ind = this.d.eqInd;
    let x0 = ind;
    let w = b.textW ?? measure(b.text);
    if (token) {
      const i = b.text.indexOf(token);
      if (i < 0) {
        return;
      }
      x0 = ind + measure(b.text.slice(0, i));
      w = measure(token);
    }
    const lines = Math.round(b.h / lh);
    const cy = token ? lh / 2 : b.h / 2;
    const ry = token ? s * 0.6 : (lines * lh) / 2 - 2;
    await this.drawEls(
      id,
      [lineEl(ringPts(x0 + w / 2, cy, w / 2 + 12, ry + 2), color, 2)],
      {
        ctl,
        speed: 600,
      },
    );
  }

  // ── 卡片 ──

  private addPills(b: Block) {
    const p = document.createElement("div");
    p.className = "pills";
    p.dataset.block = b.id;
    this.world.appendChild(p);
    b.pills = p;
    const here = document.createElement("span");
    here.className = "here";
    here.textContent = "讲到这里";
    p.appendChild(here);
    b.here = here;
  }

  /** 加一张卡：插在那一步最后面（读题的卡放在作答前面） */
  addNote(step: number, data: NoteData, id = nextId(`n${data.t}`)) {
    const el = document.createElement("div");
    el.className = `nt ty-${data.t}`;
    el.dataset.id = id;
    el.innerHTML = cardHTML(data);
    const w = widthOf(this.d, this.mode, { kind: "note", step });
    el.style.width = `${w}px`;
    el.classList.add("fresh");
    this.world.appendChild(el);
    const b = this.newBlock({
      id,
      kind: "note",
      step,
      h: el.offsetHeight,
      gap: step === 0 ? 18 : 10,
      ntype: data.t,
      el,
      data,
      w,
    });
    this.hookCard(b);
    // 小标签
    const head = this.headOf(step);
    if (head?.pills) {
      const pill = document.createElement("button");
      pill.className = `pill ty-${data.t}`;
      pill.dataset.id = id;
      pill.innerHTML = `${I[data.t]}<span>${TYPE_SHORT[data.t]}</span>`;
      head.pills.insertBefore(pill, head.here ?? null);
    }
    this.relayout(true);
    return b;
  }

  private headOf(step: number) {
    return step === 0 ? this.block("r-head") : this.block(`h${step}`);
  }

  private hookCard(b: Block) {
    b.el!.querySelectorAll<HTMLButtonElement>("[data-fb]").forEach((btn) => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const m = btn.dataset.fb as "got" | "not";
        if (b.data?.t === "you") {
          b.data.mark = m;
          this.updNote(b.id, b.data);
        }
        this.opts.onFeedback?.(b.id, m);
      };
    });
  }

  updNote(id: string, data: NoteData) {
    const b = this.block(id);
    if (!b?.el) {
      return;
    }
    b.data = data;
    b.el.innerHTML = cardHTML(data);
    this.hookCard(b);
    if (this.popFor === id && this.pop) {
      this.fillPop(b);
    }
    this.relayout(true);
  }

  noteData(id: string) {
    return this.block(id)?.data;
  }

  /** 卡片里的回答一个字一个字写出来，老师的笔跟着走（卡片收起着就写在点开的卡里） */
  async writeNote(id: string, sel = ".ans", ctl?: Ctl) {
    const b = this.block(id);
    if (!b?.el) {
      return;
    }
    const inPop = !!b.ntype && this.hidden.has(b.ntype);
    if (inPop) {
      this.openPop(id);
    }
    const root = (inPop ? this.pop : b.el)?.querySelector<HTMLElement>(sel);
    if (!root) {
      return;
    }
    const spans = charify(root);
    spans.forEach((c) => (c.style.opacity = "0"));
    const c = ctl ?? this.ctl;
    for (let i = 0; i < spans.length; i++) {
      await c.gate();
      const sp = spans[i];
      sp.style.opacity = "1";
      const r = sp.getBoundingClientRect();
      const lr = this.layer.getBoundingClientRect();
      const [x, y] = this.s2w(
        r.right - lr.left,
        r.top - lr.top + r.height * 0.92,
      );
      if (i === 0) {
        const [x0] = this.s2w(r.left - lr.left, 0);
        this.penAt(x0, y, true);
        this.keepPen(x0, y);
        await wait(c, 420 / this.rate);
      }
      this.penAt(x, y, false);
      this.keepPen(x, y);
      await wait(c, (sp.textContent?.trim() ? 58 : 16) / this.rate);
    }
    await wait(c, 200);
    this.penOff();
  }

  // ── 收起后点开的卡 ──

  private onWorldClick = (e: MouseEvent) => {
    const t = e.target as HTMLElement;
    const pill = t.closest<HTMLElement>(".pill");
    if (pill?.dataset.id) {
      if (this.popFor === pill.dataset.id) {
        this.closePop();
      } else {
        this.openPop(pill.dataset.id);
      }
      this.opts.onPill?.();
      return;
    }
    if (t.closest(".px")) {
      this.closePop();
    }
  };

  private fillPop(b: Block) {
    this.pop!.className = `pop show ty-${b.ntype}`;
    this.pop!.innerHTML = `<button class="px" aria-label="收起">×</button><div class="nt ty-${
      b.ntype
    } at-pop">${cardHTML(b.data!)}</div>`;
    this.pop!.querySelectorAll<HTMLButtonElement>("[data-fb]").forEach(
      (btn) => {
        btn.onclick = (e) => {
          e.stopPropagation();
          const m = btn.dataset.fb as "got" | "not";
          if (b.data?.t === "you") {
            b.data.mark = m;
            this.updNote(b.id, b.data);
          }
          this.opts.onFeedback?.(b.id, m);
        };
      },
    );
  }

  openPop(id: string) {
    const b = this.block(id);
    if (!b?.data) {
      return;
    }
    if (!this.pop) {
      this.pop = document.createElement("div");
      this.world.appendChild(this.pop);
    }
    this.world
      .querySelectorAll(".pill.open")
      .forEach((p) => p.classList.remove("open"));
    this.world.querySelector(`.pill[data-id="${id}"]`)?.classList.add("open");
    this.popFor = id;
    this.fillPop(b);
    this.placePopNow();
  }

  closePop() {
    if (!this.pop) {
      return;
    }
    this.pop.classList.remove("show");
    this.world
      .querySelectorAll(".pill.open")
      .forEach((p) => p.classList.remove("open"));
    this.popFor = null;
  }

  private placePopNow() {
    const id = this.popFor;
    const pop = this.pop;
    if (!id || !pop) {
      return;
    }
    const pill = this.world.querySelector<HTMLElement>(
      `.pill[data-id="${id}"]`,
    );
    const b = this.block(id);
    if (!pill || !b) {
      return;
    }
    const lr = this.layer.getBoundingClientRect();
    const r = pill.getBoundingClientRect();
    const [x0, y0] = this.s2w(r.left - lr.left, r.top - lr.top);
    const [x1, y1] = this.s2w(r.right - lr.left, r.bottom - lr.top);
    const box = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    const head = this.headOf(b.step);
    const col = head ? this.last?.pos[head.id]?.col : undefined;
    const notes = this.blocks
      .filter(
        (n) =>
          n.kind === "note" &&
          n.placed &&
          !(n.ntype && this.hidden.has(n.ntype)),
      )
      .map((n) => ({ x: n.ox, y: n.oy, w: n.w, h: n.h }));
    pop.style.width = `${this.d.phone ? this.d.colW : 340}px`;
    const ph = pop.offsetHeight;
    const p = placePop(this.d, this.mode, box, ph, {
      col,
      inRead: b.step === 0,
      notes,
    });
    pop.style.left = `${p.x}px`;
    pop.style.top = `${p.y}px`;
    pop.style.width = `${p.w}px`;
    pop.style.setProperty(this.d.phone ? "--ax" : "--ay", `${p.caret}px`);
    pop.classList.toggle("nocaret", p.noCaret);
    pop.classList.toggle("cbody", p.caretOnBody);
  }

  // ── 讲到这里、圈的地方 ──

  hereOn(step: number | null) {
    this.world
      .querySelectorAll(".here.on")
      .forEach((h) => h.classList.remove("on"));
    if (step === null) {
      return;
    }
    this.headOf(step)?.here?.classList.add("on");
  }

  showBrk(r: { x: number; y: number; w: number; h: number } | null) {
    if (!r) {
      this.brk.style.opacity = "0";
      return;
    }
    this.brk.style.left = `${r.x - 10}px`;
    this.brk.style.top = `${r.y - 10}px`;
    this.brk.style.width = `${r.w + 20}px`;
    this.brk.style.height = `${r.h + 20}px`;
    this.brk.style.opacity = "1";
  }

  /** 板上每一块的位置和属于哪一步（认「圈的是哪一步」用） */
  boxes() {
    return this.blocks
      .filter(
        (b) =>
          b.placed &&
          !(b.kind === "note" && b.ntype && this.hidden.has(b.ntype)),
      )
      .map((b) => ({
        id: b.id,
        x: b.ox,
        y: b.oy,
        w: b.kind === "eq" ? (b.textW ?? b.w) + this.d.eqInd : b.w,
        h: b.h,
        step: b.step,
        figure: b.id === "r-fig",
        kind: b.kind,
        text: b.text,
      }));
  }

  /**
   * 长按「这步可能讲错了」（第 21 页）：屏幕上这一点落在哪一行板书上。
   * 只认讲解步骤里的式子和小标题（题目、图、卡片不算）。
   */
  lineAt(clientX: number, clientY: number) {
    const st = this.api.getAppState();
    const z = st.zoom.value;
    const x = (clientX - st.offsetLeft) / z - st.scrollX;
    const y = (clientY - st.offsetTop) / z - st.scrollY;
    const pad = 8 / z;
    const hit = this.blocks.find((b) => {
      if (!b.placed || b.step < 1 || !b.text) {
        return false;
      }
      if (b.kind !== "eq" && b.kind !== "head") {
        return false;
      }
      const w = b.kind === "eq" ? (b.textW ?? b.w) + this.d.eqInd : b.w;
      return (
        x >= b.ox - pad &&
        x <= b.ox + w + pad &&
        y >= b.oy - pad &&
        y <= b.oy + b.h + pad
      );
    });
    return hit ? { step: hit.step, text: hit.text! } : null;
  }

  /** 存成图片用：每张没收起的卡片（板上坐标）和内容 */
  cards() {
    return this.blocks
      .filter(
        (b) =>
          b.kind === "note" &&
          b.placed &&
          b.data &&
          !(b.ntype && this.hidden.has(b.ntype)),
      )
      .map((b) => ({
        x: b.ox,
        y: b.oy,
        w: b.w,
        h: b.el?.offsetHeight ?? b.h,
        data: b.data!,
      }));
  }

  /** 从提问记录「去板上看」进来：这一步的你问卡闪一下 */
  flashStep(step: number) {
    for (const b of this.blocks) {
      if (b.step === step && b.kind === "note" && b.ntype === "you" && b.el) {
        const el = b.el;
        el.classList.remove("flash");
        void el.offsetWidth;
        el.classList.add("flash");
        window.setTimeout(() => el.classList.remove("flash"), 2400);
      }
    }
  }

  /** 最后一块属于哪一步的位置（回答提问时镜头去那里） */
  lastOf(step: number) {
    let r: Block | null = null;
    for (const b of this.blocks) {
      if (b.step === step) {
        r = b;
      }
    }
    return r;
  }

  clear() {
    for (const b of this.blocks) {
      b.el?.remove();
      b.pills?.remove();
    }
    this.blocks = [];
    this.live.clear();
    this.svg.innerHTML = "";
    this.closePop();
    this.render();
  }
}

/** 把一段 DOM 里的字拆成一个字一个 span（卡片里逐字写） */
export const charify = (root: HTMLElement) => {
  const out: HTMLSpanElement[] = [];
  const wk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const ns: Text[] = [];
  while (wk.nextNode()) {
    ns.push(wk.currentNode as Text);
  }
  for (const n of ns) {
    const t = n.nodeValue;
    if (!t || n.parentElement?.classList.contains("c")) {
      continue;
    }
    const fr = document.createDocumentFragment();
    for (const ch of t) {
      const sp = document.createElement("span");
      sp.className = "c";
      sp.textContent = ch;
      fr.appendChild(sp);
      out.push(sp);
    }
    n.parentNode!.replaceChild(fr, n);
  }
  return out;
};
