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
const SPEED = Number(process.env.SPEED ?? 6);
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
      reply = JSON.stringify(recognizedFor(id));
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
  const student = `e2e-ui2${id.toLowerCase()}${mode === "phone" ? "p" : "d"}`;
  const invite = signInvite(student, SECRET);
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
  await ctx.addInitScript((speed) => {
    window.localStorage.setItem("teacher:testSpeed", String(speed));
  }, SPEED);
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
  await page.route("**/api/lesson**", async (route) => {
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
    await page.locator(".pg-03 input[type=file]").setInputFiles(photoFor(id));
    // 04 框题
    await page.getByText("就讲这道").waitFor({ timeout: 10_000 });
    await shot("04");
    const tUp = Date.now();
    await click("就讲这道");
    // 05 正在看题
    await page.getByText("我先看看题").waitFor({ timeout: 5000 });
    await sleep(500);
    await shot("05");
    // 06 题目对吗
    await page.getByText("题目对吗？").waitFor({ timeout: 30_000 });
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
    await click("开始讲");
    const tStart = Date.now();
    await page.locator(".tv2b").waitFor({ timeout: 10_000 });
    if (phone) {
      const cdp = await ctx.newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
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
    for (;;) {
      if (Date.now() - tStart > 240_000) {
        res.errors.push("讲题超过 4 分钟没讲完");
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
      if (st.phase === "waiting") {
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
          await page.locator(".b-in").fill(ans);
          await page.locator(".b-in").press("Enter");
          await sleep(1200);
          continue;
        }
      }
      if (!asked && st.step >= 2 && st.phase === "teaching") {
        asked = true;
        await page.locator(".b-in").fill("为什么 AB 是 10？");
        await page.locator(".b-in").press("Enter");
        const tAsk = Date.now();
        await page.waitForFunction(
          () => !!document.querySelector(".nt.ty-you"),
          null,
          { timeout: 30_000 },
        );
        res.ms.askCard = Date.now() - tAsk;
        await page
          .waitForFunction(
            () => !!document.querySelector(".nt.ty-you .fb"),
            null,
            { timeout: 30_000 },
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
    res.ms.lesson = Date.now() - tStart;
    // 12 讲完了
    await page.locator(".sheet.show").waitFor({ timeout: 15_000 });
    await sleep(1200);
    await shot("12");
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
        { timeout: 30_000 },
      )
      .catch(() => res.errors.push("讲完再问没出卡"));
    await sleep(1500);
    await shot("13");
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
                text?: string;
              }[];
              look: (id: string, now?: boolean) => Promise<void>;
            };
          };
        }
      ).__teacher2;
      const b = t.stage
        .boxes()
        .find((x) => x.step >= 1 && !x.figure && /=/.test(x.text ?? ""));
      if (!b) {
        return null;
      }
      await t.stage.look(b.id, true);
      await new Promise((r) => setTimeout(r, 700));
      const a = t.api.getAppState();
      const z = a.zoom.value;
      return {
        x: (b.x + 24 + a.scrollX) * z + a.offsetLeft,
        y: (b.y + b.h / 2 + a.scrollY) * z + a.offsetTop,
      };
    });
    if (!pt) {
      res.errors.push("长按：板上没找到式子");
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
            { timeout: 20_000 },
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
    // 15 同类题
    await click(/做一道同类题/);
    await page.getByText("你的答案").waitFor({ timeout: 15_000 });
    await page.locator(".pg-15 input.field").fill("CD = 60/13");
    await page.locator(".pg-15 input.field").press("Enter");
    await page
      .getByText(/对了 · 用时/)
      .waitFor({ timeout: 5000 })
      .catch(() => res.errors.push("同类题没判对"));
    await shot("15");
    await click("回到报告");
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
    res.ok = res.errors.length === 0;
  } catch (e) {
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
    }
  }
  fs.writeFileSync(
    path.join(OUT, `result-${TEACH}.json`),
    JSON.stringify(all, null, 2),
  );
  process.exit(all.every((r) => r.ok) ? 0 : 1);
};

void main();
