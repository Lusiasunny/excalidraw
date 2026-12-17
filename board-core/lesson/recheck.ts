/**
 * 「这步可能讲错了」（v2 第 21 页、I4）：学生长按一行板书，老师把这一步重新算一遍，说结果。
 * 只用程序算（不调模型，马上有结果）：
 *   - 等号链（「CD = 6×8÷10 = 4.8」）：相邻两段都能算出数的，要相等；
 *   - 化学方程式：要配平；
 *   - 都看不懂（文字推理、画图）：老实说这一步没有能算的式子，请她打字说哪里不对。
 * 结果记进复盘（事件 doubt），夜间报告专门看。
 */
import { nearlyEqual } from "../figure/expr.js";

import { checkBalance, chainsIn, equationsIn } from "./verify.js";

import type { Step } from "./script.js";

export interface Recheck {
  /** 老师说的话（也写在卡片上） */
  say: string;
  /** 找到对不上的地方 */
  bad: boolean;
  /** 算了几处 */
  checked: number;
}

const fmt = (v: number) =>
  Number.isInteger(v) ? String(v) : String(Number(v.toFixed(4)));

export const recheckStep = (st: Step, line = ""): Recheck => {
  // 长按的那一行先算，再算这一步其余的板书
  const lines = st.beats.flatMap((b) => b.write).filter(Boolean);
  const order = line ? [line, ...lines.filter((l) => l !== line)] : lines;
  let checked = 0;
  let lastOk = "";
  for (const l of order) {
    for (const eq of equationsIn(l)) {
      const b = checkBalance(eq);
      if (b === null) {
        continue;
      }
      checked++;
      if (!b) {
        return {
          say: `我重新算了一遍这一步：${l} 没有配平，这里写错了。讲完请再对一下答案。`,
          bad: true,
          checked,
        };
      }
      lastOk = l;
    }
    for (const c of chainsIn(l)) {
      for (let i = 0; i + 1 < c.values.length; i++) {
        const a = c.values[i];
        const b = c.values[i + 1];
        if (a === null || b === null) {
          continue;
        }
        checked++;
        if (!nearlyEqual(a, b)) {
          return {
            say: `我重新算了一遍这一步：${c.parts[i]} 算出来是 ${fmt(
              a,
            )}，板上写的是 ${c.parts[i + 1]}，这里写错了。以 ${fmt(
              a,
            )} 为准，讲完请再对一下答案。`,
            bad: true,
            checked,
          };
        }
        lastOk = l;
      }
    }
  }
  if (!checked) {
    return {
      say: `我重新看了一遍「${st.title}」：这一步没有要算的式子。你觉得哪里不对，打字告诉我。`,
      bad: false,
      checked,
    };
  }
  return {
    say: `我重新算了一遍这一步，${
      checked > 1 ? `${checked} 处` : ""
    }算式都对得上${
      lastOk ? `：${lastOk}` : ""
    }。还觉得不对，打字告诉我是哪里。`,
    bad: false,
    checked,
  };
};
