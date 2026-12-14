/**
 * 「你来试」：讲到关键一步前停下来，让学生自己算（技术方案第 9 节）。
 *
 * 出题顺序：
 * 1. 程序出：最后一个算出数值的板书算式，把结果挖空（数值题）；
 * 2. 没有数值的题（化学现象、作图方向）：另调一次快模型出选择题（choiceTryIt 检查：正确选项要和
 *    验算过的答案对得上，错误选项不能也对）。脚本里的「试：」行实测格式很乱（把「正确答案」写进问题、
 *    选项自相矛盾），只在没有选择题时当填空用；
 * 3. 都没有：让学生先想第 1 问的答案再看（不判对错）。
 */

import { nearlyEqual } from "../figure/expr.js";

import { chainsIn, numericValue } from "./verify.js";

import type { Script } from "./script.js";

export interface TryIt {
  /** 在第几步（从 0 数）、第几句之前停下来 */
  step: number;
  beat: number;
  /** 问题的文字；math 是要排成公式的部分（LaTeX），显示在文字后面 */
  question: string;
  math?: string;
  answer: string;
  /** number：按值比较；text：比关键字；choice：选择题；reveal：想好了看答案，不判对错 */
  kind: "number" | "text" | "choice" | "reveal";
  /** 选择题的选项（已打乱，正确答案在其中） */
  options?: string[];
  /** 第二次答错时给的提示 */
  hint: string;
}

const strip = (s: string) => s.replace(/\$/g, "").trim();

export const makeTryIt = (script: Script): TryIt | null => {
  const steps = script.steps;
  if (!steps.length) {
    return null;
  }
  // 程序出题：最后一个算出数值的算式（不放在第 1 步，学生还没看懂题）
  for (let si = steps.length - 1; si >= 0; si--) {
    const beats = steps[si].beats;
    for (let bi = beats.length - 1; bi >= 0; bi--) {
      for (const w of beats[bi].write) {
        for (const c of chainsIn(w)) {
          const last = c.values[c.values.length - 1];
          const prevIdx = c.values
            .slice(0, -1)
            .findLastIndex((v) => v !== null);
          if (last === null || prevIdx < 0 || c.parts.length < 2) {
            continue;
          }
          // 挖空的是结果，前面得有一段能算的式子（不是只有「x=2」）
          if (!/[+\-*/×÷√^²]|\\frac|\\sqrt/.test(c.parts[prevIdx])) {
            continue;
          }
          const shown = c.parts.slice(0, -1).map(strip).join(" = ");
          return {
            step: Math.max(0, si),
            beat: bi,
            question: "先自己算一算：",
            math: `${shown} = ?`,
            answer: strip(c.parts[c.parts.length - 1]).replace(
              /[。，,；;]+$/,
              "",
            ),
            kind: "number",
            hint: "看这一步写的式子，一步一步代进去",
          };
        }
      }
    }
  }
  // 模型写的「试：」行
  const t = script.tries.find(
    (x) =>
      x.q.length <= 40 &&
      x.a.length <= 30 &&
      /[？?]/.test(x.q) &&
      !/正确|错误/.test(x.q + x.a),
  );
  if (t) {
    const v = numericValue(t.a);
    return {
      step: Math.max(0, steps.length - 1),
      beat: 0,
      question: t.q,
      answer: t.a,
      kind: v !== null ? "number" : "text",
      hint: steps[steps.length - 1].title,
    };
  }
  const a1 = script.answers[1];
  if (!a1) {
    return null;
  }
  return {
    step: Math.max(0, steps.length - 1),
    beat: 0,
    question: "先想一想第 1 问的答案，想好了点「看答案」",
    answer: a1,
    kind: "reveal",
    hint: steps[steps.length - 1].title,
  };
};

