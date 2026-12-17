/**
 * POST /api/lesson — AI 讲题（/teacher 页面）的后端，按 op 分（技术方案 11.1 节）。
 *
 * | op | 做什么 | 鉴权 |
 * | recognize | 照片 → 题目（照片不存） | 邀请口令 |
 * | plan | 题目 → 图程序 + 讲解脚本（SSE：status / figure / done / error） | 邀请口令 |
 * | ask | 你问 → 第几步 + 回答（说 / 卡 / 标）；记进提问记录 | 邀请口令 |
 * | judge | 老师问你：学生的回答（文字或手写照片）→ 对 / 错 / 哪种错 | 邀请口令 |
 * | asks | 提问记录：列表、加一条（老师问你）、标懂了 / 还没懂 | 邀请口令 |
 * | prefs | 读、写设置 | 邀请口令 |
 * | wipe | 删除这个学生的全部记录 | 邀请口令 |
 * | GET ?op=font | 鸿雷板书小包（woff2）；地址由服务端签名，永久缓存 | 签名 |
 * | events | 记录事件（批量） | 邀请口令 |
 * | list / get | 我的题、某道题（附板书用到的汉字笔画） | 邀请口令 |
 * | report | 我的学习报告 | 邀请口令 |
 * | similar | 同类题：同一个方法、换数，程序验算（算进每天的题数） | 邀请口令 |
 * | delete / quota | 删掉一道题；今天还能讲几道 | 邀请口令 |
 * | export / save-report | 夜间任务读当天的事件和题、写回报告 | MCP 钥匙（只认 TEACHER_EXPORT_CLIENTS 里的客户端） |
 *
 * 邀请口令见 _lib/teacher/invite.ts：密钥没配（503）、口令不对（401）、被吊销（403）都不调模型。
 * 模型用 MODEL_BASE_URL + MODEL_API_KEY（和对话框同一把）；只配了一半就 503，绝不退回别家的凭据。
 * 日志只记 op、耗时、模型名和错误类型，不记题目、照片、问题原文和口令。
 */
import { randomBytes } from "node:crypto";

import { z } from "zod";

import { buildFigure } from "../board-core/figure/index.js";
import { identifyStep, stepFromModel } from "../board-core/lesson/identify.js";
import { handText } from "../board-core/lesson/hand.js";
import { isGiveUp, judgeAnswer } from "../board-core/lesson/judge.js";
import {
  handScript,
  lessonTexts,
  stepTextsOf,
} from "../board-core/lesson/lesson2.js";
import {
  looksOffTopic,
  OFF_TOPIC_SAY,
  parseAnswer,
} from "../board-core/lesson/answer.js";

import { methodOf } from "../board-core/lesson/recap.js";

import { qaAsk } from "../board-core/lesson/qa.js";

import { clientForKey } from "./_lib/auth.js";
import { boardText, glyphsFor } from "./_lib/teacher/glyphs.js";
import {
  BASE_CHARS,
  BOARD_FONT_VERSION,
  checkFontSig,
  fontChars,
  fontUrl,
  MAX_FONT_CHARS,
  redisFontSource,
  subsetBoardFont,
} from "./_lib/teacher/fontpack.js";
import { checkInvite, inviteSecret } from "./_lib/teacher/invite.js";
import {
  callModels,
  MODELS,
  ModelError,
  teacherEndpoint,
} from "./_lib/teacher/models.js";
import { planLesson, recognize } from "./_lib/teacher/plan.js";
import { makeSimilar } from "./_lib/teacher/similar.js";

import {
  ASK_IMAGE_PROMPT,
  askPrompt,
  HANDWRITING_PROMPT,
  judgePrompt,
} from "./_lib/teacher/prompts.js";
import { cnDate, DAY_QUOTA, redisTeacherStore } from "./_lib/teacher/store.js";

import type { Anchor } from "../board-core/figure/types.js";
import type { IdentifyHow } from "../board-core/lesson/identify.js";
import type { Ask } from "../board-core/lesson/script.js";
import type { FontSource } from "./_lib/teacher/fontpack.js";
import type { Fetch } from "./_lib/teacher/models.js";
import type {
  Glyphs,
  LessonDoc,
  PlanEvent,
  Recognized,
} from "../board-core/lesson/doc.js";
import type {
  AskRecord,
  LessonSummary,
  QuotaKind,
  TeacherStore,
} from "./_lib/teacher/store.js";

/** 函数上限 120 秒（vercel.json），留 10 秒收尾 */
const BUDGET_MS = 110_000;
const NO_STORE = { "Cache-Control": "no-store" };
const LESSON_ID = /^[a-z0-9]{12}$/;

