/**
 * 方案 0「一列排开」：作业图 4 最左边的基线，不算在五种方案里，只用来对照。
 *
 * 按写入顺序一个接一个往下排，每块占满屏幕宽度；箭头从起点中心到终点中心画直线
 * （不绕开中间的方框，标签放在线段中点）。回环箭头因此会穿过中间的方框，标签会压在字上。
 */
import { lineHeightPx, maxLineWidth, wrapText } from "../measure.js";

import { PHONE_MARGIN, PHONE_WIDTH } from "./types.js";
import { LABEL_FONT, measureCell, phoneFontSize } from "./kernel.js";

import type { PlacedItem } from "../types.js";
import type { Scheme } from "./types.js";

const GAP = 20;

export const layoutBaseline = (
  items: PlacedItem[],
  width = PHONE_WIDTH,
): PlacedItem[] => {
  const W = width - 2 * PHONE_MARGIN;
  const nodes = items
    .filter((i) => i.type !== "arrow")
    .sort((a, b) => a.seq - b.seq);
  const placed = new Map<string, PlacedItem>();
  let y = 16;
  for (const n of nodes) {
    const m = measureCell(n, n.text ?? "", W, phoneFontSize(n));
    const w = n.type === "box" ? W : m.w;
    placed.set(n.id, {
      ...n,
      x: PHONE_MARGIN,
      y,
      w,
      h: m.h,
      lines: m.lines,
      fontSize: m.fontSize,
    });
    y += m.h + GAP;
  }
  const out: PlacedItem[] = [];
  for (const it of items) {
    if (it.type !== "arrow") {
      const p = placed.get(it.id);
      if (p) {
        out.push(p);
      }
      continue;
    }
    const s = placed.get(it.from ?? "");
    const t = placed.get(it.to ?? "");
    if (!s || !t) {
      continue;
    }
    const down = t.y >= s.y;
    const p0: [number, number] = [s.x + s.w / 2, down ? s.y + s.h : s.y];
    const p1: [number, number] = [t.x + t.w / 2, down ? t.y : t.y + t.h];
    const lines = it.label
      ? wrapText(it.label, 120, LABEL_FONT, "excalifont")
      : undefined;
    out.push({
      ...it,
      x: Math.min(p0[0], p1[0]),
      y: Math.min(p0[1], p1[1]),
      w: Math.abs(p1[0] - p0[0]),
      h: Math.abs(p1[1] - p0[1]),
      points: [p0, p1],
      labelAt: lines ? [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2] : undefined,
      labelW: lines
        ? Math.ceil(maxLineWidth(lines, LABEL_FONT, "excalifont") + 8)
        : undefined,
      labelH: lines
        ? Math.ceil(lines.length * lineHeightPx(LABEL_FONT) + 4)
        : undefined,
      lines,
      fontSize: lines ? LABEL_FONT : undefined,
    });
  }
  return out;
};

export const run: Scheme = async (items, ctx) => ({
  items: layoutBaseline(items, ctx.width),
  notes: ["基线：按写入顺序一列排开，箭头画直线，不绕开方框"],
});
