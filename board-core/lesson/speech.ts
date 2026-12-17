/**
 * 送去朗读的文字（v2 文档 9.8）：板书里的写法转成读法。沿用 v1.0 tts.ts 的 speakable()，补上 v2 的写法：
 * ½ → 二分之一，24/5 → 五分之二十四，4.8 → 四点八，6² → 六的平方，√(6² + 8²) → 根号下六的平方加八的平方，
 * 单位（cm、N、Ω…）只在数字后面才换，字母一个个分开读（CD → C D）。
 * 数字都换成汉字：手机本地的开源模型对阿拉伯数字的读法不可靠，自带声音读汉字也没问题。
 */
import { handText } from "./hand.js";

const DIGITS = "零一二三四五六七八九";

/** 0 ≤ n < 1 亿的整数读法 */
export const cnInteger = (n: number): string => {
  if (!Number.isFinite(n)) {
    return String(n);
  }
  if (n < 0) {
    return `负${cnInteger(-n)}`;
  }
  n = Math.floor(n);
  if (n < 10) {
    return DIGITS[n];
  }
  if (n >= 1e8) {
    return [...String(n)].map((d) => DIGITS[Number(d)]).join("");
  }
  const four = (x: number, lead: boolean): string => {
    const units = ["千", "百", "十", ""];
    const ds = String(x).padStart(4, "0").split("").map(Number);
    let out = "";
    let zero = false;
    let started = !lead;
    ds.forEach((d, i) => {
      if (d === 0) {
        if (started) {
          zero = true;
        }
        return;
      }
      if (zero) {
        out += "零";
        zero = false;
      }
      out += DIGITS[d] + units[i];
      started = true;
    });
    return out;
  };
  let s: string;
  if (n >= 1e4) {
    const hi = Math.floor(n / 1e4);
    const lo = n % 1e4;
    s = `${four(hi, true)}万${
      lo ? (lo < 1000 ? "零" : "") + four(lo, true) : ""
    }`;
  } else {
    s = four(n, true);
  }
  // 十几：「一十二」读成「十二」
  return s.replace(/^一十/, "十");
};

/** 「4.8」「0.25」「12」→ 汉字 */
export const cnDecimal = (raw: string): string => {
  const [i, f] = raw.split(".");
  const head = cnInteger(Number(i || "0"));
  return f ? `${head}点${[...f].map((d) => DIGITS[Number(d)]).join("")}` : head;
};

const FRACTIONS: Record<string, string> = {
  "½": "二分之一",
  "⅓": "三分之一",
  "⅔": "三分之二",
  "¼": "四分之一",
  "¾": "四分之三",
};

const SUB: Record<string, string> = {
  "₀": "0",
  "₁": "1",
  "₂": "2",
  "₃": "3",
  "₄": "4",
  "₅": "5",
  "₆": "6",
  "₇": "7",
  "₈": "8",
  "₉": "9",
};

const UNITS: [RegExp, string][] = [
  [/cm²/g, "平方厘米"],
  [/cm³/g, "立方厘米"],
  [/m²/g, "平方米"],
  [/m³/g, "立方米"],
  [/m\/s/g, "米每秒"],
  [/km\/h/g, "千米每时"],
  [/kg/g, "千克"],
  [/km/g, "千米"],
  [/cm/g, "厘米"],
  [/mm/g, "毫米"],
  [/mL/g, "毫升"],
  [/Pa/g, "帕"],
  [/kW/g, "千瓦"],
  [/Ω/g, "欧"],
  [/℃|°C/g, "摄氏度"],
  [/°/g, "度"],
  [/m(?![a-zA-Z])/g, "米"],
  [/g(?![a-zA-Z])/g, "克"],
  [/L(?![a-zA-Z])/g, "升"],
  [/N(?![a-zA-Z])/g, "牛"],
  [/V(?![a-zA-Z])/g, "伏"],
  [/A(?![a-zA-Z])/g, "安"],
  [/W(?![a-zA-Z])/g, "瓦"],
  [/J(?![a-zA-Z])/g, "焦"],
  [/s(?![a-zA-Z])/g, "秒"],
];