export type { LessonDoc } from "../board-core/lesson/doc.js";

// ─────────────────────────── 请求格式 ───────────────────────────

const invite = z.string().min(3).max(100);

const figureSchema = z
  .object({
    kind: z.string().max(20).optional(),
    labels: z
      .array(
        z.object({
          text: z.string().max(40),
          what: z.string().max(200).optional(),
        }),
      )
      .max(40)
      .optional(),
    objects: z.array(z.string().max(200)).max(30).optional(),
    relations: z.array(z.string().max(200)).max(30).optional(),
  })
  .nullable();

const problemSchema = z.object({
  subject: z.enum(["数学", "物理", "化学"]),
  text: z.string().trim().min(4).max(2000),
  figure: figureSchema,
  // v2 识题多认的（确认页可能改过），备课只用年级；作答留着给讲完对步骤
  grade: z.string().max(10).optional(),
  work: z
    .array(
      z.object({
        text: z.string().max(200),
        box: z.array(z.number()).length(4).optional(),
      }),
    )
    .max(20)
    .optional(),
});

const imageUrl = z
  .string()
  .max(4_400_000)
  .regex(/^data:image\/(jpeg|png|webp);base64,/);

const askRecordSchema = z.object({
  kind: z.literal("teacher"),
  lesson: z.string().regex(LESSON_ID),
  step: z.number().int().min(0).max(20),
  q: z.string().max(300),
  a: z.string().max(300),
  said: z.string().max(300).optional(),
  ok: z.boolean().nullable().optional(),
  tries: z.number().int().min(0).max(10).optional(),
  ms: z.number().int().min(0).max(3_600_000).optional(),
  hint: z.boolean().optional(),
});

/** 设置：字段由页面定，这里只限大小（最多 30 项，值是短字、数、开关或短列表） */
const prefsSchema = z
  .record(
    z.string().regex(/^[a-zA-Z]{1,20}$/),
    z.union([
      z.string().max(40),
      z.number(),
      z.boolean(),
      z.array(z.string().max(20)).max(6),
    ]),
  )
  .refine((o) => Object.keys(o).length <= 30);

const eventSchema = z.object({
  /** 客户端时间（毫秒） */
  t: z.number().int().nonnegative(),
  kind: z.string().regex(/^[a-z_]{2,24}$/),
  lesson: z.string().regex(LESSON_ID).optional(),
  step: z.number().int().min(0).max(20).optional(),
  beat: z.number().int().min(0).max(200).optional(),
  data: z
    .record(z.string(), z.union([z.string().max(300), z.number(), z.boolean()]))
    .optional(),
});

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const bodySchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("recognize"),
    invite,
    // Vercel 请求体上限 4.5 MB；页面先把照片缩到长边 1600 像素的 JPEG（约 300 KB）
    image: imageUrl,
    /** 「换个老师」：先用备用模型 */
    alt: z.boolean().optional(),
  }),
  z.object({
    op: z.literal("plan"),
    invite,
    problem: problemSchema,
    alt: z.boolean().optional(),
  }),
  z.object({
    op: z.literal("ask"),
    invite,
    lesson: z.string().regex(LESSON_ID),
    /** 老师讲到第几步（1 起；0 = 读题） */
    step: z.number().int().min(0).max(20),
    question: z.string().trim().min(1).max(300),
    /** 浏览器认出的步（圈了、说了第几步、关键词），认不出不传 */
    guess: z.number().int().min(0).max(20).optional(),
    guessHow: z.enum(["circle", "mention", "words"]).optional(),
    /** 圈住的板书 / 卡片的字 */
    circled: z.string().max(300).optional(),
    /** 讲完了（问哪一步都行，不按「还没讲到」打折） */
    finished: z.boolean().optional(),
    /** 「还没懂」再问：上一次的回答 */
    again: z.string().max(1200).optional(),
    /** 加图问（F7）：一起发的一张图 */
    image: imageUrl.optional(),
  }),
  z.object({
    op: z.literal("judge"),
    invite,
    lesson: z.string().regex(LESSON_ID),
    /** 哪一步的问（0 = 读题时的「要求什么」） */
    step: z.number().int().min(0).max(20),
    q: z.string().max(300),
    input: z.string().trim().max(300).optional(),
    /** 写在板上的回答：那一块导出的图片 */
    image: imageUrl.optional(),
  }),
  z.object({
    op: z.literal("asks"),
    invite,
    add: askRecordSchema.optional(),
    mark: z
      .object({ id: z.string().regex(LESSON_ID), understood: z.boolean() })
      .optional(),
  }),
  z.object({ op: z.literal("prefs"), invite, set: prefsSchema.optional() }),
  z.object({ op: z.literal("wipe"), invite, confirm: z.literal("删除全部") }),
  z.object({
    op: z.literal("events"),
    invite,
    events: z.array(eventSchema).min(1).max(100),
  }),
  z.object({ op: z.literal("list"), invite }),
  z.object({ op: z.literal("get"), invite, id: z.string().regex(LESSON_ID) }),
  z.object({ op: z.literal("report"), invite, date: date.optional() }),
  z.object({
    op: z.literal("similar"),
    invite,
    lesson: z.string().regex(LESSON_ID),
  }),
  z.object({
    op: z.literal("delete"),
    invite,
    id: z.string().regex(LESSON_ID),
  }),
  z.object({ op: z.literal("quota"), invite }),
  z.object({ op: z.literal("export"), date }),
  z.object({
    op: z.literal("save-report"),
    student: z.string().max(32),
    date,
    report: z
      .object({
        text: z.string().max(2000),
        facts: z.record(z.string(), z.unknown()),
      })
      .passthrough(),
  }),
]);

