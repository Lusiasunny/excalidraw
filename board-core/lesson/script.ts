/**
 * 讲解脚本的行格式（技术方案附录 B）和它的解析。
 *
 * 模型一行写一个标签：答案（n）、易错、第n步、说、写、标、试。之所以不用 JSON：
 * 实测免费视觉模型写嵌套 JSON，10 道里 6 道结构坏了；行格式坏了也只坏一行。
 *
 * 解析器要兜住的毛病（都是实测见过的，30 次里的次数在括号里）：
 * 写了两遍只取第一遍（6）；「标：标：」重复标签；照抄格式说明里的占位文字；
 * 标题行里夹着「说：」；「说」带「老师：」前缀或一句太长；超过 6 步（3）；只有答案没有步骤；
 * 某一问没写答案（7）。
 */

import { looksLikeQuestion } from "./question.js";

export type MarkAct = "圈" | "荧光" | "箭头" | "直角" | "注" | "描" | "长";
export const MARK_ACTS: MarkAct[] = [
  "圈",
  "荧光",
  "箭头",
  "直角",
  "注",
  "描",
  "长",
];

export interface Mark {
  act: MarkAct;
  /** 锚点名：点 D、线段 AB、∠ACB、器材「酒精灯」 */
  on: string;
  text?: string;
  /** model = 模型写的「标：」；auto = 程序按说到的名字加的 */
  from: "model" | "auto";
}

/** v2「问：问题 ｜ 答案 ｜ 同义词 ｜ 提示 ｜ 更小的一问」：老师停下来问学生 */
export interface Ask {
  q: string;
  a: string;
  /** 也算对的写法（同义词、等值的另一种写法） */
  alts: string[];
  /** 第一次答错时的提示：只指方向，不含答案 */
  hint: string;
  /** 第二次答错时拆成的更小的一问（可以没有） */
  smaller?: string;
}

/** v2「键：名字 ｜ 一句话」：关键卡（方法、知识点） */
export interface KeyCard {
  t: string;
  d: string;
}

/** v2「读：题干的一段 ｜ 图上标什么」 */
export interface ReadLine {
  text: string;
  marks: Mark[];
  /** 老师用自己的话说这个条件（没写就把这段字读出来） */
  say?: string;
}

/** v2「错候选：错的名字 ｜ 错的答案 ｜ 正确的规则」：学生答成这个，就知道错在哪 */
export interface Pitfall {
  name: string;
  wrong: string;
  rule: string;
}

export interface Beat {
  say: string;
  /** 板书行：v2 是手写的写法（½、√( )、x²）；v1 的老脚本里 $...$ 是 LaTeX */
  write: string[];
  marks: Mark[];
  /** v2：这一拍是老师问你（停下来等回答） */
  ask?: Ask;
  /** v2：这一拍出一张关键卡 */
  key?: KeyCard;
}

export interface Step {
  title: string;
  beats: Beat[];
  /** v2「词：」：认步骤用的关键词 */
  words?: string[];
}

export interface Script {
  /** 第几问 → 答案 */
  answers: Record<number, string>;
  pitfall: string;
  steps: Step[];
  /** 「试：问题｜正确答案｜错误答案｜错误答案」；错误答案可以没有 */
  tries: { q: string; a: string; wrong: string[] }[];
  /** v2：读题的条件（老脚本是空的） */
  read: ReadLine[];
  /** v2：读完题问「要求什么」 */
  readAsk: Ask | null;
  /** v2：错候选 */
  pitfalls: Pitfall[];
  /** 看不懂的行 */
  junk: string[];
  /** 写了第二遍（只取了第一遍） */
  redraft: boolean;
  /** 同一段最多连续重复了几遍（模型卡住时很大，实测 12-14 P3 一行连着写了 100 遍） */
  repeated: number;
}

/**
 * 模型卡住、原地打转的程度：连续重复的同一段（1～4 行为一段）最多重复了几遍。
 * 整份脚本写两三遍（免费模型常见，解析器取最后一份）不算：那是几十行一段，不是原地打转。
 */
