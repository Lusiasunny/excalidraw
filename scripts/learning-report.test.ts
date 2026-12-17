/**
 * 学习报告和复盘脚本：走真的 /api/lesson（export、save-report、钥匙校验）和 /api/mcp（board_write），
 * 两边都用内存存储；模型换成假的。测试方案 5.2 第 16 条、5.4 节。
 */
import { createMcpHandler, withMcpAuth } from "mcp-handler";

import { handle } from "../api/lesson.js";
import { clientForKey } from "../api/_lib/auth.js";
import {
  SERVER_INFO,
  SERVER_INSTRUCTIONS,
  registerBoardTools,
} from "../api/_lib/server.js";
import { memoryStore } from "../api/_lib/store.js";
import { memoryTeacherStore } from "../api/_lib/teacher/store.js";

import {
  compare,
  dayBefore,
  lessonFacts,
  parseSuggestions,
  plainReport,
  readPlaybook,
  reviewEvidence,
  run,
  shortTitle,
  studentFacts,
} from "./learning-report.mjs";

const KEY = "actions-key-0123456789abcdef";
const MCP_URL = "https://board.test/api/mcp";
const LESSON_URL = "https://board.test/api/lesson";
const MODEL_URL = "https://model.test/v4/chat/completions";
const NOW = "2026-12-15T14:50:00.000Z"; // 北京时间 22:50
const TODAY = "2026-12-15";

const lessonDoc = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  v: 1,
  student: "s1",
  createdAt: Date.parse(NOW) - 3600_000,
  problem: {
    subject: "数学",
    text: "2. 如图，在 Rt△ABC 中，∠C = 90°，AC = 6，BC = 8，CD ⊥ AB 于点 D。求 CD 的长。",
    figure: null,
  },
  script: {
    answers: { 1: "$\\frac{24}{5}$" },
    pitfall: "忘记用面积法",
    steps: [
      {
        title: "求斜边AB的长度",
        beats: [
          {
            say: "先用勾股定理求 AB。",
            write: ["$AB=\\sqrt{AC^2+BC^2}$"],
            marks: [],
          },
        ],
      },
      {
        title: "计算AB的长度",
        beats: [{ say: "代入 6 和 8。", write: ["$AB=10$"], marks: [] }],
      },
      {
        title: "用面积法列等式",
        beats: [
          {
            say: "两种方法算面积，列等式。",
            write: ["$\\frac12 AC\\cdot BC=\\frac12 AB\\cdot CD$"],
            marks: [],
          },
        ],
      },
      {
        title: "解方程求CD",
        beats: [{ say: "解出 CD。", write: ["$CD=\\frac{24}{5}$"], marks: [] }],
      },
    ],
    tries: [],
    junk: [],
    redraft: false,
    repeated: 1,
  },
  figure: { program: "", how: "math", labels: [], errors: [], checks: [] },
  confidence: "verified",
  ...extra,
});

let clock = 0;
const ev = (
  kind: string,
  lesson: string,
  extra: Record<string, unknown> = {},
) => ({
  t: Date.parse(NOW) - 3600_000 + ++clock * 1000,
  kind,
  lesson,
  ...extra,
});

/** 今天：在第 3 步（面积法）打断 3 次，问了两次「为什么」；你来试第二次才对；切走标签页的暂停不算 */
const todayEvents = () => [
  ev("lesson_start", "lesa", { data: { subject: "数学", replay: false } }),
  ev("step_start", "lesa", { step: 0 }),
  ev("step_start", "lesa", { step: 1 }),
  ev("try_show", "lesa", { step: 1, data: { kind: "number" } }),
  ev("try_answer", "lesa", { step: 1, data: { ok: false, n: 1, ms: 8000 } }),
  ev("try_answer", "lesa", { step: 1, data: { ok: true, n: 2, ms: 15000 } }),
  ev("step_start", "lesa", { step: 2 }),
  ev("pause", "lesa", { step: 2, data: { via: "button" } }),
  ev("ask", "lesa", { step: 2, data: { q: "为什么可以这样？", chip: true } }),
  ev("resume", "lesa", { step: 2, data: { ms: 4000 } }),
  ev("pause", "lesa", { step: 2, data: { via: "ask_bar" } }),
  ev("ask", "lesa", { step: 2, data: { q: "为什么可以这样？", chip: true } }),
  ev("resume", "lesa", { step: 2, data: { ms: 4000 } }),
  ev("pause", "lesa", { step: 2, data: { via: "key" } }),
  ev("resume", "lesa", { step: 2, data: { ms: 2000 } }),
  ev("pause", "lesa", { step: 3, data: { via: "hidden" } }),
  ev("resume", "lesa", { step: 3, data: { ms: 9000 } }),
  ev("replay", "lesa", { step: 3 }),
  ev("finish", "lesa", { data: { ms: 300_000 } }),
];

