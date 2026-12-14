/**
 * 讲题实验 2：三种写字做法。
 *
 * - T1 逐字出现：一个 text 元素，字一个个露出来（Excalifont，中文退到小赖手写体）。
 * - T2 按笔顺写：汉字用 Hanzi Writer 的笔画中线数据（Make Me a Hanzi，Arphic 许可），
 *   字母、数字、符号用自己的 Pebble 字体骨架；每一笔是一个 freedraw 元素，一笔一笔画出来。
 *   两边都没有的字，退回 T1。
 * - T3 公式：MathJax 排成 SVG，作为图片放上白板，用图片裁剪（crop）从左往右露出来。
 */
import { convertToExcalidrawElements } from "@excalidraw/excalidraw";
import { newElementWith } from "@excalidraw/element";

import type { ExcalidrawElement, FileId } from "@excalidraw/element/types";
import type { BinaryFileData, DataURL } from "@excalidraw/excalidraw/types";

import pebble from "../../board-core/teach/pebble-skeleton.json";

import { HAND_FONT } from "./elements";

import type { Stage } from "./draw";

type Pt = [number, number];
type Skeleton = NonNullable<
  Parameters<typeof convertToExcalidrawElements>[0]
>[number];

interface HanziData {
  medians: number[][][];
}

const hanziCache = new Map<string, HanziData | null>();

/** 实验用：只放了测试句里用到的字（excalidraw-app/teacher-lab/data/hanzi/） */
const hanziFiles = import.meta.glob("./data/hanzi/*.json", {
  eager: true,
  import: "default",
}) as Record<string, HanziData>;

export const hanziOf = (ch: string): HanziData | null => {
  if (!hanziCache.has(ch)) {
    hanziCache.set(ch, hanziFiles[`./data/hanzi/${ch}.json`] ?? null);
  }
  return hanziCache.get(ch)!;
};

type PebbleGlyph = { adv: number; strokes: number[][][] };
const PEBBLE = pebble as unknown as {
  upm: number;
  space: number;
  glyphs: Record<string, PebbleGlyph>;
};

/** 全角标点先换成 Pebble 里有的半角 */
const NORMALIZE: Record<string, string> = {
  "：": ":",
  "，": ",",
  "。": ".",
  "（": "(",
  "）": ")",
  "＝": "=",
  "−": "-",
};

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

let sid = 0;

const strokeSkeleton = (abs: Pt[], color: string, width: number): Skeleton => {
  const [x0, y0] = abs[0];
  const pts = abs.map(([x, y]) => [x - x0, y - y0]);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return {
    type: "freedraw",
    id: `stk_${++sid}`,
    x: x0,
    y: y0,
    points: pts,
    simulatePressure: true,
    strokeColor: color,
    strokeWidth: width,
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
  } as unknown as Skeleton;
};

export interface WrittenLine {
  /** 按书写顺序排好的元素 */
  els: ExcalidrawElement[];
  /** 每个字对应哪几个元素（统计用） */
  perChar: {
    ch: string;
    kind: "hanzi" | "pebble" | "text" | "space";
    n: number;
  }[];
  width: number;
}

/** T2：一行字拆成笔画（左上角 at，字高 size） */
export const strokeLine = (
  s: string,
  at: Pt,
  size: number,
  color = "#1e1e1e",
): WrittenLine => {
  const sk: Skeleton[] = [];
  const perChar: WrittenLine["perChar"] = [];
  let x = at[0];
  const baseline = at[1] + size * 0.88;
  const width = Math.max(0.35, size / 72);
  for (const raw of [...s]) {
    const ch = NORMALIZE[raw] ?? raw;
    if (ch === " ") {
      x += size * 0.35;
      perChar.push({ ch, kind: "space", n: 0 });
      continue;
    }
    const hz = hanziOf(ch);
    if (hz) {
      const k = size / 1024;
      const x0 = x;
      for (const m of hz.medians) {
        const abs = densify(
          m.map(([mx, my]) => [x0 + mx * k, at[1] + (900 - my) * k] as Pt),
          size / 14,
        );
        sk.push(strokeSkeleton(abs, color, width));
      }
      perChar.push({ ch, kind: "hanzi", n: hz.medians.length });
      x += size * 1.02;
      continue;
    }
    const g = PEBBLE.glyphs[ch];
    if (g) {
      const k = (size * 0.95) / PEBBLE.upm;
      const x0 = x;
      for (const st of g.strokes) {
        const abs = st.map(
          ([gx, gy]) => [x0 + gx * k, baseline - gy * k] as Pt,
        );
        sk.push(strokeSkeleton(abs, color, width));
      }
      perChar.push({ ch, kind: "pebble", n: g.strokes.length });
      x += g.adv * k;
      continue;
    }
    sk.push({
      type: "text",
      id: `stk_${++sid}`,
      x,
      y: at[1],
      text: raw,
      fontSize: size,
      fontFamily: HAND_FONT,
      strokeColor: color,
    } as Skeleton);
    perChar.push({ ch: raw, kind: "text", n: 1 });
    x += size;
  }
  const els = convertToExcalidrawElements(sk, {
    regenerateIds: false,
  }) as ExcalidrawElement[];
  return { els, perChar, width: x - at[0] };
};

