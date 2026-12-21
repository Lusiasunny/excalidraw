/**
 * 第 5 项的跑分脚本：每个方案 × 每块测试白板跑一遍，算指标，写出截图要用的 json。
 *
 *   node --import ./scripts/phone-lab/ts-hook.mjs [--env-file=$HOME/.config/openlabs/ai_gateway.env] \
 *     scripts/phone-lab/run.ts [--schemes base,R,J1,J2,L,E] [--set old|hard|all] [--boards B1,B2,B3,B4] [--out 目录] \
 *     [--cache 目录 | --no-cache] [--offline] [--chat-model 模型]
 *
 * - 密钥只从环境变量读（用 Node 的 --env-file 传进来，不打印）；没有就不给模型。
 *   默认两个模型都走 AI Gateway（AI_GATEWAY_API_KEY）。换别家：
 *   聊天模型设 MODEL_BASE_URL + MODEL_API_KEY（任何 OpenAI 兼容服务，模型名用 --chat-model / PHONE_CHAT_MODEL），
 *   Jev 设 JEV_BASE_URL + JEV_API_KEY（TypeSafe 直连 https://api.typesafe.ai，模型名默认 jev-latest，可用 JEV_MODEL 改）。
 *   MODEL_EXTRA_BODY（JSON 对象）会合并进聊天模型的每次请求，例如智谱关掉思考 {"thinking":{"type":"disabled"}}。
 *   设了别家地址却没给它的密钥，就不调那个模型——AI Gateway 的密钥绝不发给别家。
 * - 模型的回答按请求内容缓存在 --cache（默认 ~/phone-lab/cache），同样的请求第二次不再花钱。
 * - 每个组合跑两遍：第一遍的耗时算「首看」，第二遍（模型走缓存）算「缓存后」，两遍结果不同就记「不确定」。
 * - --offline 模拟断网：模型客户端一律报错，看方案能不能自己退回。
 * - --set：old = 最初的 B1–B4（默认）；hard = 12-21 加难的板（board-core/phone/hardBoards.ts）；all = 两批都跑。
 *   便签离「它真正解释的条目」多远按 NOTE_TRUTH 量（不看 near）：离开 NOTE_MISS_PX 以上算挂错。
 * - 输出：<out>/<板>-<方案>.json（给 shoot.mjs 截图）、<out>/_results.json（全部指标），
 *   终端打印一张按方案汇总的表。
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { TEST_BOARDS } from "../../board-core/fixtures.js";
import {
  HARD_BOARDS,
  NOTE_MISS_PX,
  NOTE_TRUTH,
} from "../../board-core/phone/hardBoards.js";
import { layoutBoard } from "../../board-core/layout.js";
import { chatClient, jevClient } from "../../board-core/phone/ai.js";
import { phoneMetrics } from "../../board-core/phone/check.js";
import { PHONE_WIDTH } from "../../board-core/phone/types.js";

import type { ItemInput, PlacedItem } from "../../board-core/types.js";
import type {
  AskStats,
  Scheme,
  SchemeContext,
  SchemeResult,
} from "../../board-core/phone/types.js";

const ALL_SCHEMES = ["base", "R", "J1", "J2", "L", "E"];
export const DEFAULT_CHAT_MODEL = "anthropic/claude-haiku-5.5";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const flag = (name: string) => args.includes(`--${name}`);
const list = (name: string, all: string[]) =>
  opt(name)?.split(",").filter(Boolean) ?? all;

const schemes = list("schemes", ALL_SCHEMES);
const BOARD_SETS: Record<string, Record<string, ItemInput[]>> = {
  old: TEST_BOARDS,
  hard: HARD_BOARDS,
  all: { ...TEST_BOARDS, ...HARD_BOARDS },
};
const POOL = { ...TEST_BOARDS, ...HARD_BOARDS };
const boardSet = BOARD_SETS[opt("set") ?? "old"];
if (!boardSet) {
  throw new Error(`--set 只能是 old、hard、all`);
}
const boards = list("boards", Object.keys(boardSet));
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const out = path.resolve(
  opt("out") ?? path.join(os.homedir(), "phone-lab", "out", stamp),
);
const cacheDir = flag("no-cache")
  ? null
  : path.resolve(opt("cache") ?? path.join(os.homedir(), "phone-lab", "cache"));
const offline = flag("offline");
const chatModel =
  opt("chat-model") ?? process.env.PHONE_CHAT_MODEL ?? DEFAULT_CHAT_MODEL;

/** 一个模型用哪个地址、哪把钥匙：设了自己的地址就只认自己的密钥 */
const endpoint = (baseVar: string, keyVar: string) => {
  const base = process.env[baseVar]?.trim();
  if (base) {
    const key = process.env[keyVar]?.trim();
    return key ? { base, key } : null;
  }
  const key = process.env.AI_GATEWAY_API_KEY?.trim();
  return key ? { key } : null;
};
const chatAt = endpoint("MODEL_BASE_URL", "MODEL_API_KEY");
const jevAt = endpoint("JEV_BASE_URL", "JEV_API_KEY");
const jevModel =
  process.env.JEV_MODEL?.trim() ||
  (jevAt && "base" in jevAt ? "jev-latest" : undefined);
