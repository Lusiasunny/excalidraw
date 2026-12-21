#!/usr/bin/env node
/**
 * 夜间日报（GitHub Actions 每天跑一次，也可以手动触发）。
 *
 * 时间（12-21 改）：GitHub 的定时任务常常晚几个小时才开始（12-14–12-21 实测晚 4.5–21 小时，
 * 是 GitHub 那边排队，太忙还会丢）。所以日报不按「跑的那一刻往前 24 小时」算，而是：
 * - 每份日报统计一个固定的北京自然日（0 点到次日 0 点），文件名就是统计的那一天；
 * - 每次跑都看最近 7 个已经过完的自然日，缺了的（或还是旧写法的）都补上，已经有的不动；
 * - 所以晚跑、漏跑一两天都不会漏统计或重复统计，只是日报晚出来。
 * 服务器只保留最近 5000 条调用：那一天之前还有更早的记录，才说明那一天的记录是全的，否则在日报里注明可能不全。
 *
 * 1. 用 actions 那把 MCP 钥匙调 runs_recent、machine_status，拿那一天的调用记录；
 * 2. 所有数字都在这里算好：各工具、各客户端的次数，成功 / 失败 / 被拦，耗时；
 * 3. 模型只负责把这些数字写成两三段话。提示词里只给这些数字（作业的坑：参考实现的模型看到
 *    宿主机负载，误报「2 核告警」）；写完再检查它用到的每个数字都在数据里，出现数据里没有的
 *    数字就不用它的段落，改用程序写的摘要。模型不可用时同样改用程序写的摘要，并在 Actions 里标黄；
 * 4. 写到 reports/统计的北京日期.md。
 *
 * 不依赖任何包：Actions 上不装依赖，97 MB 的仓库只取 scripts/ 和 reports/。
 * 环境变量：MCP_URL、MCP_KEY（必填）；AI_GATEWAY_API_KEY、REPORT_MODEL、REPORT_DIR、REPORT_NOW（可选）；
 * REPORT_DATE=2026-12-20：只写这一天（已经有也重写）。
 * 模型默认走 AI Gateway（AI_GATEWAY_API_KEY）；配了 MODEL_BASE_URL 就改用那个 OpenAI 兼容的服务，密钥 MODEL_API_KEY。
 * 不打印任何钥匙。
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_MODEL = "anthropic/claude-haiku-5.5";
const GATEWAY_URL = "https://ai-gateway.vercel.sh/v1/chat/completions";
const DAY_MS = 24 * 3600_000;
/** 每次跑往回看几个已经过完的自然日，缺的补上 */
export const LOOKBACK_DAYS = 7;
/** 新写法的日报都带这个标记；没有的是 12-21 之前「往前 24 小时」的旧写法，在回看范围内会重写 */
export const NATURAL_DAY_MARK = "（北京自然日）";
const MAX_RUNS = 5000;
const DETAIL_RUNS = 200;
const MAX_FAILURES_LISTED = 20;

// ---------------------------------------------------------------- 时间

const bjParts = (date) =>
  Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );

/** 北京日期，例如 2026-12-09 */
export const beijingDate = (date) => {
  const p = bjParts(date);
  return `${p.year}-${p.month}-${p.day}`;
};

/** 北京某一天的 0 点到次日 0 点（北京没有夏令时，一天就是 24 小时） */
export const dayWindow = (date) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error(`日期要写成 2026-12-20 这样：${date}`);
  }
  const from = new Date(`${date}T00:00:00+08:00`);
  return { from, to: new Date(from.getTime() + DAY_MS) };
};

/** now 之前已经过完的最近 n 个北京自然日，从早到晚 */
export const completedDays = (now, n = LOOKBACK_DAYS) => {
  const today = dayWindow(beijingDate(now)).from.getTime();
  return Array.from({ length: n }, (_, i) =>
    beijingDate(new Date(today - (n - i) * DAY_MS)),
  );
};

/** 北京时间，例如 2026-12-09 23:00 */
export const beijingTime = (date) => {
  const p = bjParts(date);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
};

// ---------------------------------------------------------------- MCP

/** 响应可能是 JSON，也可能是 SSE（取最后一行 data:） */
const readRpc = async (res) => {
  const text = await res.text();
  const data = text
    .split("\n")
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim())
    .pop();
  return JSON.parse(data ?? text);
};

