/**
 * 夜间日报脚本：走真的 /api/mcp 处理链（钥匙校验 + MCP 协议 + runs_recent），内存存储，
 * 云端机器和 AI Gateway 都换成假的。
 */
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createMcpHandler, withMcpAuth } from "mcp-handler";

import { clientForKey } from "../api/_lib/auth.js";
import { sandboxStatus } from "../api/_lib/sandbox.js";
import {
  SERVER_INFO,
  SERVER_INSTRUCTIONS,
  registerBoardTools,
} from "../api/_lib/server.js";
import { memoryStore } from "../api/_lib/store.js";

import {
  NATURAL_DAY_MARK,
  beijingDate,
  completedDays,
  dayWindow,
  plainSummary,
  renderReport,
  run,
  unknownNumbers,
} from "./nightly-report.mjs";

import type { RunRecord, Store } from "../api/_lib/store.js";

vi.mock("../api/_lib/sandbox.js", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../api/_lib/sandbox.js")>();
  return { ...mod, exec: vi.fn(), sandboxStatus: vi.fn() };
});

const KEY = "actions-key-0123456789abcdef";
const MCP_URL = "https://board.test/api/mcp";
const GATEWAY = "https://ai-gateway.vercel.sh/v1/chat/completions";
// GitHub 晚跑：北京时间 12-10 03:24 才开始（12-14–12-21 实际都在 02:55–03:24）
const NOW = "2026-12-09T19:24:00.000Z";
const DAY = "2026-12-09";
const DAY_END = Date.parse("2026-12-10T00:00:00+08:00");

/** minutesAgo：离 12-10 北京 0 点多少分钟（负数 = 0 点以后） */
const rec = (minutesAgo: number, r: Partial<RunRecord>): RunRecord => ({
  at: new Date(DAY_END - minutesAgo * 60_000).toISOString(),
  tool: "board_write",
  client: "claude",
  outcome: "ok",
  ms: 400,
  ...r,
});

/** /api/mcp 的同一套处理链，只是存储换成内存的 */
const mcpEndpoint = (store: Store) =>
  withMcpAuth(
    createMcpHandler((server) => registerBoardTools(server, { store }), {
      serverInfo: SERVER_INFO,
      instructions: SERVER_INSTRUCTIONS,
    }),
    (_req, token) => {
      const clientId = clientForKey(token, `actions:${KEY}`);
      return clientId ? { token: token!, clientId, scopes: [] } : undefined;
    },
    { required: true },
  );

type ModelReply = { status?: number; body: unknown };

