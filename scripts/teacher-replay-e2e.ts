/**
 * 讲题的回放测试（测试方案 5.3）：录好的讲解脚本，不调模型，在桌面和手机上各放两遍完整的课：
 * 一遍不打断；一遍在 3 个不同位置打断——一笔写到一半、两句之间、公式写到一半（第一次打断时问一个问题）。
 *
 * 检查：
 * - 停下以后板上不再长（那一笔、那个公式都停在原地）；
 * - 讲完后板上的内容和不打断那遍一致：问答卡和问答的标注除外，每个元素的类型、横坐标、大小、文字、笔画都相同；
 *   纵坐标在桌面上完全相同，在手机上只能整体下移（插进来的问答折成一行，后面的块往下挪）；
 * - 帧时间（手机 CPU 降速 4 倍），要求同 5.2 第 13 条：p95 ≤ 17 ms，没有超过 50 ms 的帧。
 *
 *   node node_modules/vite-node/vite-node.mjs scripts/teacher-replay-e2e.ts <输出目录> [题号,…] [desk|phone|both]
 *
 * 需要先开本机开发服务器（BASE，默认 http://localhost:3101）。
 */
/* eslint-disable no-console */
import fs from "node:fs";
import path from "node:path";

import { chromium } from "playwright";

import { signInvite } from "../api/_lib/teacher/invite";
import { memoryTeacherStore } from "../api/_lib/teacher/store";
import { handle } from "../api/lesson";

import {
  BASE,
  env,
  fakeModels,
  photoFor,
  SECRET,
  sleep,
  SPEED,
  startFrames,
  state,
  stopFrames,
  tryAnswer,
} from "./teacher-e2e-lib";

import type { Page } from "playwright";

const OUT = path.resolve(process.argv[2] ?? "teacher-replay-out");
const INT_SPEED = Number(process.env.INT_SPEED ?? 2);
const IDS = (process.argv[3] ?? "M1,M2,M3,M4,P1,P2,P3,P4,C1,C2").split(",");
const MODES =
  (process.argv[4] ?? "both") === "both"
    ? ["desk", "phone"]
    : [process.argv[4]];

/** 板上一个元素的「内容」：不含 y（y 单独比） */
interface Sig {
  key: string;
  y: number;
}

/** 讲完后板上的内容；问答卡（黄底）里的东西和问答的紫色标注不算 */
const boardSig = (page: Page) =>
  page.evaluate(() => {
    type El = {
      type: string;
      x: number;
      y: number;
      width: number;
      height: number;
      text?: string;
      points?: [number, number][];
      backgroundColor?: string;
      strokeColor?: string;
      fileId?: string;
      isDeleted?: boolean;
    };
    const t = (
      window as unknown as { __teacher: { board: { all: () => El[] } } }
    ).__teacher;
    const els = t.board.all().filter((e) => !e.isDeleted);
    const cards = els.filter(
      (e) => e.type === "rectangle" && e.backgroundColor === "#fff9db",
    );
    const inCard = (e: El) => {
      const cx = e.x + e.width / 2;
      const cy = e.y + e.height / 2;
      return cards.some(
        (c) =>
          cx >= c.x && cx <= c.x + c.width && cy >= c.y && cy <= c.y + c.height,
      );
    };
    const r = (v: number) => Math.round(v);
    return els
      .filter(
        (e) =>
          !(e.type === "rectangle" && e.backgroundColor === "#fff9db") &&
          !inCard(e) &&
          e.strokeColor !== "#862e9c",
      )
      .map((e) => ({
        key: [
          e.type,
          r(e.x),
          r(e.width),
          r(e.height),
          e.text ?? "",
          e.points
            ? `${e.points.length}:${e.points
                .map((p) => `${r(p[0])},${r(p[1])}`)
                .join(";")}`
            : "",
        ].join("|"),
        y: e.y,
      }));
  });

/**
 * 两遍的内容比对：按 key 一一配对，看 y 的差。桌面上差必须都是 0；手机上按原来的 y 排好后，
 * 差只能不减（插入的问答把后面整体往下推），而且最多两种值（插入点之前 0、之后一个固定值）。
 */
