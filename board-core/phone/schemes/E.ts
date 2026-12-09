/**
 * 方案 E「图布局引擎（ELK 分层，自上而下，正交连线）」。
 *
 * 决策从哪来：ELK layered 负责分层、层内顺序（减少交叉）、正交走线、给标签留位置；
 * 白板语义（谁是图、谁是文字、回边怎么走、便签放哪）来自规则。不调用模型。
 *
 * 两条路，都实现了，按数据选（见 README 式的 notes）：
 * - geom：ELK 的结果直接变成手机坐标。文字类条目（标题、段落、列表、没连线的方框）按写入顺序
 *   一块一块往下排，占满屏宽；每张图（用箭头连起来的一组条目）交给 ELK，整张图放进 343 px。
 *   回边先反过来交给 ELK（ELK 看到的是无环图），拿回折线再倒回去：相邻两层之间的回边是一根直线
 *   （和去程并排），隔层的回边从两端右侧出入、走右侧通道。
 * - plan：只用 ELK 定分层和层内顺序，变成 PhonePlan 交给共用内核 layoutPhone。
 * ELK 排得太宽时依次：方框改窄、限制每层最多几个（Coffman–Graham）；还不行就整块板走 plan。
 * 自己出的几何最后过一遍 phoneMetrics，有硬伤就退回 plan（内核保证没有硬伤）。
 *
 * 量字一律用共用的：节点 measureCell（字号 phoneFontSize），标签 LABEL_FONT + wrapText / maxLineWidth / lineHeightPx。
 */
import { lineHeightPx, maxLineWidth, wrapText } from "../../measure.js";
import { countBrokenWords, phoneMetrics } from "../check.js";
import {
  LABEL_FONT,
  layoutPhone,
  measureCell,
  phoneFontSize,
} from "../kernel.js";
import { PHONE_MARGIN } from "../types.js";

import { elkCost, nearestOnPath, runElk, simplify } from "./E-elk.js";

import type { ItemInput, PlacedItem } from "../../types.js";
import type { PhonePlan, PlanRow, Scheme, SchemeResult } from "../types.js";
import type { Box, ElkInput, ElkOutput, PortSide, Pt } from "./E-elk.js";

// ---------------------------------------------------------------- 常量

/** 和内核一样的竖向节奏 */
const TOP = 16;
const ROW_GAP = 14;
const SECTION_GAP = 28;
const AFTER_HEADING = 10;
/** 图和前后文字之间多留一点 */
const DIAGRAM_GAP = 18;
const NOTE_GAP = 12;
/** 便签放在图右边时至少要这么宽，否则放到图下面 */
const NOTE_SIDE_MIN = 120;
const LABEL_MAX_W = 120;
/** 一个起点发出（或一个终点收到）这么多条不带标签的线时，共用一个端口 */
const SHARE_FANOUT = 3;

type Item = PlacedItem;

interface Label {
  lines: string[];
  w: number;
  h: number;
}

const measureLabel = (text?: string): Label | null => {
  if (!text) {
    return null;
  }
  const lines = wrapText(text, LABEL_MAX_W, LABEL_FONT, "excalifont");
  return {
    lines,
    w: Math.ceil(maxLineWidth(lines, LABEL_FONT, "excalifont") + 8),
    h: Math.ceil(lines.length * lineHeightPx(LABEL_FONT) + 4),
  };
};

interface Measured {
  w: number;
  h: number;
  lines: string[];
  fontSize: number;
  shape?: "rectangle";
}

const measure = (it: ItemInput, cellW: number): Measured =>
  measureCell(it, it.text ?? "", cellW, phoneFontSize(it));

// ---------------------------------------------------------------- 理解：图、文字、便签

interface Board {
  nodes: Item[];
  byId: Map<string, Item>;
  arrows: Item[];
  /** 每张图：成员（按写入顺序）、图里的箭头、附着在图上的便签 */
  diagrams: Diagram[];
  /** 按写入顺序的块 */
  blocks: Array<{ kind: "item"; id: string } | { kind: "diagram"; d: Diagram }>;
}

interface Diagram {
  members: Item[];
  edges: Item[];
  notes: Item[];
  /** 深度优先（按写入顺序）找到的回边 */
  back: Set<string>;
}

