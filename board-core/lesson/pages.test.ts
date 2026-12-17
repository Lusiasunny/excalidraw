/**
 * v2 页面用到的纯函数：答题报告（recap）、作答对照的补充、问答模式造的问、读题自动标注、小标题清理。
 */
import { describe, expect, it } from "vitest";

import scriptsV2 from "./__fixtures__/scripts-v2.json";

import { readAutoMarks } from "./marks";
import { qaAsk } from "./qa";
import { fmtDuration, methodOf, recapOf } from "./recap";
import { parseScript } from "./script";
import { askedQty, matchWork } from "./work";

import type { LessonDoc } from "./doc";
import type { RecapAsk } from "./recap";
import type { Anchor } from "../figure/types";

const M2 = `答案（1）：4.8
易错：三角形面积要乘 ½
读：AC = 6 ｜ 长 A C 6
读问：这道题要我们求什么？ ｜ CD 的长 ｜ CD,CD的长
第1步：先求斜边 AB
说：两条直角边知道了，斜边用勾股定理。
问：两条直角边知道了，斜边用什么求？ ｜ 勾股定理 ｜ 勾股,勾股定理 ｜ 直角三角形三条边有什么关系？
写：AB = √(6² + 8²) = 10
第2步：面积算两遍
键：等面积法 ｜ 同一个三角形，换一条边当底，面积不变。
写：S = ½ × 6 × 8 = 24
写：S = ½ × AB × CD
第3步：两个相等，求 CD
写：½ × 10 × CD = 24
问：½ × 10 × CD = 24，CD 等于多少？ ｜ 4.8 ｜ 24/5 ｜ 左边先算：½ × 10 等于多少？
写：CD = 4.8
错候选：丢 ½ ｜ 2.4 ｜ 三角形面积 = ½ × 底 × 高`;

const PROBLEM =
  "如图，在 Rt△ABC 中，∠C = 90°，AC = 6，BC = 8，CD ⊥ AB 于点 D。求 CD 的长。";

const docOf = (script = parseScript(M2), work?: string[]): LessonDoc =>
  ({
    id: "L1",
    v: 2,
    student: "e2e-x",
    createdAt: 0,
    problem: {
      text: PROBLEM,
      subject: "数学",
      work: work?.map((text) => ({ text })),
    },
    script,
    figure: { how: "none" },
  } as unknown as LessonDoc);

describe("小标题", () => {
  it("模型写的「小标题：」去掉", () => {
    const s = parseScript((scriptsV2 as { r1: Record<string, string> }).r1.M2);
    expect(s.steps.map((x) => x.title)).toEqual(["求斜边AB", "用面积法求CD"]);
  });
});

describe("作答对照：箭头、问句里的量", () => {
  it("「6×8 = 10×CD → CD = 6×8÷10 = 4.8」箭头后面单算，作答算错的 CD 能对上", () => {
    const s = parseScript((scriptsV2 as { r1: Record<string, string> }).r1.M2);
    const r = matchWork(
      ["AB = √(36 + 64) = 10", "S = ½ × 6 × 8 = 24", "CD = 24 ÷ 10 = 2.4"],
      s,
    );
    expect(r.map((w) => w.mark)).toEqual(["ok", "ok", "bad"]);
    expect(r[2].expect).toBe("4.8");
  });

  it("问句问的是哪个量", () => {
    expect(askedQty("CD等于多少？")).toBe("CD");
    expect(askedQty("½ × 10 × CD = 24，CD 等于多少？")).toBe("CD");
    expect(askedQty("那 AB 是多少")).toBe("AB");
    expect(askedQty("斜边用什么求？")).toBeNull();
  });
});

describe("问答模式造的问", () => {
  it("没有「问」的一步：用最后一行算出数的式子问「X 等于多少？你来算」", () => {
    const s = parseScript(M2);
    const made = qaAsk(s.steps[1]);
    expect(made).toMatchObject({ q: "S 等于多少？你来算", a: "24" });
    // 提示不含答案
    expect(made!.hint).not.toContain("24");
  });

  it("算不出数的一步不造", () => {
    const s = parseScript("第1步：画图\n写：连接 AC\n");
    expect(qaAsk(s.steps[0])).toBeNull();
  });

  it("箭头后面那段：答案用原样写法，按值也认", () => {
    const s = parseScript((scriptsV2 as { r1: Record<string, string> }).r1.M2);
    expect(qaAsk(s.steps[1])).toMatchObject({
      q: "CD 等于多少？你来算",
      a: "4.8",
    });
  });
});