/** 最小的 MCP 客户端：initialize 一次，然后 tools/call。工具报错（isError）时抛出它的说明 */
export const mcpClient = ({ url, key, fetchImpl = fetch }) => {
  let id = 0;
  let session;
  const post = async (body) => {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-06-18",
        Authorization: `Bearer ${key}`,
        ...(session ? { "Mcp-Session-Id": session } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    if (res.status === 401) {
      throw new Error("MCP 钥匙不对（401）");
    }
    if (!res.ok && res.status !== 202) {
      throw new Error(`MCP 服务返回 ${res.status}`);
    }
    session = res.headers.get("mcp-session-id") ?? session;
    return res.status === 202 ? null : readRpc(res);
  };

  let ready;
  const init = async () => {
    const r = await post({
      jsonrpc: "2.0",
      id: ++id,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "nightly-report", version: "1.0.0" },
      },
    });
    if (!r?.result) {
      throw new Error(`MCP 初始化失败：${r?.error?.message ?? "没有结果"}`);
    }
    await post({ jsonrpc: "2.0", method: "notifications/initialized" });
  };

  return async (name, args = {}) => {
    ready ??= init();
    await ready;
    const r = await post({
      jsonrpc: "2.0",
      id: ++id,
      method: "tools/call",
      params: { name, arguments: args },
    });
    if (r?.error) {
      throw new Error(`${name} 调用失败：${r.error.message}`);
    }
    const text = r?.result?.content?.[0]?.text ?? "";
    if (r?.result?.isError) {
      throw new Error(`${name} 报错：${text}`);
    }
    return JSON.parse(text);
  };
};

// ---------------------------------------------------------------- 数字

const median = (xs) => {
  if (!xs.length) {
    return null;
  }
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
};

/**
 * 把 runs_recent / machine_status 的结果整理成日报要用的全部数字。
 * 次数（总数、各工具、各客户端、各结果）来自服务端对整个时间段的统计，是准的；
 * 各工具的失败 / 被拦次数和耗时来自明细，明细最多 200 条，不全时 detailComplete=false。
 */
export const buildFacts = ({ runs, machine, from, to, complete = true }) => {
  const records = runs.records ?? [];
  const detailComplete = records.length >= runs.total;
  const tools = Object.entries(runs.byTool ?? {})
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([tool, total]) => {
      const mine = records.filter((r) => r.tool === tool);
      const ms = mine.map((r) => r.ms).filter((x) => typeof x === "number");
      // 直接给秒（保留 1 位小数）：模型写「1.4 秒」时，这个数字在数据里查得到
      const sec = (x) => (x == null ? null : Math.round(x / 100) / 10);
      return {
        tool,
        total,
        error: mine.filter((r) => r.outcome === "error").length,
        blocked: mine.filter((r) => r.outcome === "blocked").length,
        medianSec: sec(median(ms)),
        maxSec: ms.length ? sec(Math.max(...ms)) : null,
      };
    });
  const clients = Object.entries(runs.byClient ?? {})
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([client, total]) => ({ client, total }));
  const failures = records
    .filter((r) => r.outcome !== "ok")
    .slice(0, MAX_FAILURES_LISTED)
    .map((r) => ({
      time: beijingTime(new Date(r.at)),
      tool: r.tool,
      client: r.client,
      outcome: r.outcome,
      reason: (r.reason ?? "").replace(/\s+/g, " ").slice(0, 120),
    }));
  return {
    window: {
      day: beijingDate(from),
      from: beijingTime(from),
      to: beijingTime(to),
      hours: Math.round((to.getTime() - from.getTime()) / 3600_000),
      complete,
    },
    total: runs.total ?? 0,
    ok: runs.byOutcome?.ok ?? 0,
    error: runs.byOutcome?.error ?? 0,
    blocked: runs.byOutcome?.blocked ?? 0,
    tools,
    clients,
    detailComplete,
    detailCount: records.length,
    failures,
    machine: machine
      ? {
          state: machine.state,
          usedMinutes: Math.round((machine.usage?.usedSeconds ?? 0) / 60),
          limitMinutes: Math.round((machine.usage?.limitSeconds ?? 0) / 60),
        }
      : null,
  };
};

// ---------------------------------------------------------------- 摘要

const TOOL_NAMES = {
  board_read: "读白板",
  board_write: "写白板",
  board_layout: "重排白板",
  board_delete: "删条目",
  board_clear: "清空白板",
  code_write: "写代码",
  code_open: "打开文件",
  code_run: "跑代码",
  code_run_status: "查运行结果",
  editor_setup: "准备 VS Code",
  machine_status: "看机器状态",
  runs_recent: "查调用记录",
  font_list: "查字体",
  font_publish: "发布字体",
};

/** 「font_list（查字体）」；表里没有的工具只写一次英文名 */
const toolLabel = (tool) =>
  TOOL_NAMES[tool] ? `${tool}（${TOOL_NAMES[tool]}）` : tool;

