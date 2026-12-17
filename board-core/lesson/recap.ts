/**
 * 一道题的答题报告（v2 文档 14 页）：数字全由程序从提问记录、讲到哪了、作答对照里算，不让模型编。
 * 「发现」只在规则命中时出：同一个错 ≥ 2 次、同一步问 ≥ 2 次、看了答案。不写「粗心」「基础差」这类评价。
 */
import { matchWork } from "./work.js";

import type { LessonDoc } from "./doc.js";
import type { Pitfall } from "./script.js";
import type { WorkLine } from "./work.js";

/** 和 api/_lib/teacher/store.ts 的 AskRecord 一样（这里只要用到的字段） */
export interface RecapAsk {
  kind: "you" | "teacher";
  lesson: string;
  step: number;
  q: string;
  a: string;
  t: number;
  said?: string;
  ok?: boolean | null;
  tries?: number;
  ms?: number;
  hint?: boolean;
  via?: "after" | "circle" | "interrupt";
  circled?: string;
  understood?: boolean;
}

export interface RecapProgress {
  finished: boolean;
  ms: number;
  step: number;
  steps: number;
}

export interface RecapEvent {
  kind: "tq" | "you";
  text: string;
  /** 只有老师问你：kid = 她答的；ok = 对错 */
  parts: { t: string; kind?: "kid" | "bad" | "hand" }[];
}

export interface Recap {
  ms: number | null;
  finished: boolean;
  tq: { n: number; first: number; hinted: number; revealed: number };
  you: { n: number; where: string };
  work: { n: number; ok: number; bad: WorkLine[]; note: string } | null;
  steps: { n: string; title: string; events: RecapEvent[] }[];
  findings: string[];
  keys: { title: string; body: string; label: "关键" | "易错" }[];
  tags: string[];
}

const secs = (ms?: number) =>
  typeof ms === "number" ? ` · ${Math.max(1, Math.round(ms / 1000))} 秒` : "";

const norm = (s: string) =>
  s
    .replace(/\s+/g, "")
    .replace(/[，。．,]/g, "")
    .replace(/＝/g, "=")
    .toLowerCase();

/** 她答的 / 写的和某个常见错的错答案一样 */
const hitPitfall = (said: string, pfs: Pitfall[]) => {
  const s = norm(said);
  return (
    pfs.find((p) => {
      const w = norm(p.wrong);
      return !!w && (s === w || s.endsWith(`=${w}`));
    }) ?? null
  );
};

export const fmtDuration = (ms: number) => {
  const s = Math.max(1, Math.round(ms / 1000));
  return s >= 60
    ? { a: Math.floor(s / 60), au: "分", b: s % 60, bu: "秒" }
    : { a: s, au: "秒", b: null, bu: "" };
};