const chatExtra = (() => {
  const raw = process.env.MODEL_EXTRA_BODY?.trim();
  if (!raw) {
    return undefined;
  }
  const value = JSON.parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("MODEL_EXTRA_BODY 必须是 JSON 对象");
  }
  return value as Record<string, unknown>;
})();

for (const b of boards) {
  if (!POOL[b]) {
    throw new Error(`没有这块测试白板：${b}`);
  }
}

// ---------------------------------------------------------------- 模型：缓存 + 记账
let ledger: AskStats[] = [];

const cached = <A extends unknown[], R extends { stats: AskStats }>(
  tag: string,
  fn: (...a: A) => Promise<R>,
) => {
  return async (...a: A): Promise<R> => {
    const name = createHash("sha256")
      .update(JSON.stringify([tag, ...a]))
      .digest("hex")
      .slice(0, 32);
    const file = cacheDir ? path.join(cacheDir, `${name}.json`) : null;
    if (file && existsSync(file)) {
      const t0 = performance.now();
      const hit = JSON.parse(readFileSync(file, "utf8")) as R;
      const stats = {
        ...hit.stats,
        cached: true,
        ms: Math.round(performance.now() - t0),
      };
      ledger.push(stats);
      return { ...hit, stats };
    }
    const res = await fn(...a);
    if (file) {
      mkdirSync(cacheDir!, { recursive: true });
      writeFileSync(file, JSON.stringify(res));
    }
    ledger.push(res.stats);
    return res;
  };
};

const down = async (): Promise<never> => {
  throw new Error("离线：模型接口连不上");
};

const ctx: SchemeContext = { width: PHONE_WIDTH };
if (offline) {
  ctx.jev = down;
  ctx.chat = down;
} else {
  if (jevAt) {
    ctx.jev = cached("jev", jevClient({ ...jevAt, model: jevModel }));
  }
  if (chatAt) {
    ctx.chat = cached(
      `chat:${chatModel}`,
      chatClient({ ...chatAt, model: chatModel, extra: chatExtra }),
    );
  }
}
const modelNames = offline
  ? null
  : {
      jev: jevAt ? jevModel ?? "typesafe-ai/jev" : null,
      chat: chatAt ? chatModel : null,
    };

// ---------------------------------------------------------------- 跑
const load = async (name: string): Promise<Scheme> => {
  const mod =
    name === "base"
      ? await import("../../board-core/phone/baseline.js")
      : await import(`../../board-core/phone/schemes/${name}.js`);
  return mod.run as Scheme;
};

interface Row {
  scheme: string;
  board: string;
  error?: string;
  hard: number;
  byKind: Record<string, number>;
  issues: unknown[];
  minFont: number;
  screens: number;
  orderViolations: number;
  bends: number;
  crossings: number;
  brokenWords: number;
  avgJump: number;
  noteGap: number | null;
  /** 按改卷答案量：便签张数、挂错张数、平均距离（px） */
  notesTotal: number;
  noteMiss: number;
  noteGapTruth: number | null;
  refs: number;
  drawn: number;
  /** 第一遍耗时（含模型请求，除非缓存里已经有） */
  ms: number;
  /** 第二遍耗时（模型走缓存） */
  msCached: number;
  calls: number;
  callsFromCache: number;
  inputTokens: number;
  outputTokens: number;
  cost: number;
  deterministic: boolean;
  warnings: string[];
  notes: string[];
}

const runOnce = async (scheme: Scheme, desktop: PlacedItem[]) => {
  ledger = [];
  const t0 = performance.now();
  let res: SchemeResult;
  let error: string | undefined;
  try {
    res = await scheme(structuredClone(desktop), ctx);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
    res = { items: [] };
  }
  return {
    res,
    error,
    ms: Math.round(performance.now() - t0),
    asks: ledger,
  };
};

const rectGap = (a: PlacedItem, b: PlacedItem) => {
  const dx = Math.max(0, a.x - (b.x + b.w), b.x - (a.x + a.w));
  const dy = Math.max(0, a.y - (b.y + b.h), b.y - (a.y + a.h));
  return Math.hypot(dx, dy);
};

/** 便签离它真正解释的条目多远（答案里写了几个就量最近的）；便签或目标不见了算挂错 */
const noteTruth = (board: string, items: PlacedItem[]) => {
  const truth = NOTE_TRUTH[board] ?? {};
  const byId = new Map(items.map((it) => [it.id, it]));
  const gaps: number[] = [];
  let miss = 0;
  for (const [noteId, target] of Object.entries(truth)) {
    const n = byId.get(noteId);
    const ts = (Array.isArray(target) ? target : [target])
      .map((t) => byId.get(t))
      .filter((t): t is PlacedItem => !!t);
    if (!n || !ts.length) {
      miss++;
      continue;
    }
    const gap = Math.min(...ts.map((t) => rectGap(n, t)));
    gaps.push(gap);
    if (gap > NOTE_MISS_PX) {
      miss++;
    }
  }
  return {
    notesTotal: Object.keys(truth).length,
    noteMiss: miss,
    noteGapTruth: gaps.length
      ? Math.round(gaps.reduce((s, v) => s + v, 0) / gaps.length)
      : null,
  };
};

