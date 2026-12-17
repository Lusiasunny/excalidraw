/** 算式里的字母：单位还是未知数（12-18：「2 = -1/2m + 3」的 m 被当成「米」删了，对的算式判成算错） */
import { describe, expect, it } from "vitest";

import { chainsIn, numericValue, unknownLetters } from "./verify";

describe("单位还是未知数", () => {
  it("单独出现的字母算未知数，只跟在数后面的算单位", () => {
    expect([...unknownLetters("点 P(m, 2) 在直线上，m = 2")]).toEqual(["m"]);
    expect([...unknownLetters("W = 10 N × 2 m = 20 J")]).toEqual(["W"]);
    expect([...unknownLetters("v = 2 m/s，t = 5 s")]).toEqual([]);
  });
  it("未知数不当单位删", () => {
    expect(numericValue("-1/2m + 3", new Set(["m"]))).toBeNull();
    expect(numericValue("3 m")).toBe(3);
  });
  it("一行里有单独的 m，就不把「2m」当 2 米", () => {
    const [c] = chainsIn("2m = 4，m = 2").filter((x) => x.parts.length > 1);
    expect(c.values).toEqual([null, 4]);
  });
  it("物理的式子照样算", () => {
    const [c] = chainsIn("W = 10 N × 2 m = 20 J");
    expect(c.values).toEqual([null, 20, 20]);
  });
});
