import { describe, expect, it } from "vitest";

import recognizedFx from "./__fixtures__/recognized.json";
import scriptsV2 from "./__fixtures__/scripts-v2.json";

import { parseScript } from "./script";
import { handText } from "./hand";
import { checkBalance, equationsIn } from "./verify";
import { cnNumber, judgeAnswer, valueOf } from "./judge";
import {
  identifyStep,
  stepFromCircle,
  stepFromMention,
  stepFromModel,
} from "./identify";
import { matchWork } from "./work";
import { cnInteger, speakText } from "./speech";
import {
  checkAsks,
  ensureAsks,
  ensureRead,
  finishScript,
  locateSpan,
  splitProblem,
} from "./lesson2";

import type { StepText } from "./identify";

/** v2 文档 9.5 的例子（M2） */
const M2 = `答案（1）：4.8
易错：三角形面积要乘 ½
读：∠C = 90° ｜ 直角 C ｜ C 是直角
读：AC = 6 ｜ 长 A C 6 ｜ 直角边 AC 等于 6
读：BC = 8 ｜ 长 B C 8
读：CD ⊥ AB 于点 D ｜ 直角 D；描 C D ｜ CD 垂直于 AB，D 这里也是直角
读问：这道题要我们求什么？ ｜ CD 的长 ｜ CD,CD的长
第1步：先求斜边 AB
词：AB,斜边,勾股,6,8,10
说：两条直角边知道了，斜边用勾股定理。
问：两条直角边知道了，斜边用什么求？ ｜ 勾股定理 ｜ 勾股,勾股定理 ｜ 直角三角形三条边有什么关系？
写：AB = √(6² + 8²) = 10
第2步：面积算两遍
键：等面积法 ｜ 同一个三角形，换一条边当底，面积不变。
写：S = ½ × 6 × 8 = 24
写：S = ½ × AB × CD
第3步：两个相等，求 CD
写：½ × 10 × CD = 24
问：½ × 10 × CD = 24，CD 等于多少？ ｜ 4.8 ｜ 24/5 ｜ 左边先算：½ × 10 等于多少？ ｜ 5 × CD = 24，CD 等于多少？
写：CD = 4.8
错候选：丢 ½ ｜ 2.4 ｜ 三角形面积 = ½ × 底 × 高`;

const PROBLEM =
  "如图，在 Rt△ABC 中，∠C = 90°，AC = 6，BC = 8，CD ⊥ AB 于点 D。求 CD 的长。";

