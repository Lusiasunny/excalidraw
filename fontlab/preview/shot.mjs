// Chromium 截图样张：node preview/shot.mjs 0.1  →  preview/0.1.png（整页）+ 96px / 20px 两张局部
// 另外在页面里用 canvas 量每个字的宽度，和 preview/advances.json（check.py 从 hmtx 导出）对比，
// 宽度对不上 = 该字掉回了系统字体。
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const version = process.argv[2] ?? "0.1";
const adv = JSON.parse(readFileSync(join(here, "advances.json"), "utf8"));

const browser = await chromium.launch({ args: ["--allow-file-access-from-files"] });
const page = await browser.newPage({ viewport: { width: 1800, height: 1000 }, deviceScaleFactor: 1 });
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("requestfailed", (r) => errors.push("requestfailed " + r.url()));
await page.goto(pathToFileURL(join(here, "specimen.html")).href);
await page.evaluate(() => document.fonts.ready);

const res = await page.evaluate(async (adv) => {
  const faces = [...document.fonts].map((f) => `${f.family}:${f.status}`);
  await document.fonts.load('100px "PebbleTest"');
  const c = document.createElement("canvas").getContext("2d");
  c.font = '1000px "PebbleTest", "Courier New", monospace';
  const bad = [];
  for (const [ch, w] of Object.entries(adv)) {
    const m = c.measureText(ch).width;
    if (Math.abs(m - w) > 0.5) bad.push(`${JSON.stringify(ch)} measured ${m} expected ${w}`);
  }
  // 样张里用 Pebble 渲染的文字，有没有字体里没有的字符（会掉回系统字体）
  const text = [...document.querySelectorAll(".f")].map((e) => e.textContent).join("");
  const notInFont = [...new Set(text)].filter((ch) => !/\s/.test(ch) && !(ch in adv));
  return { faces, checked: Object.keys(adv).length, bad, notInFont };
}, adv);

console.log("font faces:", res.faces.join(", "));
console.log(`width check: ${res.checked} chars, mismatches: ${res.bad.length}`);
console.log(`specimen chars not in font: ${JSON.stringify(res.notInFont)}`);
for (const b of res.bad) console.log("  ", b);
if (errors.length) console.log("page errors:", errors);

await page.screenshot({ path: join(here, `${version}.png`), fullPage: true });
await page.locator("#s96").screenshot({ path: join(here, `${version}-96.png`) });
await page.locator("#s20").screenshot({ path: join(here, `${version}-20.png`) });
await page.locator("#detail").screenshot({ path: join(here, `${version}-detail.png`) });
const extra = [];
if (await page.locator("#s36").count()) {
  await page.locator("#s36").screenshot({ path: join(here, `${version}-36.png`) });
  extra.push(`${version}-36.png`);
  // 高分屏（2 倍像素）再截一张 36px，细节看得更清楚
  const hi = await browser.newPage({ viewport: { width: 1800, height: 1000 }, deviceScaleFactor: 2 });
  await hi.goto(pathToFileURL(join(here, "specimen.html")).href);
  await hi.evaluate(() => document.fonts.ready);
  await hi.locator("#s36").screenshot({ path: join(here, `${version}-36@2x.png`) });
  extra.push(`${version}-36@2x.png`);
}
console.log(`screenshots -> preview/${version}.png, ${version}-96.png, ${version}-20.png, ${version}-detail.png ${extra.join(" ")}`);
await browser.close();
