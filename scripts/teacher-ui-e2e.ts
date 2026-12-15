/**
 * 讲题页的界面全流程测试（测试方案第 5 节）：真页面 + 真后端处理函数，只有模型换成录好的回答。
 *
 *   node node_modules/vite-node/vite-node.mjs scripts/teacher-ui-e2e.ts <输出目录> [题号,…] [desk|phone|both]
 *
 * 需要先开本机开发服务器（BASE，默认 http://localhost:3101）。每道题：拍照上传 → 识题确认 → 开讲 →
 * 第 2 步打断并点快捷问题 → 继续 → 第 3 步「重听这一步」→「你来试」先答错再答对 → 讲完 → 存图 →
 * 回首页从「我的题」再打开。记下每步截图、帧时间（手机跑时 CPU 降速 4 倍）、后端收到的事件。
 * 页面用 localStorage 的 teacher:testSpeed 快进（见 excalidraw-app/teacher/testKnob.ts）。
 *
 * LIVE=1（测试方案 5.2，真调模型）：BASE 指向预览部署，不拦请求；邀请口令用 TEACHER_SECRET_FILE
 * （默认 ~/.config/openlabs/vscode_access_key，和线上 TEACHER_INVITE_SECRET 缺省时一样）签，不打印。
 * 学生名 e2e-<题号><d|p>-<月日>，夜间报告默认跳过 e2e- 开头的学生。另外检查识题差异、答案、讲解结构、
 * 上传到开讲的时间（扣掉脚本在确认页停的时间）。
 * 预览部署有登录保护：用 `vercel env run -- …` 跑，带上 VERCEL_OIDC_TOKEN，只给 BASE 这个域名的请求加
 * x-vercel-trusted-oidc-idp-token 请求头（同 ../scripts/step5_local_e2e.mjs）。
 */
/* eslint-disable no-console */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { chromium } from "playwright";

import { signInvite } from "../api/_lib/teacher/invite";
import { memoryTeacherStore } from "../api/_lib/teacher/store";
import { handle } from "../api/lesson";

import { buildFigure } from "../board-core/figure/index";
import problemsFixture from "../board-core/lesson/__fixtures__/problems.json";
import { figureConflicts } from "../board-core/lesson/figcheck";

import {
  answerHits,
  BASE,
  env,
  fakeModels,
  labelMissing,
  marksHit,
  photoFor,
  SECRET,
  sleep,
  SPEED,
  startFrames,
  state,
  stopFrames,
  textDiff,
  tryAnswer,
} from "./teacher-e2e-lib";

import type { LessonDoc, Recognized } from "../board-core/lesson/doc";

const LIVE = process.env.LIVE === "1";
const liveSecret = () =>
  fs
    .readFileSync(
      process.env.TEACHER_SECRET_FILE ??
        path.join(os.homedir(), ".config/openlabs/vscode_access_key"),
      "utf8",
    )
    .trim();
const PROBLEMS = problemsFixture as Record<
  string,
  { text: string; answers: string[]; figureLabels: string[] }
>;
/** 慢的地方（真模型）放宽多少倍 */
const SLOW = LIVE ? 3 : 1;

const OUT = path.resolve(process.argv[2] ?? "teacher-ui-out");
const IDS = (process.argv[3] ?? "M1,M2,M3,M4,P1,P2,P3,P4,C1,C2").split(",");
const MODES =
  (process.argv[4] ?? "both") === "both"
    ? ["desk", "phone"]
    : [process.argv[4]];

interface RunResult {
  id: string;
  mode: string;
  ok: boolean;
  errors: string[];
  notes: string[];
  ms: Record<string, number>;
  frames?: Record<string, number | string>;
  events: string[];
  elements: number;
  steps: number;
  tryIt?: string;
  qa?: string;
  download?: string;
  /** LIVE：识题、答案、讲解结构 */
  live?: Record<string, unknown>;
  /** LIVE：测试学生（夜间报告的检查用） */
  student?: string;
}

