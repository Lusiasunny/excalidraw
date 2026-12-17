/**
 * 讲题页自动化测试共用的部分：录好的模型回答、页面状态、帧时间（teacher-ui-e2e.ts、teacher-replay-e2e.ts 用）。
 */
import fs from "node:fs";
import path from "node:path";

import { REFERENCE } from "../board-core/figure/__fixtures__/reference";
import { buildFigure } from "../board-core/figure/index";
import { resolveName } from "../board-core/lesson/marks";
import recognized from "../board-core/lesson/__fixtures__/recognized.json";
import scripts from "../board-core/lesson/__fixtures__/scripts.json";

import type { Fetch } from "../api/_lib/teacher/models";
import type { LessonDoc } from "../board-core/lesson/doc";
import type { Page } from "playwright";

export const BASE = process.env.BASE ?? "http://localhost:3101";
export const PHOTOS = path.resolve(
  process.env.PHOTOS ?? "../../AI带学/讲题版/测试题",
);
export const SPEED = Number(process.env.SPEED ?? 8);

const R = recognized as Record<string, unknown>;
const S = scripts as Record<string, Record<string, string>>;
export const SECRET = "ui-test-secret-0123456789abcdef";
export const env = {
  TEACHER_INVITE_SECRET: SECRET,
  MODEL_BASE_URL: "https://mock.invalid/v1",
  MODEL_API_KEY: "mock",
};

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 录好的模型回答；解题故意等几秒，看「先读题、画图」是否不让学生干等 */
export const fakeModels = (id: string): Fetch =>
  (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const text = (c: unknown) =>
      typeof c === "string"
        ? c
        : (c as { text?: string }[]).map((x) => x.text ?? "").join("");
    const first = text(body.messages[0].content);
    let reply: string;
    if (first.startsWith("这是一张学生拍的")) {
      await sleep(900);
      reply = JSON.stringify(R[id]);
    } else if (first.startsWith("你是初中老师，正在给学生讲")) {
      await sleep(1200);
      reply =
        "说：这一步是把题目给的条件代进去。\n说：你看板上这一行，就是从上一行直接得到的。\n卡：先找题目给的条件\n卡：再代进这一步的式子";
    } else if (first.includes("「你来试」的选择题")) {
      reply = "{}";
    } else if (first.startsWith("下面是一道初中")) {
      await sleep(1500);
      reply = REFERENCE[id].program;
    } else {
      await sleep(body.model === "glm-4.6v" ? 6000 : 3000);
      reply = body.model === "glm-4.6v" ? S["46v"][id] : S.r1[id];
    }
    return Response.json({ choices: [{ message: { content: reply } }] });
  }) as unknown as Fetch;

export const photoFor = (id: string) => {
  const p = path.join(PHOTOS, `${id}-拍照版.jpg`);
  return fs.existsSync(p) ? p : path.join(PHOTOS, `${id}-截图版.png`);
};

export const state = (page: Page) =>
  page.evaluate(() => {
    const t = (
      window as unknown as {
        __teacher?: { player: { getState: () => unknown } };
      }
    ).__teacher;
    return (t?.player.getState() ?? null) as null | {
      status: string;
      step: number;
      steps: string[];
      subtitle: string;
      paused: boolean;
      canAsk: boolean;
      tryIt: null | {
        kind: string;
        options?: string[];
        ok?: boolean;
        revealed?: string;
        tries: number;
      };
      qas: { pending: boolean; card: string[]; error?: string }[];
      error: string | null;
    };
  });

export const tryAnswer = (page: Page) =>
  page.evaluate(() => {
    const t = (
      window as unknown as {
        __teacher?: { player: { doc: { tryIt: { answer: string } } } };
      }
    ).__teacher;
    return t?.player.doc?.tryIt?.answer ?? "";
  });

