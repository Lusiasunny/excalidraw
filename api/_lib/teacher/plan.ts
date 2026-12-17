/**
 * 识题和备课：照片 → 题目；题目 → 图程序 + 讲解脚本（已验算）。
 *
 * 备课的顺序（技术方案 1.1 节，按 12-14 实测改）：
 * 1. 图和解题同时开始。物理化学的图按规则选模板：斜面、光具座、实验装置直接由规则写出图程序，
 *    杠杆、电路让快模型填参数；数学图要用解出来的答案，等解题完成后再画。
 * 2. 解题：两个模型同时跑（免费的思考模型和收费的 glm-4.6v），以 glm-4.6v 为准（实测 10/10）；
 *    它失败了、或开始 50 秒还没好，才用免费模型通过验算的那份。流式读，模型卡住（同一段连着重复）就停。
 *    只缺几问的答案就追问那几问；算错、配平错就把错误发回去重写一次；两份都不能讲就报错，不拿乱的去讲。
 * 3. 图程序过内核检查，不过就把错误和改法发回去改一次；还不过就退回到用照片。
 * 4. 标注由程序按脚本定。v2：读题的条件标注对上图上的名字；「老师问你」由解题模型写好（答案过验算），
 *    没写够时程序挖空兜底，不再另调模型出选择题。
 */

import { buildFigure, measure } from "../../../board-core/figure/index.js";
import {
  addCircles,
  figureConflicts,
  pruneLengths,
  prunePoints,
  pruneSegments,
  repairAngles,
} from "../../../board-core/lesson/figcheck.js";
import { planFigure } from "../../../board-core/lesson/figrules.js";
import { parseModelJson } from "../../../board-core/lesson/json.js";
import { finishScript } from "../../../board-core/lesson/lesson2.js";
import {
  attachMarks,
  attachReadMarks,
} from "../../../board-core/lesson/marks.js";
import {
  countParts,
  parseScript,
  REPEAT_LIMIT,
  repeatCount,
  stripThink,
} from "../../../board-core/lesson/script.js";
import { makeTryIt } from "../../../board-core/lesson/tryit.js";
import {
  fixRequest,
  missingRequest,
  numericValue,
  verifyScript,
} from "../../../board-core/lesson/verify.js";
import { nearlyEqual } from "../../../board-core/figure/expr.js";

import { callModels, hedged, MODELS, ModelError, rotate } from "./models.js";
import {
  DEFAULT_MARK_NAMES,
  figureFixPrompt,
  mathFigurePrompt,
  RECOGNIZE_PROMPT,
  solvePrompt,
  templateFigurePrompt,
} from "./prompts.js";

import type { BuiltFigure } from "../../../board-core/figure/types.js";
import type { PhotoBox } from "../../../board-core/lesson/doc.js";
import type { FigurePlan } from "../../../board-core/lesson/figrules.js";
import type {
  LessonFigure,
  LessonPlan,
  PlanEvent,
} from "../../../board-core/lesson/doc.js";
import type { Script } from "../../../board-core/lesson/script.js";
import type { Issue } from "../../../board-core/lesson/verify.js";
import type { Fetch, ModelEndpoint, ModelSpec, Msg } from "./models.js";
import type { Recognized } from "./prompts.js";

export type {
  LessonFigure,
  LessonPlan,
  PlanEvent,
  Recognized,
} from "../../../board-core/lesson/doc.js";

interface Ctx {
  ep: ModelEndpoint;
  deadline: number;
  fetchImpl?: Fetch;
  emit?: (e: PlanEvent) => void;
  /** 识题第二份请求的等待时间（测试用；默认 RECOGNIZE_HEDGE_MS） */
  hedgeMs?: number;
  /** 「换个老师」：识题先用备用模型；解题有一个通过验算就用，不再等「为准」的那个 */
  alt?: boolean;
}

const labelsOf = (r: Recognized) =>
  (r.figure?.labels ?? []).map((l) => l.text).filter(Boolean);

