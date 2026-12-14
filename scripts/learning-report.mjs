#!/usr/bin/env node
/**
 * 讲题的学习报告和夜间复盘（GitHub Actions 里紧跟着夜间日报跑；也可以手动触发）。技术方案第 10 节。
 *
 * 1. 用 actions 那把 MCP 钥匙调 /api/lesson 的 export：当天和前 7 天，每个学生的事件和讲过的题；
 * 2. 程序算出全部事实：讲了哪些题、在哪一步打断、问了什么、「你来试」的对错和用时、
 *    有没有听完、有没有自己作答、有没有点「看答案」、有没有回看，再和前 7 天比；
 * 3. 模型只负责把这些事实写成一段话；写完核对数字，出现数据里没有的数字就改用程序写的那段
 *    （和日报同一个办法）。「学习态度」只写行为，不下结论；
 * 4. save-report 写回去，学生在「我的题」页顶部看到；
 * 5. 复盘：程序找出被打断最多的步骤和反复出现的问题（证据都由程序摘出来），模型对照讲法手册
 *    写修改建议，写到测试白板 teacher-review（board_write）。建议要作者批准、回放测试不变差才会改手册。
 *
 * 不依赖任何包。环境变量：MCP_URL、MCP_KEY（必填）；模型同日报（MODEL_BASE_URL + MODEL_API_KEY，
 * 或 AI_GATEWAY_API_KEY）；TEACHER_REPORT_MODEL（逗号分开的列表）、REPORT_MODEL、TEACHER_REVIEW_MODEL、
 * REVIEW_BOARD、REPORT_NOW、PLAYBOOK_FILE（可选）。
 * 不打印钥匙、学生 id 和问题原文。
 */

import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

import {
  DEFAULT_MODEL,
  beijingDate,
  mcpClient,
  modelEndpoint,
  unknownNumbers,
} from "./nightly-report.mjs";

const WEEK = 7;
const REVIEW_BOARD = "teacher-review";
const MAX_SUGGESTIONS = 3;
/** 学生自己点的暂停（切走标签页自动暂停的 hidden 不算打断） */
const STUDENT_PAUSE = new Set(["button", "key", "ask_bar"]);

// ---------------------------------------------------------------- 讲题接口

/** /api/lesson 的 export 和 save-report（MCP 钥匙鉴权） */
export const lessonApi = ({ url, key, fetchImpl = fetch }) => {
  const post = async (body) => {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    if (res.status === 401) {
      throw new Error("讲题接口不认这把钥匙（401，看 TEACHER_EXPORT_CLIENTS）");
    }
    if (!res.ok) {
      throw new Error(`讲题接口返回 ${res.status}`);
    }
    return res.json();
  };
  return {
    exportDay: (date) => post({ op: "export", date }),
    saveReport: (student, date, report) =>
      post({ op: "save-report", student, date, report }),
  };
};

/** MCP_URL 是 …/api/mcp，讲题接口在同一个站点的 /api/lesson */
export const lessonUrl = (mcpUrl) => new URL("/api/lesson", mcpUrl).href;

/** 2026-12-15 往前 n 天 */
export const dayBefore = (date, n) => {
  const t = Date.parse(`${date}T00:00:00Z`) - n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
};

// ---------------------------------------------------------------- 事实

const median = (xs) => {
  if (!xs.length) {
    return null;
  }
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
};

const sec1 = (ms) => Math.round(ms / 100) / 10;

/** 题目的前 24 个字，公式去掉 $ 和命令，换行压成空格 */
export const shortTitle = (text) => {
  const s = String(text ?? "")
    .replace(/\$+/g, "")
    .replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "$1/$2")
    .replace(/\\(?:sqrt|ce|text|mathrm)\b/g, "")
    .replace(/\\[a-zA-Z]+/g, "")
    .replace(/[{}]/g, "")
    .replace(/^\s*\d+[.．、]\s*/, "")
    .replace(/^如图[，,]\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length <= 24) {
    return s;
  }
  // 在 24 个字以内最后一个标点处断开，不把「AC」截成「A」
  const head = s.slice(0, 25);
  const last = (cs) => Math.max(...[...cs].map((c) => head.lastIndexOf(c)));
  const punct = last(",，;；。");
  const cut = punct >= 10 ? punct : last(" ");
  return `${(cut >= 10 ? s.slice(0, cut) : s.slice(0, 24)).trim()}…`;
};

