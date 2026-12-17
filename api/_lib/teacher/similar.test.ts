/** 同类题的程序验算：12-18 预览上真模型出的三道（前两道是对的，被旧的验算判成算错；第三道真错了） */
import { describe, expect, it } from "vitest";

import { checkSimilar, parseSimilar } from "./similar";

import type { SimilarProblem } from "./similar";

const make = (lines: string[], answer: string, text = ""): SimilarProblem => ({
  problem: {
    text,
    subject: "math",
  } as unknown as SimilarProblem["problem"],
  answer,
  alts: [],
  method: "",
  say: "",
  figure: null,
  lines,
});

describe("同类题验算", () => {
  it("等号链中间隔着未知数时不跨过去比（½×5×12 = ½×13×CD → … → CD = 60/13）", () => {
    expect(
      checkSimilar(
        make(["½×5×12 = ½×13×CD → 5×12 = 13×CD → CD = 60/13"], "CD = 60/13"),
      ),
    ).toBeNull();
    expect(
      checkSimilar(
        make(["½×5×12 = ½×13×CD → CD = 5×12÷13 = 60/13"], "CD = 60/13"),
      ),
    ).toBeNull();
  });
  it("真算错的照样拦下（108/15 = 72/15）", () => {
    expect(
      checkSimilar(
        make(
          ["½×9×12 = ½×15×CD → 9×12 = 15×CD → CD = 9×12÷15 = 108/15 = 72/15"],
          "CD = 36/5",
        ),
      ),
    ).toMatch(/^算错了/);
  });
  it("答案和最后一步对不上", () => {
    expect(checkSimilar(make(["CD = 5×12÷13 = 60/13"], "CD = 5"))).toBe(
      "答案和解法最后一步对不上",
    );
  });
  it("未知数 m 不当「米」删掉再算（12-18 本机真模型出的 M3 同类题）", () => {
    expect(
      checkSimilar(
        make(
          [
            "b = 3，0 = 6k + 3，k = -1/2",
            "y = -1/2x + 3，S = 1/2×3×6 = 9，2 = -1/2m + 3，m = 2",
          ],
          "m = 2",
          "如图，直线 y = kx + b 经过点 A(0, 3) 和 B(6, 0)，点 P(m, 2) 在直线上。求 m 的值。",
        ),
      ),
    ).toBeNull();
  });
  it("物理的单位照样去掉再算：对的过、错的拦下", () => {
    expect(
      checkSimilar(make(["W = 10 N × 2 m = 20 J"], "W = 20 J")),
    ).toBeNull();
    expect(checkSimilar(make(["W = 10 N × 2 m = 30 J"], "W = 30 J"))).toMatch(
      /^算错了/,
    );
  });
  it("题目写成几行时整段都要（12-18 本机真模型的原话）", () => {
    const s = parseSimilar(
      [
        "题：如图，直线 y = kx + b 经过点 A(0, 3) 和 B(6, 0)。",
        "若点 P(m, 2) 在这条直线上，求 m 的值。",
        "",
        "答：m = 2",
        "法：待定系数法",
        "解：将 A(0,3) 代入得 b = 3，将 B(6,0) 代入得 0 = 6k + 3",
        "解：解得 k = -1/2",
        "解：将 P(m,2) 代入得 2 = -1/2m + 3，解得 m = 2",
        "评：方法一样。",
      ].join("\n"),
      "数学" as SimilarProblem["problem"]["subject"],
    );
    expect(s?.problem.text).toContain("求 m 的值");
    expect(s?.lines).toHaveLength(3);
    expect(s && checkSimilar(s)).toBeNull();
  });
  it("问了几问的不要（判答只认一个答案）", () => {
    expect(
      checkSimilar(
        make(
          ["k = -1/2", "S = ½×3×6 = 9", "m = 2"],
          "y = -1/2x + 3｜面积 = 9｜m = 2",
          "如图……\n(1) 求解析式；\n(2) 求面积；\n(3) 求 m 的值。",
        ),
      ),
    ).toBe("问了不止一问，只留一问");
  });
});
