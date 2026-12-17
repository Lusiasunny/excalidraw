/**
 * 你问：认出问的是哪一步（v2 文档 9.6）。前一层认出来就不走后面：
 *   1 圈了：圈的范围和板上每一块（行、卡片、图）算距离，最近那块属于哪一步就是哪一步（stepFromCircle）；
 *   2 说了第几步：「第 2 步」「第二步」「刚才那步」「读题」（stepFromMention）；
 *   3 关键词：问题里的式子、字母、数字、词和每一步的「词」、标题、板书比，最高分明显高过第二名（stepFromWords）；
 *   4 回答顺带说：模型回答的第一行「步：2」（服务端解析）；
 *   都不行：放当前这一步。
 * 第 0 步 = 读题（题目、图、读题时的条件）。
 */

export interface StepText {
  step: number;
  title: string;
  words: string[];
  lines: string[];
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BoardItem extends Box {
  step: number;
  /** 图上的元素：圈在图上时，找第一次讲到它的那一步 */
  figure?: boolean;
}

export type IdentifyHow = "circle" | "mention" | "words" | "model" | "current";

export interface Identified {
  step: number;
  how: IdentifyHow;
}

const CN_NUM: Record<string, number> = {
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
};

/** 第 1 层：离圈的中心最近的那块（中心在块里面距离就是 0） */
export const stepFromCircle = (
  circle: Box,
  items: BoardItem[],
): BoardItem | null => {
  const cx = circle.x + circle.w / 2;
  const cy = circle.y + circle.h / 2;
  let best: BoardItem | null = null;
  let bd = Infinity;
  for (const it of items) {
    const dx = Math.max(it.x - cx, 0, cx - (it.x + it.w));
    const dy = Math.max(it.y - cy, 0, cy - (it.y + it.h));
    // 圈住的面积和块重叠得多的优先（圈很大时中心可能落在两块之间）
    const ox = Math.max(
      0,
      Math.min(circle.x + circle.w, it.x + it.w) - Math.max(circle.x, it.x),
    );
    const oy = Math.max(
      0,
      Math.min(circle.y + circle.h, it.y + it.h) - Math.max(circle.y, it.y),
    );
    const overlap = (ox * oy) / Math.max(1, it.w * it.h);
    const d = Math.hypot(dx, dy) - overlap * 40;
    if (d < bd) {
      bd = d;
      best = it;
    }
  }
  return best && bd < 160 ? best : null;
};

/** 第 2 层：问题里直接说了是哪一步 */
export const stepFromMention = (
  q: string,
  current: number,
  total: number,
): number | null => {
  const t = q.replace(/\s+/g, "");
  const m = /第([0-9]+|[一二两三四五六七八])步/.exec(t);
  if (m) {
    const n = /\d/.test(m[1]) ? Number(m[1]) : CN_NUM[m[1]];
    if (n >= 1 && n <= total) {
      return n;
    }
  }
  if (/(上一步|前一步|刚才(那|这)?一?步|上面那一?步)/.test(t)) {
    return Math.max(0, Math.min(total, current - 1));
  }
  if (/(这一步|这步|现在这)/.test(t) && current >= 1) {
    return Math.min(total, current);
  }
  if (/(读题|题目里|题干|题目说|这个条件|已知条件|题目给)/.test(t)) {
    return 0;
  }
  return null;
};

const CN_DIGIT: Record<string, string> = {
  零: "0",
  一: "1",
  二: "2",
  两: "2",
  三: "3",
  四: "4",
  五: "5",
  六: "6",
  七: "7",
  八: "8",
  九: "9",
  十: "10",
};

const cnDigits = (s: string) =>
  /^\d+$/.test(s) ? s : [...s].map((c) => CN_DIGIT[c] ?? c).join("");

/** 口语和写法统一：代进去→代入、负二分之一→-½、1/2→½、30 厘米→30cm */
export const normText = (s: string) =>
  s
    .replace(/代进去|带进去|代进|带入|代到/g, "代入")
    .replace(
      /([一二两三四五六七八九十\d]+)分之([一二三四五六七八九十\d]+)/g,
      (_, a: string, b: string) => `${cnDigits(b)}/${cnDigits(a)}`,
    )
    .replace(/[（(]\s*1\s*\/\s*2\s*[)）]|(?<![\d.])1\s*\/\s*2(?![\d.])/g, "½")
    .replace(/负(?=\s*[\d½√])/g, "-")
    .replace(/−/g, "-")
    .replace(/(\d)\s*厘米/g, "$1cm")
    .replace(/(\d)\s*(?:伏特|伏)/g, "$1V")
    .replace(/(\d)\s*(?:欧姆|欧)/g, "$1Ω")
    .replace(/(\d)\s*(?:安培|安)/g, "$1A")
    .replace(/(\d)\s*(?:牛顿|牛)/g, "$1N");

/** 比式子用：去空格，等于→=，乘→×，除以→÷，2 倍→2× */
const mathOf = (s: string) =>
  normText(s)
    .replace(/[＝]/g, "=")
    .replace(/[*·]/g, "×")
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/等于/g, "=")
    .replace(/乘以|乘/g, "×")
    .replace(/除以/g, "÷")
    .replace(/(\d)\s*倍/g, "$1×")
    .replace(/\s+/g, "");

