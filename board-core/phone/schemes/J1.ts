/**
 * 方案 J1「Jev 逐块定角色 → 按角色套规则」。
 *
 * 决策从哪来：一次请求，每块各问一题：角色、附着对象（选择题）、手机上的重要性（打分题）；把握不够就退回规则。
 * 预期优点：每块都有语义判断；概率可校准。预期缺点：每块判断各自合理，整体可能不一致；依赖外部接口。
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
