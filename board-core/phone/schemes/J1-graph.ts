/**
 * 方案 J1 用到的图算法：回边、拓扑层级、连通块、分节。全部确定（只看写入顺序），不用模型。
 * 分层的想法借自方案 R（S1）：去掉回边后按最长路径分层，只往下指的起点拉到离后继最近的一层。
 */
import { maxLineWidth, wrapText } from "../../measure.js";
import { LABEL_FONT } from "../kernel.js";

import type { PlacedItem } from "../../types.js";

export interface Graph {
  /** 非箭头条目，按写入顺序 */
  nodes: PlacedItem[];
  /** 两端都存在、不是自己指自己的箭头，按写入顺序 */
  arrows: PlacedItem[];
  byId: Map<string, PlacedItem>;
  /** 回边：按写入顺序深度优先时指回祖先的箭头（和检查器同一种判定） */
  back: Set<string>;
  /** 去掉回边后的最长路径层号（只对箭头两端的条目有） */
  layer: Map<string, number>;
  /** 箭头连着的条目属于同一块，值是这一块里写入最早的条目 */
  comp: Map<string, string>;
  /** 第几节：按写入顺序数前面有几个标题（标题是硬边界） */
  section: Map<string, number>;
}

const bySeq = (a: PlacedItem, b: PlacedItem) => a.seq - b.seq;

export const buildGraph = (items: PlacedItem[]): Graph => {
  const nodes = items.filter((i) => i.type !== "arrow").sort(bySeq);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const arrows = items
    .filter(
      (a) =>
        a.type === "arrow" &&
        a.from &&
        a.to &&
        a.from !== a.to &&
        byId.has(a.from) &&
        byId.has(a.to),
    )
    .sort(bySeq);
  const outs = new Map<string, PlacedItem[]>();
  for (const a of arrows) {
    outs.set(a.from!, [...(outs.get(a.from!) ?? []), a]);
  }

  // 回边：显式栈的深度优先，访问顺序和检查器的递归写法一致
  const back = new Set<string>();
  const state = new Map<string, 1 | 2>();
  for (const root of nodes) {
    if (state.has(root.id)) {
      continue;
    }
    const stack: Array<{ id: string; k: number }> = [{ id: root.id, k: 0 }];
    state.set(root.id, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const edges = outs.get(top.id) ?? [];
      if (top.k >= edges.length) {
        state.set(top.id, 2);
        stack.pop();
        continue;
      }
      const e = edges[top.k++];
      const s = state.get(e.to!);
      if (s === 1) {
        back.add(e.id);
      } else if (!s) {
        state.set(e.to!, 1);
        stack.push({ id: e.to!, k: 0 });
      }
    }
  }

  // 拓扑层级：去掉回边后无环；最长路径分层，再把没有前驱的起点拉到后继的上一层
  const fwd = arrows.filter((a) => !back.has(a.id));
  const endpoint = new Set(arrows.flatMap((a) => [a.from!, a.to!]));
  const indeg = new Map(nodes.map((n) => [n.id, 0]));
  for (const a of fwd) {
    indeg.set(a.to!, indeg.get(a.to!)! + 1);
  }
  const seqOf = (id: string) => byId.get(id)!.seq;
  const ready = nodes.filter((n) => indeg.get(n.id) === 0).map((n) => n.id);
  const topo: string[] = [];
  while (ready.length) {
    ready.sort((a, b) => seqOf(a) - seqOf(b));
    const id = ready.shift()!;
    topo.push(id);
    for (const a of outs.get(id) ?? []) {
      if (back.has(a.id)) {
        continue;
      }
      indeg.set(a.to!, indeg.get(a.to!)! - 1);
      if (indeg.get(a.to!) === 0) {
        ready.push(a.to!);
      }
    }
  }
  const depth = new Map<string, number>(topo.map((id) => [id, 0]));
  for (const id of topo) {
    for (const a of outs.get(id) ?? []) {
      if (!back.has(a.id)) {
        depth.set(a.to!, Math.max(depth.get(a.to!)!, depth.get(id)! + 1));
      }
    }
  }
  for (const id of [...topo].reverse()) {
    const succ = (outs.get(id) ?? [])
      .filter((a) => !back.has(a.id))
      .map((a) => depth.get(a.to!)!);
    if (succ.length && !fwd.some((a) => a.to === id)) {
      depth.set(id, Math.max(depth.get(id)!, Math.min(...succ) - 1));
    }
  }
  const layer = new Map(
    [...depth].filter(([id]) => endpoint.has(id)) as Array<[string, number]>,
  );

  // 连通块（不分方向），写入早的当根
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let r = id;
    while ((parent.get(r) ?? r) !== r) {
      r = parent.get(r)!;
    }
    parent.set(id, r);
    return r;
  };
  for (const a of arrows) {
    const [ra, rb] = [find(a.from!), find(a.to!)];
    if (ra !== rb) {
      if (seqOf(ra) <= seqOf(rb)) {
        parent.set(rb, ra);
      } else {
        parent.set(ra, rb);
      }
    }
  }
  const comp = new Map<string, string>();
  for (const n of nodes) {
    if (endpoint.has(n.id)) {
      comp.set(n.id, find(n.id));
    }
  }

  const section = new Map<string, number>();
  let sec = 0;
  for (const n of nodes) {
    if (n.type === "heading") {
      sec++;
    }
    section.set(n.id, sec);
  }

  return { nodes, arrows, byId, back, layer, comp, section };
};

