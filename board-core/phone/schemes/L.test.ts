/**
 * 方案 L：用假的聊天模型测「问 → 校验 → 修一次 → 退回规则」这条路，不连网。
 * 不管模型答什么（合法、不合法、乱码、请求失败），排出来都不能有硬伤。
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { TEST_BOARDS } from "../../fixtures.js";
import { layoutBoard } from "../../layout.js";
import { phoneMetrics } from "../check.js";
import { refId, seqPlan } from "../kernel.js";

import { L_BOARDS } from "./L-boards.js";
import {
  MAX_TOKENS,
  SYSTEM_PROMPT,
  boardDigest,
  checkPlan,
  extractJson,
  run,
} from "./L.js";

import type { PlacedItem } from "../../types.js";
import type { ChatAsk, ChatMessage } from "../types.js";

const ALL = { ...TEST_BOARDS, ...L_BOARDS };
const desktop = (name: string) => layoutBoard(ALL[name], "document");
const W = 375;

/** 假模型：按顺序返回 answers（字符串当回答，Error 当请求失败），记下每次收到的消息 */
const fakeChat = (answers: Array<string | Error>) => {
  const calls: Array<{ messages: ChatMessage[]; maxTokens?: number }> = [];
  const chat: ChatAsk = async (messages, opts) => {
    calls.push({ messages: [...messages], maxTokens: opts?.maxTokens });
    const a = answers[Math.min(calls.length - 1, answers.length - 1)];
    if (a instanceof Error) {
      throw a;
    }
    return {
      text: a,
      stats: { ms: 3, cached: false, inputTokens: 500, outputTokens: 80 },
    };
  };
  return { chat, calls };
};

const seqAnswer = (items: PlacedItem[], extra: object = {}) =>
  JSON.stringify({ rows: seqPlan(items).rows.map((r) => r.ids), ...extra });

const B1_GOOD = JSON.stringify({
  rows: [
    ["title"],
    ["intro"],
    ["s1"],
    ["s2"],
    ["s3", "n1"],
    ["s4"],
    ["h2"],
    ["c1", "c2"],
    ["l1"],
  ],
  number: ["s1", "s2", "s3", "s4"],
  why: "四步循环；两框对比",
});

const hard = (name: string, items: PlacedItem[]) =>
  phoneMetrics(desktop(name), items, W).hard;

afterEach(() => {
  vi.useRealTimers();
});

describe("方案 L：退回规则", () => {
  it("没有 ctx.chat：每块板都退回规则，硬伤 0，notes 写明", async () => {
    for (const name of Object.keys(ALL)) {
      const res = await run(desktop(name), { width: W });
      expect(hard(name, res.items)).toBe(0);
      expect(res.notes?.[0]).toBe("计划来自规则");
      expect(res.notes?.join("\n")).toContain("ctx.chat 为空");
    }
  });

  it("请求失败：退回规则，失败原因写进 notes", async () => {
    const { chat, calls } = fakeChat([new Error("聊天模型 返回 500")]);
    const res = await run(desktop("B1"), { width: W, chat });
    expect(calls).toHaveLength(1);
    expect(res.notes?.[0]).toBe("计划来自规则");
    expect(res.notes?.join("\n")).toContain(
      "模型请求失败（聊天模型 返回 500）",
    );
    expect(hard("B1", res.items)).toBe(0);
  });

  it("回 429：等一下再试一次，第二次成功就用模型的计划", async () => {
    vi.useFakeTimers();
    const { chat, calls } = fakeChat([
      new Error("聊天模型 返回 429（请求太快或额度用完）"),
      B1_GOOD,
    ]);
    const p = run(desktop("B1"), { width: W, chat });
    await vi.advanceTimersByTimeAsync(3000);
    const res = await p;
    expect(calls).toHaveLength(2);
    expect(res.notes?.[0]).toBe("计划来自模型");
    expect(res.notes?.join("\n")).toContain("429");
  });

  it("两次都不合法：退回规则，两次的错误都写进 notes", async () => {
    const { chat, calls } = fakeChat(["不是 JSON", '{"rows":[["s1"]]}']);
    const res = await run(desktop("B1"), { width: W, chat });
    expect(calls).toHaveLength(2);
    const notes = res.notes!.join("\n");
    expect(res.notes?.[0]).toBe("计划来自规则");
    expect(notes).toContain("不是合法的 JSON");
    expect(notes).toContain("rows 漏了");
    expect(notes).toContain("修了一次还不合法");
    expect(hard("B1", res.items)).toBe(0);
  });
});

