/**
 * 方案 L 退回规则用到的图算法（借自 S1 方案 R 的 R-graph.ts，原样照搬）：回边、强连通分量、拓扑层级、连通块。全部是确定的（只看写入顺序），不用模型。
 */
import type { PlacedItem } from "../../types.js";

export interface Graph {
  /** 非箭头条目，按写入顺序 */
  nodes: PlacedItem[];
  /** 两端都存在的箭头，按写入顺序 */
  arrows: PlacedItem[];
  byId: Map<string, PlacedItem>;
  /** 回边：按写入顺序深度优先时指回祖先的箭头（和检查器的判定方式一样） */
  back: Set<string>;
  /** 强连通分量编号（同一个环里的条目编号相同） */
  scc: Map<string, number>;
  /** 拓扑层级：去掉回边后的最长路径层号，起点是 0 */
  layer: Map<string, number>;
  /** 用箭头连着的条目属于同一块（无向），值是这一块里写入最早的条目 */
  comp: Map<string, string>;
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
        byId.has(a.from) &&
        byId.has(a.to),
    )
    .sort(bySeq);
  const out = new Map<string, PlacedItem[]>();
  for (const a of arrows) {
    out.set(a.from!, [...(out.get(a.from!) ?? []), a]);
  }

  // ---- 回边：按写入顺序深度优先（显式栈，访问顺序和递归写法一致）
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
      const edges = out.get(top.id) ?? [];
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

  // ---- 强连通分量（Tarjan，显式栈）
  const scc = new Map<string, number>();
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const sstack: string[] = [];
  let counter = 0;
  let nScc = 0;
  for (const root of nodes) {
    if (index.has(root.id)) {
      continue;
    }
    const work: Array<{ id: string; k: number }> = [{ id: root.id, k: 0 }];
    index.set(root.id, counter);
    low.set(root.id, counter++);
    sstack.push(root.id);
    onStack.add(root.id);
    while (work.length) {
      const top = work[work.length - 1];
      const edges = out.get(top.id) ?? [];
      if (top.k < edges.length) {
        const to = edges[top.k++].to!;
        if (!index.has(to)) {
          index.set(to, counter);
          low.set(to, counter++);
          sstack.push(to);
          onStack.add(to);
          work.push({ id: to, k: 0 });
        } else if (onStack.has(to)) {
          low.set(top.id, Math.min(low.get(top.id)!, index.get(to)!));
        }
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1].id;
        low.set(parent, Math.min(low.get(parent)!, low.get(top.id)!));
      }
      if (low.get(top.id) === index.get(top.id)) {
        let v: string;
        do {
          v = sstack.pop()!;
          onStack.delete(v);
          scc.set(v, nScc);
        } while (v !== top.id);
        nScc++;
      }
    }
  }

  // ---- 拓扑层级：去掉回边后是无环图；先按最长路径从上往下排，再把只往下指的条目
  //      拉到离它的下一层最近的地方（起点不会因为后继在很深的地方而被晾在最上面）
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
  for (const id of [...topo].reverse()) {
    const succ = fwd.filter((a) => a.from === id).map((a) => layer.get(a.to!)!);
    const hasPred = fwd.some((a) => a.to === id);
    if (succ.length && !hasPred) {
      layer.set(id, Math.max(layer.get(id)!, Math.min(...succ) - 1));
    }
  }

  // ---- 连通块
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
      // 写入早的当根
      if (seqOf(ra) <= seqOf(rb)) {
        parent.set(rb, ra);
      } else {
        parent.set(ra, rb);
      }
    }
  }
  const endpoint = new Set(arrows.flatMap((a) => [a.from!, a.to!]));
  const comp = new Map<string, string>();
  for (const n of nodes) {
    if (endpoint.has(n.id)) {
      comp.set(n.id, find(n.id));
    }
  }

  return { nodes, arrows, byId, back, scc, layer, comp };
};

/** a、b 是否用箭头（不分方向）连在同一块里 */
export const connected = (g: Graph, a: string, b: string) =>
  g.comp.has(a) && g.comp.get(a) === g.comp.get(b);