/** 不用模型时的摘要：只说数据里有的事 */
export const plainSummary = (f) => {
  if (f.total === 0) {
    return "这一天没有任何调用。";
  }
  const top = f.tools[0];
  const lines = [
    `这一天共 ${f.total} 次调用：成功 ${f.ok} 次，失败 ${f.error} 次，被拦 ${f.blocked} 次。`,
    `用得最多的是 ${toolLabel(top.tool)}，${top.total} 次；来自 ${f.clients
      .map((c) => `${c.client} ${c.total} 次`)
      .join("、")}。`,
  ];
  if (f.blocked > 0) {
    lines.push(
      `被拦的 ${f.blocked} 次是服务端的闸门拦下的命令（机器 CPU 正忙，或命令一跑就收不回来），详见下面的列表。`,
    );
  }
  if (f.machine) {
    lines.push(
      `写日报时云端机器是 ${f.machine.state}，当时 UTC 当天已用 ${f.machine.usedMinutes} 分钟，额度 ${f.machine.limitMinutes} 分钟。`,
    );
  }
  return lines.join("\n\n");
};

/** 模型的文字里出现、但数据里没有的数字（编出来的）。按数值比，「09」和「9」算同一个 */
export const unknownNumbers = (text, facts) => {
  const nums = (s) => s.match(/\d+(?:\.\d+)?/g) ?? [];
  const allowed = new Set(nums(JSON.stringify(facts)).map(Number));
  return [...new Set(nums(text))].filter((n) => !allowed.has(Number(n)));
};

