/**
 * 方案 L「聊天模型出排版计划，几何交给内核」。
 *
 * 决策从哪来：聊天模型（ctx.chat）读整块板——每个条目的 id、类型、文字、桌面位置、手机上排成一行要多宽，
 * 以及每条箭头——只输出一份 JSON 的 PhonePlan（rows、edges、emphasis、number，外加一句 why）。
 * 几何和连线全部交给共用内核 layoutPhone。
 *
 * 1. 提示词短而具体：系统提示 ≈ 10 行规则，板子写成一行一个条目的表；输出限 1000 token，
 *    让模型只写和默认不一样的地方（edges 只写 ref，emphasis 不写 1）。
 * 2. 校验：先用 zod 校验形状，再查语义——条目不存在、是箭头、重复、漏了、一行超过 3 个、
 *    标题 / 正文 / 列表 / 代码没单独成行、条目跨了标题分的节、编号顺序和阅读顺序不一致；
 *    最后用内核真排一遍，查有没有「前向箭头的终点排到了起点上面」。
 * 3. 不合法就把错误逐条发回去让模型修一次；还不行、或者没有 ctx.chat、或者请求失败，
 *    就退回规则（借自 S1 方案 R，见 L-rules.ts），原因写进 notes。回 429 时等 2 秒再试一次。
 * 4. 出现编号引用而模型没给编号时，按 R 的做法给相关的图编号（「回到 ②」才看得懂）。
 *
 * 温度 0，跑分脚本按请求内容缓存，所以同一块板第二次结果一样、几乎不花时间。
 */
import { z } from "zod";

import { layoutPhone, refId } from "../kernel.js";
import { phoneMetrics } from "../check.js";
import { PHONE_MARGIN, PHONE_WIDTH } from "../types.js";

import { buildGraph } from "./L-graph.js";
import {
  estimateInsets,
  fillWidths,
  naturalWidth,
  numberForRefs,
  planRules,
} from "./L-rules.js";

import type { PlacedItem } from "../../types.js";
import type {
  AskStats,
  ChatAsk,
  ChatMessage,
  PhonePlan,
  PlanRow,
  Scheme,
} from "../types.js";

/** 单独占一行的类型（并排会把字挤碎，代码还会被折断） */
const WIDE = new Set(["heading", "text", "list", "code"]);
/** 模型回答最多这么多 token（B4 这种 11 行的板，完整计划约 250 token） */
export const MAX_TOKENS = 1000;
/** 回 429 时依次等这么久再试（免费模型高峰期常常要等好几秒） */
const RETRY_429_MS = [3000, 8000];
/** 模型写的编号引用超过箭头数的这个比例，就算「太多」（发回去让它改回画线） */
const MAX_REF_SHARE = 1 / 3;
/** 发回去的错误最多几条（太多了模型反而改不过来） */
const MAX_ERRORS = 8;

// ---------------------------------------------------------------- 提示词

export const SYSTEM_PROMPT = `你给白板做手机排版计划：手机竖屏，内容区宽 343px，从上往下读。你只决定怎么排，几何和连线由程序完成。
程序这样画箭头：上下相邻两行之间画短竖线（最好读）；同一行相邻两格之间画短横线；隔行或往回指的线走屏幕左右两侧，起点和终点都要在各自那一行的最左或最右一格，否则只能改成编号引用。编号引用 = 不画线，在起点下面加一行字「↪ 接着看 ③」，多了很难读。
只输出一个 JSON 对象，不要 markdown，不要解释：
{"rows":[["id"],["id","id"]],"edges":{},"emphasis":{"id":2},"number":["id"],"why":"…"}
- rows：从上到下的行。每个非箭头条目恰好出现一次，箭头不进 rows。heading、text、list、code 单独一行。
- 默认一行一个。只有这几种并排（一行 2–3 个，「单行宽」加起来不超过 343）：没有箭头相连、意思上并列或对比的短方框；note 和它解释的短方框（note→ 后面的 id）；同一个方框分出来的两三个下一步。
- 流程图竖着排：桌面上横着排的步骤，手机上也一步一行。一个方框连出 4 条以上时，这些分支也竖着排成一列。
- 顺序：大体按写入顺序，但文字里的步骤词（第一步、然后、最后）优先；箭头的起点排在终点上面（指回前面的回环箭头除外）；heading 是分节的边界，条目不挪到别的节。
- edges：一般留空 {}，箭头全部画线（程序会绕开方框）；只有回环箭头要跨很多行时，才写 {"箭头id":"ref"}。
- emphasis：2 = 突出（整块板最多 1–2 个：中心、结论，如「因此」后面的话），0 = 次要；正常的不写。
- number：有先后步骤时，按步骤顺序列出这些条目，显示成 ①②③；没有步骤就不写。
- why：不超过 30 个字，说你从文字里读到的结构。`;

