/**
 * 方案 J2「Jev 看整板 → 选模板」。
 *
 * 决策从哪来：把整块板压成一份摘要（条目按写入顺序、箭头、算好的结构特征），一次请求问 Jev：
 * - kind（choice）：整板是哪一型——流程含循环 / 对比 / 层级树 / 时间线 / 文档清单 / 混合；
 * - center（choice，只在有 2 个以上发散或汇入 ≥3 条的方框时才问）：哪个是中心，层级树把它放大。
 * 两题放在同一个请求里，所以每块板只调一次模型。
 *
 * 选好模板后（模板见 J2-templates.ts）：
 * - 把握不够（选中那一型的概率 < 0.6）→ 通用排法（mixed）；
 * - 结构对不上（例如选了「流程含循环」但板上没有指回前面的箭头）→ 换 Jev 的第二选择
 *   （概率 ≥ 0.2 且结构对得上），没有就通用排法。这一步把「判错一次整板都错」挡掉一部分。
 * - 没有 ctx.jev、请求失败、答案不认识 → 通用排法，原因写进 notes。
 * 只产出 PhonePlan，几何和连线交给 layoutPhone；内核的 warnings 原样交出。
 */
import { PHONE_WIDTH } from "../types.js";

import { boardSummary, features, readBoard } from "./J2-board.js";
import { KINDS, KIND_NAME, planTemplate } from "./J2-templates.js";

import type { PlacedItem } from "../../types.js";
import type { JevAnswer, JevQuestion, Scheme } from "../types.js";
import type { Board, Features } from "./J2-board.js";
import type { Kind } from "./J2-templates.js";

/** 选中那一型的概率低于这个就不套模板 */
export const CONF_MIN = 0.6;
/** 第一选择结构对不上时，第二选择至少要有这么大的概率 */
export const SECOND_MIN = 0.2;

export const KIND_QUESTION: JevQuestion = {
  type: "choice",
  instructions:
    "这是一块白板的内容（条目按写入顺序，箭头写成 起点→终点）。要把它排到手机竖屏上，先判断整块板主要是哪一种结构。",
  criteria: {
    loop: "流程含循环：方框是一步步的流程，用箭头串起来，并且有箭头指回前面的步骤（重试、循环、请求和返回）",
    compare: "对比：主体是几个并列的方框，在比较不同做法或选项，彼此没有箭头",
    tree: "层级树：一个中心或根分出很多分支（头脑风暴、思维导图、分类、组织结构）",
    timeline: "时间线：按时间或步骤先后一条线排下去，没有分叉也不回头",
    doc: "文档清单：以文字、列表、代码、便签为主，箭头很少（代码讲解、笔记、清单）",
    mixed: "混合：几种结构分量差不多，套不进上面任何一种",
  },
};

/** 结构上说得通吗：每一型要有的最起码的证据（混合型总是说得通） */
export const fitsKind = (k: Kind, f: Features): string | null => {
  const content = f.texts + f.lists + f.codes + f.notes;
  switch (k) {
    case "loop":
      return f.backEdges >= 1 ? null : "没有指回前面的箭头";
    case "compare":
      return f.parallel.length || f.forks ? null : "没有并列的方框，也没有分叉";
    case "tree":
      return f.maxOut >= 3 || f.forks >= 2
        ? null
        : "没有发出 3 条以上箭头的方框，分叉也不到 2 处";
    case "timeline":
      return f.longestChain >= 3 && f.backEdges === 0 && f.forks === 0
        ? null
        : "不是一条 3 步以上、不分叉不回头的链";
    case "doc":
      return content >= f.boxes ? null : "方框比文字、列表、代码、便签还多";
    default:
      return null;
  }
};

/** 中心候选：发散或汇入 ≥3 条的方框 */
const centerCandidates = (b: Board) =>
  b.nodes.filter(
    (n) =>
      n.type === "box" &&
      Math.max(b.outs(n.id).length, b.ins(n.id).length) >= 3,
  );

const probsOf = (a: JevAnswer): Partial<Record<Kind, number>> => {
  const p = a.probabilities;
  const out: Partial<Record<Kind, number>> = {};
  if (p && typeof p === "object" && !Array.isArray(p)) {
    for (const k of KINDS) {
      const v = (p as Record<string, unknown>)[k];
      if (typeof v === "number" && Number.isFinite(v)) {
        out[k] = v;
      }
    }
  }
  if (a.choice && out[a.choice as Kind] === undefined) {
    out[a.choice as Kind] = a.confidence ?? 0;
  }
  return out;
};