type Body = z.infer<typeof bodySchema>;

// ─────────────────────────── 工具 ───────────────────────────

const fail = (status: number, error: string, message: string) =>
  Response.json({ error, message }, { status, headers: NO_STORE });

const ok = (data: unknown) => Response.json(data, { headers: NO_STORE });

const newId = () => {
  const b = randomBytes(12);
  let s = "";
  for (const x of b) {
    s += "abcdefghijklmnopqrstuvwxyz0123456789"[x % 36];
  }
  return s;
};

/** 模型出错 → 给学生看的话 */
const modelMessage = (e: unknown) => {
  if (e instanceof ModelError) {
    if (e.status === 422) {
      return "没读出题目，换一张清楚、只拍一道题的照片再试";
    }
    if (e.status === 429) {
      return "老师有点忙，过一会儿再试";
    }
    if (e.status === 504) {
      return "老师想得太久了，再试一次";
    }
  }
  return "出错了，再试一次";
};

const errKind = (e: unknown) =>
  e instanceof ModelError
    ? `model ${e.status}`
    : e instanceof Error
    ? e.name
    : "?";

const anchorsOf = (doc: LessonDoc): Record<string, Anchor> => {
  if (!doc.figure?.program) {
    return {};
  }
  try {
    return buildFigure(doc.figure.program, { labels: doc.figure.labels })
      .anchors;
  } catch {
    return {};
  }
};

/** 第 n 步（1 起；0 = 读题）的标题和讲的内容 */
const stepText = (doc: LessonDoc, n: number) => {
  if (n <= 0) {
    return {
      title: "读题",
      text: (doc.script.read ?? []).map((r) => r.text).join("；"),
    };
  }
  const st = doc.script.steps[Math.min(n, doc.script.steps.length) - 1];
  return st
    ? {
        title: st.title,
        text: st.beats
          .map((b) => [b.say, ...b.write].join(" "))
          .join("；")
          .slice(0, 1200),
      }
    : { title: "", text: "" };
};

/** 第 n 步的问（0 = 读题的「要求什么」）：按问题的字找，找不到用这一步的第一个 */
const findAsk = (doc: LessonDoc, n: number, q: string): Ask | null => {
  if (n <= 0) {
    return doc.script.readAsk ?? null;
  }
  const asks = (doc.script.steps[n - 1]?.beats ?? [])
    .map((b) => b.ask)
    .filter((a): a is Ask => !!a);
  const hit = asks.find((a) => a.q === q);
  if (hit) {
    return hit;
  }
  // 问答模式里这一步没有「问」时页面造的问（和页面同一个函数）
  const st = doc.script.steps[n - 1];
  const made = st ? qaAsk(st) : null;
  if (made && made.q === q) {
    return made;
  }
  return asks[0] ?? made ?? null;
};

/** 判答模型的回答：「对」「错」「错：丢 ½」「不确定」 */
const parseJudge = (text: string) => {
  const line =
    text
      .replace(/<think>[\s\S]*?<\/think>/g, "")
      .trim()
      .split(/\r?\n/)[0] ?? "";
  // 只认「对」「错」「错：名字」这几种整行回答：「对于这个回答……」「对比标准答案……」不算对
  const t = line.trim().replace(/^[「“"*]+|[」”"*。.！!]+$/g, "");
  if (/^(对|正确)$/.test(t)) {
    return { ok: true as const, pitfall: null };
  }
  const m = /^(?:错|错误|不对)\s*(?:[：:]\s*(.+))?$/.exec(t);
  if (m) {
    return { ok: false as const, pitfall: m[1]?.trim() || null };
  }
  return { ok: null, pitfall: null };
};

