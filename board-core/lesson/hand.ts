/**
 * LaTeX → 手写的写法（v2 板上不出现 LaTeX，MathJax 不再上板）。
 *
 * 用在两处：备课完把模型漏写的 LaTeX 改掉（12-17 实测免费模型还会写 \frac）；
 * 打开 v1.0 的旧题时把板书里的 $…$ 改成手写写法（旧题能打开就打开）。
 *
 *   \frac{1}{2} → ½      \frac{24}{5} → 24/5      \frac{x+1}{2} → (x+1)/2
 *   \sqrt{6^2+8^2} → √(6²+8²)   x^{2} → x²   R_{1} → R₁   90^\circ → 90°
 *   \ce{2H2 + O2 ->[点燃] 2H2O} → 2H₂ + O₂ =点燃= 2H₂O
 */

const SUP: Record<string, string> = {
  "0": "⁰",
  "1": "¹",
  "2": "²",
  "3": "³",
  "4": "⁴",
  "5": "⁵",
  "6": "⁶",
  "7": "⁷",
  "8": "⁸",
  "9": "⁹",
  "+": "⁺",
  "-": "⁻",
};
const SUB: Record<string, string> = {
  "0": "₀",
  "1": "₁",
  "2": "₂",
  "3": "₃",
  "4": "₄",
  "5": "₅",
  "6": "₆",
  "7": "₇",
  "8": "₈",
  "9": "₉",
};
const UNIT_FRAC: Record<string, string> = {
  "1/2": "½",
  "1/3": "⅓",
  "2/3": "⅔",
  "1/4": "¼",
  "3/4": "¾",
};

const SYMBOLS: [RegExp, string][] = [
  // 乘除、正负：两边各留一个空格（原型的写法「½ × 6 × 8」）
  [/\s*\\(?:times|cdot)\s*/g, " × "],
  [/\s*\\div\s*/g, " ÷ "],
  [/\s*\\pm\s*/g, " ± "],
  [/\\angle\s*/g, "∠"],
  [/\\triangle\s*/g, "△"],
  [/\\(?:bot|perp)/g, "⊥"],
  [/\\parallel/g, "∥"],
  [/\^\s*\{?\s*\\circ\s*\}?|\\circ|\\degree/g, "°"],
  [/\\pi/g, "π"],
  [/\\alpha/g, "α"],
  [/\\beta/g, "β"],
  [/\\theta/g, "θ"],
  [/\\rho/g, "ρ"],
  [/\\Omega/g, "Ω"],
  [/\\Delta|\\triangle/g, "Δ"],
  [/\\approx/g, "≈"],
  [/\\leq?(?![a-z])|\\leqslant/g, "≤"],
  [/\\geq?(?![a-z])|\\geqslant/g, "≥"],
  [/\\neq?(?![a-z])/g, "≠"],
  [/\\because/g, "∵"],
  [/\\therefore/g, "∴"],
  [/\\cong/g, "≌"],
  [/\\sim/g, "∽"],
  [/\\infty/g, "∞"],
  [/\\uparrow/g, "↑"],
  [/\\downarrow/g, "↓"],
  [/\\(?:Rightarrow|Longrightarrow)/g, "⇒"],
  [/\\(?:rightarrow|longrightarrow|to)(?![a-z])/g, "→"],
  [/\\%/g, "%"],
  [/\\[{}]/g, ""],
  [/\\left|\\right|\\big|\\Big|\\displaystyle/g, ""],
  [/\\(?:quad|qquad|,|;|!|:)/g, " "],
];

/** 从 s[i] 读一个参数：{…}（可嵌套）或一个字符；返回内容和下一个位置 */
const arg = (s: string, i: number): [string, number] => {
  while (s[i] === " ") {
    i++;
  }
  if (s[i] !== "{") {
    return [s[i] ?? "", i + 1];
  }
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === "{") {
      depth++;
    } else if (s[j] === "}") {
      depth--;
      if (depth === 0) {
        return [s.slice(i + 1, j), j + 1];
      }
    }
  }
  return [s.slice(i + 1), s.length];
};

/** 分子分母要不要加括号：只有数、字母、带上下标的一个量就不加 */
const wrap = (x: string) =>
  /^[-−]?[\dA-Za-z.₀-₉²³√°πα-ω∠]+$/.test(x) ? x : `(${x})`;