/** 判答案：数按值比（分数、小数都行），文字比关键字 */
export const checkTry = (t: TryIt, input: string): boolean => {
  const s = input.trim();
  if (!s) {
    return false;
  }
  if (t.kind === "number") {
    const want = numericValue(t.answer.replace(/^.*=/, ""));
    const got = numericValue(s.replace(/^.*=/, ""));
    return want !== null && got !== null && nearlyEqual(want, got);
  }
  if (t.kind === "choice") {
    return s === t.answer;
  }
  if (t.kind === "text") {
    const norm = (x: string) => x.replace(/[\s，。,.、；;]/g, "").toLowerCase();
    const a = norm(t.answer);
    const b = norm(s);
    return !!b && (a.includes(b) || b.includes(a));
  }
  return true;
};

// ─────────────────────────── 选择题 ───────────────────────────

const plainAns = (x: string) =>
  x
    .replace(/\\ce\{|\\text\{|\$|[{}\s，。,.、；;：:()（）]/g, "")
    .replace(/[−–]/g, "-")
    .replace(/[～〜]|到|至/g, "~")
    .toLowerCase();

const bigrams = (x: string) =>
  new Set([...x].slice(0, -1).map((ch, i) => ch + x[i + 1]));

/** a 的两字组有多少比例出现在 b 里 */
const overlap = (a: string, b: string) => {
  const A = bigrams(plainAns(a));
  const B = bigrams(plainAns(b));
  if (!A.size) {
    return plainAns(b).includes(plainAns(a)) && plainAns(a) ? 1 : 0;
  }
  let n = 0;
  for (const g of A) {
    if (B.has(g)) {
      n++;
    }
  }
  return n / A.size;
};

const sameValue = (a: string, b: string) => {
  const va = numericValue(a.replace(/^.*=/, ""));
  const vb = numericValue(b.replace(/^.*=/, ""));
  return va !== null && vb !== null ? nearlyEqual(va, vb) : null;
};

/** 答案第一次出现在哪一步：选择题放在那一步前面（不先讲出答案再考） */
const stepOfAnswer = (script: Script, answer: string) => {
  for (let si = 0; si < script.steps.length; si++) {
    const beats = script.steps[si].beats;
    for (let bi = 0; bi < beats.length; bi++) {
      const text = [beats[bi].say, ...beats[bi].write].join(" ");
      if (overlap(answer, text) >= 0.6) {
        return { step: si, beat: si === 0 ? bi : 0 };
      }
    }
  }
  return { step: Math.max(0, script.steps.length - 1), beat: 0 };
};

/**
 * 模型出的选择题 → TryIt；不合格返回 null（退回原来的出题方式）。
 * 合格：问题问号结尾、不长；两个以上不同的错误选项；选项里没有「正确」「错误」；
 * 正确选项和这一问验算过的答案对得上（数值相等，或文字大部分重合）；错误选项不能和答案一样。
 */
export const choiceTryIt = (
  v: { part?: unknown; q?: unknown; a?: unknown; wrong?: unknown },
  script: Script,
): TryIt | null => {
  const q = String(v.q ?? "").trim();
  const a = String(v.a ?? "").trim();
  const part = Number(v.part) || 1;
  const std = script.answers[part] ?? "";
  const wrong = [
    ...new Set(
      (Array.isArray(v.wrong) ? v.wrong : [])
        .map((x) => String(x).trim())
        .filter(Boolean),
    ),
  ].filter((x) => x !== a);
  if (
    !std ||
    !q ||
    !a ||
    q.length > 40 ||
    !/[？?]$/.test(q) ||
    wrong.length < 2
  ) {
    return null;
  }
  const options = [a, ...wrong.slice(0, 2)];
  if (options.some((o) => o.length > 24 || /正确|错误/.test(o))) {
    return null;
  }
  const right = sameValue(a, std) ?? overlap(a, std) >= 0.75;
  const alsoRight = wrong
    .slice(0, 2)
    .some((o) => sameValue(o, std) ?? overlap(o, std) >= 1);
  if (!right || alsoRight) {
    return null;
  }
  // 正确答案的位置按题目文字定（同一道题每次一样，不总在第一个）
  const at =
    [...q].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7) %
    options.length;
  options.splice(0, 1);
  options.splice(at, 0, a);
  return {
    ...stepOfAnswer(script, std),
    question: q,
    answer: a,
    kind: "choice",
    options,
    hint: `再看一遍题目里的条件`,
  };
};