const understand = (items: Item[]): Board => {
  const nodes = items
    .filter((i) => i.type !== "arrow")
    .sort((a, b) => a.seq - b.seq);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const arrows = items
    .filter(
      (a) =>
        a.type === "arrow" &&
        a.from &&
        a.to &&
        byId.has(a.from) &&
        byId.has(a.to),
    )
    .sort((a, b) => a.seq - b.seq);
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
  for (const a of arrows) {
    parent.set(find(a.from!), find(a.to!));
  }
  const endpoint = new Set(arrows.flatMap((a) => [a.from!, a.to!]));
  const byRoot = new Map<string, Diagram>();
  for (const n of nodes) {
    if (!endpoint.has(n.id)) {
      continue;
    }
    const r = find(n.id);
    const d = byRoot.get(r) ?? {
      members: [],
      edges: [],
      notes: [],
      back: new Set<string>(),
    };
    d.members.push(n);
    byRoot.set(r, d);
  }
  for (const a of arrows) {
    byRoot.get(find(a.from!))!.edges.push(a);
  }
  const attached = new Set<string>();
  for (const n of nodes) {
    if (
      n.type === "note" &&
      n.near &&
      !endpoint.has(n.id) &&
      endpoint.has(n.near)
    ) {
      byRoot.get(find(n.near))!.notes.push(n);
      attached.add(n.id);
    }
  }
  for (const d of byRoot.values()) {
    const state = new Map<string, 1 | 2>();
    const visit = (id: string) => {
      state.set(id, 1);
      for (const e of d.edges) {
        if (e.from !== id) {
          continue;
        }
        const s = state.get(e.to!);
        if (s === 1) {
          d.back.add(e.id);
        } else if (!s) {
          visit(e.to!);
        }
      }
      state.set(id, 2);
    };
    for (const n of d.members) {
      if (!state.has(n.id)) {
        visit(n.id);
      }
    }
  }
  const blocks: Board["blocks"] = [];
  const seen = new Set<string>();
  for (const n of nodes) {
    if (attached.has(n.id)) {
      continue;
    }
    if (endpoint.has(n.id)) {
      const r = find(n.id);
      if (!seen.has(r)) {
        seen.add(r);
        blocks.push({ kind: "diagram", d: byRoot.get(r)! });
      }
    } else {
      blocks.push({ kind: "item", id: n.id });
    }
  }
  return { nodes, byId, arrows, diagrams: [...byRoot.values()], blocks };
};

// ---------------------------------------------------------------- ELK：一张图

interface Attempt {
  /** 方框折行用的格子宽 */
  cellW: number;
  /** 每层最多几个节点（Coffman–Graham），不写就用 ELK 默认的分层 */
  bound?: number;
  /** ELK 的节点摆放策略，不写就是 BRANDES_KOEPF */
  placement?: string;
}

/**
 * 只用 ELK 自己的分层（network simplex），排不进屏宽就把方框改窄再试一次。
 * 试过用 Coffman–Graham 限制每层个数（2、3、4 个，以及每层 1 个 + SIMPLE 摆放）：
 * B4 能塞进 343 px，但长边在每层都变成一串占位点，拐弯 128、顺序打乱，没法读，所以不用。
 * 排不进的图交给内核（见 kernelBlock）。
 */
const ATTEMPTS: Attempt[] = [{ cellW: 150 }, { cellW: 110 }];

interface Route {
  points: Pt[];
  labelAt?: Pt;
  label?: Label;
}

interface DiagramGeom {
  w: number;
  h: number;
  nodes: Map<string, Box & { m: Measured }>;
  edges: Map<string, Route>;
  layers: string[][];
  attempt: Attempt;
  elkMs: number;
}

const labelBox = (r: Route): Box | null =>
  r.label && r.labelAt
    ? {
        x: r.labelAt[0] - r.label.w / 2,
        y: r.labelAt[1] - r.label.h / 2,
        w: r.label.w,
        h: r.label.h,
      }
    : null;

const grow = (b: Box, m: number): Box => ({
  x: b.x - m,
  y: b.y - m,
  w: b.w + 2 * m,
  h: b.h + 2 * m,
});

const boxesHit = (a: Box, b: Box) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** 竖线段 x，y0..y1 是否碰到方框（含边） */
const vHitsBox = (x: number, y0: number, y1: number, b: Box) =>
  x >= b.x &&
  x <= b.x + b.w &&
  Math.max(y0, y1) > b.y &&
  Math.min(y0, y1) < b.y + b.h;

const segsOf = (pts: Pt[]) => pts.slice(1).map((p, i) => [pts[i], p] as const);

/** 竖线段 x，y0..y1 和别的折线：横穿或贴着同一条竖线走（看不出是两根线）都算碰 */
const vHitsPath = (x: number, y0: number, y1: number, pts: Pt[], near = 6) =>
  segsOf(pts).some(([p, q]) => {
    const [lo, hi] = [Math.min(y0, y1), Math.max(y0, y1)];
    if (Math.abs(p[0] - q[0]) < 0.5) {
      return (
        Math.abs(p[0] - x) < near &&
        Math.max(p[1], q[1]) > lo + 0.5 &&
        Math.min(p[1], q[1]) < hi - 0.5
      );
    }
    const [a, b] = [Math.min(p[0], q[0]), Math.max(p[0], q[0])];
    return p[1] > lo + 0.5 && p[1] < hi - 0.5 && x > a - 0.5 && x < b + 0.5;
  });