/** T1：一整行一个 text 元素 */
export const textLine = (
  s: string,
  at: Pt,
  size: number,
  color = "#1e1e1e",
): ExcalidrawElement => {
  const [el] = convertToExcalidrawElements(
    [
      {
        type: "text",
        id: `txt_${++sid}`,
        x: at[0],
        y: at[1],
        text: s,
        fontSize: size,
        fontFamily: HAND_FONT,
        strokeColor: color,
      } as Skeleton,
    ],
    { regenerateIds: false },
  );
  return el as ExcalidrawElement;
};

// ───────────────────────── T3 公式 ─────────────────────────

declare global {
  interface Window {
    MathJax?: {
      tex2svg?: (tex: string, o?: { display?: boolean }) => HTMLElement;
      startup?: { promise: Promise<void> };
    };
  }
}

export const loadMathJax = async () => {
  if (!window.MathJax?.tex2svg) {
    await new Promise<void>((resolve, reject) => {
      (window as unknown as { MathJax: object }).MathJax = {
        svg: { fontCache: "none" },
        startup: { typeset: false },
      };
      const sc = document.createElement("script");
      sc.src = "https://cdn.jsdelivr.net/npm/mathjax@3.2.2/es5/tex-svg.js";
      sc.onload = () => resolve();
      sc.onerror = () => reject(new Error("mathjax load failed"));
      document.head.appendChild(sc);
    });
    await window.MathJax?.startup?.promise;
  }
};

/** 公式 → 白板上的图片元素（先放好整张，crop 控制露出多少） */
export const formulaImage = async (
  stage: Stage,
  tex: string,
  at: Pt,
  fontPx: number,
  color = "#1e1e1e",
) => {
  const t0 = performance.now();
  await loadMathJax();
  const tLoad = performance.now() - t0;
  const t1 = performance.now();
  const box = document.createElement("div");
  Object.assign(box.style, {
    position: "fixed",
    left: "-9999px",
    top: "0",
    fontSize: `${fontPx}px`,
    color,
  } as CSSStyleDeclaration);
  const node = window.MathJax!.tex2svg!(tex, { display: false });
  box.appendChild(node);
  document.body.appendChild(box);
  const svg = node.querySelector("svg")!;
  const r = svg.getBoundingClientRect();
  const w = Math.ceil(r.width);
  const h = Math.ceil(r.height);
  svg.setAttribute("width", String(w * 2));
  svg.setAttribute("height", String(h * 2));
  svg.setAttribute("color", color);
  svg.style.color = color;
  const xml = new XMLSerializer().serializeToString(svg);
  box.remove();
  const dataURL = `data:image/svg+xml;base64,${btoa(
    unescape(encodeURIComponent(xml)),
  )}` as DataURL;
  const fileId = `tex_${++sid}` as FileId;
  stage.api.addFiles([
    {
      id: fileId,
      dataURL,
      mimeType: "image/svg+xml",
      created: Date.now(),
    } as BinaryFileData,
  ]);
  const [el] = convertToExcalidrawElements(
    [
      {
        type: "image",
        id: `img_${sid}`,
        x: at[0],
        y: at[1],
        width: w,
        height: h,
        fileId,
        status: "saved",
      } as unknown as Skeleton,
    ],
    { regenerateIds: false },
  ) as ExcalidrawElement[];
  const tMake = performance.now() - t1;
  return {
    el,
    w,
    h,
    tLoad: Math.round(tLoad),
    tMake: Math.round(tMake),
    bytes: xml.length,
  };
};

/** 图片按 crop 从左往右露出来（画布上做，每帧换一份 crop） */
export const revealImage = async (
  stage: Stage,
  el: ExcalidrawElement,
  ms: number,
) => {
  const natW = el.width * 2;
  const natH = el.height * 2;
  const start = performance.now();
  await new Promise<void>((resolve) => {
    const tick = () => {
      const t = Math.min(1, (performance.now() - start) / ms);
      const w = Math.max(1, el.width * t);
      stage.live =
        t >= 1
          ? el
          : newElementWith(el, {
              width: w,
              crop: {
                x: 0,
                y: 0,
                width: natW * t || 1,
                height: natH,
                naturalWidth: natW,
                naturalHeight: natH,
              },
            } as never);
      stage.render();
      stage.showPointer([el.x + w, el.y + el.height]);
      if (t >= 1) {
        resolve();
      } else {
        requestAnimationFrame(tick);
      }
    };
    requestAnimationFrame(tick);
  });
  stage.commit(el);
};
