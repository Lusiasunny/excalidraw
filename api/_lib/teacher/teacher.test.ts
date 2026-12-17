/**
 * 讲题后端的单测：模型换成假的（按提示词认出是识题、解题、画图还是问答，回实测录下来的真实输出），
 * 存储用内存版。真模型的全流程测试见《测试方案》第 5 节（scripts/teacher-live.mjs）。
 */
import fs from "node:fs";
import path from "node:path";

import { REFERENCE } from "../../../board-core/figure/__fixtures__/reference.js";
import recognized from "../../../board-core/lesson/__fixtures__/recognized.json";
import scripts from "../../../board-core/lesson/__fixtures__/scripts.json";
import {
  looksOffTopic,
  parseAnswer,
} from "../../../board-core/lesson/answer.js";
import { numericValue } from "../../../board-core/lesson/verify.js";
import { qaAsk } from "../../../board-core/lesson/qa.js";
import { methodOf } from "../../../board-core/lesson/recap.js";
import { buildFigure } from "../../../board-core/figure/index.js";
import { handle, handleGet } from "../../lesson.js";

import { checkInvite, signInvite } from "./invite.js";
import { callModels, ModelError } from "./models.js";
import { planLesson, recognize } from "./plan.js";
import { cnDate, memoryTeacherStore } from "./store.js";

import type { LessonDoc } from "../../lesson.js";
import type { Fetch, ModelEndpoint } from "./models.js";
import type { PlanEvent, Recognized } from "./plan.js";

const EXCALIFONT = path.resolve(
  __dirname,
  "../../../packages/excalidraw/fonts/Excalifont",
);
const R = recognized as unknown as Record<string, Recognized>;
const S = scripts as Record<string, Record<string, string>>;
const EP: ModelEndpoint = {
  url: "https://model.test/v4/chat/completions",
  key: "test-key",
};

type Kind =
  | "recognize"
  | "solve"
  | "figure"
  | "choice"
  | "ask"
  | "judge"
  | "hand"
  | "askimg"
  | "similar";
type Reply = string | { status: number };
type Handler = (o: {
  model: string;
  prompt: string;
  first: string;
  n: number;
}) => Reply;

/** 同类题：AC = 5，BC = 12，CD = 60/13（验算能过） */
const SIMILAR_OK = [
  "题：如图，在 Rt△ABC 中，∠C = 90°，AC = 5，BC = 12，CD ⊥ AB 于点 D。求 CD 的长。",
  "答：CD = 60/13",
  "同：60/13｜4又8/13",
  "法：等面积法",
  "解：AB = √(25 + 144) = 13",
  "解：S = ½ × 5 × 12 = 30",
  "解：CD = 2 × 30 ÷ 13 = 60/13",
  "评：对了！和刚才那道一样。",
  "图：点 C 0 0",
  "图：点 A 5 0",
  "图：点 B 0 12",
  "图：线段 A B",
  "图：线段 B C",
  "图：线段 A C",
].join("\n");

/** 假模型：按第一条消息认出是哪种调用 */
const fakeModels = (id: string, over: Partial<Record<Kind, Handler>> = {}) => {
  const calls: {
    kind: Kind;
    model: string;
    thinking?: unknown;
    prompt: string;
  }[] = [];
  const count: Record<string, number> = {};
  const defaults: Record<Kind, Handler> = {
    recognize: () => JSON.stringify(R[id]),
    solve: ({ model }) => (model === "glm-4.6v" ? S["46v"][id] : S.r1[id]),
    figure: () => REFERENCE[id].program,
    choice: () => "{}",
    ask: () =>
      "步：2\n说：CD 是斜边上的高。\n说：用面积算两遍就能求出来。\n卡：½ × AC × BC = ½ × AB × CD\n标：荧光 CD",
    judge: () => "对",
    hand: () => "CD = 4.8",
    askimg: () => "图里写着 CD = 24 ÷ 10 = 2.4",
    similar: () => SIMILAR_OK,
  };
  const text = (c: unknown) =>
    typeof c === "string"
      ? c
      : (c as { text?: string }[]).map((x) => x.text ?? "").join("");
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const first = text(body.messages[0].content);
    const prompt = text(body.messages[body.messages.length - 1].content);
    const kind: Kind = first.startsWith("这是一张学生拍的")
      ? "recognize"
      : first.startsWith("这是一个初中生在白板上手写")
      ? "hand"
      : first.startsWith("这是一个初中生提问时附的一张图")
      ? "askimg"
      : first.startsWith("你在判断一个初中生")
      ? "judge"
      : first.startsWith("你是初中数理化老师，给刚讲完一道题的学生出一道同类题")
      ? "similar"
      : first.startsWith("你是初中老师，正在给")
      ? "ask"
      : first.includes("「你来试」的选择题")
      ? "choice"
      : first.startsWith("下面是一道初中")
      ? "figure"
      : "solve";
    calls.push({ kind, model: body.model, thinking: body.thinking, prompt });
    const key = `${kind}:${body.model}`;
    count[key] = (count[key] ?? 0) + 1;
    const reply = (over[kind] ?? defaults[kind])({
      model: body.model,
      prompt,
      first,
      n: count[key],
    });
    if (typeof reply !== "string") {
      return new Response(JSON.stringify({ error: { code: "1305" } }), {
        status: reply.status,
      });
    }
    return Response.json({ choices: [{ message: { content: reply } }] });
  }) as unknown as Fetch;
  return { fetchImpl, calls };
};

const ctxFor = (fetchImpl: Fetch, events: PlanEvent[] = []) => ({
  ep: EP,
  deadline: Date.now() + 110_000,
  fetchImpl,
  emit: (e: PlanEvent) => events.push(e),
});

// ─────────────────────────── 邀请口令 ───────────────────────────

