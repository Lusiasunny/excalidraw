import { spanBoxes, wrapEq, wrapHand } from "./text2";

/** 假的量字：汉字 20，别的 10 */
const measure = (s: string) =>
  [...s].reduce(
    (w, ch) => w + (/[\u4e00-\u9fff，。△∠⊥]/.test(ch) ? 20 : 10),
    0,
  );

const M2 =
  "如图，在 Rt△ABC 中，∠C = 90°，AC = 6，BC = 8，CD ⊥ AB 于点 D。求 CD 的长。";

describe("v2 板书折行和定位", () => {
  it("折行：每行不超宽，拼回去等于原文（去掉行尾空格）", () => {
    const lines = wrapHand(M2, 200, measure);
    for (const l of lines) {
      expect(measure(l.text)).toBeLessThanOrEqual(200);
      expect(M2.slice(l.start, l.end)).toBe(l.text);
    }
    expect(lines.map((l) => l.text).join("")).toBe(
      M2.replace(/\s+(?=\S)/g, (m, i) =>
        lines.some((l) => l.start === i + m.length) ? "" : m,
      ),
    );
    // 标点不在行首
    expect(lines.some((l) => /^[，。]/.test(l.text))).toBe(false);
  });

  it("要划线的条件不拆开", () => {
    const s = M2.indexOf("CD ⊥ AB");
    const keep: [number, number][] = [[s, s + "CD ⊥ AB".length]];
    const lines = wrapHand(M2, 200, measure, keep);
    const hit = lines.filter((l) => l.start < s + 7 && l.end > s);
    expect(hit).toHaveLength(1);
    expect(hit[0].text).toContain("CD ⊥ AB");
  });

  it("原文的换行保留，空行不出", () => {
    const lines = wrapHand("（1）求 AB；\n\n（2）求 CD。", 500, measure);
    expect(lines.map((l) => l.text)).toEqual(["（1）求 AB；", "（2）求 CD。"]);
    expect(lines[1].start).toBe("（1）求 AB；\n\n".length);
  });

  it("定位：一段字在哪一行、从哪到哪；跨行的分两段", () => {
    const lines = wrapHand(M2, 200, measure);
    const s = M2.indexOf("求 CD 的长");
    const boxes = spanBoxes(lines, s, s + "求 CD 的长".length, measure);
    expect(boxes.length).toBeGreaterThanOrEqual(1);
    const l = lines[boxes[0].line];
    expect(boxes[0].x).toBe(measure(l.text.slice(0, s - l.start)));
    // 一行里 = 100（含两个空格）；跨行时行首行尾的空格不算
    const total = boxes.reduce((w, b) => w + b.w, 0);
    expect(total).toBe(boxes.length > 1 ? 90 : 100);
    // 很窄时一定跨行
    const narrow = wrapHand("ABCDEFGHIJ", 50, measure);
    expect(narrow.map((x) => x.text)).toEqual(["ABCDE", "FGHIJ"]);
    expect(spanBoxes(narrow, 3, 7, measure)).toEqual([
      { line: 0, x: 30, w: 20 },
      { line: 1, x: 0, w: 20 },
    ]);
  });

  it("长式子在等号前面断", () => {
    expect(wrapEq("AB = √(6² + 8²) = 10", 500, measure)).toEqual([
      "AB = √(6² + 8²) = 10",
    ]);
    expect(wrapEq("AB = √(6² + 8²) = √100 = 10", 160, measure)).toEqual([
      "AB = √(6² + 8²)",
      "= √100 = 10",
    ]);
  });

  it("没有空格的中文长句也断开：先在标点后面，再在字之间（12-18 预览 P2）", () => {
    const t = "（在图中木块中心画箭头并标注G，箭头朝下）";
    const segs = wrapEq(t, 200, measure);
    expect(segs.length).toBeGreaterThan(1);
    for (const sg of segs) {
      expect(measure(sg)).toBeLessThanOrEqual(200);
      expect(sg).not.toMatch(/^[，。）]/);
    }
    expect(segs.join("")).toBe(t);
    // 标点后面能断、这行又不太短：断在标点后面
    expect(wrapEq("重力竖直向下，作用在木块重心", 160, measure)).toEqual([
      "重力竖直向下，",
      "作用在木块重心",
    ]);
    // 很长也不会只断 8 次就停
    const long = "受力分析".repeat(20);
    expect(wrapEq(long, 100, measure).every((x) => measure(x) <= 100)).toBe(
      true,
    );
  });
});
