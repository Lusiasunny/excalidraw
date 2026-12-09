/**
 * 方案 J2 的模板：每种板型一套排法。所有模板共用同一个骨架（分块 → 图按层级分行 → 便签就近 →
 * 用内核验一遍、放不下的行退回竖排），只在几个开关上不同，所以模板好维护，套错了也不会出硬伤。
 *
 * | 板型     | 图里同一层                               | 没箭头相连的并列方框   | 编号            | 强调         |
 * |----------|------------------------------------------|------------------------|-----------------|--------------|
 * | loop     | 放得下就并排                             | 并排                   | 环（≥3 步）编号 | 无           |
 * | compare  | 放得下就并排                             | 并排，4 个以上两两一行 | 只为编号引用    | 无           |
 * | tree     | ≤3 个放得下就并排，否则按父节点分组竖排  | 并排                   | 只为编号引用    | 根（中心）   |
 * | timeline | 一律竖排（一条线）                       | 竖排                   | 每一步都编号    | 无           |
 * | doc      | 一律竖排                                 | 并排                   | 只为编号引用    | 无           |
 * | mixed    | 放得下就并排                             | 并排                   | 只为编号引用    | 发散/汇入 ≥4 |
 *
 * 共同的规则：
 * - 块按各自最早的写入顺序排（标题自然把它们分成几节）；图按去掉回边后的最长路径分层，
 *   所以前向箭头一定从上往下（顺序违反为 0）。
 * - 便签：目标是方框、那一行不到 3 个时进目标那一行（等宽格子；试过按字数分宽度，B1 的 s3 被挤成
 *   两行、s3→s4 多 2 个弯）；进不去就放在目标紧后面；紧后面有短箭头（插进去短箭头就得绕通道）
 *   就放在目标紧上面（借自 S2#1）；上下都有短箭头才往后挪到第一个没有短箭头穿过的行缝。
 *   文档清单原来用「一律放在目标后面」，B3 的便签平均离目标 121 px、多 0.06 屏，所以各型统一用这一条。
 * - 并排的行交给内核排一遍验收：每格不超过 3 行、不拆英文单词、内核没有拆行，否则这一行退回竖排。
 * - 出现编号引用时给相关的图编号（「回到 ②」才看得懂），和方案 R 一样。
 */
import { countBrokenWords } from "../check.js";
import { layoutPhone, refId } from "../kernel.js";
import { PHONE_WIDTH } from "../types.js";

import { parallelGroups } from "./J2-board.js";

import type { PlacedItem } from "../../types.js";
import type { PhoneLayout } from "../kernel.js";
import type { PhonePlan, PlanRow } from "../types.js";
import type { Board } from "./J2-board.js";

export const KINDS = [
  "loop",
  "compare",
  "tree",
  "timeline",
  "doc",
  "mixed",
] as const;
export type Kind = typeof KINDS[number];

export const KIND_NAME: Record<Kind, string> = {
  loop: "流程含循环",
  compare: "对比",
  tree: "层级树",
  timeline: "时间线",
  doc: "文档清单",
  mixed: "混合，通用排法",
};

export interface Template {
  /** 图里同一层的几个方框：row = 放得下就并排；column = 一律竖排 */
  layer: "row" | "column";
  /** 一层超过 3 个（或并排放不下）时竖排的顺序：seq = 按桌面上从上到下；parent = 同一个父节点的挨在一起 */
  stackOrder: "seq" | "parent";
  /** 没有箭头相连的并列方框：row = 并排（最多 3 个）；grid = 4 个以上两两一行；column = 竖排 */
  parallel: "row" | "grid" | "column";
  /** 编号：loop = 有 ≥3 步的环的图；all = 所有图；refs = 只在出现编号引用时 */
  number: "loop" | "all" | "refs";
  /** 强调：root = 每张图的根（发散最多的起点，或 Jev 选的中心）；hub = 发散 / 汇入 ≥4 的方框 */
  emphasis: "none" | "root" | "hub";
}

