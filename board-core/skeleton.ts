/**
 * 排好版的条目 → Excalidraw 元素骨架（交给 convertToExcalidrawElements）。
 *
 * 规则：
 * - 每个元素的 id 都以 `mcp_` 开头（标签、代码块里的字也是），浏览器只替换这些元素，人手画的不动；
 * - 文字按服务端折好的行原样放进去，浏览器不再自己折行；
 * - 箭头给出完整折线，并绑定两端的框；标签位置换算成沿路径的比例（0–1）。
 *
 * 这里只产出普通对象，不依赖 Excalidraw 包，服务端测试也能用。
 */
import { figureOf } from "./figureItem.js";
import { PAD } from "./layout.js";
import { textBlockHeight, textWidth } from "./measure.js";

import type { PlacedItem } from "./types.js";

export const MCP_PREFIX = "mcp_";
export const elementId = (itemId: string) => `${MCP_PREFIX}${itemId}`;

/** Excalidraw 的字体编号（packages/common/src/constants.ts 的 FONT_FAMILY） */
export const BUILTIN_FONT_IDS: Record<string, number> = {
  excalifont: 5,
  nunito: 6,
  code: 8,
};

export interface SkeletonOptions {
  /** 第 7 项：已上线字体的名字 → 编号 */
  fontIds?: Record<string, number>;
}

const COLORS = {
  ink: "#1e1e1e",
  box: { stroke: "#1971c2", bg: "#e7f5ff" },
  note: { stroke: "#f08c00", bg: "#fff3bf" },
  code: { stroke: "#ced4da", bg: "#f8f9fa" },
  arrow: "#495057",
  figure: { stroke: "#dee2e6", bg: "#ffffff" },
};

/**
 * 图条目（第 6 条）→ 一张白底卡片 + 图里的折线和字，编成一组（拖的时候一起动）。
 * 图程序在浏览器里再算一遍（和服务端同一份内核，结果一样），按排版给的宽度等比缩放。
 */
const figureSkeletons = (it: PlacedItem): Skeleton[] => {
  const id = elementId(it.id);
  const fig = figureOf(it.program ?? "");
  const s = fig.w ? it.w / fig.w : 1;
  const group = [`${id}__group`];
  const customData = { mcp: true };
  const out: Skeleton[] = [
    {
      type: "rectangle",
      id,
      x: it.x,
      y: it.y,
      width: it.w,
      height: it.h,
      strokeColor: COLORS.figure.stroke,
      backgroundColor: COLORS.figure.bg,
      fillStyle: "solid",
      roughness: 0,
      roundness: { type: 3 },
      groupIds: group,
      customData,
    },
  ];
  fig.prims.forEach((p, i) => {
    const pid = `${id}__f${i}`;
    if (p.kind === "text") {
      const size = Math.max(8, Math.round(p.size * s * 10) / 10);
      const w = textWidth(p.text, size, "excalifont");
      const h = textBlockHeight(1, size);
      const cx = it.x + p.at[0] * s;
      const cy = it.y + p.at[1] * s;
      out.push({
        type: "text",
        id: pid,
        x: (p.anchor ?? "c") === "c" ? cx - w / 2 : cx,
        y: (p.anchor ?? "c") === "c" ? cy - h / 2 : cy,
        text: p.text,
        fontSize: size,
        fontFamily: BUILTIN_FONT_IDS.excalifont,
        strokeColor: p.color,
        groupIds: group,
        customData,
      });
      return;
    }
    if (p.pts.length < 2) {
      return;
    }
    const pts = p.pts.map(([x, y]) => [it.x + x * s, it.y + y * s]);
    const [x0, y0] = pts[0];
    out.push({
      type: p.arrow ? "arrow" : "line",
      id: pid,
      x: x0,
      y: y0,
      points: pts.map(([x, y]) => [x - x0, y - y0]),
      strokeColor: p.pen.color,
      strokeWidth: p.pen.width,
      strokeStyle: p.pen.dash ? "dashed" : "solid",
      roughness: p.pen.rough ?? 0,
      opacity: p.pen.opacity ?? 100,
      roundness: null,
      ...(p.arrow ? { endArrowhead: "triangle", startArrowhead: null } : {}),
      groupIds: group,
      customData,
    });
  });
  return out;
};

const fontIdOf = (item: PlacedItem, opts: SkeletonOptions) => {
  if (item.type === "code") {
    return BUILTIN_FONT_IDS.code;
  }
  const font = item.style?.font;
  if (!font) {
    return BUILTIN_FONT_IDS.excalifont;
  }
  return (
    BUILTIN_FONT_IDS[font] ??
    opts.fontIds?.[font] ??
    BUILTIN_FONT_IDS.excalifont
  );
};

/** 折线上某一点到起点的路径长度占总长的比例 */
export const pathFraction = (
  points: [number, number][],
  at: [number, number],
) => {
  let total = 0;
  const lens: number[] = [];
  for (let i = 1; i < points.length; i++) {
    const l = Math.hypot(
      points[i][0] - points[i - 1][0],
      points[i][1] - points[i - 1][1],
    );
    lens.push(l);
    total += l;
  }
  if (!total) {
    return 0.5;
  }
  // 找离 at 最近的线段上的投影点
  let best = { d: Infinity, along: total / 2 };
  let acc = 0;
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1];
    const [bx, by] = points[i];
    const l = lens[i - 1];
    const t = l
      ? Math.max(
          0,
          Math.min(
            1,
            ((at[0] - ax) * (bx - ax) + (at[1] - ay) * (by - ay)) / (l * l),
          ),
        )
      : 0;
    const px = ax + (bx - ax) * t;
    const py = ay + (by - ay) * t;
    const d = Math.hypot(at[0] - px, at[1] - py);
    if (d < best.d) {
      best = { d, along: acc + l * t };
    }
    acc += l;
  }
  return best.along / total;
};

