/**
 * 方案 J1「Jev 逐块定角色 → 按角色套规则」。
 *
 * 决策从哪来：一次请求问 Jev（J1-judge.ts），每块三题：角色（标题 / 概念 / 步骤 / 并列项 / 代码 / 输出 / 补充）、
 * 附着对象（同一节里的条目或「无」）、手机上的重要性（次要 / 正常 / 突出）。把握不够、和类型对不上、
 * 跨节附着的答案不认，退回规则；没有 Jev 或请求失败时整块板用规则，写进 notes。
 *
 * 按角色套的规则（只产出 PhonePlan，几何和连线交给 layoutPhone）：
 * - 标题、概念、代码：单独一行，按写入顺序；标题是分节的硬边界。
 * - 步骤（箭头图）：去掉回边按最长路径分层；一层 1 个单独一行（内核让一串单独的方框对齐中轴，箭头是直的），
 *   2–3 个放得下就等宽并排，更多就竖成一列（发散走左、汇入走右）。
 * - 并列项（不在图里）：写入顺序相邻的几个并排，一行最多 3 个、等宽。
 * - 补充、输出：附着到目标——目标是方框而且那一行还有空位，就放进同一行（输出不为便签折行）；
 *   否则单独一行放在目标紧下面；目标和下一行之间有箭头（插进去箭头就得绕道、挤窄代码）时放在目标紧上面。
 * - 重要性：按整板中位数归一化；明显高的方框字大 2 px，明显低的补充字小 1 px、颜色淡。
 * - 并排的格子先用内核试排一遍：哪格超过 3 行或把英文单词拆开，就把这一行最后一个挪到下一行。
 * - 出现编号引用时给相关的图编号（「回到 ②」才看得懂）。
 */
import { PAD } from "../../layout.js";
import { fontKeyOf, maxLineWidth } from "../../measure.js";
import { countBrokenWords } from "../check.js";
import { layoutPhone, phoneFontSize, refId } from "../kernel.js";
import { PHONE_MARGIN, PHONE_WIDTH } from "../types.js";

import { buildGraph, laneInsets } from "./J1-graph.js";
import { askJev, judge, ROLE_NAME } from "./J1-judge.js";

import type { PlacedItem } from "../../types.js";
import type { PhonePlan, PlanRow, Scheme } from "../types.js";
import type { Graph } from "./J1-graph.js";
import type { AskResult, JevRaw, Judgment, Role } from "./J1-judge.js";

/** 永远单独占一行的类型（并排会把字挤成很多行，代码还会被折断） */
const WIDE = new Set(["heading", "text", "list", "code"]);
const CELL_GAP = 12;
/** 并排时一格最多折成几行 */
const MAX_LINES = 3;
/** 并排时一格至少这么宽 */
const MIN_CELL = 96;
const SHAPE_SCALE: Record<string, number> = {
  rectangle: 1,
  ellipse: 1.45,
  diamond: 1.9,
};

type Emph = (id: string) => 0 | 1 | 2;
interface Row {
  ids: string[];
  /** equal：平级的几块，等宽；fill：目标 + 它的补充，小的给足、剩下的给大的 */
  kind: "equal" | "fill";
}

const textOf = (it: PlacedItem) =>
  it.type === "list" && it.items?.length ? it.items.join("\n") : it.text ?? "";

/** 手机字号下不折行要多宽（含内边距、形状放大） */
const naturalWidth = (it: PlacedItem, emphasis: 0 | 1 | 2) => {
  const fs = phoneFontSize(it, emphasis);
  const font = it.type === "code" ? "code" : fontKeyOf(it.style?.font);
  const tw = maxLineWidth(textOf(it).split("\n"), fs, font);
  const pad =
    it.type === "box" || it.type === "note" || it.type === "code"
      ? 2 * PAD
      : it.type === "list"
      ? 3 * fs
      : 0;
  const scale =
    it.type === "box" ? SHAPE_SCALE[it.shape ?? "rectangle"] ?? 1 : 1;
  return Math.ceil((tw + pad) * scale);
};

/** 注水法（借自方案 R）：小条目给足自然宽度（至少 MIN_CELL），剩下的平分给大条目 */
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

/** n 个平级的条目分成几行：一行最多 3 个，尽量均匀（4 个排 2+2，不排 3+1） */
const balanced = (ids: string[]): string[][] => {
  const rows = Math.ceil(ids.length / 3);
  const per = Math.ceil(ids.length / rows);
  const out: string[][] = [];
  for (let k = 0; k < ids.length; k += per) {
    out.push(ids.slice(k, k + per));
  }
  return out;
};

