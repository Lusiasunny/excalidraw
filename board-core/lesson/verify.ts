/**
 * 验算（程序做，不交给模型）：技术方案 3.3 节。
 *
 * - 每一问都有答案，而且答的是这一问要的东西（方程式、范围、坐标）；缺了先从步骤里找，找不到再追问；
 * - 板书里的算式用自己的求值器算一遍（只认数字和运算，不执行代码）；
 * - 数值答案要在讲解过程里算出来过（实测有一次答案行写 12/5，过程算的是 48/10）；
 * - 化学方程式配平；
 * - 回答里有「之前算错」这类话，整段重来；
 * - 几何答案和图程序内核量出来的长度一致。
 */

import { evalExpr, nearlyEqual } from "../figure/expr.js";

import { beatsOf, countParts, partTexts, REPEAT_LIMIT } from "./script.js";

import type { Script } from "./script.js";

export type IssueKind =
  | "缺答案"
  | "答案类型"
  | "算错"
  | "不一致"
  | "配平"
  | "自我纠正"
  | "没有步骤"
  | "重复"
  | "图不一致";

export interface Issue {
  kind: IssueKind;
  /** 给模型看的原文（发回去让它改） */
  text: string;
  part?: number;
}

export interface Verdict {
  issues: Issue[];
  /** 要追问的小问（只缺答案时用，便宜） */
  missing: number[];
  /** 从步骤里补出来的答案 */
  filled: Record<number, string>;
  /** 要整段重写（算错、配平错、自我纠正、没有步骤） */
  redo: boolean;
  /** 通过的检查（报告和答案框的「已验算」用） */
  passed: string[];
}

const fmt = (v: number) => String(Math.round(v * 1e4) / 1e4);

// ─────────────────────────── 化学方程式 ───────────────────────────