/** 模型偶尔还是会写 Markdown：去掉加粗、标题、列表符号和反引号 */
const plainText = (s) =>
  s
    .replace(/\*\*|__|`/g, "")
    .replace(/^#+\s*/gm, "")
    .replace(/^\s*[-*]\s+/gm, "")
    .trim();

const SYSTEM_PROMPT = `你是一个白板 MCP 服务的值班员，要写当天日报的「摘要」部分。
只能使用用户消息里 JSON 给出的数字和事实，不要推测、不要补充 JSON 里没有的信息（比如服务器负载、CPU 核数、网络情况，这些你都不知道）。
数字一律用阿拉伯数字，并且必须和 JSON 里的完全一样，不要自己换算百分比或平均值。
写 2～3 段中文纯文本，不用 Markdown（不要 **、#、列表符号），总共不超过 250 字。
第一段说这一天（window.day，北京时间 0 点到 24 点）的总体用量和结果；有失败或被拦的调用时，第二段说主要原因；
最后一句说云端机器的用量（如果有。machine 是写日报那一刻查的，不是统计那天的，要说「写日报时」）。`;

/**
 * MODEL_EXTRA_BODY：合并进请求的额外字段（JSON 对象），例如智谱关掉思考 {"thinking":{"type":"disabled"}}。
 * 没配是 {}，不是 JSON 对象返回 null。（和 api/_lib/agent.ts 的 extraBody 一样；
 * 这个脚本在 Actions 里只取 scripts/ 目录，不能引用 api/。）
 */
export const extraBody = (raw) => {
  if (!raw?.trim()) {
    return {};
  }
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value)
      ? value
      : null;
  } catch {
    return null;
  }
};

/** 用哪个模型服务：默认 AI Gateway；配了 MODEL_BASE_URL 就用它，密钥只认 MODEL_API_KEY */
export const modelEndpoint = (env) => {
  const base = (env.MODEL_BASE_URL || "").trim();
  const extra = extraBody(env.MODEL_EXTRA_BODY);
  return base
    ? {
        url: `${base.replace(/\/+$/, "")}/chat/completions`,
        key: (env.MODEL_API_KEY || "").trim(),
        keyName: "MODEL_API_KEY",
        extra,
      }
    : {
        url: GATEWAY_URL,
        key: env.AI_GATEWAY_API_KEY || "",
        keyName: "AI_GATEWAY_API_KEY",
        extra,
      };
};

/** 让模型把数字写成几段话；任何问题都抛出，由调用方改用 plainSummary */
export const modelSummary = async (
  facts,
  {
    url = GATEWAY_URL,
    key,
    model = DEFAULT_MODEL,
    extra = {},
    fetchImpl = fetch,
  },
) => {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      ...extra,
      model,
      temperature: 0.2,
      max_tokens: 800,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: JSON.stringify(facts) },
      ],
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    let type = "";
    try {
      const body = await res.json();
      type = body?.error?.type ?? body?.error?.code ?? "";
    } catch {
      // 不是 JSON 就只报状态码
    }
    throw new Error(`模型服务返回 ${res.status}${type ? `（${type}）` : ""}`);
  }
  const body = await res.json();
  const text = plainText(body?.choices?.[0]?.message?.content ?? "");
  if (!text) {
    throw new Error("模型没有返回文字");
  }
  const bad = unknownNumbers(text, facts);
  if (bad.length) {
    throw new Error(
      `模型写的段落里出现了数据里没有的数字：${bad.slice(0, 5).join("、")}`,
    );
  }
  return { text, model: body.model ?? model };
};

// ---------------------------------------------------------------- 报告

const cell = (v) =>
  String(v ?? "—")
    .replace(/\|/g, "\\|")
    .replace(/\s+/g, " ");

const OUTCOME = { ok: "成功", error: "失败", blocked: "被拦" };

export const renderReport = (facts, summary, meta) => {
  const out = [];
  out.push(`# 白板服务日报 · ${meta.date}`);
  out.push("");
  out.push(
    `统计区间：${facts.window.from} – ${facts.window.to}${NATURAL_DAY_MARK}`,
  );
  if (facts.window.complete === false) {
    out.push("");
    out.push(
      `⚠️ 这一天的调用记录可能不全：服务器只保留最近 ${MAX_RUNS} 条调用，查不到比这一天更早的记录。`,
    );
  }
  out.push("");
  out.push("## 摘要");
  out.push("");
  out.push(summary);
  out.push("");
  out.push("## 总数");
  out.push("");
  out.push("| 调用 | 成功 | 失败 | 被拦 |");
  out.push("| ---: | ---: | ---: | ---: |");
  out.push(
    `| ${facts.total} | ${facts.ok} | ${facts.error} | ${facts.blocked} |`,
  );
  if (facts.tools.length) {
    out.push("");
    out.push("## 各工具");
    out.push("");
    out.push("| 工具 | 次数 | 失败 | 被拦 | 耗时中位数 | 最长 |");
    out.push("| --- | ---: | ---: | ---: | ---: | ---: |");
    const sec = (x) => (x == null ? "—" : `${x.toFixed(1)} s`);
    for (const t of facts.tools) {
      out.push(
        `| ${cell(t.tool)} | ${t.total} | ${t.error} | ${t.blocked} | ${sec(
          t.medianSec,
        )} | ${sec(t.maxSec)} |`,
      );
    }
    if (!facts.detailComplete) {
      out.push("");
      out.push(
        `（失败、被拦、耗时三列只统计了最近 ${facts.detailCount} 条明细；次数一列是全部的）`,
      );
    }
    out.push("");
    out.push("## 各客户端");
    out.push("");
    out.push("| 客户端 | 次数 |");
    out.push("| --- | ---: |");
    for (const c of facts.clients) {
      out.push(`| ${cell(c.client)} | ${c.total} |`);
    }
  }
  if (facts.failures.length) {
    out.push("");
    out.push(`## 失败和被拦的调用（最近 ${facts.failures.length} 条）`);
    out.push("");
    out.push("| 时间 | 工具 | 客户端 | 结果 | 原因 |");
    out.push("| --- | --- | --- | --- | --- |");
    for (const f of facts.failures) {
      out.push(
        `| ${cell(f.time)} | ${cell(f.tool)} | ${cell(f.client)} | ${cell(
          OUTCOME[f.outcome] ?? f.outcome,
        )} | ${cell(f.reason)} |`,
      );
    }
  }
  out.push("");
  out.push("## 云端机器");
  out.push("");
  out.push(
    facts.machine
      ? `写日报时（${meta.generatedAt}）状态 ${facts.machine.state}；UTC 当天已用 ${facts.machine.usedMinutes} 分钟，额度 ${facts.machine.limitMinutes} 分钟。（机器用量只能查当天的，查不到统计那一天的）`
      : `没取到：${meta.machineError ?? "未知原因"}`,
  );
  out.push("");
  out.push("---");
  out.push("");
  out.push(
    `生成：${meta.generatedAt}（北京时间）· 数字由 scripts/nightly-report.mjs 计算 · 摘要：${meta.summarySource}`,
  );
  out.push("");
  return out.join("\n");
};

// ---------------------------------------------------------------- 主流程

/** 要写哪几天：最近 7 个过完的自然日里，文件缺了、或还是旧写法的；REPORT_DATE 只写那一天 */
export const daysToWrite = async ({ dir, now, only }) => {
  if (only) {
    dayWindow(only); // 检查格式
    return [only];
  }
  const days = [];
  for (const day of completedDays(now)) {
    const text = await readFile(path.join(dir, `${day}.md`), "utf8").catch(
      () => null,
    );
    if (!text?.includes(NATURAL_DAY_MARK)) {
      days.push(day);
    }
  }
  return days;
};

