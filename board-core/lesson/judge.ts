/**
 * 判答（v2 文档 5.3、9.5）：规则先判，判不了才交给模型。
 *
 * - 数字按值比：4.8、24/5、4又4/5、4 4/5、四点八、五分之二十四 都算 4.8；单位、「CD =」前缀去掉；
 *   答案是 60/13 这种除不尽的，写到两位以上小数且四舍五入对得上也算对。
 * - 词语按「问」行给的同义词：互相包含就算对（「勾股」「勾股定理」）。
 * - 对上「错候选」：判错，并且知道是哪种错（答成 2.4 = 丢了 ½）。
 * - 都对不上：返回 null，交给模型判。
 */
import { evalExpr } from "../figure/expr.js";

import type { Ask, Pitfall } from "./script.js";

export type JudgeHow = "value" | "approx" | "word" | "pitfall" | "expr";

export type Judged =
  | { ok: true; how: JudgeHow }
  | { ok: false; how: JudgeHow; pitfall?: Pitfall }
  /** 规则判不了 */
  | { ok: null };

const FULL = "０１２３４５６７８９．／＝＋－（）×÷：，";
const HALF = "0123456789./=+-()*/:,";

/** 全角转半角、去空白和句末标点 */
export const normAnswer = (s: string) => {
  let t = String(s ?? "").trim();
  t = [...t]
    .map((c) => {
      const i = FULL.indexOf(c);
      return i >= 0 ? HALF[i] : c;
    })
    .join("");
  return t
    .replace(/[−–—]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/[。.！!？?]+$/g, "")
    .trim();
};

const CN_DIGIT: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

/** 「二十四」「一百零五」「四点八」→ 数；不是中文数字返回 null */
const cnInt = (s: string): number | null => {
  if (!s) {
    return null;
  }
  if (!/^[零〇一二两三四五六七八九十百千]+$/.test(s)) {
    return null;
  }
  let total = 0;
  let cur = 0;
  for (const c of s) {
    if (c in CN_DIGIT) {
      cur = CN_DIGIT[c];
    } else {
      const unit = c === "十" ? 10 : c === "百" ? 100 : 1000;
      total += (cur || 1) * unit;
      cur = 0;
    }
  }
  return total + cur;
};

export const cnNumber = (raw: string): number | null => {
  const s = raw.replace(/\s/g, "");
  const neg = /^负/.test(s);
  const body = s.replace(/^负/, "");
  let v: number | null = null;
  const frac = /^(.+?)分之(.+)$/.exec(body);
  if (frac) {
    const d = cnNumber(frac[1]);
    const n = cnNumber(frac[2]);
    v = d && n !== null ? n / d : null;
  } else {
    const dot = /^(.+?)点(.+)$/.exec(body);
    if (dot) {
      const i = cnInt(dot[1]);
      const ds = [...dot[2]].map((c) => CN_DIGIT[c]);
      v =
        i !== null && ds.every((x) => x !== undefined)
          ? Number(`${i}.${ds.join("")}`)
          : null;
    } else {
      v = cnInt(body);
    }
  }
  return v === null ? null : neg ? -v : v;
};

const UNIT_TAIL =
  /\s*(厘米|毫米|千米|米|千克|克|牛顿?|伏特?|安培?|欧姆?|瓦特?|焦耳?|秒|帕斯?卡?|度|cm²|cm³|cm|mm|km|kg|g|mL|L|m²|m³|m\/s|m|N|V|A|Ω|W|J|s|Pa|°C|℃|°)$/;

/** 一段文字 → 数值：取最后一个「=」右边，去单位；认分数、带分数、根号、中文数字 */
export const valueOf = (raw: string): number | null => {
  let s = normAnswer(raw);
  if (!s) {
    return null;
  }
  // 「CD = 4.8」「CD 等于 4.8」「是 4.8」
  s = s
    .split(/=|等于|是|为/)
    .pop()!
    .trim();
  s = s.replace(/^约|^大约|^≈/, "").trim();
  for (let i = 0; i < 2; i++) {
    s = s.replace(UNIT_TAIL, "").trim();
  }
  if (!s) {
    return null;
  }
  const cn = cnNumber(s);
  if (cn !== null) {
    return cn;
  }
  // 带分数：4又4/5、4 4/5
  const mixed = /^(-?\d+)\s*(?:又|\s)\s*(\d+)\s*\/\s*(\d+)$/.exec(s);
  if (mixed) {
    const w = Number(mixed[1]);
    const f = Number(mixed[2]) / Number(mixed[3]);
    return w < 0 ? w - f : w + f;
  }
  s = s.replace(/根号\s*/g, "√");
  if (/[一-龥]/.test(s) || /[a-zA-Z]{2,}/.test(s)) {
    return null;
  }
  // 单个字母的算式（x、CD）不算数值
  if (/[a-zA-Z]/.test(s.replace(/sqrt/g, ""))) {
    return null;
  }
  try {
    const v = evalExpr(s);
    return Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
};

const decimals = (raw: string) => {
  const m = /\.(\d+)\s*\D*$/.exec(normAnswer(raw).split("=").pop() ?? "");
  return m ? m[1].length : 0;
};

const sameValue = (a: number, b: number) =>
  Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));

