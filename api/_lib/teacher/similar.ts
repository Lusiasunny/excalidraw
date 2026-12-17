/**
 * 同类题（v2 文档 15 页）：同一个方法、换数，不换题型；数要算得出整数或简单分数；出好后程序验算，不过就重出。
 * 用便宜的文字模型（MODELS.ask）；图程序照原题的改数，内核画不出来就不带图。
 */
import { buildFigure } from "../../../board-core/figure/index.js";
import { handText } from "../../../board-core/lesson/hand.js";
import {
  chainsIn,
  numericValue,
  unknownLetters,
} from "../../../board-core/lesson/verify.js";

import { callModels, MODELS } from "./models.js";

import type { Fetch, ModelEndpoint, Msg } from "./models.js";
import type {
  LessonDoc,
  LessonFigure,
  Recognized,
} from "../../../board-core/lesson/doc.js";

export interface SimilarProblem {
  problem: Recognized;
  answer: string;
  alts: string[];
  method: string;
  say: string;
  figure: LessonFigure | null;
  lines: string[];
}

export const similarPrompt = (doc: LessonDoc): Msg[] => {
  const p = doc.problem;
  const steps = doc.script.steps
    .map(
      (s, i) =>
        `${i + 1}. ${s.title}：${s.beats.flatMap((b) => b.write).join("；")}`,
    )
    .join("\n");
  const keys = doc.script.steps
    .flatMap((s) => s.beats.map((b) => b.key?.t))
    .filter(Boolean)
    .join("、");
  const fig =
    doc.figure?.program &&
    doc.figure.how !== "photo" &&
    doc.figure.how !== "none"
      ? `\n原题的图程序（每行一条）：\n${doc.figure.program}\n`
      : "";
  return [
    {
      role: "system",
      content:
        "你是初中数理化老师，给刚讲完一道题的学生出一道同类题巩固：同一个方法、换数，不换题型，只问一问。" +
        "原题有几问时，新题也只问一问：出和原题最后一问同类的那一问，前面要用到的条件直接写进题目。" +
        "数要选得让每一步都算得出整数或简单分数（分母不超过 20）。不用 LaTeX：分数写 a/b，根号写 √( )，平方写 x²。",
    },
    {
      role: "user",
      content:
        `原题（${p.subject}）：${p.text}\n原题的解法：\n${steps}\n${
          keys ? `用到的方法：${keys}\n` : ""
        }${fig}\n严格按下面的格式输出，每项一行，不要别的话：\n` +
        `题：新题目（完整，只问一问）\n` +
        `答：最后的答案（如 CD = 60/13）\n` +
        `同：也算对的写法，用｜隔开（可以空）\n` +
        `法：方法名（不超过 8 个字）\n` +
        `解：第一行式子\n解：第二行式子（2–4 行，每行一个等号链，算到具体的数）\n` +
        `评：学生做对后老师说的一句话（不超过 50 个字，说清是同一个方法）\n${
          fig ? "图：照原题的图程序改数后的程序，每行前面都写「图：」\n" : ""
        }`,
    },
  ];
};

const field = (lines: string[], k: string) =>
  lines
    .filter((l) => l.startsWith(`${k}：`) || l.startsWith(`${k}:`))
    .map((l) => l.slice(k.length + 1).trim());

const LABEL = /^(题|答|同|法|解|评|图)[：:]/;

/**
 * 题目可能写成几行：「题：……」后面跟「(1) ……」「(2) ……」。接到下一项之前的都算题目
 * （12-18 只取了第一行，学生看到的题没有问题）。
 */
const problemText = (lines: string[]) => {
  const i = lines.findIndex((l) => /^题[：:]/.test(l));
  if (i < 0) {
    return undefined;
  }
  const out = [lines[i].slice(2).trim()];
  for (let j = i + 1; j < lines.length && !LABEL.test(lines[j]); j++) {
    out.push(lines[j]);
  }
  return out.filter(Boolean).join("\n") || undefined;
};

