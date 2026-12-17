/**
 * v2 脚本的整理（服务端备课完、浏览器开讲前都能用，纯函数）：
 * - 模型没写「问」：程序挖空兜底，放成一个老师问你（v2 文档 9.2「没写够时程序挖空兜底」）；
 * - 模型没写「读」：按题干的逗号切出条件，老师照着读（不标图）；没写「读问」：问「要求什么」，答案是问句；
 * - 每步的「词」：没写就从标题和板书里取（字母、数）；
 * - 「问」的答案也要过验算：数值答案要在这一步或下一步的板书里算得出来；
 * - 「读」的那段字在题干里的位置（划线用），空格、全角半角不同也找得到。
 */
import { makeTryIt } from "./tryit.js";
import { chainsIn } from "./verify.js";
import { valueOf } from "./judge.js";
import { speakText } from "./speech.js";
import { handText } from "./hand.js";

import type { StepText } from "./identify.js";
import type { Ask, ReadLine, Script, Step } from "./script.js";

const strip = (s: string) => s.replace(/\$/g, "").trim();

/** 没有「问」时：挖空最后一个算出的数，放成老师问你 */
export const ensureAsks = (script: Script): string | null => {
  const has = script.steps.some((st) => st.beats.some((b) => b.ask));
  if (has) {
    return null;
  }
  const t = makeTryIt(script);
  if (!t || t.kind !== "number" || !t.math) {
    return null;
  }
  const st = script.steps[t.step];
  if (!st) {
    return null;
  }
  const beat = st.beats[t.beat];
  // 把挖空的那一行拆成「先写一半」：问在这一拍前面，答对了再写这一行
  const ask: Ask = {
    q: `${t.math.replace(/\s*=\s*\?$/, "")}，等于多少？`,
    a: t.answer,
    alts: [],
    hint: "一步一步代进去算",
  };
  st.beats.splice(t.beat, 0, { say: ask.q, write: [], marks: [], ask });
  if (beat && !beat.say) {
    beat.say = `对，等于 ${t.answer}。`;
  }
  return "模型没写「问」，程序挖空出了一个";
};

const QUESTION =
  /(求|问|试求|请求出|计算|写出|说明|判断|画出|作出|是多少|多少|为什么|填)/;

/** 题干按标点切成条件和问句 */
export const splitProblem = (text: string) => {
  const parts = text
    .replace(/\n/g, "。")
    .split(/(?<=[，,。；;：:])/)
    .map((x) => x.trim())
    .filter((x) => x.replace(/[，,。；;：:]/g, "").length >= 2);
  const conds: string[] = [];
  const asks: string[] = [];
  for (const p of parts) {
    (QUESTION.test(p) || /[（(]\s*\d\s*[)）]/.test(p) ? asks : conds).push(
      p.replace(/[，,。；;：:]$/, ""),
    );
  }
  return { conds, asks };
};

const ASK_WORD =
  /求|什么|怎样|怎么|哪|多少|多大|多长|为什么|写出|画出|是否|吗|判断|说明/;

/**
 * 题目问的每一小问，一句一项：按（1）（2）切开（没有题号就取最后一个问句），
 * 每项从第一个带问词的小句取到问号：
 * 「(1) 移动光屏，在光屏上得到的是怎样的像？」→「在光屏上得到的是怎样的像」，
 * 「(4) 实验结束时，为什么要先把导管移出水面，再熄灭酒精灯？」→「为什么要先把导管移出水面，再熄灭酒精灯」。
 */
export const subQuestions = (problem: string): string[] => {
  const t = problem.replace(/\s+/g, " ").trim();
  const parts = t.split(/[（(]\s*\d+\s*[)）]/);
  const items =
    parts.length > 1
      ? parts.slice(1)
      : [
          t
            .split(/(?<=[。；;])/)
            .filter((x) => ASK_WORD.test(x))
            .pop() ?? "",
        ];
  return items
    .map((x) => {
      const one = x.split(/[？?]/)[0];
      const clauses = one.split(/(?<=[，,。；;：:])/);
      const k = clauses.findIndex((c) => ASK_WORD.test(c));
      return (k >= 0 ? clauses.slice(k) : clauses)
        .join("")
        .replace(/^(则|那么|求证)(?=[^求])/, "")
        .replace(/[，,。；;：:\s]+$/, "")
        .trim();
    })
    .filter(Boolean);
};

/** 「要求什么」的答案只数了有几问，没说问的是什么 */
const VAGUE_ASKS =
  /^[\s(（）)\d]*(?:这|那)?(?:几|两|三|四|[0-9一二三四五])?(?:个)?(?:小)?(?:问题?|问)(?:的答案)?$|^(?:[（(]\d[)）])+|这几问|这些问题|[两三四几]个(?:小)?问题|要回答这|^三问/;