export const repeatCount = (text: string) => {
  const lines = stripThink(text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 2);
  let max = lines.length ? 1 : 0;
  for (let p = 1; p <= 4; p++) {
    let run = 0;
    for (let i = p; i < lines.length; i++) {
      run = lines[i] === lines[i - p] ? run + 1 : 0;
      max = Math.max(max, Math.floor(run / p) + 1);
    }
  }
  return max;
};

/** 模型卡住了：同一段连续重复 4 遍以上 */
export const REPEAT_LIMIT = 4;

/** 格式说明里的占位文字：照抄了就丢掉 */
const PLACEHOLDER =
  /^(第\s*\d+\s*问的最终答案|这一步的小标题|一句话|老师说的一句话.*|黑板上的一行.*|……|\.\.\.|下一句……|动作 名字.*)$/;

/**
 * 「写」里照抄提示词、给自己写的批注（12-17 录的真实输出）：
 * 「（板书）澄清石灰水变浑浊」「AB = 6（板书）」「答对以后老师写出的那一行：CaCO₃ + …」「（确认后写）」「（无额外书写，因已板书）」
 */
const STAGE = /图中|标出|标上|画出|画上|画|示意|板书|符号/;

/** 整行被一对全角括号包住（「（（……））」「（在 Rt△ABC 中……= 6）」）：去掉外面的括号 */
const unwrapLine = (t: string) => {
  let x = t;
  for (let k = 0; k < 2 && x.startsWith("（") && x.endsWith("）"); k++) {
    const inner = x.slice(1, -1);
    // 里面的括号要配得上，才说明外面这一对包的是整行
    let depth = 0;
    let ok = true;
    for (const ch of inner) {
      depth += ch === "（" ? 1 : ch === "）" ? -1 : 0;
      if (depth < 0) {
        ok = false;
        break;
      }
    }
    if (!ok || depth !== 0 || !/[=＝]/.test(inner)) {
      break;
    }
    x = inner.trim();
  }
  return x;
};