export interface J1Plan {
  plan: PhonePlan;
  notes: string[];
}

/** 按角色套规则得到规划（还没试排） */
export const planFromRoles = (
  g: Graph,
  J: Map<string, Judgment>,
  width = PHONE_WIDTH,
): { rows: Row[]; emphasis: Record<string, 0 | 1 | 2>; notes: string[] } => {
  const W = width - 2 * PHONE_MARGIN;
  const notes: string[] = [];
  const role = (id: string): Role => J.get(id)!.role;
  const emph: Emph = (id) => J.get(id)?.emphasis ?? 1;
  const attached = new Map<string, string>();
  for (const [id, j] of J) {
    if (j.attach) {
      attached.set(id, j.attach);
    }
  }

  // ---- 分块：图（连通块）、并列组、单个条目；按块里最早的写入顺序排
  const blocks: Array<{ seq: number; rows: Row[] }> = [];
  const free = g.nodes.filter((n) => !attached.has(n.id));
  const comps = new Map<string, PlacedItem[]>();
  for (const n of free) {
    const c = g.comp.get(n.id);
    if (c) {
      comps.set(c, [...(comps.get(c) ?? []), n]);
    }
  }
  for (const members of comps.values()) {
    const byLayer = new Map<number, PlacedItem[]>();
    for (const m of members) {
      const l = g.layer.get(m.id) ?? 0;
      byLayer.set(l, [...(byLayer.get(l) ?? []), m]);
    }
    const rows: Row[] = [];
    const desc: string[] = [];
    for (const l of [...byLayer.keys()].sort((a, b) => a - b)) {
      const ms = byLayer.get(l)!;
      if (ms.length <= 3) {
        const lr = [...ms].sort((a, b) => a.x - b.x || a.seq - b.seq);
        rows.push({ ids: lr.map((m) => m.id), kind: "equal" });
        desc.push(lr.map((m) => m.id).join("+"));
      } else {
        // 一层太多（星形发散）：竖成一列，按桌面上从上到下、从左到右
        const col = [...ms].sort(
          (a, b) => a.y - b.y || a.x - b.x || a.seq - b.seq,
        );
        col.forEach((m) => rows.push({ ids: [m.id], kind: "equal" }));
        desc.push(`[${col.map((m) => m.id).join("/")} 竖排]`);
      }
    }
    const back = g.arrows.filter(
      (a) => g.back.has(a.id) && members.some((m) => m.id === a.from),
    );
    notes.push(
      `箭头图按层：${desc.join(" → ")}${
        back.length ? `；回边 ${back.map((a) => a.id).join("、")}` : ""
      }`,
    );
    blocks.push({ seq: Math.min(...members.map((m) => m.seq)), rows });
  }
  let peers: PlacedItem[] = [];
  const flush = () => {
    if (!peers.length) {
      return;
    }
    blocks.push({
      seq: peers[0].seq,
      rows: balanced(peers.map((p) => p.id)).map((ids) => ({
        ids,
        kind: "equal",
      })),
    });
    if (peers.length > 1) {
      notes.push(`并列项并排：${peers.map((p) => p.id).join("、")}`);
    }
    peers = [];
  };
  for (const n of free) {
    if (g.comp.has(n.id)) {
      flush();
      continue;
    }
    if (role(n.id) === "peer" && !WIDE.has(n.type)) {
      peers.push(n);
      continue;
    }
    flush();
    blocks.push({ seq: n.seq, rows: [{ ids: [n.id], kind: "equal" }] });
  }
  flush();
  blocks.sort((a, b) => a.seq - b.seq);
  const rows: Row[] = blocks.flatMap((b) => b.rows);
  const rowIndex = (id: string) => rows.findIndex((r) => r.ids.includes(id));

  // ---- 附着：补充、输出放到目标旁边
  const order = [...attached.entries()].sort(
    (a, b) => g.byId.get(a[0])!.seq - g.byId.get(b[0])!.seq,
  );
  const how: string[] = [];
  const pending = new Map<string, string[]>();
  for (const [id, t] of order) {
    const ri = rowIndex(t);
    const n = g.byId.get(id)!;
    const tn = g.byId.get(t)!;
    const row = rows[ri];
    // 输出不为便签折行：放不下整行就不进同一行
    const keepsWhole =
      role(t) !== "output" ||
      naturalWidth(tn, emph(t)) + CELL_GAP + MIN_CELL <= W;
    if (
      ri >= 0 &&
      !WIDE.has(n.type) &&
      !WIDE.has(tn.type) &&
      row.ids.length < 3 &&
      keepsWhole
    ) {
      let at = row.ids.indexOf(t) + 1;
      while (at < row.ids.length && attached.get(row.ids[at]) === t) {
        at++;
      }
      rows[ri] = {
        ids: [...row.ids.slice(0, at), id, ...row.ids.slice(at)],
        kind: "fill",
      };
      how.push(`${id}→${t} 同一行`);
      continue;
    }
    pending.set(t, [...(pending.get(t) ?? []), id]);
  }
  const linked = (ra: number, rb: number) =>
    ra >= 0 &&
    rb < rows.length &&
    g.arrows.some(
      (a) =>
        (rows[ra].ids.includes(a.from!) && rows[rb].ids.includes(a.to!)) ||
        (rows[rb].ids.includes(a.from!) && rows[ra].ids.includes(a.to!)),
    );
  for (const [t, ids] of pending) {
    const ri = rowIndex(t);
    if (ri < 0) {
      continue;
    }
    // 几个补充：窄的并排，宽的各占一行
    const extra: Row[] = [];
    let cur: string[] = [];
    for (const id of ids) {
      if (WIDE.has(g.byId.get(id)!.type)) {
        if (cur.length) {
          extra.push(
            ...balanced(cur).map((r) => ({ ids: r, kind: "equal" as const })),
          );
          cur = [];
        }
        extra.push({ ids: [id], kind: "equal" });
      } else {
        cur.push(id);
      }
    }
    if (cur.length) {
      extra.push(
        ...balanced(cur).map((r) => ({ ids: r, kind: "equal" as const })),
      );
    }
    let pos = ri + 1;
    let where = "紧下面";
    if (linked(ri, ri + 1)) {
      if (!linked(ri - 1, ri)) {
        pos = ri;
        where = "紧上面（下面有箭头连着下一行，插进去箭头就得绕道）";
      } else if (!linked(ri + 1, ri + 2)) {
        pos = ri + 2;
        where = `${rows[ri + 1].ids.join("+")} 后面（上下都有箭头）`;
      }
    }
    rows.splice(pos, 0, ...extra);
    how.push(`${ids.join("、")}→${t} ${where}`);
  }
  if (how.length) {
    notes.push(`附着：${how.join("；")}`);
  }

  const emphasis: Record<string, 0 | 1 | 2> = {};
  for (const [id, j] of J) {
    if (j.emphasis !== 1) {
      emphasis[id] = j.emphasis;
    }
  }
  return { rows, emphasis, notes };
};