/** 没有「读」时程序补上；没有「读问」时问「要求什么」 */
export const ensureRead = (script: Script, problem: string): string[] => {
  const notes: string[] = [];
  const { conds } = splitProblem(problem);
  if (!script.read.length && conds.length) {
    script.read = conds
      .filter((c) => !/^如图/.test(c) || c.length > 4)
      .slice(0, 6)
      .map((c): ReadLine => ({ text: c, marks: [] }));
    notes.push("模型没写「读」，按题干切出条件");
  }
  const sum = subQuestions(problem).join("；");
  const cut = sum.lastIndexOf("；", 60);
  const want =
    sum.length <= 60 ? sum : cut > 0 ? sum.slice(0, cut) : sum.slice(0, 60);
  if (!script.readAsk) {
    if (want) {
      script.readAsk = {
        q: "这道题要我们求什么？",
        a: want,
        alts: [],
        hint: "看题目最后一句问的是什么",
      };
      notes.push("模型没写「读问」，用题干的问句");
    }
  } else if (want && VAGUE_ASKS.test(script.readAsk.a)) {
    // 模型的答案只说了「（1）（2）两个问题」「这几问」：换成题干的问句，空话的同义写法也去掉
    script.readAsk.a = want;
    script.readAsk.alts = script.readAsk.alts.filter(
      (x) => !VAGUE_ASKS.test(x),
    );
    notes.push("「读问」的答案是空话，换成题干的问句");
  }
  return notes;
};