const MATH_RUN = /[A-Za-z0-9₀-₉½√²³°Ω×÷+\-=()./∠△]+/g;

/** 问题里的式子：带「=」的（左右都有东西），或者 5 个字以上带运算符的 */
const formulasOf = (q: string): string[] =>
  (mathOf(q).match(MATH_RUN) ?? []).filter((r) =>
    /[A-Za-z0-9₀-₉½√)]=[-A-Za-z0-9½√(]/.test(r)
      ? r.length >= 3
      : /[×÷+]/.test(r) && r.length >= 5,
  );

/** 问题里的数（含 ½、3√3）：哪一步写了「= 这个数」，就是那一步算出来的 */
const valuesOf = (q: string): string[] => [
  ...new Set(mathOf(q).match(/\d+(?:\.\d+)?(?:√\d+)?|½/g) ?? []),
];

const UNITS = new Set(["cm", "mm", "km", "kg", "mg", "ml"]);

/** 小写字母变量（k、b、m、f）：kx、4k 里的 k 也算，cm、kg 这类单位不算 */
const varsOf = (s: string): Set<string> => {
  const out = new Set<string>();
  for (const m of s.matchAll(/(?<![A-Za-z])[a-z]{1,2}(?![A-Za-z])/g)) {
    if (!UNITS.has(m[0])) {
      for (const ch of m[0]) {
        out.add(ch);
      }
    }
  }
  return out;
};