const clip = (s: string, n: number) => {
  const cs = [...s];
  return cs.length > n ? `${cs.slice(0, n - 1).join("")}…` : s;
};
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

const textForModel = (it: PlacedItem) => {
  if (it.type === "list") {
    return clip(oneLine((it.items ?? []).join(" / ") || (it.text ?? "")), 120);
  }
  if (it.type === "code") {
    const lines = (it.text ?? "").split("\n");
    const head = lines
      .slice(0, 2)
      .map((l) => l.trimEnd())
      .join(" ⏎ ");
    return lines.length > 2 ? `${head} ⏎ …（共 ${lines.length} 行）` : head;
  }
  return clip(oneLine(it.text ?? ""), 120);
};

/** 给模型看的整块板：一行一个条目（按写入顺序），然后一行一条箭头 */
export const boardDigest = (items: PlacedItem[], width = PHONE_WIDTH) => {
  const g = buildGraph(items);
  const r = (v: number) => Math.round(v);
  const lines = [
    `手机内容区宽 ${width - 2 * PHONE_MARGIN}px。`,
    "条目（按写入顺序；id|type|桌面 x,y,w,h|单行宽：手机上排成一行要多少 px|文字）：",
    ...g.nodes.map(
      (n) =>
        `${n.id}|${n.type}${
          n.type === "note" && n.near ? `→${n.near}` : ""
        }|${r(n.x)},${r(n.y)},${r(n.w)},${r(n.h)}|${naturalWidth(
          n,
        )}|${textForModel(n)}`,
    ),
  ];
  if (g.arrows.length) {
    lines.push(
      '箭头（id:起点>终点 "标签"）：',
      ...g.arrows.map(
        (a) =>
          `${a.id}:${a.from}>${a.to}${
            a.label ? ` "${clip(oneLine(a.label), 30)}"` : ""
          }`,
      ),
    );
  } else {
    lines.push("没有箭头。");
  }
  return lines.join("\n");
};

const repairPrompt = (errors: string[]) =>
  `这个计划有问题：\n${errors
    .slice(0, MAX_ERRORS)
    .map((e) => `- ${e}`)
    .join("\n")}\n请改正，只输出完整的 JSON 对象。`;

// ---------------------------------------------------------------- 校验

const RowSchema = z.union([
  z.array(z.string()).min(1),
  z.object({
    ids: z.array(z.string()).min(1),
    widths: z.array(z.number().positive()).optional(),
  }),
]);

/** 意思不含糊的写法直接认（第 2 轮 B1 把 edges 写成了别的字，白白花掉一次修改请求） */
const EdgeMode = z.preprocess(
  (v) => (typeof v === "string" && /ref|引用/i.test(v) ? "ref" : "line"),
  z.enum(["line", "ref"]),
);
const Emphasis = z.preprocess(
  (v) => (typeof v === "string" && /^[012]$/.test(v.trim()) ? Number(v) : v),
  z.union([z.literal(0), z.literal(1), z.literal(2)]),
);

export const PlanSchema = z.object({
  rows: z.array(RowSchema).min(1),
  edges: z.record(z.string(), EdgeMode).optional(),
  emphasis: z.record(z.string(), Emphasis).optional(),
  number: z.array(z.string()).optional(),
  why: z.string().optional(),
});