/** 每步的「词」：没写就从标题和板书取（字母串、数） */
export const ensureWords = (script: Script) => {
  for (const st of script.steps) {
    if (st.words?.length) {
      continue;
    }
    const text = [st.title, ...st.beats.flatMap((b) => b.write)].join(" ");
    const words = new Set<string>();
    for (const m of text.matchAll(/∠?[A-Z][A-Z0-9'′]*|\d+(?:\.\d+)?/g)) {
      words.add(m[0]);
    }
    st.words = [...words].slice(0, 12);
  }
};

/** 这一步和下一步板书里算出来的数 */
const valuesNear = (steps: Step[], si: number) => {
  const vals: number[] = [];
  for (const st of steps.slice(si, si + 2)) {
    for (const b of st.beats) {
      for (const w of b.write) {
        for (const c of chainsIn(w)) {
          for (const v of c.values) {
            if (v !== null) {
              vals.push(v);
            }
          }
        }
        const v = valueOf(strip(w));
        if (v !== null) {
          vals.push(v);
        }
      }
    }
  }
  return vals;
};

/** 「问」的数值答案在板书里对不上的，返回问题（发回模型改，或者去掉这一问） */
export const checkAsks = (script: Script): string[] => {
  const bad: string[] = [];
  script.steps.forEach((st, si) => {
    for (const b of st.beats) {
      if (!b.ask) {
        continue;
      }
      const v = valueOf(b.ask.a);
      if (v === null) {
        continue;
      }
      const near = valuesNear(script.steps, si);
      if (
        near.length &&
        !near.some((x) => Math.abs(x - v) <= 1e-6 * Math.max(1, Math.abs(v)))
      ) {
        bad.push(
          `第${si + 1}步问「${b.ask.q}」的答案是 ${
            b.ask.a
          }，但这一步的板书里算出来的数没有它`,
        );
      }
      // 提示里不能含答案
      if (b.ask.hint && b.ask.hint.includes(b.ask.a) && b.ask.a.length >= 2) {
        b.ask.hint = "";
      }
    }
  });
  return bad;
};

/** 对不上的问去掉（还剩一个都没有时由 ensureAsks 补） */
export const dropBadAsks = (script: Script) => {
  for (const st of script.steps) {
    st.beats = st.beats.filter((b) => {
      if (!b.ask) {
        return true;
      }
      const v = valueOf(b.ask.a);
      if (v === null) {
        return true;
      }
      const si = script.steps.indexOf(st);
      const near = valuesNear(script.steps, si);
      return (
        !near.length ||
        near.some((x) => Math.abs(x - v) <= 1e-6 * Math.max(1, Math.abs(v)))
      );
    });
  }
};

/** 一道题最多 3 个「问」：多了只留前 3 个（读问不算） */
export const capAsks = (script: Script, max = 3) => {
  let n = 0;
  for (const st of script.steps) {
    const kept = [];
    for (const b of st.beats) {
      if (b.ask && ++n > max) {
        continue;
      }
      kept.push(b);
    }
    st.beats = kept;
  }
};

/** 「读」的那段字在题干里的位置；找不到返回 null。比较时忽略空格、全角半角、乘号写法 */
export const locateSpan = (
  problem: string,
  seg: string,
): [number, number] | null => {
  const norm = (c: string) =>
    c
      .replace(/[＝]/g, "=")
      .replace(/[，]/g, ",")
      .replace(/[（]/g, "(")
      .replace(/[）]/g, ")")
      .replace(/[：]/g, ":")
      .replace(/[−–—]/g, "-")
      .replace(/[·⋅]/g, "×")
      .toLowerCase();
  const map: number[] = [];
  let flat = "";
  [...problem].forEach((c, i) => {
    if (/\s/.test(c)) {
      return;
    }
    flat += norm(c);
    for (let k = 0; k < norm(c).length; k++) {
      map.push(i);
    }
  });
  const key = [...seg]
    .filter((c) => !/\s/.test(c))
    .map(norm)
    .join("")
    .replace(/[,。.;；]$/, "");
  if (!key) {
    return null;
  }
  let at = flat.indexOf(key);
  let len = key.length;
  if (at < 0) {
    // 退一步：去掉开头的「已知」「在」「如图」再找
    const k2 = key.replace(/^(已知|在|如图,?|其中|且)/, "");
    at = k2.length >= 2 ? flat.indexOf(k2) : -1;
    len = k2.length;
  }
  if (at < 0) {
    return null;
  }
  const start = map[at];
  const end = (map[at + len - 1] ?? map[map.length - 1]) + 1;
  return [start, end];
};

/** 读题时老师说的话：模型写了就用，没写就把那段字变成口语 */
export const readSay = (r: ReadLine & { say?: string }) =>
  r.say || speakText(r.text);

/** v2 整理的总入口（服务端备课完调用一次） */
/** 脚本里所有会上板、上卡片的字改成手写写法（模型漏写的 LaTeX、v1.0 旧题）；返回改了几处 */
export const handScript = (script: Script): number => {
  let n = 0;
  const h = (x: string) => {
    const y = handText(x);
    if (y !== x) {
      n++;
    }
    return y;
  };
  const ask = (a: Ask) => {
    a.q = h(a.q);
    a.a = h(a.a);
    a.alts = a.alts.map(h);
    a.hint = h(a.hint);
    if (a.smaller) {
      a.smaller = h(a.smaller);
    }
  };
  for (const k of Object.keys(script.answers)) {
    script.answers[Number(k)] = h(String(script.answers[Number(k)]));
  }
  for (const st of script.steps) {
    st.title = h(st.title);
    for (const b of st.beats) {
      b.say = h(b.say);
      b.write = b.write.map(h);
      if (b.ask) {
        ask(b.ask);
      }
      if (b.key) {
        b.key.t = h(b.key.t);
        b.key.d = h(b.key.d);
      }
    }
  }
  for (const r of script.read ?? []) {
    r.text = h(r.text);
  }
  if (script.readAsk) {
    ask(script.readAsk);
  }
  for (const p of script.pitfalls ?? []) {
    p.wrong = h(p.wrong);
    p.rule = h(p.rule);
  }
  script.pitfall = h(script.pitfall);
  return n;
};

export const finishScript = (script: Script, problem: string): string[] => {
  const notes: string[] = [];
  const latex = handScript(script);
  if (latex) {
    notes.push(`模型写了 ${latex} 处 LaTeX，改成手写写法`);
  }
  const bad = checkAsks(script);
  if (bad.length) {
    notes.push(...bad.map((b) => `去掉对不上的问：${b}`));
    dropBadAsks(script);
  }
  capAsks(script);
  const a = ensureAsks(script);
  if (a) {
    notes.push(a);
  }
  notes.push(...ensureRead(script, problem));
  ensureWords(script);
  return notes;
};

/**
 * 认步骤用的每一步的字（identify.ts 的 StepText）：第 0 步是读题（题干的条件 + 读题的条件，
 * 不含小问：照着小问的字问，是在问怎么解那一问），之后每一步是标题、词、板书和说的话。
 * v1.0 的旧脚本没有 read、words 也能用。
 */
export const stepTextsOf = (script: Script, problem: string): StepText[] => {
  const isAsk = (t: string) => QUESTION.test(t) || /[（(]\s*\d\s*[)）]/.test(t);
  const { conds } = splitProblem(problem);
  return [
    {
      step: 0,
      title: "读题",
      words: (script.read ?? []).map((r) => r.text).filter((t) => !isAsk(t)),
      lines: conds.length ? conds : [problem],
    },
    ...script.steps.map((st, i) => ({
      step: i + 1,
      title: st.title,
      words: st.words ?? [],
      lines: st.beats.flatMap((b) => [...b.write, b.say]).filter(Boolean),
    })),
  ];
};

/** 板上、卡片上用鸿雷写的字：题目、读题、每一步、问、关键、易错、答案、作答（切字体小包用） */
export const lessonTexts = (
  script: Script,
  problem: string,
  work: string[] = [],
): string[] => [
  "读题",
  "你的作答",
  problem,
  handText(problem),
  ...work,
  ...Object.values(script.answers).map(String),
  ...(script.read ?? []).map((r) => r.text),
  ...(script.readAsk
    ? [script.readAsk.q, script.readAsk.a, script.readAsk.hint]
    : []),
  ...script.steps.flatMap((st) => [
    st.title,
    ...st.beats.flatMap((b) => [
      ...b.write,
      ...(b.ask ? [b.ask.q, b.ask.a, ...b.ask.alts, b.ask.hint] : []),
      ...(b.key ? [b.key.t, b.key.d] : []),
    ]),
  ]),
  ...(script.pitfalls ?? []).flatMap((p) => [p.name, p.wrong, p.rule]),
  script.pitfall,
];