/** 问题拆成可比的记号：字母串（AB、CD、∠C、R₁、CaCO₃）、小写变量、数字、符号、两个字的中文片段 */
export const tokensOf = (s: string): string[] => {
  const t = normText(s)
    // 小数点留着（「4.8」），句号、逗号换成空格
    .replace(/[，。？！、；：,?!;:“”"'（）()]|\.(?!\d)|(?<!\d)\./g, " ")
    .replace(/\s+/g, " ");
  const out = new Set<string>();
  for (const m of t.matchAll(/∠?[A-Z][A-Z0-9'′₀-₉]*/g)) {
    out.add(m[0]);
  }
  // 化学式：两个以上「元素 + 下标」
  for (const m of t.matchAll(/(?:[A-Z][a-z]?[₀-₉\d]*){2,}/g)) {
    if (/[a-z₀-₉]/.test(m[0])) {
      out.add(m[0]);
    }
  }
  for (const v of varsOf(t)) {
    out.add(v);
  }
  for (const m of t.matchAll(/\d+(?:\.\d+)?/g)) {
    out.add(m[0]);
  }
  for (const m of t.matchAll(/[½√²³×÷⊥∥△∠°π]/g)) {
    out.add(m[0]);
  }
  for (const run of t.match(/[一-龥]+/g) ?? []) {
    for (let i = 0; i + 1 < run.length; i++) {
      out.add(run.slice(i, i + 2));
    }
  }
  return [...out];
};

/** 太常见、说明不了是哪一步的片段 */
const STOP = new Set([
  "为什",
  "什么",
  "么这",
  "怎么",
  "这个",
  "这里",
  "那个",
  "一步",
  "这步",
  "是怎",
  "么来",
  "来的",
  "为啥",
  "不懂",
  "没懂",
  "明白",
  "可以",
  "不是",
  "这样",
  "要用",
  "么要",
  "老师",
  "一下",
  "知道",
  "道了",
  "我们",
  "就是",
  "也是",
  "么也",
  "么是",
  "是多",
  "多少",
  "么算",
  "算的",
  "有什",
  "么用",
  "么意",
  "意思",
  "么等",
  "等于",
]);

export interface WordScore {
  step: number;
  score: number;
}

/**
 * 第 3 层：关键词打分。
 *   每个记号在「词」里最重，标题次之，板书和说的话再次；
 *   几步都有的记号说明不了是哪一步，分数按出现的步数摊薄；
 *   问题里的式子原样出现在某步的板书里（「F × OB = G × OA」）、问的数是某步「= 这个数」算出来的，另外加分；
 *   同一行里同时出现问题里的字母和中文词，也加一点。
 * 第 0 步只比题目的条件，不比问句：照着小问的字问，是在问怎么解那一问。
 */
export const stepFromWords = (
  q: string,
  steps: StepText[],
  current: number,
  finished: boolean,
): { step: number | null; scores: WordScore[] } => {
  const toks = tokensOf(q).filter((x) => !STOP.has(x));
  const isVar = (tk: string) => /^[a-z]$/.test(tk);
  const isAscii = (tk: string) => !/[一-龥]/.test(tk);
  const prep = steps.map((st) => {
    // 「词」里混进的长句（读题时整句条件）按板书算
    const short = st.words.filter((w) => w.length <= 8).map(normText);
    const long = st.words.filter((w) => w.length > 8);
    const lines = [...st.lines, ...long].map(normText);
    return {
      st,
      short,
      words: short.join(" "),
      title: normText(st.title),
      lines,
      joined: lines.join(" "),
      vars: varsOf([...short, ...lines].join(" ")),
      math: lines.map(mathOf),
    };
  });
  // 每个记号在每一步得几分（还没摊薄）
  const raw = toks.map((tk) =>
    prep.map((p) => {
      const isCn = /[一-龥]/.test(tk);
      if (isVar(tk)) {
        return p.short.includes(tk) ? 3 : p.vars.has(tk) ? 1.5 : 0;
      }
      const inWords = p.short.some(
        (w) =>
          w === tk || (w.length >= 2 && (w.includes(tk) || tk.includes(w))),
      );
      if (inWords) {
        return isCn ? 2 : 3;
      }
      if (p.title.includes(tk)) {
        return 2;
      }
      if (p.joined.includes(tk)) {
        return isCn ? 1 : 1.5;
      }
      return 0;
    }),
  );
  const formulas = formulasOf(q);
  const values = valuesOf(q);
  const scores: WordScore[] = prep.map((p, si) => {
    let score = 0;
    raw.forEach((row) => {
      const n = row.filter((x) => x > 0).length;
      if (row[si] > 0) {
        score += row[si] / Math.max(1, n - 1);
      }
    });
    if (formulas.some((f) => p.math.some((m) => m.includes(f)))) {
      score += 4;
    }
    for (const v of values) {
      // 「= 10」后面不能再接运算（「= 10 × CD」不是算出 10）
      const re = new RegExp(
        `=-?${v.replace(/[.√]/g, (c) => `\\${c}`)}(?![\\d.×÷+\\-^²³√(])`,
      );
      if (p.math.some((m) => re.test(m))) {
        score += 2.5;
      }
    }
    // 同一行里有问题的字母（数）又有问题的中文词
    let co = 0;
    for (const line of [p.title, ...p.lines]) {
      const hits = toks.filter(
        (tk) =>
          !STOP.has(tk) &&
          (isVar(tk) ? varsOf(line).has(tk) : line.includes(tk)),
      );
      const c =
        hits.filter(isAscii).length + (hits.some((h) => !isAscii(h)) ? 1 : 0);
      co = Math.max(co, c);
    }
    score += Math.min(2, Math.max(0, co - 1));
    // 还没讲到的步打折（讲完了就不打折）
    if (!finished && p.st.step > current) {
      score *= 0.4;
    }
    return { step: p.st.step, score };
  });
  const sorted = [...scores].sort((a, b) => b.score - a.score);
  const [a, b] = sorted;
  if (!a || a.score < 2) {
    return { step: null, scores };
  }
  // 领先 1.5 分且是第二名的 1.5 倍，或者领先 2 分（分高时比例不好过）
  const lead = b ? a.score - b.score : a.score;
  if (b && lead < 2 && (lead < 1.5 || a.score < b.score * 1.5)) {
    return { step: null, scores };
  }
  return { step: a.step, scores };
};

/** 1–3 层合起来（第 4 层在服务端） */
export const identifyStep = (o: {
  question: string;
  steps: StepText[];
  current: number;
  finished: boolean;
  circle?: Box | null;
  items?: BoardItem[];
}): Identified | null => {
  const total = o.steps.filter((s) => s.step >= 1).length;
  if (o.circle && o.items?.length) {
    const it = stepFromCircle(o.circle, o.items);
    if (it) {
      return { step: it.step, how: "circle" };
    }
  }
  const m = stepFromMention(o.question, o.current, total);
  if (m !== null) {
    return { step: m, how: "mention" };
  }
  const w = stepFromWords(o.question, o.steps, o.current, o.finished);
  if (w.step !== null) {
    return { step: w.step, how: "words" };
  }
  return null;
};

/** 模型回答的「步：2」→ 2；没写或越界返回 null */
export const stepFromModel = (line: string, total: number): number | null => {
  const m = /步\s*[：:]\s*(读题|\d+)/.exec(line);
  if (!m) {
    return null;
  }
  if (m[1] === "读题") {
    return 0;
  }
  const n = Number(m[1]);
  return n >= 0 && n <= total ? n : null;
};
