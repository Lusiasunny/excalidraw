/**
 * v2 页面用到的纯函数：答题报告（recap）、作答对照的补充、问答模式造的问、读题自动标注、小标题清理、
 * 板书清理、认步骤的测试集。
 */
import { describe, expect, it } from "vitest";

import idSet from "./__fixtures__/identify-50.json";
import judgeSet from "./__fixtures__/judge-set.json";
import problems from "./__fixtures__/problems.json";
import scriptsV2 from "./__fixtures__/scripts-v2.json";

import { handText } from "./hand";
import { identifyStep, normText, tokensOf } from "./identify";
import { isGiveUp, judgeAnswer } from "./judge";
import { finishScript, stepTextsOf, subQuestions } from "./lesson2";
import { readAutoMarks } from "./marks";
import { recheckStep } from "./recheck";
import { qaAsk } from "./qa";
import { fmtDuration, methodOf, recapOf } from "./recap";
import { cleanWrite, parseAsk, parseScript } from "./script";
import { askedQty, matchWork } from "./work";

import type { LessonDoc } from "./doc";
import type { RecapAsk } from "./recap";
import type { Ask } from "./script";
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

describe("板书清理（cleanWrite）", () => {
  it("去掉给自己的说明，留下式子", () => {
    expect(cleanWrite("答对以后老师写出的那一行：AB = 10")).toBe("AB = 10");
    expect(cleanWrite("答对后写“重力 G：作用在重心，竖直向下")).toBe(
      "重力 G：作用在重心，竖直向下",
    );
    expect(cleanWrite("答对后写“F 垂直斜面向上”")).toBe("F 垂直斜面向上");
    expect(cleanWrite("答对后写：支持力F作用在接触面")).toBe(
      "支持力F作用在接触面",
    );
    expect(cleanWrite("（板书）CD = 4.8")).toBe("CD = 4.8");
    expect(cleanWrite("U₁ = 2 V（板书在右侧）")).toBe("U₁ = 2 V");
    expect(cleanWrite("（确认后写）")).toBe("");
    expect(cleanWrite("（无额外书写）")).toBe("");
    expect(cleanWrite("（在图中标∠ACB 为直角符号）∠ACB = 90°")).toBe(
      "∠ACB = 90°",
    );
    expect(cleanWrite("长颈漏斗下端液面以下（画液面示意）")).toBe(
      "长颈漏斗下端液面以下",
    );
  });
  it("带等号的括号是内容，不删", () => {
    expect(cleanWrite("（代入A点）0 = (-1)² + b×(-1) + c")).toBe(
      "（代入A点）0 = (-1)² + b×(-1) + c",
    );
    expect(cleanWrite("（（AB = √(6² + 8²) = 10））")).toBe(
      "AB = √(6² + 8²) = 10",
    );
  });
});

describe("认步骤（关键词层）", () => {
  it("口语写法统一", () => {
    expect(normText("负二分之一")).toBe("-½");
    expect(normText("三分之二")).toBe("2/3");
    expect(normText("（1/2）×2×4")).toBe("½×2×4");
    expect(normText("把 A 点代进去")).toBe("把 A 点代入");
    expect(normText("等于30厘米")).toBe("等于30cm");
  });
  it("小写变量、下标、化学式也是记号", () => {
    const t = tokensOf("k 为什么是 -½，U₁ 和 R₁，CaCO₃");
    expect(t).toEqual(expect.arrayContaining(["k", "½", "U₁", "R₁", "CaCO₃"]));
    expect(tokensOf("30 cm")).not.toContain("c");
  });
  type Item = { id: string; cur: number; fin: boolean; q: string; exp: number };
  const run = (items: Item[]) =>
    items.map((it) => {
      const raw = (scriptsV2.r1 as Record<string, string>)[it.id];
      const text = (problems as Record<string, { text: string }>)[it.id].text;
      const s = parseScript(raw);
      finishScript(s, text);
      const f = identifyStep({
        question: it.q,
        steps: stepTextsOf(s, text),
        current: it.cur,
        finished: it.fin,
      });
      return {
        ok: (f?.step ?? it.cur) === it.exp,
        sure: !!f,
        right: f?.step === it.exp,
      };
    });
  it("测试集 70 问（不调模型）认对 ≥ 90%，认出来的都对", () => {
    const all = run([...idSet.items, ...idSet.holdout]);
    const ok = all.filter((r) => r.ok).length;
    expect(ok / all.length).toBeGreaterThanOrEqual(0.9);
    // 规则认出来的会盖过模型，不能错
    expect(all.filter((r) => r.sure && !r.right)).toEqual([]);
  });
  it("照着小问的字问，不算读题", () => {
    const raw = (scriptsV2.r1 as Record<string, string>).C1;
    const text = problems.C1.text;
    const s = parseScript(raw);
    finishScript(s, text);
    const f = identifyStep({
      question: "为什么先撤导管再熄灭酒精灯",
      steps: stepTextsOf(s, text),
      current: 4,
      finished: true,
    });
    expect(f?.step).not.toBe(0);
  });
});

