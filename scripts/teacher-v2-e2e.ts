/**
 * 讲题 v2 的界面全流程测试：真页面 + 真后端处理函数（进程内、内存存储），只有模型换成录好的回答，字体用本机的鸿雷整包。
 *
 *   node node_modules/vite-node/vite-node.mjs scripts/teacher-v2-e2e.ts <输出目录> [题号,…] [desk|phone|both] [teach|qa]
 *
 * 需要先开本机开发服务器（BASE，默认 http://localhost:3101）。每道题走一遍 21 页里能走到的：
 * 欢迎 → 首页 → 拍题 → 框题 → 正在看题 → 题目对吗 → 选模式 → 读题 → 你问 → 老师问你（先答错再答对）→ 讲完 →
 * 讲完再问 → 答题报告 → 同类题 → 我的题 → 回看 → 提问记录 → 学习报告 → 设置。
 * 截图名用 v2 文档的页号（08-phone.png、09-desktop.png……），和 讲题版/设计/完整流程/截图 对照。
 * 记下：页面报错、帧时间（手机 CPU 降速 4 倍）、后端收到的事件。
 */
/* eslint-disable no-console */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { chromium } from "playwright";

import { signInvite } from "../api/_lib/teacher/invite";
import { memoryTeacherStore } from "../api/_lib/teacher/store";
import { handle, handleGet } from "../api/lesson";
import { REFERENCE } from "../board-core/figure/__fixtures__/reference";
import recognized from "../board-core/lesson/__fixtures__/recognized.json";
import scriptsV2 from "../board-core/lesson/__fixtures__/scripts-v2.json";

import {
  BASE,
  photoFor,
  SECRET,
  sleep,
  startFrames,
  stopFrames,
} from "./teacher-e2e-lib";

import type { Fetch } from "../api/_lib/teacher/models";
import type { FontSource } from "../api/_lib/teacher/fontpack";
import type { Page } from "playwright";

const OUT = path.resolve(process.argv[2] ?? "teacher-v2-out");
const IDS = (process.argv[3] ?? "M2").split(",");
const MODES =
  (process.argv[4] ?? "both") === "both"
    ? ["desk", "phone"]
    : [process.argv[4]];
const TEACH = (process.argv[5] ?? "teach") as "teach" | "qa";
/** 第 6 个参数 voice：讲题照常出声，直接用第 2 层（本地模型），讲完查真的是模型说的 */
const VOICE = process.argv[6] === "voice";
const SPEED = Number(process.env.SPEED ?? 6);
/**
 * LIVE=1：真模型，BASE 指向预览部署，不拦请求。邀请口令用 TEACHER_SECRET_FILE（默认
 * ~/.config/openlabs/vscode_access_key）签，不打印；学生名 e2e-v2<题号><d|p>-<月日>。
 * 预览有登录保护：用 `vercel env run -- …` 跑，只给 BASE 这个域名的请求加 x-vercel-trusted-oidc-idp-token。
 * 听音页要下 126 MB，只在 LIVE_VOICE（默认 M1）这几道题上试，省流量。
 */
const LIVE = process.env.LIVE === "1";
/** RECOGNIZE_FAIL=1：录好的识题回答换成读不出的字，只查第 05 页「没读出题目」那一下，查完就停 */
const RECOGNIZE_FAIL = process.env.RECOGNIZE_FAIL === "1";
/**
 * PLAN_FAIL=1：备课的模型先一直回 502（像 12-18 预览上 C1 手机那次），查讲题页出「再试一次」、
 * 点了以后同一道题重新备、接着讲完
 */
const PLAN_FAIL = process.env.PLAN_FAIL === "1";
let planFailing = PLAN_FAIL;
/** 提前停下（不算中断） */
class Stop extends Error {}
const LIVE_VOICE = (process.env.LIVE_VOICE ?? "M1").split(",");
const liveSecret = () =>
  fs
    .readFileSync(
      process.env.TEACHER_SECRET_FILE ??
        path.join(os.homedir(), ".config/openlabs/vscode_access_key"),
      "utf8",
    )
    .trim();
/** 慢的地方（真模型）放宽多少倍 */
const SLOW = LIVE ? 3 : 1;
const FONT = path.resolve(
  process.env.FONT ?? "../../AI带学/讲题版/字体/honglei-board.woff2",
);

const R = recognized as Record<string, Record<string, unknown>>;
const S2 = (scriptsV2 as { r1: Record<string, string> }).r1;

const env = {
  TEACHER_INVITE_SECRET: SECRET,
  MODEL_BASE_URL: "https://mock.invalid/v1",
  MODEL_API_KEY: "mock",
};

const fonts: FontSource = {
  async load() {
    return new Uint8Array(fs.readFileSync(FONT));
  },
};

/** M2 加上作答和拿不准的字（原型里小林的那道题） */
const recognizedFor = (id: string) => {
  const r = { ...R[id] };
  if (id === "M2") {
    Object.assign(r, {
      grade: "初二",
      work: [
        { text: "AB = √(36 + 64) = 10" },
        { text: "S = ½ × 6 × 8 = 24" },
        { text: "CD = 24 ÷ 10 = 2.4" },
      ],
      unsure: [
        {
          text: "8",
          cands: ["8", "6", "3"],
          why: "「8」这里有点糊，我认成了 8。不对就点一下改。",
        },
      ],
    });
  }
  return r;
};

const text = (c: unknown) =>
  typeof c === "string"
    ? c
    : (c as { text?: string }[]).map((x) => x.text ?? "").join("");