/**
 * 一道题在一天里的事实。events 是这个学生当天的全部事件（按时间），只取这道题的。
 * step 一律从 1 开始数（给人看的「第几步」）。
 */
export const lessonFacts = (lesson, events) => {
  const mine = events.filter((e) => e?.lesson === lesson.id);
  const titles = (lesson.script?.steps ?? []).map((s) => s.title);
  const stepOf = (e) =>
    typeof e.step === "number" && e.step >= 0 ? e.step + 1 : null;
  const starts = mine.filter((e) => e.kind === "lesson_start");
  const fresh = starts.filter((e) => !e.data?.replay).length;
  const reviewed =
    starts.length - fresh + mine.filter((e) => e.kind === "review").length;
  const ends = mine
    .filter((e) => e.kind === "finish" || e.kind === "leave")
    .map((e) => Number(e.data?.ms) || 0);

  const byStep = new Map();
  const at = (n) => {
    if (!byStep.has(n)) {
      byStep.set(n, {
        step: n,
        title: titles[n - 1] ?? "",
        pauses: 0,
        asks: [],
      });
    }
    return byStep.get(n);
  };
  for (const e of mine) {
    const n = stepOf(e);
    if (n == null) {
      continue;
    }
    if (e.kind === "pause" && STUDENT_PAUSE.has(String(e.data?.via))) {
      at(n).pauses++;
    } else if (e.kind === "ask") {
      at(n).asks.push({
        q: String(e.data?.q ?? "").slice(0, 120),
        chip: !!e.data?.chip,
      });
    }
  }

  // 「你来试」：每次出现一道，后面的作答都算它的，直到下一次出现
  const tries = [];
  for (const e of mine) {
    if (e.kind === "try_show") {
      tries.push({
        step: stepOf(e),
        answers: 0,
        firstOk: null,
        ok: false,
        firstSec: null,
        revealed: false,
      });
    } else if (tries.length && e.kind === "try_answer") {
      const t = tries[tries.length - 1];
      t.answers++;
      if (t.answers === 1) {
        t.firstOk = !!e.data?.ok;
        t.firstSec = sec1(Number(e.data?.ms) || 0);
      }
      t.ok ||= !!e.data?.ok;
    } else if (tries.length && e.kind === "try_reveal") {
      tries[tries.length - 1].revealed = true;
    }
  }

  return {
    id: lesson.id,
    subject: lesson.problem?.subject ?? "",
    title: shortTitle(lesson.problem?.text),
    steps: titles.length,
    started: fresh,
    reviewed,
    finished: mine.some((e) => e.kind === "finish"),
    minutes: ends.length
      ? Math.max(1, Math.round(Math.max(...ends) / 60_000))
      : null,
    interrupts: [...byStep.values()]
      .filter((s) => s.pauses || s.asks.length)
      .map((s) => ({
        step: s.step,
        title: s.title,
        // 点提问会先暂停，所以打断次数取「暂停」和「提问」里多的那个
        times: Math.max(s.pauses, s.asks.length),
        asks: s.asks,
      })),
    tries,
    replays: mine.filter((e) => e.kind === "replay").length,
  };
};

/** 一天里一个学生的全部讲题：事件里出现过的题 */
const dayLessons = (entry) => {
  if (!entry) {
    return [];
  }
  const events = [...(entry.events ?? [])].sort(
    (a, b) => (a?.t ?? 0) - (b?.t ?? 0),
  );
  return (entry.lessons ?? [])
    .filter((l) => l?.id)
    .map((l) => lessonFacts(l, events));
};

