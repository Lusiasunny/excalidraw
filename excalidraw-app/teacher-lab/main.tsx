/**
 * 讲题实验页（只在本机开发服务器上用：http://localhost:3001/teacher-lab.html）。
 * 页面只放一块白板（只读模式），实验由 Playwright 通过 window.lab 驱动，见 run-lab.mjs。
 */
import { useState } from "react";
import { createRoot } from "react-dom/client";

import { Excalidraw } from "@excalidraw/excalidraw";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { FIGURES, foot, placeFigure } from "./figures";
import { primsToElements } from "./elements";
import {
  DEFAULT_OPTS,
  drawAll,
  durationOf,
  Overlay,
  Stage,
  startSampler,
} from "./draw";
import { formulaImage, revealImage, strokeLine, textLine } from "./text";
import { runLesson } from "./player";

import type { Approach, DrawOpts } from "./draw";
import type { P } from "./figures";

let API: ExcalidrawImperativeAPI | null = null;

const ready = () =>
  new Promise<ExcalidrawImperativeAPI>((resolve) => {
    const check = () => (API ? resolve(API) : setTimeout(check, 50));
    check();
  });

/** 把场景里 (x, y, w, h) 这块放进视口，留边 */
const fit = (
  api: ExcalidrawImperativeAPI,
  x: number,
  y: number,
  w: number,
  h: number,
) => {
  const st = api.getAppState();
  const pad = 24;
  const z = Math.min(2, (st.width - pad * 2) / w, (st.height - pad * 2) / h);
  api.updateScene({
    appState: {
      zoom: { value: z as never },
      scrollX: pad / z - x,
      scrollY: pad / z - y,
    },
  });
  return z;
};

const ptsAbs = (el: ExcalidrawElement): P[] =>
  ((el as unknown as { points: [number, number][] }).points || []).map(
    ([x, y]) => [el.x + x, el.y + y] as P,
  );

/** 精度检查：几何看垂足是否在 AB 上且 CD⊥AB；函数看折线和真实抛物线最大差多少像素 */
const precision = (
  name: string,
  fig: ReturnType<typeof placeFigure>,
  scene: readonly ExcalidrawElement[],
) => {
  if (name === "geometry") {
    const { A, B, C, D } = fig.anchors;
    const cd = scene.find((e) => e.id === fig.notes[1].id)!;
    const [c, d] = ptsAbs(cd);
    const f = foot(C, A, B);
    const ab = [B[0] - A[0], B[1] - A[1]];
    const v = [d[0] - c[0], d[1] - c[1]];
    const cos =
      Math.abs(ab[0] * v[0] + ab[1] * v[1]) /
      (Math.hypot(ab[0], ab[1]) * Math.hypot(v[0], v[1]));
    return {
      footErrPx: Math.hypot(d[0] - f[0], d[1] - f[1]),
      angleErrDeg: Math.abs(90 - (Math.acos(cos) * 180) / Math.PI),
      cdLen: Math.hypot(v[0], v[1]) / 30,
      expected: 4.8,
      anchorD: D,
    };
  }
  if (name === "function") {
    const curve = scene.find(
      (e) =>
        e.id ===
        fig.prims.find((p) => p.kind === "path" && p.pen.width === 2.5)!.id,
    )!;
    const pts = ptsAbs(curve);
    const O = fig.anchors.O;
    const k = 34;
    let maxErr = 0;
    for (let i = 1; i < pts.length; i++) {
      const mx = (pts[i][0] + pts[i - 1][0]) / 2;
      const my = (pts[i][1] + pts[i - 1][1]) / 2;
      const x = (mx - O[0]) / k;
      const yTrue = O[1] - (x * x - 2 * x - 3) * k;
      maxErr = Math.max(maxErr, Math.abs(my - yTrue));
    }
    return {
      maxChordErrPx: Math.round(maxErr * 100) / 100,
      samples: pts.length,
    };
  }
  return null;
};

const clear = (api: ExcalidrawImperativeAPI) => {
  api.updateScene({ elements: [] });
  document.querySelectorAll(".lab-chalk").forEach((n) => n.remove());
};

