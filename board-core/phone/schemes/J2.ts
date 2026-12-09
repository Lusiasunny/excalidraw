/**
 * 方案 J2「Jev 看整板 → 选模板」。
 *
 * 决策从哪来：一道选择题定整板类型（流程含循环 / 对比 / 层级树 / 时间线 / 文档清单 / 混合），必要时再问 1–2 题。
 * 预期优点：最省；常见板型版面最一致。预期缺点：混合型板套不进模板；判错一次整板都错；模板要维护。
 * 只产出 PhonePlan，几何和连线交给 layoutPhone（内核不许改，要改写进 notes）。
 * 模型：ctx.jev（没有时必须退回不用模型的做法，并写进 notes）。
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