/**
 * 拉直：ELK 把同一层里几个端口均匀排开、给标签让位置，常常留下 Z 形的线（拐两个弯）或几 px 的小折。
 * 起点和终点的方框横向有重叠时，在重叠范围里找一条竖直线：不碰别的方框、别的标签、别的线，
 * 端点不和同一条边上别的端点挤在一起，标签跟着移过去也不压东西，就换成直线。
 */
const straighten = (
  d: Diagram,
  nodes: Map<string, Box>,
  edges: Map<string, Route>,
) => {
  const MARGIN = 10;
  for (const e of d.edges) {
    const r = edges.get(e.id)!;
    if (r.points.length <= 2) {
      continue;
    }
    const s = nodes.get(e.from!)!;
    const t = nodes.get(e.to!)!;
    const [p0, p1] = [r.points[0], r.points[r.points.length - 1]];
    const vertical =
      (Math.abs(p0[1] - (s.y + s.h)) < 0.5 && Math.abs(p1[1] - t.y) < 0.5) ||
      (Math.abs(p0[1] - s.y) < 0.5 && Math.abs(p1[1] - (t.y + t.h)) < 0.5);
    if (!vertical) {
      continue;
    }
    const lo = Math.max(s.x, t.x) + MARGIN;
    const hi = Math.min(s.x + s.w, t.x + t.w) - MARGIN;
    if (lo > hi) {
      continue;
    }
    const clamp = (v: number) => Math.min(hi, Math.max(lo, v));
    const wants = [r.labelAt?.[0], p0[0], p1[0], (lo + hi) / 2]
      .filter((v): v is number => v !== undefined)
      .map(clamp);
    for (const x of wants) {
      const [y0, y1] = [p0[1], p1[1]];
      const others = d.edges.filter((o) => o.id !== e.id);
      const ok =
        d.members.every(
          (n) =>
            n.id === e.from ||
            n.id === e.to ||
            !vHitsBox(x, y0, y1, grow(nodes.get(n.id)!, 4)),
        ) &&
        others.every((o) => {
          const or = edges.get(o.id)!;
          const lb = labelBox(or);
          if (lb && vHitsBox(x, y0, y1, grow(lb, 2))) {
            return false;
          }
          if (vHitsPath(x, y0, y1, or.points)) {
            return false;
          }
          // 端点挤在一起：同一个点上进出的两根线分不清
          const [q0, q1] = [or.points[0], or.points[or.points.length - 1]];
          return [q0, q1].every(
            (q) =>
              !(
                (Math.abs(q[1] - y0) < 0.5 || Math.abs(q[1] - y1) < 0.5) &&
                Math.abs(q[0] - x) < 12
              ),
          );
        });
      if (!ok) {
        continue;
      }
      const at: Pt | undefined = r.labelAt
        ? [
            x,
            Math.min(
              Math.max(y0, y1),
              Math.max(Math.min(y0, y1), r.labelAt[1]),
            ),
          ]
        : undefined;
      if (at && r.label) {
        const lb = grow(
          {
            x: at[0] - r.label.w / 2,
            y: at[1] - r.label.h / 2,
            w: r.label.w,
            h: r.label.h,
          },
          2,
        );
        const clash =
          d.members.some((n) => boxesHit(lb, nodes.get(n.id)!)) ||
          others.some((o) => {
            const ob = labelBox(edges.get(o.id)!);
            return (
              (ob && boxesHit(lb, ob)) ||
              segsOf(edges.get(o.id)!.points).some(([p, q]) =>
                Math.abs(p[0] - q[0]) < 0.5
                  ? p[0] > lb.x &&
                    p[0] < lb.x + lb.w &&
                    Math.max(p[1], q[1]) > lb.y &&
                    Math.min(p[1], q[1]) < lb.y + lb.h
                  : p[1] > lb.y &&
                    p[1] < lb.y + lb.h &&
                    Math.max(p[0], q[0]) > lb.x &&
                    Math.min(p[0], q[0]) < lb.x + lb.w,
              )
            );
          });
        if (clash) {
          continue;
        }
      }
      edges.set(e.id, {
        ...r,
        points: [
          [x, y0],
          [x, y1],
        ],
        labelAt: at,
      });
      break;
    }
  }
};

