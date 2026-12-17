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

/** 只是一个名字（CD、U₁、∠ACB）：「CD = 4.8」是数值题，不是方程 */
const NAME = /^[A-Za-z∠△][A-Za-z0-9₀-₉′']*$/;

/** 方程（「-½m = -1」「y = -½x + 2」）：左边不只是一个名字，或者右边（去掉单位）还有字母 */
const isEquation = (a: string) => {
  const t = normAnswer(a).replace(/\s+/g, "");
  // 带汉字的（「用 U=IR 计算」）按词比
  if (!t.includes("=") || !/[a-zA-Z]/.test(t) || /[一-龥]/.test(t)) {
    return false;
  }
  const parts = t.split("=");
  const right = parts[parts.length - 1].replace(UNIT_TAIL, "");
  return !NAME.test(parts[0]) || /[a-zA-Z]/.test(right.replace(/sqrt/g, ""));
};

/** 算式求值用：½ 换成 (1/2)，乘除号换成 * / */
const evalKey = (s: string) =>
  normAnswer(s)
    .replace(/\s+/g, "")
    .replace(/½/g, "(1/2)")
    .replace(/[×·]/g, "*")
    .replace(/÷/g, "/");

/** 一元一次方程的解（「-½m = -1」→ m = 2）；不是一元一次返回 null */
const rootOf = (eq: string): { v: string; x: number } | null => {
  const sides = evalKey(eq).split("=");
  if (sides.length !== 2 || !sides[0] || !sides[1]) {
    return null;
  }
  const vars = new Set(
    sides
      .join("")
      .replace(/sqrt/g, "")
      .match(/[a-zA-Z]/g),
  );
  if (vars.size !== 1) {
    return null;
  }
  const v = [...vars][0];
  try {
    const f = (x: number) =>
      evalExpr(sides[0], { [v]: x }) - evalExpr(sides[1], { [v]: x });
    const [f0, f1, f2] = [f(0), f(1), f(2)];
    const k = f1 - f0;
    if (!Number.isFinite(k) || Math.abs(k) < 1e-12) {
      return null;
    }
    if (Math.abs(f2 - f1 - k) > 1e-9 * Math.max(1, Math.abs(k))) {
      return null;
    }
    return { v, x: -f0 / k };
  } catch {
    return null;
  }
};

/**
 * 「y = …」「U = IR」这样的式子：左边同一个名字、右边用的字母一样，
 * 几组值代进去都相等才算同一个（「U = I×R」=「U = IR」）。
 */
const sameFunction = (a: string, b: string): boolean | null => {
  const pa = evalKey(a).split("=");
  const pb = evalKey(b).split("=");
  if (pa.length !== 2 || pb.length !== 2 || !NAME.test(pa[0])) {
    return null;
  }
  if (pa[0].toLowerCase() !== pb[0].toLowerCase()) {
    return null;
  }
  const letters = (x: string) =>
    [...new Set(x.replace(/sqrt/g, "").match(/[a-zA-Z]/g))].sort().join("");
  const va = letters(pa[1]);
  if (!va || va !== letters(pb[1])) {
    return null;
  }
  const pts = [
    [-2, 0.5, 3],
    [0, 1, 2],
    [1, -1, 4],
    [3, 2, -0.5],
  ];
  try {
    return pts.every((p) => {
      const vars = Object.fromEntries([...va].map((c, i) => [c, p[i % 3] + i]));
      return sameValue(evalExpr(pa[1], vars), evalExpr(pb[1], vars));
    });
  } catch {
    return null;
  }
};

/** 长度、质量单位换算（0.3 m = 30 cm） */
const UNIT_SCALE: Record<string, [string, number]> = {
  毫米: ["len", 0.001],
  mm: ["len", 0.001],
  厘米: ["len", 0.01],
  cm: ["len", 0.01],
  分米: ["len", 0.1],
  dm: ["len", 0.1],
  千米: ["len", 1000],
  km: ["len", 1000],
  米: ["len", 1],
  m: ["len", 1],
  千克: ["mass", 1],
  kg: ["mass", 1],
  克: ["mass", 0.001],
  g: ["mass", 0.001],
};
const unitOf = (s: string) => {
  const t = normAnswer(s)
    .split(/=|等于/)
    .pop()!
    .trim();
  const m = /(毫米|厘米|分米|千米|米|mm|cm|dm|km|m|千克|克|kg|g)$/.exec(t);
  return m && /\d\s*\S*$/.test(t) ? UNIT_SCALE[m[1]] : null;
};

/** 用字说的数（「直角」） */
const WORD_NUM: Record<string, number> = { 直角: 90, 平角: 180, 周角: 360 };

/** 一个回答包含另一个时，多出来的只能是这些（「勾股」↔「勾股定理」、「OA」↔「线段 OA」） */
const PRE_FILL =
  /^(?:就是|应该是|应该|叫做|叫|用|根据|利用|线段|它是|那就是)?$/;
const POST_FILL =
  /^(?:定理|公式|法|方法|段|计算|来算|算|长度|长|大小|值|度|了|啦)?$/;

/**
 * 两个词算不算一样：相等，或者短的完整地在长的里面、多出来的只是上面这些。
 * 「锰酸钾」≠「高锰酸钾」、「不是实像」≠「实像」、「石灰石和稀硫酸」≠「石灰石」。
 */
const sameWord = (k: string, ak: string) => {
  if (!k || !ak) {
    return false;
  }
  if (k === ak) {
    return true;
  }
  const [sh, lo] = k.length < ak.length ? [k, ak] : [ak, k];
  if (sh.length < 2) {
    return false;
  }
  const i = lo.indexOf(sh);
  return (
    i >= 0 &&
    PRE_FILL.test(lo.slice(0, i)) &&
    POST_FILL.test(lo.slice(i + sh.length))
  );
};

/** 「大理石和稀盐酸」↔「稀盐酸和大理石」：几样东西，顺序不同也算一样 */
const LIST_SEP = /和|与|以及|及|、|,|，|;|；/;
const sameList = (raw: string, ans: string) => {
  const a = normAnswer(raw).split(LIST_SEP).map(wordKey).filter(Boolean);
  const b = normAnswer(ans).split(LIST_SEP).map(wordKey).filter(Boolean);
  if (a.length < 2 || a.length !== b.length) {
    return false;
  }
  const left = [...b];
  for (const x of a) {
    const j = left.findIndex((y) => sameWord(x, y));
    if (j < 0) {
      return false;
    }
    left.splice(j, 1);
  }
  return true;
};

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
  // 方程、函数式（「-½m = -1」「y = -½x + 2」）：写法一样，或者解一样、函数一样
  if (isEquation(ask.a)) {
    if (answers.some((a) => exprKey(a) === exprKey(raw))) {
      return { ok: true, how: "expr" };
    }
    const ra = rootOf(ask.a);
    const rg = rootOf(raw);
    if (ra && rg && ra.v.toLowerCase() === rg.v.toLowerCase()) {
      return { ok: sameValue(ra.x, rg.x), how: "expr" };
    }
    const fn = sameFunction(ask.a, raw);
    if (fn !== null) {
      return { ok: fn, how: "expr" };
    }
    return { ok: null };
  }

  let got = valueOf(raw);
  if (got === null && WORD_NUM[wordKey(raw)] !== undefined) {
    got = WORD_NUM[wordKey(raw)];
  }
  // 单位不同先换算（答案 30 cm，写 0.3 m）
  const ua = unitOf(ask.a);
  const ug = unitOf(raw);
  if (got !== null && ua && ug && ua[0] === ug[0] && ua[1] !== ug[1]) {
    got = (got * ug[1]) / ua[1];
  }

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

  // 词语题
  const k = wordKey(raw);
  if (!k) {
    return { ok: null };
  }
  const pf = pitfalls.find((p) => {
    const pk = wordKey(p.wrong);
    return pk.length >= 2 && (k === pk || k.includes(pk));
  });
  if (!pf) {
    for (const a of answers) {
      if (sameWord(k, wordKey(a)) || sameList(raw, a)) {
        return { ok: true, how: "word" };
      }
    }
  }
  if (pf) {
    return { ok: false, how: "pitfall", pitfall: pf };
  }
  return { ok: null };
};
