/**
 * 手机排版的共用内核：按方案给的 PhonePlan 算几何和连线。
 *
 * - 几何：在 375 px 宽（两侧各留 16 px）下按行从上往下排；每行 1–3 个条目并排。
 *   字号按手机重新定（正文 16、便签 15、代码 14，最小 14 px），折行用和桌面同一套保守字宽表。
 *   单独成行的方框宽度统一、中心对齐，相邻两行之间的箭头因此是直的。
 *   每个格子至少放得下两个汉字和最长的英文单词（太长的词除外），放不下就把这一行拆开。
 * - 连线：
 *   · 相邻两行：在两行之间的空隙里画，能直就直，不能直就拐一次弯；带标签的箭头各占空隙里的一条横带。
 *     分叉、汇入的线两端横向有重叠时也拉直，但不能离别的竖线太近、不能穿过别的横线、不能打乱左右顺序。
 *   · 同一行左右相邻：水平短箭头，两格之间留出放标签的宽度；同一对条目之间最多两根。
 *   · 隔行、往回指：走屏幕两侧的通道（往回指默认走右侧，往下跳默认走左侧）。同一起点（或同一终点）
 *     的几条不带标签的线共用一条通道；通道经过的那些行会让出通道的宽度，所以线不会穿过任何方框。
 *     起点和终点都在通道那一侧最外面的格子里才能走通道，否则改成编号引用，并给出警告。
 *   · 编号引用（ref）：不画线，在起点下面加一行小字，例如「↩ 没完成：回到 ②」。
 *   · 标签不伸进别的区域，也不让别的线从中间穿过。
 * - 排不下时自动退让并写进 warnings：一行太挤就把最后一个条目挪到下一行；通道把内容挤得太窄、
 *   标签找不到空位，就把那条线改成编号引用。每次退让都让问题变少，所以一定能排完。
 * - 规划有问题（条目不存在、重复、漏掉）时尽量排出来，问题写进 warnings，不抛异常。
 *
 * 结果只取决于条目和规划，可重复、可测试。
 */
import { FIGURE_MIN_W, figureSize } from "../figureItem.js";
import { IMAGE_MIN_W, imageSize } from "../imageItem.js";
import { PAD } from "../layout.js";
import {
  fontKeyOf,
  lineHeightPx,
  longestWordWidth,
  maxLineWidth,
  textBlockHeight,
  textWidth,
  wrapText,
} from "../measure.js";

import { MIN_FONT, PHONE_MARGIN, PHONE_WIDTH } from "./types.js";

import type { FontKey } from "../measure.js";
import type { ItemInput, PlacedItem } from "../types.js";
import type { EdgeMode, PhonePlan } from "./types.js";

type Pt = [number, number];
type Node = ItemInput & { seq: number };

/** 手机上的默认字号 */
export const PHONE_FONT = {
  h1: 26,
  h2: 21,
  text: 16,
  list: 16,
  box: 16,
  note: 15,
  code: 14,
} as const;
export const LABEL_FONT = 14;
const LABEL_MAX_W = 120;

const TOP = 16;
const CELL_GAP = 12;
const ROW_GAP = 14;
const SECTION_GAP = 28;
const AFTER_HEADING = 10;
const ARROW_GAP = 34;
const BAND = 10;
const LANE_MIN = 14;
const GUTTER_PAD = 6;
const MIN_ARROW_LEN = 24;
/** 两侧通道占掉之后，每行至少要给内容留这么宽 */
const CONTENT_MIN = 150;
/** 分叉、汇入的线拉直时，和同一空隙里别的线的竖段至少隔多远 */
const FORK_SEP = 14;
const MUTED = "#495057";
const CIRCLED = [..."①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳"];
const SHAPE_SCALE: Record<string, number> = {
  rectangle: 1,
  ellipse: 1.45,
  diamond: 1.9,
};

/** 编号引用条目的 id：<箭头 id>__ref（用户写的 id 里不允许出现 __，不会撞） */
export const refId = (arrowId: string) => `${arrowId}__ref`;

export const phoneFontSize = (item: ItemInput, emphasis: 0 | 1 | 2 = 1) => {
  const base =
    item.type === "heading"
      ? item.level === 2
        ? PHONE_FONT.h2
        : PHONE_FONT.h1
      : item.type === "note"
      ? PHONE_FONT.note
      : item.type === "code"
      ? PHONE_FONT.code
      : item.type === "list"
      ? PHONE_FONT.list
      : item.type === "box"
      ? PHONE_FONT.box
      : PHONE_FONT.text;
  return Math.max(
    MIN_FONT,
    base + (emphasis === 2 ? 2 : emphasis === 0 ? -1 : 0),
  );
};

const fontOf = (item: ItemInput): FontKey =>
  item.type === "code" ? "code" : fontKeyOf(item.style?.font);

/** 去掉桌面版算出的几何信息，只留条目本身 */
const bare = (it: ItemInput & { seq?: number }): Node => {
  const {
    x: _x,
    y: _y,
    w: _w,
    h: _h,
    lines: _l,
    fontSize: _f,
    points: _p,
    labelAt: _a,
    labelW: _lw,
    labelH: _lh,
    ...rest
  } = it as Partial<PlacedItem> & ItemInput;
  return { ...rest, seq: it.seq ?? 0 };
};

interface Measured {
  w: number;
  h: number;
  lines: string[];
  fontSize: number;
  /** 格子太窄，椭圆 / 菱形改画成矩形 */
  shape?: "rectangle";
}

/** 两个中文字的宽度（含余量）：格子至少要放得下这么宽，否则单个字也可能被截 */
const twoChars = (fontSize: number) => 2 * fontSize * 1.12;

/** 格子最小宽度里，为了不把单词拆开最多留多宽（更长的词在窄格子里只能拆） */
const WORD_CAP = 110;

/** 不拆开单词最少要多宽（最多 WORD_CAP），至少两个汉字宽 */
const minTextWidth = (item: ItemInput, text: string, fontSize: number) =>
  Math.max(
    twoChars(fontSize),
    Math.min(WORD_CAP, longestWordWidth(text, fontSize, fontOf(item))),
  );