/** noteMs：多长的帧记下「当时在干什么」（默认 50 ms；查接近 50 ms 的帧时设 FRAME_NOTE_MS） */
export const startFrames = (
  page: Page,
  noteMs = Number(process.env.FRAME_NOTE_MS) || 50,
) =>
  page.evaluate((noteMs) => {
    const w = window as unknown as {
      __frames: number[];
      __framesOn: boolean;
      __slow: string[];
      __teacher?: {
        player: { getState: () => { status: string; step: number } };
      };
    };
    w.__frames = [];
    w.__framesOn = true;
    // 卡顿帧发生时老师在干什么：状态 + 第几步（找 >50 ms 的帧是哪一段代码造成的）
    w.__slow = [];
    let last = performance.now();
    const loop = (t: number) => {
      // 测试在截图（__framesPause）：这几帧不算，截完从下一帧重新量
      if ((w as unknown as { __framesPause?: boolean }).__framesPause) {
        last = t;
        if (w.__framesOn) {
          requestAnimationFrame(loop);
        }
        return;
      }
      if (t - last > noteMs) {
        // v1 是 __teacher，v2 是 __teacher2（状态里没有 status，用字幕的头几个字）
        const v2 = (
          w as unknown as {
            __teacher2?: {
              player: {
                getState: () => {
                  step: number;
                  subtitle?: string;
                  finished?: boolean;
                };
              };
            };
          }
        ).__teacher2?.player.getState();
        const st =
          w.__teacher?.player.getState() ??
          (v2
            ? {
                status:
                  (v2.finished ? "完" : "") + (v2.subtitle ?? "").slice(0, 8),
                step: v2.step,
              }
            : undefined);
        w.__slow.push(
          `${Math.round(t - last)}ms@${st?.status ?? "?"}#${st?.step ?? "?"}`,
        );
      }
      w.__frames.push(t - last);
      last = t;
      if (w.__framesOn) {
        requestAnimationFrame(loop);
      }
    };
    requestAnimationFrame(loop);
    // 长动画帧（Chrome 的 long-animation-frame）：卡的那一帧时间花在哪段脚本、还是花在绘制上
    const lw = window as unknown as { __loaf: string[] };
    lw.__loaf = [];
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries() as unknown as Array<{
          duration: number;
          startTime: number;
          renderStart: number;
          styleAndLayoutStart: number;
          scripts: Array<{
            duration: number;
            invoker: string;
            sourceFunctionName: string;
            sourceURL: string;
          }>;
        }>) {
          if (e.duration <= noteMs) {
            continue;
          }
          const render = e.renderStart
            ? Math.round(e.startTime + e.duration - e.renderStart)
            : 0;
          const top = [...e.scripts]
            .sort((a, b) => b.duration - a.duration)
            .slice(0, 2)
            .map(
              (x) =>
                `${x.invoker}/${x.sourceFunctionName || "?"}@${
                  (x.sourceURL.split("/").pop() ?? "").split("?")[0]
                } ${Math.round(x.duration)}ms`,
            )
            .join("；");
          lw.__loaf.push(
            `${Math.round(e.duration)}ms（绘制 ${render}ms）${top}`,
          );
        }
      }).observe({ type: "long-animation-frame", buffered: false });
    } catch {
      // 不支持就算了
    }
  }, noteMs);

export const stopFrames = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as {
      __frames: number[];
      __framesOn: boolean;
      __slow: string[];
    };
    w.__framesOn = false;
    const d = w.__frames.slice(1).sort((a, b) => a - b);
    const pct = (p: number) =>
      Math.round(d[Math.min(d.length - 1, Math.floor(d.length * p))] * 10) / 10;
    return {
      frames: d.length,
      p50: pct(0.5),
      p95: pct(0.95),
      max: Math.round(d[d.length - 1] ?? 0),
      over50: d.filter((x) => x > 50).length,
      slow: w.__slow.join(" "),
      loaf:
        (window as unknown as { __loaf?: string[] }).__loaf?.join(" | ") ?? "",
      tex: performance
        .getEntriesByName("teacher:tex")
        .map((x) => Math.round(x.duration))
        .join(","),
    };
  });

/** 答案里必须出现的关键内容（和实验 solve2.mjs 同一张表） */
export const ANSWER_MUST: Record<string, string[][]> = {
  M1: [["-2"], ["-3"], ["(1,-4)"], ["-1<x<3"]],
  M2: [["4.8", "24/5", "\\frac{24}{5}"]],
  M3: [
    [
      "-1/2x+2",
      "-½x+2",
      "-0.5x+2",
      "-x/2+2",
      "-\\frac{1}{2}x+2",
      "-\\frac12x+2",
    ],
    ["4"],
    ["2"],
  ],
  M4: [["6"], ["3√3", "3\\sqrt{3}", "3sqrt3", "\\sqrt{27}"]],
  P1: [["15"]],
  P2: [["竖直向下"], ["垂直于斜面", "垂直斜面"]],
  P3: [["2v"], ["20ω", "20"]],
  P4: [["倒立"], ["缩小"], ["实像"], ["60"], ["70"], ["照相机"]],
  C1: [
    ["酒精灯"],
    ["集气瓶"],
    ["2kmno4"],
    ["k2mno4"],
    ["mno2"],
    ["导管"],
    ["倒吸"],
  ],
  C2: [["caco3"], ["2hcl"], ["cacl2"], ["液封", "逸出"], ["浑浊"], ["ca(oh)2"]],
};

