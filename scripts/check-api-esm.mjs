#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * 像 Vercel 那样加载 api/ 的函数，查「本机能跑、线上一启动就崩」的问题：
 * Vercel 把每个 .ts 单独转成 ESM 的 .js（不打包），按 Node ESM 加载。本机的 vite-node / vitest 会自己补
 * 扩展名、给 __dirname 和 require，所以这两类错误在本机测不出（12-18：/api/lesson 在预览上全是 500）。
 *
 * 做法：从 api/*.ts 出发，把引到的 .ts 逐个转成 .js 放进临时目录，用裸 Node：
 *   1. import 每个函数入口；
 *   2. 用仓库里的字体切一个字体小包（woff2 / harfbuzz 的 wasm 在 Node ESM 里要能跑）。
 *
 *   node scripts/check-api-esm.mjs        # 成功退出码 0，失败 1
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(repo, "package.json"));
const esbuild = require("esbuild");
const out = fs.mkdtempSync(path.join(os.tmpdir(), "api-esm-"));
const IMPORT =
  /(?:import|export)\s[^;]*?from\s+["'](\.{1,2}\/[^"']+)["']|import\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g;

const seen = new Set();
const walk = (f) => {
  if (seen.has(f)) {
    return;
  }
  seen.add(f);
  const src = fs.readFileSync(f, "utf8");
  const js = esbuild.transformSync(src, {
    loader: f.endsWith(".tsx") ? "tsx" : "ts",
    format: "esm",
    target: "node22",
  }).code;
  const dst = path.join(out, path.relative(repo, f)).replace(/\.tsx?$/, ".js");
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, js);
  for (const m of src.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(IMPORT)) {
    const spec = m[1] ?? m[2];
    const base = path.normalize(path.join(path.dirname(f), spec));
    const ts = base.replace(/\.js$/, ".ts");
    if (spec.endsWith(".js") && fs.existsSync(ts)) {
      walk(ts);
    } else if (spec.endsWith(".json") && fs.existsSync(base)) {
      const d = path.join(out, path.relative(repo, base));
      fs.mkdirSync(path.dirname(d), { recursive: true });
      fs.copyFileSync(base, d);
    }
  }
};

const entries = fs
  .readdirSync(path.join(repo, "api"))
  .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
for (const f of entries) {
  walk(path.join(repo, "api", f));
}
fs.writeFileSync(path.join(out, "package.json"), '{"type":"module"}');
fs.symlinkSync(path.join(repo, "node_modules"), path.join(out, "node_modules"));
fs.writeFileSync(
  path.join(out, "run.mjs"),
  `import fs from "node:fs";
const bad = [];
for (const e of ${JSON.stringify(entries)}) {
  try {
    await import("./api/" + e.replace(/\\.ts$/, ".js"));
  } catch (err) {
    bad.push(e + ": " + err.name + " " + err.message);
  }
}
try {
  const { subsetBoardFont } = await import("./api/_lib/teacher/fontpack.js");
  const whole = new Uint8Array(fs.readFileSync(process.argv[2]));
  const sub = await subsetBoardFont({ load: async () => whole }, "esm-check", "ABC123");
  if (!sub || sub.length < 100) bad.push("字体小包是空的");
  if (typeof globalThis.__dirname !== "undefined" || typeof globalThis.require !== "undefined") {
    bad.push("留下了全局 __dirname / require");
  }
} catch (err) {
  bad.push("字体小包：" + err.name + " " + err.message);
}
console.log(JSON.stringify({ bad }));
process.exit(bad.length ? 1 : 0);
`,
);
const r = spawnSync(
  process.execPath,
  [
    "run.mjs",
    path.join(
      repo,
      "packages/excalidraw/fonts/Assistant/Assistant-Regular.woff2",
    ),
  ],
  { cwd: out, encoding: "utf8", env: { PATH: process.env.PATH } },
);
fs.rmSync(out, { recursive: true, force: true });
const last = (r.stdout || "").trim().split("\n").pop() || "";
console.log(`${seen.size} 个文件；${last || r.stderr.slice(-500)}`);
process.exit(r.status === 0 ? 0 : 1);