describe("邀请口令", () => {
  const secret = "s".repeat(24);
  it("签出来的能认出学生，改一个字就不认", () => {
    const t = signInvite("xiaoming", secret);
    expect(checkInvite(t, secret)).toBe("xiaoming");
    expect(
      checkInvite(t.slice(0, -1) + (t.endsWith("A") ? "B" : "A"), secret),
    ).toBeNull();
    expect(checkInvite(t.replace("xiaoming", "xiaohong"), secret)).toBeNull();
    expect(checkInvite(t, "x".repeat(24))).toBeNull();
  });
  it("没有密钥、空口令、坏学生名都不认", () => {
    expect(checkInvite(signInvite("xiaoming", secret), "")).toBeNull();
    expect(checkInvite(undefined, secret)).toBeNull();
    expect(checkInvite(".abc", secret)).toBeNull();
    expect(checkInvite(signInvite("Xiao Ming", secret), secret)).toBeNull();
  });
});

// ─────────────────────────── 调模型 ───────────────────────────

describe("callModels", () => {
  it("前一个 429 就换下一个，思考开关照传", async () => {
    const { fetchImpl, calls } = fakeModels("M2", {
      ask: ({ model }) =>
        model === "glm-4.5-air" ? { status: 429 } : "说：好",
    });
    const r = await callModels(
      EP,
      [
        { model: "glm-4.5-air", thinking: false },
        { model: "glm-4.7-flash", thinking: true },
      ],
      [{ role: "user", content: "你是初中老师，正在给学生讲" }],
      { deadline: Date.now() + 30_000, timeoutMs: 10_000, fetchImpl },
    );
    expect(r.model).toBe("glm-4.7-flash");
    expect(calls.map((c) => c.thinking)).toEqual([
      { type: "disabled" },
      { type: "enabled" },
    ]);
  });
  it("都不行就抛 ModelError，带最后一个的状态", async () => {
    const { fetchImpl } = fakeModels("M2", { ask: () => ({ status: 429 }) });
    await expect(
      callModels(
        EP,
        [{ model: "a" }, { model: "b" }],
        [{ role: "user", content: "你是初中老师，正在给学生讲" }],
        {
          deadline: Date.now() + 30_000,
          timeoutMs: 10_000,
          fetchImpl,
        },
      ),
    ).rejects.toMatchObject({ status: 429 });
  });
});

// ─────────────────────────── 识题 ───────────────────────────

describe("识题", () => {
  it("用 glm-4.6v（关思考）读出题目", async () => {
    const { fetchImpl, calls } = fakeModels("M1");
    const r = await recognize("data:image/jpeg;base64,AAAA", ctxFor(fetchImpl));
    expect(r.problem.subject).toBe("数学");
    expect(r.problem.text).toContain("y = x² + bx + c");
    expect(r.problem.figure?.labels?.map((l) => l.text)).toContain("D");
    expect(calls[0]).toMatchObject({
      model: "glm-4.6v",
      thinking: { type: "disabled" },
    });
  });
  it("JSON 里夹了解释、代码块也能读；两次都读不出来就 422", async () => {
    const { fetchImpl } = fakeModels("P3", {
      recognize: () =>
        `好的，结果如下：\n\`\`\`json\n${JSON.stringify(R.P3)}\n\`\`\``,
    });
    expect(
      (await recognize("data:image/jpeg;base64,AAAA", ctxFor(fetchImpl)))
        .problem.subject,
    ).toBe("物理");
    const bad = fakeModels("P3", { recognize: () => "看不清" });
    await expect(
      recognize("data:image/jpeg;base64,AAAA", ctxFor(bad.fetchImpl)),
    ).rejects.toMatchObject({
      status: 422,
    });
    // 读不出来时马上重读，不等第二份的等待时间；只重读一次
    expect(bad.calls.filter((c) => c.kind === "recognize")).toHaveLength(2);
  });
  it("第一份请求慢（12-15 实测 35 秒）：等一会儿再发一份，用先回来的，慢的那份取消", async () => {
    const { fetchImpl: fast } = fakeModels("M3");
    let n = 0;
    let firstAborted = false;
    const fetchImpl = ((url: string, init: RequestInit) => {
      n++;
      if (n > 1) {
        return fast(url, init);
      }
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener("abort", () => {
          firstAborted = true;
          reject(new Error("aborted"));
        });
      });
    }) as unknown as Fetch;
    const t0 = Date.now();
    const r = await recognize("data:image/jpeg;base64,AAAA", {
      ...ctxFor(fetchImpl),
      hedgeMs: 30,
    });
    // 题号「3.」去掉（板上不写题号）
    expect(r.problem.text).toBe(R.M3.text.trim().replace(/^3\.\s*/, ""));
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(n).toBe(2);
    expect(firstAborted).toBe(true);
  });
  it("模型都忙（429）不多发一份，直接报错", async () => {
    const { fetchImpl, calls } = fakeModels("M1", {
      recognize: () => ({ status: 429 }),
    });
    await expect(
      recognize("data:image/jpeg;base64,AAAA", ctxFor(fetchImpl)),
    ).rejects.toMatchObject({ status: 429 });
    // 列表里两个模型各一次（前一个 429 换下一个），没有第二份
    expect(calls.map((c) => c.model)).toEqual([
      "glm-4.6v",
      "glm-4.1v-thinking-flash",
    ]);
  });
});

// ─────────────────────────── 备课 ───────────────────────────

