/**
 * 全流程测试第 16 条（《测试方案》5.2）：对部署好的站点手动跑一次夜间的学习报告和复盘，只处理自动化测试的
 * 学生（e2e- 开头），复盘写到测试白板 teacher-review-e2e；再用每个学生的邀请口令读回报告，检查里面有这道题、
 * 打断的那一步、提问原话、「你来试」的对错和用时。
 *
 *   vercel env run -- node node_modules/vite-node/vite-node.mjs scripts/teacher-report-e2e.ts \
 *     <站点> <界面测试（LIVE=1）的 results.json>
 *
 * 钥匙只从本机文件读（~/.config/openlabs/model.env、mcp_keys.env、vscode_access_key），不打印。
 * 站点是预览部署（*.vercel.app）时，请求加 x-vercel-trusted-oidc-idp-token 过登录保护
 * （VERCEL_OIDC_TOKEN 由 vercel env run 给，只加在这个站点的请求上）。
 */
/* eslint-disable no-console */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { parseKeys } from "../api/_lib/auth";
import { signInvite } from "../api/_lib/teacher/invite";

import { missingFacts, run } from "./learning-report.mjs";

const [site, resultsFile] = process.argv.slice(2).filter((a) => a !== "--");
if (!site || !resultsFile) {
  console.error("用法见文件头");
  process.exit(2);
}
const SITE = site.replace(/\/$/, "");
const dir = path.join(os.homedir(), ".config/openlabs");

/** KEY=VALUE 一行一个；不打印 */
const readEnv = (file: string) => {
  const out: Record<string, string> = {};
  for (const line of fs
    .readFileSync(path.join(dir, file), "utf8")
    .split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m) {
      out[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
  return out;
};
const model = readEnv("model.env");
const mcpKey = parseKeys(readEnv("mcp_keys.env").MCP_KEYS).find(
  (k) => k.client === "claude",
)?.key;
const secret = fs
  .readFileSync(path.join(dir, "vscode_access_key"), "utf8")
  .trim();
if (!mcpKey || !model.MODEL_API_KEY || !secret) {
  console.error("本机缺 claude 的 MCP 钥匙、模型钥匙或邀请密钥");
  process.exit(2);
}

const oidc = process.env.VERCEL_OIDC_TOKEN;
const origin = new URL(SITE).origin;
const fetchImpl = (async (url: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers);
  if (oidc && SITE.includes(".vercel.app") && new URL(url).origin === origin) {
    headers.set("x-vercel-trusted-oidc-idp-token", oidc);
  }
  return fetch(url, { ...init, headers });
}) as typeof fetch;

interface UiResult {
  id: string;
  mode: string;
  student?: string;
  qa?: string;
  tryIt?: string;
}
interface Fact {
  title: string;
  interrupts: { step: number; title: string; questions: string[] }[];
  tries: { answered: boolean; firstOk: boolean; firstSec: number | null }[];
}

const main = async () => {
  const ui = (
    JSON.parse(fs.readFileSync(resultsFile, "utf8")) as UiResult[]
  ).filter((r) => r.student?.startsWith("e2e-"));
  const t0 = Date.now();
  const r = await run({
    env: {
      MCP_URL: `${SITE}/api/mcp`,
      MCP_KEY: mcpKey,
      MODEL_BASE_URL: model.MODEL_BASE_URL,
      MODEL_API_KEY: model.MODEL_API_KEY,
      MODEL_EXTRA_BODY: model.MODEL_EXTRA_BODY,
      TEACHER_REPORT_MODEL: "glm-4.5-air,glm-4.5-flash",
      TEACHER_STUDENTS: "^e2e-",
      REVIEW_BOARD: "teacher-review-e2e",
    },
    fetchImpl,
  });
  console.log(
    `报告：${r.students} 个测试学生，模型写的 ${
      r.byModel
    } 份；复盘 ${JSON.stringify(r.review)}；${(
      (Date.now() - t0) /
      1000
    ).toFixed(1)}s`,
  );
  for (const w of r.warnings) {
    console.log(`注意：${w}`);
  }

  let bad = 0;
  for (const u of ui) {
    const res = await fetchImpl(`${SITE}/api/lesson`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        op: "report",
        invite: signInvite(u.student!, secret),
      }),
    });
    const j = (await res.json()) as {
      report: null | {
        text: string;
        facts: { source: string; lessons: Fact[]; today: unknown };
      };
    };
    const errs: string[] = [];
    const rep = j.report;
    if (!rep) {
      errs.push("没有报告");
    } else {
      const lessons = rep.facts.lessons ?? [];
      if (!lessons.length) {
        errs.push("报告里没有这道题");
      }
      // 界面测试在第 2 步打断，点的是「为什么可以这样？」
      const stop = lessons
        .flatMap((l) => l.interrupts)
        .find((i) => i.questions.includes("为什么可以这样？"));
      if (!stop) {
        errs.push("没记到打断和提问");
      }
      if (u.tryIt && !lessons.some((l) => l.tries.length)) {
        errs.push("没记到「你来试」");
      }
      const miss = missingFacts(rep.text, rep.facts as never);
      if (miss.length) {
        errs.push(`报告文字漏了 ${miss.length} 项`);
      }
      if (!rep.text.includes("为什么可以这样")) {
        errs.push("报告文字里没有提问原话");
      }
    }
    bad += errs.length ? 1 : 0;
    console.log(
      `${errs.length ? "✗" : "✓"} ${u.id} ${u.mode} ${
        rep ? `（${rep.facts.source}）` : ""
      }${errs.join("；")}`,
    );
  }
  console.log(`\n${ui.length - bad}/${ui.length} 份报告合格`);
  process.exit(bad ? 1 : 0);
};

void main();