// ─────────────────────────── 识题 ───────────────────────────

const SUBJECTS = ["数学", "物理", "化学"];

/**
 * 识题偶尔要等很久：12-15 预览测试 10 次里 glm-4.6v 有 3 次用了 15、20、35 秒，其余 4–5 秒，
 * 慢的夹在快的中间（单个请求排队慢，不是一段时间都慢）。所以 8 秒还没读出来，就把同样的请求
 * 再发一份，谁先读出题目用谁、另一份取消（只有慢的那几次多花一次识题的钱）。
 * 第一份读不出题目（实测偶尔在 JSON 里夹解释，P3）就马上发第二份，等于原来的「重读一次」。
 */
const RECOGNIZE_HEDGE_MS = 8_000;

const toRecognized = (v: Partial<Recognized>): Recognized => {
  const subject = (
    SUBJECTS.includes(String(v.subject)) ? v.subject : guessSubject(v.text!)
  ) as Recognized["subject"];
  const fig = v.figure && typeof v.figure === "object" ? v.figure : null;
  return {
    subject,
    // 题号（「2.」「12、」）不要：板上、读题都不念题号；小问的「(1)」留着
    text: v.text!.trim().replace(/^\d{1,2}\s*[.．、]\s*(?=\S)/, ""),
    figure: fig
      ? {
          kind: String(fig.kind ?? ""),
          labels: Array.isArray(fig.labels)
            ? fig.labels
                .map((l) =>
                  typeof l === "string"
                    ? { text: l }
                    : {
                        text: String(l?.text ?? ""),
                        what: l?.what ? String(l.what) : undefined,
                      },
                )
                .filter((l) => l.text)
            : [],
          objects: Array.isArray(fig.objects) ? fig.objects.map(String) : [],
          relations: Array.isArray(fig.relations)
            ? fig.relations.map(String)
            : [],
        }
      : null,
    ...extrasOf(v),
  };
};

/** 照片上的一块 [左, 上, 右, 下]（千分比）；不像就丢掉 */
const boxOf = (b: unknown): PhotoBox | undefined => {
  if (!Array.isArray(b) || b.length !== 4) {
    return undefined;
  }
  const n = b.map(Number);
  if (n.some((x) => !Number.isFinite(x) || x < 0 || x > 1000)) {
    return undefined;
  }
  if (n[2] <= n[0] || n[3] <= n[1]) {
    return undefined;
  }
  return n as PhotoBox;
};

const str = (x: unknown, max: number) =>
  typeof x === "string" || typeof x === "number"
    ? String(x).trim().slice(0, max)
    : "";

/** v2 识题多认的几样（年级、作答、拿不准的字、几道题、看不清、不是数理化），格式不对的项丢掉 */
const extrasOf = (v: Partial<Recognized>): Partial<Recognized> => {
  const out: Partial<Recognized> = {};
  const raw = v as Record<string, unknown>;
  const grade = str(raw.grade, 10);
  if (grade) {
    out.grade = grade;
  }
  if (Array.isArray(raw.work)) {
    const work = raw.work
      .map((w) =>
        typeof w === "string"
          ? { text: w.trim().slice(0, 200) }
          : {
              text: str((w as { text?: unknown })?.text, 200),
              box: boxOf((w as { box?: unknown })?.box),
            },
      )
      .filter((w) => w.text)
      .slice(0, 20);
    if (work.length) {
      out.work = work;
    }
  }
  if (Array.isArray(raw.unsure)) {
    const unsure = raw.unsure
      .map((u) => {
        const o = (u ?? {}) as Record<string, unknown>;
        return {
          text: str(o.text, 20),
          cands: Array.isArray(o.cands)
            ? o.cands
                .map((c) => str(c, 20))
                .filter(Boolean)
                .slice(0, 3)
            : [],
          why: str(o.why, 60) || undefined,
        };
      })
      .filter((u) => u.text)
      .slice(0, 6);
    if (unsure.length) {
      out.unsure = unsure;
    }
  }
  if (Array.isArray(raw.problems) && raw.problems.length > 1) {
    const problems = raw.problems
      .map((p, i) => {
        const o = (p ?? {}) as Record<string, unknown>;
        return {
          no: str(o.no, 8) || String(i + 1),
          brief: str(o.brief, 60),
          box: boxOf(o.box),
        };
      })
      .filter((p) => p.brief)
      .slice(0, 8);
    if (problems.length > 1) {
      out.problems = problems;
    }
  }
  if (Array.isArray(raw.unclear)) {
    const unclear = raw.unclear.map((u) => str(u, 60)).filter(Boolean);
    if (unclear.length) {
      out.unclear = unclear.slice(0, 4);
    }
  }
  const other = str(raw.other, 40);
  if (other || raw.subject === "其他") {
    out.other = other || "不是初中数理化的题";
  }
  return out;
};