describe("问的行理顺（parseAsk，12-17 真实输出的走样）", () => {
  it("答案写进了问题里、第 2 段是另一问", () => {
    const a = parseAsk(
      "OA 长度是多少？（答案：2）｜ 三角形面积公式是什么？（也算对的写法：S = ah÷2 ）｜ 提示：底和高分别是哪两条轴的截距？",
    )!;
    expect(a).toMatchObject({ q: "OA 长度是多少？", a: "2", alts: [] });
    expect(a.hint).toContain("底和高");
  });
  it("（或…）（逗号隔开）也算对的写法", () => {
    expect(
      parseAsk("重力应该沿什么方向呢？ ｜ 竖直向下 ｜ 竖直向下（或指向地心）")!
        .alts,
    ).toEqual(["指向地心"]);
    expect(
      parseAsk(
        "锥形瓶里放什么？ ｜ 大理石和稀盐酸 ｜ 石灰石也可以（逗号隔开）",
      )!.alts,
    ).toEqual(["石灰石"]);
    expect(
      parseAsk("为什么液封？ ｜ 防止气体逸出（或形成液封） ｜ 保持气压")!,
    ).toMatchObject({ a: "防止气体逸出", alts: ["保持气压", "形成液封"] });
  });
  it("答案本身是一问：不要这一问；只是句尾多了问号：去掉（12-18 预览 M3）", () => {
    expect(parseAsk("代入后怎么算？ ｜ -0.5x = -1 时x是多少？ ｜  ｜ ")).toBe(
      null,
    );
    expect(
      parseAsk("底和高是多少？ ｜ 底4，高2？ ｜  ｜ 面积公式对吗？")!.a,
    ).toBe("底4，高2");
    expect(
      parseAsk("怎么列方程？ ｜ 把点坐标代入解析式？ ｜  ｜ b等于多少？")!.a,
    ).toBe("把点坐标代入解析式");
  });
  it("也算对的写法里写了错的：不要（12-18 预览 P2）", () => {
    expect(
      parseAsk("重力方向怎么画？ ｜ 竖直向下 ｜ 向下倾斜不对 ｜ 竖直向下画线")!
        .alts,
    ).toEqual([]);
    expect(
      parseAsk("支持力方向？ ｜ 垂直斜面向上 ｜ 垂直于斜面向上，垂直地面不对")!
        .alts,
    ).toEqual(["垂直于斜面向上"]);
  });
  it("读问的答案照着题目的问句写，带「什么」也留着，只去掉问号", () => {
    expect(
      parseAsk("这道题要我们求什么？ ｜ 棉花的作用是什么？ ｜  ｜ ", {
        read: true,
      })!.a,
    ).toBe("棉花的作用是什么");
  });
  it("照抄「先写一半」、照抄「也算对的写法」、答案末尾的分号（12-18 预览 C2）", () => {
    expect(
      parseAsk("为什么要这样做呀？ ｜ （留一半）如果没伸 ｜  ｜ "),
    ).toBeNull();
    expect(
      parseAsk(
        "怎么配平这个式子呀？ ｜ （留一半）2HCl 配平后应该是多少呢？ ｜  ｜ 观察原子种类和数目。",
      ),
    ).toBeNull();
    const a = parseAsk(
      "锥形瓶里应该放什么药品呀？ ｜ 大理石和稀盐酸； ｜ 石灰石，也算对的写法",
    )!;
    expect(a.a).toBe("大理石和稀盐酸");
    expect(a.alts).toEqual(["石灰石"]);
  });
  it("同义写法不按空格拆", () => {
    expect(parseAsk("CD 等于多少？ ｜ 4.8 ｜ 4 4/5, 24/5")!.alts).toEqual([
      "4 4/5",
      "24/5",
    ]);
  });
  it("问方法答了几个数：换成方法；答案只是问号：不要", () => {
    expect(
      parseAsk(
        "已知电流和 R₁ 阻值，怎么算电压？ ｜ 0.2 A，10 Ω ｜ 用 U=IR 计算",
      )!,
    ).toMatchObject({ a: "用 U=IR 计算", alts: [] });
    expect(parseAsk("这道题要我们求什么？ ｜ ？ ｜ ？")).toBeNull();
  });
  it("题目的每一小问", () => {
    expect(subQuestions(problems.P4.text)[0]).toBe("在光屏上得到的是怎样的像");
    expect(subQuestions(problems.C1.text)[3]).toBe(
      "为什么要先把导管移出水面，再熄灭酒精灯",
    );
    expect(subQuestions(problems.M2.text)).toEqual(["求 CD 的长"]);
  });
});