export const TEMPLATES: Record<Kind, Template> = {
  loop: {
    layer: "row",
    stackOrder: "seq",
    parallel: "row",
    number: "loop",
    emphasis: "none",
  },
  compare: {
    layer: "row",
    stackOrder: "seq",
    parallel: "grid",
    number: "refs",
    emphasis: "none",
  },
  tree: {
    layer: "row",
    stackOrder: "parent",
    parallel: "row",
    number: "refs",
    emphasis: "root",
  },
  timeline: {
    layer: "column",
    stackOrder: "seq",
    parallel: "column",
    number: "all",
    emphasis: "none",
  },
  doc: {
    layer: "column",
    stackOrder: "seq",
    parallel: "row",
    number: "refs",
    emphasis: "none",
  },
  mixed: {
    layer: "row",
    stackOrder: "seq",
    parallel: "row",
    number: "refs",
    emphasis: "hub",
  },
};

/** 并排时一格最多折成几行还算好读 */
const MAX_LINES = 3;
/** 发散 / 汇入这么多条以上的方框算中心 */
const HUB_DEGREE = 4;
/** 根至少要发出这么多条才强调 */
const ROOT_DEGREE = 3;
/** 永远单独占一行的类型 */
const WIDE = new Set(["heading", "text", "list", "code"]);

interface Row {
  ids: string[];
  /** 验收不过时怎么退：stack = 拆成一个一行；note = 便签挪到目标后面 */
  fallback?: "stack" | "note";
}

export interface TemplatePlan {
  plan: PhonePlan;
  layout: PhoneLayout;
  notes: string[];
}

export interface PlanOptions {
  width?: number;
  /** Jev 选的中心方框（层级树用） */
  center?: string;
}

const byLayerThenX = (b: Board) => (p: PlacedItem, q: PlacedItem) =>
  (b.layer.get(p.id) ?? 0) - (b.layer.get(q.id) ?? 0) ||
  p.x - q.x ||
  p.seq - q.seq;

/** 便签 → 它解释的条目（便签自己不是箭头的端点、目标存在；便签贴便签追到底，成环的不附着） */
const noteTargets = (b: Board) => {
  const target = new Map<string, string>();
  for (const n of b.nodes) {
    if (
      n.type === "note" &&
      n.near &&
      n.near !== n.id &&
      b.byId.has(n.near) &&
      !b.comp.has(n.id)
    ) {
      target.set(n.id, n.near);
    }
  }
  const resolved = new Map<string, string>();
  for (const id of target.keys()) {
    const seen = new Set([id]);
    let cur = target.get(id)!;
    while (target.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      cur = target.get(cur)!;
    }
    if (!target.has(cur)) {
      resolved.set(id, cur);
    }
  }
  return resolved;
};

/** 一张图（连通块）按层级分行 */
const diagramRows = (
  b: Board,
  t: Template,
  members: PlacedItem[],
  desc: string[],
): Row[] => {
  const byLayer = new Map<number, PlacedItem[]>();
  for (const m of members) {
    const l = b.layer.get(m.id) ?? 0;
    byLayer.set(l, [...(byLayer.get(l) ?? []), m]);
  }
  const rows: Row[] = [];
  const placedOrder: string[] = [];
  for (const l of [...byLayer.keys()].sort((p, q) => p - q)) {
    const ms = [...byLayer.get(l)!].sort(byLayerThenX(b));
    if (ms.length === 1) {
      rows.push({ ids: [ms[0].id] });
    } else if (
      t.layer === "row" &&
      ms.length <= 3 &&
      ms.every((m) => !WIDE.has(m.type))
    ) {
      rows.push({ ids: ms.map((m) => m.id), fallback: "stack" });
    } else {
      // 竖排：按父节点分组（同一个父节点的孩子挨在一起，父节点按已经排好的先后）或按桌面上从上到下
      let col = [...ms].sort((p, q) => p.y - q.y || p.x - q.x || p.seq - q.seq);
      if (t.stackOrder === "parent") {
        const firstParent = (id: string) =>
          Math.min(
            ...b
              .ins(id)
              .filter((a) => !b.back.has(a.id))
              .map((a) => placedOrder.indexOf(a.from!))
              .filter((k) => k >= 0),
            Infinity,
          );
        col = [...ms].sort(
          (p, q) => firstParent(p.id) - firstParent(q.id) || p.seq - q.seq,
        );
      }
      col.forEach((m) => rows.push({ ids: [m.id] }));
    }
    placedOrder.push(...ms.map((m) => m.id));
  }
  desc.push(rows.map((r) => r.ids.join("+")).join(" / "));
  return rows;
};