describe("备课（10 道题，假模型回实测录下的输出）", () => {
  for (const id of Object.keys(R)) {
    it(`${id}：脚本 2–6 步、每问有答案、图按规则走`, async () => {
      const events: PlanEvent[] = [];
      const { fetchImpl, calls } = fakeModels(id);
      const plan = await planLesson(R[id], ctxFor(fetchImpl, events));
      expect(plan.script.steps.length).toBeGreaterThanOrEqual(2);
      expect(plan.script.steps.length).toBeLessThanOrEqual(6);
      expect(Object.keys(plan.script.answers).length).toBeGreaterThan(0);
      const expectHow =
        { M: "math", P1: "model", P3: "model" }[id[0] === "M" ? "M" : id] ??
        "rule";
      expect(plan.figure.how).toBe(expectHow);
      expect(plan.figure.errors).toEqual([]);
      expect(
        buildFigure(plan.figure.program, { labels: plan.figure.labels }).errors,
      ).toEqual([]);
      // 规则画的图不调画图模型
      expect(calls.some((c) => c.kind === "figure")).toBe(expectHow !== "rule");
      // 图先回、脚本后回
      expect(events.filter((e) => e.type === "figure")).toHaveLength(1);
      expect(events[0]).toEqual({ type: "status", text: "老师在解题" });
    });
  }

  it("M2：CD = 4.8，和图上量的一致；标注挂到图上的名字", async () => {
    const { fetchImpl } = fakeModels("M2");
    const plan = await planLesson(R.M2, ctxFor(fetchImpl));
    expect(numericValue(plan.script.answers[1])).toBeCloseTo(4.8, 6);
    expect(plan.confidence).toBe("verified");
    expect(plan.issues.filter((i) => i.kind === "图不一致")).toEqual([]);
    expect(plan.figure.checks.map((c) => c.what)).toEqual(
      expect.arrayContaining(["∠ACB=90°"]),
    );
    const marks = plan.script.steps.flatMap((s) =>
      s.beats.flatMap((b) => b.marks),
    );
    expect(marks.length).toBeGreaterThan(0);
    expect(plan.tryIt).not.toBeNull();
  });

  it("免费模型算错（验算不过）就用 glm-4.6v 的", async () => {
    const { fetchImpl } = fakeModels("M2", {
      solve: ({ model }) =>
        model === "glm-4.6v" ? S["46v"].M2 : S["46v"].M2.replace(/24/g, "26"),
    });
    const plan = await planLesson(R.M2, ctxFor(fetchImpl));
    expect(plan.models.solve).toBe("glm-4.6v");
    expect(numericValue(plan.script.answers[1])).toBeCloseTo(4.8, 6);
  });

  it("v2：不再另调模型出选择题（问由解题模型写好，没写够程序挖空）", async () => {
    const { fetchImpl, calls } = fakeModels("P4");
    const plan = await planLesson(R.P4, ctxFor(fetchImpl));
    expect(calls.some((c) => c.kind === "choice")).toBe(false);
    expect(plan.tryIt?.kind).not.toBe("choice");
  });

  it("免费模型卡住、同一行连着写：流式读到一半就停，用 glm-4.6v 的", async () => {
    const loop = `答案（1）：2 V\n第1步：看电路\n说：先看电路。\n${"写：R₂ = 10 Ω\n".repeat(
      200,
    )}`;
    const calls: string[] = [];
    let streamedChars = 0;
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push(`${body.model}${body.stream ? " stream" : ""}`);
      const first = String(body.messages[0].content);
      if (!first.startsWith("你是初中")) {
        return Response.json({
          choices: [
            {
              message: {
                content: first.startsWith("下面是一道初中物理")
                  ? REFERENCE.P3.program
                  : "{}",
              },
            },
          ],
        });
      }
      const text = body.model === "glm-4.6v" ? S["46v"].P3 : loop;
      const chunks = text.match(/[\s\S]{1,50}/g)!;
      const stream = new ReadableStream({
        pull(c) {
          const x = chunks.shift();
          if (x === undefined) {
            c.close();
            return;
          }
          if (body.model !== "glm-4.6v") {
            streamedChars += x.length;
          }
          c.enqueue(
            new TextEncoder().encode(
              `data: ${JSON.stringify({
                choices: [{ delta: { content: x } }],
              })}\n\n`,
            ),
          );
        },
      });
      return new Response(stream, {
        headers: { "content-type": "text/event-stream" },
      });
    }) as unknown as Fetch;
    const plan = await planLesson(R.P3, ctxFor(fetchImpl));
    expect(plan.models.solve).toBe("glm-4.6v");
    expect(plan.notes.join()).toContain("卡住了");
    expect(streamedChars).toBeLessThan(loop.length / 2);
    expect(calls).toContain("glm-4.1v-thinking-flash stream");
  });

  it("两份都通过验算：用 glm-4.6v 的（全流程第 3 轮免费模型把 M1 的范围答反，验算查不出）", async () => {
    const { fetchImpl } = fakeModels("M1", {
      solve: ({ model }) =>
        model === "glm-4.6v"
          ? S["46v"].M1
          : S["46v"].M1.replace(/-1\s*<\s*x\s*<\s*3/g, "x<-1 或 x>3"),
    });
    const plan = await planLesson(R.M1, ctxFor(fetchImpl));
    expect(plan.models.solve).toBe("glm-4.6v");
  });

  it("glm-4.6v 回 429：用免费模型的", async () => {
    const { fetchImpl } = fakeModels("P2", {
      solve: ({ model }) => (model === "glm-4.6v" ? { status: 429 } : S.r1.P2),
    });
    const plan = await planLesson(R.P2, ctxFor(fetchImpl));
    expect(plan.models.solve).toBe("glm-4.1v-thinking-flash");
  });

  it("两个都解不出：抛 ModelError（页面显示「再试一次」）", async () => {
    const { fetchImpl } = fakeModels("P2", { solve: () => ({ status: 429 }) });
    await expect(planLesson(R.P2, ctxFor(fetchImpl))).rejects.toBeInstanceOf(
      ModelError,
    );
  });

  it("图程序两次都过不了检查：退回到用照片，脚本照样讲", async () => {
    const { fetchImpl, calls } = fakeModels("M2", {
      figure: () => "点 A 0 0\n线段 A B",
    });
    const plan = await planLesson(R.M2, ctxFor(fetchImpl));
    expect(plan.figure.how).toBe("photo");
    expect(plan.figure.errors.join()).toContain("B");
    expect(calls.filter((c) => c.kind === "figure")).toHaveLength(2);
    expect(calls.filter((c) => c.kind === "figure")[1].prompt).toContain(
      "程序检查图程序时发现",
    );
    expect(plan.script.steps.length).toBeGreaterThanOrEqual(2);
  });

  it("第一次图程序有错，改一次就过", async () => {
    const { fetchImpl } = fakeModels("M2", {
      figure: ({ n }) =>
        n === 1 ? "点 A 0 0\n线段 A B" : REFERENCE.M2.program,
    });
    const plan = await planLesson(R.M2, ctxFor(fetchImpl));
    expect(plan.figure.how).toBe("math");
  });

  it("图和题目对不上（12-15 M4：∠ABC=30° 画在了 A 处）：圆上的点程序自己挪对，不再调模型", async () => {
    const bad =
      "点 B 0 0\n点 A 6 0\n点 O 中点 A B\n点 C 圆上 O r=3 角=120\n线段 A B\n线段 A C\n线段 B C\n长 A C 3\n角 A B C 30";
    const { fetchImpl, calls } = fakeModels("M4", {
      figure: ({ n }) => (n === 1 ? bad : REFERENCE.M4.program),
    });
    const plan = await planLesson(R.M4, ctxFor(fetchImpl));
    expect(calls.filter((c) => c.kind === "figure")).toHaveLength(1);
    expect(plan.figure.how).toBe("math");
    expect(plan.figure.program).toContain("点 C 圆上 O r=3 角=60");
    expect(plan.notes.join()).toContain(
      "图上按题目的角挪了点：C（按 ∠ABC=30°）",
    );
  });

  it("图和题目对不上、程序挪不了（点是自己写的坐标）：发回去改，用改好的", async () => {
    const bad =
      "点 B 0 0\n点 A 6 0\n点 C 1.5 2.598\n点 O 中点 A B\n圆 O r=3\n线段 A B\n线段 A C\n线段 B C\n长 A C 3\n角 A B C 30";
    const { fetchImpl, calls } = fakeModels("M4", {
      figure: ({ n }) => (n === 1 ? bad : REFERENCE.M4.program),
    });
    const plan = await planLesson(R.M4, ctxFor(fetchImpl));
    const figs = calls.filter((c) => c.kind === "figure");
    expect(figs).toHaveLength(2);
    expect(figs[1].prompt).toContain("题目说 ∠ABC=30°（顶点是 B）");
    expect(figs[1].prompt).toContain("写「角 B A C 30」");
    expect(figs[1].prompt).toContain("不要为了凑答案加「长」");
    expect(plan.figure.how).toBe("math");
    expect(plan.figure.program).toBe(REFERENCE.M4.program);
  });

  it("函数图里模型自己连的线段删掉；画图时知道讲解的步骤（点 P 写在讲到它的那一步）", async () => {
    const { fetchImpl, calls } = fakeModels("M1", {
      figure: () => `${REFERENCE.M1.program}\n线段 A C\n线段 B D`,
    });
    const plan = await planLesson(R.M1, ctxFor(fetchImpl));
    expect(plan.figure.program).not.toContain("线段 A C");
    expect(plan.notes.join()).toContain("去掉题目没说的线段：AC、BD");
    const fig = calls.find((c) => c.kind === "figure")!;
    expect(fig.prompt).toContain("讲解的步骤：第1步");
    expect(fig.prompt).toContain("点 P 2 1 第3步");
  });

  it("规则画的图解题前就画好：解题提示词里列出图上的名字（C2 的「气体流向」）", async () => {
    const { fetchImpl, calls } = fakeModels("C2");
    await planLesson(R.C2, ctxFor(fetchImpl));
    const solve = calls.find((c) => c.kind === "solve")!;
    expect(solve.prompt).toContain("气体流向");
    expect(solve.prompt).toContain("长颈漏斗下端");
    const m = fakeModels("M1");
    await planLesson(R.M1, ctxFor(m.fetchImpl));
    expect(m.calls.find((c) => c.kind === "solve")!.prompt).toContain(
      "x轴下方",
    );
  });
});