describe("读题自动标注", () => {
  const anchors: Record<string, Anchor> = {
    A: { kind: "point", at: [0, 0] },
    B: { kind: "point", at: [100, 100] },
    C: { kind: "point", at: [0, 100] },
    AC: { kind: "segment", a: [0, 0], b: [0, 100] },
    BC: { kind: "segment", a: [100, 100], b: [0, 100] },
    AB: { kind: "segment", a: [0, 0], b: [100, 100] },
    "∠ACB": { kind: "angle", at: [0, 100], a: [0, 0], b: [100, 100] },
  };

  it("「AC = 6」标长度，「∠C = 90°」标直角", () => {
    expect(readAutoMarks("AC = 6", anchors)).toEqual([
      expect.objectContaining({ act: "长", on: "AC", text: "6" }),
    ]);
    expect(readAutoMarks("∠C = 90°", anchors)[0]).toMatchObject({
      act: "直角",
    });
  });

  it("一句话最多两个标注，不把每条边都描一遍", () => {
    expect(
      readAutoMarks("在 Rt△ABC 中，AB、BC、AC 都是线段", anchors).length,
    ).toBeLessThanOrEqual(2);
  });
});

describe("答题报告", () => {
  const t = (n: number) => 1000 * n;
  const asks: RecapAsk[] = [
    {
      kind: "teacher",
      lesson: "L1",
      step: 0,
      q: "这道题要我们求什么？",
      a: "CD 的长",
      said: "CD 的长",
      ok: true,
      tries: 1,
      t: t(1),
      ms: 3000,
    },
    {
      kind: "teacher",
      lesson: "L1",
      step: 1,
      q: "两条直角边知道了，斜边用什么求？",
      a: "勾股定理",
      said: "勾股定理",
      ok: true,
      tries: 1,
      t: t(2),
    },
    {
      kind: "teacher",
      lesson: "L1",
      step: 3,
      q: "½ × 10 × CD = 24，CD 等于多少？",
      a: "4.8",
      said: "4.8",
      ok: true,
      tries: 2,
      hint: true,
      t: t(3),
    } as RecapAsk,
    {
      kind: "you",
      lesson: "L1",
      step: 2,
      q: "这为什么也是面积？",
      a: "CD 是高",
      t: t(4),
    },
    { kind: "you", lesson: "L2", step: 1, q: "别的题", a: "", t: t(5) },
  ];

  it("用时、老师问你、你问、作答都算对", () => {
    const r = recapOf(
      docOf(undefined, ["AB = 10", "S = ½ × 6 × 8 = 24", "CD = 24 ÷ 10 = 2.4"]),
      asks,
      {
        finished: true,
        ms: 372_000,
        step: 3,
        steps: 3,
      },
    );
    expect(r.ms).toBe(372_000);
    expect(r.tq.n).toBe(3);
    expect(r.tq.first).toBe(2);
    // 别的题的提问不算
    expect(r.you.n).toBe(1);
    expect(r.work).toMatchObject({ n: 3, ok: 2 });
    expect(r.work!.note).toContain("第 3 行");
    expect(r.work!.note).toContain("4.8");
    expect(r.steps.length).toBe(4);
    // 作答第 3 行答成 2.4 正是错候选「丢 ½」：易错卡出这一条
    expect(r.keys.some((k) => k.label === "易错")).toBe(true);
    expect(r.keys.some((k) => k.title === "等面积法")).toBe(true);
  });

  it("没讲过、没有作答：不出作答那一格", () => {
    const r = recapOf(docOf(), [], null);
    expect(r.work).toBeNull();
    expect(r.tq.n).toBe(0);
    expect(r.finished).toBe(false);
  });

  it("用时的写法", () => {
    expect(fmtDuration(23_000)).toEqual({ a: 23, au: "秒", b: null, bu: "" });
    expect(fmtDuration(372_000)).toEqual({ a: 6, au: "分", b: 12, bu: "秒" });
  });

  it("这道题的方法：最后一张不是易错的关键卡", () => {
    expect(methodOf(parseScript(M2))).toBe("等面积法");
    const s = parseScript((scriptsV2 as { r1: Record<string, string> }).r1.M2);
    expect(methodOf(s)).toBe("面积法");
    expect(methodOf(parseScript("第1步：求 x\n写：x = 1\n"))).toBeUndefined();
  });
});