const toPlan = (
  g: Graph,
  rows: Row[],
  emphasis: Record<string, 0 | 1 | 2>,
  width: number,
): PhonePlan => {
  const W = width - 2 * PHONE_MARGIN;
  const emph: Emph = (id) => emphasis[id] ?? 1;
  // 并排的格子按这一行让出通道后剩下的宽度分（不然内核按比例缩，小条目会被挤到折行）
  const insets = laneInsets(
    rows.map((r) => r.ids),
    g,
  );
  const planRows: PlanRow[] = rows.map((r, i) =>
    r.ids.length > 1 && r.kind === "fill"
      ? {
          ids: r.ids,
          widths: fillWidths(
            r.ids.map((id) => g.byId.get(id)!),
            W - insets[i].left - insets[i].right,
            emph,
          ).map((v) => Math.round(v)),
        }
      : { ids: r.ids },
  );
  return { rows: planRows, emphasis };
};

/** 出现编号引用时，给引用两端所在的图里的方框按阅读顺序编号 */
const numberForRefs = (g: Graph, plan: PhonePlan, out: PlacedItem[]) => {
  const ids = new Set(out.map((o) => o.id));
  const comps = new Set(
    g.arrows
      .filter((a) => ids.has(refId(a.id)))
      .map((a) => g.comp.get(a.from!)),
  );
  return plan.rows
    .flatMap((r) => r.ids)
    .filter(
      (id) => comps.has(g.comp.get(id)) && g.byId.get(id)?.type === "box",
    );
};

