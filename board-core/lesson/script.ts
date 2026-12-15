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

export type MarkAct = "圈" | "荧光" | "箭头" | "直角" | "注";
export const MARK_ACTS: MarkAct[] = ["圈", "荧光", "箭头", "直角", "注"];

export interface Mark {
  act: MarkAct;
  /** 锚点名：点 D、线段 AB、∠ACB、器材「酒精灯」 */
  on: string;
  text?: string;
  /** model = 模型写的「标：」；auto = 程序按说到的名字加的 */
  from: "model" | "auto";
}

export interface Beat {
  say: string;
  /** 板书行；$...$ 里是公式（LaTeX，化学方程式是 \ce{...}） */
  write: string[];
  marks: Mark[];
}

export interface Step {
  title: string;
  beats: Beat[];
}

export interface Script {
  /** 第几问 → 答案 */
  answers: Record<number, string>;
  pitfall: string;
  steps: Step[];
  /** 「试：问题｜正确答案｜错误答案｜错误答案」；错误答案可以没有 */
  tries: { q: string; a: string; wrong: string[] }[];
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
    .replace(/^(老师|教师|我)\s*[：:]\s*/, "")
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
  /^(答案\s*(?:[（(]\s*\d+\s*[)）]|\d+)?|易错(?:点)?|第\s*\d+\s*步|说|写|标|试)\s*[：:]\s*(.*)$/;

/**
 * 一个回答里写了几遍时，拆成几份：讲完步骤又出现「答案（1）」，或者第二次出现「第1步」。
 * 取最后一份完整的（至少 2 步、3 句）：实测思考模型常常第一遍写一半就放弃（「等等，重新来过」），
 * 最后一遍才是整理好的；最后一份不完整（写到一半被截断）就往前找。缺的答案从别的几份里补。
 */
export const parseScript = (text: string): Script => {
  const lines: string[] = [];
  for (const raw0 of stripThink(text).split(/\r?\n/)) {
    // 「第2步：标题 说：……」「说：…… 写：……」拆开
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
    if ((isAns1 && sawStep) || (isStep1 && sawStep1)) {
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
      /^(说|写|标|试|易错)\s*[：:]\s*(?:\1\s*[：:]\s*)+/,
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
    } else if (tag.startsWith("第")) {
      step = { title: PLACEHOLDER.test(val) ? "" : val, beats: [] };
      s.steps.push(step);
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
      if (!val) {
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
      beat.write.push(val);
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
export const parseMarks = (val: string): Mark[] => {
  const out: Mark[] = [];
  const chunks = val.split(/[，,；;。]\s*(?=(?:圈|荧光|箭头|直角|注)\s*\S)/);
  for (const c of chunks) {
    const m = /^\s*(圈|荧光|箭头|直角|注)\s*(.*)$/.exec(c);
    if (!m || !m[2].trim()) {
      continue;
    }
    const act = m[1] as MarkAct;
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
  return out.slice(0, 2);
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