export const compareSigs = (base: Sig[], other: Sig[], phone: boolean) => {
  const pool = new Map<string, number[]>();
  for (const s of other) {
    pool.set(s.key, [...(pool.get(s.key) ?? []), s.y]);
  }
  const missing: string[] = [];
  const dys: { y: number; dy: number }[] = [];
  for (const s of [...base].sort((a, b) => a.y - b.y)) {
    const ys = pool.get(s.key);
    if (!ys?.length) {
      missing.push(s.key.slice(0, 60));
      continue;
    }
    // 同样内容的元素可能有几个（比如重复的标点）：取 y 差最小的那个
    let k = 0;
    for (let i = 1; i < ys.length; i++) {
      if (Math.abs(ys[i] - s.y) < Math.abs(ys[k] - s.y)) {
        k = i;
      }
    }
    dys.push({ y: s.y, dy: Math.round(ys[k] - s.y) });
    ys.splice(k, 1);
  }
  const extra = [...pool.values()].reduce((n, ys) => n + ys.length, 0);
  const problems: string[] = [];
  if (missing.length) {
    problems.push(
      `少了 ${missing.length} 个元素：${missing.slice(0, 3).join(" / ")}`,
    );
  }
  if (extra) {
    problems.push(`多了 ${extra} 个元素`);
  }
  const distinct = [...new Set(dys.map((d) => d.dy))];
  if (!phone && distinct.some((d) => d !== 0)) {
    problems.push(`桌面上有元素挪了位置：${distinct.join(",")}`);
  }
  if (phone) {
    for (let i = 1; i < dys.length; i++) {
      if (dys[i].dy < dys[i - 1].dy) {
        problems.push(
          `手机上后面的块没有整体下移（y=${Math.round(dys[i].y)} 处差 ${
            dys[i].dy
          }，前面是 ${dys[i - 1].dy}）`,
        );
        break;
      }
    }
    if (distinct.length > 2) {
      problems.push(`手机上下移量不止一种：${distinct.join(",")}`);
    }
  }
  return { matched: dys.length, shift: distinct, problems };
};

/** 在页面里等某种「正在画」的状态出现，同一帧里点打断（不让那一笔先画完） */
const pauseWhen = (
  page: Page,
  phone: boolean,
  what: "stroke" | "gap" | "tex",
) =>
  page.evaluate(
    ({ what, label }) =>
      new Promise<string>((resolve) => {
        type El = { type: string; points?: unknown[] };
        const w = window as unknown as {
          __teacher: {
            board: { live: Map<number, El> };
            player: {
              getState: () => { status: string; step: number };
              writing: string | null;
            };
          };
        };
        const t0 = performance.now();
        const tick = () => {
          const st = w.__teacher.player.getState();
          if (st.status === "done" || performance.now() - t0 > 180_000) {
            resolve("没等到");
            return;
          }
          // 「你来试」出来了：先回去作答，作答完再接着等
          if (st.status === "trying") {
            resolve("作答");
            return;
          }
          const live = [...w.__teacher.board.live.values()];
          const midStroke = live.some(
            (e) =>
              (e.type === "freedraw" && (e.points?.length ?? 0) >= 3) ||
              ((e.type === "line" || e.type === "arrow") &&
                (e.points?.length ?? 0) >= 2),
          );
          const ok =
            st.status === "speaking" &&
            st.step >= 0 &&
            (what === "stroke"
              ? midStroke
              : what === "tex"
              ? // 排版的公式（图片）在出现，或者正在手写一行带公式的字（简单公式按手写画，见 write.ts 的 texToPlain）
                live.some((e) => e.type === "image") ||
                (midStroke && /\$/.test(w.__teacher.player.writing ?? ""))
              : live.length === 0);
          if (!ok) {
            requestAnimationFrame(tick);
            return;
          }
          const btn = [...document.querySelectorAll("button")].find(
            (b) => b.textContent?.trim() === label,
          );
          if (!btn) {
            resolve("没找到打断按钮");
            return;
          }
          btn.click();
          resolve(`第 ${st.step + 1} 步`);
        };
        tick();
      }),
    { what, label: phone ? "✋ 打断提问" : "✋ 打断" },
  );