// ---------------------------------------------------------------- 通道宽度（估算）
// 和内核保持一致的几个尺寸（内核没导出，只用来估算并排格子的宽度，不影响正确性）
const LANE_MIN = 14;
const GUTTER_PAD = 6;
const LABEL_MAX_W = 120;

const labelSlot = (label?: string) => {
  if (!label) {
    return LANE_MIN;
  }
  const lines = wrapText(label, LABEL_MAX_W, LABEL_FONT, "excalifont");
  return Math.max(
    LANE_MIN,
    Math.ceil(maxLineWidth(lines, LABEL_FONT, "excalifont") + 8) + 8,
  );
};

type Side = "left" | "right";

/**
 * 按内核的走线规则估算每一行两侧会被通道占掉多宽（想法借自方案 R，S1#3）：
 * 隔行、往回指的箭头走两侧通道（往回指、汇入一点的走右侧，其余走左侧），
 * 同起点 / 同终点的不带标签的线共用一条，带标签的各走一条。
 */
export const laneInsets = (rows: string[][], g: Graph) => {
  const rowOf = new Map<string, number>();
  const cellOf = new Map<string, number>();
  rows.forEach((r, i) =>
    r.forEach((id, k) => {
      rowOf.set(id, i);
      cellOf.set(id, k);
    }),
  );
  const can = (id: string, side: Side) =>
    side === "left"
      ? cellOf.get(id) === 0
      : cellOf.get(id) === rows[rowOf.get(id)!].length - 1;
  const arrows = g.arrows.filter((a) => rowOf.has(a.from!) && rowOf.has(a.to!));
  const skipsInto = new Map<string, number>();
  for (const a of arrows) {
    if (rowOf.get(a.to!)! > rowOf.get(a.from!)! + 1) {
      skipsInto.set(a.to!, (skipsInto.get(a.to!) ?? 0) + 1);
    }
  }
  const lanes: Array<{ a: PlacedItem; side: Side }> = [];
  for (const a of arrows) {
    const [ra, rb] = [rowOf.get(a.from!)!, rowOf.get(a.to!)!];
    if (ra === rb || rb === ra + 1) {
      continue;
    }
    const prefer: Side =
      rb < ra || (skipsInto.get(a.to!) ?? 0) >= 2 ? "right" : "left";
    const side = (
      [prefer, prefer === "left" ? "right" : "left"] as Side[]
    ).find((s) => can(a.from!, s) && can(a.to!, s));
    if (side) {
      lanes.push({ a, side });
    }
  }
  const groups = new Map<
    string,
    { side: Side; r0: number; r1: number; slot: number }
  >();
  for (const { a, side } of lanes) {
    const mates = (pick: (b: PlacedItem) => string | undefined) =>
      lanes.filter(
        (l) => !l.a.label && l.side === side && pick(l.a) === pick(a),
      ).length;
    const key = a.label
      ? `e|${a.id}`
      : mates((b) => b.from) >= 2
      ? `f|${side}|${a.from}`
      : mates((b) => b.to) >= 2
      ? `t|${side}|${a.to}`
      : `e|${a.id}`;
    const [ra, rb] = [rowOf.get(a.from!)!, rowOf.get(a.to!)!];
    const grp = groups.get(key) ?? { side, r0: ra, r1: ra, slot: LANE_MIN };
    grp.r0 = Math.min(grp.r0, ra, rb);
    grp.r1 = Math.max(grp.r1, ra, rb);
    grp.slot = Math.max(grp.slot, labelSlot(a.label));
    groups.set(key, grp);
  }
  const gutter: Record<Side, number> = { left: 0, right: 0 };
  for (const side of ["left", "right"] as const) {
    const gs = [...groups.values()]
      .filter((x) => x.side === side)
      .sort((p, q) => p.r0 - q.r0 || p.r1 - q.r1);
    const ends: number[] = [];
    const slots: number[] = [];
    for (const x of gs) {
      const k = ends.findIndex((e) => e < x.r0);
      if (k < 0) {
        ends.push(x.r1);
        slots.push(x.slot);
      } else {
        ends[k] = x.r1;
        slots[k] = Math.max(slots[k], x.slot);
      }
    }
    gutter[side] = slots.length
      ? GUTTER_PAD + slots.reduce((s, v) => s + v, 0)
      : 0;
  }
  const covered = (r: number, side: Side) =>
    [...groups.values()].some((x) => x.side === side && x.r0 <= r && r <= x.r1);
  return rows.map((_, r) => ({
    left: covered(r, "left") ? gutter.left : 0,
    right: covered(r, "right") ? gutter.right : 0,
  }));
};