// ─────────────────────────── 问答 ───────────────────────────

describe("打断提问的回答", () => {
  const anchors = buildFigure(REFERENCE.M2.program).anchors;
  it("说、卡、标分开；标的名字要对上图", () => {
    const a = parseAnswer("说：CD 是高。\n卡：面积法\n标：荧光 CD", anchors);
    expect(a).toEqual({
      say: ["CD 是高。"],
      card: ["面积法"],
      mark: { act: "荧光", on: "CD", text: undefined, from: "model" },
      offTopic: false,
    });
    expect(parseAnswer("说：好\n标：圈 E", anchors).mark).toBeNull();
  });
  it("几条写在同一行也分开（12-18 预览上真模型的输出）", () => {
    const a = parseAnswer(
      "步：1\n说：两条直角边知道了，用勾股定理。 卡：勾股定理：斜边² = 直角边₁² + 直角边₂² 卡：AB² = 6² + 8² = 36 + 64 = 100 卡：AB = √100 = 10",
      anchors,
    );
    expect(a.say).toEqual(["两条直角边知道了，用勾股定理。"]);
    expect(a.card).toEqual([
      "勾股定理：斜边² = 直角边₁² + 直角边₂²",
      "AB² = 6² + 8² = 36 + 64 = 100",
      "AB = √100 = 10",
    ]);
    // 行中间没有空格的「…定理：…」不拆
    expect(parseAnswer("卡：勾股定理：a² + b² = c²").card).toEqual([
      "勾股定理：a² + b² = c²",
    ]);
  });
  it("「卡：卡：」重复标签、句号后紧跟标签、列表符号开头：卡上不留「卡：」（12-18 预览 M3）", () => {
    expect(
      parseAnswer("卡：卡：这道题第2步用的是直角三角形的面积公式").card,
    ).toEqual(["这道题第2步用的是直角三角形的面积公式"]);
    const a = parseAnswer(
      "说：OA 和 OB 是两条直角边。卡：S = OA×OB÷2\n- 卡：OA = 2，OB = 4",
    );
    expect(a.say).toEqual(["OA 和 OB 是两条直角边。"]);
    expect(a.card).toEqual(["S = OA×OB÷2", "OA = 2，OB = 4"]);
    expect(parseAnswer("**卡**：AB = 10").card).toEqual(["AB = 10"]);
    expect(parseAnswer("> 卡：重心在几何中心").card).toEqual([
      "重心在几何中心",
    ]);
    expect(parseAnswer("\u200b卡：竖直向下").card).toEqual(["竖直向下"]);
  });
  it("没按格式写：整段当「说」，卡片用第一句", () => {
    const a = parseAnswer(
      "因为三角形面积可以用两种方法算。所以 CD=4.8。",
      anchors,
    );
    expect(a.say.join("")).toContain("面积");
    expect(a.card).toHaveLength(1);
  });
  it("规则判跑题：和题目、这一步都不沾边才算", () => {
    const ctx =
      "如图，在 Rt△ABC 中，∠C = 90°，AC = 6，BC = 8，CD ⊥ AB 于点 D。求 CD 的长。 面积法";
    const names = Object.keys(anchors);
    expect(looksOffTopic("你喜欢玩什么游戏", ctx, names)).toBe(true);
    expect(looksOffTopic("Do you like games", ctx, names)).toBe(true);
    expect(looksOffTopic("为什么", ctx, names)).toBe(false);
    expect(looksOffTopic("CD 为什么是高", ctx, names)).toBe(false);
    expect(looksOffTopic("面积法是什么", ctx, names)).toBe(false);
    expect(looksOffTopic("这一步没听懂", ctx, names)).toBe(false);
  });
});

