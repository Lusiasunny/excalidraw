/**
 * 方案 R「规则拓扑（不用模型）」。
 *
 * 决策只来自规则，不调用模型；毫秒级、同样输入同样输出、离线可用：
 * 1. 箭头图：按写入顺序深度优先找回边（和检查器同一种判定），去掉回边后按最长路径分拓扑层级；
 *    强连通分量（环）写进说明。一张图按层级从上往下排：一层 1 个条目单独一行；2–3 个、放得下就
 *    并排一行（按桌面上从左到右，等宽）；更多（星形辐射）就竖着排成一列——发散的线走左侧通道、
 *    汇入的线走右侧通道，互不交叉。
 * 2. 标题分段 + 写入顺序：图、并列组、单个条目按各自最早的写入顺序排，标题自然把它们分成几节。
 * 3. 对齐行：桌面上同一行、大小相近、彼此没有箭头相连的几个方框判断为并列，手机上并排、等宽。
 * 4. 就近附着：便签（near）放进它解释的方框那一行；放不进（目标是代码、正文这类宽条目）就放在
 *    目标紧下面——但如果目标和下一行之间有一根短箭头（插进去箭头就得绕通道），上面那道缝空着就
 *    放在目标紧上面（borrowed S2#1），上下都有箭头才先排箭头那头、便签跟在后面。列表各项的开头词（「模型：…」的「模型」）都在同一节的某段正文里
 *    出现过，就判断它在展开那段话，跟在那段后面；标题是硬边界，不跨节挪。
 * 5. 宽度：并排的格子按内核会让出的通道宽度估算可用宽度，小条目给足不折行的宽度，剩下的给大条目。
 * 6. 强调：发散 / 汇入 4 条以上的中心方框字大一号。编号：只有出现编号引用时才给相关的图编号。
 * 只产出 PhonePlan，几何和连线交给 layoutPhone；内核的 warnings 原样交出。
 */
import { PAD } from "../../layout.js";
import {
  fontKeyOf,
  longestWordWidth,
  maxLineWidth,
  textWidth,
  wrapText,
} from "../../measure.js";
import { LABEL_FONT, layoutPhone, phoneFontSize, refId } from "../kernel.js";
import { PHONE_MARGIN, PHONE_WIDTH } from "../types.js";

import { buildGraph } from "./R-graph.js";

import type { PlacedItem } from "../../types.js";
import type { PhonePlan, PlanRow, Scheme } from "../types.js";
import type { Graph } from "./R-graph.js";

// 和内核保持一致的几个尺寸（内核没导出，只用来估算，不影响正确性）
const CELL_GAP = 12;
const LANE_MIN = 14;
const GUTTER_PAD = 6;
const LABEL_MAX_W = 120;

/** 永远单独占一行的类型（并排会把字挤成很多行，代码还会被折断） */
const WIDE = new Set(["heading", "text", "list", "code"]);
const SHAPE_SCALE: Record<string, number> = {
  rectangle: 1,
  ellipse: 1.45,
  diamond: 1.9,
};
/** 发散 / 汇入这么多条以上的方框当作中心，字大一号 */
const HUB_DEGREE = 4;
/** 并排时每个格子至少这么宽（再窄字就碎了） */
const MIN_CELL = 96;
/** 并排时一个条目最多折成几行还算好读 */
const MAX_LINES = 3;

type Emph = (id: string) => 0 | 1 | 2;

const fontOf = (it: PlacedItem) =>
  it.type === "code" ? ("code" as const) : fontKeyOf(it.style?.font);

const padOf = (it: PlacedItem) =>
  it.type === "box" || it.type === "note" || it.type === "code"
    ? 2 * PAD
    : it.type === "list"
    ? 3 * phoneFontSize(it)
    : 0;

const textOf = (it: PlacedItem) =>
  it.type === "list" && it.items?.length ? it.items.join("\n") : it.text ?? "";

/** 手机字号下不折行要多宽（含内边距、形状放大） */
export const naturalWidth = (it: PlacedItem, emphasis: 0 | 1 | 2 = 1) => {
  const fs = phoneFontSize(it, emphasis);
  const lines = textOf(it).split("\n");
  const tw = Math.max(0, ...lines.map((l) => textWidth(l, fs, fontOf(it))));
  const scale =
    it.type === "box" ? SHAPE_SCALE[it.shape ?? "rectangle"] ?? 1 : 1;
  return Math.ceil((tw + padOf(it)) * scale);
};