export const recapOf = (
  doc: LessonDoc,
  asks: RecapAsk[],
  prog: RecapProgress | null,
): Recap => {
  const mine = asks
    .filter((a) => a.lesson === doc.id)
    .sort((a, b) => a.t - b.t);
  const tqs = mine.filter((a) => a.kind === "teacher");
  const yous = mine.filter((a) => a.kind === "you");
  const steps = doc.script.steps;
  const pfs = doc.script.pitfalls ?? [];

  // 作答对照
  const workLines = (doc.problem.work ?? []).map((w) => w.text);
  const wl = workLines.length ? matchWork(workLines, doc.script) : [];
  const bad = wl.filter((w) => w.mark === "bad");
  const work = wl.length
    ? {
        n: wl.length,
        ok: wl.filter((w) => w.mark === "ok").length,
        bad,
        note: bad.length
          ? bad
              .map(
                (w) =>
                  `第 ${w.i + 1} 行${
                    w.qty && w.expect
                      ? `的 ${w.qty} 应该是 ${w.expect}`
                      : "不对"
                  }`,
              )
              .join("；")
          : "都对了",
      }
    : null;

  // 老师问你
  const first = tqs.filter((a) => a.ok === true && (a.tries ?? 1) <= 1).length;
  const revealed = tqs.filter((a) => a.ok === false).length;
  const hinted = tqs.filter(
    (a) => a.ok === true && ((a.tries ?? 1) > 1 || a.hint),
  ).length;

  // 你问：在哪几步
  const byStep = new Map<string, number>();
  for (const a of yous) {
    const k =
      a.via === "after"
        ? `讲完后问第 ${a.step} 步`
        : a.step === 0
        ? "读题时"
        : `第 ${a.step} 步`;
    byStep.set(k, (byStep.get(k) ?? 0) + 1);
  }
  const where = [...byStep.entries()]
    .map(([k, n]) => `${k} ${n} 次`)
    .join("，");

  // 一步一步看
  const title = (i: number) => (i === 0 ? "读题" : steps[i - 1]?.title ?? "");
  const timeline: Recap["steps"] = [];
  for (let i = 0; i <= steps.length; i++) {
    const events: RecapEvent[] = [];
    for (const a of mine.filter((x) => x.step === i)) {
      if (a.kind === "teacher") {
        const said = a.said || "（写在板上）";
        const tries = a.tries ?? 1;
        const parts: RecapEvent["parts"] = [{ t: `老师问「${a.q}」，` }];
        if (a.ok === false) {
          parts.push({ t: "你点了看答案，答案是 " }, { t: a.a, kind: "hand" });
        } else if (tries > 1) {
          parts.push(
            { t: `答了 ${tries} 次，最后答 ` },
            { t: said, kind: "kid" },
            { t: ` ✓${a.hint ? "（看了提示）" : ""}${secs(a.ms)}` },
          );
        } else {
          parts.push(
            { t: "你答 " },
            { t: said, kind: "kid" },
            { t: ` ✓${a.hint ? "（看了提示）" : ""}${secs(a.ms)}` },
          );
        }
        events.push({
          kind: "tq",
          text: parts.map((p) => p.t).join(""),
          parts,
        });
      } else {
        const parts: RecapEvent["parts"] =
          a.via === "circle" && a.circled
            ? [
                { t: "你圈了 " },
                { t: a.circled, kind: "hand" },
                { t: `，问：${a.q}` },
              ]
            : [{ t: `${a.via === "after" ? "讲完后你问" : "你问"}：${a.q}` }];
        events.push({
          kind: "you",
          text: parts.map((p) => p.t).join(""),
          parts,
        });
      }
    }
    timeline.push({ n: i === 0 ? "读" : String(i), title: title(i), events });
  }

  // 发现
  const findings: string[] = [];
  const wrongTq = tqs.filter((a) => a.ok === false || (a.tries ?? 1) > 1);
  for (const w of bad) {
    const same = wrongTq.find((a) => w.step !== null && a.step === w.step);
    if (same) {
      findings.push(
        `同一个地方错了两次：你的作答第 ${w.i + 1} 行和第 ${
          same.step
        } 步老师问你时的回答，都在这一步。`,
      );
      break;
    }
  }
  for (const [k, n] of byStep) {
    if (n >= 2) {
      findings.push(`${k}问了 ${n} 次，可以回看这一步，或者做一道同类题。`);
    }
  }
  for (const a of tqs.filter((x) => x.ok === false)) {
    findings.push(`「${a.q}」这一问看了答案，建议做一道同类题再练一次。`);
  }

  // 要记住的：关键卡 + 真的犯了的易错
  const keys: Recap["keys"] = [];
  for (const st of steps) {
    for (const b of st.beats) {
      if (b.key && !keys.some((k) => k.title === b.key!.t)) {
        keys.push({ title: b.key.t, body: b.key.d, label: "关键" });
      }
    }
  }
  const madeMistake = bad.length > 0 || wrongTq.length > 0;
  if (madeMistake) {
    const hit = new Set<Pitfall>();
    for (const a of wrongTq) {
      const p = a.said ? hitPitfall(a.said, pfs) : null;
      if (p) {
        hit.add(p);
      }
    }
    for (const w of bad) {
      const p = hitPitfall(w.text, pfs);
      if (p) {
        hit.add(p);
      }
    }
    const list = hit.size ? [...hit] : pfs.slice(0, 1);
    for (const p of list) {
      keys.push({ title: p.name, body: p.rule, label: "易错" });
    }
    if (!list.length && doc.script.pitfall) {
      keys.push({ title: doc.script.pitfall, body: "", label: "易错" });
    }
  }

  const tags = [
    doc.problem.subject,
    ...keys.filter((k) => k.label === "关键").map((k) => k.title),
  ].slice(0, 4);

  return {
    ms: prog?.ms ?? null,
    finished: prog?.finished ?? false,
    tq: { n: tqs.length, first, hinted, revealed },
    you: { n: yous.length, where },
    work,
    steps: timeline,
    findings: findings.slice(0, 2),
    keys,
    tags,
  };
};

/** 这道题用的方法：最后一张不是「易错」的关键卡的标题 */
export const methodOf = (script: {
  steps: { beats: { key?: { t: string } }[] }[];
}) => {
  const keys = script.steps
    .flatMap((s) => s.beats.flatMap((b) => (b.key ? [b.key.t.trim()] : [])))
    .filter((t) => t && !/^(易错|别|注意|小心)/.test(t));
  const m = keys.pop();
  return m ? m.slice(0, 12) : undefined;
};
