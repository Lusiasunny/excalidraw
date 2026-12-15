import { describe, expect, it } from "vitest";

import { SYMBOLS } from "./symbols";
import {
  charWidth,
  glyphOf,
  segments,
  strokeText,
  texToPlain,
  textWidth,
  wrapLine,
} from "./write";

import type { Piece } from "./write";

describe("texToPlain：简单公式直接写，复杂的排成图片", () => {
  it.each([
    ["AB = 10", "AB = 10"],
    ["\\angle ACB = 90^\\circ", "∠ACB = 90°"],
    ["\\angle ACB=90^{\\circ}", "∠ACB=90°"],
    ["R_1", "R₁"],
    ["F_1l_1=F_2l_2", "F₁l₁=F₂l₂"],
    [
      "U_1 = 0.2\\,\\text{A} \\times 10\\,\\Omega = 2\\,\\text{V}",
      "U₁ = 0.2 A × 10 Ω = 2 V",
    ],
    [
      "50\\ \\text{cm} - 20\\ \\text{cm} = 30\\ \\text{cm}",
      "50 cm - 20 cm = 30 cm",
    ],
    ["x^2-2x-3", "x²-2x-3"],
    ["10^{-3}", "10⁻³"],
    ["\\triangle AOB", "△AOB"],
    ["AB \\perp CD", "AB ⊥ CD"],
    ["y \\le 0", "y ≤ 0"],
    ["\\ce{KMnO4}", "KMnO₄"],
    ["\\ce{CaCO3}", "CaCO₃"],
  ])("%s → %s", (tex, plain) => {
    expect(texToPlain(tex)).toBe(plain);
  });

  it.each([
    "\\frac{1}{2}",
    "k=-\\dfrac{1}{2}",
    "AB = \\sqrt{AC^2 + BC^2}",
    "\\ce{2KMnO4 ->[\\Delta] K2MnO4 + MnO2 + O2 ^}",
    "\\ce{CaCO3 + 2HCl = CaCl2 + H2O + CO2 ^}",
    "x^{2n}",
  ])("%s 排成图片", (tex) => {
    expect(texToPlain(tex)).toBeNull();
  });

  it("\\left \\right 去掉，\\le 不误伤 \\left", () => {
    expect(texToPlain("\\left(1,-4\\right)")).toBe("(1,-4)");
  });
});

describe("segments", () => {
  it("简单公式并进文字，复杂公式单独一段", () => {
    expect(segments("杠杆平衡条件：$F_1l_1=F_2l_2$")).toEqual([
      { kind: "text", s: "杠杆平衡条件：F₁l₁=F₂l₂" },
    ]);
    expect(segments("$y=-\\dfrac{1}{2}x+2$，代入")).toEqual([
      { kind: "tex", tex: "y=-\\dfrac{1}{2}x+2" },
      { kind: "text", s: "，代入" },
    ]);
  });

  it("公式外面写的 x^2 也换成上标", () => {
    expect(segments("y=1² -2×1 -3 = -4；")).toEqual([
      { kind: "text", s: "y=1² -2×1 -3 = -4；" },
    ]);
    expect(segments("x^2-1")).toEqual([{ kind: "text", s: "x²-1" }]);
  });

  it("没有公式的行原样返回，空白行不出段", () => {
    expect(segments("把A(-1,0)代入")).toEqual([
      { kind: "text", s: "把A(-1,0)代入" },
    ]);
    expect(segments("  ")).toEqual([]);
  });
});

describe("字形", () => {
  it("板书里常见的字母数字符号都有笔画", () => {
    for (const ch of "ABCxyz0123456789+-=×÷()（）：，。；∠△⊥°Ω√±≤≥≠≈→↑↓²³₁₂₃₄⁻πρ℃%<>~") {
      expect(glyphOf(ch), ch).not.toBeNull();
    }
  });

  it("符号笔画都在合理范围（不画到别的字上）", () => {
    for (const [ch, g] of Object.entries(SYMBOLS)) {
      expect(g.adv, ch).toBeGreaterThan(100);
      for (const st of g.strokes) {
        expect(st.length, ch).toBeGreaterThanOrEqual(2);
        for (const [x, y] of st) {
          expect(x, ch).toBeGreaterThanOrEqual(-20);
          expect(x, ch).toBeLessThanOrEqual(g.adv + 20);
          expect(y, ch).toBeGreaterThanOrEqual(-200);
          expect(y, ch).toBeLessThanOrEqual(800);
        }
      }
    }
  });

  it("上标比原来的数字小、位置高；下标低", () => {
    const two = glyphOf("2")!;
    const sup = glyphOf("²")!;
    const sub = glyphOf("₂")!;
    const bottom = (g: typeof two) =>
      Math.min(...g.strokes.flat().map((p) => p[1]));
    expect(sup.adv).toBeLessThan(two.adv);
    expect(bottom(sup)).toBeGreaterThan(bottom(two) + 200);
    expect(bottom(sub)).toBeLessThan(bottom(two));
  });
});