/** 放进宽 cell 的格子里好不好读：最长的词放得下、折行不超过 MAX_LINES */
const fitsCell = (it: PlacedItem, cell: number, emphasis: 0 | 1 | 2 = 1) => {
  if (cell < MIN_CELL) {
    return false;
  }
  const fs = phoneFontSize(it, emphasis);
  const word = longestWordWidth(textOf(it), fs, fontOf(it)) + padOf(it);
  return word <= cell && naturalWidth(it, emphasis) <= cell * MAX_LINES * 0.92;
};

/** 注水法：小条目给足自然宽度（至少 MIN_CELL），剩下的平分给大条目 */
const fillWidths = (its: PlacedItem[], avail: number, emph: Emph) => {
  const want = its.map((it) =>
    Math.max(MIN_CELL, naturalWidth(it, emph(it.id))),
  );
  const room = avail - CELL_GAP * (its.length - 1);
  if (want.reduce((s, v) => s + v, 0) <= room) {
    return want;
  }
  const sorted = [...want].sort((a, b) => a - b);
  let used = 0;
  let cap = room / its.length;
  for (let k = 0; k < sorted.length; k++) {
    cap = (room - used) / (sorted.length - k);
    if (sorted[k] >= cap) {
      break;
    }
    used += sorted[k];
  }
  return want.map((v) => Math.min(v, cap));
};

type RowKind = "equal" | "fill";

/** 几个条目能不能并排在一行（每个都好读） */
const fitsRow = (
  its: PlacedItem[],
  avail: number,
  emph: Emph,
  kind: RowKind = "fill",
) => {
  if (its.length === 1) {
    return true;
  }
  if (its.length > 3 || its.some((it) => WIDE.has(it.type))) {
    return false;
  }
  const room = avail - CELL_GAP * (its.length - 1);
  const ws = kind === "equal" ? its.map(() => 1) : fillWidths(its, avail, emph);
  const total = ws.reduce((s, v) => s + v, 0);
  return its.every((it, k) =>
    fitsCell(it, (ws[k] / total) * room, emph(it.id)),
  );
};

// ---------------------------------------------------------------- 附着

/** 列表各项的「开头词」：「模型：决定…」取「模型」；没有冒号就取前 4 个字 */
const listKeys = (it: PlacedItem) =>
  (it.items ?? textOf(it).split("\n"))
    .map((e) => e.trim())
    .filter(Boolean)
    .map((e) => {
      const m = /^(.{1,8}?)\s*[:：]/.exec(e);
      return (m ? m[1] : [...e].slice(0, 4).join("")).trim();
    })
    .filter(Boolean);

/**
 * 就近附着：便签 → 它解释的条目；列表 → 同一节里它展开的那段正文（标题是硬边界，不跨节挪）。
 * 返回 附着条目 → 目标
 */
const attachments = (g: Graph) => {
  const endpoint = new Set(g.arrows.flatMap((a) => [a.from!, a.to!]));
  // 第几节：按写入顺序数前面有几个标题
  const section = new Map<string, number>();
  let sec = 0;
  for (const n of g.nodes) {
    if (n.type === "heading") {
      sec++;
    }
    section.set(n.id, sec);
  }
  const target = new Map<string, string>();
  const why: string[] = [];
  for (const n of g.nodes) {
    if (endpoint.has(n.id)) {
      continue;
    }
    if (n.type === "note" && n.near && g.byId.has(n.near) && n.near !== n.id) {
      target.set(n.id, n.near);
      continue;
    }
    if (n.type === "list") {
      const keys = listKeys(n);
      if (keys.length < 2) {
        continue;
      }
      const para = g.nodes.find(
        (p) =>
          p.type === "text" &&
          section.get(p.id) === section.get(n.id) &&
          keys.every((k) => (p.text ?? "").includes(k)),
      );
      if (para) {
        target.set(n.id, para.id);
        why.push(
          `列表 ${n.id} 各项的开头词（${keys.join("、")}）都出现在 ${
            para.id
          } 里：跟在 ${para.id} 后面`,
        );
      }
    }
  }
  // 附着链（便签贴便签）一直追到不再附着的条目；成环的不附着
  const resolved = new Map<string, string>();
  for (const id of target.keys()) {
    const seen = new Set([id]);
    let cur = target.get(id)!;
    while (target.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      cur = target.get(cur)!;
    }
    if (!target.has(cur) || !seen.has(cur)) {
      resolved.set(id, cur);
    }
  }
  return { target: resolved, why };
};

