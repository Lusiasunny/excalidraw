/**
 * 方案 L 自己加的探针板：看模型是不是真的读懂了文字，以及怪板能不能处理。
 * 不进公共跑分（run.ts 只跑 fixtures.ts 的 B1–B4），由 L-probe.ts 和 L.test.ts 使用。
 *
 * - P1「因此」：前两段是原因，第三段以「因此」开头是结论 → 结论应该被突出
 * - P2「对比」：按「左边一列写完再写右边一列」的顺序写入，按写入顺序排就是两列各自竖排；
 *   读懂「对比」应该把对应的两项并排（规则 vs 模型、成本 vs 成本）
 * - P3「第一步」：写入顺序是「最后 / 第一步 / 第二步」，没有箭头；读懂步骤词应该按步骤排并编号
 * - P4 怪板：从下往上写的流程（先写终点）、自环、从正文指向方框的箭头、便签的便签、
 *   near 指向不存在的条目、很长的英文单词
 * - P5 长链：16 步的流程带两条回边，测输出长度和回边处理
 */
import type { ItemInput } from "../../types.js";

export const P1_THEREFORE: ItemInput[] = [
  { id: "title", type: "heading", text: "为什么要缓存模型的回答" },
  {
    id: "t1",
    type: "text",
    text: "免费模型在高峰期一次要几十秒，还会偶尔回 429。",
  },
  {
    id: "t2",
    type: "text",
    text: "温度设成 0 时，同样的请求得到的回答几乎一样。",
  },
  {
    id: "t3",
    type: "text",
    text: "因此：按请求内容做缓存，第二次直接读文件，不再请求。",
  },
  { id: "n1", type: "note", near: "t3", text: "缓存的键要包含模型名" },
];

export const P2_CONTRAST: ItemInput[] = [
  { id: "title", type: "heading", text: "对比：规则和模型" },
  { id: "rh", type: "box", text: "规则" },
  { id: "r1", type: "box", text: "毫秒级，不花钱" },
  { id: "r2", type: "box", text: "只看字面线索" },
  { id: "mh", type: "box", text: "模型" },
  { id: "m1", type: "box", text: "要几秒，有成本" },
  { id: "m2", type: "box", text: "读得懂文字的意思" },
];

export const P3_STEPS: ItemInput[] = [
  { id: "title", type: "heading", text: "部署到 Vercel" },
  { id: "b3", type: "box", text: "最后：vercel deploy" },
  { id: "b1", type: "box", text: "第一步：vercel link" },
  { id: "b2", type: "box", text: "第二步：vercel env pull" },
  { id: "n1", type: "note", near: "b2", text: "拉下来的 .env.local 不要提交" },
];

export const P4_WEIRD: ItemInput[] = [
  { id: "z", type: "text", text: "这个流程是从下往上写的：先写了终点。" },
  { id: "d", type: "box", text: "完成" },
  { id: "c", type: "box", text: "测试" },
  { id: "b", type: "box", text: "写代码" },
  { id: "a", type: "box", text: "想清楚" },
  { id: "x1", type: "arrow", from: "a", to: "b" },
  { id: "x2", type: "arrow", from: "b", to: "c" },
  { id: "x3", type: "arrow", from: "c", to: "d", label: "通过" },
  { id: "x4", type: "arrow", from: "c", to: "b", label: "失败" },
  { id: "x5", type: "arrow", from: "d", to: "d", label: "下一个需求" },
  { id: "x6", type: "arrow", from: "z", to: "a" },
  { id: "n", type: "note", near: "c", text: "测试要能自动跑" },
  { id: "nn", type: "note", near: "n", text: "（这是便签的便签）" },
  { id: "ghost", type: "note", near: "nothing", text: "near 指向不存在的条目" },
  {
    id: "w",
    type: "box",
    text: "Pneumonoultramicroscopicsilicovolcanoconiosis",
  },
];

const STEP_TEXT = [
  "收集需求",
  "写设计文档",
  "评审设计",
  "拆任务",
  "写代码",
  "写单测",
  "代码评审",
  "合并到主线",
  "跑集成测试",
  "部署预览",
  "产品验收",
  "灰度发布",
  "看监控",
  "全量发布",
  "写复盘",
  "归档",
];

export const P5_CHAIN: ItemInput[] = [
  { id: "title", type: "heading", text: "一个需求的 16 步" },
  ...STEP_TEXT.map(
    (text, i): ItemInput => ({ id: `k${i + 1}`, type: "box", text }),
  ),
  ...STEP_TEXT.slice(1).map(
    (_, i): ItemInput => ({
      id: `f${i + 1}`,
      type: "arrow",
      from: `k${i + 1}`,
      to: `k${i + 2}`,
    }),
  ),
  { id: "back1", type: "arrow", from: "k3", to: "k2", label: "不通过" },
  { id: "back2", type: "arrow", from: "k11", to: "k5", label: "验收不过" },
];

export const L_BOARDS: Record<string, ItemInput[]> = {
  P1: P1_THEREFORE,
  P2: P2_CONTRAST,
  P3: P3_STEPS,
  P4: P4_WEIRD,
  P5: P5_CHAIN,
};