describe("脚本 v2 解析", () => {
  const s = parseScript(M2);
  it("读、读问", () => {
    expect(s.read.map((r) => r.text)).toEqual([
      "∠C = 90°",
      "AC = 6",
      "BC = 8",
      "CD ⊥ AB 于点 D",
    ]);
    expect(s.read[0].marks).toEqual([{ act: "直角", on: "C", from: "model" }]);
    expect(s.read[1].marks).toEqual([
      { act: "长", on: "AC", text: "6", from: "model" },
    ]);
    expect(s.read[3].marks.map((m) => `${m.act} ${m.on}`)).toEqual([
      "直角 D",
      "描 CD",
    ]);
    expect(s.read[1].say).toBe("直角边 AC 等于 6");
    expect(s.read[2].say).toBeUndefined();
    expect(s.readAsk).toMatchObject({
      q: "这道题要我们求什么？",
      a: "CD 的长",
      alts: ["CD", "CD的长"],
    });
  });
  it("步、词、问、键、错候选", () => {
    expect(s.steps.map((x) => x.title)).toEqual([
      "先求斜边 AB",
      "面积算两遍",
      "两个相等，求 CD",
    ]);
    expect(s.steps[0].words).toEqual(["AB", "斜边", "勾股", "6", "8", "10"]);
    const b1 = s.steps[0].beats;
    expect(b1[1].ask).toMatchObject({
      a: "勾股定理",
      alts: ["勾股"],
      hint: "直角三角形三条边有什么关系？",
    });
    // 问之后的「写」另起一拍（答对了才写）
    expect(b1[2].write).toEqual(["AB = √(6² + 8²) = 10"]);
    expect(b1[1].write).toEqual([]);
    expect(s.steps[1].beats[0].key).toEqual({
      t: "等面积法",
      d: "同一个三角形，换一条边当底，面积不变。",
    });
    const ask3 = s.steps[2].beats.find((b) => b.ask)!.ask!;
    expect(ask3).toMatchObject({
      a: "4.8",
      alts: ["24/5"],
      hint: "左边先算：½ × 10 等于多少？",
      smaller: "5 × CD = 24，CD 等于多少？",
    });
    expect(s.pitfalls).toEqual([
      { name: "丢 ½", wrong: "2.4", rule: "三角形面积 = ½ × 底 × 高" },
    ]);
    expect(s.answers[1]).toBe("4.8");
  });
  it("第 3 段像一句话时当提示", () => {
    const x = parseScript(
      "第1步：求\n问：先求什么？ ｜ AB ｜ 先想想哪条边能直接算出来？\n写：AB = 10",
    );
    expect(x.steps[0].beats[0].ask).toMatchObject({
      a: "AB",
      alts: [],
      hint: "先想想哪条边能直接算出来？",
    });
  });
  it("直角写成图程序的样子（顶点在前）", () => {
    const x = parseScript("读：∠ACB = 90° ｜ 直角 C A B\n第1步：a\n说：b");
    expect(x.read[0].marks[0]).toMatchObject({ act: "直角", on: "∠ACB" });
  });
  it("写了两遍：读在第二遍开头", () => {
    const x = parseScript(`${M2}\n${M2.replace("4.8\n易错", "4.8\n易错")}`);
    expect(x.read.length).toBe(4);
    expect(x.redraft).toBe(true);
  });
});

describe("判答", () => {
  const s = parseScript(M2);
  const ask3 = s.steps[2].beats.find((b) => b.ask)!.ask!;
  const ask1 = s.steps[0].beats.find((b) => b.ask)!.ask!;
  it("数字按值比", () => {
    for (const x of [
      "4.8",
      "24/5",
      "4又4/5",
      "4 4/5",
      "四点八",
      "五分之二十四",
      "CD = 4.8",
      "CD=4.8cm",
      "４．８",
      "4.80",
      "24÷5",
    ]) {
      expect(judgeAnswer(ask3, x, s.pitfalls), x).toMatchObject({ ok: true });
    }
  });
  it("对上错候选", () => {
    expect(judgeAnswer(ask3, "2.4", s.pitfalls)).toMatchObject({
      ok: false,
      how: "pitfall",
      pitfall: { name: "丢 ½" },
    });
    expect(judgeAnswer(ask3, "5", s.pitfalls)).toMatchObject({
      ok: false,
      how: "value",
    });
  });
  it("词语按同义词", () => {
    expect(judgeAnswer(ask1, "勾股定理")).toMatchObject({ ok: true });
    expect(judgeAnswer(ask1, "用勾股")).toMatchObject({ ok: true });
    expect(judgeAnswer(ask1, "勾股定理吧")).toMatchObject({ ok: true });
    expect(judgeAnswer(ask1, "相似三角形")).toEqual({ ok: null });
  });
  it("读问", () => {
    expect(judgeAnswer(s.readAsk!, "求 CD 的长")).toMatchObject({ ok: true });
    expect(judgeAnswer(s.readAsk!, "CD")).toMatchObject({ ok: true });
  });
  it("除不尽的四舍五入", () => {
    const a = { q: "CD 等于多少？", a: "60/13", alts: [], hint: "" };
    expect(judgeAnswer(a, "4.62")).toMatchObject({ ok: true, how: "approx" });
    expect(judgeAnswer(a, "4.6")).toMatchObject({ ok: false });
  });
  it("中文数字、数值", () => {
    expect(cnNumber("二十四")).toBe(24);
    expect(cnNumber("负三")).toBe(-3);
    expect(cnNumber("一百零五")).toBe(105);
    expect(valueOf("3√3")).toBeCloseTo(5.196, 3);
    expect(valueOf("约 4.8 cm")).toBe(4.8);
    expect(valueOf("x")).toBeNull();
  });
});