describe("方案 L：用模型的计划", () => {
  it("合法计划一次就用：c1/c2 并排、s3 和便签同一行、步骤编号", async () => {
    const { chat, calls } = fakeChat([B1_GOOD]);
    const res = await run(desktop("B1"), { width: W, chat });
    expect(calls).toHaveLength(1);
    expect(calls[0].maxTokens).toBe(MAX_TOKENS);
    expect(res.notes?.[0]).toBe("计划来自模型");
    expect(res.notes?.join("\n")).toContain("why：四步循环；两框对比");
    const at = new Map(res.items.map((i) => [i.id, i]));
    const [c1, c2] = [at.get("c1")!, at.get("c2")!];
    // 同一行：上下有重叠，左右分开
    expect(c1.y < c2.y + c2.h && c2.y < c1.y + c1.h).toBe(true);
    expect(c1.x + c1.w).toBeLessThan(c2.x);
    expect(at.get("s1")!.lines?.join("")).toContain("①");
    expect(hard("B1", res.items)).toBe(0);
  });

  it("不合法发回去修一次：第二次请求带上原回答和逐条错误", async () => {
    const bad = JSON.stringify({
      rows: [["title"], ["intro", "s1"], ["a1"], ["s2"]],
    });
    const { chat, calls } = fakeChat([bad, B1_GOOD]);
    const res = await run(desktop("B1"), { width: W, chat });
    expect(calls).toHaveLength(2);
    const second = calls[1].messages;
    expect(second).toHaveLength(4);
    expect(second[2]).toEqual({ role: "assistant", content: bad });
    expect(second[3].content).toContain("intro（text） 要单独一行");
    expect(second[3].content).toContain("a1 是箭头");
    expect(second[3].content).toContain("rows 漏了");
    expect(res.notes?.[0]).toBe("计划来自模型");
    expect(res.notes?.join("\n")).toContain("用第 2 份");
  });

  it("软问题（ref 太多、内核退让）发回去改一次，取问题少的那份", async () => {
    const items = desktop("B2");
    const allRef = seqAnswer(items, {
      edges: { e1: "ref", e2: "ref", e3: "ref", e4: "ref", e5: "ref" },
    });
    const good = seqAnswer(items);
    const { chat, calls } = fakeChat([allRef, good]);
    const res = await run(items, { width: W, chat });
    expect(calls).toHaveLength(2);
    expect(calls[1].messages[3].content).toContain("edges 写了 5 条 ref");
    expect(res.notes?.join("\n")).toContain("用第 2 份");
    expect(phoneMetrics(items, res.items, W).refs).toBe(0);

    // 改完反而更差：用第 1 份
    const worse = fakeChat([good, allRef]);
    const kept = await run(items, { width: W, chat: worse.chat });
    expect(worse.calls).toHaveLength(1);
    expect(kept.notes?.join("\n")).toContain("没有软问题");
    // 内核退让（s1+s2+s3 一行：a4 画不出线）也算软问题
    const b1 = desktop("B1");
    const cramped = JSON.stringify({
      rows: [
        ["title"],
        ["intro"],
        ["s1", "s2", "s3"],
        ["s4"],
        ["n1"],
        ["h2"],
        ["c1", "c2"],
        ["l1"],
      ],
    });
    const second = fakeChat([cramped, "坏掉的回答"]);
    const r2 = await run(b1, { width: W, chat: second.chat });
    expect(second.calls).toHaveLength(2);
    expect(second.calls[1].messages[3].content).toContain("程序排的时候");
    expect(r2.notes?.join("\n")).toContain("用第 1 份");
    expect(r2.notes?.[0]).toBe("计划来自模型");
  });

  it("第一份合法、改的那次请求失败：用第一份", async () => {
    const items = desktop("B2");
    const allRef = seqAnswer(items, {
      edges: { e1: "ref", e2: "ref", e3: "ref", e4: "ref", e5: "ref" },
    });
    const { chat } = fakeChat([allRef, new Error("聊天模型 返回 500")]);
    const res = await run(items, { width: W, chat });
    expect(res.notes?.[0]).toBe("计划来自模型");
    expect(res.notes?.join("\n")).toContain("修改请求失败");
    expect(hard("B2", res.items)).toBe(0);
  });

  it("容忍 ```json 围栏；ref 而没编号时按 R 的做法补编号", async () => {
    const items = desktop("B1");
    const { chat } = fakeChat([
      `\`\`\`json\n${seqAnswer(items, { edges: { a4: "ref" } })}\n\`\`\``,
    ]);
    const res = await run(items, { width: W, chat });
    expect(res.notes?.[0]).toBe("计划来自模型");
    const ref = res.items.find((i) => i.id === refId("a4"));
    expect(ref?.lines?.join("")).toContain("回到 ②");
    expect(hard("B1", res.items)).toBe(0);
  });

  it("模型随便答（随机计划、合法不合法都有），硬伤始终是 0", async () => {
    let seed = 7;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    for (const name of Object.keys(ALL)) {
      const items = desktop(name);
      const ids = items.filter((i) => i.type !== "arrow").map((i) => i.id);
      for (let k = 0; k < 15; k++) {
        const shuffled = [...ids].sort(() => rand() - 0.5);
        const rows: string[][] = [];
        for (let i = 0; i < shuffled.length; ) {
          const n = 1 + Math.floor(rand() * 3);
          rows.push(shuffled.slice(i, i + n));
          i += n;
        }
        const edges = Object.fromEntries(
          items
            .filter((i) => i.type === "arrow" && rand() < 0.3)
            .map((a) => [a.id, "ref"]),
        );
        const { chat } = fakeChat([
          JSON.stringify({ rows, edges }),
          seqAnswer(items),
        ]);
        const res = await run(items, { width: W, chat });
        expect(hard(name, res.items)).toBe(0);
      }
    }
  });
});