/** 词语比较用：去掉空格、标点和几个虚词 */
const wordKey = (s: string) =>
  normAnswer(s)
    .toLowerCase()
    .replace(/[\s，,。、；;：:“”"'‘’（）()「」]/g, "")
    .replace(/^(用|是|求|要求|应该是|应该用|答案是|我觉得是|我觉得)/, "")
    .replace(/(吧|吗|呢|啊|呀)$/g, "")
    .replace(/的/g, "");

/** 算式比较用：统一乘号、去空格 */
const exprKey = (s: string) =>
  normAnswer(s)
    .replace(/\s+/g, "")
    .replace(/[×·*]/g, "*")
    .replace(/÷/g, "/")
    .replace(/½/g, "1/2")
    .toLowerCase();

/** 学生说「不会」「不知道」：不是一个回答 */
export const isGiveUp = (s: string) =>
  /^(不会|不知道|不懂|没思路|不清楚|想不出|算不出|忘了)/.test(normAnswer(s));

export const judgeAnswer = (
  ask: Ask,
  input: string,
  pitfalls: Pitfall[] = [],
): Judged => {
  const raw = normAnswer(input);
  if (!raw) {
    return { ok: null };
  }
  const answers = [ask.a, ...ask.alts].filter(Boolean);
  const want = answers
    .map((a) => ({ a, v: valueOf(a) }))
    .filter((x) => x.v !== null) as { a: string; v: number }[];
  const got = valueOf(raw);

  // 数字题
  if (want.length && valueOf(ask.a) !== null) {
    if (got === null) {
      // 写了式子没算完（「24÷5」能算出值，上面已经处理）；纯文字交给模型
      const pf = pitfalls.find((p) => wordKey(p.wrong) === wordKey(raw));
      return pf ? { ok: false, how: "pitfall", pitfall: pf } : { ok: null };
    }
    if (want.some((w) => sameValue(w.v, got))) {
      return { ok: true, how: "value" };
    }
    // 四舍五入对得上（至少两位小数）
    const d = decimals(raw);
    if (
      d >= 2 &&
      want.some((w) => Math.abs(w.v - got) <= 0.5 * 10 ** -d + 1e-9)
    ) {
      return { ok: true, how: "approx" };
    }
    const pf = pitfalls.find((p) => {
      const pv = valueOf(p.wrong);
      return pv !== null && sameValue(pv, got);
    });
    return pf
      ? { ok: false, how: "pitfall", pitfall: pf }
      : { ok: false, how: "value" };
  }

  // 算式题（y = -½x + 2）：去空格后一样才算对；不一样交给模型（可能是等价的另一种写法）
  if (/[=]/.test(ask.a) && /[a-zA-Z]/.test(ask.a)) {
    if (answers.some((a) => exprKey(a) === exprKey(raw))) {
      return { ok: true, how: "expr" };
    }
    return { ok: null };
  }

  // 词语题
  const k = wordKey(raw);
  if (!k) {
    return { ok: null };
  }
  const pf = pitfalls.find((p) => {
    const pk = wordKey(p.wrong);
    return pk.length >= 2 && (k === pk || k.includes(pk));
  });
  for (const a of answers) {
    const ak = wordKey(a);
    if (!ak) {
      continue;
    }
    if (k === ak) {
      return { ok: true, how: "word" };
    }
    // 互相包含：「勾股」↔「勾股定理」；太短的（一个字）不算
    const shorter = k.length < ak.length ? k : ak;
    const longer = k.length < ak.length ? ak : k;
    if (
      shorter.length >= 2 &&
      longer.includes(shorter) &&
      shorter.length >= longer.length * 0.4 &&
      !pf
    ) {
      return { ok: true, how: "word" };
    }
  }
  if (pf) {
    return { ok: false, how: "pitfall", pitfall: pf };
  }
  return { ok: null };
};
