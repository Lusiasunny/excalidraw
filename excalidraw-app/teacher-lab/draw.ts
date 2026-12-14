/**
 * 讲题实验 1：三种「一笔一笔画」的做法，接口一样，方便同一张图对比。
 *
 * - A 画布上长出来：每一帧给正在画的元素换一份更长的点列（newElementWith），updateScene 重画。
 * - B 盖一层 SVG 动画：在画布上方放一层 SVG，用遮罩 + stroke-dashoffset 让线条长出来
 *   （excalidraw-animate 的思路），一笔画完再把真元素放进画布、拿掉这层。
 * - C 整笔出现（对照组）：到时间就把整个元素放上去，不画过程。
 *
 * 三种做法里文字都在画布上逐字出现（写字的几种做法在实验 2 单独比）。
 * Ctl 让外面可以随时暂停 / 继续（实验 3），暂停时停在当前帧。
 */
import {
  CaptureUpdateAction,
  sceneCoordsToViewportCoords,
} from "@excalidraw/excalidraw";
import { newElementWith } from "@excalidraw/element";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

export type Approach = "A" | "B" | "C";

export interface DrawOpts {
  /** 画线速度，像素 / 秒（场景坐标） */
  speed: number;
  /** 写字速度，字 / 秒 */
  cps: number;
  /** 每一笔至少多长时间（毫秒） */
  minMs: number;
  /** 显示跟着笔走的粉笔 */
  pointer: boolean;
}

export const DEFAULT_OPTS: DrawOpts = {
  speed: 420,
  cps: 12,
  minMs: 120,
  pointer: true,
};

type Pt = readonly [number, number];

/** 控制器：暂停 / 继续，记录最后一次改画布的时间（实验 3 量「暂停后多久真的停住」） */
export class Ctl {
  paused = false;
  lastSceneChange = 0;
  private waiters: Array<() => void> = [];
  pause() {
    this.paused = true;
  }
  resume() {
    this.paused = false;
    const w = this.waiters;
    this.waiters = [];
    w.forEach((f) => f());
  }
  waitIfPaused(): Promise<void> {
    if (!this.paused) {
      return Promise.resolve();
    }
    return new Promise((res) => this.waiters.push(res));
  }
}

// ───────────────────────── 帧时间采样 ─────────────────────────

export interface FrameStats {
  frames: number;
  fps: number;
  p50: number;
  p95: number;
  max: number;
  /** 超过 50 ms 的帧（肉眼能感到卡） */
  jank50: number;
  longTasks: number;
  longTaskMs: number;
}

const pct = (sorted: number[], p: number) =>
  sorted.length
    ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]
    : 0;

export const startSampler = () => {
  const ts: number[] = [];
  let on = true;
  const loop = (t: number) => {
    ts.push(t);
    if (on) {
      requestAnimationFrame(loop);
    }
  };
  requestAnimationFrame(loop);
  const lt: number[] = [];
  let po: PerformanceObserver | null = null;
  try {
    po = new PerformanceObserver((list) =>
      list.getEntries().forEach((e) => lt.push(e.duration)),
    );
    po.observe({ type: "longtask", buffered: false });
  } catch {
    po = null;
  }
  return (): FrameStats => {
    on = false;
    po?.disconnect();
    const d: number[] = [];
    for (let i = 1; i < ts.length; i++) {
      d.push(ts[i] - ts[i - 1]);
    }
    const s = [...d].sort((a, b) => a - b);
    const span = ts.length > 1 ? ts[ts.length - 1] - ts[0] : 1;
    const r = (x: number) => Math.round(x * 10) / 10;
    return {
      frames: d.length,
      fps: r((d.length / span) * 1000),
      p50: r(pct(s, 0.5)),
      p95: r(pct(s, 0.95)),
      max: r(s[s.length - 1] || 0),
      jank50: d.filter((x) => x > 50).length,
      longTasks: lt.length,
      longTaskMs: Math.round(lt.reduce((a, b) => a + b, 0)),
    };
  };
};

// ───────────────────────── 几何小工具 ─────────────────────────