describe("判答规则", () => {
  const ask = (a: string, alts: string[] = []): Ask => ({
    q: "？",
    a,
    alts,
    hint: "",
  });
  it("名字只差几个虚词才算一样", () => {
    expect(judgeAnswer(ask("高锰酸钾"), "锰酸钾").ok).not.toBe(true);
    expect(judgeAnswer(ask("实像"), "不是实像").ok).not.toBe(true);
    expect(
      judgeAnswer(ask("大理石和稀盐酸", ["石灰石"]), "石灰石和稀硫酸").ok,
    ).not.toBe(true);
    expect(judgeAnswer(ask("实像"), "是实像").ok).toBe(true);
    expect(judgeAnswer(ask("OA"), "线段OA").ok).toBe(true);
    expect(judgeAnswer(ask("用 U=IR 计算"), "U=IR").ok).toBe(true);
  });
  it("几样东西顺序不同", () => {
    expect(judgeAnswer(ask("大理石和稀盐酸"), "稀盐酸和大理石").ok).toBe(true);
    expect(judgeAnswer(ask("AB 和 BC 的长"), "BC、AB").ok).toBe(true);
  });
  it("方程按解比，函数式按值比", () => {
    const eq = ask("-½m = -1");
    expect(judgeAnswer(eq, "½m = 1").ok).toBe(true);
    expect(judgeAnswer(eq, "-0.5m=-1").ok).toBe(true);
    expect(judgeAnswer(eq, "½m = -1").ok).toBe(false);
    expect(judgeAnswer(eq, "-2m = -1").ok).toBe(false);
    const fn = ask("y = -½x + 2");
    expect(judgeAnswer(fn, "y=2-0.5x").ok).toBe(true);
    expect(judgeAnswer(fn, "y = ½x + 2").ok).toBe(false);
    expect(judgeAnswer(ask("U = IR"), "U=I×R").ok).toBe(true);
  });
  it("单位换算、直角", () => {
    expect(judgeAnswer(ask("30cm"), "0.3m").ok).toBe(true);
    expect(judgeAnswer(ask("30cm"), "0.3cm").ok).toBe(false);
    expect(judgeAnswer(ask("90°"), "直角").ok).toBe(true);
  });
  type J = { id: string; step: number; k?: number; input: string; ok: boolean };
  it("测试集（不调模型）：对的不判错，错的不判对", () => {
    const res = (judgeSet.items as J[]).map((it) => {
      const raw = (scriptsV2.r1 as Record<string, string>)[it.id];
      const text = (problems as Record<string, { text: string }>)[it.id].text;
      const s = parseScript(raw);
      finishScript(s, text);
      const asks =
        it.step === 0
          ? [s.readAsk!]
          : s.steps[it.step - 1].beats.flatMap((b) => (b.ask ? [b.ask] : []));
      const j = judgeAnswer(asks[it.k ?? 0], it.input, s.pitfalls ?? []);
      const got = j.ok === null && isGiveUp(it.input) ? false : j.ok;
      return { it, got };
    });
    expect(
      res.filter((r) => r.it.ok && r.got === false).map((r) => r.it.input),
    ).toEqual([]);
    expect(
      res.filter((r) => !r.it.ok && r.got === true).map((r) => r.it.input),
    ).toEqual([]);
    expect(res.length).toBeGreaterThan(250);
  });
});

describe("这步可能讲错了（recheckStep）", () => {
  const step = (...write: string[]) => ({
    title: "求 CD",
    beats: [{ say: "", write }],
  });
  it("等号链都对得上", () => {
    const r = recheckStep(step("CD = 6×8÷10 = 4.8") as never);
    expect(r).toMatchObject({ bad: false, checked: 1 });
    expect(r.say).toContain("对得上");
  });
  it("算错的那一段指出来", () => {
    const r = recheckStep(
      step("AB = √(6² + 8²) = 10", "CD = 24 ÷ 10 = 2.6") as never,
    );
    expect(r.bad).toBe(true);
    expect(r.say).toContain("2.4");
    expect(r.say).toContain("2.6");
  });
  it("长按的那一行先算", () => {
    const r = recheckStep(
      step("S = ½ × 6 × 8 = 25", "CD = 4.8") as never,
      "S = ½ × 6 × 8 = 25",
    );
    expect(r.say).toContain("24");
  });
  it("方程式没配平", () => {
    const r = recheckStep(step("KMnO₄ = K₂MnO₄ + MnO₂ + O₂↑") as never);
    expect(r.bad).toBe(true);
  });
  it("没有能算的式子", () => {
    const r = recheckStep(step("重力竖直向下") as never);
    expect(r).toMatchObject({ bad: false, checked: 0 });
    expect(r.say).toContain("打字告诉我");
  });
});

describe("板书写法（handText）", () => {
  it("程序写法的乘号、½", () => {
    expect(handText("S△ABC = (1/2)*6*8 = (1/2)*10*CD")).toBe(
      "S△ABC = ½ × 6 × 8 = ½ × 10 × CD",
    );
    expect(handText("2*3")).toBe("2 × 3");
    expect(handText("注意 * 号")).toBe("注意 * 号");
  });
});