const lab = {
  ready,
  marks: [] as string[],
  released: new Set<string>(),
  gated: false,
  async gate(name: string) {
    lab.marks.push(name);
    if (!lab.gated) {
      return;
    }
    while (!lab.released.has(name)) {
      await new Promise((r) => setTimeout(r, 30));
    }
  },
  release(name: string) {
    lab.released.add(name);
  },

  /** 实验 1：一张图（含标注）按某种做法画完 */
  plan1(name: string) {
    const fig = placeFigure(FIGURES[name](), [0, 0]);
    const els = primsToElements([...fig.prims, ...fig.notes]);
    return Math.round(els.reduce((s, e) => s + durationOf(e, DEFAULT_OPTS), 0));
  },
  async e1(name: string, approach: Approach, o: Partial<DrawOpts> = {}) {
    const api = await ready();
    clear(api);
    const opts = { ...DEFAULT_OPTS, ...o };
    const fig = placeFigure(FIGURES[name](), [0, 0]);
    const figEls = primsToElements(fig.prims);
    const noteEls = primsToElements(fig.notes);
    const els = [...figEls, ...noteEls];
    const zoom = fit(api, -10, -10, fig.w + 20, fig.h + 20);
    await new Promise((r) => setTimeout(r, 300));
    const stage = new Stage(api);
    const overlay = approach === "B" ? new Overlay(stage) : undefined;
    const planned = els.reduce((s, e) => s + durationOf(e, opts), 0);
    const stop = startSampler();
    const t0 = performance.now();
    await drawAll(stage, approach, els, opts, overlay);
    const dur = performance.now() - t0;
    const stats = stop();
    overlay?.destroy();
    const scene = api.getSceneElements();
    return {
      name,
      subject: fig.subject,
      approach,
      zoom: Math.round(zoom * 100) / 100,
      elements: els.length,
      plannedMs: Math.round(planned),
      durMs: Math.round(dur),
      overrunPct: Math.round(((dur - planned) / planned) * 1000) / 10,
      updates: stage.updates,
      updateMsAvg:
        Math.round((stage.updateMs / Math.max(1, stage.updates)) * 100) / 100,
      stats,
      finalCount: scene.length,
      precision: precision(name, fig, scene),
    };
  },

  /** 实验 2：写字。tier = T1 / T2 / T3 */
  async e2(tier: "T1" | "T2" | "T3", size = 34) {
    const api = await ready();
    clear(api);
    const L1 = "解：由勾股定理得 AB=10";
    const L2 = "所以斜边上的高 CD=4.8";
    const tex = "CD=\\frac{AC\\cdot BC}{AB}=\\frac{6\\times 8}{10}=4.8";
    fit(api, -10, -10, 480, size * 6);
    await new Promise((r) => setTimeout(r, 300));
    const stage = new Stage(api);
    const textOpts: DrawOpts = {
      ...DEFAULT_OPTS,
      speed: 300,
      minMs: 30,
      cps: 8,
    };
    let elements = 0;
    let chars = 0;
    let perChar: unknown = null;
    let extra: Record<string, unknown> = {};
    const stop = startSampler();
    const t0 = performance.now();
    if (tier === "T1") {
      const a = textLine(L1, [0, 0], size);
      const b = textLine(L2, [0, size * 1.6], size);
      chars = [...L1].length + [...L2].length;
      elements = 2;
      await drawAll(stage, "A", [a, b], textOpts);
    } else if (tier === "T2") {
      const a = strokeLine(L1, [0, 0], size);
      const b = strokeLine(L2, [0, size * 1.6], size);
      chars = [...L1].length + [...L2].length;
      elements = a.els.length + b.els.length;
      perChar = [...a.perChar, ...b.perChar];
      await drawAll(stage, "A", [...a.els, ...b.els], textOpts);
    } else {
      const f = await formulaImage(stage, tex, [0, size * 3.4], size);
      chars = 0;
      elements = 1;
      extra = {
        tLoadMs: f.tLoad,
        tMakeMs: f.tMake,
        svgBytes: f.bytes,
        w: f.w,
        h: f.h,
      };
      await revealImage(stage, f.el, 1500);
    }
    stage.showPointer(null);
    const dur = performance.now() - t0;
    const stats = stop();
    return {
      tier,
      size,
      chars,
      elements,
      durMs: Math.round(dur),
      charsPerSec: chars ? Math.round((chars / dur) * 10000) / 10 : null,
      updates: stage.updates,
      updateMsAvg:
        Math.round((stage.updateMs / Math.max(1, stage.updates)) * 100) / 100,
      stats,
      perChar,
      ...extra,
    };
  },

  /** 实验 3：讲一道题，可选中途打断 */
  async e3(layout: "desk" | "phone", approach: Approach, interrupt: boolean) {
    const api = await ready();
    clear(api);
    api.updateScene({
      appState: { zoom: { value: 1 as never }, scrollX: 0, scrollY: 0 },
    });
    await new Promise((r) => setTimeout(r, 300));
    return runLesson(api, {
      layout,
      approach,
      interrupt,
      draw: DEFAULT_OPTS,
      gate: (n) => lab.gate(n),
    });
  },
};

(window as unknown as { lab: typeof lab }).lab = lab;

const App = () => {
  const [, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  return (
    <div style={{ position: "fixed", inset: 0 }}>
      <Excalidraw
        onExcalidrawAPI={(api) => {
          API = api;
          setApi(api);
        }}
        viewModeEnabled
        initialData={{ appState: { viewBackgroundColor: "#ffffff" } }}
      />
    </div>
  );
};

createRoot(document.getElementById("root")!).render(<App />);