const STEPS: StepText[] = [
  {
    step: 0,
    title: "读题",
    words: ["∠C", "90°", "AC", "BC", "6", "8", "直角", "条件"],
    lines: [PROBLEM],
  },
  {
    step: 1,
    title: "先求斜边 AB",
    words: ["AB", "斜边", "勾股", "6", "8", "10"],
    lines: ["AB = √(6² + 8²) = 10"],
  },
  {
    step: 2,
    title: "面积算两遍",
    words: ["面积", "等面积", "S", "½", "AB", "CD", "24"],
    lines: ["S = ½ × 6 × 8 = 24", "S = ½ × AB × CD"],
  },
  {
    step: 3,
    title: "两个相等，求 CD",
    words: ["CD", "4.8", "5", "24", "除以"],
    lines: ["½ × 10 × CD = 24", "CD = 4.8"],
  },
];

describe("认步骤", () => {
  it("说了第几步", () => {
    expect(stepFromMention("第2步为什么", 3, 3)).toBe(2);
    expect(stepFromMention("第二步怎么来的", 3, 3)).toBe(2);
    expect(stepFromMention("刚才那步没懂", 3, 3)).toBe(2);
    expect(stepFromMention("这一步为什么除以5", 3, 3)).toBe(3);
    expect(stepFromMention("题目里的条件怎么用", 3, 3)).toBe(0);
    expect(stepFromMention("第9步", 3, 3)).toBeNull();
  });
  it("关键词", () => {
    const id = (q: string, cur = 3, fin = false) =>
      identifyStep({ question: q, steps: STEPS, current: cur, finished: fin })
        ?.step ?? null;
    expect(id("为什么用勾股定理求斜边？")).toBe(1);
    expect(id("½ × AB × CD 为什么也是面积？")).toBe(2);
    expect(id("4.8 是怎么来的")).toBe(3);
    expect(id("为什么")).toBeNull();
  });
  it("圈了", () => {
    const items = [
      { step: 0, x: 0, y: 0, w: 300, h: 200 },
      { step: 2, x: 400, y: 100, w: 300, h: 40 },
      { step: 3, x: 400, y: 200, w: 300, h: 40 },
    ];
    expect(stepFromCircle({ x: 450, y: 95, w: 200, h: 50 }, items)?.step).toBe(
      2,
    );
    expect(
      identifyStep({
        question: "第3步",
        steps: STEPS,
        current: 3,
        finished: false,
        circle: { x: 450, y: 95, w: 200, h: 50 },
        items,
      })?.how,
    ).toBe("circle");
  });
  it("模型说的步", () => {
    expect(stepFromModel("步：2", 3)).toBe(2);
    expect(stepFromModel("步：读题", 3)).toBe(0);
    expect(stepFromModel("步：7", 3)).toBeNull();
  });
});

describe("作答对步骤", () => {
  it("第 3 行丢了 ½", () => {
    const s = parseScript(M2);
    const r = matchWork(
      ["AB = 10", "S = ½ × 6 × 8 = 24", "CD = 24 ÷ 10 = 2.4"],
      s,
    );
    expect(r.map((x) => x.mark)).toEqual(["ok", "ok", "bad"]);
    expect(r[2]).toMatchObject({ step: 3, qty: "CD", expect: "4.8" });
    expect(r[0].step).toBe(1);
  });
});