/** ELK 结果里的层：按纵向范围重叠聚在一起，层内按 x 排 */
const layersOf = (out: ElkOutput, ids: string[]) => {
  const list = ids
    .map((id) => ({ id, b: out.nodes.get(id)! }))
    .sort((p, q) => p.b.y - q.b.y || p.b.x - q.b.x);
  const layers: Array<{
    y0: number;
    y1: number;
    ids: Array<{ id: string; x: number }>;
  }> = [];
  for (const { id, b } of list) {
    const last = layers[layers.length - 1];
    if (last && b.y < last.y1 - 0.5) {
      last.ids.push({ id, x: b.x });
      last.y1 = Math.max(last.y1, b.y + b.h);
    } else {
      layers.push({ y0: b.y, y1: b.y + b.h, ids: [{ id, x: b.x }] });
    }
  }
  return layers.map((l) => l.ids.sort((p, q) => p.x - q.x).map((e) => e.id));
};

const layoutDiagram = async (
  d: Diagram,
  W: number,
  attempt: Attempt,
): Promise<DiagramGeom | null> => {
  if (d.edges.some((e) => e.from === e.to)) {
    return null; // 自环交给内核（改成编号引用）
  }
  const isBox = (n: Item) => n.type === "box";
  const sized = new Map<string, Measured>();
  for (const n of d.members) {
    sized.set(n.id, measure(n, isBox(n) ? Math.min(attempt.cellW, W) : W));
  }
  const labels = new Map(d.edges.map((e) => [e.id, measureLabel(e.label)]));
  // 一个起点发出好几条不带标签的线：共用一个出口（画成一棵树，不是一把梳子）；汇入同理
  const outs = new Map<string, Item[]>();
  const ins = new Map<string, Item[]>();
  for (const e of d.edges) {
    if (d.back.has(e.id) || labels.get(e.id)) {
      continue;
    }
    outs.set(e.from!, [...(outs.get(e.from!) ?? []), e]);
    ins.set(e.to!, [...(ins.get(e.to!) ?? []), e]);
  }
  const options: Record<string, string> = {
    ...(attempt.bound
      ? {
          "elk.layered.layering.strategy": "COFFMAN_GRAHAM",
          "elk.layered.layering.coffmanGraham.layerBound": String(
            attempt.bound,
          ),
        }
      : {}),
    ...(attempt.placement
      ? { "elk.layered.nodePlacement.strategy": attempt.placement }
      : {}),
  };

  const build = (
    width: (id: string) => number,
    sideBack: Set<string>,
  ): ElkInput => ({
    nodes: d.members.map((n) => ({
      id: n.id,
      w: width(n.id),
      h: sized.get(n.id)!.h,
    })),
    edges: d.edges.map((e) => {
      const flip = d.back.has(e.id);
      const side: PortSide | null = sideBack.has(e.id) ? "EAST" : null;
      const shareOut = (outs.get(e.from!)?.length ?? 0) >= SHARE_FANOUT;
      const shareIn = (ins.get(e.to!)?.length ?? 0) >= SHARE_FANOUT;
      const l = labels.get(e.id);
      return {
        id: e.id,
        src: flip ? e.to! : e.from!,
        dst: flip ? e.from! : e.to!,
        srcSide: side ?? "SOUTH",
        dstSide: side ?? "NORTH",
        ...(shareOut && !flip ? { srcPort: `${e.from}__out` } : {}),
        ...(shareIn && !flip ? { dstPort: `${e.to}__in` } : {}),
        label: l ? { w: l.w, h: l.h } : undefined,
      };
    }),
    options,
  });

  // 第一遍：看 ELK 怎么分层
  let elkMs = 0;
  const first = await runElk(build((id) => sized.get(id)!.w, new Set()));
  elkMs += first.ms;
  const ids = d.members.map((n) => n.id);
  const layers = layersOf(first, ids);
  const layerOf = new Map<string, number>();
  layers.forEach((l, i) => l.forEach((id) => layerOf.set(id, i)));
  // 隔层的回边走右侧（两端右侧出入）；相邻两层的回边和去程并排画直线
  const sideBack = new Set(
    d.edges
      .filter(
        (e) =>
          d.back.has(e.id) && layerOf.get(e.from!)! - layerOf.get(e.to!)! >= 2,
      )
      .map((e) => e.id),
  );
  // 一层只有一个方框的：宽度统一（一串方框对齐，箭头是直的），按整屏宽重新量
  const lone = d.members.filter(
    (n) => isBox(n) && layers[layerOf.get(n.id)!].length === 1,
  );
  const wide = new Map(lone.map((n) => [n.id, measure(n, W)]));
  let uniform = Math.max(0, ...[...wide.values()].map((m) => m.w));
  let out: ElkOutput | null = null;
  for (let k = 0; k < 6; k++) {
    const u = uniform;
    for (const n of lone) {
      const m = measure(n, u);
      sized.set(n.id, { ...m, w: u });
    }
    out = await runElk(build((id) => sized.get(id)!.w, sideBack));
    elkMs += out.ms;
    const over = extentOf(out).w - W;
    if (over <= 0.5 || !lone.length) {
      break;
    }
    // 太宽：先压统一宽度（不比两个字窄），压不动就放弃这次尝试
    const floor = Math.max(...lone.map((n) => measure(n, 60).w), 72);
    if (uniform - over < floor) {
      uniform = floor;
      if (k > 0 && u === floor) {
        break;
      }
    } else {
      uniform = Math.floor(uniform - over - 1);
    }
  }
  if (!out) {
    return null;
  }
  const ext = extentOf(out);
  if (ext.w > W + 0.5 || out.edges.size !== d.edges.length) {
    return null;
  }
  const shift = (p: Pt): Pt => [p[0] - ext.x, p[1] - ext.y];
  const nodes = new Map<string, Box & { m: Measured }>();
  for (const n of d.members) {
    const b = out.nodes.get(n.id)!;
    const m = sized.get(n.id)!;
    // 最后按真实宽度再量一次，保证字不会超出方框
    const final = isBox(n)
      ? { ...measure(n, b.w), w: b.w }
      : { ...m, w: Math.min(m.w, b.w) };
    const [x, y] = shift([b.x, b.y]);
    nodes.set(n.id, { x, y, w: b.w, h: b.h, m: final });
  }
  const edges = new Map<string, Route>();
  for (const e of d.edges) {
    const r = out.edges.get(e.id)!;
    let pts = simplify(r.points.map(shift));
    if (d.back.has(e.id)) {
      pts = [...pts].reverse();
    }
    const l = labels.get(e.id) ?? undefined;
    let labelAt: Pt | undefined;
    if (l && r.label) {
      const c = shift([r.label.x + r.label.w / 2, r.label.y + r.label.h / 2]);
      labelAt = nearestOnPath(pts, c);
    }
    edges.set(e.id, { points: pts, labelAt, label: l });
  }
  straighten(d, nodes, edges);
  return {
    w: ext.w,
    h: ext.h,
    nodes,
    edges,
    layers: layersOf(out, ids),
    attempt,
    elkMs,
  };
};