export const recognize = async (
  imageDataUrl: string,
  ctx: Ctx,
): Promise<{ problem: Recognized; model: string; ms: number }> => {
  const messages: Msg[] = [
    {
      role: "user",
      content: [
        { type: "image_url", image_url: { url: imageDataUrl } },
        { type: "text", text: RECOGNIZE_PROMPT },
      ],
    },
  ];
  const t0 = Date.now();
  const once = async (signal: AbortSignal) => {
    const r = await callModels(
      ctx.ep,
      rotate(MODELS.recognize(), ctx.alt),
      messages,
      {
        deadline: ctx.deadline,
        timeoutMs: 45_000,
        maxTokens: 4096,
        temperature: 0.1,
        fetchImpl: ctx.fetchImpl,
        signal,
      },
    );
    const j = parseModelJson<Partial<Recognized>>(r.content);
    if (!(j.ok && typeof j.value.text === "string" && j.value.text.trim())) {
      throw new ModelError(`没读出题目（${j.ok ? "没有题干" : j.why}）`, 422);
    }
    return { problem: toRecognized(j.value), model: r.model };
  };
  const r = await hedged(
    once,
    ctx.hedgeMs ?? RECOGNIZE_HEDGE_MS,
    (e) => e instanceof ModelError && e.status === 422,
  );
  return { ...r, ms: Date.now() - t0 };
};

const guessSubject = (t: string) =>
  /化学|方程式|溶液|氧气|二氧化碳|实验室制/.test(t)
    ? "化学"
    : /电阻|电压|电流|杠杆|透镜|斜面|压强|浮力|速度|功率|N\b/.test(t)
    ? "物理"
    : "数学";

// ─────────────────────────── 图 ───────────────────────────

interface FigureOpts {
  /** 改图程序（删掉题目没说的点和线段、补上题目说的圆） */
  prune?: (program: string) => string;
  /** 内核检查之外，和题目、答案对一下；返回发回给模型改的错误 */
  check?: (built: BuiltFigure) => string[];
  /** check 对不上时程序自己改（圆上的点按角挪位置）；改不了返回 null，再发回模型 */
  repair?: (
    program: string,
    built: BuiltFigure,
  ) => { program: string; note: string } | null;
}

const runFigure = async (
  ctx: Ctx,
  first: Msg[],
  hints: string[],
  opts: FigureOpts = {},
): Promise<
  | { program: string; built: BuiltFigure; model: string; note?: string }
  | { error: string[] }
