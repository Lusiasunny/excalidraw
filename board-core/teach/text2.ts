/**
 * 讲题 v2 板书字的折行和定位（纯计算，量字宽的函数由浏览器传进来：canvas 按鸿雷板书量）。
 *
 * - 折行：汉字一个一块，字母数字串一块，标点挂在前一块后面（不在行首）；
 *   keep 里的范围（读题时要划线的条件「AC = 6」）放得下就不拆开（原型里 <u> 是 nowrap）。
 * - 定位：原文里第 start–end 个字落在哪几行、每行从哪到哪，划线、圈「求 CD 的长」用。
 * 下标都是原文里的位置（JS 字符串下标），每行记着自己从原文哪到哪。
 */

export type Measure = (s: string) => number;

export interface WLine {
  text: string;
  /** 这一行在原文里的范围 [start, end) */
  start: number;
  end: number;
}

const NO_START = /^[，。、；：？！,.;:?!）)】」』”’%°]+$/;

interface Atom {
  s: string;
  start: number;
  end: number;
}

const atomsOf = (para: string, base: number, keep: [number, number][]) => {
  const out: Atom[] = [];
  for (const m of para.matchAll(/[A-Za-z0-9.₀-₉⁰-⁹′°²³]+|\s+|./gu)) {
    const start = base + (m.index ?? 0);
    const a = { s: m[0], start, end: start + m[0].length };
    const prev = out[out.length - 1];
    if (prev && NO_START.test(a.s)) {
      prev.s += a.s;
      prev.end = a.end;
    } else {
      out.push(a);
    }
  }
  // 要划线的条件整个当一块（放得下的话，折行时整体换行）
  for (const [ks, ke] of keep) {
    const i = out.findIndex((a) => a.end > ks);
    if (i < 0) {
      continue;
    }
    let j = i;
    while (j + 1 < out.length && out[j + 1].start < ke) {
      j++;
    }
    if (j > i) {
      const merged: Atom = {
        s: out
          .slice(i, j + 1)
          .map((a) => a.s)
          .join(""),
        start: out[i].start,
        end: out[j].end,
      };
      out.splice(i, j - i + 1, merged);
    }
  }
  return out;
};

/** 按 maxW 折行；原文里的换行保留 */
export const wrapHand = (
  text: string,
  maxW: number,
  measure: Measure,
  keep: [number, number][] = [],
): WLine[] => {
  const out: WLine[] = [];
  let base = 0;
  for (const para of text.split("\n")) {
    const atoms = atomsOf(para, base, keep);
    let cur: WLine | null = null;
    const push = (a: Atom) => {
      if (!cur) {
        if (a.s.trim()) {
          cur = { text: a.s, start: a.start, end: a.end };
        }
        return;
      }
      cur.text += a.s;
      cur.end = a.end;
    };
    for (const a of atoms) {
      const blank = !a.s.trim();
      // 一块比整行还宽（很长的条件、很长的字母串）：拆成字再排
      if (!blank && measure(a.s) > maxW && [...a.s].length > 1) {
        let off = a.start;
        for (const ch of a.s) {
          const piece = { s: ch, start: off, end: off + ch.length };
          off += ch.length;
          const c = cur as WLine | null;
          if (c && measure(c.text + ch) > maxW && c.text.trim()) {
            out.push(trimLine(c));
            cur = null;
          }
          push(piece);
        }
        continue;
      }
      const c = cur as WLine | null;
      if (c && !blank && measure((c.text + a.s).trimEnd()) > maxW) {
        out.push(trimLine(c));
        cur = null;
      }
      push(a);
    }
    if (cur) {
      out.push(trimLine(cur));
    }
    base += para.length + 1;
  }
  return out;
};

const trimLine = (l: WLine): WLine => {
  const t = l.text.trimEnd();
  return { text: t, start: l.start, end: l.start + t.length };
};

export interface SpanBox {
  line: number;
  x: number;
  w: number;
}

/** 原文 [start, end) 在各行里的横向位置（相对行首） */
export const spanBoxes = (
  lines: WLine[],
  start: number,
  end: number,
  measure: Measure,
): SpanBox[] => {
  const out: SpanBox[] = [];
  lines.forEach((l, i) => {
    const s = Math.max(start, l.start);
    const e = Math.min(end, l.end);
    if (e <= s) {
      return;
    }
    const pre = l.text.slice(0, s - l.start);
    const mid = l.text.slice(s - l.start, e - l.start);
    // 前后的空格不划线
    const lead = mid.length - mid.trimStart().length;
    const body = mid.trim();
    if (!body) {
      return;
    }
    out.push({
      line: i,
      x: measure(pre + mid.slice(0, lead)),
      w: measure(body),
    });
  });
  return out;
};

/** 断在中文标点后面 */
const AFTER_PUNCT = /(?<=[，、；。：！？,;）)」”])/g;
/** 断在两个字之间（汉字前后），下一行不以收尾的标点开头、上一行不以开括号结尾 */
const CJK_GAP =
  /(?<=[\u3400-\u9fff])(?![，、；。：！？,.;:!?）)\]」”])|(?<![（([「“])(?=[\u3400-\u9fff（(「“])/g;

/**
 * 一行式子太长时在哪断：优先在「=」前面断，其次在运算符前面，再其次在空格、中文标点后面；
 * 这些都断不开（或者断出来的这行太短）就在字之间断。断开的下一行缩进一点。返回各段（不含缩进）。
 * 12-18 预览 P2：「（在图中木块中心画箭头并标注G，箭头朝下）」没有空格，原来断不开，一行冲出这一栏。
 */
export const wrapEq = (text: string, maxW: number, measure: Measure) => {
  if (measure(text) <= maxW) {
    return [text];
  }
  const out: string[] = [];
  let rest = text;
  const furthest = (res: RegExp[]) => {
    let cut = -1;
    for (const re of res) {
      for (const m of rest.matchAll(re)) {
        const i = m.index ?? 0;
        if (i > 0 && i < rest.length && measure(rest.slice(0, i)) <= maxW) {
          cut = Math.max(cut, i);
        }
      }
    }
    return cut;
  };
  for (let guard = 0; guard < 24 && measure(rest) > maxW; guard++) {
    let cut = furthest([/\s=\s/g]);
    if (cut <= 0) {
      cut = furthest([/\s[+\-×÷]\s/g]);
    }
    if (cut <= 0) {
      cut = furthest([/\s/g, AFTER_PUNCT]);
      if (cut <= 0 || measure(rest.slice(0, cut)) < maxW * 0.6) {
        cut = Math.max(cut, furthest([CJK_GAP]));
      }
    }
    if (cut <= 0) {
      break;
    }
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  out.push(rest);
  return out;
};