const run = async (id: string, mode: string): Promise<RunResult> => {
  const res: RunResult = {
    id,
    mode,
    ok: false,
    errors: [],
    notes: [],
    ms: {},
    events: [],
    elements: 0,
    steps: 0,
  };
  const store = memoryTeacherStore();
  const day = new Date().toISOString().slice(5, 10).replace("-", "");
  const student = LIVE
    ? `e2e-${id.toLowerCase()}${mode === "phone" ? "p" : "d"}-${day}`
    : `ui${id.toLowerCase()}${mode === "phone" ? "p" : "d"}`;
  const invite = signInvite(student, LIVE ? liveSecret() : SECRET);
  const live: Record<string, unknown> = {};
  /** LIVE：页面发给后端的事件（从请求里看，不读存储） */
  const sentKinds = new Set<string>();
  const browser = await chromium.launch();
  const phone = mode === "phone";
  const ctx = await browser.newContext(
    phone
      ? {
          viewport: { width: 390, height: 844 },
          deviceScaleFactor: 2,
          isMobile: true,
          hasTouch: true,
          acceptDownloads: true,
        }
      : { viewport: { width: 1366, height: 820 }, acceptDownloads: true },
  );
  const oidc = process.env.VERCEL_OIDC_TOKEN;
  if (LIVE && oidc && BASE.includes(".vercel.app")) {
    const origin = new URL(BASE).origin;
    await ctx.route(
      (url) => url.origin === origin,
      (route) =>
        route.continue({
          headers: {
            ...route.request().headers(),
            "x-vercel-trusted-oidc-idp-token": oidc,
          },
        }),
    );
  }
  await ctx.addInitScript((speed) => {
    window.localStorage.setItem("teacher:testSpeed", String(speed));
  }, SPEED);
  const page = await ctx.newPage();
  const consoleErrors: string[] = [];
  page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error" && !/favicon|manifest|sentry/i.test(m.text())) {
      consoleErrors.push(m.text().slice(0, 300));
    }
  });
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/lesson") || req.method() !== "POST") {
      return;
    }
    const raw = req.postData() ?? "";
    if (!raw.includes('"op":"events"')) {
      return;
    }
    try {
      for (const e of JSON.parse(raw).events as { kind: string }[]) {
        sentKinds.add(e.kind);
      }
    } catch {
      // 不是 JSON 的不管
    }
  });
  await (LIVE
    ? Promise.resolve()
    : page.route("**/api/lesson", async (route) => {
        const req = route.request();
        const r = new Request("http://local/api/lesson", {
          method: "POST",
          body: req.postData() ?? "",
          headers: { "content-type": "application/json" },
        });
        const out = await handle(r, { store, env, fetchImpl: fakeModels(id) });
        const body = Buffer.from(await out.arrayBuffer());
        await route.fulfill({
          status: out.status,
          headers: Object.fromEntries(out.headers.entries()),
          body,
        });
      }));
  const dir = path.join(OUT, `${id}-${mode}`);
  fs.mkdirSync(dir, { recursive: true });
  const shot = (name: string) =>
    page.screenshot({ path: path.join(dir, `${name}.png`) });
  const t0 = Date.now();
  try {
    await page.goto(`${BASE}/teacher?i=${encodeURIComponent(invite)}`);
    await page.getByText("拍一道题").waitFor({ timeout: 30_000 });
    if (page.url().includes("i=")) {
      res.errors.push("邀请口令留在了地址栏");
    }
    await shot("1-home");
    const tUp = Date.now();
    const recognizedResp = page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/lesson") &&
        (r.request().postData() ?? "").includes('"op":"recognize"'),
      { timeout: 90_000 },
    );
    await page.locator("input[type=file][capture]").setInputFiles(photoFor(id));
    await page.getByText("正在看题").waitFor({ timeout: 2000 });
    res.ms.seeing = Date.now() - tUp;
    await shot("2-recognizing");
    await page.getByText("题目对吗？").waitFor({ timeout: 20_000 * SLOW });
    res.ms.recognized = Date.now() - tUp;
    const tConfirm = Date.now();
    if (LIVE) {
      const r = await recognizedResp;
      const j = (await r.json()) as { problem?: Recognized; model?: string };
      const want = PROBLEMS[id];
      const got = j.problem;
      if (!got) {
        res.errors.push(`识题没返回题目（${r.status()}）`);
      } else {
        // 题号、「第 N 题图」这类图注不算
        const clean = got.text
          .replace(/^\s*\d+\s*[.．、]\s*/, "")
          .replace(/第\s*\d+\s*题图/g, "");
        const diff = textDiff(clean, want.text);
        const labels = (got.figure?.labels ?? []).map((l) => l.text.trim());
        const missing = labelMissing(want.figureLabels, labels);
        Object.assign(live, {
          recognizeModel: j.model,
          textDiff: Math.round(diff * 1000) / 10,
          labels,
          missingLabels: missing,
        });
        if (diff > 0.05) {
          res.errors.push(`识题差异 ${(diff * 100).toFixed(1)}% > 5%`);
        }
        if (missing.length) {
          res.notes.push(`图注没识别到：${missing.join(" ")}`);
        }
      }
    }
    await sleep(2200);
    await shot("3-confirm");
    const dwell = Date.now() - tConfirm;
    await page.getByRole("button", { name: "开始讲题" }).click();
    await page.getByRole("button", { name: "开始", exact: true }).click();
    const tStart = Date.now();
    if (phone) {
      const cdp = await ctx.newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    }
    await startFrames(page);
    let asked = false;
    let replayed = false;
    let triedWrong = false;
    let shotStep = -1;
    let firstStepAt = 0;
    let firstSpeechAt = 0;
    for (;;) {
      if (Date.now() - tStart > 240_000 * SLOW) {
        res.errors.push(`${4 * SLOW} 分钟还没讲完`);
        break;
      }
      const st = await state(page);
      if (!st) {
        await sleep(200);
        continue;
      }
      if (st.status === "error") {
        res.errors.push(`页面出错：${st.error}`);
        break;
      }
      // 开口：第一行字幕（静音时代替第一句语音），读题时就出现，不等讲解脚本（测试方案 5.2 第 4 条：≤ 25 秒，
      // 扣掉脚本在确认页停的时间）
      if (st.subtitle && !firstSpeechAt) {
        firstSpeechAt = Date.now();
        res.ms.uploadToSpeech = firstSpeechAt - tUp - dwell;
        if (LIVE && res.ms.uploadToSpeech > 25_000) {
          res.errors.push(
            `上传到开口 ${(res.ms.uploadToSpeech / 1000).toFixed(1)}s > 25s`,
          );
        }
      }
      if (st.step >= 0 && !firstStepAt) {
        firstStepAt = Date.now();
        res.ms.firstStep = firstStepAt - tStart;
        // 讲到第一步（讲解脚本好了）的时间，只记录
        res.ms.uploadToStep = firstStepAt - tUp - dwell;
      }
      if (st.step !== shotStep && st.step >= 0 && !st.tryIt) {
        shotStep = st.step;
        await shot(`4-step${st.step + 1}`);
      }
      if (st.tryIt && !st.tryIt.ok && !st.tryIt.revealed) {
        const ans = await tryAnswer(page);
        if (st.tryIt.kind === "choice" && st.tryIt.options) {
          const wrong = st.tryIt.options.find((o) => o !== ans);
          if (!triedWrong && wrong) {
            await page
              .locator(".tc-try .tc-options button", { hasText: wrong })
              .first()
              .click();
            triedWrong = true;
            await sleep(400);
            await shot("5-try-wrong");
          } else {
            await page
              .locator(".tc-try .tc-options button", { hasText: ans })
              .first()
              .click();
          }
        } else if (st.tryIt.kind === "reveal") {
          await page
            .locator(".tc-try")
            .getByRole("button", { name: /看答案/ })
            .click();
        } else {
          const input = page.locator(".tc-try input");
          if (!triedWrong) {
            await input.fill("999");
            await page
              .locator(".tc-try")
              .getByRole("button", { name: "提交" })
              .click();
            triedWrong = true;
            await sleep(400);
            await shot("5-try-wrong");
          } else {
            await input.fill(ans);
            await page
              .locator(".tc-try")
              .getByRole("button", { name: "提交" })
              .click();
          }
        }
        res.tryIt = `${st.tryIt.kind}: ${ans}`;
        await sleep(300);
        continue;
      }
      if (!asked && st.step === 1 && st.status === "speaking") {
        asked = true;
        const tPause = Date.now();
        if (phone) {
          await page.getByRole("button", { name: "✋ 打断提问" }).click();
        } else {
          await page.getByRole("button", { name: "✋ 打断" }).click();
        }
        const after = await state(page);
        res.ms.pause = Date.now() - tPause;
        if (!after?.paused) {
          res.errors.push("点了打断没停下");
        }
        await page.getByRole("button", { name: "为什么可以这样？" }).click();
        const tAsk = Date.now();
        for (let k = 0; k < 100 * SLOW; k++) {
          const s2 = await state(page);
          if (s2 && s2.qas.length && !s2.qas[s2.qas.length - 1].pending) {
            break;
          }
          await sleep(100);
        }
        res.ms.answer = Date.now() - tAsk;
        if (LIVE && res.ms.answer > 5000) {
          res.errors.push(`回答 ${(res.ms.answer / 1000).toFixed(1)}s > 5s`);
        }
        const s3 = await state(page);
        const last = s3?.qas[s3.qas.length - 1];
        res.qa = last?.error ?? last?.card.join(" / ");
        await sleep(1500);
        await shot("6-qa");
        await page
          .getByRole("button", { name: phone ? "▶ 继续讲" : "▶ 继续" })
          .click();
        await sleep(500);
        await shot("7-after-resume");
        continue;
      }
      if (!replayed && st.step === 2 && st.status === "speaking") {
        replayed = true;
        await page
          .getByRole("button", { name: phone ? "↻ 重听" : "↻ 重听这一步" })
          .click();
        await sleep(300);
        continue;
      }
      if (st.status === "done") {
        res.steps = st.steps.length;
        if (!asked) {
          res.notes.push("步骤少于 2 步，没测打断");
        }
        if (!replayed) {
          res.notes.push("步骤少于 3 步，没测重听");
        }
        break;
      }
      await sleep(150);
    }
    res.frames = await stopFrames(page);
    // 测试方案 5.2 第 13 条：整节课帧 p95 ≤ 17 ms，没有超过 50 ms 的帧
    const fr = res.frames as { p95: number; over50: number; slow: string };
    if (fr.p95 > 17 || fr.over50 > 0) {
      res.errors.push(
        `帧：p95 ${fr.p95} ms，超过 50 ms ${fr.over50} 帧 ${fr.slow}`,
      );
    }
    res.ms.lesson = Date.now() - tStart;
    if (phone) {
      const cdp = await ctx.newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    }
    await sleep(600);
    await shot("8-done");
    // 整块板：缩到能看全
    if (LIVE) {
      const doc = (await page.evaluate(
        () =>
          (window as unknown as { __teacher: { player: { doc: unknown } } })
            .__teacher.player.doc,
      )) as LessonDoc;
      const answers = Object.keys(doc.script.answers)
        .sort((a, b) => Number(a) - Number(b))
        .map((k) => doc.script.answers[Number(k)]);
      const hit = answerHits(id, answers);
      const says = doc.script.steps.flatMap((s) =>
        s.beats.map((b) => b.say ?? ""),
      );
      const long = says.filter((t) => [...t].length > 60);
      const emptyStep = doc.script.steps.filter(
        (s) => !s.beats.some((b) => b.say),
      ).length;
      const mh = marksHit(id, doc);
      const conflicts =
        doc.figure.how === "math"
          ? figureConflicts(
              buildFigure(doc.figure.program, { labels: doc.figure.labels }),
              doc.problem.text,
              answers.map(String),
            )
          : [];
      if (mh.missing.length) {
        res.notes.push(`图上没标：${mh.missing.join(" ")}`);
      }
      if (conflicts.length) {
        res.errors.push(`图和题目对不上：${conflicts.join("；")}`);
      }
      Object.assign(live, {
        marksHit: `${mh.hit}/${mh.of}`,
        marksMissing: mh.missing,
        answers,
        answerHit: `${hit.hit}/${hit.of}`,
        figure: doc.figure.how,
        figureErrors: doc.figure.errors,
        confidence: doc.confidence,
        models: doc.models,
        steps: doc.script.steps.length,
        marks: doc.script.steps.reduce(
          (n, s) => n + s.beats.reduce((m, b) => m + b.marks.length, 0),
          0,
        ),
        longSays: long.length,
        tryIt: doc.tryIt ? `${doc.tryIt.kind}: ${doc.tryIt.question}` : null,
      });
      if (!hit.ok) {
        res.errors.push(
          `答案要点 ${hit.hit}/${hit.of}：${answers.join(" | ")}`,
        );
      }
      const n = doc.script.steps.length;
      if (n < 2 || n > 6 || emptyStep || long.length) {
        res.errors.push(
          `讲解结构：${n} 步，${emptyStep} 步没话，${long.length} 句超过 60 字`,
        );
      }
      if (!doc.tryIt) {
        res.notes.push("没有「你来试」");
      }
    }
    res.elements = await page.evaluate(
      () =>
        (
          window as unknown as {
            __teacher: { board: { all: () => unknown[] } };
          }
        ).__teacher.board.all().length,
    );
    // 存图
    try {
      if (phone) {
        const more = page.getByRole("button", { name: "板书存成图片" });
        if (!(await more.isVisible())) {
          await page.getByRole("button", { name: "更多" }).click();
        }
      }
      const [dl] = await Promise.all([
        page.waitForEvent("download", { timeout: 15_000 }),
        page.getByRole("button", { name: "板书存成图片" }).click(),
      ]);
      const file = path.join(dir, "board.png");
      await dl.saveAs(file);
      res.download = `${Math.round(fs.statSync(file).size / 1024)} KB`;
    } catch (e) {
      res.errors.push(`存图失败：${(e as Error).message.slice(0, 120)}`);
    }
    // 回首页，从「我的题」再打开
    await page.getByRole("button", { name: "返回首页" }).click();
    await page.getByText("我的题").waitFor();
    await page.locator(".tc-list button").first().waitFor({ timeout: 5000 });
    await shot("9-home-list");
    await page.locator(".tc-list button").first().click();
    await page.getByRole("button", { name: "开始", exact: true }).click();
    await page.waitForFunction(
      () => {
        const t = (
          window as unknown as {
            __teacher?: { player: { getState: () => { step: number } } };
          }
        ).__teacher;
        return (t?.player.getState().step ?? -1) >= 0;
      },
      null,
      { timeout: 120_000 },
    );
    await shot("10-reopened");
    if (!page.url().includes("id=")) {
      res.errors.push("重新打开后地址里没有题号");
    }
    // 后端收到的事件
    await page.evaluate(() =>
      (
        window as unknown as {
          __teacher: { player: { log?: { flush: () => Promise<void> } } };
        }
      ).__teacher.player.log?.flush(),
    );
    await sleep(LIVE ? 2000 : 500);
    const evs = [...store.data.entries()]
      .filter(([k]) => k.startsWith("events:"))
      .flatMap(([, v]) => v as { kind: string }[]);
    res.events = LIVE ? [...sentKinds] : [...new Set(evs.map((e) => e.kind))];
    const need = ["lesson_start", "step_start", "finish"];
    if (asked) {
      need.push("pause", "ask", "answer", "resume");
    }
    if (replayed) {
      need.push("replay");
    }
    if (res.tryIt) {
      // 「想一想再看答案」类的你来试没有作答，只有看答案
      need.push(
        "try_show",
        res.tryIt.startsWith("reveal") ? "try_reveal" : "try_answer",
      );
    }
    const miss = need.filter((k) => !res.events.includes(k));
    if (miss.length) {
      res.errors.push(`事件缺：${miss.join(",")}`);
    }
  } catch (e) {
    res.errors.push(`脚本出错：${(e as Error).message.slice(0, 300)}`);
    await shot("x-error").catch(() => {});
  }
  res.errors.push(...consoleErrors.slice(0, 5));
  res.ms.total = Date.now() - t0;
  if (LIVE) {
    res.live = live;
    res.student = student;
  }
  res.ok = !res.errors.length;
  await browser.close();
  return res;
};

const main = async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const all: RunResult[] = [];
  for (const mode of MODES) {
    for (const id of IDS) {
      const r = await run(id, mode);
      all.push(r);
      console.log(
        `${r.ok ? "✓" : "✗"} ${id} ${mode} steps=${r.steps} els=${
          r.elements
        } first=${r.ms.firstStep}ms pause=${r.ms.pause ?? "-"}ms ans=${
          r.ms.answer ?? "-"
        }ms frames=${JSON.stringify(r.frames)} ${r.errors.join(" | ")}`,
      );
      fs.writeFileSync(
        path.join(OUT, "results.json"),
        JSON.stringify(all, null, 2),
      );
    }
  }
  const bad = all.filter((r) => !r.ok);
  console.log(`\n${all.length - bad.length}/${all.length} 通过`);
  process.exit(bad.length ? 1 : 0);
};

void main();