> => {
  let messages = first;
  let errors: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    if (ctx.deadline - Date.now() < 8000) {
      break;
    }
    const r = await callModels(ctx.ep, MODELS.figure(), messages, {
      deadline: ctx.deadline,
      timeoutMs: 30_000,
      maxTokens: 2048,
      temperature: 0.1,
      fetchImpl: ctx.fetchImpl,
    });
    const written = stripThink(r.content).trim();
    const program = opts.prune ? opts.prune(written) : written;
    const built = buildFigure(program, { labels: hints });
    errors = built.errors.length
      ? built.errors
      : !built.prims.length
      ? ["图是空的"]
      : opts.check?.(built) ?? [];
    if (!errors.length) {
      return { program, built, model: r.model };
    }
    const fixed = !built.errors.length && opts.repair?.(program, built);
    if (fixed) {
      const again = buildFigure(fixed.program, { labels: hints });
      if (
        !again.errors.length &&
        again.prims.length &&
        !opts.check?.(again).length
      ) {
        return {
          program: fixed.program,
          built: again,
          model: r.model,
          note: fixed.note,
        };
      }
    }
    messages = [
      ...messages,
      { role: "assistant", content: written },
      { role: "user", content: figureFixPrompt(errors) },
    ];
  }
  return { error: errors };
};

// ─────────────────────────── 解题 ───────────────────────────

interface Candidate {
  spec: ModelSpec;
  model: string;
  script: Script;
  issues: Issue[];
  passed: string[];
  ok: boolean;
  redo: boolean;
  ms: number;
  raw: string;
}

const answerLines = (text: string) => {
  const out: Record<number, string> = {};
  for (const line of stripThink(text).split(/\r?\n/)) {
    const m = /^答案\s*[（(]?\s*(\d+)\s*[)）]?\s*[：:]\s*(.+)$/.exec(
      line.trim(),
    );
    if (m) {
      out[Number(m[1])] ??= m[2].trim();
    }
  }
  return out;
};

/**
 * 边读边看模型是不是卡住了：讲解里同一段连着重复 4 遍、思考里 6 遍就停下（算失败，用另一个模型的）。
 * 免费思考模型把思考写在 content 的 <think> 里，收费模型写在 reasoning_content 里，两种都看。
 */
export const loopGuard = (
  content: string,
  reasoning: string,
): string | null => {
  const open = content.lastIndexOf("<think>") > content.lastIndexOf("</think>");
  const answer = open
    ? content.slice(0, content.lastIndexOf("<think>"))
    : content;
  const thinking = [
    reasoning,
    ...(content.match(/<think>[\s\S]*?(<\/think>|$)/g) ?? []),
  ].join("\n");
  const a = repeatCount(answer);
  if (a >= REPEAT_LIMIT) {
    return `卡住了（同一段连着写了 ${a} 遍）`;
  }
  const t = repeatCount(thinking.replace(/<\/?think>/g, ""));
  return t >= 6 ? `卡住了（思考里同一段写了 ${t} 遍）` : null;
};

const solveWith = async (
  rec: Recognized,
  spec: ModelSpec,
  ctx: Ctx,
  signal: AbortSignal,
  names: string,
): Promise<Candidate> => {
  const t0 = Date.now();
  const messages: Msg[] = [{ role: "user", content: solvePrompt(rec, names) }];
  const r = await callModels(ctx.ep, [spec], messages, {
    deadline: ctx.deadline,
    timeoutMs: 75_000,
    maxTokens: 8192,
    fetchImpl: ctx.fetchImpl,
    signal,
    guard: loopGuard,
  });
  const script = parseScript(r.content);
  let v = verifyScript({ problem: rec.text, script });
  // 只缺几问的答案：追问那几问（实测 30 次里 7 次，每次 1–4 秒）
  if (!v.redo && v.missing.length && ctx.deadline - Date.now() > 15_000) {
    try {
      const more = await callModels(
        ctx.ep,
        [spec],
        [
          ...messages,
          { role: "assistant", content: stripThink(r.content) },
          { role: "user", content: missingRequest(v.missing, v) },
        ],
        {
          deadline: ctx.deadline,
          timeoutMs: 30_000,
          maxTokens: 2048,
          fetchImpl: ctx.fetchImpl,
          signal,
        },
      );
      const add = answerLines(more.content);
      for (const k of v.missing) {
        if (add[k]) {
          script.answers[k] = add[k];
        }
      }
      v = verifyScript({ problem: rec.text, script });
    } catch {
      // 追问失败就带着缺的答案往下走，下面会判成不合格
    }
  }
  for (const [k, a] of Object.entries(v.filled)) {
    script.answers[Number(k)] = a;
  }
  return {
    spec,
    model: r.model,
    script,
    issues: v.issues,
    passed: v.passed,
    ok: !v.redo && !v.missing.length,
    redo: v.redo,
    ms: Date.now() - t0,
    raw: r.content,
  };
};

