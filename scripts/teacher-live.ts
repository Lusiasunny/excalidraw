/**
 * 讲题的真模型全流程测试（《测试方案》第 5 节）：照片 → 识题 → 备课（图 + 脚本 + 验算），和线上同一套代码。
 *
 *   node --env-file=$HOME/.config/openlabs/model.env node_modules/vite-node/vite-node.mjs \
 *     scripts/teacher-live.ts <测试题目录> <输出目录> [题号,...] [--text]
 *
 * --text：跳过识题，用 board-core/lesson/__fixtures__/recognized.json 里录下的识题结果（只测备课）。
 * 输出：<输出目录>/live.json（每道题的耗时、模型、答案对不对、图、验算）和每道题的图 SVG。
 * 不打印钥匙；模型钥匙只从环境变量读。
 */
/* eslint-disable no-console */
import fs from "node:fs";
import path from "node:path";

import { buildFigure } from "../board-core/figure/index.js";
import { toSVG } from "../board-core/figure/svg.js";
import recorded from "../board-core/lesson/__fixtures__/recognized.json";
import { teacherEndpoint } from "../api/_lib/teacher/models.js";
import { planLesson, recognize } from "../api/_lib/teacher/plan.js";

import { figureConflicts } from "../board-core/lesson/figcheck.js";

import { ANSWER_MUST, marksHit, normAnswer } from "./teacher-e2e-lib";

import type { Recognized } from "../api/_lib/teacher/plan.js";

const args = process.argv.slice(2).filter((a) => a !== "--");
const textOnly = args.includes("--text");
const [dir, outDir, only] = args.filter((a) => !a.startsWith("--"));
const ep = teacherEndpoint();
if (!dir || !outDir || !ep) {
  console.error("用法见文件头；要有 MODEL_BASE_URL 和 MODEL_API_KEY");
  process.exit(2);
}
fs.mkdirSync(outDir, { recursive: true });

const problems = JSON.parse(
  fs.readFileSync(path.join(dir, "problems.json"), "utf8"),
) as {
  id: string;
  answers: string[];
}[];
const ids = problems
  .map((p) => p.id)
  .filter((id) => !only || only.split(",").includes(id));

const run = async (id: string) => {
  const t0 = Date.now();
  const rec: Record<string, unknown> = { id };
  try {
    let problem: Recognized;
    if (textOnly) {
      problem = (recorded as unknown as Record<string, Recognized>)[id];
    } else {
      const file = path.join(dir, `${id}-拍照版.jpg`);
      const url = `data:image/jpeg;base64,${fs
        .readFileSync(file)
        .toString("base64")}`;
      const r = await recognize(url, { ep, deadline: Date.now() + 60_000 });
      problem = r.problem;
      Object.assign(rec, {
        recognizeMs: r.ms,
        recognizeModel: r.model,
        subject: problem.subject,
      });
    }
    const events: string[] = [];
    const plan = await planLesson(problem, {
      ep,
      deadline: Date.now() + 110_000,
      emit: (e) =>
        events.push(
          `${((Date.now() - t0) / 1000).toFixed(1)}s ${
            e.type === "status" ? e.text : `图 ${e.figure.how}`
          }`,
        ),
    });
    const answers = Object.keys(plan.script.answers)
      .sort((a, b) => Number(a) - Number(b))
      .map((k) => plan.script.answers[Number(k)]);
    const all = normAnswer(answers.join(" | "));
    const hits = ANSWER_MUST[id].map((alts) =>
      alts.some((a) => all.includes(normAnswer(a))),
    );
    let conflicts: string[] = [];
    if (plan.figure.program) {
      const fig = buildFigure(plan.figure.program, {
        labels: plan.figure.labels,
      });
      fs.writeFileSync(path.join(outDir, `${id}.svg`), toSVG(fig, 99));
      if (plan.figure.how === "math") {
        conflicts = figureConflicts(fig, problem.text, answers.map(String));
      }
    }
    const mh = marksHit(id, plan);
    Object.assign(rec, {
      ok: hits.every(Boolean),
      answerHit: `${hits.filter(Boolean).length}/${hits.length}`,
      totalMs: Date.now() - t0,
      timings: plan.timings,
      solveModel: plan.models.solve,
      figureModel: plan.models.figure,
      figure: plan.figure.how,
      figureErrors: plan.figure.errors,
      figureWhy: plan.figure.why,
      confidence: plan.confidence,
      issues: plan.issues.map((i) => `${i.kind}：${i.text}`),
      steps: plan.script.steps.length,
      beats: plan.script.steps.reduce((n, s) => n + s.beats.length, 0),
      marksHit: `${mh.hit}/${mh.of}`,
      marksMissing: mh.missing,
      conflicts,
      marks: plan.script.steps.reduce(
        (n, s) => n + s.beats.reduce((m, b) => m + b.marks.length, 0),
        0,
      ),
      tryIt: plan.tryIt
        ? `${plan.tryIt.kind}: ${plan.tryIt.question} → ${plan.tryIt.answer}`
        : null,
      notes: plan.notes,
      events,
      answers,
      program: plan.figure.program,
      script: plan.script,
    });
  } catch (e) {
    Object.assign(rec, {
      ok: false,
      error: (e as Error).message,
      totalMs: Date.now() - t0,
    });
  }
  console.log(
    `${id} ${rec.ok ? "✓" : "✗"} ${((rec.totalMs as number) / 1000).toFixed(
      1,
    )}s 答案 ${rec.answerHit ?? "-"} 标注 ${rec.marksHit ?? "-"}${
      (rec.marksMissing as string[])?.length
        ? `（缺 ${(rec.marksMissing as string[]).join(" ")}）`
        : ""
    } 解题 ${rec.solveModel ?? "-"} 图 ${rec.figure ?? "-"}${
      (rec.figureErrors as string[])?.length
        ? `（${(rec.figureErrors as string[]).join("；")}）`
        : ""
    } ${rec.confidence ?? ""} ${rec.error ?? ""}`,
  );
  return rec;
};

/** 同时跑几道（线上一个学生一次只备一道课；并发高时收费模型会变慢） */
const CONCURRENCY = Number(process.env.LIVE_CONCURRENCY || 3);
const results: Record<string, unknown>[] = [];
const queue = [...ids];
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (queue.length) {
      results.push(await run(queue.shift()!));
    }
  }),
);
results.sort(
  (a, b) => ids.indexOf(a.id as string) - ids.indexOf(b.id as string),
);
fs.writeFileSync(
  path.join(outDir, "live.json"),
  JSON.stringify({ at: new Date().toISOString(), textOnly, results }, null, 1),
);
const ok = results.filter((r) => r.ok).length;
const ms = results.map((r) => r.totalMs as number).sort((a, b) => a - b);
console.log(
  `\n${ok}/${results.length} 答案全对；耗时中位 ${(
    ms[Math.floor(ms.length / 2)] / 1000
  ).toFixed(1)}s，最长 ${(ms.at(-1)! / 1000).toFixed(1)}s`,
);