describe("strokeText", () => {
  const hanzi = { 设: "100,700 300,700|200,800 200,100" };

  it("汉字用笔画中线，字母用 Pebble，没有数据的字记成 fallback", () => {
    const run = strokeText("设AB=鬱", 40, hanzi);
    expect(run.strokes.filter((s) => s.ch === "设")).toHaveLength(2);
    expect(run.strokes.some((s) => s.ch === "A")).toBe(true);
    expect(run.fallback.map((f) => f.ch)).toEqual(["鬱"]);
    expect(run.width).toBeCloseTo(textWidth("设AB=鬱", 40));
  });

  it("笔画都在这一行的框里，从左往右排", () => {
    const run = strokeText("AB=10cm，设", 40, hanzi);
    let lastX = -Infinity;
    for (const s of run.strokes) {
      for (const [x, y] of s.pts) {
        expect(x).toBeGreaterThanOrEqual(-1);
        expect(x).toBeLessThanOrEqual(run.width + 1);
        expect(y).toBeGreaterThanOrEqual(-4);
        expect(y).toBeLessThanOrEqual(run.height + 4);
      }
      const minX = Math.min(...s.pts.map((p) => p[0]));
      if (s.ch !== "，") {
        expect(minX).toBeGreaterThan(lastX - 40);
      }
      lastX = Math.max(lastX, minX);
    }
  });

  it("汉字笔画加密，一笔动画不会一下跳过去", () => {
    const run = strokeText("设", 40, hanzi);
    for (const s of run.strokes) {
      for (let i = 1; i < s.pts.length; i++) {
        const d = Math.hypot(
          s.pts[i][0] - s.pts[i - 1][0],
          s.pts[i][1] - s.pts[i - 1][1],
        );
        expect(d).toBeLessThanOrEqual(40 / 14 + 0.01);
      }
    }
  });
});

describe("wrapLine 断行", () => {
  it("公式后面的句号挂在行尾，不单独占一行", () => {
    const lines = wrapLine(
      segments("$\\ce{CO2 + Ca(OH)2 = CaCO3 v + H2O}$。"),
      20,
      300,
      () => ({
        w: 300,
        h: 30,
      }),
    );
    expect(lines).toHaveLength(1);
    expect(lines[0].map((p) => p.kind)).toEqual(["tex", "text"]);
  });

  const size = 20;
  const tex = () => ({ w: 120, h: 30 });
  const text = (l: Piece[]) =>
    l.map((p) => (p.kind === "text" ? p.s : `[${p.tex}]`)).join("");

  it("不超过行宽；标点不在行首；字母数字串不拆", () => {
    const line =
      "所以CD的长是4.8，AB边上的高就是CD，面积是24。所以CD的长是4.8，KMnO₄受热分解。";
    const maxW = 9 * size;
    const lines = wrapLine(segments(line), size, maxW, tex);
    expect(lines.length).toBeGreaterThan(2);
    expect(lines.map(text).join("")).toBe(line);
    for (const l of lines) {
      const w = l.reduce((a, p) => a + p.w, 0);
      const s = text(l);
      expect(/^[，。、；：？！,.;:?!)）]/.test(s), s).toBe(false);
      // 一行可以因为标点跟在后面略超一点，但不超过一个标点宽
      expect(w).toBeLessThanOrEqual(maxW + charWidth("，", size) + 0.01);
    }
    const all = lines.map(text);
    for (const token of ["CD", "4.8", "KMnO₄", "24"]) {
      expect(all.some((s) => s.includes(token))).toBe(true);
    }
  });

  it("公式整体不拆，比行宽还宽时单独一行", () => {
    const segs = segments("所以 $CD = \\frac{6 \\times 8}{10}$ 等于 4.8");
    const lines = wrapLine(segs, size, 100, tex);
    const texLine = lines.find((l) => l.some((p) => p.kind === "tex"))!;
    expect(texLine).toHaveLength(1);
    expect(lines.map(text).join("").replace(/\s/g, "")).toBe(
      "所以[CD=\\frac{6\\times8}{10}]等于4.8",
    );
  });

  it("短行不断", () => {
    const lines = wrapLine(segments("b = -2；"), size, 400, tex);
    expect(lines).toHaveLength(1);
  });
});

