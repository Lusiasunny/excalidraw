import { buildFigure } from "../figure/index";

import problems from "./__fixtures__/problems.json";
import scripts from "./__fixtures__/scripts.json";
import { attachMarks, autoMark, layersMentioned, resolveName } from "./marks";
import { countParts, parseScript, sayTitle, splitSay } from "./script";
import { checkTry, choiceTryIt, makeTryIt } from "./tryit";
import { checkBalance, verifyScript } from "./verify";

const P = problems as Record<string, { text: string; answers: string[] }>;
const S = scripts as Record<string, Record<string, string>>;

describe("行格式解析（40 份模型实际写的脚本：免费模型 3 轮 + glm-4.6v）", () => {
  for (const [run, set] of Object.entries(S)) {
    for (const [id, text] of Object.entries(set)) {
      it(`${run} ${id}：2–6 步，每问的答案能拿到或能补`, () => {
        const s = parseScript(text);
        expect(s.steps.length).toBeGreaterThanOrEqual(2);
        expect(s.steps.length).toBeLessThanOrEqual(6);
        for (const st of s.steps) {
          expect(st.title.length).toBeGreaterThan(0);
          for (const b of st.beats) {
            expect(b.say.length).toBeLessThanOrEqual(60);
          }
        }
        const v = verifyScript({ problem: P[id].text, script: s });
        // 已知会错的只有 C1（模型常漏第 3、4 问）这类缺答案，走追问；不该要求整段重来
        expect(v.redo, JSON.stringify(v.issues)).toBe(false);
        for (let k = 1; k <= countParts(P[id].text); k++) {
          expect(
            s.answers[k] ??
              v.filled[k] ??
              (v.missing.includes(k) ? "追问" : undefined),
          ).toBeTruthy();
        }
      });
    }
  }

  it("写了几遍：取最后一份完整的（r1 M2 第一遍答案写成 12/5，最后一遍是 24/5）", () => {
    const s = parseScript(S.r1.M2);
    expect(s.redraft).toBe(true);
    expect(s.answers[1]).toContain("24");
  });

  it("第一遍写一半就放弃（r3 M4）：用后面完整的那份", () => {
    const s = parseScript(S.r3.M4);
    expect(s.steps.length).toBeGreaterThanOrEqual(3);
  });

  it("占位标题、引号、重复标签、行尾的（注：…）都去掉", () => {
    const s = parseScript(`答案（1）：15 N
第1步：这一步的小标题
说：“先找支点和力臂。”
标：“标：圈 O”
写：“$F=\\frac{30\\times0.2}{0.4}=15\\ \\text{N}$” （注：此处修正之前力臂计算错误）
第2步：代入
说：老师：最后代入数。`);
    expect(s.steps).toHaveLength(2);
    expect(s.steps[0].beats[0].say).toBe("先找支点和力臂。");
    expect(s.steps[0].beats[0].marks[0]).toMatchObject({ act: "圈", on: "O" });
    expect(s.steps[0].beats[0].write[0]).not.toContain("注");
    expect(s.steps[1].beats[0].say).toBe("最后代入数。");
  });

  it("太长的一句按标点切开", () => {
    const parts = splitSay(
      "因为AB是直径，所以∠ACB=90°，这是直径所对的圆周角是直角这条性质；再看∠ABC=30°，30°角所对的直角边等于斜边的一半，所以AB=2AC=6。",
    );
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.length <= 60)).toBe(true);
  });

  it("超过 6 步合并相邻的步", () => {
    const text = Array.from(
      { length: 8 },
      (_, i) => `第${i + 1}步：t${i}\n说：第 ${i} 句。`,
    ).join("\n");
    expect(parseScript(`答案（1）：1\n${text}`).steps).toHaveLength(6);
  });
});