describe("朗读的文字", () => {
  it("数字、分数、根号、单位", () => {
    expect(cnInteger(105)).toBe("一百零五");
    expect(cnInteger(12)).toBe("十二");
    expect(cnInteger(10000)).toBe("一万");
    expect(speakText("AB = √(6² + 8²) = 10")).toBe(
      "A B等于根号下六的平方加八的平方，等于十",
    );
    expect(speakText("CD = 24/5 = 4.8")).toBe("C D等于五分之二十四等于四点八");
    expect(speakText("½ × 10")).toBe("二分之一乘十");
    expect(speakText("OA = 0.2 m，G = 30 N")).toBe(
      "O A等于零点二米，G等于三十牛",
    );
    expect(speakText("y = -½x + 2")).toBe("y等于负二分之一x加二");
    expect(speakText("x² - 2x - 3 = 0")).toBe("x的平方减二x减三等于零");
    expect(speakText("$\\frac{6\\times 8}{10}$")).toBe("十分之六乘八");
  });
});

describe("v2 整理", () => {
  it("问的答案对不上板书就去掉，没有问就挖空", () => {
    const s = parseScript(
      `答案（1）：4.8\n第1步：求 CD\n写：CD = 24 ÷ 5 = 4.8\n问：CD 等于多少？ ｜ 5.2 ｜ ｜ 算一算`,
    );
    expect(checkAsks(s).length).toBe(1);
    const notes = finishScript(s, PROBLEM);
    const asks = s.steps.flatMap((st) => st.beats.filter((b) => b.ask));
    expect(asks.length).toBe(1);
    expect(asks[0].ask!.a).toBe("4.8");
    expect(notes.join()).toMatch(/去掉对不上的问/);
  });
  it("没写读：按题干切条件", () => {
    const s = parseScript("答案（1）：4.8\n第1步：a\n写：AB = 10");
    ensureRead(s, PROBLEM);
    expect(s.read.map((r) => r.text)).toContain("AC = 6");
    expect(s.readAsk?.a).toMatch(/求 CD 的长/);
    expect(splitProblem(PROBLEM).asks).toEqual(["求 CD 的长"]);
    ensureAsks(s);
  });
  it("找到读的那段字", () => {
    const sp = locateSpan(PROBLEM, "AC=6")!;
    expect(PROBLEM.slice(sp[0], sp[1])).toBe("AC = 6");
    const sp2 = locateSpan(PROBLEM, "CD⊥AB 于点 D")!;
    expect(PROBLEM.slice(sp2[0], sp2[1])).toBe("CD ⊥ AB 于点 D");
    expect(locateSpan(PROBLEM, "AE = 7")).toBeNull();
  });
});

describe("验算：物理的下标不是方程式", () => {
  it("R₁ + R₂、U₁ + U₂ 不算；真方程式照认", () => {
    expect(equationsIn("R = R₁ + R₂ = 10 + 20 = 30 Ω")).toEqual([]);
    expect(equationsIn("U = U₁ + U₂ = 2 V + 4 V")).toEqual([]);
    expect(equationsIn("2H₂ + O₂ = 2H₂O")).toHaveLength(1);
    expect(equationsIn("CaCO₃ + 2HCl = CaCl₂ + H₂O + CO₂↑")).toHaveLength(1);
    expect(equationsIn("Fe + CuSO₄ = FeSO₄ + Cu")).toHaveLength(1);
  });
});