/** 正在画的那些元素的样子（停下后不应再变） */
const liveShape = (page: Page) =>
  page.evaluate(() => {
    type El = {
      type: string;
      points?: unknown[];
      width: number;
      crop?: { width: number } | null;
    };
    const w = window as unknown as {
      __teacher: { board: { live: Map<number, El>; all: () => unknown[] } };
    };
    return JSON.stringify({
      live: [...w.__teacher.board.live.values()].map((e) => [
        e.type,
        e.points?.length ?? 0,
        Math.round(e.width),
        e.crop ? Math.round(e.crop.width) : null,
      ]),
      done: w.__teacher.board.all().length,
    });
  });

interface Lesson {
  sig: Sig[];
  frames?: Record<string, number | string>;
  stops: string[];
  errors: string[];
}

const playOnce = async (
  id: string,
  mode: string,
  interrupt: boolean,
  dir: string,
  speed: number,
): Promise<Lesson> => {
  const out: Lesson = { sig: [], stops: [], errors: [] };
  const store = memoryTeacherStore();
  const phone = mode === "phone";
  const invite = signInvite(
    `rp${id.toLowerCase()}${phone ? "p" : "d"}`,
    SECRET,
  );
  const browser = await chromium.launch();
  const ctx = await browser.newContext(
    phone
      ? {
          viewport: { width: 390, height: 844 },
          deviceScaleFactor: 2,
          isMobile: true,
          hasTouch: true,
        }
      : { viewport: { width: 1366, height: 820 } },
  );
  await ctx.addInitScript((speed) => {
    window.localStorage.setItem("teacher:testSpeed", String(speed));
  }, speed);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => out.errors.push(`pageerror: ${e.message}`));
  await page.route("**/api/lesson", async (route) => {
    const r = new Request("http://local/api/lesson", {
      method: "POST",
      body: route.request().postData() ?? "",
      headers: { "content-type": "application/json" },
    });
    const res = await handle(r, { store, env, fetchImpl: fakeModels(id) });
    await route.fulfill({
      status: res.status,
      headers: Object.fromEntries(res.headers.entries()),
      body: Buffer.from(await res.arrayBuffer()),
    });
  });
  try {
    await page.goto(`${BASE}/teacher?i=${encodeURIComponent(invite)}`);
    await page.getByText("拍一道题").waitFor({ timeout: 30_000 });
    await page.locator("input[type=file][capture]").setInputFiles(photoFor(id));
    await page.getByText("题目对吗？").waitFor({ timeout: 20_000 });
    await sleep(2200);
    await page.getByRole("button", { name: "开始讲题" }).click();
    await page.getByRole("button", { name: "开始", exact: true }).click();
    if (phone) {
      const cdp = await ctx.newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    }
    await startFrames(page);
    const plan: Array<"stroke" | "gap" | "tex"> = interrupt
      ? ["stroke", "gap", "tex"]
      : [];
    const t0 = Date.now();
    for (;;) {
      if (Date.now() - t0 > 240_000) {
        out.errors.push("4 分钟还没讲完");
        break;
      }
      const st = await state(page);
      if (!st) {
        await sleep(200);
        continue;
      }
      if (st.status === "error") {
        out.errors.push(`页面出错：${st.error}`);
        break;
      }
      if (st.status === "done") {
        break;
      }
      // 你来试：两遍都第一次就答对（或看答案），内容才可比
      if (st.tryIt && !st.tryIt.ok && !st.tryIt.revealed) {
        const ans = await tryAnswer(page);
        const card = page.locator(".tc-try");
        if (st.tryIt.kind === "choice") {
          await card.locator(".tc-options button", { hasText: ans }).click();
        } else if (st.tryIt.kind === "reveal") {
          await card.getByRole("button", { name: /看答案/ }).click();
        } else {
          await card.locator("input").fill(ans);
          await card.getByRole("button", { name: "提交" }).click();
        }
        await sleep(300);
        continue;
      }
      const next = plan[0];
      if (next && st.status === "speaking" && st.step >= 1) {
        plan.shift();
        const where = await pauseWhen(page, phone, next);
        if (where === "作答") {
          plan.unshift(next);
          await sleep(200);
          continue;
        }
        const label = { stroke: "一笔中间", gap: "两句之间", tex: "写公式时" }[
          next
        ];
        if (!where.startsWith("第")) {
          out.stops.push(`${label}：${where}`);
          continue;
        }
        const a = await liveShape(page);
        await sleep(500);
        const b = await liveShape(page);
        const grew = a !== b;
        if (grew) {
          out.errors.push(`${label}打断后板上还在长：${a} → ${b}`);
        }
        if (next === "stroke") {
          // 第一次打断时问一个问题：问答卡插进来，继续时（手机上）折起来
          await page.getByRole("button", { name: "这个数怎么来的？" }).click();
          for (let k = 0; k < 100; k++) {
            const s2 = await state(page);
            if (s2?.qas.length && !s2.qas[s2.qas.length - 1].pending) {
              break;
            }
            await sleep(100);
          }
          await sleep(800);
        }
        await page.screenshot({
          path: path.join(dir, `${interrupt ? "int" : "base"}-${next}.png`),
        });
        await page
          .getByRole("button", { name: phone ? "▶ 继续讲" : "▶ 继续" })
          .click();
        out.stops.push(`${label}：${where}，停住${grew ? "后还在长" : "不动"}`);
        continue;
      }
      await sleep(120);
    }
    for (const k of plan) {
      out.stops.push(
        `${
          { stroke: "一笔中间", gap: "两句之间", tex: "写公式时" }[k]
        }：讲完了也没等到`,
      );
    }
    out.frames = await stopFrames(page);
    if (phone) {
      const cdp = await ctx.newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    }
    await sleep(500);
    await page.screenshot({
      path: path.join(dir, `${interrupt ? "int" : "base"}-done.png`),
    });
    out.sig = await boardSig(page);
  } catch (e) {
    out.errors.push(`脚本出错：${(e as Error).message.slice(0, 300)}`);
  }
  await browser.close();
  return out;
};