/** 两份脚本的数值答案有没有矛盾 */
const disagree = (a: Script, b: Script, parts: number) => {
  for (let k = 1; k <= parts; k++) {
    const va = numericValue(String(a.answers[k] ?? "").replace(/^.*=/, ""));
    const vb = numericValue(String(b.answers[k] ?? "").replace(/^.*=/, ""));
    if (va !== null && vb !== null && !nearlyEqual(va, vb)) {
      return true;
    }
  }
  return false;
};

/** 免费模型先通过验算后，最多等 glm-4.6v 到开始后多少毫秒 */
const TRUSTED_WAIT_MS = 50_000;

const solve = async (
  rec: Recognized,
  ctx: Ctx,
  notes: string[],
  names = DEFAULT_MARK_NAMES,
): Promise<Candidate> => {
  const t0 = Date.now();
  const specs = MODELS.solve();
  const ctrl = new AbortController();
  const parts = countParts(rec.text);
  const results: (Candidate | null)[] = specs.map(() => null);
  const errors: string[] = [];
  const settled = specs.map((spec, i) =>
    solveWith(rec, spec, ctx, ctrl.signal, names).then(
      (c) => {
        results[i] = c;
      },
      (e) => {
        errors.push((e as Error).message);
      },
    ),
  );
  // 以收费的 glm-4.6v（列表最后一个）为准：实测 10/10 对；免费模型快，但 12-14 第 3 轮 M1 把
  // 「y<0 时 x 的范围」答反了，验算查不出来。所以等 glm-4.6v；它失败了、或开始 50 秒还没好，才用免费的。
  const trusted = specs.length - 1;
  const failed = new Set<number>();
  settled.forEach((p, i) =>
    p.then(() =>
      (results[i] && !results[i]!.ok) || !results[i] ? failed.add(i) : null,
    ),
  );
  await new Promise<void>((resolve) => {
    let left = settled.length;
    settled.forEach((p) =>
      p.then(() => {
        left--;
        if (left === 0) {
          resolve();
        }
      }),
    );
    const tick = setInterval(() => {
      const anyOk = results.some((c) => c?.ok);
      if (
        results[trusted]?.ok ||
        (failed.has(trusted) && anyOk) ||
        (ctx.alt && anyOk) ||
        (anyOk && Date.now() - t0 > TRUSTED_WAIT_MS) ||
        Date.now() > ctx.deadline - 12_000
      ) {
        clearInterval(tick);
        resolve();
      }
    }, 250);
    void Promise.all(settled).then(() => clearInterval(tick));
  });
  ctrl.abort();
  // 每个模型的结果记进 notes（日志和全流程测试看得到为什么用了谁）
  specs.forEach((spec, i) => {
    const c = results[i];
    notes.push(
      c
        ? `${c.model} ${
            c.ok
              ? "通过验算"
              : `没过（${c.issues.map((x) => x.kind).join("、")}）`
          } ${(c.ms / 1000).toFixed(1)}s`
        : `${spec.model} ${
            errors.find((e) => e.startsWith(spec.model)) ?? "没等到"
          }`,
    );
  });
  const done = results.filter((c): c is Candidate => !!c);
  const ok = done.filter((c) => c.ok).sort((a, b) => a.ms - b.ms);
  const main = results[trusted];
  if (main?.ok) {
    if (ok.length >= 2 && disagree(ok[0].script, ok[1].script, parts)) {
      notes.push(`两个模型的数值答案不一致，用了 ${main.model} 的`);
    }
    return main;
  }
  if (ok.length) {
    return ok[0];
  }
  // 卡住重复、没有步骤的脚本不能拿去讲
  const usable = done.filter(
    (c) =>
      c.script.steps.length >= 2 &&
      !c.issues.some((i) => i.kind === "重复" || i.kind === "没有步骤"),
  );
  const spec = specs[specs.length - 1];
  if (!usable.length) {
    // 没有能改的底稿：让收费模型从头再解一次（时间够的话）
    if (ctx.deadline - Date.now() > 40_000) {
      try {
        const c = await solveWith(
          rec,
          spec,
          ctx,
          new AbortController().signal,
          names,
        );
        notes.push(`重解：${c.model} ${c.ok ? "通过验算" : "没过"}`);
        if (
          c.script.steps.length >= 2 &&
          !c.issues.some((i) => i.kind === "重复")
        ) {
          return c;
        }
      } catch (e) {
        notes.push(`重解失败：${(e as Error).message}`);
      }
    }
    throw new ModelError(
      `解题失败：${errors.join("；") || "两个模型都没写出能讲的步骤"}`,
      502,
    );
  }
  // 都没过：把验算发现的问题发回给收费模型重写一次
  const worst = [...usable].sort(
    (a, b) => a.issues.length - b.issues.length,
  )[0];
  notes.push(`验算没过：${worst.issues.map((i) => i.text).join("；")}`);
  if (worst.redo && ctx.deadline - Date.now() > 35_000) {
    try {
      const v0 = verifyScript({ problem: rec.text, script: worst.script });
      const r = await callModels(
        ctx.ep,
        [spec],
        [
          { role: "user", content: solvePrompt(rec, names) },
          { role: "assistant", content: stripThink(worst.raw) },
          { role: "user", content: fixRequest(v0) },
        ],
        {
          deadline: ctx.deadline,
          timeoutMs: 60_000,
          maxTokens: 8192,
          fetchImpl: ctx.fetchImpl,
          guard: loopGuard,
        },
      );
      const script = parseScript(r.content);
      const v = verifyScript({ problem: rec.text, script });
      for (const [k, a] of Object.entries(v.filled)) {
        script.answers[Number(k)] = a;
      }
      const fixed: Candidate = {
        spec,
        model: r.model,
        script,
        issues: v.issues,
        passed: v.passed,
        ok: !v.redo && !v.missing.length,
        redo: v.redo,
        ms: r.ms,
        raw: r.content,
      };
      if (
        fixed.script.steps.length >= 2 &&
        (fixed.ok || fixed.issues.length < worst.issues.length)
      ) {
        notes.push(fixed.ok ? "重写后通过验算" : "重写后还有问题");
        return fixed;
      }
    } catch (e) {
      notes.push(`重写失败：${(e as Error).message}`);
    }
  }
  return worst;
};