// ---------------------------------------------------------------- 对齐行

const cy = (it: PlacedItem) => it.y + it.h / 2;

/** 桌面上同一行、大小相近：并列 */
const aligned = (a: PlacedItem, b: PlacedItem) =>
  Math.abs(cy(a) - cy(b)) <= Math.min(a.h, b.h) / 2 &&
  Math.max(a.h, b.h) / Math.max(1, Math.min(a.h, b.h)) <= 1.6 &&
  Math.max(a.w, b.w) / Math.max(1, Math.min(a.w, b.w)) <= 2.2;

// ---------------------------------------------------------------- 通道宽度（估算）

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

/**
 * 按内核的走线规则估算每一行两侧会被通道占掉多宽：隔行、往回指的箭头走两侧通道
 * （往回指、汇入一点的走右侧，其余走左侧），同起点 / 同终点的不带标签的线共用一条。
 */
export const estimateInsets = (rows: string[][], g: Graph) => {
  const rowOf = new Map<string, number>();
  const cellOf = new Map<string, number>();
  rows.forEach((r, i) =>
    r.forEach((id, k) => {
      rowOf.set(id, i);
      cellOf.set(id, k);
    }),
  );
  type Side = "left" | "right";
  const can = (id: string, side: Side) =>
    side === "left"
      ? cellOf.get(id) === 0
      : cellOf.get(id) === rows[rowOf.get(id)!].length - 1;
  const arrows = g.arrows.filter(
    (a) => a.from !== a.to && rowOf.has(a.from!) && rowOf.has(a.to!),
  );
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

// ---------------------------------------------------------------- 规划

export interface RPlan {
  plan: PhonePlan;
  notes: string[];
}

interface Row {
  ids: string[];
  kind: RowKind;
}

export const planR = (items: PlacedItem[], width = PHONE_WIDTH): RPlan => {
  const W = width - 2 * PHONE_MARGIN;
  const g = buildGraph(items);
  const byId = g.byId;
  const notes: string[] = [];
  const { target: attachedTo, why } = attachments(g);
  notes.push(...why);

  // ---- 强调：中心方框（发散 / 汇入 HUB_DEGREE 条以上）
  const emphasis: Record<string, 0 | 1 | 2> = {};
  for (const n of g.nodes) {
    const outs = g.arrows.filter((a) => a.from === n.id).length;
    const ins = g.arrows.filter((a) => a.to === n.id).length;
    if (n.type === "box" && Math.max(outs, ins) >= HUB_DEGREE) {
      emphasis[n.id] = 2;
    }
  }
  const emph: Emph = (id) => emphasis[id] ?? 1;
  const its = (ids: string[]) => ids.map((id) => byId.get(id)!);

  // ---- 分块：图（连通块）、并列组（对齐行）、单个条目；按块里最早的写入顺序排
  const blocks: Array<{ seq: number; rows: Row[] }> = [];
  const free = g.nodes.filter((n) => !attachedTo.has(n.id));

  const comps = new Map<string, PlacedItem[]>();
  for (const n of free) {
    const c = g.comp.get(n.id);
    if (c) {
      comps.set(c, [...(comps.get(c) ?? []), n]);
    }
  }
  for (const [c, members] of comps) {
    const byLayer = new Map<number, PlacedItem[]>();
    for (const m of members) {
      const l = g.layer.get(m.id) ?? 0;
      byLayer.set(l, [...(byLayer.get(l) ?? []), m]);
    }
    const rows: Row[] = [];
    const desc: string[] = [];
    for (const l of [...byLayer.keys()].sort((a, b) => a - b)) {
      const ms = byLayer.get(l)!;
      const lr = [...ms].sort((a, b) => a.x - b.x || a.seq - b.seq);
      if (
        ms.length === 1 ||
        (ms.length <= 3 && fitsRow(lr, W, emph, "equal"))
      ) {
        rows.push({ ids: lr.map((m) => m.id), kind: "equal" });
        desc.push(lr.map((m) => m.id).join("+"));
      } else {
        // 一层太多（星形辐射）或并排放不下：竖着排成一列，按桌面上从上到下
        const col = [...ms].sort(
          (a, b) => a.y - b.y || a.x - b.x || a.seq - b.seq,
        );
        col.forEach((m) => rows.push({ ids: [m.id], kind: "equal" }));
        desc.push(`[${col.map((m) => m.id).join("/")} 竖排]`);
      }
    }
    blocks.push({ seq: Math.min(...members.map((m) => m.seq)), rows });
    const back = g.arrows.filter(
      (a) => g.back.has(a.id) && g.comp.get(a.from!) === c,
    );
    const cyc = new Map<number, string[]>();
    for (const m of members) {
      const k = g.scc.get(m.id)!;
      cyc.set(k, [...(cyc.get(k) ?? []), m.id]);
    }
    const loops = [...cyc.values()].filter((v) => v.length > 1);
    const loopText = loops.length
      ? `；环 ${loops.map((v) => v.join("/")).join("，")}`
      : "";
    const backText = back.length
      ? `；回边 ${back.map((a) => a.id).join("、")}`
      : "";
    notes.push(`图 ${c} 按拓扑层级：${desc.join(" → ")}${loopText}${backText}`);
  }

  // 不在图里的条目：并列组 / 单个
  let group: PlacedItem[] = [];
  const flush = () => {
    if (!group.length) {
      return;
    }
    const rows: Row[] = [];
    let cur: PlacedItem[] = [];
    for (const it of group) {
      if (cur.length && fitsRow([...cur, it], W, emph, "equal")) {
        cur.push(it);
      } else {
        if (cur.length) {
          rows.push({ ids: cur.map((c) => c.id), kind: "equal" });
        }
        cur = [it];
      }
    }
    rows.push({ ids: cur.map((c) => c.id), kind: "equal" });
    if (group.length > 1) {
      notes.push(
        `并列：${group
          .map((it) => it.id)
          .join("、")}（桌面上同一行、大小相近、没有箭头相连）`,
      );
    }
    blocks.push({ seq: group[0].seq, rows });
    group = [];
  };
  for (const n of free) {
    if (g.comp.has(n.id)) {
      flush();
      continue;
    }
    if (n.type === "box" && group.length && group.every((m) => aligned(m, n))) {
      group.push(n);
      continue;
    }
    flush();
    if (n.type === "box") {
      group = [n];
    } else {
      blocks.push({ seq: n.seq, rows: [{ ids: [n.id], kind: "equal" }] });
    }
  }
  flush();
  blocks.sort((a, b) => a.seq - b.seq);
  const rows: Row[] = blocks.flatMap((b) => b.rows);
  const rowIndex = (id: string) => rows.findIndex((r) => r.ids.includes(id));

  // ---- 附着：便签进目标那一行（目标是方框、放得下）
  const pending = new Map<string, string[]>(); // 目标 → 放在它下面的附着条目
  const attachOrder = [...attachedTo.entries()].sort(
    (a, b) => byId.get(a[0])!.seq - byId.get(b[0])!.seq,
  );
  for (const [id, t] of attachOrder) {
    const ri = rowIndex(t);
    if (ri < 0) {
      continue;
    }
    const row = rows[ri];
    if (
      byId.get(id)!.type === "note" &&
      !WIDE.has(byId.get(t)!.type) &&
      row.ids.length < 3
    ) {
      let at = row.ids.indexOf(t) + 1;
      while (at < row.ids.length && attachedTo.get(row.ids[at]) === t) {
        at++;
      }
      const next = [...row.ids.slice(0, at), id, ...row.ids.slice(at)];
      if (fitsRow(its(next), W, emph, "fill")) {
        rows[ri] = { ids: next, kind: "fill" };
        continue;
      }
    }
    pending.set(t, [...(pending.get(t) ?? []), id]);
  }
  // ---- 放不进同一行的：放在目标紧下面。例外：目标和下一行之间有短箭头，插进去箭头就得绕
  //      通道，通道又会把代码挤到折行（代码的换行有意义，不能折）。上面那道缝空着就放目标紧上面，
  //      上下都有箭头时才先排箭头那头，便签跟在后面
  const downAfter = (ri: number) =>
    ri + 1 < rows.length &&
    g.arrows.some(
      (a) => rows[ri].ids.includes(a.from!) && rows[ri + 1].ids.includes(a.to!),
    );
  const wrapsCode = (cand: Row[]) => {
    const ins = estimateInsets(
      cand.map((r) => r.ids),
      g,
    );
    return cand.some(
      (r, i) =>
        r.ids.length === 1 &&
        byId.get(r.ids[0])!.type === "code" &&
        naturalWidth(byId.get(r.ids[0])!) > W - ins[i].left - ins[i].right,
    );
  };
  const placedHow: string[] = [];
  for (const [t, ids] of pending) {
    let ri = rowIndex(t);
    let how = "紧下面";
    const trial = [
      ...rows.slice(0, ri + 1),
      { ids, kind: "fill" as const },
      ...rows.slice(ri + 1),
    ];
    if (downAfter(ri) && ri > 0 && !downAfter(ri - 1)) {
      // borrowed S2#1（照 S3#2 的通用写法）：下面那道缝有短箭头、上面那道没有，
      // 就放在目标紧上面——箭头不用绕通道，便签也贴着目标
      how = "紧上面（下面那道缝有短箭头）";
      ri -= 1;
    } else if (downAfter(ri) && !downAfter(ri + 1) && wrapsCode(trial)) {
      how = `${rows[ri + 1].ids.join(
        "+",
      )} 后面（插在中间会让箭头绕通道、把代码挤到折行）`;
      ri += 1;
    }
    const extra: Row[] = [];
    let cur: string[] = [];
    for (const id of ids) {
      const next = [...cur, id];
      if (cur.length && fitsRow(its(next), W, emph, "fill")) {
        cur = next;
      } else {
        if (cur.length) {
          extra.push({ ids: cur, kind: "fill" });
        }
        cur = [id];
      }
    }
    extra.push({ ids: cur, kind: "fill" });
    rows.splice(ri + 1, 0, ...extra);
    placedHow.push(`${ids.join("、")}→${t}：${how}`);
  }
  const inRow = attachOrder
    .filter(([id, t]) => rows[rowIndex(id)].ids.includes(t))
    .map(([id, t]) => `${id}→${t}：同一行`);
  if (inRow.length || placedHow.length) {
    notes.push(`就近附着：${[...inRow, ...placedHow].join("，")}`);
  }

  // ---- 宽度：按估算的通道宽度定每行可用宽度；并排挤不下的把最后一个挪到下一行
  for (let pass = 0; pass < rows.length; pass++) {
    const insets = estimateInsets(
      rows.map((r) => r.ids),
      g,
    );
    const bad = rows.findIndex(
      (r, i) =>
        r.ids.length > 1 &&
        !fitsRow(
          its(r.ids),
          W - insets[i].left - insets[i].right,
          emph,
          r.kind,
        ),
    );
    if (bad < 0) {
      break;
    }
    const r = rows[bad];
    rows.splice(
      bad,
      1,
      { ids: r.ids.slice(0, -1), kind: r.kind },
      { ids: r.ids.slice(-1), kind: r.kind },
    );
    notes.push(
      `${r.ids.join("、")} 让出通道后挤不下，${r.ids.slice(-1)} 挪到下一行`,
    );
  }
  const insets = estimateInsets(
    rows.map((r) => r.ids),
    g,
  );
  const planRows: PlanRow[] = rows.map((r, i) =>
    r.ids.length > 1 && r.kind === "fill"
      ? {
          ids: r.ids,
          widths: fillWidths(
            its(r.ids),
            W - insets[i].left - insets[i].right,
            emph,
          ).map((v) => Math.round(v)),
        }
      : { ids: r.ids },
  );
  const hubs = Object.keys(emphasis);
  if (hubs.length) {
    notes.push(`中心方框字大一号：${hubs.join("、")}`);
  }
  return { plan: { rows: planRows, emphasis }, notes };
};

/** 出现编号引用时，给引用两端所在的图里的方框按阅读顺序编号（「回到 ②」才看得懂） */
const numberForRefs = (
  items: PlacedItem[],
  plan: PhonePlan,
  out: PlacedItem[],
) => {
  const g = buildGraph(items);
  const outIds = new Set(out.map((o) => o.id));
  const comps = new Set(
    g.arrows
      .filter((a) => outIds.has(refId(a.id)))
      .map((a) => g.comp.get(a.from!)),
  );
  return plan.rows
    .flatMap((r) => r.ids)
    .filter(
      (id) => comps.has(g.comp.get(id)) && g.byId.get(id)?.type === "box",
    );
};

export const run: Scheme = async (items, ctx) => {
  const width = ctx.width ?? PHONE_WIDTH;
  const { plan, notes } = planR(items, width);
  let res = layoutPhone(items, plan, width);
  let finalPlan = plan;
  const number = numberForRefs(items, plan, res.items);
  if (number.length) {
    finalPlan = { ...plan, number };
    res = layoutPhone(items, finalPlan, width);
    notes.push(`出现编号引用，给相关的图编号：${number.join("、")}`);
  }
  return { items: res.items, plan: finalPlan, warnings: res.warnings, notes };
};