export const cleanWrite = (v: string) => {
  let t = v
    .trim()
    // 「答对以后老师写出的那一行：」「答对后写“…”」（12-18 预览 P2）
    .replace(
      /^答对了?(?:以|之)?后(?:老师)?再?写(?:出|上)?(?:的那一行)?\s*[：:]?\s*/,
      "",
    )
    .replace(/^[“「"]([^“”「」"]*)[”」"]?$/, "$1")
    .replace(/^[（(]\s*板书\s*[）)]\s*/, "")
    .replace(/\s*[（(]\s*板书[^（()）]*[）)]\s*$/, "")
    .trim();
  if (
    /^[（(][^（()）]*(?:确认后写|无额外书写|已板书|不写|略)[^（()）]*[）)]$/.test(
      t,
    )
  ) {
    return "";
  }
  // 开头、结尾给自己的动作说明：「（在图中标∠ACB 为直角符号）∠ACB = 90°」「长颈漏斗下端液面以下（画液面示意）」
  const lead = /^[（(]([^（()）]*)[）)]\s*(?=\S)/.exec(t);
  if (lead && STAGE.test(lead[1]) && !/[=＝]/.test(lead[1])) {
    t = t.slice(lead[0].length);
  }
  const tail = /\s*[（(]([^（()）]*)[）)]$/.exec(t);
  if (tail && tail.index > 0 && STAGE.test(tail[1]) && !/[=＝]/.test(tail[1])) {
    t = t.slice(0, tail.index);
  }
  return unwrapLine(t.trim());
};

const SAY_MAX = 60;

/** 一句话太长时按标点切开（不在数字、字母中间切） */
export const splitSay = (s: string, max = SAY_MAX): string[] => {
  const t = s.trim();
  if (t.length <= max) {
    return t ? [t] : [];
  }
  const parts = t.split(/(?<=[。！？；])/);
  const out: string[] = [];
  for (const p of parts) {
    if (p.length <= max) {
      out.push(p);
      continue;
    }
    // 还太长就按逗号切
    let cur = "";
    for (const q of p.split(/(?<=[，,、：])/)) {
      if ((cur + q).length > max && cur) {
        out.push(cur);
        cur = q;
      } else {
        cur += q;
      }
    }
    if (cur) {
      out.push(cur);
    }
  }
  // 太短的碎片并到前一句（并了不超长才并）
  const merged: string[] = [];
  for (const p of out.map((x) => x.trim()).filter(Boolean)) {
    const prev = merged[merged.length - 1];
    if (
      prev !== undefined &&
      (p.length < 6 || prev.length + p.length <= max / 2) &&
      prev.length + p.length <= max
    ) {
      merged[merged.length - 1] += p;
    } else {
      merged.push(p);
    }
  }
  // 还有超长的（整句没有标点）：在不拆字母、数字、公式的地方硬切
  const final: string[] = [];
  for (let p of merged) {
    while (p.length > max) {
      let cut = max;
      while (
        cut > max / 2 &&
        (/[A-Za-z0-9$\\{}^_.=]/.test(p[cut - 1]) ||
          /[A-Za-z0-9$\\{}^_.=]/.test(p[cut] ?? ""))
      ) {
        cut--;
      }
      final.push(p.slice(0, cut));
      p = p.slice(cut);
    }
    if (p) {
      final.push(p);
    }
  }
  return final;
};

const cleanSay = (s: string) =>
  s
    .replace(/^(老师|教师|我)?\s*(说|讲)?\s*[：:]\s*/, "")
    .replace(/^["“”]+|["“”]+$/g, "")
    .trim();

/** 值两边的引号、重复的标签（「标：“标：圈 D”」）、行尾的「（注：……）」 */
const cleanVal = (raw: string, tag: string) => {
  let v = raw.trim();
  for (let i = 0; i < 2; i++) {
    v = v
      .replace(/^["“”「]+|["“”」]+$/g, "")
      .replace(new RegExp(`^${tag}\\s*[：:]\\s*`), "")
      .replace(/\s*[（(]+\s*注\s*[：:][^（）()]*[)）]+\s*$/, "")
      // 照抄了格式说明里的括号（实测 P4：「物距是多少呀？（整道题只要一行）」）
      .replace(
        /\s*[（(][^（）()]*(只要一行|一问一行|不能漏|不超过\s*\d+\s*字|整道题)[^（）()]*[)）]\s*/g,
        "",
      )
      .trim();
  }
  return v;
};

export const stripThink = (text: string) =>
  String(text ?? "")
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    .replace(/<\|(begin|end)_of_box\|>/g, "")
    .replace(/^```\w*$/gm, "");

const TAG =
  /^(答案\s*(?:[（(]\s*\d+\s*[)）]|\d+)?|易错(?:点)?|错候选|第\s*\d+\s*步|读问|读|词|问|键|说|写|标|试)\s*[：:]\s*(.*)$/;

/**
 * 一个回答里写了几遍时，拆成几份：讲完步骤又出现「答案（1）」，或者第二次出现「第1步」。
 * 取最后一份完整的（至少 2 步、3 句）：实测思考模型常常第一遍写一半就放弃（「等等，重新来过」），
 * 最后一遍才是整理好的；最后一份不完整（写到一半被截断）就往前找。缺的答案从别的几份里补。
 */
export const parseScript = (text: string): Script => {
  const lines: string[] = [];
  for (const raw0 of stripThink(text).split(/\r?\n/)) {
    // 「第2步：标题 说：……」「说：…… 写：……」拆开；v2 用 ｜ 分段的行（读、问、键……）不拆，
    // 里面常有「老师说：……」（12-17 实测 M2 每行读都被拆开，只剩最后一条）
    if (/^\s*[-*•>]?\s*(读问?|问|键|错候选|词|答案)/.test(raw0)) {
      lines.push(raw0);
      continue;
    }
    for (const part of raw0.split(/(?=(?:说|写|标)\s*[：:])/)) {
      lines.push(part);
    }
  }
  const drafts: string[][] = [[]];
  let sawStep = false;
  let sawStep1 = false;
  for (const raw of lines) {
    const t = raw.trim().replace(/^[-*•>]\s*/, "");
    const isAns1 = /^答案\s*(?:[（(]\s*1\s*[)）]|1)?\s*[：:]/.test(t);
    const isStep1 = /^第\s*1\s*步/.test(t);
    // v2：讲完步骤又出现「读：」，是第二遍的开头
    const isRead = /^读问?\s*[：:]/.test(t);
    if ((isAns1 && sawStep) || (isStep1 && sawStep1) || (isRead && sawStep)) {
      drafts.push([]);
      sawStep = false;
      sawStep1 = false;
    }
    sawStep ||= /^(第\s*\d+\s*步|说)\s*[：:]/.test(t);
    sawStep1 ||= isStep1;
    drafts[drafts.length - 1].push(raw);
  }
  const parsed = drafts.map(parseOne);
  const beatsN = (x: Script) =>
    x.steps.reduce((n, st) => n + st.beats.length, 0);
  const complete = parsed.filter((x) => x.steps.length >= 2 && beatsN(x) >= 3);
  const pick =
    complete[complete.length - 1] ??
    [...parsed].sort((a, b) => beatsN(b) - beatsN(a))[0];
  for (const other of [...parsed].reverse()) {
    for (const [k, v] of Object.entries(other.answers)) {
      pick.answers[Number(k)] ??= v;
    }
    pick.pitfall ||= other.pitfall;
    if (!pick.tries.length) {
      pick.tries = other.tries;
    }
    if (!pick.read.length) {
      pick.read = other.read;
    }
    pick.readAsk ??= other.readAsk;
    if (!pick.pitfalls.length) {
      pick.pitfalls = other.pitfalls;
    }
  }
  pick.junk = parsed.flatMap((x) => x.junk);
  pick.redraft = parsed.length > 1;
  pick.repeated = repeatCount(text);
  return pick;
};

const parseOne = (lines: string[]): Script => {
  const s: Script = {
    answers: {},
    pitfall: "",
    steps: [],
    tries: [],
    read: [],
    readAsk: null,
    pitfalls: [],
    junk: [],
    redraft: false,
    repeated: 0,
  };
  let step: Step | null = null;
  let beat: Beat | null = null;
  for (const raw of lines) {
    let line = raw
      .trim()
      .replace(/^[-*•>]\s*/, "")
      .replace(/^\*\*(.+?)\*\*/, "$1");
    // 「标：标：圈 D」
    line = line.replace(
      /^(说|写|标|试|易错|问|读|键|词)\s*[：:]\s*(?:\1\s*[：:]\s*)+/,
      "$1：",
    );
    if (!line) {
      continue;
    }
    const m = TAG.exec(line);
    if (!m) {
      s.junk.push(line);
      continue;
    }
    const tag = m[1].replace(/\s+/g, "");
    const val = cleanVal(m[2], tag);
    if (PLACEHOLDER.test(val) && !tag.startsWith("第")) {
      continue;
    }
    if (tag.startsWith("答案")) {
      const n = Number(/\d+/.exec(tag)?.[0] ?? 1);
      if (val && s.answers[n] === undefined) {
        s.answers[n] = val;
      }
    } else if (tag.startsWith("易错")) {
      s.pitfall ||= val;
    } else if (tag === "错候选") {
      const [name, wrong, rule] = splitBars(val);
      if (name && wrong) {
        s.pitfalls.push({ name, wrong, rule: rule ?? "" });
      }
    } else if (tag === "读") {
      const [text, marks, say] = splitBars(val);
      if (text) {
        s.read.push({
          text,
          marks: marks ? parseMarks(marks, 6) : [],
          say:
            say && !/自己的话|这个条件（/.test(say) ? cleanSay(say) : undefined,
        });
      }
    } else if (tag === "读问") {
      s.readAsk ||= parseAsk(val, { read: true });
    } else if (tag.startsWith("第")) {
      // 模型照抄了格式说明：「第1步：小标题：求斜边AB」
      const title = val.replace(
        /^(?:这一步的)?(?:小标题|标题)\s*[：: ]\s*/,
        "",
      );
      step = { title: PLACEHOLDER.test(title) ? "" : title, beats: [] };
      s.steps.push(step);
      beat = null;
    } else if (tag === "词") {
      if (step) {
        step.words = splitWords(val);
      }
    } else if (tag === "问" || tag === "键") {
      if (!step) {
        step = { title: "", beats: [] };
        s.steps.push(step);
      }
      if (tag === "问") {
        const ask = parseAsk(val);
        if (ask) {
          step.beats.push({ say: ask.q, write: [], marks: [], ask });
        }
      } else {
        const [t, d] = splitBars(val);
        if (t) {
          const key = { t, d: d ?? "" };
          step.beats.push({
            say: d ? `记住：${t}。${d}` : `记住：${t}。`,
            write: [],
            marks: [],
            key,
          });
        }
      }
      // 问、键之后的「写」另起一拍（答对了老师才写）
      beat = null;
    } else if (tag === "说") {
      if (!step) {
        step = { title: "", beats: [] };
        s.steps.push(step);
      }
      for (const piece of splitSay(cleanSay(val))) {
        beat = { say: piece, write: [], marks: [] };
        step.beats.push(beat);
      }
    } else if (tag === "写") {
      const w = cleanWrite(val);
      const prev = step?.beats.flatMap((b) => b.write).pop();
      // 空的、和上一行一模一样的（模型写了两遍）不要
      if (!w || (prev && prev.replace(/\s+/g, "") === w.replace(/\s+/g, ""))) {
        continue;
      }
      if (!beat) {
        if (!step) {
          step = { title: "", beats: [] };
          s.steps.push(step);
        }
        beat = { say: "", write: [], marks: [] };
        step.beats.push(beat);
      }
      beat.write.push(w);
    } else if (tag === "标") {
      const mks = parseMarks(val);
      if (beat && mks.length) {
        beat.marks.push(...mks);
      } else if (!mks.length) {
        s.junk.push(line);
      }
    } else if (tag === "试") {
      const [q, a, ...rest] = val.split(/[｜|]/).map((x) => x?.trim());
      if (q && a && !/正确答案$/.test(a)) {
        const wrong = rest
          .map((x) =>
            x.replace(/^(错误答案|错误选项|错误)\s*\d*\s*[：:]?\s*/, ""),
          )
          .filter((x) => x && !/常见的错误/.test(x) && x !== a);
        s.tries.push({
          q,
          a: a.replace(/^正确答案\s*[：:]?\s*/, ""),
          wrong: [...new Set(wrong)].slice(0, 3),
        });
      }
    }
  }
  // 标题为空的步骤：用第一句话的开头
  s.steps = s.steps.filter((x) => x.beats.length);
  for (const st of s.steps) {
    if (!st.title) {
      st.title = sayTitle(st.beats[0].say);
    }
  }
  s.steps = mergeSteps(s.steps, 6);
  return s;
};

/** 「a ｜ b ｜ c」拆开（全角、半角竖线都认），去掉每段开头照抄的「答案：」「提示：」 */
export const splitBars = (val: string): string[] =>
  val
    .split(/\s*[｜|]\s*/)
    .map((x) =>
      x
        .replace(
          /^(问题|答案|正确答案|同义词|也算对的写法|也算对|提示|再答错时拆成的更小的一问|再答错时拆成|更小的一问|小问|名字|错的答案|错误答案|规则|正确的规则|说明)\s*[：:]\s*/,
          "",
        )
        .trim(),
    );

const splitWords = (val: string) =>
  [
    ...new Set(
      val
        .split(/[,，、；;\s]+/)
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  ].slice(0, 16);

/** 「也算对」的几种写法：只按逗号、顿号、分号分，不按空格（「用 U=IR 计算」是一个，「4 4/5」是一个） */
const splitAlts = (val: string) =>
  [
    ...new Set(
      val
        .split(/[,，、；;]+/)
        .map((x) =>
          x
            .replace(/^\s*(?:或者?|也可以是?)\s*/, "")
            .replace(/\s*(?:也可以|也行|也对|都可以)\s*$/, "")
            .trim(),
        )
        .filter(Boolean),
    ),
  ].slice(0, 16);

/** 模型照抄的格式说明（「（逗号隔开）」） */
const FMT_NOTE =
  /\s*[（(]\s*(?:用?逗号隔开|可以不写|没有就空着|可以没有)\s*[)）]/g;
/** 「问题（答案：2）」：答案写进了问题里 */
const ANS_IN = /\s*[（(]\s*(?:正确)?答案\s*[：:]\s*([^（）()]*?)\s*[)）]/;
/** 「答案（也算对的写法：-0.5）」 */
const ALT_IN = /\s*[（(]\s*也算对(?:的写法)?\s*[：:]\s*([^（）()]*?)\s*[)）]/;
/** 「防止气体逸出（或形成液封）」 */
const OR_IN = /\s*[（(]\s*(?:或者?|也可以是?|或写成?)\s*([^（）()]+?)\s*[)）]/;
/** 「下一步该做什么？（提示：……）」 */
const HINT_IN = /[（(]\s*提示\s*[：:]\s*([^（）()]+?)\s*[)）]/;

const isQuestionText = (x: string) =>
  /[？?]\s*$|等于多少|是多少|是什么|叫什么/.test(
    x.replace(ALT_IN, "").replace(ANS_IN, ""),
  );

/** 问「怎么算」「用什么方法」：答案只是几个数（「0.2 A，10 Ω」）就不对 */
const METHOD_Q = /怎么算|怎么求|怎样算|怎样求|如何|用什么|什么方法|什么公式/;
const ONLY_NUMBERS = /^[\d.\s,，、A-Za-zΩ°%]+$/;

/**
 * 「问：」「读问：」一行 → Ask；第 3 段像一句话（有问号、没有逗号又很长）时当提示。
 * 模型常见的走样（12-17 真实输出）也在这里理顺：答案写进问题里「（答案：2）」、
 * 第 2 段又是一问、「（也算对的写法：…）」「（或…）」写在答案后面、照抄「（逗号隔开）」、
 * 答案只有一个问号、问方法却答了几个数。
 */
export const parseAsk = (
  val: string,
  o: { read?: boolean } = {},
): Ask | null => {
  const f = splitBars(val.replace(FMT_NOTE, ""));
  let q = f[0];
  let a = f[1];
  if (!q || !a) {
    return null;
  }
  let altsRaw = f[2] ?? "";
  let hint = f[3] ?? "";
  let smaller = f[4] || undefined;
  const extra: string[] = [];
  const inQ = ANS_IN.exec(q);
  if (inQ) {
    q = q.replace(inQ[0], "").trim();
    if (inQ[1] && isQuestionText(a)) {
      // 第 2 段是另一问：答案用问题里括号写的，另一问连同它的「也算对」都不要
      a = inQ[1];
      if (altsRaw && !/[？?。]/.test(altsRaw)) {
        altsRaw = "";
      }
    }
  }
  const altIn = ALT_IN.exec(a);
  if (altIn) {
    a = a.replace(altIn[0], "").trim();
    extra.push(...splitAlts(altIn[1]));
  }
  const orIn = OR_IN.exec(a);
  if (orIn) {
    a = a.replace(orIn[0], "").trim();
    extra.push(...splitAlts(orIn[1]));
  }
  a = a.replace(ANS_IN, "").trim();
  if (!a.replace(/[？?。.…\s]/g, "")) {
    return null;
  }
  // 答案本身是一问（12-18 预览 M3：「代入后怎么算？｜-0.5x = -1 时x是多少？」）：她照着答就成了「你问」，
  // 老师一直等。这一问不要；只是句尾多了个问号（「底4，高2？」「把点坐标代入解析式？」）就去掉问号
  // 读问「这道题要我们求什么？」的答案本来就是题目的问句（带「什么」「为什么」），不算
  if (!o.read && looksLikeQuestion(a)) {
    return null;
  }
  // 照抄了「先写一半，再问」（12-18 预览 C2：答案「（留一半）如果没伸」）：答案是半句，这一问不要
  if (/留一半|写一半/.test(a)) {
    return null;
  }
  a = a.replace(/\s*[？?]+\s*$/, "").replace(/[；;，,、\s]+$/, "");
  const sentence = (x: string) =>
    /[？?。]/.test(x) || (x.length > 14 && !/[,，、]/.test(x));
  if (altsRaw && sentence(altsRaw)) {
    smaller = hint || smaller;
    hint = altsRaw;
    altsRaw = "";
  }
  const alts = splitAlts(altsRaw).flatMap((x) => {
    const o = OR_IN.exec(x);
    return o ? [x.replace(o[0], "").trim(), ...splitAlts(o[1])] : [x];
  });
  // 问方法却答了几个数：同义写法里有方法就换过来，没有就不要这一问
  if (METHOD_Q.test(q) && ONLY_NUMBERS.test(a) && /\d/.test(a)) {
    const method = altsRaw.trim();
    if (!method || ONLY_NUMBERS.test(method)) {
      return null;
    }
    a = method;
    alts.length = 0;
  }
  const h = HINT_IN.exec(hint);
  if (h) {
    hint = h[1];
  }
  return {
    q,
    a,
    // 「也算对的写法」里写了错的（「向下倾斜不对」「垂直地面不对」，12-18 预览 P2）：不要
    alts: [...new Set([...alts, ...extra])].filter(
      (x) =>
        x &&
        x !== a &&
        !/不对|错误|是错的|[×✗]/.test(x) &&
        !/^也算对的(?:写法|说法)$/.test(x),
    ),
    hint,
    smaller,
  };
};

/** 开头的称呼和口头语（「同学们，」「好，」「首先，」），当不了标题 */
const FILLER =
  /^\s*(?:老师同学们|各位同学|同学们|同学|大家好|大家|好的|好|那么|首先|然后|接下来|下面|来|嗯|OK|ok)\s*[，,、！!：:]\s*/;

/** 去掉开头的称呼、口头语和不到 3 个字的短句（12-15 界面测试：P4 第 1 步的标题成了「同学们」） */
const dropFiller = (say: string) => {
  let s = say;
  for (let i = 0; i < 3; i++) {
    const m = s.match(FILLER) ?? s.match(/^\s*([^$，。,]{1,2})[，,]\s*/);
    if (!m || !s.slice(m[0].length).trim()) {
      break;
    }
    s = s.slice(m[0].length);
  }
  return s;
};

/** 第一句话的开头当标题：在公式外的逗号句号处断开，最多 14 个字；不把 $...$ 公式截成半截 */
export const sayTitle = (raw: string) => {
  const say = dropFiller(raw);
  let out = "";
  let len = 0;
  for (const part of say.split(/(\$[^$]*\$)/)) {
    if (part.startsWith("$") && part.endsWith("$") && part.length > 1) {
      const w = Math.ceil((part.length - 2) / 2);
      if (len + w > 14) {
        // 第一句就是一个长公式：整个公式当标题
        out ||= part;
        break;
      }
      out += part;
      len += w;
      continue;
    }
    const stop = part.search(/[，。,]/);
    const text = (stop >= 0 ? part.slice(0, stop) : part).replace(/\$/g, "");
    const take = [...text].slice(0, 14 - len).join("");
    out += take;
    len += [...take].length;
    if (stop >= 0 || len >= 14) {
      break;
    }
  }
  return out.trim();
};

/**
 * 「标：」一行 → 标注。一行里可能有几个名字或几个动作（录下的脚本里常见）：「圈 A、B」「箭头 OA，箭头 OB」
 * 「圈 蜡烛 凸透镜」「圈D(1,-4)」「箭头 OA（阻力臂）」「箭头 导管→试管」（只取箭头起点）。每行最多两个。
 */
export const parseMarks = (val: string, max = 2): Mark[] => {
  const out: Mark[] = [];
  const chunks = val.split(
    /[，,；;。]\s*(?=(?:圈|荧光|箭头|直角|注|描|长)\s*\S)/,
  );
  for (const c of chunks) {
    const m = /^\s*(圈|荧光|箭头|直角|注|描|长)\s*(.*)$/.exec(c);
    if (!m || !m[2].trim()) {
      continue;
    }
    const act = m[1] as MarkAct;
    const rest = m[2].trim();
    // v2 读题的写法（和图程序一样）：「长 A C 6」「描 C D」「直角 C」「直角 C A B」（顶点在前）
    if (act === "长") {
      const lm = /^([A-Z][0-9'′]*)\s*([A-Z][0-9'′]*)\s*[=＝]?\s*(.+)$/.exec(
        rest,
      );
      if (lm) {
        out.push({ act, on: lm[1] + lm[2], text: lm[3].trim(), from: "model" });
      }
      continue;
    }
    if (act === "描") {
      const dm = /^([A-Z][0-9'′]*)\s*([A-Z][0-9'′]*)$/.exec(rest);
      out.push({ act, on: dm ? dm[1] + dm[2] : rest, from: "model" });
      continue;
    }
    if (act === "直角") {
      const r3 = /^([A-Z])\s+([A-Z])\s+([A-Z])$/.exec(rest);
      if (r3) {
        out.push({ act, on: `∠${r3[2]}${r3[1]}${r3[3]}`, from: "model" });
        continue;
      }
    }
    if (act === "注") {
      const n = /^(\S+?)(?:[\s，,；;]+(.*))?$/.exec(m[2].trim())!;
      out.push({
        act,
        on: n[1],
        text: n[2]?.trim() || undefined,
        from: "model",
      });
      continue;
    }
    const names = m[2]
      .split(/→|->/)[0]
      .replace(/\[[^\]]*\]|【[^】]*】|[(（][^)）]*[)）]/g, " ")
      .split(/[、，,；;\s]+|和|与|及/)
      .filter(Boolean);
    for (const on of names.slice(0, 2)) {
      out.push({ act, on, from: "model" });
    }
  }
  return out.slice(0, max);
};

/** 一行里的第一个标注（打断提问的回答用） */
export const parseMark = (val: string): Mark | null =>
  parseMarks(val)[0] ?? null;

/** 超过 max 步：把相邻的两步合并（从最短的开始），直到不超过 */
export const mergeSteps = (steps: Step[], max: number): Step[] => {
  const out = steps.map((s) => ({ ...s, beats: [...s.beats] }));
  while (out.length > max) {
    let best = 0;
    let bestLen = Infinity;
    for (let i = 0; i + 1 < out.length; i++) {
      const l = out[i].beats.length + out[i + 1].beats.length;
      if (l < bestLen) {
        bestLen = l;
        best = i;
      }
    }
    out.splice(best, 2, {
      title: out[best].title,
      beats: [...out[best].beats, ...out[best + 1].beats],
      words: [...(out[best].words ?? []), ...(out[best + 1].words ?? [])],
    });
  }
  return out;
};

/** 题目有几问：数「(1)(2)(3)」，没有就是 1 问 */
export const countParts = (problem: string) => {
  const nums = new Set(
    [...String(problem).matchAll(/[（(]\s*(\d)\s*[)）]/g)].map((m) =>
      Number(m[1]),
    ),
  );
  let n = 0;
  while (nums.has(n + 1)) {
    n++;
  }
  return Math.max(1, n);
};

/** 每一问的题干（第 n 问要什么，用来检查答案类型） */
export const partTexts = (problem: string): Record<number, string> => {
  const n = countParts(problem);
  const out: Record<number, string> = {};
  if (n === 1) {
    out[1] = problem;
    return out;
  }
  for (let i = 1; i <= n; i++) {
    const start = problem.search(new RegExp(`[（(]\\s*${i}\\s*[)）]`));
    const next =
      i < n
        ? problem.search(new RegExp(`[（(]\\s*${i + 1}\\s*[)）]`))
        : problem.length;
    out[i] =
      start >= 0 ? problem.slice(start, next > start ? next : undefined) : "";
  }
  return out;
};

/** 脚本的一行文字（存档、回看用） */
export const beatsOf = (s: Script) => s.steps.flatMap((st) => st.beats);