/** 节点、折线、标签合起来的外框 */
const extentOf = (out: ElkOutput) => {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const b of out.nodes.values()) {
    xs.push(b.x, b.x + b.w);
    ys.push(b.y, b.y + b.h);
  }
  for (const e of out.edges.values()) {
    for (const [x, y] of e.points) {
      xs.push(x);
      ys.push(y);
    }
    if (e.label) {
      xs.push(e.label.x, e.label.x + e.label.w);
      ys.push(e.label.y, e.label.y + e.label.h);
    }
  }
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
};

const layoutDiagramFit = async (d: Diagram, W: number) => {
  for (const a of ATTEMPTS) {
    const g = await layoutDiagram(d, W, a);
    if (g) {
      return g;
    }
  }
  return null;
};

// ---------------------------------------------------------------- 内核：ELK 排不下的图

/** 一层变成内核的几行：放得下就并排（最多 3 个），放不下就一个一行（按 ELK 的层内顺序） */
const layerRows = (board: Board, layer: string[], W: number): PlanRow[] => {
  const ws = layer.map((id) => measure(board.byId.get(id)!, W).w);
  const fits =
    layer.length <= 3 &&
    ws.reduce((s, v) => s + v, 0) + 12 * (layer.length - 1) <= W;
  return fits ? [{ ids: layer }] : layer.map((id) => ({ ids: [id] }));
};

/** 一张图在内核里的行：ELK 的层从上到下，便签跟在后面 */
const diagramRows = (
  board: Board,
  d: Diagram,
  layers: string[][] | undefined,
  W: number,
): PlanRow[] => [
  ...(layers
    ? layers.flatMap((l) => layerRows(board, l, W))
    : d.members.map((n) => ({ ids: [n.id] }))),
  ...d.notes.map((n) => ({ ids: [n.id] })),
];

/** 只要分层（不限宽度）：ELK 排不进屏宽的图，也用它的分层和层内顺序 */
const elkLayersOnly = async (d: Diagram) => {
  const g = await layoutDiagram(d, Infinity, { cellW: 150 });
  return g?.layers;
};

// ---------------------------------------------------------------- 组装：一块一块往下排

const round = (v: number) => Math.round(v * 10) / 10;