/** 一组题的「能力」数字：你来试的正确率、第一次作答用时、每道题的打断次数 */
const ability = (lessons) => {
  const tries = lessons.flatMap((l) => l.tries);
  const answered = tries.filter((t) => t.answers > 0);
  const started = lessons.filter((l) => l.started > 0);
  const interrupts = started.reduce(
    (n, l) => n + l.interrupts.reduce((m, i) => m + i.times, 0),
    0,
  );
  return {
    lessons: started.length,
    tries: tries.length,
    answered: answered.length,
    firstOk: answered.filter((t) => t.firstOk).length,
    medianSec: median(answered.map((t) => t.firstSec)),
    interrupts,
  };
};

/** 和前 7 天比，结论由程序下（模型不算数） */
export const compare = (today, week) => {
  if (!week.lessons) {
    return ["前 7 天没有讲题记录，过几天就能看出变化。"];
  }
  const out = [];
  if (today.medianSec != null && week.medianSec != null) {
    const r = today.medianSec / week.medianSec;
    out.push(
      r <= 0.85
        ? `「你来试」第一次作答比前 7 天快（今天 ${today.medianSec} 秒，前 7 天 ${week.medianSec} 秒）。`
        : r >= 1.15
        ? `「你来试」第一次作答比前 7 天慢（今天 ${today.medianSec} 秒，前 7 天 ${week.medianSec} 秒）。`
        : `「你来试」第一次作答的用时和前 7 天差不多（今天 ${today.medianSec} 秒，前 7 天 ${week.medianSec} 秒）。`,
    );
  }
  if (today.answered && week.answered) {
    const a = today.firstOk / today.answered;
    const b = week.firstOk / week.answered;
    out.push(
      a > b + 0.1
        ? `第一次就答对的比例比前 7 天高（今天 ${today.firstOk}/${today.answered}，前 7 天 ${week.firstOk}/${week.answered}）。`
        : a < b - 0.1
        ? `第一次就答对的比例比前 7 天低（今天 ${today.firstOk}/${today.answered}，前 7 天 ${week.firstOk}/${week.answered}）。`
        : `第一次就答对的比例和前 7 天差不多（今天 ${today.firstOk}/${today.answered}，前 7 天 ${week.firstOk}/${week.answered}）。`,
    );
  }
  if (today.lessons) {
    const a = today.interrupts / today.lessons;
    const b = week.interrupts / week.lessons;
    out.push(
      a < b - 0.5
        ? `每道题打断得比前 7 天少（今天 ${today.lessons} 道题打断 ${today.interrupts} 次，前 7 天 ${week.lessons} 道题打断 ${week.interrupts} 次）。`
        : a > b + 0.5
        ? `每道题打断得比前 7 天多（今天 ${today.lessons} 道题打断 ${today.interrupts} 次，前 7 天 ${week.lessons} 道题打断 ${week.interrupts} 次），说明有更多想问的地方。`
        : `每道题的打断次数和前 7 天差不多（今天 ${today.lessons} 道题打断 ${today.interrupts} 次，前 7 天 ${week.lessons} 道题打断 ${week.interrupts} 次）。`,
    );
  }
  return out;
};

/**
 * 一个学生的报告事实。today 是当天 export 里这个学生那一项，week 是前 7 天的（可能缺）。
 */
export const studentFacts = ({ date, today, week }) => {
  const lessons = dayLessons(today);
  const learned = lessons.filter((l) => l.started > 0);
  const prior = week.flatMap((d) => dayLessons(d));
  const now = ability(lessons);
  const before = ability(prior);
  const tries = lessons.flatMap((l) => l.tries);
  return {
    date,
    lessons: learned.map((l) => ({
      subject: l.subject,
      title: l.title,
      steps: l.steps,
      minutes: l.minutes,
      finished: l.finished,
      interrupts: l.interrupts.map((i) => ({
        step: i.step,
        title: i.title,
        times: i.times,
        questions: i.asks.map((a) => a.q),
      })),
      tries: l.tries.map((t) => ({
        step: t.step,
        answered: t.answers > 0,
        firstOk: t.firstOk,
        attempts: t.answers,
        firstSec: t.firstSec,
        revealed: t.revealed,
      })),
    })),
    today: now,
    week: before,
    change: compare(now, before),
    behavior: {
      finished: learned.filter((l) => l.finished).length,
      started: learned.length,
      triesShown: tries.length,
      triesAnswered: tries.filter((t) => t.answers > 0).length,
      revealed: tries.filter((t) => t.revealed).length,
      replays: lessons.reduce((n, l) => n + l.replays, 0),
      reviewed: lessons.reduce((n, l) => n + l.reviewed, 0),
    },
  };
};