/** 带参数的命令一个个展开（由里到外：先展开参数里的） */
const expand = (s: string): string => {
  let out = "";
  let i = 0;
  while (i < s.length) {
    const m =
      /^\\(d?frac|tfrac|sqrt|text|mathrm|mathbf|textbf|operatorname|overline|vec|ce|xrightarrow|xlongequal|overset|stackrel|underline|boxed)(?![a-zA-Z])/.exec(
        s.slice(i),
      );
    if (!m) {
      out += s[i];
      i++;
      continue;
    }
    const cmd = m[1];
    i += m[0].length;
    if (cmd.endsWith("frac")) {
      const [a, i1] = arg(s, i);
      const [b, i2] = arg(s, i1);
      i = i2;
      const n = expand(a).trim();
      const d = expand(b).trim();
      out += UNIT_FRAC[`${n}/${d}`] ?? `${wrap(n)}/${wrap(d)}`;
    } else if (cmd === "sqrt") {
      let root = "";
      if (s[i] === "[") {
        const j = s.indexOf("]", i);
        root = s.slice(i + 1, j);
        i = j + 1;
      }
      const [a, i1] = arg(s, i);
      i = i1;
      const x = expand(a).trim();
      out += `${root === "3" ? "³" : ""}√${
        /^[\dA-Za-z.]+$/.test(x) ? x : `(${x})`
      }`;
    } else if (cmd === "xrightarrow" || cmd === "xlongequal") {
      if (s[i] === "[") {
        i = s.indexOf("]", i) + 1;
      }
      const [a, i1] = arg(s, i);
      i = i1;
      const c = expand(a).trim();
      out += c ? ` =${c}= ` : " = ";
    } else if (cmd === "overset" || cmd === "stackrel") {
      const [a, i1] = arg(s, i);
      const [, i2] = arg(s, i1);
      i = i2;
      const c = expand(a).trim();
      out += c ? ` =${c}= ` : " = ";
    } else {
      const [a, i1] = arg(s, i);
      i = i1;
      out += expand(a);
    }
  }
  return out;
};

/** \ce{} 里的写法：H2O → H₂O，-> → =，->[点燃] → =点燃= */
const chem = (s: string) =>
  s
    .replace(/->\s*\[([^\]]*)\]\s*(?:\[[^\]]*\])?/g, " =$1= ")
    .replace(/<=>|->|→/g, " = ")
    .replace(/(?<=[A-Za-z)])(\d+)/g, (d) => [...d].map((c) => SUB[c]).join(""))
    .replace(/\s\^(?=\s|$)/g, "↑")
    .replace(/\sv(?=\s|$)/g, "↓");

export const handText = (input: string): string => {
  // 不是 LaTeX 也要改的：程序里的乘号「6*8」、分数「(1/2)」（12-17 真实输出 M2 第 2 步）
  let s = String(input ?? "")
    .replace(/[（(]\s*1\s*\/\s*2\s*[)）]/g, "½")
    .replace(/(?<=[\d)\]A-Za-z²³½])\s*\*\s*(?=[\d(A-Za-z√½])/g, " × ");
  if (!/[\\$^_{}]/.test(s)) {
    return s;
  }
  s = s.replace(/\$\$?/g, "");
  // \ce{…}：化学式里的数字变下标
  s = s.replace(/\\ce\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g, (_, x: string) =>
    chem(x),
  );
  for (const [re, to] of SYMBOLS) {
    s = s.replace(re, to);
  }
  s = expand(s);
  // 上标、下标
  s = s
    .replace(/\^\s*\{\s*([-+]?\d+)\s*\}|\^\s*([-+]?\d)/g, (_, a, b) =>
      [...String(a ?? b)].map((c) => SUP[c] ?? c).join(""),
    )
    .replace(/_\s*\{\s*(\d+)\s*\}|_\s*(\d)/g, (_, a, b) =>
      [...String(a ?? b)].map((c) => SUB[c] ?? c).join(""),
    )
    .replace(/_\s*\{([^{}]*)\}/g, "$1")
    .replace(/\^\s*\{([^{}]*)\}/g, "^$1");
  // 函数名去掉反斜杠，其余不认识的命令丢掉
  s = s
    .replace(/\\(sin|cos|tan|log|lg|ln|max|min)\b/g, "$1")
    .replace(/\\[a-zA-Z]+/g, "")
    .replace(/[{}\\]/g, "");
  return s
    .replace(/[ \t]+/g, " ")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .trim();
};
