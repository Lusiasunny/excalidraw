import { looksLikeQuestion } from "./question";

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