/** 去掉 $、\ce{…}，箭头和等号统一成 ⇒；去掉 ↑↓ 和条件 */
export const normalizeEquation = (src: string): string | null => {
  // v2 不写 LaTeX：模型常用全角等号、「△」夹在两边中间（2KMnO₄ △ K₂MnO₄ + …）
  let s = String(src)
    .replace(/\$/g, " ")
    .replace(/[＝═]/g, "=")
    .replace(/([A-Za-z₀-₉\d)])\s+[△Δ]\s+(?=\d*[A-Z])/g, "$1 ⇒ ");
  // 展开 \ce{...}（可能嵌套花括号）
  for (let guard = 0; guard < 5; guard++) {
    const i = s.indexOf("\\ce{");
    if (i < 0) {
      break;
    }
    let depth = 0;
    let j = i + 3;
    for (; j < s.length; j++) {
      if (s[j] === "{") {
        depth++;
      } else if (s[j] === "}") {
        depth--;
        if (depth === 0) {
          break;
        }
      }
    }
    s = `${s.slice(0, i)} ${s.slice(i + 4, j)} ${s.slice(j + 1)}`;
  }
  s = s
    .replace(/\\(xrightarrow|xlongequal)\s*(\[[^\]]*\])?\s*\{[^{}]*\}/g, " ⇒ ")
    .replace(/\\overset\s*\{[^{}]*\}\s*\{[^{}]*\}/g, " ⇒ ")
    .replace(/\\stackrel\s*\{[^{}]*\}\s*\{[^{}]*\}/g, " ⇒ ")
    .replace(/->\s*\[[^\]]*\]\s*(\[[^\]]*\])?/g, " ⇒ ")
    .replace(
      /<=>|⇌|->|→|⟶|\\longrightarrow|\\rightarrow|\\xlongequal|=+\s*(?:[^=\s+]{1,6})\s*=+|={1,2}/g,
      " ⇒ ",
    )
    .replace(/\\uparrow|\\downarrow|[↑↓]/g, " ")
    .replace(/(^|\s)[\^v](?=\s|$)/g, " ")
    .replace(/_\{?(\d+)\}?/g, "$1")
    .replace(/[₀-₉]/g, (d) => String(d.charCodeAt(0) - 0x2080))
    .replace(/\\mathrm\{([^{}]*)\}|\\text\{([^{}]*)\}/g, "$1$2")
    .replace(/\\Delta|△|Δ|\\triangle/g, " ")
    .replace(/[{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return s.includes("⇒") ? s : null;
};

const parseFormula = (f: string): Record<string, number> | null => {
  let i = 0;
  const group = (): Record<string, number> | null => {
    const out: Record<string, number> = {};
    while (i < f.length && f[i] !== ")") {
      let part: Record<string, number> | null;
      if (f[i] === "(" || f[i] === "[") {
        i++;
        part = group();
        if (!part || (f[i] !== ")" && f[i] !== "]")) {
          return null;
        }
        i++;
      } else {
        const m = /^[A-Z][a-z]?/.exec(f.slice(i));
        if (!m) {
          return null;
        }
        i += m[0].length;
        part = { [m[0]]: 1 };
      }
      const d = /^\d+/.exec(f.slice(i));
      const k = d ? Number(d[0]) : 1;
      if (d) {
        i += d[0].length;
      }
      for (const [e, n] of Object.entries(part)) {
        out[e] = (out[e] ?? 0) + n * k;
      }
    }
    return out;
  };
  const r = group();
  return r && i === f.length ? r : null;
};

const sideAtoms = (side: string): Record<string, number> | null => {
  const total: Record<string, number> = {};
  for (const raw of side.split(/\s*\+\s*/)) {
    const sp = raw.replace(/\((s|l|g|aq)\)/g, "").replace(/\s+/g, "");
    if (!sp) {
      return null;
    }
    // 结晶水：CuSO4·5H2O
    for (const piece of sp.split(/[·•.]/)) {
      const m = /^(\d*)(.+)$/.exec(piece);
      if (!m) {
        return null;
      }
      const atoms = parseFormula(m[2]);
      if (!atoms) {
        return null;
      }
      const k = m[1] ? Number(m[1]) : 1;
      for (const [e, n] of Object.entries(atoms)) {
        total[e] = (total[e] ?? 0) + n * k;
      }
    }
  }
  return total;
};

/** 配平检查：true 平、false 不平、null 看不懂（不算错） */
export const checkBalance = (src: string): boolean | null => {
  const s = normalizeEquation(src);
  if (!s) {
    return null;
  }
  let sides = s
    .split("⇒")
    .map((x) => x.trim())
    .filter(Boolean);
  if (sides.length > 2) {
    // 「=MnO2=」这类条件夹在中间
    sides = [sides[0], sides[sides.length - 1]];
  }
  if (sides.length !== 2) {
    return null;
  }
  const l = sideAtoms(sides[0]);
  const r = sideAtoms(sides[1]);
  if (!l || !r) {
    return null;
  }
  const keys = new Set([...Object.keys(l), ...Object.keys(r)]);
  for (const k of keys) {
    if ((l[k] ?? 0) !== (r[k] ?? 0)) {
      return false;
    }
  }
  return true;
};

/** 方程式两边各有哪些物质（不看系数）：「KMnO4 -> K2MnO4 + MnO2 + O2」和配平后的相同 */
const speciesKey = (src: string): string | null => {
  const s = normalizeEquation(src);
  const sides = s
    ?.split("⇒")
    .map((x) => x.trim())
    .filter(Boolean);
  if (!sides || sides.length < 2) {
    return null;
  }
  const names = (side: string) =>
    side
      .split(/\s*\+\s*/)
      .map((x) => x.replace(/\((s|l|g|aq)\)/g, "").replace(/\s+/g, ""))
      .map((x) => x.replace(/^\d+/, ""))
      .sort()
      .join("+");
  return `${names(sides[0])}⇒${names(sides[sides.length - 1])}`;
};

/** 物理量带下标：R₁、U₂、I₁、F₁、L₂（单独一个大写字母 + 下标数字，前后不挨着字母；P₂O₅ 不算） */
const PHYS_VAR = /(?<![A-Za-z])[RUIFLPGVW][₀-₉]+(?![A-Za-z])/;
const FORMULA = /(?:[A-Z][a-z]?[₀-₉\d]*|\([A-Za-z₀-₉\d]+\)[₀-₉\d]*)+/g;
const ELEMENT = /Cl|Na|Ca|Fe|Cu|Zn|Mg|Al|Mn|Ag|Ba|Hg|Si|[HOCNKSP]/g;
/** 像化学式：至少两个元素（H₂O、CO₂、KMnO₄），或 O₂、H₂、N₂、Cl₂ 这类单质 */
const isChemFormula = (t: string) =>
  /^(?:O|H|N|Cl)[₂2]$/.test(t) ||
  (t.replace(ELEMENT, "").replace(/[₀-₉\d()]/g, "") === "" &&
    (t.match(ELEMENT) ?? []).length >= 2);

/** 一行里的化学方程式（\ce{…} 或带等号/箭头的化学式） */
export const equationsIn = (line: string): string[] => {
  const out: string[] = [];
  for (const m of line.matchAll(/\\ce\{(?:[^{}]|\{[^{}]*\})*\}/g)) {
    out.push(m[0]);
  }
  if (
    !out.length &&
    /[A-Z][a-z]?\d*[A-Z(]?.*(=|＝|═|→|->|⟶|⇌|\s[△Δ]\s)/.test(line) &&
    /\+/.test(line)
  ) {
    const plain = line.replace(/\$/g, "");
    if (
      (/[A-Z][a-z]?[₀-₉\d]/.test(plain) || /\b(O2|H2|CO2|H2O)\b/.test(plain)) &&
      // 物理的 R₁ + R₂、U₁ + U₂ 不是方程式（v2：物理题的串联电阻被当成没配平）
      !PHYS_VAR.test(plain) &&
      (plain.match(FORMULA) ?? []).some(isChemFormula)
    ) {
      out.push(plain);
    }
  }
  return out;
};

// ─────────────────────────── 算式 ───────────────────────────

const UNIT =
  /(\d|\))\s*(\\Omega|\\,|cm²|cm³|cm|mm|km|kg|g|mL|L|m²|m³|m\/s|m|N|V|A|Ω|W|J|s|Pa|°C|℃|°)(?![a-zA-Z])/g;

/**
 * 上下文里单独出现（前面不是数）的 m、s、A、N、V、W、J、L、g 是未知数，不能当单位删掉：
 * 「P(m, 2)」「m = 2」里有单独的 m，「2 = -1/2m + 3」的 m 就不当「米」删了再算（12-18 同类题的对题被判成算错）；
 * 物理「W = 10 N × 2 m = 20 J」里 N、m、J 都只跟在数后面，照样当单位。
 */
export const unknownLetters = (text: string): Set<string> => {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?<![A-Za-z])([msANVWJLg])(?![A-Za-z])/g)) {
    const before = text.slice(0, m.index).replace(/\s+$/, "");
    if (!/[\d)）/]$/.test(before)) {
      out.add(m[1]);
    }
  }
  return out;
};