// ─────────────────────────── 备课 ───────────────────────────

/**
 * 解题时告诉模型「标」能用哪些名字：图已经按规则画好（斜面、光具座、装置）就列出图上的名字；
 * 还没画的按图的种类说（12-15 手机测试 C2 图上有「气体流向」，模型不知道，标了「圈 试管」）。
 */
const markNames = (
  rec: Recognized,
  fp: FigurePlan,
  fig: BuiltFigure | null,
) => {
  if (fig) {
    const keys = Object.keys(fig.anchors).filter(
      (k) => !/^\d+cm$/.test(k) && !["电路", "杠杆", "光具座"].includes(k),
    );
    const ticks = Object.keys(fig.anchors).some((k) => /^\d+cm$/.test(k));
    return `图上的这些名字：${keys.join("、")}${
      ticks ? "；光具座上的刻度写成「20cm」" : ""
    }`;
  }
  if (fp.how === "model" && fp.template === "杠杆") {
    return "配图里的点名、两个点名连成的线段（如 OA）、支点、动力臂、阻力臂";
  }
  if (fp.how === "model" && fp.template === "电路") {
    return "配图里的元件名（如 R1、V、A、S）、电流方向";
  }
  if (fp.how === "math") {
    const fn =
      /函数/.test(rec.figure?.kind ?? "") ||
      /函数|抛物线|直线\s*y/.test(rec.text);
    return `${DEFAULT_MARK_NAMES}、△加三个点名（如 △AOB）${
      fn ? "；函数图像在 x 轴下方、上方的部分写「x轴下方」「x轴上方」" : ""
    }`;
  }
  return DEFAULT_MARK_NAMES;
};

