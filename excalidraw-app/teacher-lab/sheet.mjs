import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
const [dir, out, filter] = process.argv.slice(2);
const files = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith(".svg") && (!filter || new RegExp(filter).test(f)))
  .sort();
const cells = files
  .map(
    (f) =>
      `<div style="display:inline-block;margin:8px;border:1px solid #ccc;vertical-align:top"><div style="font:12px sans-serif;background:#eee">${f}</div>${fs.readFileSync(
        path.join(dir, f),
        "utf8",
      )}</div>`,
  )
  .join("");
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1500, height: 900 } });
await p.setContent(`<html><body style="margin:0">${cells}</body></html>`);
await p.screenshot({ path: out, fullPage: true });
await b.close();