const gapBefore = (prev: Item | null, first: Item, diagram: boolean) => {
  if (!prev) {
    return 0;
  }
  if (first.type === "heading") {
    return SECTION_GAP;
  }
  if (prev.type === "heading") {
    return diagram ? AFTER_HEADING + 6 : AFTER_HEADING;
  }
  return diagram ? DIAGRAM_GAP : ROW_GAP;
};

const CELL_GAP = 12;

/**
 * 2–3 个条目并排：每格等宽，每个都不超过 3 行、不把单词拆开才行；一行的高度取最高的那个。
 * 放不下返回 null。
 */
const sideBySide = (list: Item[], W: number) => {
  if (list.length < 2 || list.length > 3) {
    return null;
  }
  const cw = Math.floor((W - CELL_GAP * (list.length - 1)) / list.length);
  const ms = list.map((it) => ({ ...measure(it, cw), w: cw }));
  const ok = list.every(
    (it, k) =>
      ms[k].lines.length <= 3 &&
      !ms[k].shape &&
      countBrokenWords({
        ...it,
        lines: ms[k].lines,
        fontSize: ms[k].fontSize,
      }) === 0,
  );
  if (!ok) {
    return null;
  }
  const h = Math.max(...ms.map((m) => m.h));
  return { items: list, cw, h, ms: ms.map((m) => ({ ...m, h })) };
};

interface Composed {
  items: Item[];
  notes: string[];
  warnings: string[];
  layers: Map<Diagram, string[][]>;
}

/**
 * 文字类条目按写入顺序一块一块往下排（占满屏宽，连着的单独方框统一宽度、居中）；
 * 每张图在它第一个成员出现的位置：ELK 排得进屏宽就用 ELK 的几何（居中，便签放右边或下面），
 * 排不进就把这张图（连同便签）交给内核，按 ELK 的分层出行，再整块嵌进来。
 */
