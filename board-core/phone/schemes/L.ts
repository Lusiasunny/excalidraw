/**
 * 方案 L「聊天模型出「排版计划」，几何交给内核」。
 *
 * 决策从哪来：模型读整板文字，输出 PhonePlan（行、并排、强调、编号、哪些边改编号引用）；校验不合法修一次，再不行退回规则。
 * 预期优点：读得懂文字本身，怪板也能处理；计划可以解释。预期缺点：首次要几秒、有成本、结果不稳定（温度 0 + 缓存压住）。
 * 只产出 PhonePlan，几何和连线交给 layoutPhone（内核不许改，要改写进 notes）。
 * 模型：ctx.chat（没有时必须退回不用模型的做法，并写进 notes）。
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