describe("印刷体断行、公式退路", () => {
  it("保留换行，每行不超宽，标点不在行首", async () => {
    const { wrapPlain, plainCharWidth } = await import("./write");
    const t =
      "1. 如图，二次函数 y = x² + bx + c 的图像与 x 轴交于 A(-1, 0)、B(3, 0) 两点，与 y 轴交于点 C，顶点为 D。\n(1) 求 b、c 的值；\n(2) 求顶点 D 的坐标；";
    const lines = wrapPlain(t, 18, 300);
    expect(lines.length).toBeGreaterThan(3);
    expect(lines.some((l) => l.startsWith("(1)"))).toBe(true);
    for (const l of lines) {
      expect(/^[，。、；：？！,.;:?!)）]/.test(l)).toBe(false);
      const w = [...l].reduce((s, ch) => s + plainCharWidth(ch, 18), 0);
      expect(w).toBeLessThanOrEqual(300 + 18);
    }
    expect(lines.join("").replace(/\s/g, "")).toBe(t.replace(/\s/g, ""));
  });

  it("公式退成文字", async () => {
    const { texFallback } = await import("./write");
    expect(texFallback("CD = \\frac{6 \\times 8}{10} = 4.8")).toBe(
      "CD = (6 × 8)/10 = 4.8",
    );
    expect(texFallback("AB = \\sqrt{6^2 + 8^2}")).toBe("AB = √(6² + 8²)");
    expect(
      texFallback("\\ce{2KMnO4 ->[\\Delta] K2MnO4 + MnO2 + O2 ^}"),
    ).toContain("KMnO₄ →");
  });
});

describe("板书里的乘号", () => {
  it("2*1、(-2)*1 写成 ×，别处的星号不动", async () => {
    const { segments } = await import("./write");
    const text = (l: string) =>
      segments(l)
        .map((x) => (x.kind === "text" ? x.s : `$${x.tex}$`))
        .join("");
    expect(text("x = -(-2)/(2*1) = 1")).toBe("x = -(-2)/(2×1) = 1");
    expect(text("y = 1² + (-2)*1 + (-3)")).toBe("y = 1² + (-2)×1 + (-3)");
    expect(text("注*：见上")).toBe("注*：见上");
  });
});

describe("字幕里的公式", () => {
  it("$...$ 和裸 LaTeX 都换成能读的文字", async () => {
    const { plainText } = await import("./write");
    expect(plainText("先自己算一算： AB = \\sqrt{6^2 + 8^2} = ?")).toBe(
      "先自己算一算： AB = √(6² + 8²) = ?",
    );
    expect(plainText("所以 $CD = \\frac{24}{5}$ 。")).toBe("所以 CD = 24/5 。");
    expect(plainText("\\sqrt{36 + 64} = \\sqrt{100}")).toBe(
      "√(36 + 64) = √100",
    );
    expect(plainText("没有公式的话原样")).toBe("没有公式的话原样");
  });

  it("命令后面紧跟数字、字母也能认出（12-15 预览 M4 问答卡「2\\times3」显示成「23」）", async () => {
    const { plainText } = await import("./write");
    expect(plainText("$AB=2AC=2\\times3=6$")).toBe("AB=2AC=2×3=6");
    expect(
      plainText("$3\\cdot2$，$R=10\\Omega$，$\\angle ABC=30^\\circ$"),
    ).toBe("3·2，R=10Ω，∠ABC=30°");
    // 更长命令的前缀不能被吃掉：\left( 不是 \le，\neq 不是 \ne + q
    expect(plainText("$\\left(1\\neq2\\right)$")).toBe("(1≠2)");
  });
});