mkdirSync(out, { recursive: true });
const rows: Row[] = [];
for (const name of schemes) {
  const scheme = await load(name);
  for (const board of boards) {
    const desktop = layoutBoard(POOL[board], "document");
    const first = await runOnce(scheme, desktop);
    const second = await runOnce(scheme, desktop);
    const m = phoneMetrics(desktop, first.res.items);
    const sum = (k: "inputTokens" | "outputTokens" | "cost") =>
      first.asks.reduce((s, a) => s + (a[k] ?? 0), 0);
    rows.push({
      scheme: name,
      board,
      error: first.error,
      hard: first.error ? 1 : m.hard,
      byKind: m.byKind as Record<string, number>,
      issues: m.issues,
      minFont: m.minFont,
      screens: m.screens,
      orderViolations: m.orderViolations,
      bends: m.bends,
      crossings: m.crossings,
      brokenWords: m.brokenWords,
      avgJump: m.avgJump,
      noteGap: m.noteGap,
      ...noteTruth(board, first.res.items),
      refs: m.refs,
      drawn: m.drawn,
      ms: first.ms,
      msCached: second.ms,
      calls: first.asks.length,
      callsFromCache: first.asks.filter((a) => a.cached).length,
      inputTokens: sum("inputTokens"),
      outputTokens: sum("outputTokens"),
      cost: sum("cost"),
      deterministic:
        JSON.stringify(first.res.items) === JSON.stringify(second.res.items),
      warnings: first.res.warnings ?? [],
      notes: first.res.notes ?? [],
    });
    writeFileSync(
      path.join(out, `${board}-${name}.json`),
      JSON.stringify({ board, scheme: name, items: first.res.items }),
    );
  }
}
writeFileSync(
  path.join(out, "_results.json"),
  JSON.stringify(
    {
      at: new Date().toISOString(),
      offline,
      model: modelNames?.jev || modelNames?.chat ? modelNames : null,
      rows,
    },
    null,
    2,
  ),
);

// ---------------------------------------------------------------- 汇总表
const fmt = (v: number, d = 0) => (Number.isFinite(v) ? v.toFixed(d) : "-");
const lines = [
  "| 方案 | 硬伤 | 最小字号 | 总屏数 | 顺序违反 | 拐弯 | 交叉 | 拆词 | 编号引用 | 便签挂错 | 便签平均距离 | 首看 ms（最大） | 缓存后 ms（最大） | 模型调用 | 费用 $ | 确定 | 退让 |",
  "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
];
for (const name of schemes) {
  const rs = rows.filter((r) => r.scheme === name);
  const total = (k: keyof Row) =>
    rs.reduce((s, r) => s + (Number(r[k]) || 0), 0);
  lines.push(
    `| ${name} | ${total("hard")} | ${Math.min(
      ...rs.map((r) => r.minFont),
    )} | ${fmt(total("screens"), 2)} | ${total("orderViolations")} | ${total(
      "bends",
    )} | ${total("crossings")} | ${total("brokenWords")} | ${total(
      "refs",
    )} | ${total("noteMiss")}/${total("notesTotal")} | ${(() => {
      const g = rs.filter((r) => r.noteGapTruth !== null);
      return g.length
        ? Math.round(
            g.reduce((s, r) => s + r.noteGapTruth! * r.notesTotal, 0) /
              g.reduce((s, r) => s + r.notesTotal, 0),
          )
        : "-";
    })()} | ${Math.max(...rs.map((r) => r.ms))} | ${Math.max(
      ...rs.map((r) => r.msCached),
    )} | ${total("calls")} | ${fmt(total("cost"), 4)} | ${
      rs.every((r) => r.deterministic) ? "是" : "否"
    } | ${rs.reduce((s, r) => s + r.warnings.length, 0)} |`,
  );
}
const errors = rows.filter((r) => r.error);
process.stdout.write(
  `${lines.join("\n")}\n\n${
    errors.length
      ? `出错：\n${errors
          .map((r) => `- ${r.scheme}/${r.board}：${r.error}`)
          .join("\n")}\n\n`
      : ""
  }板数：${boards.join("、")}；${
    offline
      ? "离线模式"
      : modelNames?.jev || modelNames?.chat
      ? `模型：Jev ${modelNames.jev ? "有" : "没有"}，聊天 ${
          modelNames.chat ?? "没有"
        }`
      : "没有密钥（不调模型）"
  }\n结果：${out}\n截图：node scripts/phone-lab/shoot.mjs ${out}\n`,
);
