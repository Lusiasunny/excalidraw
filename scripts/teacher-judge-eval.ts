/**
 * 判答的测试集（v2 完成标准 5：对的判错 ≤ 2%，错的判对 ≤ 5%）。
 *
 *   node node_modules/vite-node/vite-node.mjs scripts/teacher-judge-eval.ts [rules|model|dump]
 *
 * rules：只跑规则（board-core/lesson/judge.ts）。规则判不了（null）时页面给提示、不算对，
 *        所以「对的判不了」也记进「对的没判对」里，单独列数。
 * model：走 api/lesson.ts 的 op=judge 全流程（规则判不了才问模型），模型地址和钥匙从
 *        ~/.config/openlabs/model.env 读（不打印）。
 * dump：打印每道题每一问的问题、答案、同义写法和错候选，写测试集时对照用。
 *
 * 测试集：board-core/lesson/__fixtures__/judge-set.json；脚本：scripts-v2.json 的 r1。
 */
/* eslint-disable no-console */
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

import problems from "../board-core/lesson/__fixtures__/problems.json";
import scriptsV2 from "../board-core/lesson/__fixtures__/scripts-v2.json";
import set from "../board-core/lesson/__fixtures__/judge-set.json";
import { isGiveUp, judgeAnswer } from "../board-core/lesson/judge";
import { finishScript } from "../board-core/lesson/lesson2";
import { parseScript } from "../board-core/lesson/script";

import type { Ask, Script } from "../board-core/lesson/script";

type Id = keyof typeof problems;

interface Item {
  id: string;
  /** 第几步（0 = 读题的「要求什么」） */
  step: number;
  /** 这一步第几问（0 起） */
  k?: number;
  input: string;
  /** 这个回答该判对还是判错 */
  ok: boolean;
}

const mode = process.argv[2] ?? "rules";
const items = (set as { items: Item[] }).items;

const scriptOf = (id: string) => {
  const raw = (scriptsV2.r1 as Record<string, string>)[id];
  const text = problems[id as Id].text;
  const s = parseScript(raw);
  finishScript(s, text);
  return { script: s, text };
};

const asksOf = (s: Script, step: number): Ask[] =>
  step <= 0
    ? s.readAsk
      ? [s.readAsk]
      : []
    : (s.steps[step - 1]?.beats ?? [])
        .map((b) => b.ask)
        .filter((a): a is Ask => !!a);

if (mode === "dump") {
  for (const id of Object.keys(problems)) {
    const { script } = scriptOf(id);
    console.log(
      `\n${id} 错候选：${(script.pitfalls ?? [])
        .map((p) => `${p.name}→${p.wrong}`)
        .join("；")}`,
    );
    for (let n = 0; n <= script.steps.length; n++) {
      asksOf(script, n).forEach((a, k) =>
        console.log(
          `  ${n}.${k} 问 ${a.q} ｜ 答 ${a.a} ｜ 也对 ${a.alts.join("、")}`,
        ),
      );
    }
  }
  process.exit(0);
}

interface Row {
  it: Item;
  got: boolean | null;
  how: string;
}

const report = (rows: Row[]) => {
  const right = rows.filter((r) => r.it.ok);
  const wrong = rows.filter((r) => !r.it.ok);
  const rightMiss = right.filter((r) => r.got === false);
  const rightNull = right.filter((r) => r.got === null);
  const wrongPass = wrong.filter((r) => r.got === true);
  const wrongNull = wrong.filter((r) => r.got === null);
  for (const r of [...rightMiss, ...rightNull, ...wrongPass]) {
    const ask = asksOf(scriptOf(r.it.id).script, r.it.step)[r.it.k ?? 0];
    console.log(
      `  ${r.it.ok ? "对→" : "错→"}${
        r.got === null ? "判不了" : r.got ? "判对" : "判错"
      } ${r.it.id} ${r.it.step}.${r.it.k ?? 0}「${r.it.input}」答案「${
        ask?.a
      }」（${r.how}）`,
    );
  }
  const pct = (a: number, b: number) =>
    `${((a / Math.max(1, b)) * 100).toFixed(1)}%`;
  console.log(
    `\n${mode}：对的 ${right.length} 个，判错 ${rightMiss.length}（${pct(
      rightMiss.length,
      right.length,
    )}），判不了 ${rightNull.length}（${pct(rightNull.length, right.length)}）`,
  );
  console.log(
    `${mode}：错的 ${wrong.length} 个，判对 ${wrongPass.length}（${pct(
      wrongPass.length,
      wrong.length,
    )}），判不了 ${wrongNull.length}（${pct(wrongNull.length, wrong.length)}）`,
  );
};

const rules = () => {
  const rows: Row[] = items.map((it) => {
    const { script } = scriptOf(it.id);
    const ask = asksOf(script, it.step)[it.k ?? 0];
    if (!ask) {
      throw new Error(`没有这一问：${it.id} ${it.step}.${it.k ?? 0}`);
    }
    const j = judgeAnswer(ask, it.input, script.pitfalls ?? []);
    if (j.ok === null && isGiveUp(it.input)) {
      return { it, got: false, how: "giveup" };
    }
    return { it, got: j.ok, how: j.ok === null ? "null" : j.how };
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
  const secret = crypto.randomBytes(24).toString("hex");
  const env = {
    VSCODE_ACCESS_KEY: secret,
    MODEL_BASE_URL: process.env.MODEL_BASE_URL,
    MODEL_API_KEY: process.env.MODEL_API_KEY,
    MODEL_EXTRA_BODY: process.env.MODEL_EXTRA_BODY,
    TEACHER_ASK_MODELS: process.env.TEACHER_ASK_MODELS,
  };
  const store = memoryTeacherStore();
  const student = "e2e-judge";
  const invite = signInvite(student, secret);
  const saved = new Set<string>();
  const rows: Row[] = [];
  for (const [i, it] of items.entries()) {
    const { script, text } = scriptOf(it.id);
    const ask = asksOf(script, it.step)[it.k ?? 0];
    // 规则判得了的不调模型（和线上一样）
    const j = judgeAnswer(ask, it.input, script.pitfalls ?? []);
    if (j.ok !== null || isGiveUp(it.input)) {
      rows.push({
        it,
        got: j.ok ?? false,
        how: j.ok === null ? "giveup" : j.how,
      });
      continue;
    }
    const lesson = `ejudge${it.id.toLowerCase()}`.padEnd(12, "0");
    if (!saved.has(lesson)) {
      saved.add(lesson);
      await store.saveLesson(
        student,
        {
          id: lesson,
          createdAt: Date.now(),
          subject: "数学",
          title: text.slice(0, 40),
          confidence: "verified",
        },
        {
          id: lesson,
          v: 2,
          student,
          createdAt: Date.now(),
          problem: { subject: "数学", text, figure: null },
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
          op: "judge",
          invite,
          lesson,
          step: it.step,
          q: ask.q,
          input: it.input,
        }),
      }),
      { store, env },
    );
    const b = (await res.json().catch(() => ({}))) as {
      ok?: boolean | null;
      how?: string;
      model?: string;
    };
    const got = res.ok ? b.ok ?? null : null;
    const how = res.ok ? `${b.how}·${b.model ?? ""}` : `http${res.status}`;
    rows.push({ it, got, how });
    console.log(
      `  ${i + 1} ${got === it.ok ? "✓" : "✗"} ${it.id}「${
        it.input
      }」→ ${got}（${how}，${((Date.now() - t0) / 1000).toFixed(0)}s）`,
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
