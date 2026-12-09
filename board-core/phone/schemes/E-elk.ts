/**
 * 方案 E 用的 ELK 封装：把「节点大小 + 带端口方向的边 + 标签大小」交给 elkjs 的 layered 算法
 * （自上而下、正交连线），拿回节点位置、每条边的折线和标签位置。不懂白板语义，语义在 E.ts。
 *
 * elkjs 打包后 1.6 MB（GWT 编译的 Java），第一次用时才动态加载，并记下加载和第一次布局的耗时。
 */
import type {
  ElkExtendedEdge,
  ElkNode,
  ElkPort,
  LayoutOptions,
} from "elkjs/lib/elk-api.js";

export type Pt = [number, number];
export type PortSide = "NORTH" | "SOUTH" | "EAST" | "WEST";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ElkInput {
  nodes: Array<{ id: string; w: number; h: number }>;
  /** src → dst 是交给 ELK 的方向（回边由调用方先反过来，拿到结果后再把折线倒回去） */
  edges: Array<{
    id: string;
    src: string;
    dst: string;
    srcSide: PortSide;
    dstSide: PortSide;
    /** 几条边共用一个端口（同一起点发散 / 汇入同一终点），不写就每条边一个 */
    srcPort?: string;
    dstPort?: string;
    label?: { w: number; h: number };
  }>;
  options: LayoutOptions;
}

export interface ElkOutput {
  nodes: Map<string, Box>;
  edges: Map<string, { points: Pt[]; label?: Box }>;
  width: number;
  height: number;
  ms: number;
}

/** 根图的默认选项：layered、自上而下、正交连线、标签放在线上 */
export const BASE_OPTIONS: LayoutOptions = {
  "elk.algorithm": "layered",
  "elk.direction": "DOWN",
  "elk.edgeRouting": "ORTHOGONAL",
  "elk.padding": "[top=0,left=0,bottom=0,right=0]",
  "elk.spacing.nodeNode": "16",
  "elk.layered.spacing.nodeNodeBetweenLayers": "26",
  "elk.spacing.edgeNode": "12",
  "elk.spacing.edgeEdge": "10",
  "elk.layered.spacing.edgeNodeBetweenLayers": "12",
  "elk.layered.spacing.edgeEdgeBetweenLayers": "10",
  "elk.spacing.edgeLabel": "0",
  "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
  "elk.layered.nodePlacement.favorStraightEdges": "true",
};

type ElkInstance = {
  layout: (g: ElkNode) => Promise<ElkNode>;
};

let elk: ElkInstance | null = null;
/** 成本记录：elkjs 的加载耗时、第一次布局耗时（之后的布局快得多，JIT 热了） */
export const elkCost = { loadMs: 0, firstLayoutMs: 0, layouts: 0 };

const getElk = async (): Promise<ElkInstance> => {
  if (!elk) {
    const t0 = performance.now();
    const mod = await import("elkjs/lib/elk.bundled.js");
    const Ctor = (mod.default ?? mod) as unknown as new () => ElkInstance;
    elk = new Ctor();
    elkCost.loadMs = Math.round(performance.now() - t0);
  }
  return elk;
};

export const runElk = async (input: ElkInput): Promise<ElkOutput> => {
  const engine = await getElk();
  const ports = new Map<string, ElkPort[]>();
  const port = (node: string, id: string, side: PortSide) => {
    const list = ports.get(node) ?? [];
    if (!list.some((p) => p.id === id)) {
      list.push({
        id,
        width: 0,
        height: 0,
        layoutOptions: { "elk.port.side": side },
      });
    }
    ports.set(node, list);
    return id;
  };
  const edges: ElkExtendedEdge[] = input.edges.map((e) => ({
    id: e.id,
    sources: [port(e.src, e.srcPort ?? `${e.id}__s`, e.srcSide)],
    targets: [port(e.dst, e.dstPort ?? `${e.id}__t`, e.dstSide)],
    labels: e.label
      ? [
          {
            id: `${e.id}__l`,
            text: " ",
            width: e.label.w,
            height: e.label.h,
            layoutOptions: {
              "elk.edgeLabels.inline": "true",
              "elk.edgeLabels.placement": "CENTER",
            },
          },
        ]
      : [],
  }));
  const graph: ElkNode = {
    id: "root",
    layoutOptions: { ...BASE_OPTIONS, ...input.options },
    children: input.nodes.map((n) => ({
      id: n.id,
      width: n.w,
      height: n.h,
      ports: ports.get(n.id) ?? [],
      layoutOptions: {
        "elk.portConstraints": "FIXED_SIDE",
        "elk.portAlignment.default": "DISTRIBUTED",
      },
    })),
    edges,
  };
  const t0 = performance.now();
  const res = await engine.layout(graph);
  const ms = performance.now() - t0;
  elkCost.layouts++;
  if (elkCost.layouts === 1) {
    elkCost.firstLayoutMs = Math.round(ms);
  }
  const nodes = new Map<string, Box>();
  for (const c of res.children ?? []) {
    nodes.set(c.id, {
      x: c.x ?? 0,
      y: c.y ?? 0,
      w: c.width ?? 0,
      h: c.height ?? 0,
    });
  }
  const outEdges = new Map<string, { points: Pt[]; label?: Box }>();
  for (const e of (res.edges ?? []) as ElkExtendedEdge[]) {
    const s = e.sections?.[0];
    if (!s || (e.sections?.length ?? 0) > 1) {
      continue;
    }
    const points: Pt[] = [
      s.startPoint,
      ...(s.bendPoints ?? []),
      s.endPoint,
    ].map((p) => [p.x, p.y]);
    const l = e.labels?.[0];
    outEdges.set(e.id, {
      points,
      label:
        l && l.width
          ? { x: l.x ?? 0, y: l.y ?? 0, w: l.width, h: l.height ?? 0 }
          : undefined,
    });
  }
  return {
    nodes,
    edges: outEdges,
    width: res.width ?? 0,
    height: res.height ?? 0,
    ms,
  };
};

/** 去掉重复点和共线的中间点（ELK 偶尔给出零长度的折段） */
export const simplify = (pts: Pt[]): Pt[] => {
  const out: Pt[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (
      last &&
      Math.abs(last[0] - p[0]) < 0.05 &&
      Math.abs(last[1] - p[1]) < 0.05
    ) {
      continue;
    }
    out.push(p);
  }
  for (let i = out.length - 2; i >= 1; i--) {
    const [a, b, c] = [out[i - 1], out[i], out[i + 1]];
    const sameX = Math.abs(a[0] - b[0]) < 0.05 && Math.abs(b[0] - c[0]) < 0.05;
    const sameY = Math.abs(a[1] - b[1]) < 0.05 && Math.abs(b[1] - c[1]) < 0.05;
    if (sameX || sameY) {
      out.splice(i, 1);
    }
  }
  return out;
};

/** 折线上离 p 最近的点（标签中心要落在线上：Excalidraw 把标签放在路径上） */
export const nearestOnPath = (pts: Pt[], p: Pt): Pt => {
  let best: Pt = pts[0];
  let bestD = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1], pts[i]];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    const t = len2
      ? Math.max(
          0,
          Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2),
        )
      : 0;
    const q: Pt = [a[0] + dx * t, a[1] + dy * t];
    const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (d < bestD) {
      bestD = d;
      best = q;
    }
  }
  return best;
};
