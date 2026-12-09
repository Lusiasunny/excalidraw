/**
 * 方案 J2 的「看整板」：图结构（回边、层级、连通块、度数）、结构特征（给模板做前提检查），
 * 以及交给 Jev 的整板摘要。全部是确定的，只看条目和写入顺序。
 *
 * 回边、最长路径分层的做法借自方案 R（S1 的 R-graph.ts）：按写入顺序深度优先，和检查器同一种判定，
 * 所以按层级从上往下排时顺序违反必为 0。
 */
import type { PlacedItem } from "../../types.js";

export interface Board {
  /** 非箭头条目，按写入顺序 */
  nodes: PlacedItem[];
  /** 两端都存在的箭头，按写入顺序 */
  arrows: PlacedItem[];
  byId: Map<string, PlacedItem>;
  /** 回边（按写入顺序深度优先时指回祖先的箭头） */
  back: Set<string>;
  /** 去掉回边后的最长路径层号 */
  layer: Map<string, number>;
  /** 用箭头连着的条目属于同一块，值是这一块里写入最早的条目 */
  comp: Map<string, string>;
  outs: (id: string) => PlacedItem[];
  ins: (id: string) => PlacedItem[];
  /** 第几节（按写入顺序数前面有几个标题） */
  section: Map<string, number>;
}

const bySeq = (a: PlacedItem, b: PlacedItem) => a.seq - b.seq;

export const readBoard = (items: PlacedItem[]): Board => {
  const nodes = items.filter((i) => i.type !== "arrow").sort(bySeq);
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
    .sort(bySeq);
  const outMap = new Map<string, PlacedItem[]>();
  const inMap = new Map<string, PlacedItem[]>();
  for (const a of arrows) {
    outMap.set(a.from!, [...(outMap.get(a.from!) ?? []), a]);
    inMap.set(a.to!, [...(inMap.get(a.to!) ?? []), a]);
  }
  const outs = (id: string) => outMap.get(id) ?? [];
  const ins = (id: string) => inMap.get(id) ?? [];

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
      const es = outs(top.id);
      if (top.k >= es.length) {
        state.set(top.id, 2);
        stack.pop();
        continue;
      }
      const e = es[top.k++];
      const s = state.get(e.to!);
      if (s === 1) {
        back.add(e.id);
      } else if (!s) {
        state.set(e.to!, 1);
        stack.push({ id: e.to!, k: 0 });
      }
    }
  }

  // 最长路径分层（去掉回边和自环）
  const fwd = arrows.filter((a) => !back.has(a.id) && a.from !== a.to);
  const indeg = new Map(nodes.map((n) => [n.id, 0]));
  for (const a of fwd) {
    indeg.set(a.to!, indeg.get(a.to!)! + 1);
  }
  const topo: string[] = [];
  const ready = nodes.filter((n) => indeg.get(n.id) === 0).map((n) => n.id);
  const seqOf = (id: string) => byId.get(id)!.seq;
  while (ready.length) {
    ready.sort((a, b) => seqOf(a) - seqOf(b));
    const id = ready.shift()!;
    topo.push(id);
    for (const a of fwd) {
      if (a.from === id) {
        indeg.set(a.to!, indeg.get(a.to!)! - 1);
        if (indeg.get(a.to!) === 0) {
          ready.push(a.to!);
        }
      }
    }
  }
  const layer = new Map<string, number>(topo.map((id) => [id, 0]));
  for (const id of topo) {
    for (const a of fwd) {
      if (a.from === id) {
        layer.set(a.to!, Math.max(layer.get(a.to!)!, layer.get(id)! + 1));
      }
    }
  }
  // 只往下指的起点拉到它的下一层上面（不被很深的后继晾在最上面）
  for (const id of [...topo].reverse()) {
    const succ = fwd.filter((a) => a.from === id).map((a) => layer.get(a.to!)!);
    if (succ.length && !fwd.some((a) => a.to === id)) {
      layer.set(id, Math.max(layer.get(id)!, Math.min(...succ) - 1));
    }
  }

  // 连通块：写入早的当根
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
  for (const a of arrows) {
    comp.set(a.from!, find(a.from!));
    comp.set(a.to!, find(a.to!));
  }

  const section = new Map<string, number>();
  let sec = 0;
  for (const n of nodes) {
    if (n.type === "heading") {
      sec++;
    }
    section.set(n.id, sec);
  }

  return { nodes, arrows, byId, back, layer, comp, outs, ins, section };
};

// ---------------------------------------------------------------- 结构特征

const cy = (it: PlacedItem) => it.y + it.h / 2;

/** 桌面上同一行、大小相近：并列（借自方案 R 的对齐行判断） */
export const aligned = (a: PlacedItem, b: PlacedItem) =>
  Math.abs(cy(a) - cy(b)) <= Math.min(a.h, b.h) / 2 &&
  Math.max(a.h, b.h) / Math.max(1, Math.min(a.h, b.h)) <= 1.6 &&
  Math.max(a.w, b.w) / Math.max(1, Math.min(a.w, b.w)) <= 2.2;

/** 没有箭头相连、桌面上对齐、按写入顺序连着的方框：并列组（2 个以上） */
export const parallelGroups = (b: Board): string[][] => {
  const groups: string[][] = [];
  let cur: PlacedItem[] = [];
  const flush = () => {
    if (cur.length >= 2) {
      groups.push(cur.map((n) => n.id));
    }
    cur = [];
  };
  for (const n of b.nodes) {
    if (n.type !== "box" || b.comp.has(n.id)) {
      if (n.type !== "note") {
        flush();
      }
      continue;
    }
    if (cur.length && !cur.every((m) => aligned(m, n))) {
      flush();
    }
    cur.push(n);
  }
  flush();
  return groups;
};

