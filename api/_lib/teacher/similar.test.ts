/** 同类题的程序验算：12-18 预览上真模型出的三道（前两道是对的，被旧的验算判成算错；第三道真错了） */
import { describe, expect, it } from "vitest";

import { checkSimilar } from "./similar";

import type { SimilarProblem } from "./similar";

const make = (lines: string[], answer: string): SimilarProblem => ({
  problem: {
    text: "",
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
});
