/**
 * 你问认步骤的测试集（v2 完成标准 4：50 问认对 ≥ 90%）。
 *
 *   node node_modules/vite-node/vite-node.mjs scripts/teacher-identify-eval.ts [rules|model|dump]
 *
 * rules：只跑服务端第 1–3 层（说了第几步、关键词），认不出放当前步——这就是不调模型时的结果。
 * model：走 api/lesson.ts 的 op=ask 全流程（第 4 层是模型回答里的「步：n」），读回来的 step；
 *        模型地址和钥匙从 ~/.config/openlabs/model.env 读（不打印），一次约 50 问。
 * dump：打印每道题解析后的步骤标题和词，写测试集时对照用。
 *
 * 测试集：board-core/lesson/__fixtures__/identify-50.json；脚本：scripts-v2.json 的 r1。
 */
/* eslint-disable no-console */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import problems from "../board-core/lesson/__fixtures__/problems.json";
import scriptsV2 from "../board-core/lesson/__fixtures__/scripts-v2.json";
import set from "../board-core/lesson/__fixtures__/identify-50.json";
import {
  identifyStep,
  stepFromWords,
  tokensOf,
} from "../board-core/lesson/identify";
import { finishScript, stepTextsOf } from "../board-core/lesson/lesson2";
import { parseScript } from "../board-core/lesson/script";

type Id = keyof typeof problems;

interface Item {
  id: string;
  cur: number;
  fin: boolean;
  q: string;
  exp: number;
}

const mode = process.argv[2] ?? "rules";
const why = process.argv.includes("--why");
const items = process.argv.includes("--holdout")
  ? (set as unknown as { holdout: Item[] }).holdout
  : (set as { items: Item[] }).items;

const scriptOf = (id: string) => {
  const raw = (scriptsV2.r1 as Record<string, string>)[id];
  const text = problems[id as Id].text;
  const s = parseScript(raw);
  finishScript(s, text);
  return { script: s, text };
};

if (mode === "dump") {
  for (const id of Object.keys(problems)) {
    const { script, text } = scriptOf(id);
    console.log(`\n${id} ${text.slice(0, 40)}`);
    for (const st of stepTextsOf(script, text)) {
      console.log(
        `  ${st.step} ${st.title} | 词 ${st.words.join("、")} | 写 ${st.lines
          .slice(0, 4)
          .join(" / ")
          .slice(0, 120)}`,
      );
    }
  }
  process.exit(0);
}

const report = (
  rows: { it: Item; got: number; how: string; ms?: number }[],
) => {
  let ok = 0;
  const byHow: Record<string, [number, number]> = {};
  for (const r of rows) {
    const good = r.got === r.it.exp;
    ok += good ? 1 : 0;
    const h = (byHow[r.how] ??= [0, 0]);
    h[0] += good ? 1 : 0;
    h[1]++;
    if (!good) {
      console.log(
        `  ✗ ${r.it.id} 当前${r.it.cur}${r.it.fin ? "（讲完）" : ""}「${
          r.it.q
        }」应 ${r.it.exp} 得 ${r.got}（${r.how}）`,
      );
    }
  }
  console.log(
    `\n${mode}：${ok}/${rows.length} = ${((ok / rows.length) * 100).toFixed(
      0,
    )}%`,
  );
  for (const [h, [a, n]] of Object.entries(byHow)) {
    console.log(`  ${h}：${a}/${n}`);
  }
};

const rules = () => {
  const rows = items.map((it) => {
    const { script, text } = scriptOf(it.id);
    const f = identifyStep({
      question: it.q,
      steps: stepTextsOf(script, text),
      current: it.cur,
      finished: it.fin,
    });
    const got = f?.step ?? it.cur;
    if (why && got !== it.exp) {
      const w = stepFromWords(it.q, stepTextsOf(script, text), it.cur, it.fin);
      console.log(
        `  ? ${it.id}「${it.q}」${tokensOf(it.q).join(" ")} → ${w.scores
          .map((x) => `${x.step}:${x.score.toFixed(1)}`)
          .join(" ")}`,
      );
    }
    return { it, got, how: f?.how ?? "current" };
  });
  report(rows);
};

