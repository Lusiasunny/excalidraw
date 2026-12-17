/**
 * Vercel 上 api/ 的函数按 Node ESM 加载：相对路径的 import 必须写扩展名（.js），否则函数一启动就崩
 * （ERR_MODULE_NOT_FOUND）。本机 vite-node / vitest 会自己补扩展名，测不出来，所以这里把 api/*.ts
 * 引到的所有文件走一遍，查每个相对 import 都带扩展名、文件真的在。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const IMPORT =
  /(?:import|export)\s[^;]*?from\s+["'](\.{1,2}\/[^"']+)["']|import\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g;

const resolve = (from: string, spec: string) => {
  const base = path.normalize(path.join(path.dirname(from), spec));
  if (spec.endsWith(".js")) {
    for (const c of [
      `${base.slice(0, -3)}.ts`,
      `${base.slice(0, -3)}.tsx`,
      base,
    ]) {
      if (fs.existsSync(c)) {
        return c;
      }
    }
  }
  if (spec.endsWith(".json") && fs.existsSync(base)) {
    return base;
  }
  return null;
};

describe("api/ 的 import", () => {
  it("相对路径都带扩展名，Vercel 上能加载", () => {
    const seen = new Set<string>();
    const bad: string[] = [];
    const walk = (f: string) => {
      if (seen.has(f)) {
        return;
      }
      seen.add(f);
      const src = fs
        .readFileSync(f, "utf8")
        // 注释里引用的写法不算（woff2.ts 的说明里就抄了一句坏的）
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1")
        .replace(/import\s+type\s[^;]*;/g, "");
      for (const m of src.matchAll(IMPORT)) {
        const spec = m[1] ?? m[2];
        const r = resolve(f, spec);
        if (!r) {
          bad.push(`${path.relative(ROOT, f)} → ${spec}`);
        } else if (/\.tsx?$/.test(r)) {
          walk(r);
        }
      }
    };
    for (const f of fs.readdirSync(path.join(ROOT, "api"))) {
      if (f.endsWith(".ts") && !f.endsWith(".test.ts")) {
        walk(path.join(ROOT, "api", f));
      }
    }
    expect(seen.size).toBeGreaterThan(20);
    expect(bad).toEqual([]);
  });
  it("像 Vercel 那样逐个转成 ESM、用裸 Node 加载每个函数并切一个字体小包（scripts/check-api-esm.mjs）", () => {
    const r = spawnSync(
      process.execPath,
      [path.join(ROOT, "scripts/check-api-esm.mjs")],
      { encoding: "utf8" },
    );
    expect(r.stdout + r.stderr).toContain('{"bad":[]}');
    expect(r.status).toBe(0);
  }, 60_000);
});