describe("12-17 实测的坑", () => {
  it("读的第 3 段写了「老师说：」不拆行，每条读都留下", () => {
    const s = parseScript(`答案（1）：4.8
读：∠C = 90° ｜ 直角 C ｜ 老师说：∠C 是直角。
读：AC = 6 ｜ 长 A C 6 ｜ 老师说：直角边 AC 等于 6。
读：BC = 8 ｜ 长 B C 8 ｜ 说：另一条直角边 BC 等于 8。
读：CD ⊥ AB 于点 D ｜ 直角 D；描 C D ｜ 老师用自己的话说这个条件（一句）
读问：这道题要我们求什么？ ｜ CD 的长 ｜ CD
第1步：先求斜边
说：用勾股定理。
写：AB = 10
第2步：面积
说：面积算两遍。
写：S = 24
写：CD = 4.8`);
    expect(s.read.map((r) => r.text)).toEqual([
      "∠C = 90°",
      "AC = 6",
      "BC = 8",
      "CD ⊥ AB 于点 D",
    ]);
    expect(s.read[0].say).toBe("∠C 是直角。");
    expect(s.read[2].say).toBe("另一条直角边 BC 等于 8。");
    expect(s.read[3].say).toBeUndefined();
    expect(s.steps).toHaveLength(2);
  });
  it("P₂O₅ 的方程式照认", () => {
    expect(equationsIn("4P + 5O₂ = 2P₂O₅")).toHaveLength(1);
  });
  it("不写 LaTeX 的方程式：全角等号、△ 夹中间都认，配平照查", () => {
    expect(equationsIn("2KMnO₄ ＝△＝ K₂MnO₄ + MnO₂ + O₂↑")).toHaveLength(1);
    expect(equationsIn("2KMnO₄ △ K₂MnO₄ + MnO₂ + O₂↑")).toHaveLength(1);
    expect(checkBalance("2KMnO₄ ＝△＝ K₂MnO₄ + MnO₂ + O₂↑")).toBe(true);
    expect(checkBalance("2KMnO₄ △ K₂MnO₄ + MnO₂ + O₂↑")).toBe(true);
    expect(checkBalance("KMnO₄ ＝ K₂MnO₄ + MnO₂ + O₂↑")).toBe(false);
  });
});

describe("LaTeX → 手写写法", () => {
  it("分数、根号、上下标、度、化学式", () => {
    expect(handText("k = -\\frac{1}{2}")).toBe("k = -½");
    expect(handText("y = -\\frac{1}{2}x + 2")).toBe("y = -½x + 2");
    expect(handText("CD=\\frac{24}{5}=4.8")).toBe("CD=24/5=4.8");
    expect(handText("$\\frac{x+1}{2}$")).toBe("(x+1)/2");
    expect(handText("AB=\\sqrt{6^2+8^2}=10")).toBe("AB=√(6²+8²)=10");
    expect(handText("R_{1}+R_2")).toBe("R₁+R₂");
    expect(handText("\\angle C=90^\\circ")).toBe("∠C=90°");
    expect(handText("$\\frac12 AC\\cdot BC$")).toBe("½ AC × BC");
    expect(handText("\\ce{2H2 + O2 ->[点燃] 2H2O}")).toBe(
      "2H₂ + O₂ =点燃= 2H₂O",
    );
    expect(handText("S=\\frac{1}{2}\\times 6 \\times 8")).toBe("S=½ × 6 × 8");
    expect(handText("没有公式的话")).toBe("没有公式的话");
  });
  it("朗读照样读得出", () => {
    expect(speakText("k = -\\frac{1}{2}")).toBe("k等于负二分之一");
    expect(speakText("CD = \\frac{24}{5}")).toBe("C D等于五分之二十四");
  });
});

describe("v2 提示词的真实输出（12-17 录的 10 道题）", () => {
  const v2 = scriptsV2 as unknown as { r1: Record<string, string> };
  const problems = recognizedFx as unknown as Record<string, { text: string }>;
  for (const [id, text] of Object.entries(v2.r1)) {
    it(`${id}：有读题条件、1–3 个问、板上没有 LaTeX`, () => {
      const s = parseScript(text);
      finishScript(s, problems[id].text);
      expect(s.read.length).toBeGreaterThan(0);
      expect(s.readAsk).not.toBeNull();
      const asks = s.steps.flatMap((st) => st.beats.filter((b) => b.ask));
      expect(asks.length).toBeGreaterThanOrEqual(1);
      expect(asks.length).toBeLessThanOrEqual(3);
      for (const st of s.steps) {
        for (const b of st.beats) {
          for (const w of b.write) {
            expect(w).not.toMatch(/\\[a-zA-Z]+|\$/);
          }
        }
      }
      // 读题的话不是提示词里的占位字
      for (const r of s.read) {
        expect(r.say ?? "").not.toMatch(/自己的话|这个条件（/);
      }
    });
  }
});