export const normAnswer = (s: string) =>
  String(s)
    .replace(/\\[dt]frac/g, "\\frac")
    .replace(/\\(text|mathrm|ce)\{([^{}]*)\}/g, "$2")
    .replace(/\\(text|mathrm)\{([^{}]*)\}/g, "$2")
    .replace(/[{}]/g, "")
    .replace(/\$/g, "")
    .replace(/_\{?(\d)\}?/g, "$1")
    .replace(/\\left|\\right/g, "")
    .replace(/\s+/g, "")
    .replace(/[−–]/g, "-")
    .replace(/[₀-₉]/g, (d) => String(d.charCodeAt(0) - 0x2080))
    .replace(/[（]/g, "(")
    .replace(/[）]/g, ")")
    .replace(/[，]/g, ",")
    .replace(/Ω|\\omega|\\Omega/g, "ω")
    .toLowerCase();

/** 讲解脚本的答案里，标准答案的要点命中了几个（和 teacher-live.ts 同一个判法） */
export const answerHits = (id: string, answers: string[]) => {
  const all = normAnswer(answers.join(" | "));
  const hits = (ANSWER_MUST[id] ?? []).map((alts) =>
    alts.some((a) => all.includes(normAnswer(a))),
  );
  return {
    ok: hits.every(Boolean),
    hit: hits.filter(Boolean).length,
    of: hits.length,
  };
};

/**
 * 每道题图上要标出来的东西（《测试方案》boardNeeds 里能机器判的部分）：每一项是几个可选的
 * 「名字」或「名字:动作」，讲解里任何一句标到了就算；「图:文字」是图程序里要有这段文字。
 * 名字按 resolveName 对到图上的锚点（△AOB 写成 △OAB 也算）。
 */
export const NEED_MARKS: Record<string, string[][]> = {
  M1: [["A"], ["B"], ["D"], ["x轴下方"]],
  M2: [["AB:荧光"], ["CD"]],
  M3: [["△AOB"], ["P"]],
  M4: [["∠ACB:直角"]],
  P1: [
    ["OA", "阻力臂"],
    ["OB", "动力臂"],
    ["O", "支点"],
  ],
  P2: [["垂直:直角"], ["图:第1步"]],
  P3: [["电流方向:箭头"], ["R1", "V"]],
  P4: [
    ["f", "2f"],
    ["蜡烛", "物距", "20cm"],
  ],
  C1: [["棉花", "试管口"], ["倒吸:箭头"]],
  C2: [["长颈漏斗下端"], ["气体流向:箭头"]],
};

export const marksHit = (
  id: string,
  doc: Pick<LessonDoc, "figure" | "script">,
) => {
  const fig = doc.figure.program
    ? buildFigure(doc.figure.program, { labels: doc.figure.labels })
    : null;
  const anchors = fig?.anchors ?? {};
  const got = doc.script.steps.flatMap((s) => s.beats.flatMap((b) => b.marks));
  const need = NEED_MARKS[id] ?? [];
  const missing: string[] = [];
  for (const alts of need) {
    const ok = alts.some((alt) => {
      const [name, act] = alt.split(":");
      if (name === "图") {
        return doc.figure.program.includes(act);
      }
      const key = anchors[name] ? name : resolveName(name, anchors);
      return (
        !!key &&
        got.some(
          (g) =>
            (g.on === key || anchors[g.on] === anchors[key]) &&
            (!act || g.act === act),
        )
      );
    });
    if (!ok) {
      missing.push(alts.join("/"));
    }
  }
  return { hit: need.length - missing.length, of: need.length, missing };
};

/** 图注对上了没有：下标当数字（R₁ = R1），「0-100 cm」算有 cm */
export const labelMissing = (want: string[], got: string[]) => {
  const n = (s: string) =>
    s
      .replace(/[₀-₉]/g, (d) => String(d.charCodeAt(0) - 0x2080))
      .replace(/\s+/g, "")
      .toLowerCase();
  const have = got.map(n);
  return want.filter((w) => {
    const x = n(w);
    return !have.some(
      (h) =>
        h === x ||
        (/^[a-z]{2,}$/.test(x) &&
          new RegExp(`(^|[^a-z])${x}($|[^a-z])`).test(h)),
    );
  });
};

/** 识题的字符差异（编辑距离 / 标准题干长度）：去掉空白、标点和全半角差别，不算图注 */
export const textDiff = (got: string, want: string) => {
  const n = (s: string) =>
    s
      .normalize("NFKC")
      .replace(/[\s，。、；：？！,.;:?!“”"'（）()【】[\]—–\-·]/g, "")
      .replace(/²/g, "2")
      .replace(/−/g, "")
      .toLowerCase();
  const a = [...n(got)];
  const b = [...n(want)];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return b.length ? prev[b.length] / b.length : 0;
};
