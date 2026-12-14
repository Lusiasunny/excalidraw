/**
 * 图程序的解析：一行一条语句，词之间用空格。要容忍模型实测会犯的毛病（12-14 图程序测试）：
 * - 写完一遍又写第二遍 → 同一个点再定义一次、或者第二个「坐标系」「模板」，就停下，只取第一遍；
 * - 行尾括号里的解释「（辅助用，可省略）」、行首的「- 」「1.」、代码块的 ```；
 * - 关键词后面带冒号「点：A 0 0」；
 * - 照抄语法说明里的占位词（支点名、点名、位置……），由各模板自己跳过；
 * - 看不懂的行只记下来，不算错。
 */

export interface Stmt {
  kw: string;
  /** 位置参数（不含 key=value、第n步） */
  args: string[];
  /** key=value 参数 */
  kv: Record<string, string>;
  /** 关键词后面的所有词，按原顺序（模板要用：「电阻=R1 电阻=R2」两个同名键） */
  words: string[];
  /** 第 n 步才画；没写是 0 */
  step: number;
  raw: string;
}

export interface ParsedProgram {
  stmts: Stmt[];
  ignored: string[];
  /** 碰到了第二遍（只取了第一遍） */
  redraft: boolean;
}

export const KEYWORDS = new Set([
  "点",
  "线段",
  "虚线",
  "圆",
  "直角",
  "角",
  "长",
  "坐标系",
  "曲线",
  "直线",
  "力",
  "光线",
  "模板",
  "标签",
  "并联",
  "支路",
]);

const cleanLine = (raw: string) => {
  let s = raw
    .replace(/<\|(begin|end)_of_box\|>/g, "")
    .replace(/　/g, " ")
    .trim();
  s = s.replace(/^```\w*$/, "").replace(/^[-*•>]+\s*/, "");
  s = s.replace(/^\d+[.、)]\s+/, "");
  // 行尾的解释：全角括号一律去掉；半角括号只在里面有中文时去掉（曲线表达式里有括号）
  for (let i = 0; i < 3; i++) {
    s = s
      .replace(/\s*（[^（）]*）\s*$/, "")
      .replace(/\s*\([^()]*[一-龥][^()]*\)\s*$/, "")
      .trim();
  }
  // 行尾的中文标点
  s = s.replace(/[，。；;,]+$/, "").trim();
  // 「点：A 0 0」「模板:斜面」
  s = s.replace(/^([一-龥]{1,3})\s*[：:]\s*/, "$1 ");
  return s;
};

export const parseProgram = (text: string): ParsedProgram => {
  const body = String(text ?? "").replace(/<think>[\s\S]*?<\/think>/g, "");
  const stmts: Stmt[] = [];
  const ignored: string[] = [];
  const defined = new Set<string>();
  let seenAxes = false;
  let seenTemplate = false;
  let redraft = false;
  for (const raw of body.split(/\r?\n/)) {
    const line = cleanLine(raw);
    if (!line) {
      continue;
    }
    if (/^[（(注#/]/.test(line)) {
      ignored.push(raw.trim());
      continue;
    }
    // 「第 2 步」→「第2步」
    const words = line
      .replace(/第\s*(\d+)\s*步/g, "第$1步")
      .split(/\s+/)
      .filter(Boolean);
    const kw = words[0];
    if (!KEYWORDS.has(kw)) {
      ignored.push(raw.trim());
      continue;
    }
    let step = 0;
    const args: string[] = [];
    const kv: Record<string, string> = {};
    const rest: string[] = [];
    for (const w of words.slice(1)) {
      const st = /^第(\d+)步$/.exec(w) ?? /^step=(\d+)$/i.exec(w);
      if (st) {
        step = Number(st[1]);
        continue;
      }
      rest.push(w);
      const m = /^([^=＝:：]+)[=＝]([^=＝]+)$/.exec(w);
      if (m && !/^y$/i.test(m[1]) && !/^x$/i.test(m[1])) {
        kv[m[1]] = m[2];
        continue;
      }
      args.push(w);
    }
    // 写第二遍：同一个点再定义、第二个坐标系 / 模板
    if (kw === "点" && args[0] && defined.has(args[0])) {
      redraft = true;
      break;
    }
    if ((kw === "坐标系" && seenAxes) || (kw === "模板" && seenTemplate)) {
      redraft = true;
      break;
    }
    if (kw === "点" && args[0]) {
      defined.add(args[0]);
    }
    seenAxes ||= kw === "坐标系";
    seenTemplate ||= kw === "模板";
    stmts.push({ kw, args, kv, words: rest, step, raw: raw.trim() });
  }
  return { stmts, ignored, redraft };
};

/** 「x=-3..6」「-3..6」「-3 6」都认；返回 [lo, hi] 或 null */
export const parseRange = (s: string | undefined): [number, number] | null => {
  if (!s) {
    return null;
  }
  const m = /^\s*(-?[\d.]+)\s*(?:\.\.|~|～|到|,|，)\s*(-?[\d.]+)\s*$/.exec(
    s.replace(/[−–]/g, "-"),
  );
  if (!m) {
    return null;
  }
  const a = Number(m[1]);
  const b = Number(m[2]);
  return Number.isFinite(a) && Number.isFinite(b)
    ? [Math.min(a, b), Math.max(a, b)]
    : null;
};

/** 数字（允许全角负号、带单位如「30°」「0.2m」「20cm」） */
export const num = (s: string | undefined): number | null => {
  if (s === undefined) {
    return null;
  }
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*(°|度|cm|m|N|Ω|V|A)?\s*$/.exec(
    String(s).replace(/[−–]/g, "-"),
  );
  return m ? Number(m[1]) : null;
};
