/**
 * 服务端排版：把条目排成不重叠的版面（document / grid / flow 三种模式）。
 *
 * - document：按写入顺序从上往下排。用箭头连起来的条目（和它们的便签）合成一张「图」，
 *   图内用分层排法：从左到右，放不下就改成从上到下；回环箭头走图外的通道，不穿过方框。
 * - grid：卡片网格，三列。
 * - flow：标题在上，其余条目都放进一张图。
 *
 * 每次写入都把整块白板重新排一遍：结果只取决于条目和顺序，所以可重复、可测试。
 */
import { figureSize } from "./figureItem.js";
import { imageSize } from "./imageItem.js";
import {
  fontKeyOf,
  lineHeightPx,
  maxLineWidth,
  textBlockHeight,
  textWidth,
  wrapText,
} from "./measure.js";

import type { FontKey } from "./measure.js";
import type { ItemInput, LayoutMode, PlacedItem } from "./types.js";

export const CANVAS_WIDTH = 960;
const BLOCK_GAP = 28;
const HEADING_GAP = 20;
/** 容器（方框、便签、代码块）里文字到边框的距离 */
export const PAD = 14;
const NODE_GAP = 36;
const NOTE_GAP = 24;
const LABEL_FONT = 16;
const LABEL_MAX_W = 160;
const MIN_LAYER_GAP = 64;
const CHANNEL_MARGIN = 16;

export const defaultFontSize = (item: ItemInput) => {
  if (item.style?.fontSize) {
    return item.style.fontSize;
  }
  switch (item.type) {
    case "heading":
      return item.level === 2 ? 28 : 36;
    case "note":
      return 18;
    case "code":
      return 16;
    case "arrow":
      return LABEL_FONT;
    default:
      return 20;
  }
};

const fontOf = (item: ItemInput): FontKey =>
  item.type === "code" ? "code" : fontKeyOf(item.style?.font);

interface Sized {
  item: ItemInput & { seq: number };
  w: number;
  h: number;
  lines: string[];
  fontSize: number;
}

const SHAPE_SCALE: Record<string, number> = {
  rectangle: 1,
  ellipse: 1.45,
  diamond: 1.9,
};

/** 量出一个非箭头条目的大小，maxW 是它最多能占的宽度 */
export const sizeNode = (
  item: ItemInput & { seq: number },
  maxW: number,
): Sized => {
  const fontSize = defaultFontSize(item);
  const font = fontOf(item);
  const lh = lineHeightPx(fontSize);
  const text = item.text ?? "";
  switch (item.type) {
    case "heading":
    case "text": {
      const lines = wrapText(text, maxW, fontSize, font);
      return {
        item,
        lines,
        fontSize,
        w: Math.ceil(Math.max(maxLineWidth(lines, fontSize, font), 10)),
        h: Math.ceil(textBlockHeight(lines.length, fontSize)),
      };
    }
    case "list": {
      const entries = item.items?.length
        ? item.items
        : text.split("\n").filter(Boolean);
      const indent = textWidth("• ", fontSize, font);
      const lines: string[] = [];
      for (const entry of entries) {
        const wrapped = wrapText(entry, maxW - indent, fontSize, font);
        wrapped.forEach((l, i) => lines.push(i === 0 ? `• ${l}` : `   ${l}`));
      }
      return {
        item,
        lines,
        fontSize,
        w: Math.ceil(Math.max(maxLineWidth(lines, fontSize, font), 10)),
        h: Math.ceil(textBlockHeight(lines.length, fontSize)),
      };
    }
    case "note": {
      const inner = Math.min(maxW, 300) - 2 * PAD;
      const lines = wrapText(text, inner, fontSize, font);
      return {
        item,
        lines,
        fontSize,
        w: Math.ceil(
          Math.max(160, maxLineWidth(lines, fontSize, font) + 2 * PAD),
        ),
        h: Math.ceil(lines.length * lh + 2 * PAD),
      };
    }
    case "code": {
      const inner = maxW - 2 * PAD;
      const lines = wrapText(
        text.replace(/\t/g, "    "),
        inner,
        fontSize,
        font,
        true,
      );
      return {
        item,
        lines,
        fontSize,
        w: Math.ceil(
          Math.min(
            maxW,
            Math.max(200, maxLineWidth(lines, fontSize, font) + 2 * PAD),
          ),
        ),
        h: Math.ceil(lines.length * lh + 2 * PAD),
      };
    }
    case "figure": {
      const { w, h } = figureSize(item.program, maxW);
      return { item, lines: [], fontSize, w, h };
    }
    case "image": {
      const { w, h } = imageSize(item.image, maxW);
      return { item, lines: [], fontSize, w, h };
    }
    case "box":
    default: {
      const scale = SHAPE_SCALE[item.shape ?? "rectangle"] ?? 1;
      const inner = Math.min(maxW / scale, 240) - 2 * PAD;
      const lines = wrapText(text, inner, fontSize, font);
      const w = Math.max(140, maxLineWidth(lines, fontSize, font) + 2 * PAD);
      const h = Math.max(64, lines.length * lh + 2 * PAD);
      return {
        item,
        lines,
        fontSize,
        w: Math.ceil(w * scale),
        h: Math.ceil(h * scale),
      };
    }
  }
};

