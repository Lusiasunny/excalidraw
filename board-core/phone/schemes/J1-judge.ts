/**
 * 方案 J1 的「理解」：每块定角色、附着对象、手机上的重要性。
 *
 * - 问 Jev：整板条目（id、类型、文字、桌面位置、箭头）当 state，每块三题——角色（choice）、
 *   附着对象（choice：同一节里的其他条目或 none）、重要性（score：次要 / 正常 / 突出）。
 *   一次请求问完；块太多就分批（每批都带整板 state），几批并发。
 * - 规则：没有 Jev、请求失败、答案把握不够或和条目类型对不上时用。规则只看类型、箭头和桌面对齐。
 * - 合并：角色把握 < 0.5、附着把握 < 0.6 的退回规则；重要性按整板的中位数归一化后再定强调。
 */
import { buildGraph } from "./J1-graph.js";

import type { PlacedItem } from "../../types.js";
import type { JevAnswer, JevAsk, JevQuestion } from "../types.js";
import type { Graph } from "./J1-graph.js";

export const ROLES = {
  title: "标题：给整块板或一节起名字",
  concept: "概念：解释性的正文段落",
  step: "步骤：流程里的一步，有先后",
  peer: "并列项：和别的几块平级、可以并排对比",
  code: "代码",
  output: "输出：运行或调用的结果",
  aside: "补充：便签、批注、补充列表这类附在别处的说明",
} as const;
export type Role = keyof typeof ROLES;
export const ROLE_NAME: Record<Role, string> = {
  title: "标题",
  concept: "概念",
  step: "步骤",
  peer: "并列项",
  code: "代码",
  output: "输出",
  aside: "补充",
};

/** 每种条目类型能取哪些角色（模型答了别的就当没把握，退回规则） */
const ROLE_OK: Record<string, Role[]> = {
  heading: ["title"],
  text: ["concept", "title", "aside", "output"],
  list: ["aside", "concept", "peer"],
  note: ["aside", "concept"],
  box: ["step", "peer", "output", "concept", "title", "aside"],
  code: ["code", "output"],
};

/** 把握门槛 */
export const ROLE_CONF = 0.5;
export const ATTACH_CONF = 0.6;
export const WEIGHT_CONF = 0.2;
/** 突出：分数至少这么高、比整板中位数高这么多 */
export const UP_MIN = 1.4;
export const UP_REL = 0.45;
/** 次要：分数至多这么高、比整板中位数低这么多 */
export const DOWN_MAX = 0.5;
export const DOWN_REL = 0.4;
/** 一次请求最多问几块（每块 3 题） */
export const BATCH = 16;

export interface Judgment {
  role: Role;
  /** 角色从哪来；rule 时 why 说明为什么退回 */
  roleFrom: "jev" | "rule";
  roleConf?: number;
  /** 附着对象（条目 id），null 表示独立成块 */
  attach: string | null;
  attachFrom: "jev" | "rule";
  attachConf?: number;
  /** 重要性的原始分（0 次要 … 2 突出），没有或把握不够时为 null */
  weight: number | null;
  emphasis: 0 | 1 | 2;
  why: string[];
}

export interface JevRaw {
  role?: JevAnswer;
  attach?: JevAnswer;
  weight?: JevAnswer;
}

const textOf = (it: PlacedItem) =>
  it.type === "list" && it.items?.length
    ? it.items.join("\n")
    : (it.text ?? "").trim();

const brief = (it: PlacedItem, n: number) => {
  const t = textOf(it).replace(/\s+/g, " ");
  return [...t].length > n ? `${[...t].slice(0, n - 1).join("")}…` : t;
};

const cy = (it: PlacedItem) => it.y + it.h / 2;

/** 桌面上同一行、大小相近：并列（借自方案 R 的对齐行规则） */
const aligned = (a: PlacedItem, b: PlacedItem) =>
  Math.abs(cy(a) - cy(b)) <= Math.min(a.h, b.h) / 2 &&
  Math.max(a.h, b.h) / Math.max(1, Math.min(a.h, b.h)) <= 1.6 &&
  Math.max(a.w, b.w) / Math.max(1, Math.min(a.w, b.w)) <= 2.2;

// ---------------------------------------------------------------- 规则

/** 不用模型时每块的角色：只看类型、箭头和桌面对齐 */
export const ruleRole = (g: Graph, id: string): Role => {
  const n = g.byId.get(id)!;
  switch (n.type) {
    case "heading":
      return "title";
    case "code":
      return "code";
    case "note":
      return "aside";
    case "box": {
      if (g.comp.has(id)) {
        const ins = g.arrows.filter((a) => a.to === id);
        const outs = g.arrows.filter((a) => a.from === id);
        return !outs.length &&
          ins.length &&
          ins.every((a) => g.byId.get(a.from!)!.type === "code")
          ? "output"
          : "step";
      }
      // 不在图里的方框：和写入顺序相邻、同一节、桌面上对齐的方框并列
      const free = g.nodes.filter((m) => m.type === "box" && !g.comp.has(m.id));
      const k = free.indexOf(n);
      const mate = [free[k - 1], free[k + 1]].some(
        (m) =>
          m &&
          g.section.get(m.id) === g.section.get(id) &&
          Math.abs(m.seq - n.seq) <= 2 &&
          aligned(m, n),
      );
      return mate ? "peer" : "concept";
    }
    default:
      return "concept";
  }
};