/** 录好的模型回答（v2 提示词）；按提示词开头分 */
const fakeModels = (id: string, calls: string[]): Fetch =>
  (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const all = (body.messages as { content: unknown }[])
      .map((m) => text(m.content))
      .join("\n");
    const first = text(body.messages[0].content);
    let reply: string;
    if (first.startsWith("这是一张学生拍的")) {
      calls.push("recognize");
      await sleep(1200);
      reply = RECOGNIZE_FAIL
        ? "图片太模糊了，我看不清。"
        : JSON.stringify(recognizedFor(id));
    } else if (first.startsWith("你是初中老师，正在给一个学生一对一讲这道题")) {
      calls.push("ask");
      await sleep(900);
      const finished = /讲到第 (\d+) 步/.exec(first);
      const step = /第 ?1 ?步|勾股/.test(all.split("学生问：")[1] ?? "")
        ? 1
        : Number(finished?.[1] ?? 1);
      reply = `步：${step}\n说：你看，两条直角边知道了，斜边就用勾股定理。\n卡：AC = 6，BC = 8 是两条直角边\n卡：AB = √(6² + 8²) = 10\n标：圈 AB`;
    } else if (first.startsWith("你在判断一个初中生")) {
      calls.push("judge");
      reply = "对";
    } else if (first.startsWith("这是一个初中生提问时附的一张图")) {
      calls.push("askimg");
      await sleep(600);
      reply = "图里写着 AB = √(6² + 8²) = 10。";
    } else if (first.startsWith("这是一个初中生在白板上手写")) {
      calls.push("hand");
      reply = "4.8";
    } else if (first.startsWith("下面是一道初中")) {
      calls.push("figure");
      await sleep(800);
      reply = REFERENCE[id]?.program ?? "";
    } else if (
      first.startsWith("你是初中数理化老师，给刚讲完一道题的学生出一道同类题")
    ) {
      calls.push("similar");
      await sleep(700);
      reply = [
        "题：如图，在 Rt△ABC 中，∠C = 90°，AC = 5，BC = 12，CD ⊥ AB 于点 D。求 CD 的长。",
        "答：CD = 60/13",
        "同：60/13｜4又8/13",
        "法：等面积法",
        "解：AB = √(25 + 144) = 13",
        "解：S = ½ × 5 × 12 = 30",
        "解：CD = 2 × 30 ÷ 13 = 60/13",
        "评：对了！和刚才那道一样：先用勾股定理求出 AB = 13，再把面积算两遍。",
        "图：点 C 0 0",
        "图：点 A 5 0",
        "图：点 B 0 12",
        "图：线段 A B",
        "图：线段 B C",
        "图：线段 A C",
        "图：点 D 垂足 C 到 A B",
        "图：线段 C D",
      ].join("\n");
    } else {
      calls.push("solve");
      await sleep(2500);
      if (planFailing) {
        return new Response("bad gateway", { status: 502 });
      }
      reply = S2[id] ?? "";
    }
    return Response.json({ choices: [{ message: { content: reply } }] });
  }) as unknown as Fetch;

interface Result {
  id: string;
  mode: string;
  ok: boolean;
  errors: string[];
  notes: string[];
  shots: string[];
  ms: Record<string, number>;
  frames?: Record<string, number | string>;
  events: string[];
  calls: string[];
  voice?: unknown;
  voicePage?: Record<string, string | undefined>;
}

type St = {
  phase: string;
  step: number;
  steps: string[];
  finished: boolean;
  quick: string[];
  chip: string;
  backTo: number | null;
  subtitle: string;
  error: string | null;
  lessonId: string | null;
  paused: boolean;
  offline: boolean;
};

const state = (page: Page) =>
  page.evaluate(() => {
    const t = (
      window as unknown as {
        __teacher2?: { player: { getState: () => unknown } };
      }
    ).__teacher2;
    return (t?.player.getState() ?? null) as St | null;
  });

/** 老师真的在等她回答（判答的那几秒 phase 还是 waiting，但不收回答） */
const waitingAnswer = (page: Page) =>
  page.evaluate(
    () =>
      !!(
        window as unknown as {
          __teacher2?: { player: { waitingAnswer: boolean } };
        }
      ).__teacher2?.player.waitingAnswer,
  );

/** 现在等着回答的那一问的标准答案（从最后一张老师问你卡的问题对到脚本里） */
const currentAsk = (page: Page) =>
  page.evaluate(() => {
    const t = (
      window as unknown as {
        __teacher2?: {
          player: {
            asking?: { q: string; a: string } | null;
            doc: {
              script: {
                readAsk: { q: string; a: string } | null;
                steps: { beats: { ask?: { q: string; a: string } }[] }[];
              };
            };
          };
        };
      }
    ).__teacher2;
    if (t?.player.asking) {
      return t.player.asking;
    }
    const sc = t?.player.doc?.script;
    const cards = [...document.querySelectorAll(".nt.ty-tq .q")];
    const q = cards[cards.length - 1]?.textContent ?? "";
    const asks = [
      sc?.readAsk,
      ...(sc?.steps ?? []).flatMap((s) => s.beats.map((b) => b.ask)),
    ].filter(Boolean) as { q: string; a: string }[];
    return (
      asks.find((a) => a.q === q) ??
      asks.find((a) => q.includes(a.q.slice(0, 6))) ??
      null
    );
  });