const compose = async (
  items: Item[],
  board: Board,
  width: number,
  kernelOnly: boolean,
): Promise<Composed> => {
  const W = width - 2 * PHONE_MARGIN;
  const X0 = PHONE_MARGIN;
  const notes: string[] = [];
  const warnings: string[] = [];
  const geoms = new Map<Diagram, DiagramGeom>();
  const layers = new Map<Diagram, string[][]>();
  for (const d of board.diagrams) {
    const name = `图 ${d.members[0].id}…（${d.members.length} 个节点）`;
    const g = kernelOnly ? null : await layoutDiagramFit(d, W);
    if (g) {
      geoms.set(d, g);
      layers.set(d, g.layers);
      notes.push(
        `${name}：ELK 出几何，${g.layers.length} 层，最宽一层 ${Math.max(
          ...g.layers.map((l) => l.length),
        )} 个，方框格宽 ${g.attempt.cellW}，宽 ${Math.round(g.w)} px`,
      );
      continue;
    }
    const ls = await elkLayersOnly(d);
    if (ls) {
      layers.set(d, ls);
    }
    notes.push(
      `${name}：${
        kernelOnly
          ? ""
          : `ELK 在 ${W} px 里排不下（最宽一层 ${Math.max(
              0,
              ...(ls ?? []).map((l) => l.length),
            )} 个），`
      }交给内核，按 ELK 的分层出行，一层放不下就一个一行`,
    );
  }

  const placed = new Map<string, { b: Box; m: Measured }>();
  const routes = new Map<string, Route>();
  const fromKernel = new Map<string, Item>();
  let y = TOP;
  let prev: Item | null = null;
  // 连着的几个单独的方框：宽度统一、居中
  const runW = new Map<string, number>();
  const rowOf = new Map<string, NonNullable<ReturnType<typeof sideBySide>>>();
  const skip = new Set<string>();
  const isLoneBox = (b: Board["blocks"][number]) =>
    b.kind === "item" && board.byId.get(b.id)!.type === "box";
  for (let i = 0; i < board.blocks.length; i++) {
    const b = board.blocks[i];
    if (b.kind !== "item" || !isLoneBox(b) || runW.has(b.id)) {
      continue;
    }
    const ids: string[] = [];
    for (
      let k = i;
      k < board.blocks.length && isLoneBox(board.blocks[k]);
      k++
    ) {
      ids.push((board.blocks[k] as { id: string }).id);
    }
    const w = Math.max(...ids.map((id) => measure(board.byId.get(id)!, W).w));
    ids.forEach((id) => runW.set(id, w));
    // 借 S1#1：两三个连着的方框（比如一组对比）放得下就并排
    const row = sideBySide(
      ids.map((id) => board.byId.get(id)!),
      W,
    );
    if (row) {
      rowOf.set(ids[0], row);
      ids.slice(1).forEach((id) => skip.add(id));
    }
  }

  for (const block of board.blocks) {
    if (block.kind === "item" && skip.has(block.id)) {
      continue;
    }
    if (block.kind === "item" && rowOf.has(block.id)) {
      const row = rowOf.get(block.id)!;
      y += gapBefore(prev, row.items[0], false);
      const top = y;
      row.items.forEach((it, k) => {
        placed.set(it.id, {
          b: { x: X0 + k * (row.cw + CELL_GAP), y: top, w: row.cw, h: row.h },
          m: row.ms[k],
        });
      });
      y += row.h;
      prev = row.items[0];
      notes.push(`${row.items.map((i) => i.id).join("、")} 并排`);
      continue;
    }
    if (block.kind === "item") {
      const it = board.byId.get(block.id)!;
      y += gapBefore(prev, it, false);
      let m = measure(it, W);
      let x = X0;
      const rw = runW.get(it.id);
      if (rw) {
        m = { ...measure(it, rw), w: rw };
        x = X0 + (W - rw) / 2;
      }
      placed.set(it.id, { b: { x, y, w: m.w, h: m.h }, m });
      y += m.h;
      prev = it;
      continue;
    }
    const d = block.d;
    y += gapBefore(prev, d.members[0], true);
    prev = d.members[0];
    const g = geoms.get(d);
    if (!g) {
      const ids = new Set([...d.members, ...d.notes].map((n) => n.id));
      const edgeIds = new Set(d.edges.map((e) => e.id));
      const sub = items.filter((it) => ids.has(it.id) || edgeIds.has(it.id));
      const k = layoutPhone(
        sub,
        { rows: diagramRows(board, d, layers.get(d), W) },
        width,
      );
      warnings.push(...k.warnings);
      const dy = y - TOP;
      for (const it of k.items) {
        fromKernel.set(it.id, {
          ...it,
          y: round(it.y + dy),
          ...(it.points
            ? {
                points: it.points.map(([px, py]) => [px, round(py + dy)] as Pt),
              }
            : {}),
          ...(it.labelAt
            ? { labelAt: [it.labelAt[0], round(it.labelAt[1] + dy)] as Pt }
            : {}),
        });
      }
      y += k.height - 2 * TOP;
      continue;
    }
    // 便签：图右边放得下就放在它解释的条目旁边，否则放在图下面
    const sideW = W - g.w - NOTE_GAP;
    const side = d.notes.length > 0 && sideW >= NOTE_SIDE_MIN;
    const left = side ? X0 : X0 + (W - g.w) / 2;
    for (const [id, nb] of g.nodes) {
      placed.set(id, {
        b: { x: left + nb.x, y: y + nb.y, w: nb.w, h: nb.h },
        m: nb.m,
      });
    }
    const top = y;
    const mv = (p: Pt): Pt => [left + p[0], top + p[1]];
    for (const [id, r] of g.edges) {
      routes.set(id, {
        points: r.points.map(mv),
        labelAt: r.labelAt ? mv(r.labelAt) : undefined,
        label: r.label,
      });
    }
    let bottom = y + g.h;
    if (side) {
      let cursor = y;
      const nx = X0 + g.w + NOTE_GAP;
      for (const n of d.notes) {
        const t = placed.get(n.near!)!.b;
        const m = measure(n, sideW);
        const ny = Math.max(cursor, t.y);
        placed.set(n.id, { b: { x: nx, y: ny, w: m.w, h: m.h }, m });
        cursor = ny + m.h + NOTE_GAP;
        bottom = Math.max(bottom, ny + m.h);
      }
    } else {
      // 图下面的便签：相邻两个都短（并排各不超过 3 行、不拆词）就放一行
      for (let k = 0; k < d.notes.length; ) {
        bottom += NOTE_GAP;
        const pair = sideBySide(d.notes.slice(k, k + 2), W);
        if (pair && k + 1 < d.notes.length) {
          const rowTop = bottom;
          pair.items.forEach((n, i) =>
            placed.set(n.id, {
              b: {
                x: X0 + i * (pair.cw + CELL_GAP),
                y: rowTop,
                w: pair.cw,
                h: pair.h,
              },
              m: pair.ms[i],
            }),
          );
          bottom += pair.h;
          k += 2;
          continue;
        }
        const n = d.notes[k];
        const m = measure(n, W);
        placed.set(n.id, { b: { x: X0, y: bottom, w: m.w, h: m.h }, m });
        bottom += m.h;
        k++;
      }
    }
    if (d.notes.length) {
      notes.push(
        `便签 ${d.notes.map((n) => n.id).join("、")} 放在图${
          side ? "右边、和它解释的条目对齐" : "下面"
        }`,
      );
    }
    y = bottom;
  }

  const out: Item[] = [];
  for (const it of items) {
    const k = fromKernel.get(it.id);
    if (k) {
      out.push(k);
      continue;
    }
    if (it.type === "arrow") {
      const r = routes.get(it.id);
      if (!r) {
        continue;
      }
      const pts = r.points.map(([px, py]) => [round(px), round(py)] as Pt);
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      const {
        labelAt: _a,
        labelW: _w,
        labelH: _h,
        lines: _l,
        fontSize: _f,
        ...rest
      } = it;
      out.push({
        ...rest,
        x: Math.min(...xs),
        y: Math.min(...ys),
        w: Math.max(...xs) - Math.min(...xs),
        h: Math.max(...ys) - Math.min(...ys),
        points: pts,
        ...(r.label && r.labelAt
          ? {
              labelAt: [round(r.labelAt[0]), round(r.labelAt[1])] as Pt,
              labelW: r.label.w,
              labelH: r.label.h,
              lines: r.label.lines,
              fontSize: LABEL_FONT,
            }
          : {}),
      });
      continue;
    }
    const p = placed.get(it.id);
    if (!p) {
      continue;
    }
    const { points: _p, labelAt: _a, labelW: _w, labelH: _h, ...rest } = it;
    out.push({
      ...rest,
      ...(p.m.shape ? { shape: p.m.shape } : {}),
      x: round(p.b.x),
      y: round(p.b.y),
      w: p.b.w,
      h: p.b.h,
      lines: p.m.lines,
      fontSize: p.m.fontSize,
    });
  }
  // 内核加的编号引用（不在原来的条目里）
  const known = new Set(items.map((it) => it.id));
  for (const [id, it] of fromKernel) {
    if (!known.has(id)) {
      out.push(it);
    }
  }
  return { items: out, notes, warnings, layers };
};