const plen = (pts: readonly Pt[]) => {
  let l = 0;
  for (let i = 1; i < pts.length; i++) {
    l += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  return l;
};

/** 折线从起点走 d 的那一段（最后一个点插值） */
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

/** 画一个元素要多长时间 */
export const durationOf = (el: ExcalidrawElement, o: DrawOpts) => {
  if (el.type === "text") {
    const n = [...(el as unknown as { text: string }).text].length;
    return Math.max(o.minMs, (n / o.cps) * 1000);
  }
  if (isLinear(el)) {
    return Math.max(o.minMs, (plen(pointsOf(el)) / o.speed) * 1000);
  }
  return o.minMs;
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
  return el;
};

/** 元素画到 t 时笔尖在哪（场景坐标） */
const penAt = (el: ExcalidrawElement, t: number): Pt => {
  if (isLinear(el)) {
    const pts = pointsOf(el);
    const c = cutPolyline(pts, plen(pts) * Math.min(1, t));
    const last = c[c.length - 1];
    return [el.x + last[0], el.y + last[1]];
  }
  return [el.x + el.width * Math.min(1, t), el.y + el.height];
};

// ───────────────────────── 画板：已画完的 + 正在画的 ─────────────────────────

export class Stage {
  done: ExcalidrawElement[] = [];
  live: ExcalidrawElement | null = null;
  pointerEl: HTMLDivElement | null = null;
  updates = 0;
  updateMs = 0;

  constructor(public api: ExcalidrawImperativeAPI, public ctl = new Ctl()) {}

  render() {
    const t0 = performance.now();
    const els = this.live ? [...this.done, this.live] : this.done;
    this.api.updateScene({
      elements: els,
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    this.updates++;
    this.updateMs += performance.now() - t0;
    this.ctl.lastSceneChange = performance.now();
  }

  commit(el: ExcalidrawElement) {
    this.live = null;
    this.done.push(el);
    this.render();
  }

  /** 把一组元素直接放上去（不画过程），例如题目、已经讲过的部分 */
  put(els: ExcalidrawElement[]) {
    this.done.push(...els);
    this.render();
  }

  remove(ids: Set<string>) {
    this.done = this.done.filter((e) => !ids.has(e.id));
    this.render();
  }

  replace(map: Map<string, ExcalidrawElement>) {
    this.done = this.done.map((e) => map.get(e.id) ?? e);
    this.render();
  }

  toViewport(p: Pt) {
    const st = this.api.getAppState();
    return sceneCoordsToViewportCoords(
      { sceneX: p[0], sceneY: p[1] },
      {
        zoom: st.zoom,
        offsetLeft: st.offsetLeft,
        offsetTop: st.offsetTop,
        scrollX: st.scrollX,
        scrollY: st.scrollY,
      },
    );
  }

  showPointer(p: Pt | null) {
    if (!p) {
      if (this.pointerEl) {
        this.pointerEl.style.display = "none";
      }
      return;
    }
    if (!this.pointerEl) {
      const d = document.createElement("div");
      d.className = "lab-chalk";
      d.innerHTML =
        '<svg width="34" height="34" viewBox="0 0 34 34"><g transform="rotate(35 17 17)"><rect x="13" y="2" width="8" height="24" rx="2" fill="#fff4e6" stroke="#868e96"/><rect x="13" y="22" width="8" height="5" rx="1" fill="#ffd8a8" stroke="#868e96"/></g></svg>';
      Object.assign(d.style, {
        position: "fixed",
        left: "0px",
        top: "0px",
        pointerEvents: "none",
        zIndex: "50",
      } as CSSStyleDeclaration);
      document.body.appendChild(d);
      this.pointerEl = d;
    }
    const v = this.toViewport(p);
    this.pointerEl.style.display = "block";
    this.pointerEl.style.transform = `translate(${v.x - 4}px, ${v.y - 30}px)`;
  }
}

/** 按时间推进的帧循环；暂停时时间不走 */
const runFor = (
  stage: Stage,
  ms: number,
  onFrame: (t: number) => void,
): Promise<void> =>
  new Promise((resolve) => {
    let elapsed = 0;
    let last = performance.now();
    const tick = async (now: number) => {
      if (stage.ctl.paused) {
        await stage.ctl.waitIfPaused();
        last = performance.now();
        requestAnimationFrame(tick);
        return;
      }
      elapsed += Math.max(0, now - last);
      last = now;
      const t = Math.min(1, elapsed / ms);
      onFrame(t);
      if (t >= 1) {
        resolve();
      } else {
        requestAnimationFrame(tick);
      }
    };
    requestAnimationFrame(tick);
  });

// ───────────────────────── A：画布上长出来 ─────────────────────────

export const drawA = async (
  stage: Stage,
  el: ExcalidrawElement,
  o: DrawOpts,
) => {
  const ms = durationOf(el, o);
  await runFor(stage, ms, (t) => {
    stage.live = partialOf(el, t);
    stage.render();
    if (o.pointer) {
      stage.showPointer(penAt(el, t));
    }
  });
  stage.commit(el);
};

// ───────────────────────── B：SVG 覆盖层 ─────────────────────────

const SVGNS = "http://www.w3.org/2000/svg";

export class Overlay {
  svg: SVGSVGElement;
  g: SVGGElement;
  defs: SVGDefsElement;
  private n = 0;
  constructor(private stage: Stage) {
    this.svg = document.createElementNS(SVGNS, "svg");
    Object.assign(this.svg.style, {
      position: "fixed",
      left: "0px",
      top: "0px",
      width: "100vw",
      height: "100vh",
      pointerEvents: "none",
      zIndex: "40",
    } as CSSStyleDeclaration);
    this.defs = document.createElementNS(SVGNS, "defs");
    this.g = document.createElementNS(SVGNS, "g");
    this.svg.append(this.defs, this.g);
    document.body.appendChild(this.svg);
    this.sync();
  }
  /** 覆盖层的坐标跟画布的缩放、滚动对齐 */
  sync() {
    const st = this.stage.api.getAppState();
    const z = st.zoom.value;
    this.g.setAttribute(
      "transform",
      `translate(${st.offsetLeft} ${st.offsetTop}) scale(${z}) translate(${st.scrollX} ${st.scrollY})`,
    );
  }
  destroy() {
    this.svg.remove();
  }
  /** 画一条线，返回动画对象和删掉这条线的函数 */
  strokeFor(el: ExcalidrawElement, ms: number) {
    const pts = pointsOf(el)
      .map(([x, y]) => `${el.x + x},${el.y + y}`)
      .join(" ");
    const L = plen(pointsOf(el)) + 2;
    const id = `labm${++this.n}`;
    const w =
      el.type === "freedraw" ? el.strokeWidth * 3 : Math.max(1, el.strokeWidth);
    const mask = document.createElementNS(SVGNS, "mask");
    mask.setAttribute("id", id);
    mask.setAttribute("maskUnits", "userSpaceOnUse");
    const mp = document.createElementNS(SVGNS, "polyline");
    mp.setAttribute("points", pts);
    Object.assign(mp.style, {
      fill: "none",
      stroke: "#fff",
      strokeWidth: String(w + 8),
      strokeLinecap: "round",
      strokeLinejoin: "round",
      strokeDasharray: String(L),
      strokeDashoffset: String(L),
    } as CSSStyleDeclaration);
    mask.appendChild(mp);
    this.defs.appendChild(mask);
    const vis = document.createElementNS(SVGNS, "polyline");
    vis.setAttribute("points", pts);
    vis.setAttribute("mask", `url(#${id})`);
    Object.assign(vis.style, {
      fill: "none",
      stroke: el.strokeColor,
      strokeWidth: String(w),
      strokeLinecap: "round",
      strokeLinejoin: "round",
      opacity: String(el.opacity / 100),
    } as CSSStyleDeclaration);
    if (el.strokeStyle === "dashed") {
      vis.style.strokeDasharray = `8 ${8 + el.strokeWidth}`;
    }
    this.g.appendChild(vis);
    const anim = mp.animate(
      [{ strokeDashoffset: String(L) }, { strokeDashoffset: "0" }],
      { duration: ms, fill: "forwards", easing: "linear" },
    );
    return {
      anim,
      remove: () => {
        vis.remove();
        mask.remove();
      },
    };
  }
}

export const drawB = async (
  stage: Stage,
  overlay: Overlay,
  el: ExcalidrawElement,
  o: DrawOpts,
) => {
  if (!isLinear(el)) {
    // 文字：和 A 一样在画布上逐字出现
    await drawA(stage, el, o);
    return;
  }
  const ms = durationOf(el, o);
  overlay.sync();
  const { anim, remove } = overlay.strokeFor(el, ms);
  // 粉笔跟着走：读动画进度；暂停时暂停动画
  await new Promise<void>((resolve) => {
    const tick = async () => {
      if (stage.ctl.paused) {
        anim.pause();
        await stage.ctl.waitIfPaused();
        anim.play();
      }
      const t = Math.min(1, Number(anim.currentTime ?? 0) / ms);
      if (o.pointer) {
        stage.showPointer(penAt(el, t));
      }
      stage.ctl.lastSceneChange = performance.now();
      if (anim.playState === "finished" || t >= 1) {
        resolve();
      } else {
        requestAnimationFrame(tick);
      }
    };
    requestAnimationFrame(tick);
  });
  stage.commit(el);
  // 等画布真的画出这一笔，再拿掉覆盖层，免得闪一下
  await new Promise((r) =>
    requestAnimationFrame(() => requestAnimationFrame(r)),
  );
  remove();
};

// ───────────────────────── C：整笔出现 ─────────────────────────

export const drawC = async (
  stage: Stage,
  el: ExcalidrawElement,
  o: DrawOpts,
) => {
  const ms = durationOf(el, o);
  stage.commit(el);
  if (o.pointer) {
    stage.showPointer(penAt(el, 1));
  }
  await runFor(stage, ms, () => {});
};

/** 按顺序画一组元素 */
export const drawAll = async (
  stage: Stage,
  approach: Approach,
  els: ExcalidrawElement[],
  o: DrawOpts,
  overlay?: Overlay,
) => {
  for (const el of els) {
    await stage.ctl.waitIfPaused();
    if (approach === "A") {
      await drawA(stage, el, o);
    } else if (approach === "B") {
      await drawB(stage, overlay!, el, o);
    } else {
      await drawC(stage, el, o);
    }
  }
  stage.showPointer(null);
};