/** 没箭头相连的并列方框分行 */
const parallelRows = (t: Template, ids: string[]): Row[] => {
  if (t.parallel === "column") {
    return ids.map((id) => ({ ids: [id] }));
  }
  const per = t.parallel === "grid" && ids.length > 3 ? 2 : 3;
  const rows: Row[] = [];
  for (let k = 0; k < ids.length; k += per) {
    const chunk = ids.slice(k, k + per);
    rows.push(
      chunk.length > 1 ? { ids: chunk, fallback: "stack" } : { ids: chunk },
    );
  }
  return rows;
};

/** 每张图的根：没有前向箭头指进来、发出最多的方框（至少 ROOT_DEGREE 条） */
const rootsOf = (b: Board) => {
  const roots: string[] = [];
  for (const c of new Set(b.comp.values())) {
    const members = b.nodes.filter((n) => b.comp.get(n.id) === c);
    const cands = members
      .filter((n) => !b.ins(n.id).some((a) => !b.back.has(a.id)))
      .sort(
        (p, q) => b.outs(q.id).length - b.outs(p.id).length || p.seq - q.seq,
      );
    if (cands.length && b.outs(cands[0].id).length >= ROOT_DEGREE) {
      roots.push(cands[0].id);
    }
  }
  return roots;
};

/** 有没有 ≥3 个方框的环（从回边的终点沿前向箭头走回起点） */
const loopComps = (b: Board) => {
  const comps = new Set<string>();
  for (const e of b.arrows.filter((a) => b.back.has(a.id))) {
    const dist = new Map<string, number>([[e.to!, 1]]);
    const queue = [e.to!];
    while (queue.length) {
      const id = queue.shift()!;
      for (const a of b.outs(id)) {
        if (!dist.has(a.to!)) {
          dist.set(a.to!, dist.get(id)! + 1);
          queue.push(a.to!);
        }
      }
    }
    if ((dist.get(e.from!) ?? 0) >= 3) {
      comps.add(b.comp.get(e.from!)!);
    }
  }
  return comps;
};