/** 数字后面紧跟的单位换成中文（「6 cm」「0.2m」「30 N」）；字母名字（AB、R₁）不动 */
const unitsAfterNumbers = (s: string) =>
  s.replace(
    /(\d)\s*(cm²|cm³|m²|m³|m\/s|km\/h|kg|km|cm|mm|mL|Pa|kW|Ω|℃|°C|°|m|g|L|N|V|A|W|J|s)(?![A-Za-z0-9])/g,
    (_, d: string, u: string) => {
      for (const [re, cn] of UNITS) {
        re.lastIndex = 0;
        if (re.test(u)) {
          re.lastIndex = 0;
          return d + cn;
        }
      }
      return d + u;
    },
  );

/** LaTeX 残留（v1.0 的老脚本）先变成手写的写法；(a)/(b) 统一加括号，下面按分数读 */
const fromTex = (s: string) =>
  handText(s)
    .replace(/(\d+(?:\.\d+)?|[A-Za-z])\/\(([^()]+)\)/g, "($1)/($2)")
    .replace(/\(([^()]+)\)\/(\d+(?:\.\d+)?|[A-Za-z])/g, "($1)/($2)");

export const speakText = (input: string): string => {
  let s = fromTex(String(input ?? ""));
  s = s.replace(/[₀-₉]/g, (c) => SUB[c]);
  s = unitsAfterNumbers(s);
  // 分数：(a)/(b)、24/5（分子分母都是简单的数或字母）
  s = s.replace(
    /\(([^()]+)\)\s*\/\s*\(([^()]+)\)/g,
    (_, a: string, b: string) => `${b}分之${a}`,
  );
  s = s.replace(
    /(\d+(?:\.\d+)?|[A-Za-z])\s*\/\s*(\d+(?:\.\d+)?|[A-Za-z])/g,
    (_, a: string, b: string) => `${b}分之${a}`,
  );
  // 负号、减号、加号、等号、大于小于（在 ² ½ 换成汉字之前判断：前面是数、字母、括号、² 的是减号）
  s = s.replace(
    /(^|[^\dA-Za-z)）²³½⅓⅔¼¾\s])\s*[-−]\s*(?=[\dA-Za-z(√½⅓⅔¼¾])/g,
    "$1负",
  );
  s = s.replace(/^\s*[-−]\s*/, "负");
  s = s
    .replace(/\s*[-−]\s*/g, "减")
    .replace(/\s*\+\s*/g, "加")
    .replace(/\s*[=＝]\s*/g, "等于")
    .replace(/\s*>\s*/g, "大于")
    .replace(/\s*<\s*/g, "小于");
  s = s.replace(/[½⅓⅔¼¾]/g, (c) => FRACTIONS[c]);
  // 根号：√(…) → 根号下…；√3 → 根号三
  s = s.replace(/√\s*\(([^()]*)\)/g, "根号下$1，");
  s = s.replace(/√/g, "根号");
  s = s
    .replace(/²/g, "的平方")
    .replace(/³/g, "的立方")
    .replace(/∠/g, "角")
    .replace(/△/g, "三角形")
    .replace(/⊥/g, "垂直于")
    .replace(/∥/g, "平行于")
    .replace(/≈/g, "约等于")
    .replace(/≤/g, "小于等于")
    .replace(/≥/g, "大于等于")
    .replace(/≠/g, "不等于")
    .replace(/[×＊*]/g, "乘")
    .replace(/÷/g, "除以")
    .replace(/π/g, "派")
    .replace(/[→⟶]/g, "生成")
    .replace(/↑/g, "")
    .replace(/↓/g, "")
    .replace(/∵/g, "因为")
    .replace(/∴/g, "所以");
  // 数字 → 汉字
  s = s.replace(/\d+(?:\.\d+)?/g, (d) => cnDecimal(d));
  // 字母一个个分开（CD → C D）；括号去掉
  s = s.replace(/[A-Z]{2,}/g, (w) => [...w].join(" "));
  s = s.replace(/[()（）[\]【】]/g, " ");
  return s
    .replace(/\s+/g, " ")
    .replace(/(?<=[一-龥])\s+|\s+(?=[一-龥])/g, "")
    .replace(/\s*([，。？！、；：])\s*/g, "$1")
    .replace(/，+/g, "，")
    .replace(/，([。？！])/g, "$1")
    .replace(/，$/, "")
    .trim();
};