const run = async (id: string, mode: string): Promise<Result> => {
  const res: Result = {
    id,
    mode,
    ok: false,
    errors: [],
    notes: [],
    shots: [],
    ms: {},
    events: [],
    calls: [],
  };
  const store = memoryTeacherStore();
  planFailing = PLAN_FAIL;
  // LIVE 每次都是新学生（同一天跑第二遍时，欢迎页只在第一次出现）
  const day = new Date().toISOString().slice(5, 16).replace(/[-T:]/g, "");
  const student = LIVE
    ? `e2e-v2${id.toLowerCase()}${mode === "phone" ? "p" : "d"}-${day}`
    : `e2e-ui2${id.toLowerCase()}${mode === "phone" ? "p" : "d"}`;
  const invite = signInvite(student, LIVE ? liveSecret() : SECRET);
  const phone = mode === "phone";
  const browser = await chromium.launch({
    args: ["--autoplay-policy=no-user-gesture-required"],
  });
  const ctx = await browser.newContext(
    phone
      ? {
          viewport: { width: 390, height: 844 },
          deviceScaleFactor: 2,
          isMobile: true,
          hasTouch: true,
          acceptDownloads: true,
        }
      : {
          viewport: { width: 1440, height: 900 },
          deviceScaleFactor: 1,
          acceptDownloads: true,
        },
  );
  await ctx.addInitScript(
    ([speed, voice, noMic]) => {
      window.localStorage.setItem("teacher:testSpeed", String(speed));
      if (voice) {
        window.localStorage.setItem("teacher:testVoice", "wasm");
      }
      // 手机这遍当成没有语音输入的浏览器（微信、火狐）：话筒要藏起来（F6）
      if (noMic) {
        const w = window as unknown as Record<string, unknown>;
        delete w.SpeechRecognition;
        delete w.webkitSpeechRecognition;
      }
    },
    [SPEED, VOICE, phone] as const,
  );
  // LOAF_EARLY=1 时也记浏览器朗读、AudioContext 每次调用花了多久
  if (process.env.LOAF_EARLY) {
    await ctx.addInitScript(() => {
      const w = window as unknown as {
        __calls: string[];
        AudioContext: typeof AudioContext;
      };
      w.__calls = [];
      const time = <T>(name: string, f: () => T): T => {
        const a = performance.now();
        try {
          return f();
        } finally {
          const ms = performance.now() - a;
          if (ms > 5) {
            w.__calls.push(`${name} ${Math.round(ms)}ms`);
          }
        }
      };
      // 改原型，不碰 window.speechSynthesis 本身（第一次取它可能就很慢，提前取会把要量的东西量没了）
      const SP = (
        window as unknown as {
          SpeechSynthesis?: { prototype: SpeechSynthesis };
        }
      ).SpeechSynthesis?.prototype;
      if (SP) {
        const speak = SP.speak;
        const cancel = SP.cancel;
        const voices = SP.getVoices;
        SP.speak = function (this: SpeechSynthesis, u) {
          return time("speak", () => speak.call(this, u));
        };
        SP.cancel = function (this: SpeechSynthesis) {
          return time("cancel", () => cancel.call(this));
        };
        SP.getVoices = function (this: SpeechSynthesis) {
          return time("getVoices", () => voices.call(this));
        };
      }
      const desc = Object.getOwnPropertyDescriptor(window, "speechSynthesis");
      if (desc?.get) {
        const get = desc.get;
        Object.defineProperty(window, "speechSynthesis", {
          configurable: true,
          get() {
            return time("取 speechSynthesis", () => get.call(window));
          },
        });
      }
      const AC = w.AudioContext;
      if (AC) {
        w.AudioContext = class extends AC {
          constructor(o?: AudioContextOptions) {
            const a = performance.now();
            super(o);
            const ms = performance.now() - a;
            w.__calls.push(`new AudioContext ${Math.round(ms)}ms`);
          }
        };
      }
    });
  }
  // COUNT_CANVAS=1：数整节课新建了多少个 canvas（Excalidraw 每个元素的缓存图都是一个 canvas）
  if (process.env.COUNT_CANVAS) {
    await ctx.addInitScript(() => {
      const w = window as unknown as { __canvasMade: number };
      w.__canvasMade = 0;
      const orig = document.createElement.bind(document);
      document.createElement = ((tag: string, o?: ElementCreationOptions) => {
        if (String(tag).toLowerCase() === "canvas") {
          w.__canvasMade++;
        }
        return orig(tag, o);
      }) as typeof document.createElement;
    });
  }
  const page = await ctx.newPage();
  page.on("pageerror", (e) => res.errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (
      m.type() === "error" &&
      !/favicon|manifest|sentry|Failed to load resource/i.test(m.text())
    ) {
      res.errors.push(m.text().slice(0, 300));
    }
  });
  const fetchImpl = fakeModels(id, res.calls);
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
  /** LIVE：同类题的标准答案（从接口回的内容里拿，真模型每次出的题不一样） */
  let similarAnswer = "";
  if (LIVE) {
    page.on("response", async (r) => {
      if (
        r.url().includes("/api/lesson") &&
        (r.request().postData() ?? "").includes('"op":"similar"')
      ) {
        const j = (await r.json().catch(() => null)) as {
          answer?: string;
        } | null;
        similarAnswer = j?.answer ?? "";
      }
    });
    page.on("request", (req) => {
      const raw = req.postData() ?? "";
      if (!req.url().includes("/api/lesson") || !raw.includes('"op":"')) {
        return;
      }
      try {
        const b = JSON.parse(raw) as {
          op: string;
          image?: string;
          events?: { kind: string }[];
        };
        if (b.op === "events") {
          b.events?.forEach((e) => res.events.push(e.kind));
        } else {
          res.calls.push(b.op === "ask" && b.image ? "askimg" : b.op);
        }
      } catch {
        // 不是 JSON
      }
    });
  }
  await page.route("**/api/lesson**", async (route) => {
    if (LIVE) {
      return route.fallback();
    }
    const req = route.request();
    const out =
      req.method() === "GET"
        ? await handleGet(new Request(req.url()), { store, env, fonts })
        : await handle(
            new Request("http://local/api/lesson", {
              method: "POST",
              body: req.postData() ?? "",
              headers: { "content-type": "application/json" },
            }),
            { store, env, fetchImpl, fonts },
          );
    if (req.method() === "POST") {
      const raw = req.postData() ?? "";
      if (raw.includes('"op":"events"')) {
        try {
          for (const e of JSON.parse(raw).events as { kind: string }[]) {
            res.events.push(e.kind);
          }
        } catch {
          // 不是 JSON
        }
      }
    }
    await route.fulfill({
      status: out.status,
      headers: Object.fromEntries(out.headers.entries()),
      body: Buffer.from(await out.arrayBuffer()),
    });
  });
  const dir = path.join(OUT, `${id}-${mode}-${TEACH}`);
  fs.mkdirSync(dir, { recursive: true });
  const suffix = phone ? "phone" : "desktop";
  const shot = async (name: string) => {
    await sleep(250);
    const f = path.join(dir, `${name}-${suffix}.png`);
    // 截图时页面的帧会被拖住（手机两倍图更久）：这段不算帧时间
    await page
      .evaluate(
        () =>
          ((window as unknown as { __framesPause?: boolean }).__framesPause =
            true),
      )
      .catch(() => {});
    await page.screenshot({ path: f });
    await page
      .evaluate(
        () =>
          ((window as unknown as { __framesPause?: boolean }).__framesPause =
            false),
      )
      .catch(() => {});
    res.shots.push(name);
  };
  const click = (name: string | RegExp, exact = false) =>
    page.getByRole("button", { name, exact }).first().click();
  const t0 = Date.now();
  try {
    await page.goto(`${BASE}/teacher?i=${encodeURIComponent(invite)}`);
    // 01 欢迎
    await page.getByText("你好，我是莫诺老师").waitFor({ timeout: 30_000 });
    if (page.url().includes("i=")) {
      res.errors.push("邀请口令留在了地址栏");
    }
    await shot("01");
    await page.locator(".pg-01 input.field").fill("小林");
    await click("初二");
    await click("开始", true);
    // 02 首页
    await page.getByText("卡在哪道题了？").waitFor({ timeout: 10_000 });
    await shot("02");
    await click("拍一道题");
    // 03 拍题
    await page.locator(".pg-03").waitFor({ timeout: 5000 });
    await sleep(600);
    await shot("03");
    // 真模型识题失败时像学生一样「重拍」再来一次（最多两次）
    let tUp = 0;
    for (let attempt = 1; ; attempt++) {
      await page.locator(".pg-03 input[type=file]").setInputFiles(photoFor(id));
      // 04 框题
      await page.getByText("就讲这道").waitFor({ timeout: 10_000 });
      if (attempt === 1) {
        await shot("04");
      }
      tUp = Date.now();
      await click("就讲这道");
      // 05 正在看题
      await page.getByText("我先看看题").waitFor({ timeout: 5000 });
      await sleep(500);
      if (attempt === 1) {
        await shot("05");
      }
      if (!LIVE || attempt >= 2) {
        break;
      }
      const first = await Promise.race([
        page
          .getByText("题目对吗？")
          .waitFor({ timeout: 30_000 * SLOW })
          .then(() => "ok"),
        page
          .locator(".pg-05 .panel.warn")
          .waitFor({ timeout: 30_000 * SLOW })
          .then(() => "warn"),
      ]).catch(() => "timeout");
      if (first !== "warn") {
        break;
      }
      res.notes.push("识题第一次没认出来（模型），重拍再来");
      await shot("05x");
      await click("重拍");
      await page.locator(".pg-03").waitFor({ timeout: 5000 });
    }
    // 06 题目对吗；识题失败时第 05 页原地出提示（第 21 页「看不清」）
    const warn = page.locator(".pg-05 .panel.warn");
    const got = await Promise.race([
      page
        .getByText("题目对吗？")
        .waitFor({ timeout: 30_000 * SLOW })
        .then(() => "ok"),
      warn.waitFor({ timeout: 30_000 * SLOW }).then(() => "warn"),
    ]).catch(() => "timeout");
    if (got === "warn") {
      await sleep(400);
      const ing = await page.locator(".pg-05 .st.ing").count();
      if (ing) {
        res.errors.push(`识题失败后还有 ${ing} 项在转圈`);
      }
      if (await page.locator(".pg-05 .who .talk").count()) {
        res.errors.push("识题失败后老师头像还在说话");
      }
      if (!(await page.getByRole("button", { name: "重拍" }).count())) {
        res.errors.push("识题失败后没有「重拍」");
      }
      await shot("05x");
      if (RECOGNIZE_FAIL) {
        throw new Stop();
      }
      throw new Error(
        `识题失败（第 05 页提示：${(await warn.innerText()).split("\n")[0]}）`,
      );
    }
    if (got !== "ok") {
      throw new Error("等「题目对吗？」超时");
    }
    res.ms.recognized = Date.now() - tUp;
    await page
      .locator(".pg-06 .figbox svg")
      .first()
      .waitFor({ timeout: 15_000 })
      .catch(() => res.notes.push("确认页 15 秒内没等到重画的图"));
    await sleep(800);
    await shot("06");
    await click("都对，下一步");
    // 07 选模式
    await page.getByText("这道题，你想怎么学？").waitFor({ timeout: 5000 });
    if (TEACH === "qa") {
      await page.locator(".opt").nth(1).click();
    }
    await shot("07");
    // LOAF_EARLY=1：点「开始讲」之前就记长动画帧（> 100 ms），看开讲那一下卡在哪段脚本
    if (process.env.LOAF_EARLY) {
      await page.evaluate(() => {
        const w = window as unknown as { __early: string[] };
        w.__early = [];
        new PerformanceObserver((list) => {
          for (const e of list.getEntries() as unknown as Array<{
            duration: number;
            scripts: Array<{
              duration: number;
              invoker: string;
              sourceFunctionName: string;
              sourceURL: string;
              sourceCharPosition: number;
            }>;
          }>) {
            if (e.duration > 100) {
              w.__early.push(
                `${Math.round(e.duration)}ms：${e.scripts
                  .map(
                    (x) =>
                      `${x.invoker}/${x.sourceFunctionName || "?"}@${
                        (x.sourceURL.split("/").pop() ?? "").split("?")[0]
                      }:${x.sourceCharPosition} ${Math.round(x.duration)}ms`,
                  )
                  .join("；")}`,
              );
            }
          }
        }).observe({ type: "long-animation-frame", buffered: false });
      });
    }
    // PROFILE_START=<文件>：点「开始讲」前后录 CPU 性能记录（.cpuprofile）
    const prof = process.env.PROFILE_START
      ? await ctx.newCDPSession(page)
      : null;
    if (prof) {
      await prof.send("Profiler.enable");
      await prof.send("Profiler.setSamplingInterval", { interval: 200 });
      await prof.send("Profiler.start");
    }
    await click("开始讲");
    await page.locator(".tv2b").waitFor({ timeout: 10_000 });
    if (PLAN_FAIL) {
      const retry = page.locator(".alt-teacher.retry");
      if (
        !(await retry.waitFor({ timeout: 60_000 }).then(
          () => true,
          () => false,
        ))
      ) {
        res.errors.push("备课失败后没有「再试一次」");
      } else {
        const said = (await state(page))?.error ?? "";
        if (!said) {
          res.errors.push("备课失败后没说原因");
        }
        await shot("21e");
        planFailing = false;
        await retry.click();
        await page
          .locator(".alt-teacher.retry")
          .waitFor({ state: "detached", timeout: 5000 })
          .catch(() => res.errors.push("点了「再试一次」按钮还在"));
        // 讲题页重新挂上：等新的播放器（没有出错）再往下
        await page
          .waitForFunction(
            () => {
              const t = (
                window as unknown as {
                  __teacher2?: {
                    player: { getState: () => { error: string | null } };
                  };
                }
              ).__teacher2;
              return !!t && !t.player.getState().error;
            },
            null,
            { timeout: 10_000 },
          )
          .catch(() => res.errors.push("点了「再试一次」还是出错"));
      }
    }
    const tStart = Date.now();
    if (prof) {
      await sleep(1500);
      const { profile } = await prof.send("Profiler.stop");
      fs.writeFileSync(
        `${process.env.PROFILE_START}-${id}-${
          phone ? "phone" : "desk"
        }.cpuprofile`,
        JSON.stringify(profile),
      );
    }
    if (process.env.LOAF_EARLY) {
      await sleep(2500);
      res.notes.push(
        `开讲前后的长帧：${await page.evaluate(() =>
          (window as unknown as { __early: string[] }).__early.join(" | "),
        )}`,
        `朗读和播放器调用：${await page.evaluate(() =>
          (window as unknown as { __calls: string[] }).__calls.join("，"),
        )}`,
      );
    }
    if (phone) {
      const cdp = await ctx.newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    }
    // FRAME_TRACE=<前缀>：录整节课的性能记录（查 >50 ms 的帧花在哪），录制本身会让帧变慢一点
    const trace = process.env.FRAME_TRACE;
    if (trace) {
      await browser.startTracing(page, {
        path: `${trace}-${id}-${phone ? "phone" : "desk"}.json`,
        categories: [
          "devtools.timeline",
          "disabled-by-default-devtools.timeline",
          "disabled-by-default-devtools.timeline.frame",
          "v8.execute",
          "blink.user_timing",
        ],
      });
    }
    await startFrames(page);
    let wrongDone = false;
    let asked = false;
    let shot08 = false;
    let shot09 = false;
    let shot10 = false;
    let shot11 = false;
    let offTested = false;
    let lastWait = "";
    const tries = new Map<string, number>();
    for (;;) {
      if (Date.now() - tStart > 240_000 * (LIVE ? 2 : 1)) {
        res.errors.push(`讲题超过 ${LIVE ? 8 : 4} 分钟没讲完`);
        break;
      }
      const st = await state(page);
      if (!st) {
        await sleep(300);
        continue;
      }
      if (st.error) {
        res.errors.push(`讲题出错：${st.error}`);
        break;
      }
      if (
        !res.ms.firstWrite &&
        st.phase !== "reading" &&
        st.phase !== "planning"
      ) {
        res.ms.firstWrite = Date.now() - tStart;
      }
      if (!shot08 && st.step === 0 && st.phase === "teaching") {
        await sleep(1500);
        await shot("08");
        shot08 = true;
      }
      if (st.phase === "waiting" && (await waitingAnswer(page))) {
        const ask = await currentAsk(page);
        const key = `${st.step}:${ask?.q ?? "?"}`;
        if (key !== lastWait || true) {
          if (!shot10 && st.step >= 1 && TEACH === "teach") {
            await shot("10");
            shot10 = true;
          }
          if (!shot11 && st.step >= 1 && TEACH === "qa") {
            await shot("11");
            shot11 = true;
          }
          let ans = ask?.a ?? "不会";
          if (!wrongDone && st.step >= 1) {
            ans = /\d/.test(ans) ? "2.4" : "不知道是什么";
            wrongDone = true;
            if (ans === "不知道是什么") {
              ans = "1";
            }
          }
          if (key === lastWait && wrongDone) {
            // 同一问答过错的了：这次答对
            ans = ask?.a ?? "不会";
          }
          lastWait = key;
          // 同一问答了 3 遍还在等（标准答案过不了判，或者答案本身像一问、发出去成了「你问」）：
          // 记错，点「不会，讲给我听」往下走，不要空转到 8 分钟
          const n = (tries.get(key) ?? 0) + 1;
          tries.set(key, n);
          if (n >= 3) {
            res.errors.push(
              `第 ${st.step} 步「${ask?.q ?? "?"}」答了 ${n - 1} 遍还在等`,
            );
            await page
              .locator(".qk .qb", { hasText: "讲给我听" })
              .click({ timeout: 5000 })
              .catch(() => {});
            await sleep(1500);
            continue;
          }
          await page.locator(".b-in").fill(ans);
          await page.locator(".b-in").press("Enter");
          // 判完以前（慢手机上要几秒）不再答：同一句答两遍，第二遍就成了「你问」
          await page
            .waitForFunction(
              () =>
                !(
                  window as unknown as {
                    __teacher2?: { player: { waitingAnswer: boolean } };
                  }
                ).__teacher2?.player.waitingAnswer,
              null,
              { timeout: 5000 },
            )
            .catch(() => {});
          await sleep(1200);
          continue;
        }
      }
      if (!asked && st.step >= 2 && st.phase === "teaching") {
        asked = true;
        await page.locator(".b-in").fill("为什么 AB 是 10？");
        await page.locator(".b-in").press("Enter");
        const tAsk = Date.now();
        const mine = () =>
          [...document.querySelectorAll(".nt.ty-you")].find((n) =>
            /为什么 ?AB ?是 ?10/.test((n as HTMLElement).innerText),
          );
        await page
          .waitForFunction(mine, null, { timeout: 30_000 * SLOW })
          .catch(() => res.errors.push("你问没出卡"));
        res.ms.askCard = Date.now() - tAsk;
        await page
          .waitForFunction(
            () =>
              !![...document.querySelectorAll(".nt.ty-you")]
                .find((n) =>
                  /为什么 ?AB ?是 ?10/.test((n as HTMLElement).innerText),
                )
                ?.querySelector(".fb"),
            null,
            { timeout: 30_000 * SLOW },
          )
          .catch(() => res.errors.push("你问卡没写完"));
        if (!shot09) {
          await shot("09");
          shot09 = true;
        }
      }
      // 第 21 页：断网停在这一笔、连上接着写；点返回问「先离开吗」
      if (!offTested && asked && st.step >= 1 && st.phase === "teaching") {
        offTested = true;
        const seen = (sel: string, state: "visible" | "detached", ms: number) =>
          page
            .locator(sel)
            .waitFor({ state, timeout: ms })
            .then(
              () => true,
              () => false,
            );
        await ctx.setOffline(true);
        if (!(await seen(".offline-bar", "visible", 5000))) {
          res.errors.push("断网没出「网断了」");
        }
        if (!(await state(page))?.paused) {
          res.errors.push("断网没停下来");
        }
        await shot("21a");
        await ctx.setOffline(false);
        if (!(await seen(".offline-bar", "detached", 5000))) {
          res.errors.push("连上网「网断了」没消失");
        }
        if ((await state(page))?.paused) {
          res.errors.push("连上网没接着讲");
        }
        await page.locator(".tb-back").click();
        if (!(await seen(".leave-mask", "visible", 3000))) {
          res.errors.push("点返回没问「先离开吗」");
        } else {
          if (!(await state(page))?.paused) {
            res.errors.push("问「先离开吗」时没停下");
          }
          await shot("21b");
          await page.locator(".lv-stay").click();
          await sleep(400);
          if ((await state(page))?.paused) {
            res.errors.push("点「接着听」没接着讲");
          }
        }
        continue;
      }
      if (st.finished) {
        break;
      }
      await sleep(300);
    }
    if (!offTested) {
      res.errors.push("没测到断网和离开");
    }
    res.frames = await stopFrames(page);
    if (process.env.COUNT_CANVAS) {
      res.notes.push(
        `新建 canvas ${await page.evaluate(
          () => (window as unknown as { __canvasMade: number }).__canvasMade,
        )} 个`,
      );
    }
    if (trace) {
      await browser.stopTracing();
    }
    res.ms.lesson = Date.now() - tStart;
    if (VOICE) {
      const v = await page.evaluate(() => {
        const t = (
          window as unknown as {
            __teacher2?: {
              speaker: {
                layer: string;
                played: Record<string, number>;
              };
            };
          }
        ).__teacher2;
        return {
          layer: t?.speaker.layer,
          played: t?.speaker.played,
          attr: document
            .querySelector("[data-voice]")
            ?.getAttribute("data-voice"),
        };
      });
      res.voice = v;
      if (v.layer !== "wasm" || (v.played?.wasm ?? 0) < 5) {
        res.errors.push(`第 2 层声音没用上：${JSON.stringify(v)}`);
      }
    }
    // 12 讲完了
    await page.locator(".sheet.show").waitFor({ timeout: 15_000 });
    await sleep(1200);
    await shot("12");
    // F6：有语音输入显示话筒；没有就只剩发送
    const micShown = await page
      .locator(".bar .b-go .mic")
      .first()
      .isVisible()
      .catch(() => false);
    if (micShown === phone) {
      res.errors.push(
        phone ? "没有语音输入时还显示话筒" : "有语音输入却没显示话筒",
      );
    }
    if (!shot09) {
      res.errors.push("没测到讲的时候问");
    }
    // 13 讲完再问
    await click("接着问");
    await page.locator(".b-in").fill("第 1 步为什么用勾股定理？");
    await page.locator(".b-in").press("Enter");
    await page
      .waitForFunction(
        () => document.querySelectorAll(".nt.ty-you .fb").length >= 2,
        null,
        { timeout: 30_000 * SLOW },
      )
      .catch(() => res.errors.push("讲完再问没出卡"));
    await sleep(1500);
    await shot("13");
    // F7 加图问：选一张图、打一句话一起发；你问卡写「（附图）」，服务端先看图
    {
      const before = await page.locator(".nt.ty-you").count();
      await page.locator(".bar input[type=file]").setInputFiles(photoFor(id));
      const att = await page
        .locator(".b-att")
        .waitFor({ timeout: 8000 })
        .then(
          () => true,
          () => false,
        );
      if (!att) {
        res.errors.push("加图：选了图没出预览");
      } else {
        await page.locator(".b-in").fill("这张图里的式子对吗？");
        await page.locator(".b-in").press("Enter");
        const ok = await page
          .waitForFunction(
            (n) => {
              const all = [...document.querySelectorAll(".nt.ty-you")];
              return (
                all.length > n &&
                /附图/.test((all[all.length - 1] as HTMLElement).innerText) &&
                !!all[all.length - 1].querySelector(".fb")
              );
            },
            before,
            { timeout: 30_000 * SLOW },
          )
          .then(
            () => true,
            () => false,
          );
        if (!ok || !res.calls.includes("askimg")) {
          res.errors.push(
            `加图问没答（卡 ${ok}，看图 ${res.calls.includes("askimg")}）`,
          );
        }
        await sleep(800);
        await shot("13f");
      }
    }
    // 21 长按一行板书：「这步可能讲错了」→ 老师重算这一步，写在那一步下面
    const pt = await page.evaluate(async () => {
      const t = (
        window as unknown as {
          __teacher2: {
            api: {
              getAppState: () => {
                zoom: { value: number };
                scrollX: number;
                scrollY: number;
                offsetLeft: number;
                offsetTop: number;
              };
            };
            stage: {
              boxes: () => {
                id: string;
                x: number;
                y: number;
                h: number;
                step: number;
                figure: boolean;
                kind?: string;
                text?: string;
              }[];
              look: (id: string, now?: boolean) => Promise<void>;
            };
          };
        }
      ).__teacher2;
      // 板书的行（式子、步骤标题）：有等号的先试；按下去的地方要真落在板上（不被卡片、底栏、讲完的面板挡住）
      const lines = t.stage
        .boxes()
        .filter(
          (x) =>
            x.step >= 1 &&
            !x.figure &&
            (x.kind === "eq" || x.kind === "head") &&
            (x.text ?? "").trim(),
        )
        .sort(
          (p, q) =>
            Number(/=/.test(q.text ?? "")) - Number(/=/.test(p.text ?? "")),
        );
      if (!lines.length) {
        return "none" as const;
      }
      for (const b of lines.slice(0, 8)) {
        await t.stage.look(b.id, true);
        await new Promise((r) => setTimeout(r, 700));
        const a = t.api.getAppState();
        const z = a.zoom.value;
        const x = (b.x + 24 + a.scrollX) * z + a.offsetLeft;
        const y = (b.y + b.h / 2 + a.scrollY) * z + a.offsetTop;
        const el = document.elementFromPoint(x, y);
        if (el?.closest(".tv2-canvas") && !el.closest(".nt")) {
          return { x, y };
        }
      }
      return null;
    });
    if (pt === "none") {
      // 模型这一课一行「写」都没有（12-18 预览 P2 手机：画图题只有标题、问和图上的标）：长按测不了
      res.notes.push("这一课板上没有写字的行，长按没测");
    } else if (!pt) {
      res.errors.push("长按：板上的式子都被挡住了");
    } else {
      const before = await page.locator(".nt.ty-you").count();
      await page.mouse.move(pt.x, pt.y);
      await page.mouse.down();
      await sleep(800);
      await page.mouse.up();
      const menu = await page
        .locator(".lp-menu")
        .waitFor({ timeout: 2000 })
        .then(
          () => true,
          () => false,
        );
      if (!menu) {
        res.errors.push("长按板书没出「这步可能讲错了」");
      } else {
        await shot("21c");
        await page.getByText("这步可能讲错了").click();
        await page
          .waitForFunction(
            (n) => {
              const all = document.querySelectorAll(".nt.ty-you");
              return (
                all.length > n &&
                /重新/.test((all[all.length - 1] as HTMLElement).innerText)
              );
            },
            before,
            { timeout: 20_000 * SLOW },
          )
          .catch(() => res.errors.push("「这步可能讲错了」没出重算的卡"));
        await sleep(1500);
        await shot("21d");
      }
    }
    // 存成图片
    if (
      await page
        .locator(".sheet-mini")
        .isVisible()
        .catch(() => false)
    ) {
      await page.locator(".sheet-mini").click();
    }
    const dl = page
      .waitForEvent("download", { timeout: 20_000 })
      .catch(() => null);
    await click(/存成图片/);
    const d = await dl;
    if (d) {
      const f = path.join(dir, `board-${suffix}.png`);
      await d.saveAs(f);
      res.notes.push(`存图 ${Math.round(fs.statSync(f).size / 1024)} KB`);
    } else {
      const chip = await page
        .locator(".chip span")
        .textContent()
        .catch(() => "");
      res.errors.push(`存成图片没下载（${chip}）`);
      await page.screenshot({
        path: path.join(dir, `save-fail-${suffix}.png`),
      });
    }
    // 14 答题报告
    await click("结束，看答题报告");
    await page.getByText("一步一步看").waitFor({ timeout: 10_000 });
    await sleep(600);
    await shot("14");
    // 15 同类题（真模型可能出不来：页面说「再试一次」。像学生一样点一次，还不行就记下来、返回报告接着走）
    await click(/做一道同类题/);
    const simWarn = page.locator(".pg-15 .panel.warn");
    const simReady = async () =>
      Promise.race([
        page
          .getByText("你的答案")
          .waitFor({ timeout: LIVE ? 150_000 : 15_000 })
          .then(() => "ok"),
        simWarn
          .waitFor({ timeout: LIVE ? 150_000 : 15_000 })
          .then(() => "warn"),
      ]).catch(() => "timeout");
    let sim = await simReady();
    if (sim === "warn" && LIVE) {
      res.notes.push(
        `同类题第一次没出来：${(await simWarn.innerText()).split("\n")[0]}`,
      );
      await page.getByRole("button", { name: "再试一次" }).click();
      await sleep(300);
      sim = await simReady();
    }
    if (sim === "ok") {
      await page
        .locator(".pg-15 input.field")
        .fill(LIVE ? similarAnswer || "不会" : "CD = 60/13");
      await page.locator(".pg-15 input.field").press("Enter");
      await page
        .getByText(/对了 · 用时/)
        .waitFor({ timeout: 5000 })
        .catch(() => res.errors.push("同类题没判对"));
      await shot("15");
      await click("回到报告");
    } else if (LIVE && sim === "warn") {
      // 页面照规矩说了「没出好，再试一次」：是免费模型出不来，不算产品出错，返回报告接着测后面的页
      res.notes.push(
        `同类题两次都没出来（模型）：${
          (await simWarn.innerText()).split("\n")[0]
        }`,
      );
      await shot("15x");
      await page.locator(".pg-15 .fbar .rb").click();
    } else {
      throw new Error(
        sim === "warn" ? "同类题没出来" : "同类题页面既没有题也没有提示",
      );
    }
    await page.getByText("一步一步看").waitFor({ timeout: 10_000 });
    await page.locator(".fbar .rb").first().click();
    // 回看（17）：从报告返回 = 打开这道题
    await page.locator(".tv2b").waitFor({ timeout: 10_000 });
    await page
      .waitForFunction(
        () =>
          !!(
            window as unknown as {
              __teacher2?: {
                player: { getState: () => { finished: boolean } };
              };
            }
          ).__teacher2?.player.getState().finished,
        null,
        { timeout: 30_000 },
      )
      .catch(() => res.errors.push("回看没画完"));
    await sleep(1500);
    await shot("17");
    // 17 顶栏：手机从板子最上面开始看（读题在顶上，不空一大块）；电脑有 ···（存成图片、删除）
    if (phone) {
      const firstY = await page.evaluate(() => {
        const t2 = (
          window as unknown as {
            __teacher2?: {
              stage: {
                boxes: () => Array<{ id: string; y: number; h: number }>;
              };
              api: {
                getAppState: () => { scrollY: number; zoom: { value: number } };
              };
            };
          }
        ).__teacher2;
        const bs = t2?.stage.boxes() ?? [];
        if (!t2 || !bs.length) {
          return null;
        }
        const st = t2.api.getAppState();
        // 屏幕 y = (板上 y + scrollY) × 缩放
        return (Math.min(...bs.map((b) => b.y)) + st.scrollY) * st.zoom.value;
      });
      if (firstY !== null && (firstY < 80 || firstY > 260)) {
        res.errors.push(`回看时板子最上面在屏幕 ${Math.round(firstY)} px`);
      }
    } else {
      await page.locator(".tb-more .tb-btn").click();
      const items = await page
        .locator(".tb-more .tb-menu button")
        .allInnerTexts();
      if (items.join("|") !== "存成图片|删除这道题") {
        res.errors.push(`回看 ··· 菜单是 ${items.join("|")}`);
      }
      await shot("17m");
      await page.locator(".tb-more .tb-btn").click();
    }
    const youCards = await page.locator(".nt.ty-you").count();
    if (youCards < 2) {
      res.errors.push(`回看时你问卡只有 ${youCards} 张`);
    }
    await page.locator(".tb-back").click();
    // 16 我的题
    await page.getByText("卡在哪道题了？").waitFor({ timeout: 10_000 });
    await page
      .locator(phone ? ".tabs a" : ".side .nav", {
        hasText: phone ? "我的题" : "我的题",
      })
      .first()
      .click();
    await page
      .getByRole("heading", { name: "我的题" })
      .waitFor({ timeout: 5000 });
    await sleep(800);
    await shot("16");
    if (phone) {
      const row = page.locator(".sw-row .item").first();
      const box = await row.boundingBox();
      if (!box) {
        res.errors.push("我的题：手机上没有能左滑的行");
      } else {
        const cdp = await page.context().newCDPSession(page);
        const y = box.y + box.height / 2;
        const pts = [
          box.x + box.width - 30,
          box.x + box.width - 90,
          box.x + box.width - 160,
        ];
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: pts[0], y }],
        });
        for (const x of pts.slice(1)) {
          await cdp.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [{ x, y }],
          });
          await sleep(40);
        }
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
        await sleep(400);
        const del = await page.locator(".sw-del").first().boundingBox();
        const moved = await row.evaluate((e) => getComputedStyle(e).transform);
        if (!del || moved === "none") {
          res.errors.push(`我的题：左滑没露出删除（${moved}）`);
        } else {
          await shot("16s");
          // 点一下行是收起，不是打开
          await row.click();
          await sleep(400);
          if (
            (await row.evaluate((e) => getComputedStyle(e).transform)) !==
            "none"
          ) {
            res.errors.push("我的题：开着删除时点行没收起");
          }
        }
      }
    }
    // 18 提问记录
    await page
      .locator(phone ? ".tabs a" : ".side .nav", {
        hasText: phone ? "提问" : "提问记录",
      })
      .first()
      .click();
    await page
      .getByRole("heading", { name: "提问记录" })
      .waitFor({ timeout: 5000 });
    await sleep(400);
    await shot("18");
    // 19 学习报告
    await page
      .locator(phone ? ".tabs a" : ".side .nav", {
        hasText: phone ? "报告" : "学习报告",
      })
      .first()
      .click();
    await page
      .getByRole("heading", { name: "学习报告" })
      .waitFor({ timeout: 5000 });
    await sleep(400);
    await shot("19");
    // 20 设置
    if (phone) {
      await page.locator(".tabs a", { hasText: "首页" }).click();
      await page.locator(".hdr .rb").first().click();
    } else {
      await page.locator(".side .nav", { hasText: "设置" }).click();
    }
    await page
      .getByRole("heading", { name: "设置" })
      .waitFor({ timeout: 5000 });
    await sleep(400);
    await shot("20");
    // 20 设置 → 试听老师的声音（听音页）：第 2 层下载、合成、播放一句
    const listen = !(LIVE && !LIVE_VOICE.includes(id));
    if (listen) {
      await page.locator(".set-voice").click();
      await page
        .getByRole("heading", { name: "老师的声音" })
        .waitFor({ timeout: 5000 });
      await page.locator(".vl-l2 .btn").click();
      const heard = await page
        .locator('.vl-l2-res[data-msg="放完了"]')
        .waitFor({ timeout: 90_000 * SLOW })
        .then(
          () => true,
          () => false,
        );
      const l2 = await page.locator(".vl-l2-res").evaluate((e) => ({
        ...(e as HTMLElement).dataset,
      }));
      res.voicePage = l2;
      if (!heard || l2.ok !== "true") {
        res.errors.push(`听音页第 2 层没放出来：${JSON.stringify(l2)}`);
      }
      await sleep(300);
      await shot("20v");
    }
    if (!phone) {
      if (listen) {
        await page.locator(".hdr .rb").first().click();
        await page
          .getByRole("heading", { name: "设置" })
          .waitFor({ timeout: 5000 });
      }
      const zipDl = page
        .waitForEvent("download", { timeout: 90_000 })
        .catch(() => null);
      await page.getByText("导出我所有的题").click();
      const z = await zipDl;
      if (!z) {
        res.errors.push("导出全部：没下载");
      } else {
        const f = path.join(dir, `export-${suffix}.zip`);
        await z.saveAs(f);
        const buf = fs.readFileSync(f);
        const end = buf.length - 22;
        const n =
          buf.readUInt32LE(end) === 0x06054b50
            ? buf.readUInt16LE(end + 10)
            : -1;
        const pngs = buf.toString("latin1").split("\x89PNG").length - 1;
        res.notes.push(
          `导出全部 ${n} 张图（${Math.round(buf.length / 1024)} KB）`,
        );
        if (n < 1 || pngs < n) {
          res.errors.push(`导出全部：包不对（${n} 个文件，${pngs} 张 PNG）`);
        }
      }
    }
    res.ok = res.errors.length === 0;
  } catch (e) {
    if (e instanceof Stop) {
      res.ok = res.errors.length === 0;
      res.ms.total = Date.now() - t0;
      await browser.close();
      return res;
    }
    res.errors.push(
      `中断：${e instanceof Error ? e.message.split("\n")[0] : String(e)}`,
    );
    await page
      .screenshot({ path: path.join(dir, `fail-${suffix}.png`) })
      .catch(() => {});
  }
  res.ms.total = Date.now() - t0;
  await browser.close();
  return res;
};

const main = async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const all: Result[] = [];
  for (const id of IDS) {
    for (const mode of MODES) {
      const r = await run(id, mode!);
      all.push(r);
      console.log(
        `${r.ok ? "✓" : "✗"} ${id} ${mode} ${TEACH} ${Math.round(
          r.ms.total / 1000,
        )}s shots=${r.shots.join(",")} frames=${JSON.stringify(
          r.frames ?? {},
        ).slice(0, 160)}`,
      );
      for (const e of r.errors) {
        console.log(`   ! ${e}`);
      }
      for (const n of r.notes) {
        console.log(`   · ${n}`);
      }
      if (r.voice) {
        console.log(`   · 讲题的声音 ${JSON.stringify(r.voice)}`);
      }
      if (r.voicePage) {
        console.log(`   · 听音页 ${JSON.stringify(r.voicePage)}`);
      }
    }
  }
  fs.writeFileSync(
    path.join(OUT, `result-${TEACH}.json`),
    JSON.stringify(all, null, 2),
  );
  process.exit(all.every((r) => r.ok) ? 0 : 1);
};

void main();
