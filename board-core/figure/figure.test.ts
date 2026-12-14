import fs from "node:fs";
import path from "node:path";

import { compileExpr, evalExpr, nearlyEqual } from "./expr";

import { parseProgram } from "./parse";
import { toSVG } from "./svg";

import modelV2 from "./__fixtures__/model-v2-41v.json";
import { REFERENCE } from "./__fixtures__/reference";

import { buildFigure, measure } from "./index";

const texts = (fig: ReturnType<typeof buildFigure>) =>
  fig.prims.flatMap((p) => (p.kind === "text" ? [p.text] : []));

const dump = (id: string, fig: ReturnType<typeof buildFigure>) => {
  const dir = process.env.FIG_OUT;
  if (dir) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.svg`), toSVG(fig));
    fs.writeFileSync(path.join(dir, `${id}-given.svg`), toSVG(fig, 0));
  }
};

describe("算式求值", () => {
  it("认识课本和 LaTeX 的写法", () => {
    expect(evalExpr("√(6²+8²)")).toBe(10);
    expect(evalExpr("6×8÷10")).toBeCloseTo(4.8);
    expect(evalExpr("\\frac{24}{5}")).toBeCloseTo(4.8);
    expect(evalExpr("3√3")).toBeCloseTo(5.196, 3);
    expect(evalExpr("1/2*4*2")).toBe(4);
    expect(compileExpr("-0.5x+2")({ x: 4 })).toBeCloseTo(0);
    expect(compileExpr("x^2-2x-3")({ x: 3 })).toBeCloseTo(0);
    expect(nearlyEqual(4.8, 24 / 5)).toBe(true);
  });
  it("不执行代码", () => {
    expect(() => evalExpr("process.exit(1)")).toThrow();
    expect(() => evalExpr("constructor")).toThrow();
  });
});

describe("解析的容错", () => {
  it("写第二遍时只取第一遍", () => {
    const p = parseProgram(
      "点 A 0 0\n点 B 1 0\n线段 A B\n（重新整理）\n点 A 0 0\n点 B 2 0",
    );
    expect(p.redraft).toBe(true);
    expect(p.stmts.filter((s) => s.kw === "点")).toHaveLength(2);
  });
  it("去掉行尾解释、行首序号、冒号", () => {
    const p = parseProgram(
      "1. 点：A 0 0（原点）\n- 线段 A B (辅助用)\n点 B 3 0",
    );
    expect(p.stmts.map((s) => s.kw)).toEqual(["点", "线段", "点"]);
    expect(p.stmts[0].args).toEqual(["A", "0", "0"]);
  });
  it("第 n 步", () => {
    const p = parseProgram("虚线 C D 第 2 步");
    expect(p.stmts[0].step).toBe(2);
    expect(p.stmts[0].args).toEqual(["C", "D"]);
  });
});

describe("十道测试题的参考图程序", () => {
  for (const [id, ref] of Object.entries(REFERENCE)) {
    it(`${id} 没有错误`, () => {
      const fig = buildFigure(ref.program, { labels: ref.labels });
      dump(id, fig);
      expect(fig.errors).toEqual([]);
      expect(fig.checks.every((c) => c.ok)).toBe(true);
      expect(fig.w).toBeGreaterThan(100);
      expect(fig.w).toBeLessThanOrEqual(600);
      expect(fig.h).toBeLessThanOrEqual(460);
    });
  }

  it("M2：CD 量出来是 4.8，直角和长度都检查过", () => {
    const fig = buildFigure(REFERENCE.M2.program);
    expect(measure(fig, "C", "D")).toBeCloseTo(4.8, 6);
    expect(fig.checks.map((c) => c.what)).toEqual(
      expect.arrayContaining(["∠ACB=90°", "AC=6", "BC=8", "∠CDB=90°"]),
    );
    // 「直角 C A B」隐含的 AC、BC 自动补上
    expect(fig.anchors.AC?.kind).toBe("segment");
    expect(fig.anchors.BC?.kind).toBe("segment");
    expect(fig.anchors.AD?.kind).toBe("segment");
    expect(texts(fig).sort()).toEqual(["A", "B", "C", "D"]);
  });

  it("M4：顶点写在中间也认（∠ABC=30°）", () => {
    const fig = buildFigure(
      REFERENCE.M4.program.replace("角 B A C 30", "角 A B C 30"),
    );
    expect(fig.errors).toEqual([]);
    expect(measure(fig, "B", "C")).toBeCloseTo(3 * Math.sqrt(3), 6);
  });

  it("M2：直角不对时报出图上的度数", () => {
    const fig = buildFigure(
      "点 C 0 0\n点 A 1 6\n点 B 8 0\n线段 A B\n直角 C A B",
    );
    expect(fig.errors[0]).toMatch(/∠ACB=90°（图上 \d+(\.\d+)?°）/);
  });

  it("M1：坐标轴上的点要在图像上", () => {
    const bad = buildFigure(
      REFERENCE.M1.program.replace("点 B 3 0", "点 B 2 0"),
    );
    expect(bad.errors).toContain("点 B(2, 0) 不在图像上");
    const fig = buildFigure(REFERENCE.M1.program);
    // 讲解层：x 轴下方那一段第 3 步才画，蓝色
    const layer = fig.prims.filter((p) => p.step === 3);
    expect(layer.length).toBeGreaterThan(0);
    expect(layer.every((p) => p.layer === "图像")).toBe(true);
    expect(texts(fig)).toEqual(
      expect.arrayContaining(["A", "B", "C", "D", "O", "x", "y"]),
    );
  });

  it("P2：力是讲解层，方向对", () => {
    const fig = buildFigure(REFERENCE.P2.program);
    const g = fig.anchors.G;
    const f = fig.anchors.F;
    expect(g?.kind).toBe("segment");
    expect(f?.kind).toBe("segment");
    if (g?.kind === "segment" && f?.kind === "segment") {
      expect(g.b[0] - g.a[0]).toBeCloseTo(0, 6);
      expect(g.b[1]).toBeGreaterThan(g.a[1]);
      // 支持力垂直斜面：和斜面方向的点积是 0
      const s = fig.anchors.斜面;
      if (s?.kind === "segment") {
        const dot =
          (f.b[0] - f.a[0]) * (s.b[0] - s.a[0]) +
          (f.b[1] - f.a[1]) * (s.b[1] - s.a[1]);
        expect(Math.abs(dot)).toBeLessThan(1e-6);
      }
    }
    expect(
      fig.prims.filter((p) => p.layer === "G").every((p) => p.step === 1),
    ).toBe(true);
    expect(texts(fig)).toContain("30°");
  });

  it("P3：串联四个元件、电压表并在 R₁ 两端", () => {
    const fig = buildFigure(REFERENCE.P3.program);
    for (const n of ["U", "S", "A", "R1", "R2", "V"]) {
      expect(fig.anchors[n]?.kind).toBe("box");
    }
    expect(texts(fig)).toEqual(
      expect.arrayContaining(["R₁", "R₂", "S", "A", "V", "U"]),
    );
    const v = fig.anchors.V;
    const r1 = fig.anchors.R1;
    if (v?.kind === "box" && r1?.kind === "box") {
      expect(Math.abs(v.at[0] - r1.at[0])).toBeLessThan(2);
    }
  });

  it("P4：刻度和位置对得上，f、2f 是讲解层", () => {
    const fig = buildFigure(REFERENCE.P4.program);
    expect(texts(fig)).toEqual(
      expect.arrayContaining(["0", "20", "50", "100", "cm"]),
    );
    const at = (n: string) => {
      const a = fig.anchors[n];
      return a && a.kind !== "segment" ? a.at[0] : NaN;
    };
    expect(at("蜡烛")).toBeCloseTo(at("20cm"), 0);
    expect(at("凸透镜")).toBeCloseTo(at("50cm"), 0);
    expect(at("2F")).toBeCloseTo(at("30cm"), 0);
    expect(
      fig.prims.filter((p) => p.layer === "2f").every((p) => p.step === 1),
    ).toBe(true);
  });

  it("C1、C2：器材都有锚点，标签都标上", () => {
    const c1 = buildFigure(REFERENCE.C1.program);
    for (const n of [
      "酒精灯",
      "集气瓶",
      "试管",
      "棉花",
      "导管",
      "水槽",
      "铁架台",
      "a",
      "b",
    ]) {
      expect(c1.anchors[n], n).toBeTruthy();
    }
    expect(texts(c1)).toEqual(expect.arrayContaining(["a", "b"]));
    const c2 = buildFigure(REFERENCE.C2.program);
    for (const n of [
      "长颈漏斗",
      "长颈漏斗下端",
      "锥形瓶",
      "澄清石灰水",
      "导管",
      "试管",
    ]) {
      expect(c2.anchors[n], n).toBeTruthy();
    }
    expect(texts(c2)).toEqual(
      expect.arrayContaining(["长颈漏斗", "锥形瓶", "澄清石灰水"]),
    );
    // 识题读到的标签能对上器材名的，图程序没写也自动补
    const c2b = buildFigure("模板 装置 二氧化碳制取并检验", {
      labels: ["长颈漏斗", "锥形瓶", "澄清石灰水"],
    });
    expect(texts(c2b)).toEqual(
      expect.arrayContaining(["长颈漏斗", "锥形瓶", "澄清石灰水"]),
    );
  });

  it("物理化学的器材整件出现，数学图一笔一笔画", () => {
    expect(
      buildFigure(REFERENCE.C1.program).prims.every(
        (p) => p.reveal === "appear",
      ),
    ).toBe(true);
    expect(
      buildFigure(REFERENCE.M2.program).prims.every((p) => p.reveal === "draw"),
    ).toBe(true);
  });
});

describe("模型实际写的图程序（12-14 第二版，旧语法）", () => {
  const m = modelV2 as Record<string, string>;
  it("M1：旧写法的坐标系和曲线也认，写了第二遍只取第一遍", () => {
    const fig = buildFigure(m.M1);
    dump("old-M1", fig);
    expect(fig.errors).toEqual([]);
    expect(fig.kind).toBe("函数");
  });
  it("M3：「直线 -0.5x + 2 -1 5」这种带空格的表达式也认", () => {
    const fig = buildFigure(m.M3);
    dump("old-M3", fig);
    expect(fig.errors).toEqual([]);
  });
  it("P1：照抄了占位词的杠杆模板也能画", () => {
    const fig = buildFigure(m.P1);
    dump("old-P1", fig);
    expect(fig.errors).toEqual([]);
    expect(fig.anchors.O).toBeTruthy();
    expect(fig.anchors.OB).toBeTruthy();
  });
  it("P3：冒号写法、并联写在同一行", () => {
    const fig = buildFigure(m.P3);
    dump("old-P3", fig);
    expect(fig.errors).toEqual([]);
    expect(fig.anchors.V).toBeTruthy();
  });
  it("P4、C1、C2：模板后面的多余行忽略", () => {
    for (const id of ["P4", "C1", "C2"]) {
      const fig = buildFigure(m[id]);
      dump(`old-${id}`, fig);
      expect(fig.errors, id).toEqual([]);
    }
    const c1 = buildFigure(m.C1);
    expect(texts(c1)).toEqual(expect.arrayContaining(["a", "b"]));
  });
  it("M2、M4：语法写错的地方报给模型改", () => {
    expect(buildFigure(m.M2).errors.length).toBeGreaterThan(0);
    expect(buildFigure(m.M4).errors.length).toBeGreaterThan(0);
  });
});