/** 前 7 天里的一天：一道题，你来试第一次就对，20 秒 */
const weekEvents = () => [
  ev("lesson_start", "lesb", { data: { subject: "物理", replay: false } }),
  ev("try_show", "lesb", { step: 0, data: { kind: "number" } }),
  ev("try_answer", "lesb", { step: 0, data: { ok: true, n: 1, ms: 20000 } }),
  ev("finish", "lesb", { data: { ms: 240_000 } }),
];

type Reply = { status?: number; content: string };

const setup = (opts: {
  report?: Reply;
  review?: Reply;
  empty?: boolean;
  env?: Record<string, string>;
  /** 这些模型回 429（平台太忙） */
  busy?: string[];
  /** 当天还有一个自动化测试的学生 */
  testStudent?: boolean;
}) => {
  const teacher = memoryTeacherStore();
  if (!opts.empty) {
    teacher.data.set("lesson:lesa", lessonDoc("lesa"));
    teacher.data.set(
      "lesson:lesb",
      lessonDoc("lesb", { confidence: "unsure", figure: { how: "photo" } }),
    );
    teacher.data.set(`events:s1:${TODAY}`, todayEvents());
    teacher.data.set(
      `students:${TODAY}`,
      opts.testStudent ? ["s1", "e2e-m2d-1215"] : ["s1"],
    );
    if (opts.testStudent) {
      teacher.data.set(`events:e2e-m2d-1215:${TODAY}`, todayEvents());
    }
    const d = dayBefore(TODAY, 2);
    teacher.data.set(`events:s1:${d}`, weekEvents());
    teacher.data.set(`students:${d}`, ["s1"]);
  }
  const boards = memoryStore();
  const mcp = withMcpAuth(
    createMcpHandler(
      (server) => registerBoardTools(server, { store: boards }),
      {
        serverInfo: SERVER_INFO,
        instructions: SERVER_INSTRUCTIONS,
      },
    ),
    (_req, token) => {
      const clientId = clientForKey(token, `actions:${KEY}`);
      return clientId ? { token: token!, clientId, scopes: [] } : undefined;
    },
    { required: true },
  );
  const lessonEnv = {
    MCP_KEYS: `actions:${KEY}`,
    ...(opts.env?.TEACHER_EXPORT_CLIENTS
      ? { TEACHER_EXPORT_CLIENTS: opts.env.TEACHER_EXPORT_CLIENTS }
      : {}),
  };
  const calls = {
    report: 0,
    review: 0,
    lesson: [] as string[],
    models: [] as string[],
  };
  const fetchImpl = async (url: string, init: RequestInit) => {
    // jsdom 的 AbortSignal 和 Node 的 Request 不兼容，去掉超时信号
    const { signal: _signal, ...rest } = init;
    if (url === MCP_URL) {
      return mcp(new Request(url, rest));
    }
    if (url === LESSON_URL) {
      calls.lesson.push(JSON.parse(String(rest.body)).op);
      return handle(new Request(url, rest), { store: teacher, env: lessonEnv });
    }
    if (url === MODEL_URL) {
      const body = JSON.parse(String(rest.body));
      const isReview = body.messages[0].content.includes("教研员");
      calls[isReview ? "review" : "report"]++;
      calls.models.push(body.model);
      if (opts.busy?.includes(body.model)) {
        return new Response("{}", { status: 429 });
      }
      const r = (isReview ? opts.review : opts.report) ?? {
        status: 500,
        content: "",
      };
      return new Response(
        JSON.stringify({
          model: body.model,
          choices: [{ message: { content: r.content } }],
        }),
        {
          status: r.status ?? 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  const env = {
    MCP_URL,
    MCP_KEY: KEY,
    MODEL_BASE_URL: "https://model.test/v4",
    MODEL_API_KEY: "model-test-key",
    MODEL_EXTRA_BODY: '{"thinking":{"type":"disabled"}}',
    REPORT_MODEL: "glm-test",
    REPORT_NOW: NOW,
    ...opts.env,
  };
  return {
    teacher,
    boards,
    calls,
    run: () => run({ env, fetchImpl: fetchImpl as typeof fetch }),
  };
};

const GOOD_REVIEW = JSON.stringify({
  suggestions: [
    {
      hotspot: "h1",
      problem: "直接列了面积等式，没先说为什么要用面积法",
      change:
        "用面积法前先说为什么：斜边上的高不好直接求，同一个三角形面积用两种方法算，列等式就能求出高",
    },
    {
      hotspot: "h9",
      problem: "对不上的",
      change: "这一条的步骤不存在，要丢掉",
    },
  ],
});

describe("学习报告的事实", () => {
  it("打断、提问、你来试、行为都由程序算出来", () => {
    clock = 0;
    const f = lessonFacts(lessonDoc("lesa") as any, todayEvents());
    expect(f.title).toBe("在 Rt△ABC 中，∠C = 90°…");
    expect(f.finished).toBe(true);
    expect(f.minutes).toBe(5);
    // 切走标签页（hidden）的暂停不算打断；第 3 步暂停 3 次、提问 2 次 → 打断 3 次
    expect(f.interrupts).toEqual([
      {
        step: 3,
        title: "用面积法列等式",
        times: 3,
        asks: [
          { q: "为什么可以这样？", chip: true },
          { q: "为什么可以这样？", chip: true },
        ],
      },
    ]);
    expect(f.tries).toEqual([
      {
        step: 2,
        answers: 2,
        firstOk: false,
        ok: true,
        firstSec: 8,
        revealed: false,
      },
    ]);
    expect(f.replays).toBe(1);
  });

  it("和前 7 天比的结论由程序下", () => {
    expect(
      compare(
        {
          lessons: 1,
          answered: 1,
          firstOk: 0,
          medianSec: 8,
          interrupts: 3,
          tries: 1,
        },
        {
          lessons: 1,
          answered: 1,
          firstOk: 1,
          medianSec: 20,
          interrupts: 0,
          tries: 1,
        },
      ),
    ).toEqual([
      "「你来试」第一次作答比前 7 天快（今天 8 秒，前 7 天 20 秒）。",
      "第一次就答对的比例比前 7 天低（今天 0/1，前 7 天 1/1）。",
      "每道题打断得比前 7 天多（今天 1 道题打断 3 次，前 7 天 1 道题打断 0 次），说明有更多想问的地方。",
    ]);
    expect(compare({ lessons: 1 } as any, { lessons: 0 } as any)).toEqual([
      "前 7 天没有讲题记录，过几天就能看出变化。",
    ]);
  });

  it("程序写的报告：有题、打断的那一步、提问、对错和用时，行为不下结论", () => {
    clock = 0;
    const f = studentFacts({
      date: TODAY,
      today: { events: todayEvents(), lessons: [lessonDoc("lesa")] },
      week: [{ events: weekEvents(), lessons: [lessonDoc("lesb")] }],
    });
    const text = plainReport(f);
    expect(text).toContain("今天讲了 1 道题（数学 1 道）");
    expect(text).toContain(
      "在「用面积法列等式」这一步打断了 3 次，问的是「为什么可以这样？」（2 次）",
    );
    expect(text).toContain(
      "「你来试」答了 1 道，第一次就答对 0 道，第一次作答用时 8 秒",
    );
    expect(text).toContain("1 道题听完了 1 道");
    expect(text).toContain("没有点「看答案」");
    expect(text).toContain("重听了 1 次");
    expect(text).not.toMatch(/认真|懒|马虎/);
    expect(
      plainReport(
        studentFacts({
          date: TODAY,
          today: { events: [], lessons: [] },
          week: [],
        }),
      ),
    ).toBe("今天没有讲题。");
  });

  it("题目标题去掉公式符号和题号", () => {
    expect(shortTitle("3. 已知 $y=\\frac{1}{2}x+1$ 的图像")).toBe(
      "已知 y=1/2x+1 的图像",
    );
    expect(dayBefore("2026-12-01", 1)).toBe("2026-11-30");
  });
});

describe("复盘的证据", () => {
  it("某一步被打断 3 次、问的都是「为什么」：点到这一步，并附上原话", () => {
    clock = 0;
    const r = reviewEvidence([
      {
        events: todayEvents(),
        lessons: [
          lessonDoc("lesa"),
          lessonDoc("lesb", { confidence: "unsure", figure: { how: "photo" } }),
        ],
      },
    ]);
    expect(r.hotspots).toHaveLength(1);
    expect(r.hotspots[0]).toMatchObject({
      id: "h1",
      step: 3,
      title: "用面积法列等式",
      times: 3,
      questions: ["为什么可以这样？", "为什么可以这样？"],
    });
    expect(r.hotspots[0].beats[0].say).toBe("两种方法算面积，列等式。");
    expect(r.repeated).toEqual([{ q: "为什么可以这样？", times: 2 }]);
    expect(r.flagged.map((f: any) => f.why)).toEqual([
      expect.stringContaining("验算没通过"),
      expect.stringContaining("退回了学生的照片"),
    ]);
  });

  it("模型的建议只留对得上步骤的", () => {
    const hs = [{ id: "h1" }] as any;
    expect(
      parseSuggestions(`\`\`\`json\n${GOOD_REVIEW}\n\`\`\``, hs),
    ).toHaveLength(1);
    expect(() => parseSuggestions("没有 JSON", hs)).toThrow("没有给出 JSON");
    expect(() =>
      parseSuggestions(
        '{"suggestions":[{"hotspot":"h2","change":"对不上的建议很长很长"}]}',
        hs,
      ),
    ).toThrow("对上步骤");
  });

  it("讲法手册从 playbook.ts 里原样取出", async () => {
    const p = await readPlaybook("api/_lib/teacher/playbook.ts");
    expect(p).toMatch(/^讲法手册/);
    // v2 讲法手册不写 LaTeX：取出来的字里「$」这类符号原样保留
    expect(p).toContain("不要写 LaTeX，不要写 $ 和反斜杠");
    expect(await readPlaybook("no/such/file.ts")).toBeNull();
  });
});

describe("夜间任务", () => {
  it("写回报告、把复盘建议写到 teacher-review 白板", async () => {
    clock = 0;
    const t = setup({
      report: {
        content:
          "你今天讲了 1 道数学题「在Rt△ABC中，∠C=90°」，在「用面积法列等式」这一步打断了 3 次，问的是「为什么可以这样?」。「你来试」第一次作答没答对，用了 8 秒，比前 7 天的 20 秒快。",
      },
      review: { content: GOOD_REVIEW },
    });
    const r = await t.run();
    expect(r).toMatchObject({
      date: TODAY,
      students: 1,
      byModel: 1,
      warnings: [],
    });
    expect(r.review).toEqual({ hotspots: 1, suggestions: 1, written: true });
    // export 当天 + 前 7 天，再 save-report 一次
    expect(t.calls.lesson).toEqual([...Array(8).fill("export"), "save-report"]);

    const saved = (await t.teacher.getReport("s1", TODAY)) as any;
    expect(saved.text).toContain("打断了 3 次");
    expect(saved.facts.source).toBe("glm-test");
    expect(saved.facts.chips).toEqual([
      { label: "讲了", value: "1 道" },
      { label: "打断", value: "3 次" },
      { label: "你来试一次答对", value: "0/1" },
      { label: "作答用时", value: "8 秒" },
    ]);

    const board = await t.boards.readBoard("teacher-review");
    const list = board.items.find(
      (i: any) => i.id === "rv-20261215-list",
    ) as any;
    expect(board.items.find((i: any) => i.id === "rv-20261215")?.text).toBe(
      "讲题复盘 · 2026-12-15（待批准）",
    );
    expect(list.items[0]).toContain("建议 1：用面积法前先说为什么");
    expect(list.items[0]).toContain(
      "第 3 步「用面积法列等式」，打断 3 次，学生问：「为什么可以这样？」（2 次）",
    );
    expect(list.items.join("\n")).toContain(
      "当天反复出现的提问：「为什么可以这样？」2 次",
    );
    expect(list.items.join("\n")).not.toContain("h9");

    // 同一天重跑：覆盖同一个标题和列表，不会越积越多
    await t.run();
    expect((await t.boards.readBoard("teacher-review")).items).toHaveLength(2);
  });

  it("模型编了数字就用程序写的报告；复盘建议写不出就列证据给人看", async () => {
    clock = 0;
    const t = setup({
      report: { content: "你今天讲了 1 道题，正确率 50%。" },
      review: { content: "我觉得都挺好" },
    });
    const r = await t.run();
    expect(r.byModel).toBe(0);
    expect(r.warnings.join("\n")).toContain("出现了数据里没有的数字：50");
    expect(r.warnings.join("\n")).toContain("复盘：模型没写出建议");
    const saved = (await t.teacher.getReport("s1", TODAY)) as any;
    expect(saved.facts.source).toBe("program");
    expect(saved.text).toContain("今天讲了 1 道题");
    const list = (await t.boards.readBoard("teacher-review")).items.find(
      (i: any) => i.id === "rv-20261215-list",
    ) as any;
    expect(list.items[0]).toMatch(/^待人工看（模型没写出建议：/);
    expect(list.items[0]).toContain("打断 3 次");
  });

  it("模型漏了题目、打断的步骤或提问原话，就用程序写的报告（提示里不出现原话）", async () => {
    clock = 0;
    const t = setup({
      report: {
        content:
          "你今天讲了 1 道数学题，在第 3 步打断了 3 次。「你来试」第一次用了 8 秒。",
      },
      review: { content: GOOD_REVIEW },
    });
    const r = await t.run();
    expect(r.byModel).toBe(0);
    const w = r.warnings.join("\n");
    expect(w).toContain("漏了 3 项必须有的内容");
    expect(w).not.toContain("为什么可以这样");
    const saved = (await t.teacher.getReport("s1", TODAY)) as any;
    expect(saved.facts.source).toBe("program");
    expect(saved.text).toContain("问的是「为什么可以这样？」（2 次）");
  });

  it("模型服务出错不挡报告；写了评价词也不用", async () => {
    clock = 0;
    const t = setup({
      report: { content: "你今天很认真，讲了 1 道题。" },
      review: { status: 503, content: "" },
    });
    const r = await t.run();
    expect(r.warnings.join("\n")).toContain("写了评价词");
    expect(r.warnings.join("\n")).toContain("模型服务返回 503");
    expect(t.calls.review).toBe(2); // 503 等一会儿重试一次
    expect(((await t.teacher.getReport("s1", TODAY)) as any).facts.source).toBe(
      "program",
    );
  }, 20_000);

  it("模型列表：收费的回 429 就换下一个", async () => {
    clock = 0;
    const t = setup({
      report: {
        content:
          "你今天讲了 1 道题「在 Rt△ABC 中，∠C = 90°」，在「用面积法列等式」这一步打断了 3 次，问的是「为什么可以这样？」。「你来试」第一次没答对，用了 8 秒。",
      },
      review: { content: GOOD_REVIEW },
      busy: ["glm-paid"],
      env: { TEACHER_REPORT_MODEL: "glm-paid, glm-free" },
    });
    const r = await t.run();
    expect(r.byModel).toBe(1);
    expect(r.review.suggestions).toBe(1);
    expect(t.calls.models).toEqual([
      "glm-paid",
      "glm-free",
      "glm-paid",
      "glm-free",
    ]);
    expect(((await t.teacher.getReport("s1", TODAY)) as any).facts.source).toBe(
      "glm-free",
    );
  });

  it("当天没人讲题：不调模型、不写白板", async () => {
    const t = setup({ empty: true });
    const r = await t.run();
    expect(r).toMatchObject({ students: 0, review: { written: false } });
    expect(t.calls).toEqual({
      report: 0,
      review: 0,
      lesson: ["export"],
      models: [],
    });
    expect((await t.boards.readBoard("teacher-review")).items).toHaveLength(0);
  });

  it("自动化测试的学生（e2e-）默认不写报告；TEACHER_STUDENTS 指定时只写对得上的", async () => {
    // 这条只看挑学生，不用模型（程序写报告）
    const noModel = { MODEL_API_KEY: "" };
    const t = setup({ testStudent: true, env: noModel });
    expect((await t.run()).students).toBe(1);
    expect(await t.teacher.getReport("s1", TODAY)).toBeTruthy();
    expect(await t.teacher.getReport("e2e-m2d-1215", TODAY)).toBeNull();

    const only = setup({
      testStudent: true,
      env: { ...noModel, TEACHER_STUDENTS: "^e2e-" },
    });
    expect((await only.run()).students).toBe(1);
    expect(await only.teacher.getReport("s1", TODAY)).toBeNull();
    expect(await only.teacher.getReport("e2e-m2d-1215", TODAY)).toBeTruthy();
  });

  it("讲题接口不认这把钥匙（客户端不在 TEACHER_EXPORT_CLIENTS 里）就报错", async () => {
    const t = setup({ env: { TEACHER_EXPORT_CLIENTS: "claude" } });
    await expect(t.run()).rejects.toThrow("401");
  });
});