export const parseSimilar = (
  content: string,
  subject: Recognized["subject"],
): SimilarProblem | null => {
  const lines = content
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*[-*]\s*/, "").trim())
    .filter(Boolean);
  const text = problemText(lines);
  const answer = field(lines, "答")[0];
  if (!text || !answer || /\$|\\frac|\\sqrt/.test(text + answer)) {
    return null;
  }
  const program = field(lines, "图").join("\n");
  let figure: LessonFigure | null = null;
  if (program) {
    try {
      const f = buildFigure(program, {});
      if (!f.errors?.length) {
        figure = {
          program,
          how: "math",
          labels: [],
          errors: [],
          checks: [],
        };
      }
    } catch {
      figure = null;
    }
  }
  return {
    problem: {
      subject,
      text: handText(text),
      figure: figure ? { kind: "同原题" } : null,
    },
    answer: handText(answer),
    alts: (field(lines, "同")[0] ?? "")
      .split(/[｜|]/)
      .map((s) => s.trim())
      .filter(Boolean),
    method: field(lines, "法")[0]?.slice(0, 12) ?? "",
    say: field(lines, "评")[0]?.slice(0, 80) ?? "",
    figure,
    lines: field(lines, "解").map(handText),
  };
};

/** 简单的数：整数或分母不超过 20 的分数（两位小数内也算） */
const simple = (v: number) => {
  if (Math.abs(v - Math.round(v)) < 1e-9) {
    return true;
  }
  if (Math.abs(v * 100 - Math.round(v * 100)) < 1e-6) {
    return true;
  }
  for (let d = 2; d <= 20; d++) {
    if (Math.abs(v * d - Math.round(v * d)) < 1e-6) {
      return true;
    }
  }
  return false;
};

/** 答案里最后的那个数（「CD = 60/13」→ 4.615…） */
const answerValue = (a: string, unknown?: Set<string>) => {
  const parts = a.split(/=|＝/);
  return numericValue(
    parts[parts.length - 1].replace(/[a-zA-Z°Ω]+$/, "").trim(),
    unknown,
  );
};

/**
 * 程序验算：每行的等号链前后相等；最后一个数和答案一致；答案是简单的数。
 * 说不清的（纯文字答案、链里有字母）不硬判，只要求答案本身是简单的数或文字。
 */
export const checkSimilar = (s: SimilarProblem): string | null => {
  if (s.lines.length < 1) {
    return "没有解法";
  }
  // 只问一问：判答只认一个答案，几问的题她怎么答都对不上
  if (
    (s.problem.text.match(/[（(]\s*[1-9]\s*[)）]/g) ?? []).length >= 2 ||
    /[｜|]/.test(s.answer)
  ) {
    return "问了不止一问，只留一问";
  }
  let last: number | null = null;
  // 新题、答案、各行里单独出现的字母是未知数（「点 P(m, 2)」的 m），不当单位删
  const unknown = unknownLetters(
    [s.problem.text, s.answer, ...s.lines].join("\n"),
  );
  for (const line of s.lines) {
    for (const c of chainsIn(line, unknown)) {
      // 只比相邻的两段：中间隔着带未知数的（「½×5×12 = ½×13×CD」里的 ½×13×CD 算不出数）就重新开始，
      // 不能拿 30 去和后面的 60/13 比（12-18 预览上真模型出的对题全被这样判成算错）
      let prev: number | null = null;
      for (const v of c.values) {
        if (v === null) {
          prev = null;
          continue;
        }
        if (
          prev !== null &&
          Math.abs(prev - v) > Math.max(1e-6, Math.abs(v) * 0.01)
        ) {
          return `算错了：${line}`;
        }
        prev = v;
        last = v;
      }
    }
  }
  const av = answerValue(s.answer, unknown);
  if (av !== null) {
    if (!simple(av)) {
      return "答案不是简单的数";
    }
    if (
      last !== null &&
      Math.abs(last - av) > Math.max(1e-6, Math.abs(av) * 0.01)
    ) {
      return "答案和解法最后一步对不上";
    }
  }
  return null;
};

export const makeSimilar = async (
  doc: LessonDoc,
  o: { ep: ModelEndpoint; deadline: number; fetchImpl?: Fetch },
): Promise<SimilarProblem & { model: string; tries: number }> => {
  const msgs = similarPrompt(doc);
  let why = "";
  for (let tries = 1; tries <= 2; tries++) {
    const r = await callModels(
      o.ep,
      MODELS.ask(),
      tries === 1
        ? msgs
        : [
            ...msgs,
            {
              role: "user",
              content: `上一道没通过验算（${why}），换一组数重出，格式不变。`,
            },
          ],
      {
        deadline: o.deadline,
        timeoutMs: 40_000,
        maxTokens: 900,
        temperature: 0.7,
        fetchImpl: o.fetchImpl,
      },
    );
    const s = parseSimilar(r.content, doc.problem.subject);
    if (!s) {
      why = "格式不对";
      continue;
    }
    const bad = checkSimilar(s);
    if (!bad) {
      return { ...s, model: r.model, tries };
    }
    why = bad;
  }
  throw new Error(`同类题没出好：${why}`);
};