export interface Deps {
  store: TeacherStore;
  env: Record<string, string | undefined>;
  fetchImpl?: Fetch;
  fonts?: FontSource;
}

/** 这道题的鸿雷小包地址（v1.0 的旧题先把 LaTeX 改成手写写法再算字） */
const lessonFont = (doc: LessonDoc, secret: string) => {
  if (doc.v !== 2) {
    handScript(doc.script);
  }
  const chars = fontChars(
    BASE_CHARS,
    ...lessonTexts(
      doc.script,
      doc.problem.text,
      (doc.problem.work ?? []).map((w) => w.text),
    ),
  );
  return { url: fontUrl(secret, chars), chars };
};

/** 回答里出现了这道题小包里没有的字：再切一个只含这些字的小包 */
const extraFont = (doc: LessonDoc, secret: string, texts: string[]) => {
  const have = new Set(lessonFont(doc, secret).chars);
  const more = [...fontChars(...texts)].filter((c) => !have.has(c)).join("");
  return more ? fontUrl(secret, more) : null;
};

// ─────────────────────────── 入口 ───────────────────────────

export async function POST(request: Request) {
  return handle(request, { store: redisTeacherStore, env: process.env });
}

export async function GET(request: Request) {
  return handleGet(request, {
    store: redisTeacherStore,
    env: process.env,
    fonts: redisFontSource,
  });
}