/** 「我的题」页顶部的几个小数字（程序算，不经过模型） */
export const reportChips = (f) => {
  const chips = [{ label: "讲了", value: `${f.today.lessons} 道` }];
  chips.push({ label: "打断", value: `${f.today.interrupts} 次` });
  if (f.today.answered) {
    chips.push({
      label: "你来试一次答对",
      value: `${f.today.firstOk}/${f.today.answered}`,
    });
  }
  if (f.today.medianSec != null) {
    chips.push({ label: "作答用时", value: `${f.today.medianSec} 秒` });
  }
  return chips;
};

/** 同一句问了几次就合成一项：「为什么可以这样？」（2 次） */
export const quoteQuestions = (qs, sep = "、") => {
  const n = new Map();
  for (const q of qs) {
    n.set(q, (n.get(q) ?? 0) + 1);
  }
  return [...n.entries()]
    .map(([q, k]) => `「${q}」${k > 1 ? `（${k} 次）` : ""}`)
    .join(sep);
};

/** 不用模型时的报告：只说数据里有的事，行为只写做了什么 */
export const plainReport = (f) => {
  if (!f.lessons.length) {
    return f.behavior.reviewed
      ? `今天没有讲新题，回看了 ${f.behavior.reviewed} 次以前的题。`
      : "今天没有讲题。";
  }
  const out = [];
  const subjects = {};
  for (const l of f.lessons) {
    subjects[l.subject] = (subjects[l.subject] ?? 0) + 1;
  }
  out.push(
    `今天讲了 ${f.lessons.length} 道题（${Object.entries(subjects)
      .map(([s, n]) => `${s} ${n} 道`)
      .join("、")}）：${f.lessons.map((l) => `「${l.title}」`).join("、")}。`,
  );
  const stops = f.lessons.flatMap((l) =>
    l.interrupts.map((i) => ({ ...i, lesson: l.title })),
  );
  if (stops.length) {
    out.push(
      `${stops
        .map(
          (s) =>
            `在「${s.title || `第 ${s.step} 步`}」这一步打断了 ${s.times} 次${
              s.questions.length ? `，问的是${quoteQuestions(s.questions)}` : ""
            }`,
        )
        .join("；")}。`,
    );
  } else {
    out.push("讲的过程中没有打断。");
  }
  const t = f.today;
  if (t.answered) {
    out.push(
      `「你来试」答了 ${t.answered} 道，第一次就答对 ${t.firstOk} 道，第一次作答用时 ${t.medianSec} 秒。`,
    );
  }
  out.push(...f.change);
  const b = f.behavior;
  const habits = [`${b.started} 道题听完了 ${b.finished} 道`];
  if (b.triesShown) {
    habits.push(
      `「你来试」出了 ${b.triesShown} 次，自己作答 ${b.triesAnswered} 次`,
    );
  }
  habits.push(
    b.revealed ? `点了 ${b.revealed} 次「看答案」` : "没有点「看答案」",
  );
  if (b.replays) {
    habits.push(`重听了 ${b.replays} 次`);
  }
  if (b.reviewed) {
    habits.push(`回看了 ${b.reviewed} 次`);
  }
  out.push(`${habits.join("，")}。`);
  return out.join("\n");
};

// ---------------------------------------------------------------- 模型