describe("验算", () => {
  const base = (answer: string, write: string) =>
    parseScript(
      `答案（1）：${answer}\n第1步：面积法\n说：用面积算两遍。\n写：${write}\n第2步：算\n说：得出结果。`,
    );

  it("答案和过程不一致（实测：答案行 12/5，过程算 48/10）", () => {
    const v = verifyScript({
      problem: P.M2.text,
      script: base(
        "$\\frac{12}{5}$",
        "$CD=\\frac{6\\times8}{10}=\\frac{48}{10}=4.8$",
      ),
    });
    expect(v.redo).toBe(true);
    expect(v.issues[0].kind).toBe("不一致");
  });

  it("算式算错", () => {
    const v = verifyScript({
      problem: P.M2.text,
      script: base("4.6", "$CD=6\\times8÷10=4.6$"),
    });
    expect(v.issues.map((i) => i.kind)).toContain("算错");
  });

  it("带单位的算式也能算", () => {
    const v = verifyScript({
      problem: P.P3.text,
      script: parseScript(
        `答案（1）：2 V\n答案（2）：20 Ω\n第1步：求U1\n说：串联电流相等。\n写：$U_1=IR_1=0.2\\,\\text{A}\\times10\\,\\Omega=2\\,\\text{V}$\n第2步：求R2\n说：再算R2。\n写：$R_2=\\frac{6-2}{0.2}=20\\,\\Omega$`,
      ),
    });
    expect(v.redo, JSON.stringify(v.issues)).toBe(false);
    expect(v.passed.some((p) => p.includes("一致"))).toBe(true);
  });

  it("化学方程式配平", () => {
    expect(
      checkBalance("$\\ce{2KMnO4 ->[\\Delta] K2MnO4 + MnO2 + O2 ^}$"),
    ).toBe(true);
    expect(checkBalance("2KMnO₄ =△= K₂MnO₄ + MnO₂ + O₂↑")).toBe(true);
    expect(
      checkBalance(
        "\\ce{CaCO_{3} + 2HCl = CaCl_{2} + H_{2}O + CO_{2}\\uparrow}",
      ),
    ).toBe(true);
    expect(checkBalance("\\ce{Ca(OH)2 + CO2 = CaCO3 v + H2O}")).toBe(true);
    expect(checkBalance("\\ce{2H2O2 =MnO2= 2H2O + O2 ^}")).toBe(true);
    expect(checkBalance("\\ce{KMnO4 -> K2MnO4 + MnO2 + O2}")).toBe(false);
    expect(checkBalance("\\ce{H2O2 -> H2O + O2}")).toBe(false);
    expect(checkBalance("CuSO4·5H2O = CuSO4 + 5H2O")).toBe(true);
    expect(checkBalance("加热高锰酸钾")).toBe(null);
  });

  it("方程式写在步骤里、没写进答案行（实测 C2）：从步骤里补", () => {
    const v = verifyScript({
      problem: P.C2.text,
      script: parseScript(S.r3.C2),
    });
    expect(v.filled[1]).toMatch(/CaCO3/);
  });

  it("要范围的问没写范围、要坐标的没写坐标：追问", () => {
    const s = parseScript(
      "答案（1）：b=-2，c=-3\n答案（2）：1和-4\n答案（3）：3\n第1步：a\n说：一。\n第2步：b\n说：二。",
    );
    const v = verifyScript({ problem: P.M1.text, script: s });
    expect(v.missing).toEqual([2, 3]);
    expect(v.redo).toBe(false);
  });

  it("几何答案和图量出来的不一致", () => {
    const fig = buildFigure(
      "点 C 0 0\n点 A 0 6\n点 B 8 0\n线段 A B\n直角 C A B\n点 D 垂足 C 到 A B\n线段 C D",
    );
    const measure = (a: string, b: string) => {
      const p = fig.world[a];
      const q = fig.world[b];
      return p && q ? Math.hypot(p[0] - q[0], p[1] - q[1]) : null;
    };
    const ok = verifyScript({
      problem: P.M2.text,
      script: base("CD = 4.8", "$CD=48÷10=4.8$"),
      measure,
    });
    expect(ok.issues).toEqual([]);
    const bad = verifyScript({
      problem: P.M2.text,
      script: base("CD = 5", "$CD=50÷10=5$"),
      measure,
    });
    expect(bad.issues.map((i) => i.kind)).toContain("图不一致");
  });

  it("讲解里说「之前算错了」：整段重来", () => {
    const s = parseScript(
      "答案（1）：6\n第1步：a\n说：不对，应该是 6，之前算错了。\n第2步：b\n说：所以 AB=6。",
    );
    expect(verifyScript({ problem: P.M4.text, script: s }).redo).toBe(true);
  });
});

