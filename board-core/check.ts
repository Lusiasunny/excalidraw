/**
 * 排版检查器：在条目的几何信息上找「硬伤」。服务端测试、第 5 项的评测都用它。
 *
 * - overlap：两个非箭头条目的外框相交（贴边不算）
 * - arrow_through：箭头的某一段穿过了不是它两端的框
 * - label_overlap：箭头标签压在框上，或两个标签互相压住
 * - out_of_bounds：超出画布宽度（手机排版时就是屏幕宽）
 * - truncated：某一行字比容器能放的宽度还宽
 * - lost_arrow：箭头两端都在，排版后却没有画出来
 */
import { PAD } from "./layout.js";
import { fontKeyOf, textWidth } from "./measure.js";

import type { PlacedItem } from "./types.js";

export interface Issue {
  kind:
    | "overlap"
    | "arrow_through"
    | "label_overlap"
    | "out_of_bounds"
    | "truncated"
    | "lost_arrow";
  ids: string[];
  detail?: string;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const EPS = 0.5;

export const rectsOverlap = (a: Rect, b: Rect, eps = EPS) =>
  a.x + eps < b.x + b.w &&
  b.x + eps < a.x + a.w &&
  a.y + eps < b.y + b.h &&
  b.y + eps < a.y + a.h;

/** 线段是否穿过矩形内部（两端点在边上不算） */
export const segmentThroughRect = (
  p: [number, number],
  q: [number, number],
  r: Rect,
  inset = 2,
) => {
  const x0 = r.x + inset;
  const y0 = r.y + inset;
  const x1 = r.x + r.w - inset;
  const y1 = r.y + r.h - inset;
  if (x1 <= x0 || y1 <= y0) {
    return false;
  }
  // Liang–Barsky 裁剪
  let t0 = 0;
  let t1 = 1;
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  const clip = (pp: number, qq: number) => {
    if (pp === 0) {
      return qq >= 0;
    }
    const t = qq / pp;
    if (pp < 0) {
      if (t > t1) {
        return false;
      }
      if (t > t0) {
        t0 = t;
      }
    } else {
      if (t < t0) {
        return false;
      }
      if (t < t1) {
        t1 = t;
      }
    }
    return true;
  };
  return (
    clip(-dx, p[0] - x0) &&
    clip(dx, x1 - p[0]) &&
    clip(-dy, p[1] - y0) &&
    clip(dy, y1 - p[1]) &&
    t1 - t0 > 1e-6
  );
};

const innerWidth = (it: PlacedItem) => {
  switch (it.type) {
    case "box": {
      const scale =
        it.shape === "ellipse" ? 1.45 : it.shape === "diamond" ? 1.9 : 1;
      return it.w / scale - 2 * PAD + 1;
    }
    case "note":
    case "code":
      return it.w - 2 * PAD + 1;
    default:
      return it.w + 1;
  }
};

export const labelRect = (a: PlacedItem): Rect | null =>
  a.labelAt && a.labelW && a.labelH
    ? {
        x: a.labelAt[0] - a.labelW / 2,
        y: a.labelAt[1] - a.labelH / 2,
        w: a.labelW,
        h: a.labelH,
      }
    : null;

export const checkLayout = (
  items: PlacedItem[],
  opts: { width?: number; expectArrows?: string[] } = {},
): Issue[] => {
  const issues: Issue[] = [];
  const nodes = items.filter((i) => i.type !== "arrow");
  const arrows = items.filter((i) => i.type === "arrow");

  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      if (rectsOverlap(nodes[i], nodes[j])) {
        issues.push({ kind: "overlap", ids: [nodes[i].id, nodes[j].id] });
      }
    }
  }

  const labels: Array<{ id: string; r: Rect }> = [];
  for (const a of arrows) {
    const pts = a.points ?? [];
    for (const n of nodes) {
      if (n.id === a.from || n.id === a.to) {
        continue;
      }
      for (let k = 1; k < pts.length; k++) {
        if (segmentThroughRect(pts[k - 1], pts[k], n)) {
          issues.push({ kind: "arrow_through", ids: [a.id, n.id] });
          break;
        }
      }
    }
    const r = labelRect(a);
    if (r) {
      for (const n of nodes) {
        if (rectsOverlap(r, n)) {
          issues.push({ kind: "label_overlap", ids: [a.id, n.id] });
        }
      }
      for (const other of labels) {
        if (rectsOverlap(r, other.r)) {
          issues.push({ kind: "label_overlap", ids: [a.id, other.id] });
        }
      }
      labels.push({ id: a.id, r });
    }
  }

  if (opts.width) {
    for (const it of items) {
      const r = it.type === "arrow" ? labelRect(it) : it;
      const xs = it.type === "arrow" ? (it.points ?? []).map((p) => p[0]) : [];
      const minX = Math.min(r ? r.x : Infinity, ...xs);
      const maxX = Math.max(r ? r.x + r.w : -Infinity, ...xs);
      if (minX < -EPS || maxX > opts.width + EPS) {
        issues.push({
          kind: "out_of_bounds",
          ids: [it.id],
          detail: `${Math.round(minX)}..${Math.round(maxX)}`,
        });
      }
    }
  }

  for (const it of nodes) {
    if (!it.lines?.length || !it.fontSize) {
      continue;
    }
    const font = it.type === "code" ? "code" : fontKeyOf(it.style?.font);
    const limit = innerWidth(it);
    const widest = Math.max(
      ...it.lines.map((l) => textWidth(l, it.fontSize!, font)),
    );
    if (widest > limit) {
      issues.push({
        kind: "truncated",
        ids: [it.id],
        detail: `${Math.round(widest)} > ${Math.round(limit)}`,
      });
    }
  }

  for (const id of opts.expectArrows ?? []) {
    if (!arrows.some((a) => a.id === id && (a.points?.length ?? 0) >= 2)) {
      issues.push({ kind: "lost_arrow", ids: [id] });
    }
  }
  return issues;
};