export const planTemplate = (
  items: PlacedItem[],
  b: Board,
  kind: Kind,
  opts: PlanOptions = {},
): TemplatePlan => {
  const width = opts.width ?? PHONE_WIDTH;
  const t = TEMPLATES[kind];
  const notes: string[] = [];
  const attached = noteTargets(b);

  // ---- 强调
  const emphasis: Record<string, 0 | 1 | 2> = {};
  if (t.emphasis === "root") {
    const center =
      opts.center && b.comp.has(opts.center) ? opts.center : undefined;
    const roots = rootsOf(b).filter(
      (r) => !center || b.comp.get(r) !== b.comp.get(center),
    );
    for (const id of [...(center ? [center] : []), ...roots]) {
      emphasis[id] = 2;
    }
  } else if (t.emphasis === "hub") {
    for (const n of b.nodes) {
      if (
        n.type === "box" &&
        Math.max(b.outs(n.id).length, b.ins(n.id).length) >= HUB_DEGREE
      ) {
        emphasis[n.id] = 2;
      }
    }
  }
  // ---- 分块：图、并列组、单个条目，按块里最早的写入顺序
  const blocks: Array<{ seq: number; rows: Row[] }> = [];
  const free = b.nodes.filter((n) => !attached.has(n.id));
  const desc: string[] = [];
  for (const c of new Set(free.map((n) => b.comp.get(n.id)).filter(Boolean))) {
    const members = free.filter((n) => b.comp.get(n.id) === c);
    blocks.push({
      seq: Math.min(...members.map((m) => m.seq)),
      rows: diagramRows(b, t, members, desc),
    });
  }
  const groups = parallelGroups(b);
  const inGroup = new Map(
    groups.flatMap((g) => g.map((id) => [id, g] as const)),
  );
  const done = new Set<string>();
  for (const n of free) {
    if (b.comp.has(n.id) || done.has(n.id)) {
      continue;
    }
    const g = inGroup.get(n.id)?.filter((id) => !attached.has(id));
    if (g && g.length >= 2) {
      g.forEach((id) => done.add(id));
      blocks.push({ seq: n.seq, rows: parallelRows(t, g) });
      continue;
    }
    blocks.push({ seq: n.seq, rows: [{ ids: [n.id] }] });
  }
  blocks.sort((p, q) => p.seq - q.seq);
  const rows: Row[] = blocks.flatMap((x) => x.rows);
  if (desc.length) {
    notes.push(`图按层级：${desc.join("；")}`);
  }
  if (groups.length) {
    notes.push(
      `并列：${groups.map((g) => g.join("、")).join("；")}（${
        t.parallel === "column" ? "竖排" : "并排"
      }）`,
    );
  }

  // ---- 便签
  const rowIndex = (id: string) => rows.findIndex((r) => r.ids.includes(id));
  /** 行缝 k（rows[k-1] 和 rows[k] 之间）有没有短箭头穿过 */
  const cut = (k: number) =>
    k > 0 &&
    k < rows.length &&
    b.arrows.some(
      (a) =>
        !b.back.has(a.id) &&
        rows[k - 1].ids.includes(a.from!) &&
        rows[k].ids.includes(a.to!),
    );
  /**
   * 放在目标旁边的行缝里：先试紧后面；后面那道缝有短箭头穿过、前面那道没有，就放在目标紧上面
   * （借自 S2#1：B3 的便签放在代码上面，代码不折行、「运行」不绕通道，便签离代码 15 px）；
   * 两道缝都有短箭头，才往后挪到第一个没有短箭头穿过的行缝。
   */
  const insertNear = (target: string, ids: string[]) => {
    const at = rowIndex(target);
    let k = at + 1;
    // 跳过已经放在这个目标后面的便签行
    while (
      k < rows.length &&
      rows[k].ids.every((id) => attached.get(id) === target)
    ) {
      k++;
    }
    if (cut(k) && !cut(at)) {
      rows.splice(at, 0, ...packNotes(ids));
      return "紧上面（后面有短箭头）";
    }
    const k0 = k;
    while (cut(k)) {
      k++;
    }
    rows.splice(k, 0, ...packNotes(ids));
    return k > k0 ? "后面（不插进短箭头中间）" : "紧后面";
  };
  const packNotes = (ids: string[]): Row[] => {
    const out: Row[] = [];
    for (let k = 0; k < ids.length; k += 2) {
      const chunk = ids.slice(k, k + 2);
      out.push(
        chunk.length > 1 ? { ids: chunk, fallback: "stack" } : { ids: chunk },
      );
    }
    return out;
  };
  const byTarget = new Map<string, string[]>();
  for (const [id, target] of [...attached.entries()].sort(
    (p, q) => b.byId.get(p[0])!.seq - b.byId.get(q[0])!.seq,
  )) {
    byTarget.set(target, [...(byTarget.get(target) ?? []), id]);
  }
  const how: string[] = [];
  for (const [target, ids] of byTarget) {
    if (rowIndex(target) < 0) {
      continue;
    }
    let rest = ids;
    const row = rows[rowIndex(target)];
    if (!WIDE.has(b.byId.get(target)!.type) && row.ids.length < 3) {
      const k = row.ids.indexOf(target) + 1;
      row.ids.splice(k, 0, ids[0]);
      row.fallback = "note";
      rest = ids.slice(1);
      how.push(`${ids[0]} 进 ${target} 那一行`);
    }
    if (rest.length) {
      how.push(`${rest.join("、")} 放在 ${target} ${insertNear(target, rest)}`);
    }
  }
  if (how.length) {
    notes.push(`便签：${how.join("，")}`);
  }

  // ---- 编号
  const loops = loopComps(b);
  const numberComps = (pick: (c: string) => boolean) =>
    rows
      .flatMap((r) => r.ids)
      .filter((id) => {
        const c = b.comp.get(id);
        return c !== undefined && pick(c) && b.byId.get(id)!.type === "box";
      });
  let number =
    t.number === "all"
      ? numberComps(() => true)
      : t.number === "loop"
      ? numberComps((c) => loops.has(c))
      : [];

  // ---- 交给内核排，并排的行验收不过就退回竖排
  const planOf = (): PhonePlan => ({
    rows: rows.map((r): PlanRow => ({ ids: [...r.ids] })),
    emphasis,
    ...(number.length ? { number } : {}),
  });
  let layout = layoutPhone(items, planOf(), width);
  for (let pass = 0; pass < rows.length + 2; pass++) {
    const placed = new Map(layout.items.map((i) => [i.id, i]));
    const squeezed = layout.warnings.filter((w) => w.includes("太挤"));
    const bad = rows.findIndex(
      (r) =>
        r.ids.length > 1 &&
        r.ids.some((id) => {
          const p = placed.get(id);
          return (
            !p ||
            (p.lines?.length ?? 0) > MAX_LINES ||
            countBrokenWords(p) > 0 ||
            squeezed.some((w) => w.includes(id))
          );
        }),
    );
    if (bad < 0) {
      break;
    }
    const r = rows[bad];
    if (r.fallback === "note") {
      // 便签挪出去，放到目标后面
      const noteIds = r.ids.filter((id) => attached.has(id));
      r.ids = r.ids.filter((id) => !attached.has(id));
      r.fallback = r.ids.length > 1 ? "stack" : undefined;
      for (const id of noteIds) {
        insertNear(attached.get(id)!, [id]);
      }
      notes.push(`${noteIds.join("、")} 和目标并排太挤，挪到目标后面`);
    } else {
      rows.splice(bad, 1, ...r.ids.map((id) => ({ ids: [id] })));
      notes.push(
        `${r.ids.join("、")} 并排太挤（超过 ${MAX_LINES} 行或拆词），改成竖排`,
      );
    }
    layout = layoutPhone(items, planOf(), width);
  }

  // ---- 出现编号引用：给相关的图编号
  const ids = new Set(layout.items.map((i) => i.id));
  const refComps = new Set(
    b.arrows
      .filter((a) => ids.has(refId(a.id)))
      .map((a) => b.comp.get(a.from!)!),
  );
  const missing = numberComps((c) => refComps.has(c)).filter(
    (id) => !number.includes(id),
  );
  if (missing.length) {
    number = numberComps(
      (c) => refComps.has(c) || number.some((id) => b.comp.get(id) === c),
    );
    layout = layoutPhone(items, planOf(), width);
    notes.push(`出现编号引用，给相关的图编号：${missing.join("、")}`);
  } else if (number.length) {
    notes.push(`编号：${number.join("、")}`);
  }
  const strong = Object.keys(emphasis);
  if (strong.length) {
    notes.push(`强调：${strong.join("、")}`);
  }
  return { plan: planOf(), layout, notes };
};
