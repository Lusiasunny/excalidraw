/**
 * 方案 R「规则拓扑（不用模型）」。
 *
 * 决策从哪来：条目类型 + 箭头图（强连通分量、回边、拓扑层级）+ 标题分段 + 就近附着 + 对齐行（判断并列）。
 * 预期优点：零成本、毫秒级、可复现、离线可用。预期缺点：没有箭头的自由排版，「谁解释谁」只能靠几何猜。
 * 只产出 PhonePlan，几何和连线交给 layoutPhone（内核不许改，要改写进 notes）。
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