/** 模型偶尔还是会写 Markdown：去掉加粗、标题、列表符号和反引号 */
const stripMarkdown = (s) =>
  s
    .replace(/\*\*|__|`/g, "")
    .replace(/^#+\s*/gm, "")
    .replace(/^\s*[-*]\s+/gm, "")
    .trim();

/**
 * 调对话模型，返回文字。model 可以是逗号分开的列表（收费的在前）：429 或 5xx 就换下一个，
 * 最后一个再等 5 秒重试一次（和对话框的 CHAT_MODEL 同一个办法）。
 */
export const chat = async ({
  endpoint,
  model,
  system,
  user,
  maxTokens = 800,
  fetchImpl = fetch,
}) => {
  const models = String(model)
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
  let busy = new Error("没有配置模型");
  for (const [k, m] of models.entries()) {
    const tries = k === models.length - 1 ? 2 : 1;
    for (let attempt = 0; attempt < tries; attempt++) {
      if (attempt) {
        await new Promise((r) => setTimeout(r, 5000));
      }
      const res = await fetchImpl(endpoint.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${endpoint.key}`,
        },
        body: JSON.stringify({
          ...endpoint.extra,
          model: m,
          temperature: 0.2,
          max_tokens: maxTokens,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        }),
        signal: AbortSignal.timeout(90_000),
      });
      if (res.status === 429 || res.status >= 500) {
        busy = new Error(`模型服务返回 ${res.status}`);
        continue;
      }
      if (!res.ok) {
        throw new Error(`模型服务返回 ${res.status}`);
      }
      const body = await res.json();
      const text = String(body?.choices?.[0]?.message?.content ?? "").trim();
      if (!text) {
        throw new Error("模型没有返回文字");
      }
      return { text, model: body.model ?? m };
    }
  }
  throw busy;
};

const REPORT_PROMPT = `你在给一个初中生写今天的学习报告，对他说话用「你」。
只能用 JSON 里的事实，不要推测、不要补充 JSON 里没有的东西。
数字一律用阿拉伯数字，必须和 JSON 里的完全一样；不要自己算百分比、平均数或差值。
lessons 是今天讲的题；interrupts 是在哪一步打断、问了什么；tries 是「你来试」的作答；change 是和前 7 天比的结论（照着它的意思说）；behavior 是行为。
下面这些必须照抄原文写进去，用「」括起来：每道题的 title；每个打断的那一步的 title；学生问的原话（questions）。有「你来试」作答时，写出第一次作答对没对、用了几秒。
学习态度只写做了什么（听完没有、有没有自己作答、点没点「看答案」、有没有重听或回看），不要评价（不要写认真、不认真、懒、棒、优秀这类词）。
写一段中文纯文本，不用 Markdown，不超过 220 字。`;

const loose = (s) => s.normalize("NFKC").replace(/\s+/g, "");

/**
 * 模型的报告漏掉了哪些必须有的事实（《测试方案》5.2 第 16 条）：每道题的标题、打断的那一步、学生问的原话、
 * 「你来试」第一次作答的用时。比较时不管空格和全角半角。
 */
export const missingFacts = (text, f) => {
  const need = [];
  for (const l of f.lessons) {
    need.push(l.title.replace(/…$/, ""));
    for (const i of l.interrupts) {
      need.push(i.title, ...i.questions);
    }
  }
  if (f.today.answered) {
    need.push(String(f.today.medianSec));
  }
  const t = loose(text);
  return [...new Set(need)].filter((s) => s && !t.includes(loose(s)));
};

/** 模型写报告；出现数据里没有的数字、或者写了评价词，就抛出，由调用方改用 plainReport */
export const modelReport = async (facts, opts) => {
  const r = await chat({
    ...opts,
    system: REPORT_PROMPT,
    user: JSON.stringify(facts),
    maxTokens: 600,
  });
  const text = stripMarkdown(r.text);
  const bad = unknownNumbers(text, facts);
  if (bad.length) {
    throw new Error(`出现了数据里没有的数字：${bad.slice(0, 5).join("、")}`);
  }
  if (/不认真|认真|懒|马虎|优秀|很棒|真棒/.test(text)) {
    throw new Error("写了评价词");
  }
  // 漏了的内容不写进提示（GitHub 的运行记录里不出现学生的原话）
  const miss = missingFacts(text, facts);
  if (miss.length) {
    throw new Error(
      `漏了 ${miss.length} 项必须有的内容（题目、打断的步骤、提问原话或用时）`,
    );
  }
  return { text, model: r.model };
};

