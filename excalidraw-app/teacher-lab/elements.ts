/**
 * 讲题实验：图元 → Excalidraw 元素（画完时的样子）。
 * 坐标是场景坐标；线条 roughness 默认 0（尺规作图那样直），粉笔标注用 freedraw。
 */
import { convertToExcalidrawElements } from "@excalidraw/excalidraw";

import type { ExcalidrawElement } from "@excalidraw/element/types";

import type { P, Prim } from "./figures";

type Skeleton = NonNullable<
  Parameters<typeof convertToExcalidrawElements>[0]
>[number];

/** Excalidraw 字体：5 = Excalifont（手写风，中文自动退到小赖手写体） */
export const HAND_FONT = 5;

const rel = (pts: P[]) => {
  const [x0, y0] = pts[0];
  return pts.map(([x, y]) => [x - x0, y - y0] as [number, number]);
};

export const primToSkeleton = (pr: Prim): Skeleton => {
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
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const common = {
    id: pr.id,
    x: pr.pts[0][0],
    y: pr.pts[0][1],
    strokeColor: pr.pen.color,
    strokeWidth: pr.pen.width,
    strokeStyle: pr.pen.dash ? "dashed" : "solid",
    roughness: pr.pen.rough ?? 1,
    opacity: pr.pen.opacity ?? 100,
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
  };
  if (pr.hand) {
    return {
      ...common,
      type: "freedraw",
      points: pts,
      simulatePressure: true,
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
};

/** 图元转成元素；文字按 anchor 摆到中心或左上角 */
export const primsToElements = (prims: Prim[]): ExcalidrawElement[] => {
  const els = convertToExcalidrawElements(prims.map(primToSkeleton), {
    regenerateIds: false,
  }) as ExcalidrawElement[];
  const byId = new Map(prims.map((p) => [p.id, p]));
  return els.map((el) => {
    const pr = byId.get(el.id);
    if (pr && pr.kind === "text" && (pr.anchor ?? "c") === "c") {
      return { ...el, x: el.x - el.width / 2, y: el.y - el.height / 2 };
    }
    return el;
  });
};