describe("标注", () => {
  const m2 = buildFigure(
    "点 C 0 0\n点 A 0 6\n点 B 8 0\n线段 A B\n直角 C A B\n点 D 垂足 C 到 A B\n线段 C D\n直角 D C B",
  );
  const p3 = buildFigure(
    "模板 电路 串联 电源=U 开关=S 电流表=A 电阻=R1 电阻=R2\n并联 电压表=V 在=R1",
  );

  it("最长匹配：∠ACB 先于 AC；△ABC 不当成线段", () => {
    expect(autoMark("因为∠ACB=90°", m2.anchors)).toMatchObject({
      on: "∠ACB",
      act: "圈",
    });
    expect(autoMark("$\\angle ACB=90^\\circ$", m2.anchors)?.on).toBe("∠ACB");
    expect(autoMark("△ABC 的面积", m2.anchors)).toBe(null);
    expect(autoMark("先求斜边 AB", m2.anchors)).toMatchObject({
      on: "AB",
      act: "荧光",
    });
    expect(autoMark("CD⊥AB", m2.anchors)).toMatchObject({ act: "直角" });
  });

  it("单位里的字母不当成器材（6 V 不是电压表）", () => {
    expect(autoMark("电源电压是 6 V", p3.anchors)).toBe(null);
    expect(autoMark("电压表 V 测的是 R₁ 两端的电压", p3.anchors)?.on).toBe(
      "R1",
    );
  });

  it("模型的名字对得上才用：∠C → ∠ACB，R₁ → R1，「这个酒精灯」→ 酒精灯", () => {
    expect(resolveName("∠C", m2.anchors)).toBe("∠ACB");
    expect(resolveName("BA", m2.anchors)).toBe("BA");
    expect(resolveName("R₁", p3.anchors)).toBe("R1");
    const c1 = buildFigure(
      "模板 装置 高锰酸钾制氧排水法\n标签 a 酒精灯\n标签 b 集气瓶",
    );
    expect(resolveName("这个酒精灯", c1.anchors)).toBe("酒精灯");
    expect(resolveName("△ABC", m2.anchors)).toBe(null);
  });

  it("同一步里不反复标同一个东西", () => {
    const s = parseScript(
      "答案（1）：4.8\n第1步：a\n说：先看 AB。\n说：AB 是斜边。\n说：再看 CD。\n第2步：b\n说：结束。",
    );
    attachMarks(s, m2);
    expect(s.steps[0].beats.map((b) => b.marks[0]?.on ?? "")).toEqual([
      "AB",
      "",
      "CD",
    ]);
  });

  it("讲解层：说到名字时画", () => {
    expect(layersMentioned("过 C 作 CD 垂直于 AB", ["CD", "G"])).toEqual([
      "CD",
    ]);
    expect(layersMentioned("重力 G 竖直向下", ["CD", "G", "F"])).toEqual(["G"]);
    expect(layersMentioned("u 大于 2f", ["f", "2f"])).toEqual(["2f"]);
  });
});

describe("你来试", () => {
  it("挖空最后一个算出数值的式子，分数小数都算对", () => {
    const t = makeTryIt(parseScript(S.r3.M2));
    expect(t?.kind).toBe("number");
    expect(checkTry(t!, "4.8")).toBe(true);
    expect(checkTry(t!, "24/5")).toBe(true);
    expect(checkTry(t!, "5")).toBe(false);
  });
  it("没有算式的题（化学现象）用模型写的「试：」或让学生先想", () => {
    const t = makeTryIt(parseScript(S["46v"].C2));
    expect(t?.kind === "text" || t?.kind === "reveal").toBe(true);
  });
  it("快模型出的选择题：正确选项要对得上验算过的答案，错误选项不能也对", () => {
    const s = parseScript(
      "答案（1）：倒立缩小的实像\n答案（2）：60～70 cm\n第1步：看物距\n说：u=30 cm。\n第2步：成像\n说：u>2f。\n说：成倒立缩小的实像。",
    );
    const t = choiceTryIt(
      {
        part: 1,
        q: "u>2f 时成什么像？",
        a: "倒立缩小的实像",
        wrong: ["倒立放大的实像", "正立放大的虚像"],
      },
      s,
    )!;
    expect(t.kind).toBe("choice");
    expect(t.options).toHaveLength(3);
    expect(t.options).toContain("倒立缩小的实像");
    // 答案第一次出现在第 2 步：选择题放在第 2 步前面
    expect(t.step).toBe(1);
    expect(checkTry(t, "倒立缩小的实像")).toBe(true);
    expect(checkTry(t, "倒立放大的实像")).toBe(false);
    // 不合格：正确选项和答案对不上、错误选项也对、没有问号、选项里写「正确」
    expect(
      choiceTryIt(
        { part: 1, q: "成什么像？", a: "正立放大的虚像", wrong: ["a1", "b1"] },
        s,
      ),
    ).toBeNull();
    expect(
      choiceTryIt(
        {
          part: 1,
          q: "成什么像？",
          a: "倒立缩小的实像",
          wrong: ["倒立缩小的实像。", "实像"],
        },
        s,
      ),
    ).toBeNull();
    expect(
      choiceTryIt(
        {
          part: 1,
          q: "成什么像",
          a: "倒立缩小的实像",
          wrong: ["倒立放大的实像", "虚像"],
        },
        s,
      ),
    ).toBeNull();
    expect(
      choiceTryIt(
        {
          part: 1,
          q: "成什么像？",
          a: "倒立缩小的实像（正确）",
          wrong: ["倒立放大的实像", "虚像"],
        },
        s,
      ),
    ).toBeNull();
    // 数值：按值比
    expect(
      choiceTryIt(
        {
          part: 2,
          q: "光屏在哪个范围？",
          a: "60~70 cm",
          wrong: ["50~60 cm", "70 cm 以外"],
        },
        s,
      )?.answer,
    ).toBe("60~70 cm");
  });
  it("照抄格式说明里的括号要去掉（实测 P4「（整道题只要一行）」）", () => {
    const s = parseScript(
      "答案（1）：30 cm\n第1步：x\n说：y。\n第2步：z\n说：w。\n试：同学们，物距是多少呀？（整道题只要一行）｜30cm",
    );
    expect(s.tries[0].q).toBe("同学们，物距是多少呀？");
  });
  it("模型在「试：」里写的错误答案能读出来；照抄格式说明的不算", () => {
    expect(
      parseScript(
        "答案（1）：a\n第1步：x\n说：y。\n第2步：z\n说：w。\n试：成什么像？｜倒立缩小的实像｜倒立放大的实像",
      ).tries[0].wrong,
    ).toEqual(["倒立放大的实像"]);
    const s = parseScript(
      "答案（1）：a\n第1步：x\n说：y。\n第2步：z\n说：w。\n说：v。\n试：问题｜对的｜一个常见的错误答案｜另一个常见的错误答案",
    );
    expect(s.tries[0].wrong).toEqual([]);
  });
});