// ---------------------------------------------------------------- 复盘

/**
 * 当天所有学生、所有题里需要复盘的地方（证据由程序摘）：
 * - 同一道题的同一步打断 2 次及以上（hotspot）；
 * - 同一句快捷提问（「为什么可以这样？」等）当天出现 2 次及以上（repeated）；
 * - 讲之前验算没过（unsure）、图退回照片（photo）的题。
 */
export const reviewEvidence = (exports) => {
  const steps = new Map();
  const chips = new Map();
  const flagged = [];
  const seen = new Set();
  for (const entry of exports) {
    const events = [...(entry.events ?? [])].sort(
      (a, b) => (a?.t ?? 0) - (b?.t ?? 0),
    );
    for (const lesson of entry.lessons ?? []) {
      if (!lesson?.id) {
        continue;
      }
      const f = lessonFacts(lesson, events);
      for (const i of f.interrupts) {
        const k = `${lesson.id}#${i.step}`;
        const s = steps.get(k) ?? {
          lesson: f.title,
          subject: f.subject,
          step: i.step,
          title: i.title,
          beats: (lesson.script?.steps?.[i.step - 1]?.beats ?? []).map((b) => ({
            say: b.say,
            write: b.write,
          })),
          times: 0,
          questions: [],
        };
        s.times += i.times;
        s.questions.push(...i.asks.map((a) => a.q));
        steps.set(k, s);
        for (const a of i.asks) {
          if (a.chip) {
            chips.set(a.q, (chips.get(a.q) ?? 0) + 1);
          }
        }
      }
      if (seen.has(lesson.id)) {
        continue;
      }
      seen.add(lesson.id);
      if (lesson.confidence === "unsure") {
        flagged.push({
          lesson: f.title,
          why: "讲之前验算没通过，老师先提醒了「请对一下答案」",
        });
      }
      if (lesson.figure?.how === "photo") {
        flagged.push({
          lesson: f.title,
          why: "图没画出来，退回了学生的照片（要补图的模板）",
        });
      }
    }
  }
  const hotspots = [...steps.values()]
    .filter((s) => s.times >= 2)
    .sort((a, b) => b.times - a.times)
    .slice(0, 5)
    .map((s, k) => ({ id: `h${k + 1}`, ...s }));
  const repeated = [...chips.entries()]
    .filter(([, n]) => n >= 2)
    .map(([q, n]) => ({ q, times: n }));
  return { hotspots, repeated, flagged };
};

const REVIEW_PROMPT = `你是讲题老师的教研员。白天 AI 老师给初中生讲题，学生在某些步骤打断提问，说明那里讲得不清楚。
用户消息里有：讲法手册（playbook）、被打断最多的步骤（hotspots：哪道题、第几步、这一步老师说了什么写了什么、学生问了什么）、当天反复出现的提问（repeated）。
请对照讲法手册，写出最多 3 条修改建议。每条要具体、可执行，是能直接加进或改进讲法手册的一条规则（例如「用面积法前，先说为什么要用面积法：直角三角形斜边上的高，用两种方法算面积」），不要写空话（例如「讲得更清楚一些」）。
只输出 JSON，不要别的文字：{"suggestions":[{"hotspot":"h1","problem":"这一步哪里没讲清楚（一句话）","change":"对讲法手册的修改（一条规则）"}]}
hotspot 必须是 hotspots 里的 id。`;