/** 一个条目在一行里至少要占多宽：放得下两个汉字，也尽量放得下最长的单词 */
const minCellWidth = (item: ItemInput, text: string, fontSize: number) => {
  const inner = minTextWidth(
    item,
    item.type === "list" && item.items?.length ? item.items.join("\n") : text,
    fontSize,
  );
  switch (item.type) {
    case "figure":
      // 图要整个看得清：不和别的条目挤在一行
      return Math.max(
        FIGURE_MIN_W,
        Math.min(
          figureSize(item.program, Infinity).w,
          PHONE_WIDTH - 2 * PHONE_MARGIN,
        ),
      );
    case "image":
      // 图片同上
      return Math.max(
        IMAGE_MIN_W,
        Math.min(
          imageSize(item.image, Infinity).w,
          PHONE_WIDTH - 2 * PHONE_MARGIN,
        ),
      );
    case "note":
    case "code":
    case "box":
      return Math.ceil(inner + 2 * PAD);
    case "list":
      return Math.ceil(inner + 3 * fontSize);
    default:
      return Math.ceil(inner);
  }
};

/** 在宽 cellW 的格子里量一个条目 */
export const measureCell = (
  item: ItemInput,
  text: string,
  cellW: number,
  fontSize: number,
): Measured => {
  const font = fontOf(item);
  const lh = lineHeightPx(fontSize);
  switch (item.type) {
    case "heading":
    case "text": {
      const lines = wrapText(text, cellW, fontSize, font);
      return {
        lines,
        fontSize,
        w: Math.ceil(
          Math.min(cellW, Math.max(10, maxLineWidth(lines, fontSize, font))),
        ),
        h: Math.ceil(textBlockHeight(lines.length, fontSize)),
      };
    }
    case "list": {
      const entries = item.items?.length
        ? item.items
        : text.split("\n").filter(Boolean);
      // 续行用 3 个空格缩进，可能比「• 」宽：按宽的那个留位置
      const indent = Math.max(
        textWidth("• ", fontSize, font),
        textWidth("   ", fontSize, font),
      );
      const lines: string[] = [];
      for (const entry of entries) {
        wrapText(entry, cellW - indent, fontSize, font).forEach((l, i) =>
          lines.push(i === 0 ? `• ${l}` : `   ${l}`),
        );
      }
      return {
        lines,
        fontSize,
        w: Math.ceil(
          Math.min(cellW, Math.max(10, maxLineWidth(lines, fontSize, font))),
        ),
        h: Math.ceil(textBlockHeight(lines.length, fontSize)),
      };
    }
    case "note":
    case "code": {
      const lines = wrapText(
        item.type === "code" ? text.replace(/\t/g, "    ") : text,
        cellW - 2 * PAD,
        fontSize,
        font,
        item.type === "code",
      );
      return {
        lines,
        fontSize,
        w: Math.floor(cellW),
        h: Math.ceil(lines.length * lh + 2 * PAD),
      };
    }
    case "figure": {
      // 图按格子宽等比缩小（不放大），没有文字
      const { w, h } = figureSize(item.program, cellW);
      return { lines: [], fontSize, w: Math.min(Math.floor(cellW), w), h };
    }
    case "image": {
      const { w, h } = imageSize(item.image, cellW);
      return { lines: [], fontSize, w: Math.min(Math.floor(cellW), w), h };
    }
    case "box":
    default: {
      let scale = SHAPE_SCALE[item.shape ?? "rectangle"] ?? 1;
      // 椭圆、菱形在太窄的格子里放不下两个字或最长的单词：改画成矩形
      const narrow =
        scale > 1 &&
        cellW / scale - 2 * PAD < minTextWidth(item, text, fontSize);
      if (narrow) {
        scale = 1;
      }
      const inner = Math.max(20, cellW / scale - 2 * PAD);
      const lines = wrapText(text, inner, fontSize, font);
      const natural = Math.max(
        Math.min(96, cellW / scale),
        maxLineWidth(lines, fontSize, font) + 2 * PAD,
      );
      return {
        lines,
        fontSize,
        w: Math.floor(Math.min(cellW, Math.ceil(natural * scale))),
        h: Math.ceil(Math.max(44, lines.length * lh + 2 * PAD) * scale),
        ...(narrow ? { shape: "rectangle" as const } : {}),
      };
    }
  }
};

interface Label {
  lines: string[];
  w: number;
  h: number;
}

const measureLabel = (label?: string): Label | null => {
  if (!label) {
    return null;
  }
  const lines = wrapText(label, LABEL_MAX_W, LABEL_FONT, "excalifont");
  return {
    lines,
    w: Math.ceil(maxLineWidth(lines, LABEL_FONT, "excalifont") + 8),
    h: Math.ceil(lines.length * lineHeightPx(LABEL_FONT) + 4),
  };
};

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

type Side = "left" | "right";

/** 在 [lo, hi] 里挑一个不落在任何 blocked 区间里面、离 want 最近的位置；没有就返回 undefined */
const pickFree = (
  want: number,
  lo: number,
  hi: number,
  blocked: Array<[number, number]>,
) => {
  if (lo > hi + 0.5) {
    return undefined;
  }
  const free = (v: number) => blocked.every(([b0, b1]) => v <= b0 || v >= b1);
  return [want, lo, hi, ...blocked.flat()]
    .map((v) => Math.min(Math.max(lo, hi), Math.max(lo, v)))
    .filter(free)
    .sort((p, q) => Math.abs(p - want) - Math.abs(q - want))[0];
};
type Kind = { kind: "down" } | { kind: "inrow" } | { kind: "lane"; side: Side };

export interface PhoneLayout {
  items: PlacedItem[];
  warnings: string[];
  /** 内容总高度（含上下留白） */
  height: number;
}

/** 按写入顺序一行一个：最朴素的规划，方案可以拿它当起点 */
export const seqPlan = (
  items: Array<ItemInput & { seq?: number }>,
): PhonePlan => ({
  rows: items
    .map((it, i) => ({ it, seq: it.seq ?? i }))
    .filter(({ it }) => it.type !== "arrow")
    .sort((a, b) => a.seq - b.seq)
    .map(({ it }) => ({ ids: [it.id] })),
});

