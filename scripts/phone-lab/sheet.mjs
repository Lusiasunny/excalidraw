#!/usr/bin/env node
/**
 * 拼对照表：每块板一张，上面桌面原图，下面 6 列手机整板（基线 + 五种方案），列头写指标。
 *
 *   node scripts/phone-lab/sheet.mjs <run.ts 的输出目录> <桌面 json 目录（已截图）> [--boards H1,H2]
 *
 * 读 <输出目录>/_results.json 和 <板>-<方案>.full.png、<桌面目录>/<板>-desktop.full.png，
 * 写 <输出目录>/对照-<板>.png。
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(
  path.join(path.resolve(here, "../.."), "package.json"),
);
const { chromium } = require("playwright");

const args = process.argv.slice(2);
const [out, desk] = args.filter((a) => !a.startsWith("--"));
const bi = args.indexOf("--boards");
const results = JSON.parse(
  readFileSync(path.join(out, "_results.json"), "utf8"),
);
const SCHEMES = ["base", "R", "J1", "J2", "L", "E"];
const NAMES = {
  base: "0 一列排开",
  R: "R 规则",
  J1: "J1 Jev 逐块",
  J2: "J2 Jev 选模板",
  L: "L 聊天模型",
  E: "E ELK",
};
const boards =
  bi >= 0
    ? args[bi + 1].split(",")
    : [...new Set(results.rows.map((r) => r.board))];

const browser = await chromium.launch();
try {
  for (const board of boards) {
    const img = (f) => (existsSync(f) ? pathToFileURL(f).href : "");
    const cols = SCHEMES.map((s) => {
      const r = results.rows.find((x) => x.board === board && x.scheme === s);
      const m = r
        ? `硬伤 ${r.hard} · ${r.screens} 屏 · 弯 ${r.bends} · 交叉 ${
            r.crossings
          } · 引用 ${r.refs}${
            r.notesTotal ? ` · 便签挂错 ${r.noteMiss}/${r.notesTotal}` : ""
          }`
        : "没有结果";
      return `<div class="col"><div class="h"><b>${
        NAMES[s]
      }</b><br>${m}</div><img src="${img(
        path.join(out, `${board}-${s}.full.png`),
      )}"></div>`;
    }).join("");
    const html = `<!doctype html><meta charset="utf-8"><style>
      body{margin:0;padding:16px;font:14px -apple-system,"PingFang SC",sans-serif;background:#f4f4f5;width:${
        6 * 391 + 16
      }px}
      h1{font-size:22px;margin:0 0 8px} .desk{background:#fff;border:1px solid #ddd;margin-bottom:12px;text-align:center}
      .desk img{max-width:100%;max-height:900px} .row{display:flex;gap:16px;align-items:flex-start}
      .col{width:375px;background:#fff;border:1px solid #ddd} .h{padding:6px 8px;border-bottom:1px solid #eee;min-height:40px;line-height:1.4}
      .col img{width:375px;display:block}
    </style><h1>${board} · 桌面原图（上）和手机 375 px（下）</h1>
    <div class="desk"><img src="${img(
      path.join(desk, `${board}-desktop.full.png`),
    )}"></div>
    <div class="row">${cols}</div>`;
    const file = path.join(out, `_sheet-${board}.html`);
    writeFileSync(file, html);
    const page = await browser.newPage({
      viewport: { width: 6 * 391 + 48, height: 800 },
    });
    await page.goto(pathToFileURL(file).href);
    await page.waitForLoadState("load");
    await page.screenshot({
      path: path.join(out, `对照-${board}.png`),
      fullPage: true,
    });
    await page.close();
    // eslint-disable-next-line no-console
    console.log(`拼好 对照-${board}.png`);
  }
} finally {
  await browser.close();
}