/** GET 只认 op=font（签名的小包地址），别的 405 */
export const handleGet = async (
  request: Request,
  deps: Deps,
): Promise<Response> => {
  const u = new URL(request.url);
  if (u.searchParams.get("op") !== "font") {
    return fail(405, "method_not_allowed", "只接受 POST");
  }
  const v = u.searchParams.get("v") ?? "";
  const chars = u.searchParams.get("c") ?? "";
  const sig = u.searchParams.get("s") ?? "";
  const secret = inviteSecret(deps.env);
  if (!secret) {
    return fail(503, "teacher_closed", "讲题还没有开放");
  }
  if (
    v !== BOARD_FONT_VERSION ||
    !chars ||
    [...chars].length > MAX_FONT_CHARS ||
    !checkFontSig(secret, v, chars, sig)
  ) {
    return fail(403, "bad_font_url", "字体地址不对");
  }
  const t0 = Date.now();
  try {
    const woff2 = await subsetBoardFont(
      deps.fonts ?? redisFontSource,
      v,
      chars,
    );
    if (!woff2) {
      return fail(503, "font_missing", "字体还没上传");
    }
    console.info(
      `[lesson] font ${[...chars].length} chars ${woff2.length} B in ${
        Date.now() - t0
      }ms`,
    );
    return new Response(woff2, {
      headers: {
        "Content-Type": "font/woff2",
        "Cache-Control":
          "public, max-age=31536000, s-maxage=31536000, immutable",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (e) {
    console.error(`[lesson] font failed: ${errKind(e)}`);
    return fail(503, "font_failed", "字体暂时切不出来");
  }
};

export const handle = async (
  request: Request,
  deps: Deps,
): Promise<Response> => {
  const deadline = Date.now() + BUDGET_MS;
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return fail(400, "bad_request", "请求格式不对");
  }
  const body = parsed.data;
  const t0 = Date.now();
  try {
    const res = await route(body, request, deps, deadline);
    console.info(`[lesson] ${body.op} ${res.status} in ${Date.now() - t0}ms`);
    return res;
  } catch (e) {
    console.error(
      `[lesson] ${body.op} failed in ${Date.now() - t0}ms: ${errKind(e)}`,
    );
    return e instanceof ModelError
      ? fail(e.status === 422 ? 422 : 502, "model_error", modelMessage(e))
      : fail(500, "server_error", "服务器出错了，再试一次");
  }
};

const route = async (
  body: Body,
  request: Request,
  deps: Deps,
  deadline: number,
) => {
  const { store, env } = deps;

  // 夜间任务：MCP 钥匙
  if (body.op === "export" || body.op === "save-report") {
    const token = request.headers
      .get("authorization")
      ?.replace(/^Bearer\s+/i, "");
    const client = clientForKey(token, env.MCP_KEYS);
    const allowed = (env.TEACHER_EXPORT_CLIENTS || "actions,claude")
      .split(",")
      .map((s) => s.trim());
    if (!client || !allowed.includes(client)) {
      return fail(401, "bad_key", "钥匙不对");
    }
    if (body.op === "save-report") {
      await store.saveReport(body.student, body.date, {
        ...body.report,
        savedAt: Date.now(),
      });
      return ok({ saved: true });
    }
    const students = await store.studentsOn(body.date);
    const out = [];
    for (const student of students) {
      const events = await store.getEvents(student, body.date);
      const ids = [
        ...new Set(
          events
            .map((e) => (e as { lesson?: string })?.lesson)
            .filter((x): x is string => !!x),
        ),
      ];
      const lessons = (
        await Promise.all(ids.map((id) => store.getLesson(id)))
      ).filter(Boolean);
      out.push({ student, events, lessons });
    }
    return ok({ date: body.date, students: out });
  }

  // 学生：邀请口令
  const secret = inviteSecret(env);
  if (!secret) {
    return fail(
      503,
      "teacher_closed",
      "讲题还没有开放（服务器没有配置邀请密钥）",
    );
  }
  const student = checkInvite(body.invite, secret);
  if (!student) {
    return fail(401, "bad_invite", "邀请链接不对，请向老师要一个新的");
  }
  if (await store.isRevoked(student)) {
    return fail(403, "revoked", "这个邀请链接已经停用了");
  }

  const quota = async (kind: QuotaKind) =>
    (await store.bumpQuota(student, kind)) <= DAY_QUOTA[kind];
  const needModel = () => teacherEndpoint(env);

  switch (body.op) {
    case "recognize": {
      const ep = needModel();
      if (!ep) {
        return fail(503, "model_not_configured", "模型服务没配好");
      }
      if (!(await quota("recognize"))) {
        return fail(
          429,
          "quota",
          `今天拍题的次数用完了（每天 ${DAY_QUOTA.recognize} 次），明天再来`,
        );
      }
      const r = await recognize(body.image, {
        ep,
        deadline: Math.min(deadline, Date.now() + 60_000),
        fetchImpl: deps.fetchImpl,
        alt: body.alt,
      });
      console.info(`[lesson] recognize ${r.model} ${r.ms}ms`);
      // 确认页就要用手写字显示题目：先给一个只含题目、作答的小包（备课完成后的小包是它的超集）
      const rec = r.problem;
      const font = fontUrl(
        secret,
        fontChars(
          BASE_CHARS,
          "读题你的作答",
          rec.text,
          handText(rec.text),
          ...(rec.work ?? []).map((w) => w.text),
        ),
      );
      return ok({ ...r, font });
    }

    case "plan": {
      const ep = needModel();
      if (!ep) {
        return fail(503, "model_not_configured", "模型服务没配好");
      }
      if (!(await quota("plan"))) {
        return fail(
          429,
          "quota",
          `今天的 ${DAY_QUOTA.plan} 道题讲完了，明天再来`,
        );
      }
      return planStream(
        body.problem as Recognized,
        student,
        deps,
        ep,
        deadline,
        request.signal,
        secret,
        body.alt,
      );
    }

    case "ask": {
      const doc = (await store.getLesson(body.lesson)) as LessonDoc | null;
      if (!doc || doc.student !== student) {
        return fail(404, "not_found", "找不到这道题");
      }
      const anchors = anchorsOf(doc);
      const names = Object.keys(anchors);
      const total = doc.script.steps.length;
      const current = Math.min(body.step, total);
      // 跑题要和整道题比（不只当前这步）：讲完后问前面步骤的词（「液封」）不算跑题
      const whole = Array.from({ length: total + 1 }, (_, i) => {
        const st = stepText(doc, i);
        return `${st.title} ${st.text}`;
      }).join(" ");
      // 带图的问题字面上常常不提题里的词（「这张图里的式子对吗」），不按跑题挡
      if (
        !body.image &&
        looksOffTopic(body.question, `${doc.problem.text} ${whole}`, names)
      ) {
        return ok({
          answer: {
            say: [OFF_TOPIC_SAY],
            card: [],
            mark: null,
            offTopic: true,
          },
          step: current,
          how: "current",
          model: null,
          ms: 0,
        });
      }
      const ep = needModel();
      if (!ep) {
        return fail(503, "model_not_configured", "模型服务没配好");
      }
      if (!(await quota("ask"))) {
        return fail(429, "quota", "今天问的问题太多了，明天再来");
      }
      // 加图问（F7）：先看图，图里说了什么一起交给答疑；看图算进看手写的额度
      let question = body.question;
      if (body.image) {
        if (!(await quota("hand"))) {
          return fail(
            429,
            "quota",
            `今天看图的次数用完了（每天 ${DAY_QUOTA.hand} 次），打字问吧`,
          );
        }
        const seen = await callModels(
          ep,
          MODELS.recognize(),
          [
            {
              role: "user",
              content: [
                { type: "image_url", image_url: { url: body.image } },
                { type: "text", text: ASK_IMAGE_PROMPT },
              ],
            },
          ],
          {
            deadline: Math.min(deadline, Date.now() + 30_000),
            timeoutMs: 25_000,
            maxTokens: 300,
            temperature: 0.1,
            fetchImpl: deps.fetchImpl,
          },
        ).catch(() => null);
        const desc = (seen?.content ?? "")
          .replace(/<think>[\s\S]*?<\/think>/g, "")
          .trim()
          .slice(0, 240);
        question =
          desc && !/^看不清/.test(desc)
            ? `${question}（她附了一张图，图里是：${desc}）`
            : `${question}（她附了一张图，但图看不清）`;
      }
      // 认步骤 1–3 层（v2 文档 9.6）：浏览器认出的（圈了）优先，再按问题的字认
      const finished = body.finished ?? false;
      const found: { step: number; how: IdentifyHow } | null =
        body.guess !== undefined
          ? {
              step: Math.min(body.guess, total),
              how: body.guessHow ?? "circle",
            }
          : identifyStep({
              question: body.question,
              steps: stepTextsOf(doc.script, doc.problem.text),
              current,
              finished,
            });
      const shown = finished ? total : Math.max(current, found?.step ?? 0);
      const r = await callModels(
        ep,
        MODELS.ask(),
        [
          {
            role: "user",
            content: askPrompt({
              problem: doc.problem.text,
              steps: Array.from({ length: shown }, (_, i) => ({
                n: i + 1,
                ...stepText(doc, i + 1),
              })),
              guess: found?.step ?? null,
              current,
              circled: body.circled,
              question,
              names,
              again: body.again,
            }),
          },
        ],
        {
          deadline: Math.min(deadline, Date.now() + 40_000),
          timeoutMs: 25_000,
          maxTokens: 800,
          temperature: 0.3,
          fetchImpl: deps.fetchImpl,
        },
      );
      // 第 4 层：回答的第一行「步：2」
      const fromModel = stepFromModel(r.content, total);
      const step = found?.step ?? fromModel ?? current;
      const how: IdentifyHow = found
        ? found.how
        : fromModel !== null
        ? "model"
        : "current";
      const answer = parseAnswer(r.content, anchors);
      const id = newId();
      if (!answer.offTopic) {
        const rec: AskRecord = {
          id,
          t: Date.now(),
          kind: "you",
          lesson: doc.id,
          step,
          q: body.question,
          a: (answer.card.length ? answer.card : answer.say).join("\n"),
          via: body.finished ? "after" : body.circled ? "circle" : "interrupt",
          circled: body.circled?.slice(0, 100) || undefined,
        };
        await store.addAsk(student, rec);
      }
      const fontMore = extraFont(doc, secret, [body.question, ...answer.card]);
      return ok({ answer, step, how, id, fontMore, model: r.model, ms: r.ms });
    }

    case "judge": {
      const doc = (await store.getLesson(body.lesson)) as LessonDoc | null;
      if (!doc || doc.student !== student) {
        return fail(404, "not_found", "找不到这道题");
      }
      const ask = findAsk(doc, body.step, body.q);
      if (!ask) {
        return fail(404, "not_found", "找不到这个问题");
      }
      let input = body.input ?? "";
      let hand: { text: string; model: string } | null = null;
      if (body.image) {
        const ep = needModel();
        if (!ep) {
          return fail(503, "model_not_configured", "模型服务没配好");
        }
        if (!(await quota("hand"))) {
          return fail(
            429,
            "quota",
            `今天看手写的次数用完了（每天 ${DAY_QUOTA.hand} 次），打字回答吧`,
          );
        }
        const r = await callModels(
          ep,
          MODELS.recognize(),
          [
            {
              role: "user",
              content: [
                { type: "image_url", image_url: { url: body.image } },
                { type: "text", text: HANDWRITING_PROMPT },
              ],
            },
          ],
          {
            deadline: Math.min(deadline, Date.now() + 30_000),
            timeoutMs: 25_000,
            maxTokens: 300,
            temperature: 0.1,
            fetchImpl: deps.fetchImpl,
          },
        );
        const text = r.content
          .replace(/<think>[\s\S]*?<\/think>/g, "")
          .trim()
          .slice(0, 300);
        if (!text || /认不出/.test(text) || /^[□\s]+$/.test(text)) {
          return ok({ ok: null, how: "unreadable", text: "" });
        }
        hand = { text, model: r.model };
        input = text;
      }
      if (!input) {
        return fail(400, "bad_request", "没有回答");
      }
      const pitfalls = doc.script.pitfalls ?? [];
      const ruled = judgeAnswer(ask, input, pitfalls);
      if (ruled.ok !== null) {
        return ok({
          ok: ruled.ok,
          how: ruled.how,
          pitfall: ruled.ok === false ? ruled.pitfall ?? null : null,
          text: hand?.text,
        });
      }
      if (isGiveUp(input)) {
        return ok({
          ok: false,
          how: "giveup",
          pitfall: null,
          text: hand?.text,
        });
      }
      const ep = needModel();
      if (!ep || !(await quota("judge"))) {
        // 判不了：当作没对上，给提示（不卡住讲题）
        return ok({ ok: null, how: "unsure", pitfall: null, text: hand?.text });
      }
      const r = await callModels(
        ep,
        MODELS.ask(),
        [
          {
            role: "user",
            content: judgePrompt({
              problem: doc.problem.text,
              q: ask.q,
              a: ask.a,
              alts: ask.alts,
              input,
              pitfalls: pitfalls.map((p) => `${p.name}（答成 ${p.wrong}）`),
            }),
          },
        ],
        {
          deadline: Math.min(deadline, Date.now() + 20_000),
          timeoutMs: 15_000,
          maxTokens: 60,
          temperature: 0,
          fetchImpl: deps.fetchImpl,
        },
      );
      const j = parseJudge(r.content);
      const pf = j.pitfall
        ? pitfalls.find((p) => j.pitfall!.includes(p.name)) ?? null
        : null;
      return ok({
        ok: j.ok,
        how: "model",
        pitfall: pf,
        text: hand?.text,
        model: r.model,
      });
    }

    case "asks": {
      if (body.add) {
        await store.addAsk(student, {
          ...body.add,
          id: newId(),
          t: Date.now(),
        });
      }
      if (body.mark) {
        await store.markAsk(student, body.mark.id, body.mark.understood);
      }
      const asks = await store.listAsks(student, 200);
      const chars = [
        ...fontChars(
          BASE_CHARS,
          ...asks.slice(0, 60).flatMap((a) => [a.a, a.circled ?? ""]),
        ),
      ]
        .slice(0, MAX_FONT_CHARS)
        .join("");
      return ok({ asks, font: fontUrl(secret, chars) });
    }

    case "prefs": {
      if (body.set) {
        const merged = { ...(await store.getPrefs(student)), ...body.set };
        if (Object.keys(merged).length > 30) {
          return fail(413, "too_large", "设置太多了");
        }
        await store.setPrefs(student, merged);
        return ok({ prefs: merged });
      }
      return ok({ prefs: await store.getPrefs(student) });
    }

    case "wipe": {
      const n = await store.wipe(student);
      console.info(`[lesson] wipe ${n} keys`);
      return ok({ wiped: true });
    }

    case "events": {
      if (JSON.stringify(body.events).length > 60_000) {
        return fail(413, "too_large", "事件太多了");
      }
      await store.addEvents(
        student,
        body.events.map((e) => ({ ...e, at: Date.now() })),
      );
      return ok({ saved: body.events.length });
    }

    case "list": {
      const lessons = await store.listLessons(student, 50);
      // 我的题、首页的题目用手写字：给一个只含这些题目的字的小包
      const chars = [
        ...fontChars(
          BASE_CHARS,
          ...lessons.map((l) => l.title + (l.method ?? "")),
        ),
      ]
        .slice(0, MAX_FONT_CHARS)
        .join("");
      return ok({ student, lessons, font: fontUrl(secret, chars) });
    }

    case "similar": {
      const doc = (await store.getLesson(body.lesson)) as LessonDoc | null;
      if (!doc || doc.student !== student) {
        return fail(404, "not_found", "找不到这道题");
      }
      const ep = needModel();
      if (!ep) {
        return fail(503, "model_not_configured", "模型服务没配好");
      }
      // 同类题算进每天的题数
      if (!(await quota("plan"))) {
        return fail(
          429,
          "quota",
          `今天的 ${DAY_QUOTA.plan} 道题讲完了，明天再来`,
        );
      }
      try {
        const r = await makeSimilar(doc, {
          ep,
          deadline: Math.min(deadline, Date.now() + 90_000),
          fetchImpl: deps.fetchImpl,
        });
        console.info(`[lesson] similar ${r.model} tries=${r.tries}`);
        return ok({
          problem: r.problem,
          answer: r.answer,
          alts: r.alts,
          method: r.method,
          say: r.say,
          figure: r.figure,
        });
      } catch (e) {
        if (e instanceof ModelError) {
          throw e;
        }
        // 只写原因（格式不对、算错了、答案和解法最后一步对不上…），冒号后面的算式不写
        const why =
          e instanceof Error && e.message.startsWith("同类题没出好：")
            ? e.message.slice("同类题没出好：".length).split("：")[0]
            : errKind(e);
        console.info(`[lesson] similar failed: ${why}`);
        return fail(502, "similar_failed", "同类题没出好，再试一次");
      }
    }

    case "delete": {
      const done = await store.deleteLesson(student, body.id);
      return done
        ? ok({ deleted: true })
        : fail(404, "not_found", "找不到这道题");
    }

    case "quota": {
      const used = await store.usedQuota(student, "plan");
      return ok({
        left: Math.max(0, DAY_QUOTA.plan - used),
        limit: DAY_QUOTA.plan,
      });
    }

    case "get": {
      const doc = (await store.getLesson(body.id)) as LessonDoc | null;
      if (!doc || doc.student !== student) {
        return fail(404, "not_found", "找不到这道题");
      }
      return ok({
        lesson: doc,
        font: lessonFont(doc, secret).url,
        glyphs: doc.v === 2 ? undefined : glyphsFor(boardText(doc.script)),
      });
    }

    case "report": {
      // 报告是夜里写的：没给日期就先看今天，再看昨天
      const today = cnDate();
      const days = body.date
        ? [body.date]
        : [today, cnDate(Date.now() - 86_400_000)];
      for (const d of days) {
        const r = await store.getReport(student, d);
        if (r) {
          return ok({ date: d, report: r });
        }
      }
      return ok({ date: days[0], report: null });
    }
  }
  return fail(400, "bad_request", "请求格式不对");
};

// ─────────────────────────── 备课（SSE） ───────────────────────────

const planStream = (
  problem: Recognized,
  student: string,
  deps: Deps,
  ep: NonNullable<ReturnType<typeof teacherEndpoint>>,
  deadline: number,
  signal: AbortSignal,
  secret: string,
  alt?: boolean,
) => {
  const encoder = new TextEncoder();
  let closed = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (chunk: string) => {
        if (closed) {
          return;
        }
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
        }
      };
      const emit = (
        e:
          | PlanEvent
          | { type: "done"; lesson: LessonDoc; font: string; glyphs?: Glyphs }
          | { type: "error"; message: string },
      ) => send(`data: ${JSON.stringify(e)}\n\n`);
      // 备课要 15–60 秒，中间可能很久没有事件：每 10 秒发一个注释行，免得手机网络或代理掐断空闲连接
      const ping = setInterval(() => send(": ping\n\n"), 10_000);
      const t0 = Date.now();
      try {
        const plan = await planLesson(problem, {
          ep,
          deadline,
          emit,
          fetchImpl: deps.fetchImpl,
          alt,
        });
        const doc: LessonDoc = {
          id: newId(),
          v: 2,
          student,
          createdAt: Date.now(),
          problem,
          ...plan,
        };
        const summary: LessonSummary = {
          id: doc.id,
          createdAt: doc.createdAt,
          subject: problem.subject,
          title: problem.text.replace(/\s+/g, " ").slice(0, 80),
          confidence: plan.confidence,
          method: methodOf(plan.script),
        };
        await deps.store.saveLesson(student, summary, doc);
        console.info(
          `[lesson] plan ok in ${Date.now() - t0}ms solve=${
            plan.models.solve
          } figure=${plan.figure.how}/${plan.models.figure ?? "-"} ${
            plan.confidence
          } steps=${plan.script.steps.length}`,
        );
        emit({ type: "done", lesson: doc, font: lessonFont(doc, secret).url });
      } catch (e) {
        console.error(
          `[lesson] plan failed in ${Date.now() - t0}ms: ${errKind(e)}`,
        );
        emit({ type: "error", message: modelMessage(e) });
      } finally {
        clearInterval(ping);
        closed = true;
        try {
          controller.close();
        } catch {
          // 客户端已经断开
        }
      }
    },
    cancel() {
      closed = true;
    },
  });
  signal?.addEventListener?.("abort", () => {
    closed = true;
  });
  return new Response(stream, {
    headers: {
      ...NO_STORE,
      "Content-Type": "text/event-stream; charset=utf-8",
      "X-Accel-Buffering": "no",
    },
  });
};