describe("作图题的空答案（12-14 真模型 P2）", () => {
  const problem =
    "6. 如图，木块静止在倾角为 30° 的斜面上。请画出木块受到的重力 G 和斜面对木块的支持力 F 的示意图。";
  const withAnswer = (a: string) =>
    parseScript(
      `答案（1）：${a}\n第1步：重力\n说：重力竖直向下。\n第2步：支持力\n说：支持力垂直斜面向上。\n说：画好了。`,
    );
  it("「无具体数值答案，为画图题」「同上」「如图」要追问", () => {
    for (const a of [
      "（无具体数值答案，为画图题）",
      "（同上）",
      "如图",
      "略",
    ]) {
      const v = verifyScript({ problem, script: withAnswer(a) });
      expect(v.missing, a).toEqual([1]);
      expect(v.issues[0].text).toContain("作图题");
    }
  });
  it("写清了方向的不追问（包括「如图所示（……竖直向下）」）", () => {
    for (const a of [
      "重力 G 作用在重心，竖直向下；支持力 F 垂直斜面向上",
      "如图所示（木块受重力G竖直向下，支持力F垂直斜面向上）",
    ]) {
      expect(
        verifyScript({ problem, script: withAnswer(a) }).missing,
        a,
      ).toEqual([]);
    }
  });
});

describe("步骤标题（12-14 真模型 M3、P4 标题把公式截成半截）", () => {
  it("在公式外的逗号处断开，不截断公式", () => {
    expect(sayTitle("所以解析式为$y=-\\dfrac{1}{2}x+2$，记住")).toBe(
      "所以解析式为",
    );
    expect(sayTitle("像距范围是 $f < v < 2f$，也就是")).toBe(
      "像距范围是 $f < v < 2f$",
    );
    expect(sayTitle("先看第一问，用待定系数法")).toBe("先看第一问");
    expect(sayTitle("同学们，我们先看物距和焦距的关系")).toBe(
      "我们先看物距和焦距的关系",
    );
    expect(sayTitle("好，首先，求斜边AB的长度")).toBe("求斜边AB的长度");
    expect(sayTitle("嗯，$AB=10$，所以")).toBe("$AB=10$");
    expect(sayTitle("同学们，")).toBe("同学们");
    expect(sayTitle("老师同学们，我们可以用交点式来求")).toBe(
      "我们可以用交点式来求",
    );
    expect(sayTitle("一二三四五六七八九十一二三四五六")).toBe(
      "一二三四五六七八九十一二三四",
    );
  });
});

describe("步骤标题：第一句只有一个长公式", () => {
  it("整个公式当标题", () => {
    expect(
      sayTitle(
        "$R_2 = \\frac{U_2}{I} = \\frac{4\\,\\text{V}}{0.2\\,\\text{A}}$",
      ),
    ).toBe("$R_2 = \\frac{U_2}{I} = \\frac{4\\,\\text{V}}{0.2\\,\\text{A}}$");
  });
});