/** 用内核试排：并排的格子超过 3 行、拆了单词或被内核挤到下一行，就把这一行最后一个挪下去 */
export const settle = (
  items: PlacedItem[],
  g: Graph,
  rows0: Row[],
  emphasis: Record<string, 0 | 1 | 2>,
  width: number,
) => {
  let rows = rows0.map((r) => ({ ...r, ids: [...r.ids] }));
  const notes: string[] = [];
  for (let pass = 0; pass <= g.nodes.length; pass++) {
    const plan = toPlan(g, rows, emphasis, width);
    const res = layoutPhone(items, plan, width);
    const byId = new Map(res.items.map((i) => [i.id, i]));
    const bad = rows.findIndex((r) => {
      if (r.ids.length < 2) {
        return false;
      }
      const ps = r.ids.map((id) => byId.get(id)!);
      const top = Math.max(...ps.map((p) => p.y));
      const bottom = Math.min(...ps.map((p) => p.y + p.h));
      return (
        top >= bottom ||
        ps.some(
          (p) => (p.lines?.length ?? 0) > MAX_LINES || countBrokenWords(p) > 0,
        )
      );
    });
    if (bad < 0) {
      return { plan, res, rows, notes };
    }
    const r = rows[bad];
    notes.push(
      `${r.ids.join("、")} 并排太挤（超过 ${MAX_LINES} 行或拆词），${
        r.ids[r.ids.length - 1]
      } 挪到下一行`,
    );
    rows = [
      ...rows.slice(0, bad),
      { ids: r.ids.slice(0, -1), kind: r.kind },
      { ids: r.ids.slice(-1), kind: r.kind },
      ...rows.slice(bad + 1),
    ];
  }
  const plan = toPlan(g, rows, emphasis, width);
  return { plan, res: layoutPhone(items, plan, width), rows, notes };
};

const fmt = (v?: number) => (v === undefined ? "-" : v.toFixed(2));

/** 每块的判断写成几行说明 */
const describe = (J: Map<string, Judgment>) => {
  const byRole = new Map<Role, string[]>();
  for (const [id, j] of J) {
    const tag = `${id}${j.attach ? `→${j.attach}` : ""}${
      j.roleFrom === "rule" ? "*" : ""
    }`;
    byRole.set(j.role, [...(byRole.get(j.role) ?? []), tag]);
  }
  const lines = [
    `角色（* 是规则定的）：${[...byRole]
      .map(([r, ids]) => `${ROLE_NAME[r]} ${ids.join("、")}`)
      .join("｜")}`,
  ];
  const fell = [...J].filter(([, j]) => j.why.length);
  if (fell.length) {
    lines.push(
      `不认模型的答案：${fell
        .map(([id, j]) => `${id}（${j.why.join("，")}）`)
        .join("；")}`,
    );
  }
  const scored = [...J].filter(([, j]) => j.weight !== null);
  if (scored.length) {
    lines.push(
      `重要性（0–2）：${scored
        .map(([id, j]) => `${id} ${fmt(j.weight!)}`)
        .join("、")}`,
    );
  }
  const up = [...J].filter(([, j]) => j.emphasis === 2).map(([id]) => id);
  const down = [...J].filter(([, j]) => j.emphasis === 0).map(([id]) => id);
  if (up.length || down.length) {
    lines.push(
      `强调：${up.length ? `突出 ${up.join("、")}` : ""}${
        up.length && down.length ? "；" : ""
      }${down.length ? `次要 ${down.join("、")}` : ""}`,
    );
  }
  return lines;
};

export const run: Scheme = async (items, ctx) => {
  const width = ctx.width ?? PHONE_WIDTH;
  const notes: string[] = [];
  let raw = new Map<string, JevRaw>();
  if (!ctx.jev) {
    notes.push("没有 Jev（没配密钥）：全部用规则判断");
  } else {
    const asked: AskResult = await askJev(ctx.jev, buildGraph(items));
    raw = asked.raw;
    if (asked.failed.length === asked.requests) {
      notes.push(`Jev 请求失败（${asked.failed[0].error}）：全部用规则判断`);
    } else {
      notes.push(
        `Jev：${asked.requests} 次请求（缓存 ${asked.cached}），输入 ${
          asked.tokens.input
        } / 输出 ${asked.tokens.output} token，${asked.ms} ms${
          asked.failed.length
            ? `；失败 ${asked.failed.length} 批（${asked.failed
                .flatMap((f) => f.ids)
                .join("、")} 用规则）：${asked.failed[0].error}`
            : ""
        }`,
      );
    }
  }
  const { judgments, graph } = judge(items, raw);
  notes.push(...describe(judgments));
  const {
    rows,
    emphasis,
    notes: planNotes,
  } = planFromRoles(graph, judgments, width);
  notes.push(...planNotes);
  const settled = settle(items, graph, rows, emphasis, width);
  notes.push(...settled.notes);
  let plan = settled.plan;
  let res = settled.res;
  const number = numberForRefs(graph, plan, res.items);
  if (number.length) {
    plan = { ...plan, number };
    res = layoutPhone(items, plan, width);
    notes.push(`出现编号引用，给相关的图编号：${number.join("、")}`);
  }
  return { items: res.items, plan, warnings: res.warnings, notes };
};