export const planLesson = async (
  rec: Recognized,
  ctx: Ctx,
): Promise<LessonPlan> => {
  const t0 = Date.now();
  const timings: Record<string, number> = {};
  const notes: string[] = [];
  const hints = labelsOf(rec);
  const fp = planFigure(rec);
  const emit = ctx.emit ?? (() => {});
  let figure: LessonFigure = {
    program: "",
    how: "none",
    labels: hints,
    errors: [],
    checks: [],
  };
  let built: BuiltFigure | null = null;
  let figModel: string | undefined;

  const photo = (why: string, errors: string[] = []): LessonFigure => ({
    program: "",
    how: "photo",
    labels: hints,
    errors,
    checks: [],
    why,
  });

  emit({ type: "status", text: "老师在解题" });
  // 规则画的图（斜面、光具座、装置）不调模型，先画好，解题时就能告诉模型图上有哪些名字
  const ruleFig =
    fp.how === "rule" ? buildFigure(fp.program, { labels: hints }) : null;
  // 物理化学的图：和解题同时
  const figTask = (async () => {
    if (fp.how === "rule") {
      built = ruleFig;
      figure = ruleFig!.errors.length
        ? photo(`模板「${fp.template}」没画成`, ruleFig!.errors)
        : {
            program: fp.program,
            how: "rule",
            labels: hints,
            errors: [],
            checks: ruleFig!.checks,
          };
      if (figure.how === "photo") {
        built = null;
      }
    } else if (fp.how === "model") {
      try {
        const r = await runFigure(
          ctx,
          [{ role: "user", content: templateFigurePrompt(rec, fp.template) }],
          hints,
        );
        if ("error" in r) {
          figure = photo("图程序两次都没过检查", r.error);
        } else {
          built = r.built;
          figModel = r.model;
          figure = {
            program: r.program,
            how: "model",
            labels: hints,
            errors: [],
            checks: r.built.checks,
          };
        }
      } catch (e) {
        figure = photo(`画图的模型出错：${(e as Error).message}`);
      }
    } else if (fp.how === "photo") {
      figure = photo(fp.why);
    }
    timings.figure = Date.now() - t0;
    if (fp.how !== "math" && fp.how !== "none") {
      emit({ type: "figure", figure });
    }
  })();

  const best = await solve(
    rec,
    ctx,
    notes,
    markNames(rec, fp, ruleFig && !ruleFig.errors.length ? ruleFig : null),
  );
  timings.solve = Date.now() - t0;
  // v2：问的答案过验算、没写够就挖空、没写读就按题干切条件、补每步的词（board-core/lesson/lesson2.ts）
  notes.push(...finishScript(best.script, rec.text));
  await figTask;

  // v2 的「老师问你」由备课写好（不够时上面已经挖空兜底），不再另调模型出选择题；
  // tryIt 留给 v1.0 的旧播放器
  const baseTry = makeTryIt(best.script);

  // 数学图：带着答案写
  if (fp.how === "math") {
    emit({ type: "status", text: "老师在画图" });
    const solved = Object.entries(best.script.answers)
      .map(([k, v]) => `（${k}）${v}`)
      .join("；");
    const said = [
      rec.text,
      ...(rec.figure?.objects ?? []),
      ...(rec.figure?.relations ?? []),
    ].join("\n");
    const answers = Object.values(best.script.answers).map(String);
    // 点：题目、图上的字、讲解里说到的都算（讲解里说到的点要画，例如 M3 的 P）
    const saidAll = [
      said,
      ...hints,
      ...answers,
      ...best.script.steps.flatMap((st) => [
        st.title,
        ...st.beats.flatMap((b) => [b.say, ...b.write]),
      ]),
    ].join("\n");
    try {
      const r = await runFigure(
        ctx,
        [
          {
            role: "user",
            content: mathFigurePrompt(
              rec,
              solved,
              best.script.steps.map((st) => st.title),
            ),
          },
        ],
        hints,
        {
          prune: (p) => {
            const len = pruneLengths(p, rec.text);
            if (len.dropped.length) {
              notes.push(`图里去掉题目没给的长度：${len.dropped.join("、")}`);
            }
            const pts = prunePoints(len.program, saidAll);
            if (pts.dropped.length) {
              notes.push(
                `图里去掉题目和讲解都没说的点：${pts.dropped.join("、")}`,
              );
            }
            const x = pruneSegments(pts.program, said);
            if (x.dropped.length) {
              notes.push(`图里去掉题目没说的线段：${x.dropped.join("、")}`);
            }
            const y = addCircles(x.program, rec.text);
            if (y.added.length) {
              notes.push(`图里补上题目说的圆：${y.added.join("、")}`);
            }
            return y.program;
          },
          check: (b) => figureConflicts(b, rec.text, answers),
          repair: (p, b) => {
            const x = repairAngles(p, b, rec.text);
            return x
              ? {
                  program: x.program,
                  note: `图上按题目的角挪了点：${x.moved.join("、")}`,
                }
              : null;
          },
        },
      );
      if ("error" in r) {
        figure = photo("图程序两次都没过检查", r.error);
      } else {
        built = r.built;
        figModel = r.model;
        if (r.note) {
          notes.push(r.note);
        }
        figure = {
          program: r.program,
          how: "math",
          labels: hints,
          errors: [],
          checks: r.built.checks,
        };
      }
    } catch (e) {
      figure = photo(`画图的模型出错：${(e as Error).message}`);
    }
    timings.figure = Date.now() - t0;
    emit({ type: "figure", figure });
  }

  let issues = best.issues;
  let passed = best.passed;
  // 几何答案和图上量的对一下（例如 CD=4.8）
  const fig = built as BuiltFigure | null;
  if (fig && Object.keys(fig.world).length) {
    const v = verifyScript({
      problem: rec.text,
      script: best.script,
      measure: (a, b) => measure(fig, a, b),
    });
    const extra = v.issues.filter((i) => i.kind === "图不一致");
    if (extra.length) {
      notes.push(...extra.map((i) => i.text));
    }
    issues = [...issues, ...extra];
    passed = [...new Set([...passed, ...v.passed])];
  }
  const lost = attachMarks(best.script, fig);
  if (lost.length) {
    notes.push(
      `模型写的标注有 ${lost.length} 个对不上图上的名字（${[...new Set(lost)]
        .slice(0, 6)
        .join("、")}），改用自动标注`,
    );
  }
  const lostRead = attachReadMarks(best.script, fig);
  if (lostRead.length) {
    notes.push(
      `读题的标注有 ${lostRead.length} 个对不上图上的名字（${[
        ...new Set(lostRead),
      ]
        .slice(0, 6)
        .join("、")}），改用自动标注`,
    );
  }
  const tryIt = baseTry;
  timings.total = Date.now() - t0;
  return {
    figure,
    script: best.script,
    tryIt,
    confidence:
      best.ok && !issues.some((i) => i.kind === "图不一致")
        ? "verified"
        : "unsure",
    passed,
    issues,
    models: { solve: best.model, figure: figModel },
    timings,
    notes,
  };
};