/** 写一天的日报 */
const writeDay = async ({ day, call, env, fetchImpl, dir, machine, meta }) => {
  const { from, to } = dayWindow(day);
  const runs = await call("runs_recent", {
    since: from.toISOString(),
    until: to.toISOString(),
    limit: MAX_RUNS,
    show: DETAIL_RUNS,
  });
  // 服务器按条数保留记录：比这一天更早的还在，这一天的才是全的
  const before = await call("runs_recent", {
    until: from.toISOString(),
    limit: MAX_RUNS,
    show: 0,
  });
  const complete = (before.total ?? 0) > 0;

  const facts = buildFacts({ runs, machine, from, to, complete });
  const warnings = [];
  if (!complete) {
    warnings.push(
      `${day} 的调用记录可能不全（服务器只保留最近 ${MAX_RUNS} 条）`,
    );
  }
  let summary = plainSummary(facts);
  let summarySource = "程序生成（没有调用，不用模型）";
  if (facts.total > 0) {
    const model = env.REPORT_MODEL || DEFAULT_MODEL;
    const endpoint = modelEndpoint(env);
    if (!endpoint.key) {
      summarySource = `程序生成（没有配置 ${endpoint.keyName}）`;
      warnings.push(`没有配置 ${endpoint.keyName}，摘要改用程序生成`);
    } else if (!endpoint.extra) {
      summarySource = "程序生成（MODEL_EXTRA_BODY 不是 JSON 对象）";
      warnings.push("MODEL_EXTRA_BODY 不是 JSON 对象，摘要改用程序生成");
    } else {
      try {
        const r = await modelSummary(facts, {
          url: endpoint.url,
          key: endpoint.key,
          model,
          extra: endpoint.extra,
          fetchImpl,
        });
        summary = r.text;
        summarySource = `${r.model} 根据上面的数字撰写，已核对其中每个数字都来自数据`;
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        summarySource = `程序生成（模型 ${model} 没用上：${why}）`;
        warnings.push(`摘要改用程序生成：${why}`);
      }
    }
  }

  const report = renderReport(facts, summary, {
    ...meta,
    date: day,
    summarySource,
  });
  const file = path.join(dir, `${day}.md`);
  await writeFile(file, report);
  return { day, file, facts, summarySource, warnings };
};

export const run = async ({ env = process.env, fetchImpl = fetch } = {}) => {
  if (!env.MCP_URL || !env.MCP_KEY) {
    throw new Error("缺少 MCP_URL 或 MCP_KEY");
  }
  const now = env.REPORT_NOW ? new Date(env.REPORT_NOW) : new Date();
  const dir = env.REPORT_DIR || "reports";
  await mkdir(dir, { recursive: true });
  const days = await daysToWrite({ dir, now, only: env.REPORT_DATE });
  if (!days.length) {
    return { written: [], warnings: [] };
  }

  const call = mcpClient({ url: env.MCP_URL, key: env.MCP_KEY, fetchImpl });
  let machine = null;
  let machineError;
  try {
    machine = await call("machine_status");
  } catch (e) {
    machineError = e instanceof Error ? e.message : String(e);
  }
  const meta = { generatedAt: beijingTime(new Date()), machineError };

  const written = [];
  for (const day of days) {
    written.push(
      await writeDay({ day, call, env, fetchImpl, dir, machine, meta }),
    );
  }
  return { written, warnings: written.flatMap((w) => w.warnings) };
};

// 命令行入口：结果打到标准输出，Actions 的运行日志里看得到
/* eslint-disable no-console */
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  run().then(
    ({ written, warnings }) => {
      if (!written.length) {
        console.log(`最近 ${LOOKBACK_DAYS} 天的日报都在，不用写`);
      }
      for (const { file, facts, summarySource } of written) {
        console.log(
          `写好了 ${file}：${facts.total} 次调用（成功 ${facts.ok}，失败 ${facts.error}，被拦 ${facts.blocked}）；摘要：${summarySource}`,
        );
      }
      for (const w of warnings) {
        // GitHub Actions 的注释语法：运行页面上标黄
        console.log(
          `${process.env.GITHUB_ACTIONS ? "::warning::" : "注意："}${w}`,
        );
      }
    },
    (e) => {
      console.error(`日报没写成：${e instanceof Error ? e.message : e}`);
      process.exitCode = 1;
    },
  );
}
/* eslint-enable no-console */