const main = async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const all: unknown[] = [];
  let bad = 0;
  for (const mode of MODES) {
    for (const id of IDS) {
      const dir = path.join(OUT, `${id}-${mode}`);
      fs.mkdirSync(dir, { recursive: true });
      const base = await playOnce(id, mode, false, dir, SPEED);
      // 打断那遍放慢到 2 倍速：8 倍速时一笔不到一帧就写完了，抓不到「一笔中间」
      const int = await playOnce(id, mode, true, dir, INT_SPEED);
      const cmp = compareSigs(base.sig, int.sig, mode === "phone");
      const f = int.frames ?? {};
      const errors = [...base.errors, ...int.errors, ...cmp.problems];
      if (Number(f.p95) > 17 || Number(f.over50) > 0) {
        errors.push(
          `帧时间不达标：p95 ${f.p95} ms，超过 50 ms 的 ${f.over50} 帧`,
        );
      }
      if (!base.sig.length) {
        errors.push("没拿到板上的内容");
      }
      const ok = !errors.length;
      bad += ok ? 0 : 1;
      const r = {
        id,
        mode,
        ok,
        elements: base.sig.length,
        matched: cmp.matched,
        shift: cmp.shift,
        stops: int.stops,
        frames: f,
        errors,
      };
      all.push(r);
      console.log(
        `${ok ? "✓" : "✗"} ${id} ${mode} 元素 ${base.sig.length}，配上 ${
          cmp.matched
        }，下移 ${cmp.shift.join("/")}；${int.stops.join("；")}；帧 p95 ${
          f.p95
        } max ${f.max} ${errors.join(" | ")}`,
      );
      fs.writeFileSync(
        path.join(OUT, "results.json"),
        JSON.stringify(all, null, 2),
      );
    }
  }
  console.log(`\n${all.length - bad}/${all.length} 通过`);
  process.exit(bad ? 1 : 0);
};

void main();