/** 从模型的回答里取出 JSON 对象（容忍 ```json 围栏和前后的废话） */
export const extractJson = (text: string): unknown => {
  const t = text.replace(/```(?:json)?/gi, "");
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  if (a < 0 || b <= a) {
    throw new Error("回答里没有 JSON 对象");
  }
  return JSON.parse(t.slice(a, b + 1));
};

/** 每个条目在第几节：按写入顺序数前面有几个标题（标题自己开始新的一节） */
const sectionsOf = (nodes: PlacedItem[]) => {
  const sec = new Map<string, number>();
  let k = 0;
  for (const n of nodes) {
    if (n.type === "heading") {
      k++;
    }
    sec.set(n.id, k);
  }
  return sec;
};

export interface Checked {
  plan?: PhonePlan;
  why?: string;
  /** 硬错误：有一条计划就不能用 */
  errors: string[];
  /**
   * 软问题：计划能用，但内核要退让（拆行、把线改成编号引用），或者模型自己写的编号引用太多。
   * 会发回去让模型改一次，改完取问题少的那份。
   */
  soft: string[];
  /** 排出来有几条编号引用 + 内核拆了几行：两份都合法时取小的（第 2 轮 B4 按软问题条数比，选错了） */
  cost?: number;
}

/**
 * 校验模型给的计划：zod 查形状，再查语义，最后用内核排一遍查阅读顺序和退让。
 * 返回规范化后的 PhonePlan（rows 统一成 {ids, widths}，去掉默认值）、硬错误和软问题。
 */
export const checkPlan = (
  items: PlacedItem[],
  raw: unknown,
  width = PHONE_WIDTH,
): Checked => {
  const parsed = PlanSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      errors: parsed.error.issues
        .slice(0, MAX_ERRORS)
        .map((i) => `${i.path.join(".") || "(整体)"}：${i.message}`),
      soft: [],
    };
  }
  const p = parsed.data;
  const g = buildGraph(items);
  const nodes = new Map(g.nodes.map((n) => [n.id, n]));
  const arrowIds = new Set(
    items.filter((i) => i.type === "arrow").map((i) => i.id),
  );
  const errors: string[] = [];

  // ---- rows
  const rows: PlanRow[] = p.rows.map((r) =>
    Array.isArray(r) ? { ids: r } : { ids: r.ids, widths: r.widths },
  );
  const seen = new Set<string>();
  const order: string[] = [];
  rows.forEach((row, i) => {
    for (const id of row.ids) {
      if (arrowIds.has(id)) {
        errors.push(`rows 第 ${i + 1} 行的 ${id} 是箭头，箭头不进 rows`);
      } else if (!nodes.has(id)) {
        errors.push(`rows 第 ${i + 1} 行的 ${id} 不是板上的条目`);
      } else if (seen.has(id)) {
        errors.push(`${id} 在 rows 里出现了两次`);
      } else {
        seen.add(id);
        order.push(id);
      }
    }
    if (row.ids.length > 3) {
      errors.push(`rows 第 ${i + 1} 行有 ${row.ids.length} 个，一行最多 3 个`);
    }
    const wide = row.ids.filter((id) => WIDE.has(nodes.get(id)?.type ?? ""));
    if (row.ids.length > 1 && wide.length) {
      errors.push(
        `rows 第 ${i + 1} 行：${wide
          .map((id) => `${id}（${nodes.get(id)!.type}）`)
          .join("、")} 要单独一行`,
      );
    }
    if (row.widths && row.widths.length !== row.ids.length) {
      errors.push(`rows 第 ${i + 1} 行的 widths 个数和 ids 不一样`);
    }
  });
  const missing = g.nodes.filter((n) => !seen.has(n.id)).map((n) => n.id);
  if (missing.length) {
    errors.push(`rows 漏了 ${missing.join("、")}`);
  }

  // ---- 节：标题是硬边界，条目不跨节
  const sec = sectionsOf(g.nodes);
  let cur = 0;
  const moved: string[] = [];
  for (const id of order) {
    if (nodes.get(id)!.type === "heading") {
      cur++;
    }
    if (cur !== sec.get(id)) {
      moved.push(id);
    }
  }
  if (moved.length) {
    errors.push(
      `${moved.join(
        "、",
      )} 被挪到了别的节（标题是分节的边界，标题的先后和每节里有哪些条目要和写入顺序一致）`,
    );
  }

  // ---- edges / emphasis / number
  const edges: Record<string, "line" | "ref"> = {};
  for (const [id, mode] of Object.entries(p.edges ?? {})) {
    if (!arrowIds.has(id)) {
      errors.push(`edges 里的 ${id} 不是箭头`);
    } else if (mode === "ref") {
      edges[id] = "ref";
    }
  }
  const emphasis: Record<string, 0 | 1 | 2> = {};
  for (const [id, v] of Object.entries(p.emphasis ?? {})) {
    if (!nodes.has(id)) {
      errors.push(`emphasis 里的 ${id} 不是板上的条目`);
    } else if (v !== 1) {
      emphasis[id] = v;
    }
  }
  const number = p.number ?? [];
  const bad = number.filter((id) => !nodes.has(id));
  if (bad.length) {
    errors.push(`number 里的 ${bad.join("、")} 不是板上的条目`);
  }
  if (new Set(number).size !== number.length) {
    errors.push("number 里有重复的 id");
  }
  const pos = new Map(order.map((id, i) => [id, i]));
  const known = number.filter((id) => pos.has(id));
  if (known.some((id, i) => i > 0 && pos.get(id)! < pos.get(known[i - 1])!)) {
    errors.push("number 的先后要和 rows 里从上到下的顺序一致");
  }
  if (errors.length) {
    return { errors, soft: [] };
  }

  // ---- 并排的格子宽度：模型没写 widths 时，借 S1#3 的做法——先按内核规则估两侧通道占多宽，
  //      再用注水法分（小条目给足不折行的宽度，剩下的给大条目）。只改宽度，不改模型的行和顺序
  const insets = estimateInsets(
    rows.map((r) => r.ids),
    g,
  );
  const emph = (id: string) => emphasis[id] ?? 1;
  const W = width - 2 * PHONE_MARGIN;
  const sized = rows.map((r, i) =>
    r.ids.length > 1 && !r.widths
      ? {
          ids: r.ids,
          widths: fillWidths(
            r.ids.map((id) => nodes.get(id)!),
            W - insets[i].left - insets[i].right,
            emph,
          ).map((v) => Math.round(v)),
        }
      : r,
  );
  const plan: PhonePlan = {
    rows: sized,
    ...(Object.keys(edges).length ? { edges } : {}),
    ...(Object.keys(emphasis).length ? { emphasis } : {}),
    ...(number.length ? { number } : {}),
  };

  // ---- 用内核真排一遍
  const laid = layoutPhone(items, plan, width);
  const out = new Map(laid.items.map((it) => [it.id, it]));
  const cost =
    g.arrows.filter((a) => out.has(refId(a.id))).length +
    laid.warnings.filter((w) => w.includes("移到下一行")).length;
  // 软问题：内核的退让原样转述；模型自己写的编号引用太多
  const soft = laid.warnings.map((w) => `程序排的时候${w}`);
  const refs = Object.keys(edges).length;
  if (refs > 1 && refs > g.arrows.length * MAX_REF_SHARE) {
    soft.push(
      `edges 写了 ${refs} 条 ref（共 ${g.arrows.length} 条箭头）：编号引用多了很难读，能画线的请改回画线（调整 rows 让线走得通）`,
    );
  }
  // 阅读顺序：前向箭头的终点不能在起点上面（和检查器同一个判定）
  for (const a of g.arrows) {
    if (g.back.has(a.id)) {
      continue;
    }
    const s = out.get(a.from!);
    const t = out.get(a.to!);
    if (s && t && t.y + t.h / 2 < s.y + s.h / 2 - 1 && t.y + t.h <= s.y) {
      errors.push(
        `箭头 ${a.id}（${a.from}>${a.to}）的终点 ${a.to} 排到了起点 ${a.from} 上面：起点要在终点上面`,
      );
    }
  }
  return errors.length
    ? { errors, soft: [] }
    : { plan, why: p.why?.trim() || undefined, errors, soft, cost };
};

// ---------------------------------------------------------------- 问模型

const fmtStats = (s: AskStats) =>
  `${(s.ms / 1000).toFixed(1)} s${s.cached ? "（缓存）" : ""}${
    s.inputTokens !== undefined
      ? `，输入 ${s.inputTokens} / 输出 ${s.outputTokens ?? "?"} token`
      : ""
  }`;

const errText = (e: unknown) =>
  clip(oneLine(e instanceof Error ? e.message : String(e)), 160);

/** 回 429（请求太快、访问量过大）时按 RETRY_429_MS 等一下再试；别的错误直接抛 */
const askOnce = async (
  chat: ChatAsk,
  messages: ChatMessage[],
  notes: string[],
) => {
  for (let k = 0; ; k++) {
    try {
      return await chat(messages, { maxTokens: MAX_TOKENS, json: true });
    } catch (e) {
      if (!/\b429\b/.test(errText(e)) || k >= RETRY_429_MS.length) {
        throw e;
      }
      notes.push(`模型回 429，${RETRY_429_MS[k] / 1000} 秒后再试`);
      await new Promise((r) => setTimeout(r, RETRY_429_MS[k]));
    }
  }
};

const describePlan = (plan: PhonePlan) => {
  const parts = [`行：${plan.rows.map((r) => r.ids.join("+")).join("｜")}`];
  const refs = Object.keys(plan.edges ?? {});
  if (refs.length) {
    parts.push(`编号引用：${refs.join("、")}`);
  }
  const emph = Object.entries(plan.emphasis ?? {});
  if (emph.length) {
    parts.push(
      `强调：${emph
        .map(([id, v]) => `${id}${v === 2 ? "突出" : "次要"}`)
        .join("、")}`,
    );
  }
  if (plan.number?.length) {
    parts.push(`编号：${plan.number.join("、")}`);
  }
  return parts.join("；");
};

/**
 * 问模型要计划。第一次的计划有硬错误或软问题，就把它们发回去让模型改一次；
 * 两份里取「合法、软问题最少」的（一样多取改过的）。都不合法返回 null（调用方退回规则）。
 * 第二次请求失败而第一份合法，就用第一份。
 */
export const askPlan = async (
  items: PlacedItem[],
  chat: ChatAsk,
  width: number,
  notes: string[],
): Promise<PhonePlan | null> => {
  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: boardDigest(items, width) },
  ];
  const tried: Array<Checked & { attempt: number }> = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    let text: string;
    try {
      const r = await askOnce(chat, messages, notes);
      text = r.text;
      notes.push(`模型第 ${attempt} 次：${fmtStats(r.stats)}`);
    } catch (e) {
      if (attempt === 1 || !tried.some((t) => t.plan)) {
        throw e;
      }
      notes.push(`修改请求失败（${errText(e)}）：用第 1 份`);
      break;
    }
    let checked: Checked;
    try {
      checked = checkPlan(items, extractJson(text), width);
    } catch (e) {
      checked = { errors: [`不是合法的 JSON：${errText(e)}`], soft: [] };
    }
    tried.push({ ...checked, attempt });
    const problems = [...checked.errors, ...checked.soft];
    if (checked.plan) {
      notes.push(
        `第 ${attempt} 份合法${
          checked.soft.length
            ? `，软问题 ${checked.soft.length} 条：${checked.soft
                .slice(0, MAX_ERRORS)
                .join("；")}`
            : "，没有软问题"
        }${checked.why ? `；why：${clip(checked.why, 60)}` : ""}`,
      );
    } else {
      notes.push(
        `第 ${attempt} 份不合法：${checked.errors
          .slice(0, MAX_ERRORS)
          .join("；")}`,
      );
    }
    if (!problems.length) {
      break;
    }
    messages.push(
      { role: "assistant", content: text },
      { role: "user", content: repairPrompt(problems) },
    );
  }
  const best = tried
    .filter((t) => t.plan)
    .sort(
      (a, b) =>
        a.cost! - b.cost! ||
        a.soft.length - b.soft.length ||
        b.attempt - a.attempt,
    )[0];
  if (!best) {
    return null;
  }
  notes.push(`用第 ${best.attempt} 份：${describePlan(best.plan!)}`);
  return best.plan!;
};

// ---------------------------------------------------------------- 方案

export const run: Scheme = async (items, ctx) => {
  const width = ctx.width ?? PHONE_WIDTH;
  const notes: string[] = [];
  let plan: PhonePlan | null = null;
  let source = "模型";
  if (!ctx.chat) {
    notes.push("没有聊天模型（ctx.chat 为空）：退回规则");
  } else {
    try {
      plan = await askPlan(items, ctx.chat, width, notes);
      if (!plan) {
        notes.push("修了一次还不合法：退回规则");
      }
    } catch (e) {
      notes.push(`模型请求失败（${errText(e)}）：退回规则`);
    }
  }
  if (!plan) {
    source = "规则";
    const r = planRules(items, width);
    plan = r.plan;
    notes.push(...r.notes.map((n) => `规则：${n}`));
  }

  let res = layoutPhone(items, plan, width);
  // 出现编号引用（模型写的 ref 或内核退让的）而相关方框没编号：按 R 的做法编号
  const hasRef = items.some(
    (a) => a.type === "arrow" && res.items.some((it) => it.id === refId(a.id)),
  );
  if (hasRef && !plan.number?.length) {
    const number = numberForRefs(items, plan, res.items);
    if (number.length) {
      plan = { ...plan, number };
      res = layoutPhone(items, plan, width);
      notes.push(`出现编号引用，给相关的图编号：${number.join("、")}`);
    }
  }
  const m = phoneMetrics(items, res.items, width);
  if (m.hard) {
    notes.push(
      `@main 内核排出了 ${m.hard} 处硬伤（${Object.keys(m.byKind).join(
        "、",
      )}），按约定内核不该有`,
    );
  }
  notes.unshift(`计划来自${source}`);
  return { items: res.items, plan, warnings: res.warnings, notes };
};
