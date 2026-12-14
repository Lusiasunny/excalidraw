// 讲题实验的自动跑分：node excalidraw-app/teacher-lab/run-lab.mjs <输出目录> [e1|e2|e3|all]
// 前提：本机开发服务器在 http://localhost:3001（BROWSER=none npx vite --port 3001）。
// 两种环境：电脑 1440×900；手机 390×844（DPR 3、触屏）+ CPU 降速 4 倍（近似中端手机）。
// 每次实验重新打开页面，互不影响。结果写 results-<实验>.json，截图写 shots/。
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const OUT = path.resolve(process.argv[2] || "lab-out");
const WHICH = process.argv[3] || "all";
const URL = "http://localhost:3001/teacher-lab.html";
fs.mkdirSync(path.join(OUT, "shots"), { recursive: true });

const ENVS = {
  desk: {
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    throttle: 1,
  },
  phone: {
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    throttle: 4,
  },
};

const browser = await chromium.launch();

const openPage = async (envName) => {
  const env = ENVS[envName];
  const ctx = await browser.newContext({
    viewport: env.viewport,
    deviceScaleFactor: env.deviceScaleFactor,
    isMobile: env.isMobile,
    hasTouch: env.hasTouch,
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log(`  [pageerror] ${e.message}`));
  // 开发服务器的 vite-plugin-html 会把浏览器要的所有 html 都换成 index.html，
  // 这里拦下来，改用 Accept: */* 取实验页（Vite 照样注入 react-refresh 和 client）
  await page.route("**/teacher-lab.html", async (route) => {
    const r = await route.fetch({
      headers: { ...route.request().headers(), accept: "*/*" },
    });
    await route.fulfill({ response: r, contentType: "text/html" });
  });
  await page.goto(URL, { waitUntil: "load" });
  await page.waitForFunction(() => window.lab && window.lab.ready);
  await page.evaluate(() => window.lab.ready().then(() => true));
  // 等字体加载完，免得第一次量字不准
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(800);
  if (env.throttle > 1) {
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: env.throttle });
  }
  return { ctx, page };
};

const shot = (page, name) =>
  page.screenshot({ path: path.join(OUT, "shots", `${name}.png`) });

const save = (name, data) =>
  fs.writeFileSync(
    path.join(OUT, `results-${name}.json`),
    JSON.stringify(data, null, 2),
  );

// ───────────── 实验 1 ─────────────
if (WHICH === "all" || WHICH === "e1") {
  const rows = [];
  for (const envName of ["desk", "phone"]) {
    for (const fig of [
      "geometry",
      "function",
      "force",
      "circuit",
      "apparatus",
    ]) {
      for (const ap of ["A", "B", "C"]) {
        const { ctx, page } = await openPage(envName);
        const planned = await page.evaluate((f) => window.lab.plan1(f), fig);
        await page.evaluate(
          ([f, a]) => {
            window.__run = window.lab.e1(f, a);
          },
          [fig, ap],
        );
        await page.waitForTimeout(
          Math.round(planned * 0.55 * (ENVS[envName].throttle > 1 ? 1.1 : 1)),
        );
        await shot(page, `e1-${envName}-${fig}-${ap}-mid`);
        const r = await page.evaluate(() => window.__run);
        await page.waitForTimeout(300);
        await shot(page, `e1-${envName}-${fig}-${ap}-end`);
        r.env = envName;
        rows.push(r);
        console.log(
          `e1 ${envName} ${fig} ${ap}: ${r.durMs}ms (计划 ${r.plannedMs}) fps ${r.stats.fps} p95 ${r.stats.p95} jank ${r.stats.jank50} upd ${r.updateMsAvg}ms`,
        );
        await ctx.close();
      }
    }
  }
  save("e1", rows);
}

// ───────────── 实验 2 ─────────────
if (WHICH === "all" || WHICH === "e2") {
  const rows = [];
  for (const envName of ["desk", "phone"]) {
    for (const tier of ["T1", "T2", "T3"]) {
      const { ctx, page } = await openPage(envName);
      await page.evaluate((t) => {
        window.__run = window.lab.e2(t);
      }, tier);
      await page.waitForTimeout(tier === "T2" ? 6000 : 1200);
      await shot(page, `e2-${envName}-${tier}-mid`);
      const r = await page.evaluate(() => window.__run);
      await page.waitForTimeout(300);
      await shot(page, `e2-${envName}-${tier}-end`);
      r.env = envName;
      rows.push(r);
      console.log(
        `e2 ${envName} ${tier}: ${r.durMs}ms ${
          r.charsPerSec ?? "-"
        } 字/秒 元素 ${r.elements} fps ${r.stats.fps} p95 ${r.stats.p95} jank ${
          r.stats.jank50
        }`,
      );
      await ctx.close();
    }
  }
  save("e2", rows);
}

// ───────────── 实验 3 ─────────────
if (WHICH === "all" || WHICH === "e3") {
  const rows = [];
  for (const envName of ["desk", "phone"]) {
    for (const ap of ["A", "B"]) {
      for (const interrupt of [false, true]) {
        const { ctx, page } = await openPage(envName);
        await page.evaluate((g) => {
          window.lab.gated = g;
        }, interrupt);
        await page.evaluate(
          ([e, a, i]) => {
            window.__run = window.lab.e3(e, a, i);
          },
          [envName, ap, interrupt],
        );
        const tag = `e3-${envName}-${ap}-${interrupt ? "int" : "plain"}`;
        if (interrupt) {
          for (const mark of ["paused", "qa", "collapsed"]) {
            await page.waitForFunction(
              (m) => window.lab.marks.includes(m),
              mark,
              {
                timeout: 120000,
              },
            );
            await page.waitForTimeout(400);
            await shot(page, `${tag}-${mark}`);
            await page.evaluate((m) => window.lab.release(m), mark);
          }
        }
        const r = await page.evaluate(() => window.__run);
        await page.waitForTimeout(400);
        await shot(page, `${tag}-end`);
        rows.push(r);
        console.log(
          `e3 ${envName} ${ap} ${interrupt ? "打断" : "不打断"}: ${
            r.totalMs
          }ms 暂停延迟 ${r.pauseLatencyMs ?? "-"} 点数 ${
            r.liveLenAtPause ?? "-"
          }→${r.liveLenAfterResume ?? "-"} 重叠 ${r.overlaps.length}`,
        );
        await ctx.close();
      }
    }
  }
  // 打断过和没打断过的最后板书是否一样（按块比相对位置）
  const cmp = [];
  for (const envName of ["desk", "phone"]) {
    for (const ap of ["A", "B"]) {
      const a = rows.find(
        (r) => r.layout === envName && r.approach === ap && !r.interrupted,
      );
      const b = rows.find(
        (r) => r.layout === envName && r.approach === ap && r.interrupted,
      );
      const diff = Object.keys(a.signature).filter(
        (k) => a.signature[k] !== b.signature[k],
      );
      cmp.push({
        env: envName,
        approach: ap,
        sameBlocks: Object.keys(a.signature).length - diff.length,
        diffBlocks: diff,
        tops: { plain: a.blockTops, interrupted: b.blockTops },
      });
    }
  }
  save("e3", { rows, cmp });
  console.log(JSON.stringify(cmp, null, 1));
}

await browser.close();