// 返回的是 ExcalidrawElementSkeleton 的形状；类型由调用方（浏览器）断言
export type Skeleton = Record<string, unknown>;

export const toSkeletons = (
  items: PlacedItem[],
  opts: SkeletonOptions = {},
): Skeleton[] => {
  const out: Skeleton[] = [];
  const nodeIds = new Set(
    items.filter((i) => i.type !== "arrow").map((i) => i.id),
  );
  const bindable = new Set(
    items
      .filter(
        (i) =>
          i.type === "box" ||
          i.type === "note" ||
          i.type === "code" ||
          i.type === "figure" ||
          i.type === "image",
      )
      .map((i) => i.id),
  );
  const customData = { mcp: true };

  for (const it of items) {
    const id = elementId(it.id);
    const text = (it.lines ?? []).join("\n");
    const fontFamily = fontIdOf(it, opts);
    const fontSize = it.fontSize ?? 20;
    const color = it.style?.color;
    switch (it.type) {
      case "heading":
      case "text":
      case "list":
        out.push({
          type: "text",
          id,
          x: it.x,
          y: it.y,
          text,
          fontSize,
          fontFamily,
          textAlign: "left",
          verticalAlign: "top",
          strokeColor: color ?? COLORS.ink,
          customData,
        });
        break;
      case "note":
      case "box": {
        const c = it.type === "note" ? COLORS.note : COLORS.box;
        const isNote = it.type === "note";
        out.push({
          type: isNote ? "rectangle" : it.shape ?? "rectangle",
          id,
          x: it.x,
          y: it.y,
          width: it.w,
          height: it.h,
          strokeColor: color ?? c.stroke,
          backgroundColor: it.style?.bg ?? c.bg,
          fillStyle: "solid",
          roundness:
            (it.shape ?? "rectangle") === "rectangle" ? { type: 3 } : null,
          customData,
          label: {
            id: `${id}__label`,
            text,
            fontSize,
            fontFamily,
            strokeColor: COLORS.ink,
            textAlign: isNote ? "left" : "center",
            verticalAlign: "middle",
            customData,
          },
        });
        break;
      }
      case "code":
        out.push({
          type: "rectangle",
          id,
          x: it.x,
          y: it.y,
          width: it.w,
          height: it.h,
          strokeColor: COLORS.code.stroke,
          backgroundColor: it.style?.bg ?? COLORS.code.bg,
          fillStyle: "solid",
          roundness: { type: 3 },
          customData,
        });
        out.push({
          type: "text",
          id: `${id}__code`,
          x: it.x + PAD,
          y: it.y + PAD,
          text,
          fontSize,
          fontFamily,
          textAlign: "left",
          verticalAlign: "top",
          strokeColor: color ?? COLORS.ink,
          customData,
        });
        break;
      case "figure":
        out.push(...figureSkeletons(it));
        break;
      case "image":
        // 图片内容另外下载（浏览器用 addFiles 按 fileId 放进去），没下好之前显示空白占位
        if (it.image) {
          out.push({
            type: "image",
            id,
            x: it.x,
            y: it.y,
            width: it.w,
            height: it.h,
            fileId: it.image.sha,
            status: "saved",
            customData,
          });
        }
        break;
      case "arrow": {
        const pts = it.points ?? [];
        if (
          pts.length < 2 ||
          !it.from ||
          !it.to ||
          !nodeIds.has(it.from) ||
          !nodeIds.has(it.to)
        ) {
          break;
        }
        const [x0, y0] = pts[0];
        const skeleton: Skeleton = {
          type: "arrow",
          id,
          x: x0,
          y: y0,
          points: pts.map(([x, y]) => [x - x0, y - y0]),
          strokeColor: color ?? COLORS.arrow,
          endArrowhead: "arrow",
          startArrowhead: null,
          roundness: null,
          customData,
        };
        if (bindable.has(it.from)) {
          skeleton.start = { id: elementId(it.from) };
        }
        if (bindable.has(it.to)) {
          skeleton.end = { id: elementId(it.to) };
        }
        if (it.label && it.lines?.length) {
          skeleton.label = {
            id: `${id}__label`,
            text: it.lines.join("\n"),
            fontSize: it.fontSize ?? 16,
            fontFamily: BUILTIN_FONT_IDS.excalifont,
            strokeColor: COLORS.ink,
            customData,
            ...(it.labelAt
              ? { labelPosition: pathFraction(pts, it.labelAt) }
              : {}),
          };
        }
        out.push(skeleton);
        break;
      }
    }
  }
  // 先放形状和文字，再放箭头（箭头绑定时要能找到两端）
  return [
    ...out.filter((s) => s.type !== "arrow"),
    ...out.filter((s) => s.type === "arrow"),
  ];
};