/** 模型输出里的 JSON（可能包在 ```json 里，也可能前后有字） */
export const parseSuggestions = (text, hotspots) => {
  const m = String(text).match(/\{[\s\S]*\}/);
  if (!m) {
    throw new Error("模型没有给出 JSON");
  }
  let data;
  try {
    data = JSON.parse(m[0]);
  } catch {
    throw new Error("模型给的 JSON 解析不了");
  }
  const ids = new Set(hotspots.map((h) => h.id));
  const out = (Array.isArray(data?.suggestions) ? data.suggestions : [])
    .filter(
      (s) =>
        ids.has(s?.hotspot) &&
        typeof s.change === "string" &&
        s.change.trim().length >= 8,
    )
    .slice(0, MAX_SUGGESTIONS)
    .map((s) => ({
      hotspot: s.hotspot,
      problem: String(s.problem ?? "")
        .trim()
        .slice(0, 200),
      change: String(s.change).trim().slice(0, 300),
    }));
  if (!out.length) {
    throw new Error("模型没有写出能对上步骤的建议");
  }
  return out;
};

/** 讲法手册的原文：从 playbook.ts 里取出模板字符串 */
export const readPlaybook = async (file) => {
  try {
    const src = await readFile(file, "utf8");
    const m = src.match(/PLAYBOOK\s*=\s*`([\s\S]*?)`;/);
    return m ? m[1].replace(/\\\\/g, "\\") : null;
  } catch {
    return null;
  }
};

const evidenceLine = (h) =>
  `证据：「${h.lesson}」第 ${h.step} 步「${h.title}」，打断 ${h.times} 次${
    h.questions.length ? `，学生问：${quoteQuestions(h.questions)}` : ""
  }`;

/** 写到复盘白板的条目：一天一个标题 + 一个列表，同一天重跑会覆盖 */
export const reviewItems = (date, ev, suggestions, note) => {
  const tag = date.replace(/-/g, "");
  const lines = [];
  if (suggestions) {
    for (const [k, s] of suggestions.entries()) {
      const h = ev.hotspots.find((x) => x.id === s.hotspot);
      lines.push(
        `建议 ${k + 1}：${s.change}\n为什么：${
          s.problem || "（模型没写）"
        }\n${evidenceLine(h)}`,
      );
    }
  } else {
    for (const h of ev.hotspots) {
      lines.push(`待人工看（${note}）\n${evidenceLine(h)}`);
    }
  }
  for (const r of ev.repeated) {
    lines.push(`当天反复出现的提问：「${r.q}」${r.times} 次`);
  }
  for (const f of ev.flagged) {
    lines.push(`「${f.lesson}」：${f.why}`);
  }
  return [
    {
      id: `rv-${tag}`,
      type: "heading",
      level: 2,
      text: `讲题复盘 · ${date}（待批准）`,
    },
    {
      id: `rv-${tag}-list`,
      type: "list",
      items: [
        ...lines.map((l) => l.slice(0, 500)),
        "批准：在 Claude Code 里说「批准某天第几条」，改 api/_lib/teacher/playbook.ts；先跑回放和 10 道题全流程，任何一项变差就不采纳。",
      ].slice(0, 50),
    },
  ];
};

// ---------------------------------------------------------------- 主流程

/** 自动化测试的学生（e2e- 开头）不进报告和复盘；TEACHER_STUDENTS 写正则时只要对得上的（测试时用 ^e2e-） */
export const pickStudents = (env) => {
  if (env.TEACHER_STUDENTS) {
    const re = new RegExp(env.TEACHER_STUDENTS);
    return (id) => re.test(id);
  }
  return (id) => !id.startsWith("e2e-");
};

