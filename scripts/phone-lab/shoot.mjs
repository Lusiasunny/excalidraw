#!/usr/bin/env node
/**
 * 手机排版的截图脚本（五个会话共用同一个，保证截图条件一样）。
 *
 *   node scripts/phone-lab/shoot.mjs <目录> [--app http://localhost:3001/] [--desktop]
 *
 * --desktop：截桌面原图（desktop.ts 写出来的 json），只截整块板，宽度按板的宽度。
 *
 * 目录里每个 *.json（run.ts 写出来的 {board, scheme, items}；_ 开头的跳过）截两张图，放在同一目录：
 * - <名字>.png：375×812、两倍像素密度，手机上打开白板的第一屏（带 Excalidraw 的手机界面）；
 * - <名字>.full.png：整块板从头到尾（只读模式，去掉工具栏和对话按钮）。
 *
 * 用的是真的白板页面：拦下页面对 /api/board 的请求，直接返回这些条目，所以截到的就是
 * 浏览器里 convertToExcalidrawElements 画出来的样子（字体、箭头绑定、标签位置都是真的）。
 * 需要本机开着 Vite（yarn start 或 npx vite --port 3001）。不连云端机器、不改线上白板。
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const require = createRequire(path.join(repo, "package.json"));
const { chromium } = require("playwright");

const args = process.argv.slice(2);
const dir = args.find((a) => !a.startsWith("--"));
const appArg = args.indexOf("--app");
const APP = appArg >= 0 ? args[appArg + 1] : "http://localhost:3001/";
const DESKTOP = args.includes("--desktop");
if (!dir || !existsSync(dir)) {
  console.error(
    "用法：node scripts/phone-lab/shoot.mjs <放 json 的目录> [--app URL]",
  );
  process.exit(2);
}

const files = readdirSync(dir)
  .filter((f) => f.endsWith(".json") && !f.startsWith("_"))
  .sort();
if (!files.length) {
  console.error(`${dir} 里没有 .json`);
  process.exit(2);
}

/** 手机界面顶部的菜单按钮大约 60 px 高：第一屏让内容从它下面开始 */
const TOP_UI = 64;

const browser = await chromium.launch();
try {
  for (const f of files) {
    const data = JSON.parse(readFileSync(path.join(dir, f), "utf8"));
    const items = data.items ?? [];
    const base = path.join(dir, f.replace(/\.json$/, ""));
    const right = Math.max(...items.map((i) => (i.x ?? 0) + (i.w ?? 0)), 0);
    const width = DESKTOP ? Math.max(900, Math.ceil(right + 48)) : 375;
    const context = await browser.newContext(
      DESKTOP
        ? { viewport: { width, height: 900 }, deviceScaleFactor: 1 }
        : {
            viewport: { width: 375, height: 812 },
            deviceScaleFactor: 2,
            isMobile: true,
            hasTouch: true,
          },
    );
    await context.route("**/api/board?**", (route) => {
      const since = new URL(route.request().url()).searchParams.get("since");
      if (since === "1") {
        return route.fulfill({ status: 204 });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: "phone-lab",
          version: 1,
          mode: "document",
          nextSeq: items.length + 1,
          items,
        }),
      });
    });
    await context.route("**/api/chat", (route) =>
      route.fulfill({ status: 503, body: "{}" }),
    );
    const page = await context.newPage();
    // layout=original：白板在手机宽度下默认会按方案 R 重排（phoneView.ts），截图要原样画方案的结果
    await page.goto(`${APP}?board=phone-lab&layout=original`);
    await page.waitForFunction(() => window.h?.app?.state, null, {
      timeout: 30000,
    });
    // 等所有条目都画出来（箭头没有起止点时不画，所以只等非箭头条目）
    const ids = items
      .filter((i) => i.type !== "arrow")
      .map((i) => `mcp_${i.id}`);
    await page.waitForFunction(
      (want) => {
        const have = new Set(
          (window.h.elements ?? [])
            .filter((e) => !e.isDeleted)
            .map((e) => e.id),
        );
        return want.every((id) => have.has(id));
      },
      ids,
      { timeout: 15000, polling: 100 },
    );
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(600);

    const show = async (topOffset) => {
      await page.evaluate(
        (y) =>
          window.h.setState({
            scrollX: 0,
            scrollY: y,
            zoom: { value: 1 },
          }),
        topOffset,
      );
      await page.waitForTimeout(400);
    };

    // 第一屏：和手机上打开白板时一样（带界面）。桌面原图只要整块板
    if (!DESKTOP) {
      await show(TOP_UI);
      await page.screenshot({ path: `${base}.png` });
    }

    // 整块板：只读模式，去掉对话按钮，视口拉长到内容的高度
    const bottom = Math.max(812, ...items.map((i) => (i.y ?? 0) + (i.h ?? 0)));
    await page.addStyleTag({ content: ".board-chat{display:none!important}" });
    await page.evaluate(() =>
      window.h.setState({ viewModeEnabled: true, zenModeEnabled: true }),
    );
    await page.setViewportSize({
      width,
      height: Math.ceil(bottom + TOP_UI + 24),
    });
    await show(TOP_UI);
    await page.screenshot({ path: `${base}.full.png` });
    await context.close();
    // eslint-disable-next-line no-console
    console.log(
      `截好了 ${path.basename(base)}（${items.length} 个条目，高 ${Math.round(
        bottom,
      )} px）`,
    );
  }
} finally {
  await browser.close();
}
