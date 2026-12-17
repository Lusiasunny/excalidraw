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

/** 问题拆成可比的记号：字母串（AB、CD、∠C）、数字、符号、两个字的中文片段 */
export const tokensOf = (s: string): string[] => {
  const t = s
    // 小数点留着（「4.8」），句号、逗号换成空格
    .replace(/[，。？！、；：,?!;:“”"'（）()]|\.(?!\d)|(?<!\d)\./g, " ")
    .replace(/\s+/g, " ");
  const out = new Set<string>();
  for (const m of t.matchAll(/∠?[A-Z][A-Z0-9'′]*/g)) {
    out.add(m[0]);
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
]);

export interface WordScore {
  step: number;
  score: number;
}

/** 第 3 层：关键词打分 */
export const stepFromWords = (
  q: string,
  steps: StepText[],
  current: number,
  finished: boolean,
): { step: number | null; scores: WordScore[] } => {
  const toks = tokensOf(q).filter((x) => !STOP.has(x));
  const scores: WordScore[] = steps.map((st) => {
    const words = st.words.join(" ");
    const title = st.title;
    const lines = st.lines.join(" ");
    let score = 0;
    for (const tk of toks) {
      const isCn = /[一-龥]/.test(tk);
      const inWords = st.words.some(
        (w) =>
          w === tk || (w.length >= 2 && (w.includes(tk) || tk.includes(w))),
      );
      if (inWords) {
        score += isCn ? 2 : 3;
      } else if (title.includes(tk)) {
        score += 2;
      } else if (lines.includes(tk)) {
        score += isCn ? 1 : 1.5;
      } else if (words.includes(tk)) {
        score += 1;
      }
    }
    // 还没讲到的步打折（讲完了就不打折）
    if (!finished && st.step > current) {
      score *= 0.4;
    }
    return { step: st.step, score };
  });
  const sorted = [...scores].sort((a, b) => b.score - a.score);
  const [a, b] = sorted;
  if (!a || a.score < 2) {
    return { step: null, scores };
  }
  if (b && (a.score - b.score < 1.5 || a.score < b.score * 1.5)) {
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