const loadEnv = (file: string) => {
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !process.env[m[1]]) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
};

const model = async () => {
  loadEnv(path.join(os.homedir(), ".config/openlabs/model.env"));
  if (!process.env.MODEL_BASE_URL || !process.env.MODEL_API_KEY) {
    console.error("model.env 里没有模型地址或钥匙");
    process.exit(1);
  }
  const { handle } = await import("../api/lesson");
  const { memoryTeacherStore } = await import("../api/_lib/teacher/store");
  const { signInvite } = await import("../api/_lib/teacher/invite");
  const crypto = await import("node:crypto");
  // 本地临时口令：只在这个进程里签、验邀请
  const secret = crypto.randomBytes(24).toString("hex");
  const env = {
    VSCODE_ACCESS_KEY: secret,
    MODEL_BASE_URL: process.env.MODEL_BASE_URL,
    MODEL_API_KEY: process.env.MODEL_API_KEY,
    MODEL_EXTRA_BODY: process.env.MODEL_EXTRA_BODY,
    TEACHER_ASK_MODELS: process.env.TEACHER_ASK_MODELS,
  };
  const store = memoryTeacherStore();
  const student = "e2e-identify";
  const invite = signInvite(student, secret);
  const saved = new Set<string>();
  const rows: { it: Item; got: number; how: string; ms?: number }[] = [];
  // 全部问模型（看第 4 层自己多准）用 --all；默认和线上一样：规则认出来就不看模型说的步
  const all = process.argv.includes("--all");
  for (const [i, it] of items.entries()) {
    const { script, text } = scriptOf(it.id);
    const f = identifyStep({
      question: it.q,
      steps: stepTextsOf(script, text),
      current: it.cur,
      finished: it.fin,
    });
    if (f && !all) {
      rows.push({ it, got: f.step, how: f.how });
      continue;
    }
    // 题号只能是 12 位小写字母和数字
    const lesson = `eidentify${it.id.toLowerCase()}`.padEnd(12, "0");
    if (!saved.has(lesson)) {
      saved.add(lesson);
      const p = problems[it.id as Id];
      await store.saveLesson(
        student,
        {
          id: lesson,
          createdAt: Date.now(),
          subject: "数学",
          title: p.text.slice(0, 40),
          confidence: "verified",
        },
        {
          id: lesson,
          v: 2,
          student,
          createdAt: Date.now(),
          problem: {
            subject: "数学",
            text: p.text,
            figure: null,
          },
          figure: {
            program: "",
            how: "none",
            labels: [],
            errors: [],
            checks: [],
          },
          script,
          tryIt: null,
          confidence: "verified",
          passed: [],
          issues: [],
          models: { solve: "fixture" },
          timings: {},
          notes: [],
        },
      );
    }
    const t0 = Date.now();
    const res = await handle(
      new Request("https://x.test/api/lesson", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          op: "ask",
          invite,
          lesson,
          step: it.cur,
          finished: it.fin,
          question: it.q,
        }),
      }),
      { store, env },
    );
    const b = (await res.json().catch(() => ({}))) as {
      step?: number;
      how?: string;
      model?: string;
    };
    const got = res.ok ? b.step ?? -1 : -1;
    const how = res.ok ? `${b.how}·${b.model}` : `http${res.status}`;
    rows.push({ it, got, how, ms: Date.now() - t0 });
    console.log(
      `  ${i + 1} ${got === it.exp ? "✓" : "✗"} ${it.id} 应 ${
        it.exp
      } 得 ${got}（${how}，${((Date.now() - t0) / 1000).toFixed(0)}s）`,
    );
  }
  report(rows);
};

if (mode === "rules") {
  rules();
} else if (mode === "model") {
  await model();
} else {
  console.error("模式：rules | model | dump");
  process.exit(1);
}