const setup = async (opts: {
  runs?: RunRecord[];
  model?: ModelReply;
  env?: Record<string, string>;
}) => {
  const store = memoryStore();
  for (const r of opts.runs ?? []) {
    await store.recordRun(r);
  }
  const endpoint = mcpEndpoint(store);
  const modelCalls: any[] = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    // 测试环境（jsdom）的 AbortSignal 和 Node 的 Request 不兼容，去掉超时信号
    const { signal: _signal, ...rest } = init;
    if (url === MCP_URL) {
      return endpoint(new Request(url, rest));
    }
    if (url === GATEWAY) {
      modelCalls.push(JSON.parse(String(rest.body)));
      const reply = opts.model ?? { status: 500, body: {} };
      return new Response(JSON.stringify(reply.body), {
        status: reply.status ?? 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  const dir = await mkdtemp(path.join(tmpdir(), "nightly-"));
  const env = {
    MCP_URL,
    MCP_KEY: KEY,
    AI_GATEWAY_API_KEY: "gateway-test-key",
    REPORT_NOW: NOW,
    REPORT_DIR: dir,
    REPORT_DATE: DAY,
    ...opts.env,
  };
  return {
    dir,
    modelCalls,
    run: () => run({ env, fetchImpl: fetchImpl as typeof fetch }),
  };
};

const RUNS = [
  rec(10, { tool: "code_run", ms: 1300 }),
  rec(20, { tool: "code_run", ms: 1500 }),
  rec(30, {
    tool: "code_run",
    outcome: "blocked",
    ms: 900,
    reason: "云端机器的 CPU 正忙（2 核配额用了 98%，阈值 85%）| yes (pid 1987)",
  }),
  rec(40, { tool: "board_write", client: "codex", ms: 300 }),
  rec(50, {
    tool: "board_write",
    client: "codex",
    outcome: "error",
    ms: 20,
    reason: "参数不对：items.0.text Required",
  }),
  rec(60, { tool: "board_read", client: "dialog", ms: 100 }),
  rec(-90, { tool: "board_read", ms: 100 }), // 12-10 01:30：不算 12-09
  rec(25 * 60, { tool: "board_read", ms: 100 }), // 12-08 23:00：不算，但说明 12-09 的记录是全的
];

/** 跑完只写了一天，返回那一天的结果 */
const one = async (t: { run: () => Promise<any> }) => {
  const r = await t.run();
  expect(r.written).toHaveLength(1);
  return { ...r.written[0], warnings: r.warnings };
};

const dirs: string[] = [];

beforeEach(() => {
  vi.mocked(sandboxStatus).mockResolvedValue({
    state: "stopped",
    usage: { usedSeconds: 892, limitSeconds: 10800 },
  });
});

afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

describe("nightly report", () => {
  it("counts one Beijing natural day and lets the model write the summary", async () => {
    const t = await setup({
      runs: RUNS,
      model: {
        body: {
          model: "anthropic/claude-haiku-5.5",
          choices: [
            {
              message: {
                content:
                  "**这一天**共 6 次调用，成功 4 次，失败 1 次，被拦 1 次。\n\n被拦的是 code_run。写日报时云端机器已用 15 分钟。",
              },
            },
          ],
        },
      },
    });
    dirs.push(t.dir);
    const { file, facts, warnings } = await one(t);

    expect(path.basename(file)).toBe("2026-12-09.md");
    expect(facts).toMatchObject({ total: 6, ok: 4, error: 1, blocked: 1 });
    expect(facts.tools[0]).toMatchObject({
      tool: "code_run",
      total: 3,
      blocked: 1,
      medianSec: 1.3,
      maxSec: 1.5,
    });
    expect(facts.clients).toEqual([
      { client: "claude", total: 3 },
      { client: "codex", total: 2 },
      { client: "dialog", total: 1 },
    ]);
    expect(facts.window).toMatchObject({
      day: DAY,
      from: "2026-12-09 00:00",
      to: "2026-12-10 00:00",
      hours: 24,
      complete: true,
    });
    expect(facts.machine).toEqual({
      state: "stopped",
      usedMinutes: 15,
      limitMinutes: 180,
    });
    expect(warnings).toEqual([]);

    // 模型只拿到算好的数字，没有别的
    expect(t.modelCalls).toHaveLength(1);
    expect(JSON.parse(t.modelCalls[0].messages[1].content)).toEqual(facts);

    const md = await readFile(file, "utf8");
    expect(md).toContain("# 白板服务日报 · 2026-12-09");
    expect(md).toContain(
      `统计区间：2026-12-09 00:00 – 2026-12-10 00:00${NATURAL_DAY_MARK}`,
    );
    expect(md).not.toContain("可能不全");
    expect(md).toContain("这一天共 6 次调用"); // 去掉了 Markdown 加粗
    expect(md).not.toContain("**");
    expect(md).toContain("| 6 | 4 | 1 | 1 |");
    expect(md).toContain("| code_run | 3 | 0 | 1 | 1.3 s | 1.5 s |");
    expect(md).toContain("98%，阈值 85%）\\| yes"); // 原因里的 | 转义了
    expect(md).toContain("摘要：anthropic/claude-haiku-5.5 根据上面的数字撰写");
  });

  it("drops the model's text when it contains a number that is not in the data", async () => {
    const t = await setup({
      runs: RUNS,
      model: {
        body: {
          choices: [
            {
              message: {
                content: "共 6 次调用，服务器 2 核 CPU 负载 11，需要扩容。",
              },
            },
          ],
        },
      },
    });
    dirs.push(t.dir);
    const { file, warnings } = await one(t);
    const md = await readFile(file, "utf8");
    expect(md).not.toContain("负载");
    expect(md).toContain(
      "这一天共 6 次调用：成功 4 次，失败 1 次，被拦 1 次。",
    );
    expect(warnings[0]).toContain("数据里没有的数字：11");
  });

  it("falls back to the plain summary when the gateway refuses", async () => {
    const t = await setup({
      runs: RUNS,
      model: {
        status: 403,
        body: { error: { type: "customer_verification_required" } },
      },
    });
    dirs.push(t.dir);
    const { file, warnings } = await one(t);
    expect(warnings[0]).toContain(
      "模型服务返回 403（customer_verification_required）",
    );
    const md = await readFile(file, "utf8");
    expect(md).toContain(
      "摘要：程序生成（模型 anthropic/claude-haiku-5.5 没用上",
    );
    expect(md).not.toContain("gateway-test-key");
  });

  it("does not call the model when there were no calls", async () => {
    const t = await setup({ runs: [rec(25 * 60, {})] });
    dirs.push(t.dir);
    const { file, warnings } = await one(t);
    expect(t.modelCalls).toHaveLength(0);
    expect(warnings).toEqual([]);
    const md = await readFile(file, "utf8");
    expect(md).toContain("这一天没有任何调用。");
    expect(md).not.toContain("## 各工具");
  });

  it("still writes the report when the machine status is unavailable", async () => {
    vi.mocked(sandboxStatus).mockRejectedValue(new Error("boom"));
    const t = await setup({ runs: RUNS, env: { AI_GATEWAY_API_KEY: "" } });
    dirs.push(t.dir);
    const { file, warnings } = await one(t);
    expect(warnings).toEqual(["没有配置 AI_GATEWAY_API_KEY，摘要改用程序生成"]);
    const md = await readFile(file, "utf8");
    expect(md).toContain("没取到：machine_status 报错：服务器内部错误");
  });

  it("uses another OpenAI-compatible service when MODEL_BASE_URL is set", async () => {
    const { modelEndpoint } = await import("./nightly-report.mjs");
    expect(
      modelEndpoint({
        MODEL_BASE_URL: "https://open.bigmodel.cn/api/paas/v4/",
        MODEL_API_KEY: "k",
        AI_GATEWAY_API_KEY: "gw",
      }),
    ).toEqual({
      url: "https://open.bigmodel.cn/api/paas/v4/chat/completions",
      key: "k",
      keyName: "MODEL_API_KEY",
      extra: {},
    });
    // 只配了地址：不会把 AI Gateway 的密钥发给别家
    expect(
      modelEndpoint({
        MODEL_BASE_URL: "https://x.example/v1",
        AI_GATEWAY_API_KEY: "gw",
      }).key,
    ).toBe("");
  });

  it("merges MODEL_EXTRA_BODY into the request without touching the core fields", async () => {
    const t = await setup({
      runs: RUNS,
      env: {
        MODEL_EXTRA_BODY:
          '{"thinking":{"type":"disabled"},"model":"other","max_tokens":1}',
      },
      model: {
        body: {
          model: "m",
          choices: [{ message: { content: "这一天共 6 次调用。" } }],
        },
      },
    });
    dirs.push(t.dir);
    const { warnings } = await one(t);
    expect(warnings).toEqual([]);
    expect(t.modelCalls[0]).toMatchObject({
      thinking: { type: "disabled" },
      model: "anthropic/claude-haiku-5.5",
      max_tokens: 800,
    });
  });

  it("does not call the model when MODEL_EXTRA_BODY is not a JSON object", async () => {
    const t = await setup({ runs: RUNS, env: { MODEL_EXTRA_BODY: "[1]" } });
    dirs.push(t.dir);
    const { warnings } = await one(t);
    expect(t.modelCalls).toHaveLength(0);
    expect(warnings).toEqual([
      "MODEL_EXTRA_BODY 不是 JSON 对象，摘要改用程序生成",
    ]);
  });

  it("backfills missing and old-style days, oldest first, and leaves new-style days alone", async () => {
    const t = await setup({
      runs: [
        rec(60, {}), // 12-09
        rec(3 * 24 * 60 - 60, { tool: "board_read" }), // 12-07
        rec(9 * 24 * 60, {}), // 12-01：让 12-03 起的记录都算全的
      ],
      env: { REPORT_DATE: "", AI_GATEWAY_API_KEY: "" },
    });
    dirs.push(t.dir);
    // 12-05 已经是新写法：不动；12-06 是旧写法（往前 24 小时）：重写
    await writeFile(
      path.join(t.dir, "2026-12-05.md"),
      `# 白板服务日报 · 2026-12-05\n\n统计区间：2026-12-05 00:00 – 2026-12-06 00:00${NATURAL_DAY_MARK}\n\n手写的，不该被覆盖\n`,
    );
    await writeFile(
      path.join(t.dir, "2026-12-06.md"),
      "统计区间：2026-12-05 23:00 – 2026-12-06 23:00（北京时间，24 小时）\n",
    );
    const { written } = await t.run();
    expect(written.map((w: any) => w.day)).toEqual([
      "2026-12-03",
      "2026-12-04",
      "2026-12-06",
      "2026-12-07",
      "2026-12-08",
      "2026-12-09",
    ]);
    expect(written.find((w: any) => w.day === "2026-12-07").facts.total).toBe(
      1,
    );
    expect(written.find((w: any) => w.day === "2026-12-09").facts.total).toBe(
      1,
    );
    expect(await readFile(path.join(t.dir, "2026-12-05.md"), "utf8")).toContain(
      "手写的",
    );
    expect(await readFile(path.join(t.dir, "2026-12-06.md"), "utf8")).toContain(
      `统计区间：2026-12-06 00:00 – 2026-12-07 00:00${NATURAL_DAY_MARK}`,
    );
    // 12-10 还没过完，不写
    expect(await readdir(t.dir)).not.toContain("2026-12-10.md");

    // 再跑一次：都在了，什么也不写
    const again = await t.run();
    expect(again.written).toEqual([]);
  });

  it("says the day may be incomplete when no earlier record is kept", async () => {
    const t = await setup({
      runs: [rec(60, {})],
      env: { AI_GATEWAY_API_KEY: "" },
    });
    dirs.push(t.dir);
    const { file, facts, warnings } = await one(t);
    expect(facts.window.complete).toBe(false);
    expect(warnings).toContain(
      "2026-12-09 的调用记录可能不全（服务器只保留最近 5000 条）",
    );
    expect(await readFile(file, "utf8")).toContain("这一天的调用记录可能不全");
  });

  it("fails loudly with a wrong MCP key", async () => {
    const t = await setup({ env: { MCP_KEY: "wrong-key-0123456789abcdef" } });
    dirs.push(t.dir);
    await expect(t.run()).rejects.toThrow("MCP 钥匙不对（401）");
  });
});

describe("helpers", () => {
  it("takes whole Beijing days", () => {
    const { from, to } = dayWindow("2026-12-09");
    expect(from.toISOString()).toBe("2026-12-08T16:00:00.000Z");
    expect(to.toISOString()).toBe("2026-12-09T16:00:00.000Z");
    expect(() => dayWindow("12-09")).toThrow();
    // 北京 12-10 03:24：过完的最近 3 天是 12-07、12-08、12-09
    expect(completedDays(new Date(NOW), 3)).toEqual([
      "2026-12-07",
      "2026-12-08",
      "2026-12-09",
    ]);
    // 北京 12-09 23:59：12-09 还没过完
    expect(completedDays(new Date("2026-12-09T15:59:00Z"), 1)).toEqual([
      "2026-12-08",
    ]);
  });

  it("names the file by the Beijing date", () => {
    expect(beijingDate(new Date("2026-12-09T15:59:00Z"))).toBe("2026-12-09");
    expect(beijingDate(new Date("2026-12-09T16:00:00Z"))).toBe("2026-12-10");
  });

  it("compares numbers by value", () => {
    const facts = { window: { from: "2026-12-09 09:05" }, n: 1.5 };
    expect(unknownNumbers("12 月 9 日 9 点 5 分，1.5 秒", facts)).toEqual([]);
    expect(unknownNumbers("负载 11，2.5 秒", facts)).toEqual(["11", "2.5"]);
  });

  it("renders an empty day without tables", () => {
    const facts = {
      window: { from: "a", to: "b", hours: 24 },
      total: 0,
      ok: 0,
      error: 0,
      blocked: 0,
      tools: [],
      clients: [],
      detailComplete: true,
      detailCount: 0,
      failures: [],
      machine: null,
    };
    const md = renderReport(facts, plainSummary(facts), {
      date: "2026-12-09",
      generatedAt: "2026-12-09 23:01",
      summarySource: "程序生成",
      machineError: "x",
    });
    expect(md).toContain("| 0 | 0 | 0 | 0 |");
    expect(md).toContain("没取到：x");
  });

  it("names the top tool once, with its Chinese name when known", () => {
    const facts = (tool: string) => ({
      window: { hours: 24 },
      total: 3,
      ok: 3,
      error: 0,
      blocked: 0,
      tools: [{ tool, total: 3 }],
      clients: [{ client: "claude", total: 3 }],
      failures: [],
      machine: null,
    });
    expect(plainSummary(facts("font_list"))).toContain(
      "用得最多的是 font_list（查字体），3 次",
    );
    expect(plainSummary(facts("new_tool"))).toContain(
      "用得最多的是 new_tool，3 次",
    );
  });
});