export const layoutPhone = (
  input: Array<ItemInput & { seq?: number }>,
  plan: PhonePlan,
  width = PHONE_WIDTH,
): PhoneLayout => {
  const planWarnings: string[] = [];
  const W = width - 2 * PHONE_MARGIN;
  const all = input.map((it, i) => bare({ ...it, seq: it.seq ?? i }));
  const nodes = new Map<string, Node>();
  for (const it of all) {
    if (it.type !== "arrow") {
      nodes.set(it.id, it);
    }
  }
  const arrows = all.filter(
    (a) =>
      a.type === "arrow" &&
      a.from &&
      a.to &&
      nodes.has(a.from) &&
      nodes.has(a.to),
  );

  // ------------------------------------------------ 1. 行：校验规划
  const seen = new Set<string>();
  const baseRows: Array<{ ids: string[]; widths?: number[] }> = [];
  for (const row of plan.rows ?? []) {
    const ids = (row.ids ?? []).filter((id) => {
      if (!nodes.has(id)) {
        planWarnings.push(`规划里的 ${id} 不存在（或是箭头），跳过`);
        return false;
      }
      if (seen.has(id)) {
        planWarnings.push(`${id} 在规划里出现了两次，只用第一次`);
        return false;
      }
      seen.add(id);
      return true;
    });
    if (ids.length > 3) {
      planWarnings.push(`一行最多 3 个，${ids.slice(3).join("、")} 移到下一行`);
    }
    for (let k = 0; k < ids.length; k += 3) {
      const chunk = ids.slice(k, k + 3);
      const widths =
        k === 0 && row.widths?.length === chunk.length && ids.length <= 3
          ? row.widths
          : undefined;
      baseRows.push({ ids: chunk, widths });
    }
  }
  const missing = [...nodes.values()]
    .filter((n) => !seen.has(n.id))
    .sort((a, b) => a.seq - b.seq);
  if (missing.length) {
    planWarnings.push(
      `规划漏了 ${missing.map((n) => n.id).join("、")}，补在最后`,
    );
    for (const n of missing) {
      baseRows.push({ ids: [n.id] });
    }
  }

  // ------------------------------------------------ 2. 编号、强调、显示的文字
  const numberOf = new Map<string, string>();
  (plan.number ?? [])
    .filter((id) => nodes.has(id))
    .slice(0, CIRCLED.length)
    .forEach((id, i) => numberOf.set(id, CIRCLED[i]));
  const emphasis = (id: string) => plan.emphasis?.[id] ?? 1;
  const displayText = (n: Node) => {
    const text = n.text ?? "";
    const num = numberOf.get(n.id);
    if (!num) {
      return text;
    }
    // 原文已经以同样的序号开头（例如「1. 收到任务」）时去掉，避免「① 1. 收到任务」
    const ord = [...numberOf.keys()].indexOf(n.id) + 1;
    const stripped = text.replace(
      new RegExp(`^\\s*${ord}\\s*[.、:：)]\\s*`),
      "",
    );
    return `${num} ${stripped}`;
  };
  const shortName = (id: string) => {
    const num = numberOf.get(id);
    if (num) {
      return num;
    }
    const n = nodes.get(id)!;
    const t = (n.text ?? n.items?.[0] ?? id).replace(/\s+/g, " ").trim();
    return `「${[...t].length > 14 ? `${[...t].slice(0, 13).join("")}…` : t}」`;
  };

  type BaseRow = { ids: string[]; widths?: number[] };
  type Retry = { split: number } | { refs: Array<{ id: string; why: string }> };
  /**
   * 第 3–8 步。排不下时返回要怎么改，外面改完再排一次：
   * - { split: 行号 }：这一行的几个条目连最小宽度都放不下，把最后一个挪到下一行；
   * - { refs: 箭头 }：这些箭头画线太占地方（通道把内容挤没了、同一对条目之间的线挤在一起），改成编号引用。
   * forced 是前几次已经改成编号引用的箭头。
   */
  const tryLayout = (
    baseRows: BaseRow[],
    forced: ReadonlySet<string>,
  ): PhoneLayout | Retry => {
    const warnings: string[] = [...planWarnings];

    // ------------------------------------------------ 3. 箭头：画线还是编号引用；隔行的走通道
    const refSet = new Set(
      arrows
        .filter(
          (a) =>
            a.from === a.to ||
            (plan.edges?.[a.id] ?? "line") === "ref" ||
            forced.has(a.id),
        )
        .map((a) => a.id),
    );
    const baseRowOf = new Map<string, number>();
    const baseCellOf = new Map<string, number>();
    baseRows.forEach((r, i) =>
      r.ids.forEach((id, k) => {
        baseRowOf.set(id, i);
        baseCellOf.set(id, k);
      }),
    );

    const refNodes = new Map<string, Node>();
    const makeRef = (a: Node): Node => {
      const [rf, rt] = [baseRowOf.get(a.from!)!, baseRowOf.get(a.to!)!];
      const back =
        rt < rf ||
        (rt === rf && baseCellOf.get(a.to!)! < baseCellOf.get(a.from!)!);
      const head = a.from === a.to ? "↻" : back ? "↩" : "↪";
      const verb =
        a.from === a.to
          ? "重复这一步"
          : `${back ? "回到" : "接着看"} ${shortName(a.to!)}`;
      return {
        id: refId(a.id),
        type: "text",
        text: `${head} ${a.label ? `${a.label}：` : ""}${verb}`,
        seq: a.seq,
        style: { color: MUTED },
      };
    };

    // 编号引用放在起点那一行的下面
    const rows: Array<{ ids: string[]; widths?: number[]; base: number }> = [];
    for (const [bi, r] of baseRows.entries()) {
      rows.push({ ...r, base: bi });
      for (const a of arrows) {
        if (refSet.has(a.id) && r.ids.includes(a.from!)) {
          const ref = refNodes.get(a.id) ?? makeRef(a);
          refNodes.set(a.id, ref);
          rows.push({ ids: [ref.id], base: -1 });
        }
      }
    }
    const rowOf = new Map<string, number>();
    const cellOf = new Map<string, number>();
    rows.forEach((r, i) =>
      r.ids.forEach((id, k) => {
        rowOf.set(id, i);
        cellOf.set(id, k);
      }),
    );
    const rowLen = (id: string) => rows[rowOf.get(id)!].ids.length;
    const can = (id: string, side: Side) =>
      side === "left"
        ? cellOf.get(id) === 0
        : cellOf.get(id) === rowLen(id) - 1;

    const kinds = new Map<string, Kind>();
    const fallback: Array<{ id: string; why: string }> = [];
    // 同一对相邻条目之间最多画两根线，其中最多一根带标签（再多就挤在一起了）
    const pairs = new Map<string, Node[]>();
    // 隔行往下指、而且终点被好几条这样的箭头指着（汇入一点）：走右侧，和左侧的发散分开
    const skipsInto = new Map<string, number>();
    for (const a of arrows) {
      if (!refSet.has(a.id) && rowOf.get(a.to!)! > rowOf.get(a.from!)! + 1) {
        skipsInto.set(a.to!, (skipsInto.get(a.to!) ?? 0) + 1);
      }
    }
    for (const a of arrows) {
      if (refSet.has(a.id)) {
        continue;
      }
      const ra = rowOf.get(a.from!)!;
      const rb = rowOf.get(a.to!)!;
      if (ra === rb) {
        const pair = [a.from!, a.to!].sort().join("|");
        const same = pairs.get(pair) ?? [];
        if (
          Math.abs(cellOf.get(a.from!)! - cellOf.get(a.to!)!) === 1 &&
          same.length < 2 &&
          !(a.label && same.some((b) => b.label))
        ) {
          kinds.set(a.id, { kind: "inrow" });
          pairs.set(pair, [...same, a]);
        } else {
          fallback.push({
            id: a.id,
            why:
              Math.abs(cellOf.get(a.from!)! - cellOf.get(a.to!)!) === 1
                ? "和同一对条目之间的其他线挤在一起"
                : "画线会穿过别的条目",
          });
        }
      } else if (rb === ra + 1) {
        kinds.set(a.id, { kind: "down" });
      } else {
        const prefer: Side =
          rb < ra || (skipsInto.get(a.to!) ?? 0) >= 2 ? "right" : "left";
        const other: Side = prefer === "left" ? "right" : "left";
        const side = [prefer, other].find(
          (s) => can(a.from!, s) && can(a.to!, s),
        );
        if (side) {
          kinds.set(a.id, { kind: "lane", side });
        } else {
          fallback.push({ id: a.id, why: "画线会穿过别的条目" });
        }
      }
    }
    if (fallback.length) {
      return { refs: fallback };
    }
    const refIds = new Set([...refNodes.values()].map((n) => n.id));
    const allNodes = new Map<string, Node>([
      ...nodes,
      ...[...refNodes.values()].map((n) => [n.id, n] as const),
    ]);
    const fontFor = (id: string) =>
      refIds.has(id)
        ? MIN_FONT
        : phoneFontSize(allNodes.get(id)!, emphasis(id));
    const minOf = (id: string) => {
      const n = allNodes.get(id)!;
      return minCellWidth(
        n,
        refIds.has(id) ? n.text ?? "" : displayText(n),
        fontFor(id),
      );
    };

    const labels = new Map(arrows.map((a) => [a.id, measureLabel(a.label)]));

    // ------------------------------------------------ 4. 通道：同起点 / 同终点的共用一条
    const laneEdges = arrows.filter((a) => kinds.get(a.id)?.kind === "lane");
    const sideOf = (a: Node) => (kinds.get(a.id) as { side: Side }).side;
    // 带标签的线不和别的线共用一段竖线（否则别的线会从标签中间穿过），自己走一条
    const groupKey = (a: Node) => {
      const side = sideOf(a);
      if (a.label) {
        return `${side}|edge|${a.id}`;
      }
      const sameFrom = laneEdges.filter(
        (b) => !b.label && sideOf(b) === side && b.from === a.from,
      );
      if (sameFrom.length >= 2) {
        return `${side}|from|${a.from}`;
      }
      const sameTo = laneEdges.filter(
        (b) => !b.label && sideOf(b) === side && b.to === a.to,
      );
      if (sameTo.length >= 2) {
        return `${side}|to|${a.to}`;
      }
      return `${side}|edge|${a.id}`;
    };
    interface Group {
      key: string;
      /** from：同一起点发散（起点只出一根线）；to：汇入同一终点（终点只进一根线） */
      kind: "from" | "to" | "edge";
      side: Side;
      edges: Node[];
      r0: number;
      r1: number;
      slot: number;
      lane: number;
    }
    const groups = new Map<string, Group>();
    const groupOf = new Map<string, Group>();
    for (const a of laneEdges) {
      const key = groupKey(a);
      const g = groups.get(key) ?? {
        key,
        kind: key.split("|")[1] as Group["kind"],
        side: sideOf(a),
        edges: [],
        r0: Infinity,
        r1: -Infinity,
        slot: LANE_MIN,
        lane: 0,
      };
      g.edges.push(a);
      const ra = rowOf.get(a.from!)!;
      const rb = rowOf.get(a.to!)!;
      g.r0 = Math.min(g.r0, ra, rb);
      g.r1 = Math.max(g.r1, ra, rb);
      const l = labels.get(a.id);
      if (l) {
        g.slot = Math.max(g.slot, l.w + 8);
      }
      groups.set(key, g);
      groupOf.set(a.id, g);
    }
    const gutter: Record<Side, number> = { left: 0, right: 0 };
    const slots: Record<Side, number[]> = { left: [], right: [] };
    for (const side of ["left", "right"] as const) {
      const gs = [...groups.values()]
        .filter((g) => g.side === side)
        .sort((a, b) => a.r0 - b.r0 || a.r1 - b.r1);
      const laneEnd: number[] = [];
      for (const g of gs) {
        let k = laneEnd.findIndex((end) => end < g.r0);
        if (k < 0) {
          k = laneEnd.length;
          laneEnd.push(g.r1);
          slots[side].push(g.slot);
        } else {
          laneEnd[k] = g.r1;
          slots[side][k] = Math.max(slots[side][k], g.slot);
        }
        g.lane = k;
      }
      gutter[side] = slots[side].length
        ? GUTTER_PAD + slots[side].reduce((s, v) => s + v, 0)
        : 0;
    }
    const inset = (r: number, side: Side) =>
      [...groups.values()].some(
        (g) => g.side === side && g.r0 <= r && r <= g.r1,
      )
        ? gutter[side]
        : 0;
    const laneX = (side: Side, k: number) => {
      const before = slots[side].slice(0, k).reduce((s, v) => s + v, 0);
      return side === "left"
        ? gutter.left - GUTTER_PAD - before - slots[side][k] / 2
        : W - gutter.right + GUTTER_PAD + before + slots[side][k] / 2;
    };
    // 通道太宽会把中间的内容挤没：每行留给内容的宽度至少 CONTENT_MIN，也至少放得下
    // 这一行里最宽的最小宽度。不够就在压着这一行的通道里挑最宽的一条，把里面标签最宽的
    // 箭头改成编号引用（没有标签就整组改），再排一次。
    for (const [r, row] of rows.entries()) {
      const room = W - inset(r, "left") - inset(r, "right");
      if (room >= Math.max(CONTENT_MIN, ...row.ids.map(minOf))) {
        continue;
      }
      const { side, k } = (["left", "right"] as const)
        .filter((sd) => inset(r, sd) > 0)
        .flatMap((sd) => slots[sd].map((w, i) => ({ side: sd, k: i, w })))
        .reduce((p, q) => (q.w > p.w ? q : p));
      const g = [...groups.values()]
        .filter((x) => x.side === side && x.lane === k)
        .sort((a, b) => b.slot - a.slot)[0];
      const labeled = g.edges
        .filter((a) => labels.get(a.id))
        .sort((a, b) => labels.get(b.id)!.w - labels.get(a.id)!.w);
      return {
        refs: (labeled.length ? labeled.slice(0, 1) : g.edges).map((a) => ({
          id: a.id,
          why: "走的通道太宽，中间的内容放不下",
        })),
      };
    }

    // ------------------------------------------------ 5. 每行的格子，量每个条目（横向位置）
    const inrowGap = (r: number, k: number) => {
      const [l, rr] = [rows[r].ids[k], rows[r].ids[k + 1]];
      let g = CELL_GAP;
      for (const a of arrows) {
        if (
          kinds.get(a.id)?.kind === "inrow" &&
          ((a.from === l && a.to === rr) || (a.from === rr && a.to === l))
        ) {
          g = Math.max(g, MIN_ARROW_LEN + 4, (labels.get(a.id)?.w ?? 0) + 12);
        }
      }
      return g;
    };
    const measured = new Map<string, Measured>();
    const cell = new Map<string, { x: number; w: number }>();
    const region = rows.map((_, r) => ({
      x0: inset(r, "left"),
      x1: W - inset(r, "right"),
    }));
    for (const [r, row] of rows.entries()) {
      const { x0, x1 } = region[r];
      const gaps = row.ids.slice(1).map((_, k) => inrowGap(r, k));
      const avail = x1 - x0 - gaps.reduce((s, g) => s + g, 0);
      const mins = row.ids.map(minOf);
      if (row.ids.length > 1 && mins.reduce((s, v) => s + v, 0) > avail) {
        return { split: row.base };
      }
      // 按比例分，比最小宽度还窄的补到最小宽度，差额从其他格子里按比例扣
      const ratio = (row.widths ?? row.ids.map(() => 1)).map((v) =>
        Math.max(0.05, v),
      );
      const widths = row.ids.map(() => 0);
      const fixed = new Set<number>();
      for (let pass = 0; pass <= row.ids.length; pass++) {
        const free = row.ids.map((_, k) => k).filter((k) => !fixed.has(k));
        const left = avail - [...fixed].reduce((s, k) => s + mins[k], 0);
        const total = free.reduce((s, k) => s + ratio[k], 0);
        for (const k of free) {
          widths[k] = (left * ratio[k]) / total;
        }
        for (const k of fixed) {
          widths[k] = mins[k];
        }
        const under = free.filter((k) => widths[k] < mins[k]);
        if (!under.length) {
          break;
        }
        under.forEach((k) => fixed.add(k));
      }
      let x = x0;
      row.ids.forEach((id, k) => {
        const w = Math.floor(widths[k]);
        cell.set(id, { x, w });
        const n = allNodes.get(id)!;
        measured.set(
          id,
          measureCell(
            n,
            refIds.has(id) ? n.text ?? "" : displayText(n),
            w,
            fontFor(id),
          ),
        );
        x += w + (gaps[k] ?? 0);
      });
    }
    // 单独成行的方框：连着的几行算一串，同一串宽度统一、中心对齐（串内相邻两行的箭头因此是直的）。
    // 串的宽度取这几行都放得下的宽度，按这个宽度重新折行，保证字不会超出方框。
    const isLoneBox = (r: number) =>
      rows[r].ids.length === 1 && allNodes.get(rows[r].ids[0])!.type === "box";
    const run = new Map<number, { w: number; axis: number }>();
    const regionW = (i: number) => region[i].x1 - region[i].x0;
    for (let r = 0; r < rows.length; r++) {
      if (!isLoneBox(r) || run.has(r)) {
        continue;
      }
      // 串里最窄的那行也要放得下串里每个方框的最小宽度，否则在这里断开
      const rs = [r];
      while (
        rs[rs.length - 1] + 1 < rows.length &&
        isLoneBox(rs[rs.length - 1] + 1)
      ) {
        const next = [...rs, rs[rs.length - 1] + 1];
        if (
          Math.min(...next.map(regionW)) <
          Math.max(...next.map((i) => minOf(rows[i].ids[0])))
        ) {
          break;
        }
        rs.push(next[next.length - 1]);
      }
      const natural = Math.max(
        ...rs.map((i) => measured.get(rows[i].ids[0])!.w),
      );
      const w = Math.floor(Math.min(natural, ...rs.map(regionW)));
      // 中心尽量对齐在几行共同的区域中间；共同区域不够宽时，各行在自己的区域里尽量靠过去
      const L = Math.max(...rs.map((i) => region[i].x0));
      const R = Math.min(...rs.map((i) => region[i].x1));
      for (const i of rs) {
        const id = rows[i].ids[0];
        const n = allNodes.get(id)!;
        const m = measured.get(id)!;
        measured.set(id, {
          ...measureCell(n, displayText(n), w, m.fontSize),
          w,
        });
        const axis = Math.min(
          region[i].x1 - w / 2,
          Math.max(region[i].x0 + w / 2, (L + R) / 2),
        );
        run.set(i, { w, axis });
      }
    }

    const boxX = new Map<string, { x: number; w: number }>();
    rows.forEach((row, r) => {
      row.ids.forEach((id) => {
        const n = allNodes.get(id)!;
        const m = measured.get(id)!;
        const c = cell.get(id)!;
        if (n.type === "box") {
          const lone = run.get(r);
          if (lone) {
            boxX.set(id, { x: lone.axis - lone.w / 2, w: lone.w });
          } else {
            boxX.set(id, { x: c.x + (c.w - m.w) / 2, w: m.w });
          }
        } else {
          boxX.set(id, { x: c.x, w: m.w });
        }
      });
    });
    const rowH = rows.map((row) =>
      Math.max(...row.ids.map((id) => measured.get(id)!.h)),
    );

    // ------------------------------------------------ 6. 相邻两行之间的箭头：起止点、横带、行距
    const downs = arrows.filter((a) => kinds.get(a.id)?.kind === "down");
    const spread = (
      id: string,
      list: Node[],
      key: (a: Node) => number,
      edge: (a: Node) => string,
    ) => {
      const mine = list
        .filter((a) => edge(a) === id)
        .sort((a, b) => key(a) - key(b));
      const b = boxX.get(id)!;
      return new Map(
        mine.map((a, k) => [a.id, b.x + (b.w * (k + 1)) / (mine.length + 1)]),
      );
    };
    const centerX = (id: string) => boxX.get(id)!.x + boxX.get(id)!.w / 2;
    const sx = new Map<string, number>();
    const tx = new Map<string, number>();
    for (const id of new Set(downs.map((a) => a.from!))) {
      for (const [aid, x] of spread(
        id,
        downs,
        (a) => centerX(a.to!),
        (a) => a.from!,
      )) {
        sx.set(aid, x);
      }
    }
    for (const id of new Set(downs.map((a) => a.to!))) {
      for (const [aid, x] of spread(
        id,
        downs,
        (a) => centerX(a.from!),
        (a) => a.to!,
      )) {
        tx.set(aid, x);
      }
    }
    // 第 r 行和下一行之间，标签能横向占用的范围：两行内容区域的交集（两侧是通道和通道的标签）
    const gapBounds = (r: number) => ({
      lo: Math.max(region[r].x0, region[r + 1].x0),
      hi: Math.min(region[r].x1, region[r + 1].x1),
    });
    // 只有一条进、一条出时，两端能对上就取同一个 x（画成直线）；有标签时标签也要在范围里
    for (const a of downs) {
      const s = boxX.get(a.from!)!;
      const t = boxX.get(a.to!)!;
      const half = (labels.get(a.id)?.w ?? 0) / 2;
      const { lo: glo, hi: ghi } = gapBounds(rowOf.get(a.from!)!);
      const lo = Math.max(s.x, t.x, glo + half - 8) + 8;
      const hi = Math.min(s.x + s.w, t.x + t.w, ghi - half + 8) - 8;
      const outs = downs.filter((b) => b.from === a.from).length;
      const ins = downs.filter((b) => b.to === a.to).length;
      if (hi >= lo && outs === 1 && ins === 1) {
        const x = Math.min(hi, Math.max(lo, centerX(a.from!)));
        sx.set(a.id, x);
        tx.set(a.id, x);
      }
    }
    // 分叉、汇入的线（一个方框上有几条线）也尽量拉直：两端横向有重叠，并且拉直后
    // 和同一空隙里别的线的竖段至少隔 FORK_SEP、不穿过别的线的横段、同一个方框上几条线的左右顺序不变。
    // 有标签的线，标签就在直线上：还要不出内容区、和别的线的竖段隔开半个标签宽（和下面放标签的判断一致）
    for (const a of downs) {
      if (Math.abs(sx.get(a.id)! - tx.get(a.id)!) < 1) {
        continue;
      }
      const s = boxX.get(a.from!)!;
      const t = boxX.get(a.to!)!;
      const r = rowOf.get(a.from!)!;
      const label = labels.get(a.id);
      const half = label ? label.w / 2 + 4 : 0;
      const { lo: glo, hi: ghi } = gapBounds(r);
      const lo = Math.max(s.x + 8, t.x + 8, label ? glo + half : -Infinity);
      const hi = Math.min(
        s.x + s.w - 8,
        t.x + t.w - 8,
        label ? ghi - half : Infinity,
      );
      if (hi < lo) {
        continue;
      }
      const sep = Math.max(FORK_SEP, half);
      const others = downs.filter(
        (b) => b.id !== a.id && rowOf.get(b.from!) === r,
      );
      const order = (u: number, v: number) => Math.sign(u - v);
      const fits = (x: number) =>
        others.every((b) => {
          const bs = sx.get(b.id)!;
          const bt = tx.get(b.id)!;
          if (Math.abs(x - bs) < sep || Math.abs(x - bt) < sep) {
            return false;
          }
          if (
            Math.abs(bs - bt) >= 1 &&
            x > Math.min(bs, bt) &&
            x < Math.max(bs, bt)
          ) {
            return false;
          }
          if (
            b.from === a.from &&
            order(bs, x) !== order(centerX(b.to!), centerX(a.to!))
          ) {
            return false;
          }
          return !(
            b.to === a.to &&
            order(bt, x) !== order(centerX(b.from!), centerX(a.from!))
          );
        });
      const x = [sx.get(a.id)!, tx.get(a.id)!, (lo + hi) / 2, lo, hi]
        .map((v) => Math.min(hi, Math.max(lo, v)))
        .find(fits);
      if (x !== undefined) {
        sx.set(a.id, x);
        tx.set(a.id, x);
      }
    }
    const gapAfter: number[] = [];
    const bandY = new Map<string, number>(); // 相对于空隙顶部
    for (let r = 0; r < rows.length - 1; r++) {
      const first = allNodes.get(rows[r + 1].ids[0])!;
      const cur = allNodes.get(rows[r].ids[0])!;
      let gap =
        first.type === "heading"
          ? SECTION_GAP
          : cur.type === "heading"
          ? AFTER_HEADING
          : ROW_GAP;
      const here = downs
        .filter((a) => rowOf.get(a.from!) === r)
        .sort((a, b) => sx.get(a.id)! - sx.get(b.id)!);
      if (here.length) {
        const bands = here
          .map((a) => {
            const bent = Math.abs(sx.get(a.id)! - tx.get(a.id)!) >= 1;
            const l = labels.get(a.id);
            return { a, need: bent || l, h: l ? l.h + 6 : BAND };
          })
          .filter((b) => b.need);
        const total = bands.reduce((s, b) => s + b.h, 0);
        gap = Math.max(gap, ARROW_GAP, 12 + total + 12);
        let y = (gap - total) / 2;
        for (const b of bands) {
          bandY.set(b.a.id, y + b.h / 2);
          y += b.h;
        }
      }
      gapAfter.push(gap);
    }

    // ------------------------------------------------ 7. 纵向位置
    const rowY: number[] = [];
    let y = TOP;
    rows.forEach((_, r) => {
      rowY.push(y);
      y += rowH[r] + (gapAfter[r] ?? 0);
    });
    const height = y + TOP;
    const rect = new Map<string, Box>();
    rows.forEach((row, r) => {
      row.ids.forEach((id) => {
        const n = allNodes.get(id)!;
        const m = measured.get(id)!;
        const bx = boxX.get(id)!;
        const yy = n.type === "box" ? rowY[r] + (rowH[r] - m.h) / 2 : rowY[r];
        rect.set(id, { x: bx.x, y: yy, w: bx.w, h: m.h });
      });
    });

    // ------------------------------------------------ 8. 走线
    const routes = new Map<string, { points: Pt[]; at?: Pt }>();
    const gapTopOf = (r: number) => rowY[r] + rowH[r];
    for (const a of downs) {
      const s = rect.get(a.from!)!;
      const t = rect.get(a.to!)!;
      const x0 = sx.get(a.id)!;
      const x1 = tx.get(a.id)!;
      const r = rowOf.get(a.from!)!;
      const by = gapTopOf(r) + (bandY.get(a.id) ?? gapAfter[r] / 2);
      const top: Pt = [x0, s.y + s.h];
      const bottom: Pt = [x1, t.y];
      const straight = Math.abs(x0 - x1) < 1;
      routes.set(a.id, {
        points: straight ? [top, bottom] : [top, [x0, by], [x1, by], bottom],
      });
    }
    // 标签放在横带那一段上（直线就在线上）：不伸进两侧通道，也不让同一空隙里别的线的竖段穿过
    for (const a of downs) {
      const l = labels.get(a.id);
      if (!l) {
        continue;
      }
      const r = rowOf.get(a.from!)!;
      const route = routes.get(a.id)!;
      const pts = route.points;
      const [x0, x1] = [pts[0][0], pts[pts.length - 1][0]];
      const by = gapTopOf(r) + (bandY.get(a.id) ?? gapAfter[r] / 2);
      const blocked: Array<[number, number]> = [];
      for (const b of downs) {
        if (b.id === a.id || rowOf.get(b.from!) !== r) {
          continue;
        }
        const q = routes.get(b.id)!.points;
        for (let k = 1; k < q.length; k++) {
          const [p0, p1] = [q[k - 1], q[k]];
          const vertical = Math.abs(p0[0] - p1[0]) < 0.5;
          const [y0, y1] = [Math.min(p0[1], p1[1]), Math.max(p0[1], p1[1])];
          if (vertical && y1 > by - l.h / 2 - 1 && y0 < by + l.h / 2 + 1) {
            blocked.push([p0[0] - l.w / 2 - 3, p0[0] + l.w / 2 + 3]);
          }
        }
      }
      const { lo, hi } = gapBounds(r);
      const x = pickFree(
        (x0 + x1) / 2,
        Math.max(Math.min(x0, x1), lo + l.w / 2),
        Math.min(Math.max(x0, x1), hi - l.w / 2),
        blocked,
      );
      if (x === undefined) {
        return { refs: [{ id: a.id, why: "的标签在这里放不下" }] };
      }
      route.at = [x, by];
    }
    // 同一对条目之间的几根线在两者上下重叠的范围里等分排开；
    // 排开后标签会压到旁边的线，就把后一根改成编号引用再排一次
    const inrowPairs = new Map<string, Node[]>();
    for (const a of arrows.filter((b) => kinds.get(b.id)?.kind === "inrow")) {
      const pair = [a.from!, a.to!].sort().join("|");
      inrowPairs.set(pair, [...(inrowPairs.get(pair) ?? []), a]);
    }
    for (const list of inrowPairs.values()) {
      const s0 = rect.get(list[0].from!)!;
      const t0 = rect.get(list[0].to!)!;
      const top = Math.max(s0.y, t0.y);
      const step =
        (Math.min(s0.y + s0.h, t0.y + t0.h) - top) / (list.length + 1);
      const half = (a: Node) => (labels.get(a.id)?.h ?? 0) / 2;
      for (let k = 1; k < list.length; k++) {
        if (step < Math.max(8, half(list[k - 1]) + half(list[k]) + 2)) {
          return {
            refs: [{ id: list[k].id, why: "和同一对条目之间的其他线挤在一起" }],
          };
        }
      }
      list.forEach((a, k) => {
        const s = rect.get(a.from!)!;
        const t = rect.get(a.to!)!;
        const ym = top + step * (k + 1);
        const ltr = s.x < t.x;
        const p0: Pt = [ltr ? s.x + s.w : s.x, ym];
        const p1: Pt = [ltr ? t.x : t.x + t.w, ym];
        routes.set(a.id, {
          points: [p0, p1],
          at: labels.get(a.id) ? [(p0[0] + p1[0]) / 2, ym] : undefined,
        });
      });
    }
    // 通道：每个条目这一侧的接点按另一端的位置排开，减少交叉。
    // 发散的一组在起点共用一个接点，汇入的一组在终点共用一个接点（不画成梳子）。
    const slotKey = (a: Node, end: "from" | "to") => {
      const g = groupOf.get(a.id)!;
      return g.kind === end ? `group:${g.key}:${end}` : `edge:${a.id}:${end}`;
    };
    const attach = new Map<string, number>(); // slotKey → y
    const ends = new Map<string, Map<string, number[]>>(); // `${条目}|${侧}` → slotKey → 另一端的 y
    for (const a of laneEdges) {
      const side = sideOf(a);
      for (const [end, id, other] of [
        ["from", a.from!, a.to!],
        ["to", a.to!, a.from!],
      ] as const) {
        const k = `${id}|${side}`;
        const slots = ends.get(k) ?? new Map<string, number[]>();
        const key = slotKey(a, end);
        slots.set(key, [...(slots.get(key) ?? []), rect.get(other)!.y]);
        ends.set(k, slots);
      }
    }
    for (const [k, slots] of ends) {
      const id = k.slice(0, k.lastIndexOf("|"));
      const b = rect.get(id)!;
      const mean = (ys: number[]) => ys.reduce((s, v) => s + v, 0) / ys.length;
      const list = [...slots.entries()].sort((p, q) => mean(p[1]) - mean(q[1]));
      list.forEach(([key], i) =>
        attach.set(key, b.y + (b.h * (i + 1)) / (list.length + 1)),
      );
    }
    for (const g of groups.values()) {
      const lx = laneX(g.side, g.lane);
      for (const a of g.edges) {
        const s = rect.get(a.from!)!;
        const t = rect.get(a.to!)!;
        const sideX = (b: Box) => (g.side === "left" ? b.x : b.x + b.w);
        const ya = attach.get(slotKey(a, "from"))!;
        const yb = attach.get(slotKey(a, "to"))!;
        routes.set(a.id, {
          points: [
            [sideX(s), ya],
            [lx, ya],
            [lx, yb],
            [sideX(t), yb],
          ],
        });
      }
    }
    // 通道上的标签：在自己那段竖线上找位置，避开别的线横穿过来的地方和已经放好的标签，
    // 离中点越近越好；找不到就把这条线改成编号引用再排一次
    const placed: Array<{
      side: Side;
      x0: number;
      x1: number;
      y0: number;
      y1: number;
    }> = [];
    for (const a of laneEdges) {
      const l = labels.get(a.id);
      if (!l) {
        continue;
      }
      const side = sideOf(a);
      const route = routes.get(a.id)!;
      const [, [lx, ya], [, yb]] = route.points;
      const [xl, xr] = [lx - l.w / 2, lx + l.w / 2];
      const pad = l.h / 2 + 3;
      const blocked: Array<[number, number]> = [];
      for (const b of laneEdges) {
        if (b.id === a.id || sideOf(b) !== side) {
          continue;
        }
        const q = routes.get(b.id)!.points;
        for (const [p0, p1] of [
          [q[0], q[1]],
          [q[2], q[3]],
        ]) {
          if (Math.max(p0[0], p1[0]) > xl && Math.min(p0[0], p1[0]) < xr) {
            blocked.push([p0[1] - pad, p0[1] + pad]);
          }
        }
        if (q[1][0] > xl && q[1][0] < xr) {
          const [q0, q1] = [q[1][1], q[2][1]].sort((u, v) => u - v);
          blocked.push([q0 - pad, q1 + pad]);
        }
      }
      for (const p of placed) {
        if (p.side === side && p.x1 > xl && p.x0 < xr) {
          blocked.push([p.y0 - pad, p.y1 + pad]);
        }
      }
      // 竖段比标签还短时只能放在正中
      const mid = (ya + yb) / 2;
      const lo = Math.min(mid, Math.min(ya, yb) + pad);
      const hi = Math.max(mid, Math.max(ya, yb) - pad);
      const best = pickFree(mid, lo, hi, blocked);
      if (best === undefined) {
        return { refs: [{ id: a.id, why: "的标签在通道上找不到空位" }] };
      }
      route.at = [lx, best];
      placed.push({
        side,
        x0: xl,
        x1: xr,
        y0: best - l.h / 2,
        y1: best + l.h / 2,
      });
    }

    // ------------------------------------------------ 9. 输出（加上屏幕左侧留白）
    const dx = PHONE_MARGIN;
    const round = (v: number) => Math.round(v * 10) / 10;
    const out: PlacedItem[] = [];
    for (const it of all) {
      if (it.type === "arrow") {
        const r = routes.get(it.id);
        if (!r) {
          continue;
        }
        const pts = r.points.map(
          ([px, py]) => [round(px + dx), round(py)] as Pt,
        );
        const xs = pts.map((p) => p[0]);
        const ys = pts.map((p) => p[1]);
        const l = labels.get(it.id);
        out.push({
          ...it,
          x: Math.min(...xs),
          y: Math.min(...ys),
          w: Math.max(...xs) - Math.min(...xs),
          h: Math.max(...ys) - Math.min(...ys),
          points: pts,
          labelAt: r.at ? [round(r.at[0] + dx), round(r.at[1])] : undefined,
          labelW: l?.w,
          labelH: l?.h,
          lines: l?.lines,
          fontSize: l ? LABEL_FONT : undefined,
        });
        continue;
      }
      const b = rect.get(it.id);
      const m = measured.get(it.id);
      if (!b || !m) {
        continue;
      }
      const muted =
        emphasis(it.id) === 0 && ["heading", "text", "list"].includes(it.type);
      out.push({
        ...it,
        ...(muted ? { style: { ...it.style, color: MUTED } } : {}),
        ...(m.shape ? { shape: m.shape } : {}),
        x: round(b.x + dx),
        y: round(b.y),
        w: b.w,
        h: b.h,
        lines: m.lines,
        fontSize: m.fontSize,
      });
    }
    for (const ref of refNodes.values()) {
      const b = rect.get(ref.id);
      const m = measured.get(ref.id);
      if (b && m) {
        out.push({
          ...ref,
          x: round(b.x + dx),
          y: round(b.y),
          w: b.w,
          h: b.h,
          lines: m.lines,
          fontSize: m.fontSize,
        });
      }
    }
    return { items: out, warnings, height };
  };

  // 每次重排要么让多格的行变少，要么多一条编号引用，所以次数有上限
  let current: BaseRow[] = baseRows;
  const forced = new Set<string>();
  for (let attempt = 0; attempt <= nodes.size + arrows.length; attempt++) {
    const result = tryLayout(current, forced);
    if ("items" in result) {
      return result;
    }
    if ("refs" in result) {
      for (const { id, why } of result.refs) {
        planWarnings.push(`箭头 ${id} ${why}，改成了编号引用`);
        forced.add(id);
      }
      continue;
    }
    const row = current[result.split];
    const move = row.ids[row.ids.length - 1];
    planWarnings.push(`${row.ids.join("、")} 放在一行太挤，${move} 移到下一行`);
    current = [
      ...current.slice(0, result.split),
      { ids: row.ids.slice(0, -1) },
      { ids: [move] },
      ...current.slice(result.split + 1),
    ];
  }
  // 走不到这里：一行一个、箭头全改成编号引用时不会再要求重排
  return tryLayout(
    current.flatMap((r) => r.ids.map((id) => ({ ids: [id] }))),
    new Set(arrows.map((a) => a.id)),
  ) as PhoneLayout;
};

export type { EdgeMode };