/** 只含数字和运算的部分算出值，含字母的返回 null；unknown 里的字母（未知数）不当单位删 */
export const numericValue = (
  part: string,
  unknown?: Set<string>,
): number | null => {
  let s = part
    .replace(/\$/g, "")
    .replace(/\\[,;!]|\\quad/g, "")
    .replace(/\\text\{[^{}]*\}/g, "")
    .replace(UNIT, (all: string, pre: string, unit: string) =>
      unknown?.has(unit) ? all : pre,
    )
    .replace(/\\(approx|text)/g, "")
    .trim();
  s = s.replace(/[。，,；;]+$/, "");
  if (!s || /[一-龥]/.test(s) || /[<>≤≥≠]/.test(s)) {
    return null;
  }
  try {
    const v = evalExpr(s);
    return Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
};

export interface Chain {
  line: string;
  parts: string[];
  values: (number | null)[];
}

/** 「CD=\frac{6×8}{10}=4.8」拆成等号链；unknown 默认只看这一行 */
export const chainsIn = (
  line: string,
  unknown: Set<string> = unknownLetters(line),
): Chain[] => {
  if (equationsIn(line).length) {
    return [];
  }
  const body = line.replace(/\$/g, " ").replace(/\\left|\\right/g, "");
  const out: Chain[] = [];
  // 一行里可能有几条（用逗号、分号隔开）
  for (const seg of body.split(
    /[，；;]|,\s(?=\S)|\\implies|\\Rightarrow|⇒|→|∴|所以|即/,
  )) {
    if (!seg.includes("=")) {
      continue;
    }
    const parts = seg.split(/=|≈/).map((p) => p.trim());
    out.push({
      line,
      parts,
      values: parts.map((x) => numericValue(x, unknown)),
    });
  }
  return out;
};

// ─────────────────────────── 总入口 ───────────────────────────

const SELF_FIX =
  /纠正|之前算错|刚才算错|算错了|更正一下|重新计算|不对，应该是|我写错了/;

export interface VerifyInput {
  problem: string;
  script: Script;
  /** 几何图量长度：返回题目单位下的长度，量不了返回 null */
  measure?: (a: string, b: string) => number | null;
}

/** 答案行写了等于没写：「（无具体数值答案，为画图题）」「（同上）」「如图」；「如图所示（重力竖直向下……）」不算 */
const emptyAnswer = (a: string) => {
  // 照抄了占位文字：「[此处写易错点]」「……」
  if (/此处|^\s*[[【].*[\]】]\s*$|^[.…。\s]*$/.test(a)) {
    return true;
  }
  const t = a.replace(/[（()）。.，,、\s$]/g, "");
  if (/画图题|作图题|无具体|无数值/.test(t) && !/向/.test(t)) {
    return true;
  }
  return t.length <= 6 && /^(无|略|见图|如图|同上|见上|见步骤)/.test(t);
};

export const verifyScript = ({
  problem,
  script,
  measure,
}: VerifyInput): Verdict => {
  const issues: Issue[] = [];
  const passed: string[] = [];
  const filled: Record<number, string> = {};
  const beats = beatsOf(script);
  const writes = beats.flatMap((b) => b.write);
  const n = countParts(problem);
  const parts = partTexts(problem);

  if (!beats.length) {
    issues.push({ kind: "没有步骤", text: "只写了答案，没有讲解步骤" });
  }
  if (script.repeated >= REPEAT_LIMIT) {
    issues.push({ kind: "重复", text: `同一段连着写了 ${script.repeated} 遍` });
  }
  if (
    beats.some(
      (b) => SELF_FIX.test(b.say) || b.write.some((w) => SELF_FIX.test(w)),
    )
  ) {
    issues.push({ kind: "自我纠正", text: "讲解里出现了「之前算错」这类话" });
  }

  // 每一问的答案和类型
  const usedEq = new Set<string>();
  for (let k = 1; k <= n; k++) {
    for (const e of equationsIn(script.answers[k] ?? "")) {
      usedEq.add(e);
    }
  }
  const missing: number[] = [];
  for (let k = 1; k <= n; k++) {
    const q = parts[k] ?? "";
    let a = script.answers[k];
    const wantEq = /方程式/.test(q);
    const wantRange = /范围|取值/.test(q);
    const wantPoint =
      /坐标/.test(q) && !/坐标轴|坐标系/.test(q.replace(/的坐标/, ""));
    if (a !== undefined && wantEq && !equationsIn(a).length) {
      // 方程式写在步骤里、没写进答案行（实测 C2）
      const eq = writes.flatMap(equationsIn).find((e) => !usedEq.has(e));
      if (eq) {
        usedEq.add(eq);
        a = `${a}；${eq.startsWith("\\ce") ? `$${eq}$` : eq}`;
        filled[k] = a;
      }
    }
    if (a === undefined || !a.trim()) {
      const eq = wantEq
        ? writes.flatMap(equationsIn).find((e) => !usedEq.has(e))
        : undefined;
      if (eq && n > 1) {
        usedEq.add(eq);
        filled[k] = eq.startsWith("\\ce") ? `$${eq}$` : eq;
        continue;
      }
      missing.push(k);
      issues.push({ kind: "缺答案", text: `第 ${k} 问没有写答案`, part: k });
      continue;
    }
    if (emptyAnswer(a)) {
      // 实测 P2：「（无具体数值答案，为画图题）」「（同上）」
      missing.push(k);
      issues.push({
        kind: "答案类型",
        text: /画出|作出|画上|作图|画图/.test(q || problem)
          ? `第 ${k} 问是作图题，答案要写清画什么、从哪里画、朝哪个方向`
          : `第 ${k} 问的答案是空的`,
        part: k,
      });
    } else if (wantEq && !equationsIn(a).length) {
      missing.push(k);
      issues.push({
        kind: "答案类型",
        text: `第 ${k} 问要写化学方程式`,
        part: k,
      });
    } else if (
      wantRange &&
      !/[<>≤≥]|\\le|\\ge|\\lt|\\gt|到|之间|~|～|—/.test(a)
    ) {
      missing.push(k);
      issues.push({
        kind: "答案类型",
        text: `第 ${k} 问要写一个范围`,
        part: k,
      });
    } else if (wantPoint && !/[(（].*[,，].*[)）]/.test(a)) {
      missing.push(k);
      issues.push({ kind: "答案类型", text: `第 ${k} 问要写坐标`, part: k });
    } else {
      passed.push(`第 ${k} 问有答案`);
    }
  }

  // 板书里的算式（题目里单独出现的字母是未知数，不当单位）
  const values: number[] = [];
  const unknown = unknownLetters([problem, ...writes].join("\n"));
  for (const w of writes) {
    for (const c of chainsIn(w, unknown)) {
      let prev: { v: number; p: string } | null = null;
      c.values.forEach((v, i) => {
        if (v === null) {
          prev = null;
          return;
        }
        values.push(v);
        if (prev && !nearlyEqual(prev.v, v) && !/≈/.test(c.line)) {
          issues.push({
            kind: "算错",
            text: `「${w}」里 ${prev.p} 算出来是 ${fmt(prev.v)}，不等于 ${
              c.parts[i]
            }`,
          });
        } else if (prev) {
          passed.push(`${prev.p}=${c.parts[i]}`);
        }
        prev = { v, p: c.parts[i] };
      });
    }
  }
  // 说的话里的数也算「出现过」（有的步骤只说不写）
  // 负号可能和数隔开（「c = − 3」），说的话里的数按绝对值比
  const spoken =
    beats
      .flatMap((b) => [b.say, ...b.write])
      .join(" ")
      .match(/\d+(?:\.\d+)?/g)
      ?.map(Number) ?? [];

  // 数值答案要在过程里出现过
  for (let k = 1; k <= n; k++) {
    const a = filled[k] ?? script.answers[k];
    if (!a) {
      continue;
    }
    for (const piece of a.split(/[，,；;]|和|或/)) {
      const rhs = piece.includes("=")
        ? piece.slice(piece.lastIndexOf("=") + 1)
        : piece;
      const v = numericValue(rhs);
      if (v === null) {
        continue;
      }
      if (values.length + spoken.length === 0) {
        continue;
      }
      const seen =
        values.some((x) => nearlyEqual(x, v)) ||
        spoken.some((x) => nearlyEqual(x, Math.abs(v)));
      if (!seen) {
        issues.push({
          kind: "不一致",
          text: `第 ${k} 问的答案「${piece.trim()}」在讲解过程里没有算出来过`,
          part: k,
        });
      } else {
        passed.push(`第 ${k} 问的答案和过程一致`);
      }
    }
  }

  // 化学方程式配平（答案和板书里的都查）
  const eqs = new Set([
    ...writes.flatMap(equationsIn),
    ...Object.values(script.answers).flatMap(equationsIn),
    ...Object.values(filled).flatMap(equationsIn),
  ]);
  const answerEqs = new Set([
    ...Object.values(script.answers).flatMap(equationsIn),
    ...Object.values(filled).flatMap(equationsIn),
  ]);
  const balanced = [...eqs].filter((e) => checkBalance(e) === true);
  for (const e of eqs) {
    const ok = checkBalance(e);
    // 板书上先写反应物、生成物，下一句再配平（12-15 C1 讲法）：配平后的也写了就不算错；答案里的必须平
    const skeleton =
      ok === false &&
      !answerEqs.has(e) &&
      speciesKey(e) !== null &&
      balanced.some((b) => speciesKey(b) === speciesKey(e));
    if (skeleton) {
      passed.push(
        `方程式「${normalizeEquation(e)}」是配平前的样子，后面写了配平的`,
      );
    } else if (ok === false) {
      issues.push({ kind: "配平", text: `方程式「${e}」没有配平` });
    } else if (ok) {
      passed.push(`方程式配平：${normalizeEquation(e)}`);
    }
  }

  // 几何答案和图量出来的一致（例如 CD=4.8）。题目没编号但答案写了两行（M4「求 AB 和 BC」）也都对一下
  if (measure) {
    const parts = [
      ...new Set([
        ...Array.from({ length: n }, (_, i) => i + 1),
        ...Object.keys(script.answers).map(Number),
      ]),
    ].sort((a, b) => a - b);
    for (const k of parts) {
      const a = filled[k] ?? script.answers[k] ?? "";
      for (const m of a
        .replace(/\$/g, "")
        .matchAll(/(?<![A-Z])([A-Z])([A-Z])(?![A-Z])\s*=\s*([^，,；;]+)/g)) {
        const got = measure(m[1], m[2]);
        const v = numericValue(m[3]);
        if (got === null || v === null) {
          continue;
        }
        if (Math.abs(got - v) > 0.01 * Math.max(1, Math.abs(v))) {
          issues.push({
            kind: "图不一致",
            text: `第 ${k} 问 ${m[1]}${
              m[2]
            }=${m[3].trim()}，按图上的坐标量出来是 ${fmt(got)}`,
            part: k,
          });
        } else {
          passed.push(`${m[1]}${m[2]} 和图上量的一致`);
        }
      }
    }
  }

  const redo = issues.some((i) =>
    [
      "算错",
      "不一致",
      "配平",
      "自我纠正",
      "没有步骤",
      "重复",
      "图不一致",
    ].includes(i.kind),
  );
  return { issues, missing, filled, redo, passed };
};

/** 发回给模型改的话 */
export const fixRequest = (v: Verdict) => {
  const lines = v.issues
    .filter((i) => i.kind !== "缺答案" && i.kind !== "答案类型")
    .map((i) => `- ${i.text}`);
  return `程序验算发现下面的问题：\n${lines.join(
    "\n",
  )}\n请重新解这道题，按同样的行格式完整重写（答案、易错、步骤）。不要解释哪里改了。`;
};

/** 只缺答案时的追问 */
export const missingRequest = (missing: number[], v: Verdict) => {
  const why = v.issues
    .filter((i) => i.part !== undefined && missing.includes(i.part))
    .map((i) => i.text)
    .join("；");
  return `${why}。只输出这几行：${missing
    .map((k) => `答案（${k}）：……`)
    .join(" ")}`;
};
