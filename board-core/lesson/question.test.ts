import { looksLikeQuestion, takesAsAnswer } from "./question";

describe("老师问你在等回答时：是回答还是在问", () => {
  it("问句开头的是在问", () => {
    expect(looksLikeQuestion("为什么要用勾股定理")).toBe(true);
    expect(looksLikeQuestion("怎么想到作高的")).toBe(true);
    expect(looksLikeQuestion("老师我没看懂")).toBe(true);
  });
  it("问号结尾带疑问词的是在问", () => {
    expect(looksLikeQuestion("AB 是 10 吗？")).toBe(true);
    expect(looksLikeQuestion("这一步用的是什么公式?")).toBe(true);
    expect(looksLikeQuestion("第几步错了？")).toBe(true);
    expect(looksLikeQuestion("面积等于多少？")).toBe(true);
  });
  it("光有问号不算：拿不准的回答、照题目抄的「求……？」都是回答", () => {
    // 12-18 预览上 M3 的原话
    expect(
      looksLikeQuestion("求直线的解析式、与坐标轴围成的三角形面积、点P的m值？"),
    ).toBe(false);
    expect(looksLikeQuestion("CD = 4.8？")).toBe(false);
    expect(looksLikeQuestion("勾股定理?")).toBe(false);
  });
  it("句尾是「吗」「呢」的，没打问号也是在问", () => {
    expect(looksLikeQuestion("可以用勾股定理吗")).toBe(true);
    expect(looksLikeQuestion("那 CD 呢")).toBe(true);
  });
  it("「可以」「能」开头的回答不是问（老师问「能不能直接相加？」）", () => {
    expect(looksLikeQuestion("可以")).toBe(false);
    expect(looksLikeQuestion("可以，单位一样")).toBe(false);
    expect(looksLikeQuestion("能")).toBe(false);
  });
  it("没有问号的普通回答", () => {
    expect(looksLikeQuestion("求 CD 的长")).toBe(false);
    expect(looksLikeQuestion("√100 = 10")).toBe(false);
  });
});

describe("等回答时这一句当回答", () => {
  const ask = { q: "CD 等于多少？", a: "4.8", alts: [], hint: "" };
  const C1 =
    "如图是实验室用高锰酸钾制取氧气的装置。（3）试管口放一团棉花的作用是什么？（4）实验结束时，为什么要先把导管移出水面，再熄灭酒精灯？";
  const read = {
    q: "这道题要我们求什么？",
    a: "棉花的作用；为什么先移导管",
    alts: [],
    hint: "",
  };
  it("不像问句的都是回答", () => {
    expect(takesAsAnswer("4.8", ask)).toBe(true);
  });
  it("像问句、对不上标准答案的是提问", () => {
    expect(takesAsAnswer("为什么要作高？", ask)).toBe(false);
  });
  it("读问时照着题目的问句答，带疑问词也是回答（12-18 预览 C2）", () => {
    expect(
      takesAsAnswer("为什么要先把导管移出水面，再熄灭酒精灯？", read, C1),
    ).toBe(true);
    expect(takesAsAnswer("棉花的作用是什么？", read, C1)).toBe(true);
    // 读问时问的别的事还是提问
    expect(takesAsAnswer("为什么用高锰酸钾不用双氧水？", read, C1)).toBe(false);
  });
});