// ---------------------------------------------------------------- 整块板交给内核（最后的退路）

const wholePlan = (
  board: Board,
  layers: Map<Diagram, string[][]>,
  W: number,
): PhonePlan => ({
  rows: board.blocks.flatMap((b) =>
    b.kind === "item"
      ? [{ ids: [b.id] }]
      : diagramRows(board, b.d, layers.get(b.d), W),
  ),
});

// ---------------------------------------------------------------- 方案

/**
 * - auto（默认）：每张图 ELK 排得进就用 ELK 的几何，排不进的那张交给内核；整块板过一遍 phoneMetrics，
 *   有硬伤就整块板交给内核（按 ELK 的分层出 PhonePlan）。
 * - geom：同 auto，但有硬伤也不退（看 ELK 自己出的几何到底怎样）。
 * - plan：所有图都只用 ELK 定分层和顺序，几何交给内核。
 */
export type Mode = "auto" | "geom" | "plan";

export const runWith = async (
  items: Item[],
  width: number,
  mode: Mode,
): Promise<SchemeResult> => {
  const t0 = performance.now();
  const before = elkCost.layouts;
  const board = understand(items);
  const W = width - 2 * PHONE_MARGIN;
  const cost = () =>
    `成本：elkjs 1.6 MB（加载 ${elkCost.loadMs} ms，进程里第一次布局 ${
      elkCost.firstLayoutMs
    } ms）；这块板 ELK 跑了 ${elkCost.layouts - before} 次，方案共 ${Math.round(
      performance.now() - t0,
    )} ms`;

  const c = await compose(items, board, width, mode === "plan");
  const m = phoneMetrics(items, c.items, width);
  if (m.hard === 0 || mode === "geom") {
    return {
      items: c.items,
      warnings: c.warnings,
      notes: [
        ...(m.hard
          ? [
              `有硬伤 ${m.hard}：${m.issues
                .slice(0, 4)
                .map((i) => `${i.kind}(${i.ids.join(",")})`)
                .join(" ")}`,
            ]
          : []),
        ...c.notes,
        cost(),
      ],
    };
  }
  const plan = wholePlan(board, c.layers, W);
  const k = layoutPhone(items, plan, width);
  return {
    items: k.items,
    plan,
    warnings: k.warnings,
    notes: [
      `ELK 几何有硬伤 ${m.hard}（${m.issues
        .slice(0, 3)
        .map((i) => `${i.kind}:${i.ids.join(",")}`)
        .join(" ")}），整块板交给内核`,
      ...c.notes,
      cost(),
    ],
  };
};

export const run: Scheme = async (items, ctx) =>
  runWith(items, ctx.width, "auto");

/** 给单测和实验脚本用 */
export const internals = { understand, layoutDiagram, straighten };