interface ArrowLabel {
  lines: string[];
  w: number;
  h: number;
}

const measureLabel = (label?: string): ArrowLabel | null => {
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

type Pt = [number, number];

interface Placed {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Route {
  points: Pt[];
  labelAt?: Pt;
  label?: ArrowLabel | null;
}

interface BlockResult {
  w: number;
  h: number;
  nodes: Map<string, Placed>;
  routes: Map<string, Route>;
}

// ---------------------------------------------------------------- 图（分层）

interface DiagramInput {
  nodes: Sized[];
  edges: Array<{ id: string; from: string; to: string; label?: string }>;
  maxWidth: number;
}

/**
 * 分层排一张图。先在「主轴 m / 副轴 c」坐标里算，最后按方向换成 x / y：
 * 从左到右时 m = x；从上到下时 m = y。
 */
const layoutDiagram = ({
  nodes,
  edges,
  maxWidth,
}: DiagramInput): BlockResult => {
  const byId = new Map(nodes.map((n) => [n.item.id, n]));
  const order = [...nodes].sort((a, b) => a.item.seq - b.item.seq);
  const out = new Map<string, string[]>();
  for (const n of order) {
    out.set(n.item.id, []);
  }
  for (const e of edges) {
    out.get(e.from)?.push(e.to);
  }

  // 1. 深度优先找回边（指回祖先的箭头），去掉回边后图里没有环
  const state = new Map<string, 0 | 1 | 2>();
  const back = new Set<string>();
  const visit = (id: string) => {
    state.set(id, 1);
    for (const e of edges) {
      if (e.from !== id) {
        continue;
      }
      const s = state.get(e.to) ?? 0;
      if (s === 1) {
        back.add(e.id);
      } else if (s === 0) {
        visit(e.to);
      }
    }
    state.set(id, 2);
  };
  for (const n of order) {
    if (!state.get(n.item.id)) {
      visit(n.item.id);
    }
  }

  // 2. 分层：最长路径
  const depth = new Map<string, number>();
  const indeg = new Map<string, number>(order.map((n) => [n.item.id, 0]));
  const fwd = edges.filter((e) => !back.has(e.id) && e.from !== e.to);
  for (const e of fwd) {
    indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  }
  const queue = order
    .filter((n) => !indeg.get(n.item.id))
    .map((n) => n.item.id);
  for (const id of queue) {
    depth.set(id, 0);
  }
  while (queue.length) {
    const id = queue.shift()!;
    for (const e of fwd) {
      if (e.from !== id) {
        continue;
      }
      depth.set(e.to, Math.max(depth.get(e.to) ?? 0, (depth.get(id) ?? 0) + 1));
      indeg.set(e.to, (indeg.get(e.to) ?? 1) - 1);
      if (!indeg.get(e.to)) {
        queue.push(e.to);
      }
    }
  }
  const layerCount = Math.max(0, ...depth.values()) + 1;
  const baseLayers: string[][] = Array.from({ length: layerCount }, () => []);
  for (const n of order) {
    baseLayers[depth.get(n.item.id) ?? 0].push(n.item.id);
  }
  // 层内顺序：按前一层里前驱的平均位置排一遍，减少交叉
  for (let i = 1; i < baseLayers.length; i++) {
    const prevPos = new Map(baseLayers[i - 1].map((id, k) => [id, k]));
    const key = (id: string) => {
      const ps = fwd
        .filter((e) => e.to === id && prevPos.has(e.from))
        .map((e) => prevPos.get(e.from)!);
      return ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : Infinity;
    };
    baseLayers[i].sort(
      (a, b) =>
        key(a) - key(b) || byId.get(a)!.item.seq - byId.get(b)!.item.seq,
    );
  }

  const labels = new Map(edges.map((e) => [e.id, measureLabel(e.label)]));

  /** 从上到下排时，一层放不下就拆成几行（几个子层） */
  const splitWide = (ls: string[][]): string[][] =>
    ls.flatMap((ids) => {
      const rows: string[][] = [[]];
      let used = 0;
      for (const id of ids) {
        const w = byId.get(id)!.w;
        const row = rows[rows.length - 1];
        if (row.length && used + NODE_GAP + w > maxWidth) {
          rows.push([id]);
          used = w;
        } else {
          row.push(id);
          used += (row.length > 1 ? NODE_GAP : 0) + w;
        }
      }
      return rows;
    });

  const build = (lr: boolean): BlockResult => {
    const layers = lr ? baseLayers : splitWide(baseLayers);
    const layer = new Map<string, number>();
    layers.forEach((ids, i) => ids.forEach((id) => layer.set(id, i)));
    const sizeM = (n: Sized) => (lr ? n.w : n.h);
    const sizeC = (n: Sized) => (lr ? n.h : n.w);
    const labM = (l: ArrowLabel) => (lr ? l.w : l.h);
    const labC = (l: ArrowLabel) => (lr ? l.h : l.w);

    // 层宽、层间距（要放得下走这个间隙的箭头标签）
    const layerSize = layers.map((ids) =>
      Math.max(...ids.map((id) => sizeM(byId.get(id)!))),
    );
    const gaps = layers.slice(1).map((_, i) => {
      let need = lr ? MIN_LAYER_GAP : 56;
      for (const e of fwd) {
        const l = labels.get(e.id);
        if (l && layer.get(e.from) === i && layer.get(e.to) === i + 1) {
          need = Math.max(need, labM(l) + 2 * CHANNEL_MARGIN);
        }
      }
      return need;
    });
    const layerM: number[] = [];
    let m = 0;
    layers.forEach((_, i) => {
      layerM.push(m);
      m += layerSize[i] + (gaps[i] ?? 0);
    });
    const coreM = m;

    // 副轴：每层的节点挨着摆，整层居中
    const colLen = layers.map(
      (ids) =>
        ids.reduce((s, id) => s + sizeC(byId.get(id)!), 0) +
        NODE_GAP * (ids.length - 1),
    );
    const coreC = Math.max(...colLen);
    const pos = new Map<
      string,
      { m: number; c: number; sm: number; sc: number }
    >();
    layers.forEach((ids, i) => {
      let c = (coreC - colLen[i]) / 2;
      for (const id of ids) {
        const n = byId.get(id)!;
        pos.set(id, {
          m: layerM[i] + (layerSize[i] - sizeM(n)) / 2,
          c,
          sm: sizeM(n),
          sc: sizeC(n),
        });
        c += sizeC(n) + NODE_GAP;
      }
    });

    // 走线
    const routes = new Map<string, { pts: Pt[]; at?: Pt }>();
    let before = 0; // 图前方通道用掉的副轴长度（从左到右时是上方）
    let after = 0; // 图后方通道（从左到右时是下方）
    const sideUse = new Map<string, number>();
    const attachShift = (key: string) => {
      const k = sideUse.get(key) ?? 0;
      sideUse.set(key, k + 1);
      return k === 0 ? 0 : (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 16;
    };
    const bentInGap = new Map<number, number>();
    for (const e of edges) {
      const s = pos.get(e.from);
      const t = pos.get(e.to);
      if (!s || !t) {
        continue;
      }
      const l = labels.get(e.id) ?? null;
      const ls = layer.get(e.from)!;
      const lt = layer.get(e.to)!;
      const sMid = s.c + s.sc / 2;
      const tMid = t.c + t.sc / 2;
      if (!back.has(e.id) && lt === ls + 1) {
        const sm = s.m + s.sm;
        const tm = t.m;
        if (Math.abs(sMid - tMid) < 2) {
          routes.set(e.id, {
            pts: [
              [sm, sMid],
              [tm, sMid],
            ],
            at: l
              ? [(layerM[ls] + layerSize[ls] + layerM[lt]) / 2, sMid]
              : undefined,
          });
        } else {
          const gapStart = layerM[ls] + layerSize[ls];
          const k = bentInGap.get(ls) ?? 0;
          bentInGap.set(ls, k + 1);
          const mm =
            gapStart +
            gaps[ls] / 2 +
            (k === 0 ? 0 : (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 12);
          routes.set(e.id, {
            pts: [
              [sm, sMid],
              [mm, sMid],
              [mm, tMid],
              [tm, tMid],
            ],
            at: l ? [mm, (sMid + tMid) / 2] : undefined,
          });
        }
        continue;
      }
      // 跨层的前向箭头走前方通道，回边（含指向自己）走后方通道
      const useBefore = !back.has(e.id) && e.from !== e.to;
      const lane = (l ? labC(l) : 0) + CHANNEL_MARGIN;
      let ch: number;
      if (useBefore) {
        ch = -(before + lane / 2 + CHANNEL_MARGIN / 2);
        before += lane;
      } else {
        ch = coreC + after + lane / 2 + CHANNEL_MARGIN / 2;
        after += lane;
      }
      const sSide = useBefore ? s.c : s.c + s.sc;
      const tSide = useBefore ? t.c : t.c + t.sc;
      const sm = s.m + s.sm / 2 + attachShift(`${e.from}:${useBefore}`);
      const tm =
        e.from === e.to
          ? s.m + s.sm - 8
          : t.m + t.sm / 2 + attachShift(`${e.to}:${useBefore}`);
      routes.set(e.id, {
        pts: [
          [sm, sSide],
          [sm, ch],
          [tm, ch],
          [tm, tSide],
        ],
        at: l ? [(sm + tm) / 2, ch] : undefined,
      });
    }

    // 换回 x / y，并让最小坐标从 0 开始
    const toXY = (p: Pt): Pt =>
      lr ? [p[0], p[1] + before] : [p[1] + before, p[0]];
    const placedNodes = new Map<string, Placed>();
    for (const [id, p] of pos) {
      const [x, y] = toXY([p.m, p.c]);
      const n = byId.get(id)!;
      placedNodes.set(id, { x, y, w: n.w, h: n.h });
    }
    const placedRoutes = new Map<string, Route>();
    for (const [id, r] of routes) {
      placedRoutes.set(id, {
        points: r.pts.map(toXY),
        labelAt: r.at ? toXY(r.at) : undefined,
        label: labels.get(id),
      });
    }
    const extentC = before + coreC + after;
    return {
      w: lr ? coreM : extentC,
      h: lr ? extentC : coreM,
      nodes: placedNodes,
      routes: placedRoutes,
    };
  };

  const lr = build(true);
  return lr.w <= maxWidth ? lr : build(false);
};

// ---------------------------------------------------------------- 组装

const blockOfSingle = (n: Sized): BlockResult => ({
  w: n.w,
  h: n.h,
  nodes: new Map([[n.item.id, { x: 0, y: 0, w: n.w, h: n.h }]]),
  routes: new Map(),
});

/** 一排没有箭头的方框：从左往右摆，放不下就换行 */
const blockOfRow = (ns: Sized[], maxWidth: number): BlockResult => {
  const nodes = new Map<string, Placed>();
  let x = 0;
  let y = 0;
  let rowH = 0;
  let w = 0;
  for (const n of ns) {
    if (x > 0 && x + n.w > maxWidth) {
      x = 0;
      y += rowH + NODE_GAP;
      rowH = 0;
    }
    nodes.set(n.item.id, { x, y, w: n.w, h: n.h });
    x += n.w + NODE_GAP;
    rowH = Math.max(rowH, n.h);
    w = Math.max(w, x - NODE_GAP);
  }
  return { w, h: y + rowH, nodes, routes: new Map() };
};

/** 便签放在它解释的条目旁边：右侧有地方就放右侧，否则放在图的下方 */
const attachNotes = (
  block: BlockResult,
  notes: Array<{ n: Sized; target: string }>,
  maxWidth: number,
) => {
  if (!notes.length) {
    return block;
  }
  const noteW = Math.max(...notes.map((x) => x.n.w));
  const right = block.w + NOTE_GAP + noteW <= maxWidth;
  let cursor = right ? 0 : block.h + NOTE_GAP;
  let rowX = 0;
  let rowH = 0;
  let w = block.w;
  let h = block.h;
  const sorted = [...notes].sort((a, b) => {
    const ta = block.nodes.get(a.target);
    const tb = block.nodes.get(b.target);
    return right ? (ta?.y ?? 0) - (tb?.y ?? 0) : (ta?.x ?? 0) - (tb?.x ?? 0);
  });
  for (const { n, target } of sorted) {
    const t = block.nodes.get(target);
    if (right) {
      const y = Math.max(cursor, t ? t.y : 0);
      block.nodes.set(n.item.id, { x: block.w + NOTE_GAP, y, w: n.w, h: n.h });
      cursor = y + n.h + NOTE_GAP / 2;
      w = Math.max(w, block.w + NOTE_GAP + n.w);
      h = Math.max(h, y + n.h);
    } else {
      let x = Math.max(rowX, t ? Math.min(t.x, maxWidth - n.w) : 0);
      if (x + n.w > maxWidth) {
        x = 0;
        cursor += rowH + NOTE_GAP;
        rowH = 0;
      }
      block.nodes.set(n.item.id, { x, y: cursor, w: n.w, h: n.h });
      rowX = x + n.w + NOTE_GAP;
      rowH = Math.max(rowH, n.h);
      w = Math.max(w, x + n.w);
      h = Math.max(h, cursor + n.h);
    }
  }
  return { ...block, w, h };
};

const withSeq = (items: Array<ItemInput & { seq?: number }>) =>
  items.map((it, i) => ({ ...it, seq: it.seq ?? i }));

/** 只保留两端都存在的箭头 */
const validArrows = (items: Array<ItemInput & { seq: number }>) => {
  const ids = new Set(items.filter((i) => i.type !== "arrow").map((i) => i.id));
  return items.filter(
    (i) =>
      i.type === "arrow" && i.from && i.to && ids.has(i.from) && ids.has(i.to),
  );
};

/** 把整块白板排一遍 */
export const layoutBoard = (
  input: Array<ItemInput & { seq?: number }>,
  mode: LayoutMode = "document",
  width = CANVAS_WIDTH,
): PlacedItem[] => {
  // 挂在 VS Code 旁边的（第 9 条）排在最后：浏览器把它们挪走时，中间不会空出一块
  const docked = (i: ItemInput) => (i.dock ? 1 : 0);
  const items = withSeq(input).sort(
    (a, b) => docked(a) - docked(b) || a.seq - b.seq,
  );
  const nodes = items.filter((i) => i.type !== "arrow");
  const arrows = validArrows(items);
  const byId = new Map(nodes.map((n) => [n.id, n]));

  const placed = new Map<string, Placed>();
  const routes = new Map<string, Route>();
  const sized = new Map<string, Sized>();

  const emit = (block: BlockResult, y: number, x = 0) => {
    for (const [id, p] of block.nodes) {
      placed.set(id, { ...p, x: p.x + x, y: p.y + y });
    }
    for (const [id, r] of block.routes) {
      routes.set(id, {
        ...r,
        points: r.points.map(([px, py]) => [px + x, py + y] as Pt),
        labelAt: r.labelAt ? [r.labelAt[0] + x, r.labelAt[1] + y] : undefined,
      });
    }
  };

  if (mode === "grid") {
    const cols = 3;
    const cellW = Math.floor((width - (cols - 1) * NODE_GAP) / cols);
    let y = 0;
    let col = 0;
    let rowH = 0;
    for (const n of nodes) {
      if (n.type === "heading") {
        if (col > 0) {
          y += rowH + NODE_GAP;
          col = 0;
          rowH = 0;
        }
        const s = sizeNode(n, width);
        sized.set(n.id, s);
        emit(blockOfSingle(s), y);
        y += s.h + NODE_GAP;
        continue;
      }
      const s = sizeNode(n, cellW);
      sized.set(n.id, s);
      emit(blockOfSingle(s), y, col * (cellW + NODE_GAP));
      rowH = Math.max(rowH, s.h);
      col++;
      if (col === cols) {
        y += rowH + NODE_GAP;
        col = 0;
        rowH = 0;
      }
    }
    for (const a of arrows) {
      routes.set(
        a.id,
        straightRoute(
          placed.get(a.from!)!,
          placed.get(a.to!)!,
          measureLabel(a.label),
        ),
      );
    }
    return finish(items, placed, routes, sized);
  }

  // document / flow：先分组
  const endpoint = new Set(arrows.flatMap((a) => [a.from!, a.to!]));
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    const p = parent.get(id) ?? id;
    if (p === id) {
      return id;
    }
    const r = find(p);
    parent.set(id, r);
    return r;
  };
  const union = (a: string, b: string) => parent.set(find(a), find(b));
  for (const a of arrows) {
    union(a.from!, a.to!);
  }
  if (mode === "flow") {
    // flow：所有用箭头连着的条目合成同一张图（document 模式下各自成图）
    const connected = nodes.filter((n) => endpoint.has(n.id));
    for (let i = 1; i < connected.length; i++) {
      union(connected[0].id, connected[i].id);
    }
  }
  // 便签附着：near 指向的条目所在的组
  const attachedTo = new Map<string, string>();
  for (const n of nodes) {
    if (
      n.type === "note" &&
      n.near &&
      byId.has(n.near) &&
      !endpoint.has(n.id)
    ) {
      attachedTo.set(n.id, n.near);
    }
  }

  type Block =
    | { kind: "single"; id: string }
    | { kind: "row"; ids: string[] }
    | { kind: "diagram"; root: string };
  const blocks: Block[] = [];
  const seenRoot = new Set<string>();
  let row: string[] | null = null;
  for (const n of nodes) {
    if (attachedTo.has(n.id)) {
      continue;
    }
    const inDiagram = endpoint.has(n.id);
    if (inDiagram) {
      row = null;
      const root = find(n.id);
      if (!seenRoot.has(root)) {
        seenRoot.add(root);
        blocks.push({ kind: "diagram", root });
      }
    } else if (n.type === "box") {
      if (!row) {
        row = [];
        blocks.push({ kind: "row", ids: row });
      }
      row.push(n.id);
    } else {
      row = null;
      blocks.push({ kind: "single", id: n.id });
    }
  }

  const noteSize = (id: string) => {
    const s = sizeNode(byId.get(id)!, 300);
    sized.set(id, s);
    return s;
  };
  const notesFor = (memberIds: Set<string>) =>
    [...attachedTo.entries()]
      .filter(([, target]) => memberIds.has(target))
      .map(([id, target]) => ({ n: noteSize(id), target }));

  let y = 0;
  let first = true;
  for (const b of blocks) {
    let block: BlockResult;
    let members: Set<string>;
    if (b.kind === "single") {
      const n = byId.get(b.id)!;
      const s = sizeNode(n, n.type === "note" ? Math.min(width, 420) : width);
      sized.set(n.id, s);
      block = blockOfSingle(s);
      members = new Set([b.id]);
    } else if (b.kind === "row") {
      const ss = b.ids.map((id) => {
        const s = sizeNode(byId.get(id)!, 260);
        sized.set(id, s);
        return s;
      });
      block = blockOfRow(ss, width);
      members = new Set(b.ids);
    } else {
      const ids = nodes
        .filter((n) => !attachedTo.has(n.id) && find(n.id) === b.root)
        .map((n) => n.id);
      members = new Set(ids);
      const ss = ids.map((id) => {
        const n = byId.get(id)!;
        const s = sizeNode(n, n.type === "box" ? 260 : 280);
        sized.set(id, s);
        return s;
      });
      block = layoutDiagram({
        nodes: ss,
        edges: arrows
          .filter((a) => members.has(a.from!) && members.has(a.to!))
          .map((a) => ({ id: a.id, from: a.from!, to: a.to!, label: a.label })),
        maxWidth: width,
      });
    }
    block = attachNotes(block, notesFor(members), width);
    const isHeading = b.kind === "single" && byId.get(b.id)!.type === "heading";
    if (!first) {
      y += BLOCK_GAP + (isHeading ? HEADING_GAP : 0);
    }
    emit(block, y);
    y += block.h;
    first = false;
  }
  // 跨组的箭头（两端在不同块里，比如 flow 以外指向标题）：画直线
  for (const a of arrows) {
    if (!routes.has(a.id) && placed.has(a.from!) && placed.has(a.to!)) {
      routes.set(
        a.id,
        straightRoute(
          placed.get(a.from!)!,
          placed.get(a.to!)!,
          measureLabel(a.label),
        ),
      );
    }
  }
  return finish(items, placed, routes, sized);
};

/** 两个框之间的直线箭头：从一个框的边到另一个框的边 */
const straightRoute = (
  s: Placed,
  t: Placed,
  label: ArrowLabel | null,
): Route => {
  const sc: Pt = [s.x + s.w / 2, s.y + s.h / 2];
  const tc: Pt = [t.x + t.w / 2, t.y + t.h / 2];
  const clip = (b: Placed, from: Pt, to: Pt): Pt => {
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    const k = Math.min(
      dx ? b.w / 2 / Math.abs(dx) : Infinity,
      dy ? b.h / 2 / Math.abs(dy) : Infinity,
    );
    return [from[0] + dx * k, from[1] + dy * k];
  };
  const a = clip(s, sc, tc);
  const b = clip(t, tc, sc);
  return {
    points: [a, b],
    labelAt: label ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] : undefined,
    label,
  };
};

const finish = (
  items: Array<ItemInput & { seq: number }>,
  placed: Map<string, Placed>,
  routes: Map<string, Route>,
  sized: Map<string, Sized>,
): PlacedItem[] =>
  items.flatMap((it): PlacedItem[] => {
    if (it.type === "arrow") {
      const r = routes.get(it.id);
      if (!r) {
        return [];
      }
      const xs = r.points.map((p) => p[0]);
      const ys = r.points.map((p) => p[1]);
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      return [
        {
          ...it,
          x,
          y,
          w: Math.max(...xs) - x,
          h: Math.max(...ys) - y,
          points: r.points.map(([px, py]) => [round(px), round(py)] as Pt),
          labelAt: r.labelAt
            ? [round(r.labelAt[0]), round(r.labelAt[1])]
            : undefined,
          labelW: r.label?.w,
          labelH: r.label?.h,
          lines: r.label?.lines,
          fontSize: r.label ? LABEL_FONT : undefined,
        },
      ];
    }
    const p = placed.get(it.id);
    const s = sized.get(it.id);
    if (!p || !s) {
      return [];
    }
    return [
      {
        ...it,
        x: round(p.x),
        y: round(p.y),
        w: p.w,
        h: p.h,
        lines: s.lines,
        fontSize: s.fontSize,
      },
    ];
  });

const round = (v: number) => Math.round(v * 10) / 10;
