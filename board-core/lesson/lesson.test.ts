import { buildFigure } from "../figure/index";

import problems from "./__fixtures__/problems.json";
import scripts from "./__fixtures__/scripts.json";
import {
  addCircles,
  figureConflicts,
  pruneLengths,
  pruneSegments,
  repairAngles,
} from "./figcheck";
import { planFigure } from "./figrules";
import {
  attachMarks,
  autoMark,
  autoMarks,
  layersMentioned,
  resolveName,
} from "./marks";
import {
  countParts,
  parseMarks,
  parseScript,
  sayTitle,
  splitSay,
} from "./script";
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

  it("板书先写反应物、生成物，下一句再配平（12-15 C1）：不算没配平；答案里没配平、或后面没写配平的还算错", () => {
    const head =
      "答案（1）：酒精灯、集气瓶\n答案（2）：$\\ce{2KMnO4 ->[\\Delta] K2MnO4 + MnO2 + O2 ^}$\n答案（3）：防止高锰酸钾粉末进入导管\n答案（4）：防止水倒吸使试管炸裂\n";
    const steps = (second: string) =>
      `第1步：写方程式\n说：先写反应物和生成物。\n写：$\\ce{KMnO4 ->[\\Delta] K2MnO4 + MnO2 + O2 ^}$\n说：再配平。${second}\n第2步：作用\n说：棉花挡住粉末，水会倒吸。`;
    const ok = verifyScript({
      problem: P.C1.text,
      script: parseScript(
        head + steps("\n写：$\\ce{2KMnO4 ->[\\Delta] K2MnO4 + MnO2 + O2 ^}$"),
      ),
    });
    expect(ok.issues.filter((i) => i.kind === "配平")).toEqual([]);
    expect(ok.passed.join()).toContain("是配平前的样子");
    // 后面没写配平的
    const bad = verifyScript({
      problem: P.C1.text,
      script: parseScript(head.replace("2KMnO4 ->", "KMnO4 ->") + steps("")),
    });
    expect(bad.issues.some((i) => i.kind === "配平")).toBe(true);
    expect(bad.redo).toBe(true);
    // 答案里的没配平：板书上有配平的也算错
    const ans = verifyScript({
      problem: P.C1.text,
      script: parseScript(
        head.replace("2KMnO4 ->", "KMnO4 ->") +
          steps("\n写：$\\ce{2KMnO4 ->[\\Delta] K2MnO4 + MnO2 + O2 ^}$"),
      ),
    });
    expect(ans.issues.some((i) => i.kind === "配平")).toBe(true);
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

  it("最长匹配：∠ACB 先于 AC；△ABC 是三角形不是线段；说 ∠ACB=90° 时画直角", () => {
    expect(autoMark("因为∠ACB=90°", m2.anchors)).toMatchObject({
      on: "∠ACB",
      act: "直角",
    });
    expect(autoMark("$\\angle ACB=90^\\circ$", m2.anchors)?.on).toBe("∠ACB");
    expect(autoMark("∠ACB 是锐角", m2.anchors)?.act).toBe("圈");
    expect(autoMark("△ABC 的面积", m2.anchors)).toMatchObject({
      on: "△CAB",
      act: "荧光",
    });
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
    expect(resolveName("△ABC", m2.anchors)).toBe("△CAB");
    expect(resolveName("$B(8,0)$", m2.anchors)).toBe("B");
    expect(resolveName("AB=10", m2.anchors)).toBe("AB");
    expect(resolveName("CDB", m2.anchors)).toBe("∠CDB");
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

describe("漏标（12-15 手机测试 10 道题逐句看出来的）", () => {
  const M1 =
    "坐标系 x=-3..6 y=-5..5\n曲线 y=x^2-2*x-3 x=-1.8..3.8\n点 O 0 0\n点 A -1 0\n点 B 3 0\n点 C 0 -3\n点 D 1 -4";
  const m1 = buildFigure(M1);
  const m3 = buildFigure(
    "坐标系 x=-1..5 y=-1..3\n直线 y=-0.5*x+2 x=-1..5\n点 O 0 0\n点 A 0 2\n点 B 4 0\n线段 A B\n线段 O A\n线段 O B",
  );
  // 12-15 手机测试 M4 的图：30° 画在了 A 处
  const M4_BAD =
    "点 B 0 0\n点 A 6 0\n点 O 中点 A B\n点 C 圆上 O r=3 角=120\n线段 A B\n线段 A C\n线段 B C\n长 A C 3\n角 A B C 30";
  const M4_GOOD =
    "点 B 0 0\n点 A 6 0\n点 O 中点 A B\n点 C 圆上 O r=3 角=60\n线段 A B\n线段 A C\n线段 B C\n长 A C 3\n角 B A C 30";

  it("M1：y<0 时标出图像在 x 轴下方的部分；「A、B 两点」两个都圈", () => {
    expect(m1.anchors.x轴下方?.kind).toBe("path");
    expect(m1.anchors.x轴上方?.kind).toBe("path");
    expect(autoMark("y<0时x在两交点之间", m1.anchors)).toMatchObject({
      on: "x轴下方",
      act: "荧光",
    });
    expect(autoMark("$y \\lt 0$", m1.anchors)?.on).toBe("x轴下方");
    expect(autoMark("当 y>0.5 时", m1.anchors)?.on).not.toBe("x轴上方");
    expect(
      autoMarks("抛物线与x轴交于A(-1,0)、B(3,0)两点", m1.anchors).map(
        (m) => m.on,
      ),
    ).toEqual(["A", "B"]);
    // 原图没有的线段删掉（模型连了 AC、BC、AD、BD、CD）
    const r = pruneSegments(
      `${M1}\n线段 A C\n线段 B C\n线段 A D\n虚线 C D 第2步`,
      P.M1.text,
    );
    expect(r.dropped).toEqual(["AC", "BC", "AD"]);
    expect(r.program).toContain("虚线 C D 第2步");
    expect(pruneSegments(M4_BAD, P.M4.text).dropped).toEqual([]);
  });

  it("M2：标题是「计算 AB 的长度」时标 AB，不标先说到的 AC", () => {
    const m2 = buildFigure(
      "点 C 0 0\n点 A 6 0\n点 B 0 8\n线段 A B\n线段 B C\n线段 C A\n点 D 垂足 C 到 A B\n线段 C D\n直角 C A B\n直角 D C A",
    );
    const text = "代入AC=6，BC=8，算AB。 $AB = \\sqrt{6^2 + 8^2} = 10$";
    expect(autoMark(text, m2.anchors)?.on).toBe("AC");
    expect(autoMark(text, m2.anchors, "计算AB的长度")).toMatchObject({
      on: "AB",
      act: "荧光",
    });
    expect(autoMark("∠C 是直角", m2.anchors)).toMatchObject({
      on: "∠ACB",
      act: "直角",
    });
  });

  it("M3：△AOB 描出来", () => {
    expect(m3.anchors["△OAB"]?.kind).toBe("path");
    expect(
      autoMark("△AOB是直角三角形，OA和OB是直角边", m3.anchors),
    ).toMatchObject({ on: "△OAB", act: "荧光" });
  });

  it("M4：题目说 ⊙O、图程序只写了「点 C 圆上 O」：补上圆", () => {
    const r = addCircles(M4_BAD, P.M4.text);
    expect(r.added).toEqual(["⊙O"]);
    const fig = buildFigure(r.program);
    expect(fig.errors).toEqual([]);
    expect(fig.anchors["⊙O"]).toMatchObject({ kind: "circle" });
    // 已经画了、题目没有 ⊙（拿「圆上」摆点）都不补；第几步的点，圆也第几步画
    expect(addCircles(`${M4_BAD}\n圆 O r=3`, P.M4.text).added).toEqual([]);
    expect(addCircles(M4_BAD, "∠ABC = 30°，AC = 3").added).toEqual([]);
    expect(
      addCircles(M4_BAD.replace("角=120", "角=120 第2步"), P.M4.text).program,
    ).toContain("圆 O C 第2步");
    // 点是自己写的坐标：按题目「C 在 ⊙O 上」过 C、「AB 是 ⊙O 的直径」过 A
    const free = "点 B 0 0\n点 A 6 0\n点 C 1.5 2.6\n点 O 3 0\n线段 A B";
    expect(addCircles(free, P.M4.text).program).toContain("圆 O C");
    expect(addCircles(free, "AB 是 ⊙O 的直径").program).toContain("圆 O A");
  });

  it("M4：题目没给的「长」删掉（12-15 预览手机：模型写了答案的长度，内核报比例不对，图退回照片）", () => {
    const bad = `${M4_BAD}\n长 A B 6\n长 B C 5.2`;
    expect(buildFigure(bad).errors.length).toBeGreaterThan(0);
    const r = pruneLengths(bad, P.M4.text);
    expect(r.dropped).toEqual(["AB=6", "BC=5.2"]);
    expect(r.program).toContain("长 A C 3");
    const fig = buildFigure(r.program);
    expect(fig.errors).toEqual([]);
    // 删完以后角不对，由 repairAngles 挪 C（下一条用例）
    expect(repairAngles(r.program, fig, P.M4.text)?.moved).toEqual([
      "C（按 ∠ABC=30°）",
    ]);
    // 题目里有的数不删（「边长为 4」「AC = 6 cm」）；写成式子的不动
    expect(
      pruneLengths("长 A B 4\n长 A C 6cm", "正方形 ABCD 的边长为 4，AC = 6 cm")
        .dropped,
    ).toEqual([]);
    expect(pruneLengths("长 A B 2*sqrt(3)", "AB = 2√3").dropped).toEqual([]);
  });

  it("M4：圆上的点按题目的角挪到对的位置（不再调模型）", () => {
    const fixed = repairAngles(M4_BAD, buildFigure(M4_BAD), P.M4.text);
    expect(fixed?.moved).toEqual(["C（按 ∠ABC=30°）"]);
    expect(fixed?.program).toContain("点 C 圆上 O r=3 角=60\n");
    const fig = buildFigure(fixed!.program);
    expect(fig.errors).toEqual([]);
    expect(figureConflicts(fig, P.M4.text, ["AB=6", "BC=3√3"])).toEqual([]);
    // 「角 A B C 30」不用改，内核按度数读成 B 处的角
    expect(fig.checks).toContainEqual({ what: "∠ABC=30°", ok: true });
    // 第几步画的点挪了还是第几步；对的图、没有圆上的点的图不动
    const late = M4_BAD.replace("角=120", "角=120 第2步");
    expect(repairAngles(late, buildFigure(late), P.M4.text)?.program).toContain(
      "点 C 圆上 O r=3 角=60 第2步",
    );
    expect(repairAngles(M4_GOOD, buildFigure(M4_GOOD), P.M4.text)).toBeNull();
    const free =
      "点 B 0 0\n点 A 6 0\n点 C 1.5 2.6\n线段 A B\n线段 A C\n线段 B C";
    expect(repairAngles(free, buildFigure(free), P.M4.text)).toBeNull();
  });

  it("M4：图和题目对不上（30° 画错顶点）要发回去改；对的图不报", () => {
    const bad = figureConflicts(buildFigure(M4_BAD), P.M4.text, [
      "AB=6",
      "BC=3√3",
    ]);
    expect(bad.join("；")).toContain("∠ABC=30°（顶点是 B），图上 ∠ABC 是 60°");
    expect(bad.some((e) => e.startsWith("答案 BC=3√3"))).toBe(true);
    const good = buildFigure(M4_GOOD);
    expect(good.errors).toEqual([]);
    expect(figureConflicts(good, P.M4.text, ["AB=6", "BC=3√3"])).toEqual([]);
    // 带单位的长度也认；「AB = 2BC」「AB = 2x」不当成长度
    expect(figureConflicts(good, "∠ABC=30°，AC = 6 cm", ["AB=12 cm"])).toEqual(
      [],
    );
    expect(figureConflicts(good, "AC = 3 cm，AB = 2BC，AB = 2x", [])).toEqual(
      [],
    );
    expect(figureConflicts(good, "AC = 3 cm，BC = 3 cm", []).join()).toContain(
      "BC=3",
    );
    // 两条线相交就有角：说 ∠ACB=90° 时能画直角
    expect(autoMark("所以∠ACB=90°", good.anchors)).toMatchObject({
      on: "∠ACB",
      act: "直角",
    });
    // 答案第 2 行（题目没编号）也和图对一下
    const v = verifyScript({
      problem: P.M4.text,
      script: parseScript(
        "答案（1）：AB=6\n答案（2）：BC=3√3\n第1步：a\n说：x\n第2步：b\n说：y",
      ),
      measure: (a, b) => {
        const w = buildFigure(M4_BAD).world;
        return Math.hypot(w[a][0] - w[b][0], w[a][1] - w[b][1]);
      },
    });
    expect(v.issues.map((i) => i.text).join()).toContain("BC=3√3");
  });

  it("P1：动力臂和阻力臂一起标", () => {
    const p1 = buildFigure(
      "模板 杠杆 支点=O 点=A:0.2 点=B:0.4 挂重=A 拉力=B:上",
    );
    expect(
      autoMarks("关键是找到动力臂和阻力臂。", p1.anchors).map((m) => m.on),
    ).toEqual(["动力臂", "阻力臂"]);
  });

  it("P2：要学生画的力讲到才画；说「垂直于斜面」时标直角", () => {
    const fp = planFigure({
      subject: "物理",
      text: P.P2.text,
      figure: {
        kind: "受力图",
        labels: [{ text: "30°" }, { text: "G" }, { text: "F" }],
        objects: [],
        relations: [],
      },
    });
    expect(fp.how === "rule" && fp.program).toContain("第1步");
    expect(fp.how === "rule" && fp.program).toContain("第2步");
    const p2 = buildFigure(fp.how === "rule" ? fp.program : "");
    expect(autoMark("方向垂直于接触面（斜面）", p2.anchors)).toMatchObject({
      on: "垂直",
      act: "直角",
    });
  });

  it("模型写的标注：一行几个名字、带说明的拆开；方向类画箭头；圈线段改成荧光；漏的直角补上", () => {
    expect(parseMarks("圈A、B").map((m) => m.on)).toEqual(["A", "B"]);
    expect(parseMarks("箭头 OA，箭头 OB").map((m) => m.on)).toEqual([
      "OA",
      "OB",
    ]);
    expect(parseMarks("圈D(1,-4)")).toMatchObject([{ act: "圈", on: "D" }]);
    expect(parseMarks("箭头 OA（阻力臂）")).toMatchObject([{ on: "OA" }]);
    expect(parseMarks("箭头 导管→试管").map((m) => m.on)).toEqual(["导管"]);
    expect(parseMarks("注 D (1,-4)")).toMatchObject([
      { act: "注", on: "D", text: "(1,-4)" },
    ]);
    const good = buildFigure(M4_GOOD);
    const s = parseScript(
      "答案（1）：AB=6\n第1步：利用圆周角定理确定直角\n说：直径所对的圆周角是直角，所以∠ACB=90°。\n标：圈 C\n第2步：求AB\n说：AB=2AC=6。\n标：圈 AB",
    );
    attachMarks(s, good);
    expect(s.steps[0].beats[0].marks.map((m) => `${m.act}${m.on}`)).toEqual([
      "圈C",
      "直角∠ACB",
    ]);
    expect(s.steps[1].beats[0].marks.map((m) => `${m.act}${m.on}`)).toEqual([
      "荧光AB",
    ]);
    const c1 = buildFigure(
      "模板 装置 高锰酸钾制氧排水法\n标签 a 酒精灯\n标签 b 集气瓶",
    );
    const s2 = parseScript(
      "答案（1）：x\n第1步：实验结束的顺序\n说：水会倒吸进试管。\n标：注 倒吸\n第2步：小结\n说：y",
    );
    expect(attachMarks(s2, c1)).toEqual([]);
    // 12-15 预览：M1「圈 顶点D」、标题「求斜边AB的长度」模型标了 AC、BC、P2 两个标注占满还说了「垂直」、C2「通入」
    const m2 = buildFigure(
      "点 C 0 0\n点 A 6 0\n点 B 0 8\n线段 A B\n线段 B C\n线段 C A\n点 D 垂足 C 到 A B\n线段 C D\n直角 C A B",
    );
    expect(resolveName("顶点D", m2.anchors)).toBe("D");
    expect(resolveName("斜边AB", m2.anchors)).toBe("AB");
    expect(resolveName("三角形ABC", m2.anchors)).toBe("△CAB");
    const s3 = parseScript(
      "答案（1）：10\n第1步：求斜边AB的长度\n说：AC和BC是直角边，用勾股定理。\n标：荧光 AC\n标：荧光 BC\n第2步：求顶点D的坐标\n说：用公式算横坐标。\n说：再算纵坐标。",
    );
    attachMarks(s3, m2);
    expect(s3.steps[0].beats[0].marks.map((m) => m.on)).toEqual([
      "AB",
      "AC",
      "BC",
    ]);
    expect(s3.steps[1].beats[0].marks.map((m) => m.on)).toEqual(["D"]);
    const s5 = parseScript(
      "答案（1）：x\n第1步：列方程\n说：抛物线过A(-1,0)、B(3,0)，代入。\n标：圈 A\n第2步：小结\n说：y",
    );
    attachMarks(s5, buildFigure(M1));
    expect(s5.steps[0].beats[0].marks.map((m) => m.on)).toEqual(["A", "B"]);
    const p2 = buildFigure(
      "模板 斜面 倾角=30 木块=中间\n力 G 从=重心 方向=竖直向下 第1步\n力 F 从=接触面 方向=垂直斜面向上 第2步",
    );
    const s4 = parseScript(
      "答案（1）：x\n第1步：分析支持力F\n说：支持力方向垂直于接触面（斜面）。\n标：荧光 接触面\n标：箭头 F\n第2步：小结\n说：y",
    );
    attachMarks(s4, p2);
    expect(s4.steps[0].beats[0].marks.map((m) => `${m.act}${m.on}`)).toEqual([
      "荧光接触面",
      "箭头F",
      "直角垂直",
    ]);
    const c2 = buildFigure("模板 装置 二氧化碳制取并检验");
    expect(
      autoMarks("CO₂通入澄清石灰水，石灰水变浑浊", c2.anchors).map(
        (m) => `${m.act}${m.on}`,
      ),
    ).toEqual(["圈澄清石灰水", "箭头气体流向"]);
    expect(autoMark("防止气体从长颈漏斗口逸出", c2.anchors)?.on).not.toBe(
      "气体流向",
    );
    expect(s2.steps[0].beats[0].marks[0]).toMatchObject({
      act: "箭头",
      on: "倒吸",
    });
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