export const run = async ({ env = process.env, fetchImpl = fetch } = {}) => {
  if (!env.MCP_URL || !env.MCP_KEY) {
    throw new Error("缺少 MCP_URL 或 MCP_KEY");
  }
  const now = env.REPORT_NOW ? new Date(env.REPORT_NOW) : new Date();
  const date = beijingDate(now);
  const lesson = lessonApi({
    url: lessonUrl(env.MCP_URL),
    key: env.MCP_KEY,
    fetchImpl,
  });
  const warnings = [];

  const today = await lesson.exportDay(date);
  const pick = pickStudents(env);
  const students = (today.students ?? []).filter((s) => pick(s.student));
  const weekDays = [];
  if (students.length) {
    for (let k = 1; k <= WEEK; k++) {
      weekDays.push(await lesson.exportDay(dayBefore(date, k)));
    }
  }

  const endpoint = modelEndpoint(env);
  const canModel = !!endpoint.key && !!endpoint.extra;
  if (students.length && !canModel) {
    warnings.push(
      endpoint.key
        ? "MODEL_EXTRA_BODY 不是 JSON 对象，报告和复盘不用模型"
        : `没有配置 ${endpoint.keyName}，报告和复盘不用模型`,
    );
  }
  // 讲题可以用收费模型（12-14 用户同意）：TEACHER_REPORT_MODEL 写列表，收费的在前；没配就用日报的 REPORT_MODEL
  const reportModel =
    env.TEACHER_REPORT_MODEL || env.REPORT_MODEL || DEFAULT_MODEL;

  let byModel = 0;
  for (const s of students) {
    const facts = studentFacts({
      date,
      today: s,
      week: weekDays.map((d) =>
        (d.students ?? []).find((x) => x.student === s.student),
      ),
    });
    let text = plainReport(facts);
    let source = "program";
    if (canModel && facts.lessons.length) {
      try {
        const r = await modelReport(facts, {
          endpoint,
          model: reportModel,
          fetchImpl,
        });
        text = r.text;
        source = r.model;
        byModel++;
      } catch (e) {
        warnings.push(
          `有一份报告改用程序写的：${e instanceof Error ? e.message : e}`,
        );
      }
    }
    await lesson.saveReport(s.student, date, {
      text,
      facts: { ...facts, chips: reportChips(facts), source },
    });
  }

  // 复盘
  const ev = reviewEvidence(students);
  let review = { hotspots: ev.hotspots.length, suggestions: 0, written: false };
  if (ev.hotspots.length || ev.repeated.length || ev.flagged.length) {
    let suggestions = null;
    let note = "没有要模型写建议的步骤";
    if (ev.hotspots.length) {
      note = "模型没用上";
      if (canModel) {
        const playbook = await readPlaybook(
          env.PLAYBOOK_FILE || "api/_lib/teacher/playbook.ts",
        );
        try {
          const r = await chat({
            endpoint,
            model: env.TEACHER_REVIEW_MODEL || reportModel,
            system: REVIEW_PROMPT,
            user: JSON.stringify({
              playbook: playbook ?? "（这次没读到讲法手册）",
              hotspots: ev.hotspots,
              repeated: ev.repeated,
            }),
            maxTokens: 1200,
            fetchImpl,
          });
          suggestions = parseSuggestions(r.text, ev.hotspots);
        } catch (e) {
          note = `模型没写出建议：${e instanceof Error ? e.message : e}`;
          warnings.push(`复盘：${note}`);
        }
      }
    }
    const call = mcpClient({ url: env.MCP_URL, key: env.MCP_KEY, fetchImpl });
    await call("board_write", {
      boardId: env.REVIEW_BOARD || REVIEW_BOARD,
      items: reviewItems(date, ev, suggestions, note),
    });
    review = {
      hotspots: ev.hotspots.length,
      suggestions: suggestions?.length ?? 0,
      written: true,
    };
  }

  return { date, students: students.length, byModel, review, warnings };
};

// 命令行入口：只打数量，不打学生 id 和问题原文
/* eslint-disable no-console */
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  run().then(
    ({ date, students, byModel, review, warnings }) => {
      console.log(
        `${date}：${students} 个学生的学习报告已写回（模型写的 ${byModel} 份）；${
          review.written
            ? `复盘写到了白板：${review.hotspots} 个打断多的步骤，${review.suggestions} 条建议`
            : "今天没有需要复盘的地方"
        }`,
      );
      for (const w of warnings) {
        console.log(
          `${process.env.GITHUB_ACTIONS ? "::warning::" : "注意："}${w}`,
        );
      }
    },
    (e) => {
      console.error(`学习报告没写成：${e instanceof Error ? e.message : e}`);
      process.exitCode = 1;
    },
  );
}
/* eslint-enable no-console */