/** 不用模型时的附着：便签跟着 near */
export const ruleAttach = (g: Graph, id: string): string | null => {
  const n = g.byId.get(id)!;
  return n.type === "note" && n.near && g.byId.has(n.near) && n.near !== id
    ? n.near
    : null;
};

/** 不用模型时的强调：发散 / 汇入 4 条以上的方框是中心，字大一号 */
const ruleEmphasis = (g: Graph, id: string): 0 | 1 | 2 => {
  const n = g.byId.get(id)!;
  const outs = g.arrows.filter((a) => a.from === id).length;
  const ins = g.arrows.filter((a) => a.to === id).length;
  return n.type === "box" && Math.max(outs, ins) >= 4 ? 2 : 1;
};

// ---------------------------------------------------------------- 问 Jev

/** 整板条目和箭头（Jev 的 state）。服务端写入时补 near 也用它（api/_lib/attach-notes.ts） */
export const stateOf = (g: Graph) => ({
  task: "把这块白板排到 375 px 宽的手机竖屏上。下面是白板上的全部条目：seq 是写入顺序，x/y/w/h 是桌面版排好的位置（px），arrows 是箭头。",
  items: g.nodes.map((n) => ({
    id: n.id,
    type: n.type,
    text: textOf(n),
    ...(n.near ? { near: n.near } : {}),
    seq: n.seq,
    x: Math.round(n.x),
    y: Math.round(n.y),
    w: Math.round(n.w),
    h: Math.round(n.h),
  })),
  arrows: g.arrows.map((a) => ({
    id: a.id,
    from: a.from,
    to: a.to,
    ...(a.label ? { label: a.label } : {}),
  })),
});

export const questionsFor = (g: Graph, ids: string[]) => {
  const qs: Record<string, JevQuestion> = {};
  for (const id of ids) {
    const n = g.byId.get(id)!;
    const name = `条目 ${id}（「${brief(n, 30)}」）`;
    qs[`role_${id}`] = {
      type: "choice",
      instructions: `${name}在这块白板里是什么角色？`,
      criteria: { ...ROLES },
    };
    // 附着对象只在同一节里选：标题是硬边界
    const mates = g.nodes.filter(
      (m) => m.id !== id && g.section.get(m.id) === g.section.get(id),
    );
    qs[`attach_${id}`] = {
      type: "choice",
      instructions: `${name}是不是挂在另一个条目旁边、专门给那一个条目做注解的（便签、批注、对某一项的补充说明）？是就选被注解的那个条目。标题、正文段落、流程里的一步、和别的块平级的一项，都选 none。`,
      criteria: Object.fromEntries([
        ["none", "无：它自己独立成块"],
        ...mates.map((m) => [m.id, `条目 ${m.id}（「${brief(m, 16)}」）`]),
      ]),
    };
    qs[`weight_${id}`] = {
      type: "score",
      instructions: `在 375 px 宽的手机上读这块白板时，${name}应该多显眼？`,
      criteria: [
        "次要：可以小一点、淡一点",
        "正常",
        "突出：核心内容，要一眼看到",
      ],
    };
  }
  return qs;
};

export interface AskResult {
  raw: Map<string, JevRaw>;
  requests: number;
  /** 失败的批次：这些块全部退回规则 */
  failed: Array<{ ids: string[]; error: string }>;
  tokens: { input: number; output: number };
  ms: number;
  cached: number;
}

