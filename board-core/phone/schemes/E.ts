/**
 * 方案 E「图布局引擎（ELK 分层，自上而下，正交连线）」。
 *
 * 决策从哪来：ELK layered 负责分层、减少交叉、正交走线、放标签；阅读顺序和分段约束来自规则。
 * 预期优点：连线和交叉有算法保证；复杂图比手写规则强。预期缺点：依赖大（elkjs 解包 8.2 MB，许可证 EPL-2.0）；文字多的板可能排得像流程图。
 * 几何和连线可以不走内核（自己用 ELK 算），但量字用 measure.ts / measureCell，结果要过 phoneMetrics。
 * 不调用模型。
 *
 * 现在是骨架：先按写入顺序排，保证跑分脚本有东西可比。由负责这个方案的会话改写。
 */
import { layoutPhone, seqPlan } from "../kernel.js";

import type { Scheme } from "../types.js";

export const run: Scheme = async (items, ctx) => {
  const plan = seqPlan(items);
  const { items: out, warnings } = layoutPhone(items, plan, ctx.width);
  return { items: out, plan, warnings, notes: ["骨架：按写入顺序排"] };
};