describe("方案 L：校验", () => {
  const b1 = desktop("B1");

  it("紧凑写法和对象写法都认，去掉默认值", () => {
    const r = checkPlan(b1, {
      ...JSON.parse(B1_GOOD),
      rows: [
        ...JSON.parse(B1_GOOD).rows.slice(0, 7),
        { ids: ["c1", "c2"], widths: [1, 1.2] },
        ["l1"],
      ],
      edges: { a1: "画线", a2: "line", a4: "引用" },
      emphasis: { s1: 1, s2: "2" },
    });
    expect(r.errors).toEqual([]);
    expect(r.plan?.rows[7]).toEqual({ ids: ["c1", "c2"], widths: [1, 1.2] });
    // 模型没写 widths 的并排行：按估算的通道宽度用注水法分（借 S1#3）
    expect(r.plan?.rows[4].ids).toEqual(["s3", "n1"]);
    expect(r.plan?.rows[4].widths).toHaveLength(2);
    expect(r.plan?.edges).toEqual({ a4: "ref" });
    expect(r.plan?.emphasis).toEqual({ s2: 2 });
  });

  it("形状不对：zod 报出字段路径", () => {
    const r = checkPlan(b1, { rows: "title", emphasis: { s1: 3 } });
    expect(r.plan).toBeUndefined();
    expect(r.errors.some((e) => e.startsWith("rows："))).toBe(true);
    expect(r.errors.some((e) => e.startsWith("emphasis.s1："))).toBe(true);
  });

  it("语义错误逐条列出", () => {
    const r = checkPlan(b1, {
      rows: [
        ["title"],
        ["intro"],
        ["s1", "s2", "s3", "s4"],
        ["s1"],
        ["zz"],
        ["h2", "n1"],
        ["c1", "c2"],
      ],
      edges: { s1: "ref" },
      emphasis: { qq: 2 },
      number: ["s2", "s1"],
    });
    const all = r.errors.join("\n");
    expect(all).toContain("第 3 行有 4 个");
    expect(all).toContain("s1 在 rows 里出现了两次");
    expect(all).toContain("zz 不是板上的条目");
    expect(all).toContain("h2（heading） 要单独一行");
    expect(all).toContain("rows 漏了 l1");
    expect(all).toContain("edges 里的 s1 不是箭头");
    expect(all).toContain("emphasis 里的 qq");
    expect(all).toContain("number 的先后");
  });

  it("条目跨节、前向箭头往上指：报错", () => {
    const rows = JSON.parse(B1_GOOD).rows as string[][];
    const crossed = checkPlan(b1, {
      rows: [...rows.slice(0, 6), ["l1"], ...rows.slice(6, 8)],
    });
    expect(crossed.errors.join("")).toContain("l1 被挪到了别的节");
    const up = checkPlan(b1, {
      rows: [["title"], ["intro"], ["s2"], ["s1"], ...rows.slice(4)],
    });
    expect(up.errors.join("")).toContain("箭头 a1（s1>s2）");
    // 回边 a4（s4>s2）往上指是应该的，不报
    expect(checkPlan(b1, { rows }).errors).toEqual([]);
  });

  it("extractJson：去掉围栏和前后的话；没有对象就报错", () => {
    expect(extractJson('好的：\n```json\n{"rows":[]}\n```')).toEqual({
      rows: [],
    });
    expect(() => extractJson("没有")).toThrow("没有 JSON 对象");
  });
});

describe("方案 L：提示词", () => {
  it("短而具体：系统提示不到 1000 字，最大的板不到 1500 字，带位置、单行宽和箭头", () => {
    expect(SYSTEM_PROMPT.length).toBeLessThan(1000);
    for (const name of Object.keys(ALL)) {
      expect(boardDigest(desktop(name)).length).toBeLessThan(1500);
    }
    const d = boardDigest(b1Items());
    expect(d).toContain("n1|note→s3|496,279,255,51|");
    expect(d).toContain('a4:s4>s2 "没完成"');
  });
});

function b1Items() {
  return desktop("B1");
}