const pct = (v: number | undefined) => `${Math.round((v ?? 0) * 100)}%`;

export interface Decision {
  kind: Kind;
  center?: string;
  notes: string[];
}

/** 由 Jev 的答案定模板（单测可以直接喂答案） */
export const decide = (
  f: Features,
  answers: Record<string, JevAnswer> | null,
  why?: string,
): Decision => {
  const notes: string[] = [];
  if (!answers) {
    notes.push(`没用模型（${why ?? "没有 Jev"}）：退回通用排法`);
    return { kind: "mixed", notes };
  }
  const a = answers.kind;
  const choice = a?.choice as Kind | undefined;
  if (!choice || !KINDS.includes(choice)) {
    notes.push(`Jev 的答案认不出（${String(a?.choice)}）：退回通用排法`);
    return { kind: "mixed", notes };
  }
  const probs = probsOf(a);
  const ranked = KINDS.filter((k) => probs[k] !== undefined).sort(
    (p, q) => probs[q]! - probs[p]! || KINDS.indexOf(p) - KINDS.indexOf(q),
  );
  notes.push(
    `Jev 判整板：${ranked
      .filter((k) => (probs[k] ?? 0) >= 0.01)
      .map((k) => `${k} ${pct(probs[k])}`)
      .join("、")}`,
  );
  const conf = probs[choice] ?? a.confidence ?? 0;
  let kind: Kind = choice;
  if (conf < CONF_MIN) {
    notes.push(
      `把握不够（${choice} 只有 ${pct(conf)} < ${pct(
        CONF_MIN,
      )}）：退回通用排法`,
    );
    kind = "mixed";
  } else {
    const miss = fitsKind(choice, f);
    if (miss) {
      const second = ranked.find(
        (k) => k !== choice && (probs[k] ?? 0) >= SECOND_MIN && !fitsKind(k, f),
      );
      kind = second ?? "mixed";
      notes.push(
        `${choice} 和结构对不上（${miss}）：改用${
          second ? `第二选择 ${second}（${pct(probs[second])}）` : "通用排法"
        }`,
      );
    }
  }
  const c = answers.center?.choice;
  return { kind, center: c, notes };
};

export const run: Scheme = async (items, ctx) => {
  const width = ctx.width ?? PHONE_WIDTH;
  const b = readBoard(items as PlacedItem[]);
  const f = features(b);
  let answers: Record<string, JevAnswer> | null = null;
  let why: string | undefined;
  const asked: string[] = [];
  if (!ctx.jev) {
    why = "没有配置 Jev";
  } else {
    const questions: Record<string, JevQuestion> = { kind: KIND_QUESTION };
    const cands = centerCandidates(b);
    if (cands.length >= 2) {
      questions.center = {
        type: "choice",
        instructions:
          "如果这块板是一个中心分出很多分支，哪个方框是整块板的中心（最该突出）？",
        criteria: Object.fromEntries(
          cands.map((n) => [n.id, (n.text ?? n.id).slice(0, 40)]),
        ),
      };
    }
    try {
      const res = await ctx.jev(boardSummary(b, f), questions);
      answers = res.answers;
      asked.push(
        `调 Jev 1 次（${Object.keys(questions).join(" + ")}），${
          res.stats.cached ? "走缓存" : `${res.stats.ms} ms`
        }`,
      );
    } catch (e) {
      why = `Jev 请求失败：${e instanceof Error ? e.message : String(e)}`;
    }
  }
  const d = decide(f, answers, why);
  if (d.center && !b.byId.has(d.center)) {
    d.center = undefined;
  }
  const { plan, layout, notes } = planTemplate(
    items as PlacedItem[],
    b,
    d.kind,
    {
      width,
      center: d.kind === "tree" ? d.center : undefined,
    },
  );
  return {
    items: layout.items,
    plan,
    warnings: layout.warnings,
    notes: [
      ...asked,
      ...d.notes,
      `模板：${d.kind}（${KIND_NAME[d.kind]}）${
        d.kind === "tree" && d.center ? `，Jev 选的中心 ${d.center}` : ""
      }`,
      ...notes,
    ],
  };
};