/** 分批并发地问；某一批失败只影响那一批 */
export const askJev = async (jev: JevAsk, g: Graph): Promise<AskResult> => {
  const ids = g.nodes.map((n) => n.id);
  const batches: string[][] = [];
  for (let k = 0; k < ids.length; k += BATCH) {
    batches.push(ids.slice(k, k + BATCH));
  }
  const state = stateOf(g);
  const res: AskResult = {
    raw: new Map(),
    requests: batches.length,
    failed: [],
    tokens: { input: 0, output: 0 },
    ms: 0,
    cached: 0,
  };
  const t0 = Date.now();
  await Promise.all(
    batches.map(async (batch) => {
      try {
        const { answers, stats } = await jev(state, questionsFor(g, batch));
        res.tokens.input += stats.inputTokens ?? 0;
        res.tokens.output += stats.outputTokens ?? 0;
        res.cached += stats.cached ? 1 : 0;
        for (const id of batch) {
          res.raw.set(id, {
            role: answers[`role_${id}`],
            attach: answers[`attach_${id}`],
            weight: answers[`weight_${id}`],
          });
        }
      } catch (e) {
        res.failed.push({
          ids: batch,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }),
  );
  res.ms = Date.now() - t0;
  return res;
};

// ---------------------------------------------------------------- 合并

const median = (vs: number[]) => {
  const s = [...vs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * 把模型的答案和规则合成每块的判断。raw 为空（没有模型或请求失败）时全部用规则。
 * 角色、附着都要过规则的关：类型对不上、跨节、附着到自己、箭头两端的条目被附着走，都不认。
 */
export const judge = (
  items: PlacedItem[],
  raw: Map<string, JevRaw>,
): { judgments: Map<string, Judgment>; graph: Graph } => {
  const g = buildGraph(items);
  const out = new Map<string, Judgment>();
  for (const n of g.nodes) {
    const why: string[] = [];
    const r = raw.get(n.id);
    // 角色
    let role = ruleRole(g, n.id);
    let roleFrom: Judgment["roleFrom"] = "rule";
    const rc = r?.role?.choice as Role | undefined;
    const rconf = r?.role?.confidence ?? 0;
    if (r?.role) {
      if (!rc || !(rc in ROLES)) {
        why.push(`角色答案无效`);
      } else if (!(ROLE_OK[n.type] ?? []).includes(rc)) {
        why.push(`模型说是${ROLE_NAME[rc]}，和类型 ${n.type} 不符`);
      } else if (rconf < ROLE_CONF) {
        why.push(`角色把握 ${rconf.toFixed(2)} < ${ROLE_CONF}`);
      } else {
        role = rc;
        roleFrom = "jev";
      }
    }
    // 附着
    let attach = ruleAttach(g, n.id);
    let attachFrom: Judgment["attachFrom"] = "rule";
    const ac = r?.attach?.choice;
    const aconf = r?.attach?.confidence ?? 0;
    if (r?.attach && ac) {
      if (aconf < ATTACH_CONF) {
        why.push(`附着把握 ${aconf.toFixed(2)} < ${ATTACH_CONF}`);
      } else if (ac === "none") {
        attach = null;
        attachFrom = "jev";
      } else if (
        !g.byId.has(ac) ||
        ac === n.id ||
        g.section.get(ac) !== g.section.get(n.id)
      ) {
        why.push(`附着到 ${ac} 不成立（不存在或跨节）`);
      } else {
        attach = ac;
        attachFrom = "jev";
      }
    }
    // 只有补充、输出会被挪到别人旁边；箭头两端的条目由图决定位置
    if (attach && (!["aside", "output"].includes(role) || g.comp.has(n.id))) {
      if (attachFrom === "jev") {
        why.push(
          `附着到 ${attach} 不用：${ROLE_NAME[role]}${
            g.comp.has(n.id) ? "在箭头图里" : "不挪位置"
          }`,
        );
      }
      attach = null;
    }
    const w = r?.weight;
    const weight =
      w && typeof w.score === "number" && (w.confidence ?? 0) >= WEIGHT_CONF
        ? Math.max(0, Math.min(2, w.score))
        : null;
    out.set(n.id, {
      role,
      roleFrom,
      roleConf: r?.role ? rconf : undefined,
      attach,
      attachFrom,
      attachConf: r?.attach ? aconf : undefined,
      weight,
      emphasis: 1,
      why,
    });
  }

  // 附着链（补充贴补充）追到底；成环的不附着
  for (const [id, j] of out) {
    const seen = new Set([id]);
    let cur = j.attach;
    while (cur && out.get(cur)?.attach && !seen.has(cur)) {
      seen.add(cur);
      cur = out.get(cur)!.attach;
    }
    if (cur && seen.has(cur)) {
      j.why.push(`附着成环，不附着`);
      j.attach = null;
    } else {
      j.attach = cur;
    }
  }

  // 强调：重要性按整板中位数归一化。突出只给方框（标题本来就大，代码放大会折行），次要只给补充。
  // 同样的请求重复问，分数会差 ±0.1，门槛放在实测分数的空档里，免得强调来回翻
  const scored = [...out.values()].filter((j) => j.weight !== null);
  if (scored.length >= 3) {
    const mid = median(scored.map((j) => j.weight!));
    for (const [id, j] of out) {
      if (j.weight === null) {
        continue;
      }
      const rel = j.weight - mid;
      const type = g.byId.get(id)!.type;
      if (
        type === "box" &&
        j.role !== "aside" &&
        j.weight >= UP_MIN &&
        rel >= UP_REL
      ) {
        j.emphasis = 2;
      } else if (
        j.role === "aside" &&
        j.weight <= DOWN_MAX &&
        rel <= -DOWN_REL
      ) {
        j.emphasis = 0;
      }
    }
  } else {
    for (const [id, j] of out) {
      j.emphasis = ruleEmphasis(g, id);
    }
  }
  return { judgments: out, graph: g };
};