// ─────────────────────────── 接口 ───────────────────────────

describe("POST /api/lesson", () => {
  const SECRET = "k".repeat(32);
  const ENV = {
    VSCODE_ACCESS_KEY: SECRET,
    MODEL_BASE_URL: "https://model.test/v4",
    MODEL_API_KEY: "test-key",
    MCP_KEYS: `actions:${"a".repeat(20)},classmate:${"c".repeat(20)}`,
  };
  const me = signInvite("xiaoming", SECRET);
  const other = signInvite("xiaohong", SECRET);

  const setup = (
    id = "M2",
    over: Partial<Record<Kind, Handler>> = {},
    env: Record<string, string> = ENV,
  ) => {
    const store = memoryTeacherStore();
    const models = fakeModels(id, over);
    const call = (body: unknown, headers: Record<string, string> = {}) =>
      handle(
        new Request("https://x.test/api/lesson", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify(body),
        }),
        { store, env, fetchImpl: models.fetchImpl },
      );
    return { store, models, call };
  };

  const sse = async (res: Response) =>
    (await res.text())
      .split("\n\n")
      .filter((b) => b.startsWith("data: "))
      .map((b) => JSON.parse(b.slice(6)));

  it("没配邀请密钥 503；口令不对 401；格式不对 400；吊销 403；都不调模型", async () => {
    const closed = setup("M2", {}, { MODEL_BASE_URL: "x", MODEL_API_KEY: "y" });
    expect((await closed.call({ op: "list", invite: me })).status).toBe(503);
    const s = setup();
    expect((await s.call({ op: "list", invite: "bad.token" })).status).toBe(
      401,
    );
    expect((await s.call({ op: "nope", invite: me })).status).toBe(400);
    s.store.data.set("revoked", ["xiaoming"]);
    expect(
      (await s.call({ op: "plan", invite: me, problem: R.M2 })).status,
    ).toBe(403);
    expect(s.models.calls).toHaveLength(0);
  });

  it("模型只配了一半：503，不调", async () => {
    const s = setup(
      "M2",
      {},
      { VSCODE_ACCESS_KEY: SECRET, MODEL_BASE_URL: "https://model.test/v4" },
    );
    expect(
      (await s.call({ op: "plan", invite: me, problem: R.M2 })).status,
    ).toBe(503);
    expect(s.models.calls).toHaveLength(0);
  });

  it("识题：照片 → 题目；不是图片 400", async () => {
    const s = setup("C2");
    const r = await s.call({
      op: "recognize",
      invite: me,
      image: "data:image/jpeg;base64,AAAA",
    });
    expect(r.status).toBe(200);
    expect((await r.json()).problem.subject).toBe("化学");
    expect(
      (
        await s.call({
          op: "recognize",
          invite: me,
          image: "https://evil.test/a.png",
        })
      ).status,
    ).toBe(400);
  });

  it("换个老师：识题先用备用模型", async () => {
    const s = setup("C2");
    const r = await s.call({
      op: "recognize",
      invite: me,
      image: "data:image/jpeg;base64,AAAA",
      alt: true,
    });
    expect(r.status).toBe(200);
    const rec = s.models.calls.filter((c) => c.kind === "recognize");
    expect(rec[0].model).toBe("glm-4.1v-thinking-flash");
  });

  it("备课：SSE 先 status、figure，最后 done；存下来，「我的题」能列出、别人读不到", async () => {
    const s = setup("M2");
    const res = await s.call({ op: "plan", invite: me, problem: R.M2 });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const events = await sse(res);
    expect(events.map((e) => e.type)).toEqual([
      "status",
      "status",
      "figure",
      "done",
    ]);
    const lesson = events[3].lesson as LessonDoc;
    expect(lesson.id).toMatch(/^[a-z0-9]{12}$/);
    expect(lesson.student).toBe("xiaoming");
    // v2：带这道题的鸿雷小包地址（签过名），不再回笔画
    expect(events[3].font).toMatch(
      /^\/api\/lesson\?op=font&v=2\.001&c=.+&s=[\w-]{22}$/,
    );
    expect(events[3].glyphs).toBeUndefined();

    const list = await (await s.call({ op: "list", invite: me })).json();
    expect(list.lessons).toEqual([
      expect.objectContaining({
        id: lesson.id,
        subject: "数学",
        confidence: "verified",
      }),
    ]);
    expect(
      (await s.call({ op: "get", invite: me, id: lesson.id })).status,
    ).toBe(200);
    expect(
      (await s.call({ op: "get", invite: other, id: lesson.id })).status,
    ).toBe(404);
    expect(
      (await (await s.call({ op: "list", invite: other })).json()).lessons,
    ).toEqual([]);
  });

  it("备课失败：SSE 里给一条 error，不存", async () => {
    const s = setup("P2", { solve: () => ({ status: 429 }) });
    const events = await sse(
      await s.call({ op: "plan", invite: me, problem: R.P2 }),
    );
    expect(events.at(-1)).toEqual({
      type: "error",
      message: "出错了，再试一次",
    });
    expect(await s.store.listLessons("xiaoming", 10)).toEqual([]);
  });

  it("每天 30 道：第 31 道 429，不调模型", async () => {
    const s = setup();
    s.store.data.set(`quota:plan:xiaoming:${cnDate()}`, 30);
    const r = await s.call({ op: "plan", invite: me, problem: R.M2 });
    expect(r.status).toBe(429);
    expect(s.models.calls).toHaveLength(0);
  });

  it("提问：跑题不调模型；问这道题的，回答带图上的标注；别人的题 404", async () => {
    const s = setup("M2");
    const events = await sse(
      await s.call({ op: "plan", invite: me, problem: R.M2 }),
    );
    const id = events.at(-1).lesson.id;
    const before = s.models.calls.length;

    const off = await (
      await s.call({
        op: "ask",
        invite: me,
        lesson: id,
        step: 0,
        question: "你喜欢玩什么游戏",
      })
    ).json();
    expect(off.answer.offTopic).toBe(true);
    expect(s.models.calls.length).toBe(before);

    // 讲到最后一步时问第 1 步的词，不算跑题（跑题要和整道题比）
    const back = await (
      await s.call({
        op: "ask",
        invite: me,
        lesson: id,
        step: 2,
        finished: true,
        question: "老师我想再问问勾股定理到底是一个什么样的定理呢",
      })
    ).json();
    expect(back.answer.offTopic).toBeFalsy();
    expect(s.models.calls.length).toBe(before + 1);

    const r = await (
      await s.call({
        op: "ask",
        invite: me,
        lesson: id,
        step: 1,
        question: "CD 为什么要用面积求",
      })
    ).json();
    expect(r.model).toBe("glm-4.5-air");
    expect(r.answer.say.length).toBeGreaterThan(0);
    expect(r.answer.mark).toMatchObject({ act: "荧光", on: "CD" });
    expect(s.models.calls.at(-1)!.prompt).toContain("CD 为什么要用面积求");

    expect(
      (
        await s.call({
          op: "ask",
          invite: other,
          lesson: id,
          step: 0,
          question: "CD 是什么",
        })
      ).status,
    ).toBe(404);
  });

  it("事件：批量存；夜间任务用 actions 的 MCP 钥匙导出，同学的钥匙、没钥匙都不行", async () => {
    const s = setup("M2");
    const done = (
      await sse(await s.call({ op: "plan", invite: me, problem: R.M2 }))
    ).at(-1);
    const id = done.lesson.id;
    const ev = [
      { t: 1, kind: "start", lesson: id },
      {
        t: 2,
        kind: "interrupt",
        lesson: id,
        step: 1,
        data: { chip: "没听懂" },
      },
      { t: 3, kind: "finish", lesson: id },
    ];
    expect(
      (await s.call({ op: "events", invite: me, events: ev })).status,
    ).toBe(200);
    expect(
      (
        await s.call({
          op: "events",
          invite: me,
          events: [{ t: 1, kind: "BAD KIND" }],
        })
      ).status,
    ).toBe(400);

    const today = cnDate();
    expect((await s.call({ op: "export", date: today })).status).toBe(401);
    expect(
      (
        await s.call(
          { op: "export", date: today },
          { Authorization: `Bearer ${"c".repeat(20)}` },
        )
      ).status,
    ).toBe(401);
    const ex = await (
      await s.call(
        { op: "export", date: today },
        { Authorization: `Bearer ${"a".repeat(20)}` },
      )
    ).json();
    expect(ex.students).toHaveLength(1);
    expect(ex.students[0].student).toBe("xiaoming");
    expect(ex.students[0].events).toHaveLength(3);
    expect(ex.students[0].lessons[0].id).toBe(id);
  });

  it("报告：夜间任务写回，学生读自己的", async () => {
    const s = setup();
    const today = cnDate();
    const report = { text: "今天讲了 1 道题。", facts: { lessons: 1 } };
    const key = { Authorization: `Bearer ${"a".repeat(20)}` };
    expect(
      (
        await s.call(
          { op: "save-report", student: "xiaoming", date: today, report },
          key,
        )
      ).status,
    ).toBe(200);
    const mine = await (await s.call({ op: "report", invite: me })).json();
    expect(mine.report.text).toBe("今天讲了 1 道题。");
    expect(
      (await (await s.call({ op: "report", invite: other })).json()).report,
    ).toBeNull();
  });

  // ─────────── v2 ───────────

  const planM2 = async (s: ReturnType<typeof setup>) =>
    (await sse(await s.call({ op: "plan", invite: me, problem: R.M2 }))).at(-1)
      .lesson as LessonDoc;

  it("v2 备课：存成 v2；老脚本格式也补上读题的条件和 1–3 个老师问你", async () => {
    const s = setup("M2");
    const doc = await planM2(s);
    expect(doc.v).toBe(2);
    expect(doc.script.read.length).toBeGreaterThan(0);
    const asks = doc.script.steps.flatMap((st) =>
      st.beats.filter((b) => b.ask),
    );
    expect(asks.length).toBeGreaterThanOrEqual(1);
    expect(asks.length).toBeLessThanOrEqual(3);
  });

  it("v2 你问：回答写明第几步（说了第几步 > 模型的「步」 > 当前步），记进提问记录", async () => {
    const s = setup("M2");
    const doc = await planM2(s);
    const ask = async (extra: Record<string, unknown>) =>
      (
        await s.call({
          op: "ask",
          invite: me,
          lesson: doc.id,
          step: 2,
          question: "CD 为什么要用面积求",
          ...extra,
        })
      ).json();
    // 关键词认不出 → 模型说「步：2」
    const r1 = await ask({});
    expect(r1.answer.say[0]).toBe("CD 是斜边上的高。");
    expect(r1.step).toBe(2);
    // 圈了第 1 步（浏览器认出的）优先
    const r2 = await ask({ guess: 1, guessHow: "circle" });
    expect(r2).toMatchObject({ step: 1, how: "circle" });
    // 说了「第一步」：服务端认出，不看模型
    const r3 = await ask({ question: "第一步CD怎么来的" });
    expect(r3).toMatchObject({ step: 1, how: "mention" });
    const prompt = s.models.calls.at(-1)!.prompt;
    expect(prompt).toContain("程序猜是第 1 步");
    const list = await (await s.call({ op: "asks", invite: me })).json();
    expect(list.asks).toHaveLength(3);
    expect(list.asks[0]).toMatchObject({
      kind: "you",
      lesson: doc.id,
      step: 1,
    });
    // 标「还没懂」
    const marked = await (
      await s.call({
        op: "asks",
        invite: me,
        mark: { id: list.asks[0].id, understood: false },
      })
    ).json();
    expect(marked.asks[0].understood).toBe(false);
    // 别人看不到
    expect(
      (await (await s.call({ op: "asks", invite: other })).json()).asks,
    ).toEqual([]);
  });

  it("v2 判答：规则判对、错候选判错都不调模型；判不了才调；手写先认字", async () => {
    const s = setup("M2");
    const doc = await planM2(s);
    // 手工放一个问和错候选进去（固定输入，不依赖挖空的结果）
    doc.script.steps[2].beats.unshift({
      say: "CD 等于多少？",
      write: [],
      marks: [],
      ask: {
        q: "CD 等于多少？",
        a: "4.8",
        alts: ["24/5"],
        hint: "先算 ½ × 10",
      },
    });
    doc.script.pitfalls = [
      { name: "丢 ½", wrong: "2.4", rule: "三角形面积 = ½ × 底 × 高" },
    ];
    s.store.data.set(`lesson:${doc.id}`, doc);
    const judge = async (extra: Record<string, unknown>) =>
      (
        await s.call({
          op: "judge",
          invite: me,
          lesson: doc.id,
          step: 3,
          q: "CD 等于多少？",
          ...extra,
        })
      ).json();
    const before = s.models.calls.length;
    expect(await judge({ input: "24/5" })).toMatchObject({ ok: true });
    expect(await judge({ input: "CD=4.8" })).toMatchObject({ ok: true });
    const wrong = await judge({ input: "2.4" });
    expect(wrong).toMatchObject({ ok: false, how: "pitfall" });
    expect(wrong.pitfall.name).toBe("丢 ½");
    expect(await judge({ input: "不会" })).toMatchObject({
      ok: false,
      how: "giveup",
    });
    expect(s.models.calls.length).toBe(before);
    // 规则判不了（文字回答）：调 glm-4.5-air
    expect(await judge({ input: "四点八厘米左右吧" })).toMatchObject({
      how: expect.stringMatching(/value|model/),
    });
    // 手写：先看图认字再判
    const hand = await judge({ image: "data:image/png;base64,AAAA" });
    expect(hand).toMatchObject({ ok: true, text: "CD = 4.8" });
    expect(s.models.calls.at(-1)!.kind).toBe("hand");
    // 认不出
    const s2 = setup("M2", { hand: () => "认不出" });
    const d2 = await planM2(s2);
    s2.store.data.set(`lesson:${d2.id}`, doc);
    const un = await (
      await s2.call({
        op: "judge",
        invite: me,
        lesson: d2.id,
        step: 3,
        q: "CD 等于多少？",
        image: "data:image/png;base64,AAAA",
      })
    ).json();
    expect(un).toMatchObject({ ok: null, how: "unreadable" });
  });

  it("v2 看手写每天 100 次：第 101 次 429，不调模型", async () => {
    const s = setup("M2");
    const doc = await planM2(s);
    s.store.data.set(`quota:hand:xiaoming:${cnDate()}`, 100);
    const before = s.models.calls.length;
    const r = await s.call({
      op: "judge",
      invite: me,
      lesson: doc.id,
      step: 0,
      q: "x",
      image: "data:image/png;base64,AAAA",
    });
    expect([404, 429]).toContain(r.status);
    expect(s.models.calls.length).toBe(before);
  });

  it("v2 你问加图：先看图写成文字再问；看不清照问；算进看图次数", async () => {
    const s = setup("M2");
    const doc = await planM2(s);
    const ask = (extra: Record<string, unknown> = {}) =>
      s.call({
        op: "ask",
        invite: me,
        lesson: doc.id,
        step: 2,
        question: "这张图里的式子对吗",
        image: "data:image/png;base64,AAAA",
        ...extra,
      });
    const before = s.models.calls.length;
    const r = await ask();
    expect(r.status).toBe(200);
    const calls = s.models.calls.slice(before);
    expect(calls.map((c) => c.kind)).toEqual(["askimg", "ask"]);
    expect(calls[1].prompt).toContain(
      "她附了一张图，图里是：图里写着 CD = 24 ÷ 10 = 2.4",
    );
    expect(s.store.data.get(`quota:hand:xiaoming:${cnDate()}`)).toBe(1);
    // 看图的模型挂了：照样回答，提示词说图看不清
    const s2 = setup("M2", { askimg: () => ({ status: 500 }) });
    const d2 = await planM2(s2);
    const r2 = await s2.call({
      op: "ask",
      invite: me,
      lesson: d2.id,
      step: 2,
      question: "这张图里的式子对吗",
      image: "data:image/png;base64,AAAA",
    });
    expect(r2.status).toBe(200);
    expect(s2.models.calls.at(-1)!.kind).toBe("ask");
    expect(s2.models.calls.at(-1)!.prompt).toContain("图看不清");
    // 看图次数用完：429，不调模型
    s.store.data.set(`quota:hand:xiaoming:${cnDate()}`, 100);
    const n = s.models.calls.length;
    const r3 = await ask();
    expect(r3.status).toBe(429);
    expect((await r3.json()).message).toContain("看图");
    expect(s.models.calls.length).toBe(n);
    // 图不是 data: 图片 → 400
    expect((await ask({ image: "http://x/y.png" })).status).toBe(400);
  });

  it("v2 设置：合并保存；字段名、大小有限制", async () => {
    const s = setup();
    await s.call({
      op: "prefs",
      invite: me,
      set: { name: "小明", speed: 1.2 },
    });
    const r = await (
      await s.call({ op: "prefs", invite: me, set: { layout: "margin" } })
    ).json();
    expect(r.prefs).toEqual({ name: "小明", speed: 1.2, layout: "margin" });
    expect(
      (await s.call({ op: "prefs", invite: me, set: { "bad key": 1 } })).status,
    ).toBe(400);
    expect(
      (await (await s.call({ op: "prefs", invite: other })).json()).prefs,
    ).toEqual({});
  });

  it("v2 删除全部：要写明「删除全部」；删完题、提问、设置都没了，别人的不动", async () => {
    const s = setup("M2");
    const doc = await planM2(s);
    await s.call({ op: "prefs", invite: me, set: { name: "小明" } });
    await s.call({ op: "prefs", invite: other, set: { name: "小红" } });
    expect((await s.call({ op: "wipe", invite: me })).status).toBe(400);
    expect(
      (await s.call({ op: "wipe", invite: me, confirm: "删除全部" })).status,
    ).toBe(200);
    expect((await s.call({ op: "get", invite: me, id: doc.id })).status).toBe(
      404,
    );
    expect(
      (await (await s.call({ op: "list", invite: me })).json()).lessons,
    ).toEqual([]);
    expect(
      (await (await s.call({ op: "prefs", invite: me })).json()).prefs,
    ).toEqual({});
    expect(
      (await (await s.call({ op: "prefs", invite: other })).json()).prefs,
    ).toEqual({ name: "小红" });
  });

  it("v2 同类题：出好验算过才给；验算不过重出一次；算进每天的题数；别人的题 404", async () => {
    const s = setup("M2");
    const doc = await planM2(s);
    const r = await s.call({ op: "similar", invite: me, lesson: doc.id });
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.problem.text).toContain("AC = 5");
    expect(j.answer).toContain("60/13");
    expect(j.alts).toContain("4又8/13");
    expect(j.figure?.program).toContain("点 B 0 12");
    expect(
      (await s.call({ op: "similar", invite: other, lesson: doc.id })).status,
    ).toBe(404);
    // 第一道答案和解算出来的不一样：重出，第二道对了就用
    let n = 0;
    const s2 = setup("M2", {
      similar: () =>
        ++n === 1
          ? SIMILAR_OK.replace("答：CD = 60/13", "答：CD = 5")
          : SIMILAR_OK,
    });
    const doc2 = await planM2(s2);
    const r2 = await s2.call({ op: "similar", invite: me, lesson: doc2.id });
    expect(r2.status).toBe(200);
    expect(n).toBe(2);
    // 两次都不过：502
    const s3 = setup("M2", {
      similar: () => SIMILAR_OK.replace("答：CD = 60/13", "答：CD = 5"),
    });
    const doc3 = await planM2(s3);
    const r3 = await s3.call({ op: "similar", invite: me, lesson: doc3.id });
    expect(r3.status).toBe(502);
    // 同类题算进每天的题数
    const q = await (await s.call({ op: "quota", invite: me })).json();
    expect(q.limit).toBe(30);
    expect(q.left).toBe(28);
  });

  it("v2 删一道题：题和它的提问都删掉，别的题和别人的不动", async () => {
    const s = setup("M2");
    const a = await planM2(s);
    const b = await planM2(s);
    await s.call({
      op: "asks",
      invite: me,
      add: {
        kind: "teacher",
        lesson: a.id,
        step: 1,
        q: "AB 等于多少？",
        a: "10",
        said: "10",
        ok: true,
        tries: 1,
      },
    });
    await s.call({
      op: "asks",
      invite: me,
      add: {
        kind: "teacher",
        lesson: b.id,
        step: 1,
        q: "AB 等于多少？",
        a: "10",
        said: "10",
        ok: true,
        tries: 1,
      },
    });
    expect(
      (await s.call({ op: "delete", invite: other, id: a.id })).status,
    ).toBe(404);
    expect((await s.call({ op: "delete", invite: me, id: a.id })).status).toBe(
      200,
    );
    expect((await s.call({ op: "get", invite: me, id: a.id })).status).toBe(
      404,
    );
    const list = (await (await s.call({ op: "list", invite: me })).json())
      .lessons;
    expect(list.map((l: { id: string }) => l.id)).toEqual([b.id]);
    // 列表里带这道题的方法（学习报告按它归类）
    expect(list[0].method).toBe(methodOf(b.script));
    const asks = (await (await s.call({ op: "asks", invite: me })).json()).asks;
    expect(asks.map((x: { lesson: string }) => x.lesson)).toEqual([b.id]);
  });

  it("v2 问答模式：这一步没有「问」时页面造的问，后端也认得、能判", async () => {
    const s = setup("M2");
    const doc = await planM2(s);
    const n = doc.script.steps.findIndex(
      (st) => !st.beats.some((b) => b.ask) && qaAsk(st),
    );
    if (n < 0) {
      return;
    }
    const made = qaAsk(doc.script.steps[n])!;
    const r = await s.call({
      op: "judge",
      invite: me,
      lesson: doc.id,
      step: n + 1,
      q: made.q,
      input: made.a,
    });
    expect(r.status).toBe(200);
    expect((await r.json()).ok).toBe(true);
  });

  it("v2 字体小包：签名对才切，永久缓存；改一个字 403；GET 别的 op 405", async () => {
    const s = setup("M2");
    const doc = await planM2(s);
    const got = await (
      await s.call({ op: "get", invite: me, id: doc.id })
    ).json();
    const url = got.font as string;
    expect(decodeURIComponent(url)).toContain("斜");
    // 测试用 Excalifont 的一块当字体（整个鸿雷不进 Git）
    const shard = fs.readdirSync(EXCALIFONT)[0];
    const fonts = {
      load: async () =>
        new Uint8Array(fs.readFileSync(`${EXCALIFONT}/${shard}`)),
    };
    const get = (u: string) =>
      handleGet(new Request(`https://x.test${u}`), {
        store: s.store,
        env: ENV,
        fonts,
      });
    const r = await get(url);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("font/woff2");
    expect(r.headers.get("cache-control")).toContain("immutable");
    const body = new Uint8Array(await r.arrayBuffer());
    expect(String.fromCharCode(...body.slice(0, 4))).toBe("wOF2");
    expect((await get(url.replace(/c=./, "c=X"))).status).toBe(403);
    expect((await get(url.replace(/s=./, "s=A"))).status).toBe(403);
    expect((await get("/api/lesson?op=list")).status).toBe(405);
  });
});
