/**
 * 问答模式（v2 文档 5.7「每一步老师只问不讲；她答对或写对了，老师才写正式的一行」）：
 * 一步里没有「问」时，从这一步最后一行算出了数的式子造一个问（「CD 等于多少？你来算」）。
 * 页面和后端（判答时按问句找问）都用这一个函数，造出来的问两边一样。
 */
import { fmt, lastValue, qtyOf } from "./work.js";

import type { Ask, Step } from "./script.js";

export const qaAsk = (st: Step): Ask | null => {
  const writes = st.beats.flatMap((b) =>
    b.write.map((w) => w.replace(/\$/g, "")),
  );
  for (let k = writes.length - 1; k >= 0; k--) {
    const segs = writes[k].split(/→|⇒|=>|∴|所以|因此/);
    const t = (segs[segs.length - 1] ?? "").replace(/^[\s，,:：]+/, "");
    const q = qtyOf(t);
    const v = lastValue(t);
    if (q && v !== null) {
      // 答案用这一行最后一段的原样写法（分数、根号），按值也算对
      const last = (t.split(/=|＝/).pop() ?? "").trim();
      return {
        q: `${q} 等于多少？你来算`,
        a: last || fmt(v),
        alts: last && last !== fmt(v) ? [fmt(v)] : [],
        hint: st.title ? `这一步要做的是：${st.title}` : "",
      };
    }
  }
  return null;
};