export interface Features {
  boxes: number;
  arrows: number;
  /** 回边条数（循环、往返） */
  backEdges: number;
  /** 最长的环有几个方框（2 = 请求 / 返回这种往返） */
  longestCycle: number;
  /** 发散最多的方框发出几条 */
  maxOut: number;
  /** 汇入最多的方框进几条 */
  maxIn: number;
  /** 最长的前向链（方框个数） */
  longestChain: number;
  /** 有几个方框发出 2 条以上前向箭头（分叉点） */
  forks: number;
  /** 并列组（没有箭头相连、桌面上对齐的方框）各有几个 */
  parallel: number[];
  headings: number;
  texts: number;
  lists: number;
  codes: number;
  notes: number;
  /** 有几块用箭头连起来的图 */
  diagrams: number;
}

/** 从 v 沿前向箭头能不能走回 v 所在的环：返回包含回边 e 的最短环长度 */
const cycleLen = (b: Board, e: PlacedItem) => {
  // 回边 e: from → to；找 to → … → from 的最短前向路径
  const dist = new Map<string, number>([[e.to!, 1]]);
  const queue = [e.to!];
  while (queue.length) {
    const id = queue.shift()!;
    if (id === e.from) {
      return dist.get(id)!;
    }
    for (const a of b.outs(id)) {
      if (!dist.has(a.to!)) {
        dist.set(a.to!, dist.get(id)! + 1);
        queue.push(a.to!);
      }
    }
  }
  return 0;
};

export const features = (b: Board): Features => {
  const boxes = b.nodes.filter((n) => n.type === "box");
  const fwd = b.arrows.filter((a) => !b.back.has(a.id) && a.from !== a.to);
  const fwdOut = (id: string) => fwd.filter((a) => a.from === id).length;
  // 最长前向链：按层号算
  const chain = new Map<string, number>();
  const order = [...b.nodes].sort(
    (p, q) => (b.layer.get(p.id) ?? 0) - (b.layer.get(q.id) ?? 0),
  );
  for (const n of order) {
    const pre = fwd
      .filter((a) => a.to === n.id)
      .map((a) => chain.get(a.from!) ?? 1);
    chain.set(n.id, pre.length ? Math.max(...pre) + 1 : 1);
  }
  const count = (t: string) => b.nodes.filter((n) => n.type === t).length;
  return {
    boxes: boxes.length,
    arrows: b.arrows.length,
    backEdges: b.back.size,
    longestCycle: Math.max(
      0,
      ...b.arrows.filter((a) => b.back.has(a.id)).map((a) => cycleLen(b, a)),
    ),
    maxOut: Math.max(0, ...b.nodes.map((n) => b.outs(n.id).length)),
    maxIn: Math.max(0, ...b.nodes.map((n) => b.ins(n.id).length)),
    longestChain: b.arrows.length ? Math.max(0, ...chain.values()) : 0,
    forks: b.nodes.filter((n) => fwdOut(n.id) >= 2).length,
    parallel: parallelGroups(b).map((g) => g.length),
    headings: count("heading"),
    texts: count("text"),
    lists: count("list"),
    codes: count("code"),
    notes: count("note"),
    diagrams: new Set(b.comp.values()).size,
  };
};

// ---------------------------------------------------------------- 给 Jev 的摘要

const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return [...t].length > n ? `${[...t].slice(0, n - 1).join("")}…` : t;
};

const TYPE_NAME: Record<string, string> = {
  heading: "标题",
  text: "正文",
  list: "列表",
  note: "便签",
  box: "方框",
  code: "代码",
};

/**
 * 整板摘要：条目按写入顺序一行一个（类型 + 文字，长的截断），箭头写成「起点 → 终点（标签）」，
 * 再附上算好的结构特征。只给内容和结构，不给坐标。
 */
export const boardSummary = (b: Board, f: Features) => {
  const label = (id: string) => {
    const n = b.byId.get(id)!;
    return clip(n.text ?? n.items?.join(" / ") ?? id, 24);
  };
  return {
    items: b.nodes.map((n) => {
      const body =
        n.type === "list"
          ? (n.items ?? []).map((x) => clip(x, 24)).join(" / ")
          : n.type === "code"
          ? `${(n.text ?? "").split("\n").length} 行代码：${clip(
              n.text ?? "",
              40,
            )}`
          : clip(n.text ?? "", 48);
      const near =
        n.near && b.byId.has(n.near) ? `（解释「${label(n.near)}」）` : "";
      return `${TYPE_NAME[n.type] ?? n.type}：${body}${near}`;
    }),
    arrows: b.arrows.map(
      (a) =>
        `「${label(a.from!)}」→「${label(a.to!)}」${
          a.label ? `（${clip(a.label, 16)}）` : ""
        }${b.back.has(a.id) ? " [指回前面]" : ""}`,
    ),
    structure: {
      方框: f.boxes,
      箭头: f.arrows,
      指回前面的箭头: f.backEdges,
      最长的环有几个方框: f.longestCycle,
      一个方框最多发出几条箭头: f.maxOut,
      一个方框最多被几条箭头指着: f.maxIn,
      最长的一条链有几个方框: f.longestChain,
      分叉点个数: f.forks,
      没有箭头相连的并列方框组: f.parallel.length
        ? f.parallel.map((n) => `${n} 个`).join("、")
        : "无",
      标题: f.headings,
      正文段落: f.texts,
      列表: f.lists,
      代码块: f.codes,
      便签: f.notes,
    },
  };
};
