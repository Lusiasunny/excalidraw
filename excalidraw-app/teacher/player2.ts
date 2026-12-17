/**
 * 讲题 v2 的播放器：脚本 → 板子上写字、画图、出卡片，老师同时说话（v2 文档 4 节 08–13 页、5 节）。
 *
 * - 读题：题目、图、作答先上板；老师用自己的话说条件，说到哪个条件，题干那几个字划线、图上同时标；
 *   「求什么」红圈圈出来；出一张老师问你「这道题要求什么」，答对了才往下讲。
 * - 讲解：一步一个小标题，式子一个字一个字写；讲到「键」出关键卡，讲到「问」停下来问（老师问你）。
 * - 你问：老师不停，写完这句再答；认出问的是哪一步，镜头移过去，在那一步下面插一张你问卡，逐字写回答，
 *   然后「回到第 N 步」（点了或 5 秒后自动回去）。讲完以后再问，同样放回那一步。
 * - 暂停：只有点暂停才停；点输入框、拿起画笔都不停。
 * - 问答模式：每一步先问，答了再写；学生写的式子用蓝色的学生字、打勾。
 */
import { identifyStep } from "../../board-core/lesson/identify";
import { isGiveUp, judgeAnswer } from "../../board-core/lesson/judge";
import { handText } from "../../board-core/lesson/hand";
import {
  locateSpan,
  readSay,
  splitProblem,
  stepTextsOf,
} from "../../board-core/lesson/lesson2";
import { layersMentioned } from "../../board-core/lesson/marks";
import { askedQty, matchWork } from "../../board-core/lesson/work";
import { qaAsk } from "../../board-core/lesson/qa";
import { recheckStep } from "../../board-core/lesson/recheck";

import { takesAsAnswer } from "../../board-core/lesson/question";

import { api, ApiError } from "./api";
import { loadFontPack } from "./font";
import { Ctl } from "./board";
import { C } from "./stage";

import type { EventLog } from "./api";
import type { NoteData, Stage } from "./stage";
import type {
  LessonDoc,
  LessonFigure,
  PlanStreamEvent,
  Recognized,
} from "../../board-core/lesson/doc";
import type { EventKind } from "../../board-core/lesson/events";
import type { Ask, Pitfall } from "../../board-core/lesson/script";

export type SpeakResult = "done" | "cancelled";

export interface Voice {
  rate: number;
  muted: boolean;
  speak(text: string): Promise<SpeakResult>;
  cancel(): void;
  /** 下一句先准备着（第 2 层声音边说这一句边合成下一句） */
  prepare?(text: string): void;
}

export type Phase =
  | "reading"
  | "planning"
  | "teaching"
  | "waiting"
  | "done"
  | "error";

export interface PlayState {
  phase: Phase;
  planText: string;
  subtitle: string;
  talking: boolean;
  /** 顶上的一句（老师看到你的问题了……） */
  chip: string;
  /** 输入框上面的快捷按钮 */
  quick: string[];
  placeholder: string;
  /** 「回到第 N 步」 */
  backTo: number | null;
  step: number;
  steps: string[];
  paused: boolean;
  follow: boolean;
  penOut: boolean;
  finished: boolean;
  /** 讲完卡上的一行小字 */
  stats: { ms: number; asks: number; tq: number; tqOk: number };
  error: string | null;
  lessonId: string | null;
  confidence: string | null;
  /** 网断了（第 21 页）：老师停在这一笔，连上接着写 */
  offline: boolean;
  /** 开始等备课的时间（等太久给「换个老师」） */
  planSince: number | null;
}

export interface PlayerOpts {
  stage: Stage;
  voice: Voice;
  log: EventLog;
  problem: Recognized;
  photo: string | null;
  mode: "teach" | "qa";
  /** 讲到关键处停下来问我（设置里能关） */
  stopAsk: boolean;
  /** 先看看我写的作答 */
  checkWork: boolean;
  /**
   * 打开讲过的题：from 之前的步直接画出来（不说话、不等回答），从第 from 步接着讲；
   * review = 讲完了的题，整块板直接显示讲完的样子（回看）
   */
  start?: { from: number; review: boolean };
  /** 这道题以前的提问记录：回看、接着听时把卡片放回原来那一步 */
  past?: PastAsk[];
}

export interface PastAsk {
  id: string;
  kind: "you" | "teacher";
  step: number;
  q: string;
  a: string;
  said?: string;
  ok?: boolean | null;
  circled?: string;
  understood?: boolean;
}

interface Pending {
  text: string;
  circle: { x: number; y: number; w: number; h: number } | null;
  circled: string;
  guess: { step: number; how: "circle" | "mention" | "words" } | null;
  reply: Promise<Awaited<ReturnType<typeof api.ask>> | null>;
  t: number;
  /** 没问成时服务端给的原因 */
  err?: string;
}

class Leave extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const HINT = "提示一下";
const IMG = "\u0000img:";
const GIVEUP = "不会，讲给我听";

export class Player2 {
  private s: PlayState;
  private listeners = new Set<() => void>();
  private stage: Stage;
  private voice: Voice;
  private log: EventLog;
  private problem: Recognized;
  private text: string;
  private doc: LessonDoc | null = null;
  private font: string | null = null;
  private docWaiters: Array<{
    res: (d: LessonDoc) => void;
    rej: (e: Error) => void;
  }> = [];
  private planError: Error | null = null;
  private figShown = false;
  private figTask: Promise<void> = Promise.resolve();
  private pending: Pending[] = [];
  private answerWaiter: ((s: string) => void) | null = null;
  private handling = false;
  private destroyed = false;
  private t0 = Date.now();
  private current = 0;
  private wrongs: { step: number; pitfall: Pitfall | null; said: string }[] =
    [];
  private lastEqId: string | null = null;
  private subtitleBefore = "";
  private backTimer = 0;
  private idleTimer = 0;
  /** 快进中（接着听、回看前面的步） */
  private fast = false;
  private startedRes: () => void = () => {};
  /** 快进完、开始真讲（或回看画完）时 resolve */
  readonly started = new Promise<void>((r) => {
    this.startedRes = r;
  });

  constructor(private o: PlayerOpts) {
    this.stage = o.stage;
    this.voice = o.voice;
    this.log = o.log;
    this.problem = o.problem;
    this.text = handText(o.problem.text);
    this.s = {
      phase: "reading",
      planText: "",
      subtitle: "",
      talking: false,
      chip: "",
      quick: [],
      placeholder: "想问什么，打字就行",
      backTo: null,
      step: 0,
      steps: [],
      paused: false,
      follow: true,
      penOut: false,
      finished: false,
      stats: { ms: 0, asks: 0, tq: 0, tqOk: 0 },
      error: null,
      lessonId: null,
      confidence: null,
      offline: false,
      planSince: null,
    };
    window.addEventListener("offline", this.onOffline);
    window.addEventListener("online", this.onOnline);
  }

  // ── 给界面的状态 ──

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getState = () => this.s;

  private set(p: Partial<PlayState>) {
    this.s = { ...this.s, ...p };
    this.listeners.forEach((f) => f());
  }

  setFollow(follow: boolean, penOut: boolean) {
    this.set({ follow, penOut });
  }

  private event(
    kind: EventKind,
    data?: Record<string, string | number | boolean>,
    step?: number,
  ) {
    this.log.add({
      kind,
      lesson: this.doc?.id,
      step: step ?? this.current,
      data,
    });
  }

  // ── 备课结果 ──

  onPlanEvent(e: PlanStreamEvent) {
    if (e.type === "status") {
      this.set({ planText: e.text });
    } else if (e.type === "figure") {
      this.showFigure(e.figure);
    } else if (e.type === "done") {
      this.setLesson(e.lesson, e.font);
    } else if (e.type === "error") {
      this.planError = new Error(e.message);
      this.docWaiters.splice(0).forEach((w) => w.rej(this.planError!));
    }
  }

  setLesson(doc: LessonDoc, font: string | null) {
    this.doc = doc;
    this.font = font;
    void loadFontPack(font);
    this.set({
      lessonId: doc.id,
      steps: doc.script.steps.map((s) => s.title),
      confidence: doc.confidence,
    });
    this.showFigure(doc.figure);
    this.docWaiters.splice(0).forEach((w) => w.res(doc));
  }

  private ready(): Promise<LessonDoc> {
    if (this.doc) {
      return Promise.resolve(this.doc);
    }
    if (this.planError) {
      return Promise.reject(this.planError);
    }
    return new Promise((res, rej) => this.docWaiters.push({ res, rej }));
  }

  private showFigure(fig: LessonFigure) {
    if (this.figShown || this.destroyed || !this.stage.block("r-prob")) {
      this.queuedFig = fig;
      return;
    }
    this.figShown = true;
    this.figTask = this.stage
      .addFigure(fig, this.o.photo)
      .catch(() => {})
      .then(() =>
        this.stage.addWork((this.problem.work ?? []).map((w) => w.text)),
      );
  }

  private queuedFig: LessonFigure | null = null;

  // ── 说话 ──

  /** 说一句：字幕同时出；停着的时候说到一半被打断，继续时整句重说 */
  async say(text: string, ctl: Ctl = this.stage.ctl) {
    if (!text || this.fast) {
      return;
    }
    for (;;) {
      await ctl.gate();
      this.set({ subtitle: text, talking: true });
      const r = await this.voice.speak(text);
      this.set({ talking: false });
      if (this.destroyed) {
        throw new Leave();
      }
      if (r === "done") {
        return;
      }
      if (!this.s.paused || ctl !== this.stage.ctl) {
        return;
      }
    }
  }

  /** 下一句先准备着（只有第 2 层声音用得上） */
  private ahead(text: string | undefined) {
    if (text && !this.fast) {
      this.voice.prepare?.(text);
    }
  }

  // ── 主流程 ──

  async run() {
    try {
      this.stage.rate = this.voice.rate;
      const st = this.o.start;
      if (st && this.doc) {
        this.fast = true;
        this.stage.ctl.instant = true;
      }
      this.stage.addReadHead();
      const doc0 = this.doc;
      const keep = doc0 ? this.keepSpans(doc0) : [];
      await this.stage.addProblem(this.text, keep, this.fast);
      if (this.queuedFig) {
        const f = this.queuedFig;
        this.queuedFig = null;
        this.showFigure(f);
      } else if (!this.figShown) {
        void this.stage.addWork((this.problem.work ?? []).map((w) => w.text));
      }
      if (!this.doc) {
        await this.readAloud();
      }
      if (!this.doc) {
        this.set({ phase: "planning", planSince: Date.now() });
      }
      const doc = await this.ready();
      this.set({ planSince: null });
      this.event("lesson_start", {
        replay: !!this.o.start,
        subject: doc.problem.subject,
        v: 2,
        mode: this.o.mode,
      });
      await this.figTask;
      this.set({ phase: "teaching" });
      if (doc.confidence === "unsure") {
        await this.say("这道题我算了两遍，结果对不上。讲完请对一下答案。");
      }
      await this.readConditions(doc);
      for (let i = 0; i < doc.script.steps.length; i++) {
        if (this.fast && st && !st.review && i + 1 >= st.from) {
          await this.endFast(doc, i + 1);
        }
        await this.doStep(doc, i);
      }
      await this.finale(doc);
      if (this.fast) {
        await this.endFast(doc, null);
      }
      this.startedRes();
    } catch (e) {
      if (e instanceof Leave || this.destroyed) {
        return;
      }
      const msg =
        e instanceof ApiError || e instanceof Error
          ? e.message
          : "出错了，再试一次";
      this.set({ phase: "error", error: msg });
    }
  }

  /** 快进结束：把以前问过的卡片放回原来那一步，镜头去接着讲的地方 */
  private async endFast(doc: LessonDoc, from: number | null) {
    const upto = from === null ? Infinity : from;
    for (const a of this.o.past ?? []) {
      if (a.kind !== "you" || a.step >= upto) {
        continue;
      }
      const note = this.stage.addNote(
        Math.min(a.step, doc.script.steps.length),
        {
          t: "you",
          q: a.q,
          circled: a.circled,
          a: a.a,
          state: "done",
          mark:
            a.understood === true
              ? "got"
              : a.understood === false
              ? "not"
              : undefined,
        },
      );
      note.el!.dataset.ask = a.id;
      this.set({ stats: { ...this.s.stats, asks: this.s.stats.asks + 1 } });
    }
    this.stage.ctl.instant = false;
    this.stage.penOff();
    this.fast = false;
    this.t0 = Date.now();
    this.startedRes();
    if (from !== null) {
      const last = this.stage.lastOf(from - 1);
      if (last) {
        await this.stage.look(last.id, true);
      }
      await this.say(`我们接着讲第 ${from} 步。`);
    } else {
      void this.stage.overview(0).then((ok) => {
        if (!ok) {
          this.stage.toTop().catch(() => {});
        }
      });
    }
  }

  /** 以前这一问的记录（快进时卡片里写当时的回答） */
  private pastTq(step: number, q: string) {
    return (this.o.past ?? []).find(
      (a) => a.kind === "teacher" && a.step === step && a.q === q,
    );
  }

  /** 读题时要划线的条件：折行时不拆开 */
  private keepSpans(doc: LessonDoc): [number, number][] {
    return (doc.script.read ?? [])
      .map((r) => locateSpan(this.text, r.text))
      .filter((x): x is [number, number] => !!x);
  }

  /** 备课还没好：先把题读一遍（按句读，题号不读），同时问她「你也想想」 */
  private async readAloud() {
    await this.say("我们先来读题。");
    const sentences = this.problem.text
      .replace(/^\s*\d+[.．、]\s*/, "")
      .split(/(?<=[。；？！?;])|\n/)
      .map((s) => s.replace(/^\s*[(（]\d+[)）]\s*/, "").trim())
      .filter((s) => s && !/^第\s*\d+\s*题图$/.test(s));
    for (const s of sentences) {
      if (this.doc) {
        break;
      }
      await this.say(handText(s));
    }
    if (!this.doc) {
      await this.say("趁我想的这会儿，你也想想：题目给了哪些条件？");
    }
  }

  /** 读题：一个条件一个条件说，题干划线 + 图上标；红圈圈出要求的；问「要求什么」；看作答 */
  private async readConditions(doc: LessonDoc) {
    const reads = doc.script.read ?? [];
    this.current = 0;
    if (reads.length) {
      await this.say("我们把题目给的条件一个一个找出来。");
    }
    for (const r of reads) {
      await this.safePoint();
      const span = locateSpan(this.text, r.text);
      const draw = (async () => {
        if (span) {
          await this.stage.underline(span[0], span[1]);
        }
        for (const m of r.marks) {
          await this.stage.markFigure(m);
        }
      })();
      const saying = this.say(readSay(r));
      const k = reads.indexOf(r);
      this.ahead(reads[k + 1] ? readSay(reads[k + 1]) : undefined);
      await Promise.all([saying, draw]);
    }
    // 要求的：红圈
    const { asks } = splitProblem(this.text);
    for (const a of asks.slice(0, 3)) {
      const span = locateSpan(this.text, a.replace(/^[(（]\d[)）]\s*/, ""));
      if (span) {
        await this.stage.ringSpan(span[0], span[1]);
      }
    }
    if (doc.script.readAsk) {
      await this.askLoop(0, doc.script.readAsk);
    }
    // 先看看我写的作答：逐行打 ✓ 或 ?
    const work = (this.problem.work ?? []).map((w) => w.text);
    if (this.o.checkWork && work.length) {
      const res = matchWork(work, doc.script);
      for (const w of res) {
        if (w.mark) {
          await this.stage.markWork(w.i, w.mark === "ok");
        }
      }
      if (res.some((w) => w.mark === "bad")) {
        await this.say(
          "你的作答我看了：打勾的对了，打问号的那行，讲到那一步再说。",
        );
        for (const w of res.filter((x) => x.mark === "bad")) {
          this.wrongs.push({ step: w.step ?? 0, pitfall: null, said: w.text });
        }
      } else if (res.some((w) => w.mark === "ok")) {
        await this.say("你的作答我看了，打勾的都对。");
      }
    }
    await this.safePoint();
    if (doc.script.steps.length) {
      await this.say("好，开始第 1 步。");
    }
  }

  private async doStep(doc: LessonDoc, i: number) {
    const st = doc.script.steps[i];
    const step = i + 1;
    this.current = step;
    this.set({ step });
    this.event("step_start", undefined, step);
    await this.stage.addHead(step, st.title);
    // 问答模式：老师只问不讲。没问到的「写」先攒着，问完、她答对了再一起写
    let pending: string[] = [];
    let asked = false;
    for (let j = 0; j < st.beats.length; j++) {
      const b = st.beats[j];
      await this.safePoint();
      const layers = layersMentioned(
        [b.say, ...b.write].join(" "),
        this.stage.pendingLayers(),
      );
      if (layers.length) {
        await this.stage.drawLayers(layers);
      }
      if (this.o.mode === "qa") {
        for (const m of b.marks) {
          await this.stage.markFigure(m);
        }
        if (b.ask) {
          await this.askLoop(step, b.ask, [...pending, ...b.write]);
          pending = [];
          asked = true;
        } else {
          pending.push(...b.write);
        }
        if (b.key) {
          this.stage.addNote(step, { t: "key", title: b.key.t, body: b.key.d });
        }
        continue;
      }
      const writes = (async () => {
        for (const m of b.marks) {
          await this.stage.markFigure(m);
        }
        for (const w of b.write) {
          const blk = await this.stage.addEq(step, w);
          this.lastEqId = blk.id;
        }
      })();
      const saying = this.say(b.say);
      this.ahead(
        b.key ? `${b.key.t}：${b.key.d}` : b.ask?.q ?? st.beats[j + 1]?.say,
      );
      await Promise.all([saying, writes]);
      if (b.key) {
        this.stage.addNote(step, { t: "key", title: b.key.t, body: b.key.d });
        await this.say(`${b.key.t}：${b.key.d}`);
      }
      if (b.ask) {
        await this.safePoint();
        await this.askLoop(step, b.ask);
      }
    }
    if (pending.length) {
      // 这一步最后几行没问到：能造一个「X 等于多少？你来算」就让她算，造不出来老师写
      const made = asked ? null : qaAsk(st);
      await this.safePoint();
      if (made) {
        await this.askLoop(step, made, pending);
      } else {
        if (!this.fast) {
          await this.say("这一步老师写给你看。");
        }
        for (const w of pending) {
          const blk = await this.stage.addEq(step, w);
          this.lastEqId = blk.id;
        }
      }
    }
    await this.safePoint();
  }

  // ── 老师问你 ──

  /** 等她回答（输入框、快捷按钮、写在板上）；老师看上一句时她又发的一句，直接当这次的回答 */
  private waitAnswer(): Promise<string> {
    const early = this.early;
    if (early) {
      this.early = null;
      return Promise.resolve(early);
    }
    return new Promise((res) => {
      this.answerWaiter = res;
    });
  }

  /** 老师在看上一句回答（判答、说「再想想」）时她又发来的回答 */
  private early: string | null = null;
  /** 上一句回答（连点两下发送的同一句不算第二次） */
  private lastSaid = "";

  /** 正在等她回答的那一问（测试、以后的界面用） */
  asking: Ask | null = null;

  private async askLoop(step: number, ask: Ask, qaWrites?: string[]) {
    const doc = this.doc!;
    if (this.fast) {
      const rec = this.pastTq(step, ask.q);
      this.stage.addNote(step, {
        t: "tq",
        q: ask.q,
        tries: rec?.said ? [{ a: rec.said, ok: rec.ok === true }] : [],
        answer: rec?.ok === true ? undefined : ask.a,
      });
      if (rec) {
        this.set({
          stats: {
            ...this.s.stats,
            tq: this.s.stats.tq + 1,
            tqOk: this.s.stats.tqOk + (rec.ok === true ? 1 : 0),
          },
        });
      }
      for (const w of qaWrites ?? []) {
        const blk = await this.stage.addEq(step, w, { instant: true });
        this.lastEqId = blk.id;
      }
      return;
    }
    this.event("try_show", { q: ask.q }, step);
    if (!this.o.stopAsk) {
      // 设置里关了「停下来问我」：卡片直接显示答案
      this.stage.addNote(step, { t: "tq", q: ask.q, tries: [], answer: ask.a });
      await this.say(`${ask.q} 答案是 ${ask.a}。`);
      return;
    }
    const data: NoteData & { t: "tq" } = {
      t: "tq",
      q: ask.q,
      tries: [],
      wait: true,
    };
    const note = this.stage.addNote(step, data);
    await this.stage.look(note.id);
    await this.say(ask.q);
    this.set({
      phase: "waiting",
      quick: [HINT, GIVEUP],
      placeholder: "写下你的答案，或者拿笔写在板上",
    });
    const shownAt = Date.now();
    this.asking = ask;
    let wrong = 0;
    let hinted = false;
    let ok: boolean | null = null;
    let said = "";
    for (;;) {
      clearTimeout(this.idleTimer);
      this.idleTimer = window.setTimeout(() => {
        void this.voice.speak("不急，想到哪写到哪，或者点「提示一下」。");
        this.set({ subtitle: "不急，想到哪写到哪，或者点「提示一下」。" });
      }, 60_000);
      const input = await this.waitAnswer();
      this.lastSaid = input;
      clearTimeout(this.idleTimer);
      if (this.destroyed) {
        throw new Leave();
      }
      if (input === HINT) {
        if (!hinted && ask.hint) {
          hinted = true;
          data.hint = ask.hint;
          this.stage.updNote(note.id, data);
          await this.say(ask.hint);
        } else if (ask.smaller && !data.smaller) {
          data.smaller = ask.smaller;
          this.stage.updNote(note.id, data);
          await this.say(ask.smaller);
        } else {
          await this.say("再想想，实在想不出就点「不会，讲给我听」。");
        }
        continue;
      }
      if (input === GIVEUP || isGiveUp(input)) {
        data.wait = false;
        data.answer = ask.a;
        this.stage.updNote(note.id, data);
        this.event("try_reveal", { q: ask.q }, step);
        await this.say(`没关系，我来讲。答案是 ${ask.a}。`);
        ok = false;
        break;
      }
      const isImg = input.startsWith(IMG);
      const r = isImg
        ? await this.judgeImage(step, ask, input.slice(IMG.length))
        : await this.judge(step, ask, input);
      said = isImg ? r.text || "" : input;
      if (isImg && r.ok === null) {
        await this.say("这几个字我没认出来，能打出来吗？");
        continue;
      }
      data.tries.push({ a: said || "（写在板上）", ok: r.ok === true });
      this.event(
        "try_answer",
        { ok: r.ok === true, n: data.tries.length, ms: Date.now() - shownAt },
        step,
      );
      if (r.ok === true) {
        data.wait = false;
        this.stage.updNote(note.id, data);
        ok = true;
        await this.say(wrong ? "对了！" : "对！");
        break;
      }
      wrong++;
      if (r.pitfall) {
        this.wrongs.push({ step, pitfall: r.pitfall, said: input });
      }
      if (wrong === 1) {
        if (ask.hint) {
          data.hint = ask.hint;
          hinted = true;
        }
        this.stage.updNote(note.id, data);
        await this.say(
          r.pitfall ? `再想想。${r.pitfall.rule}` : `再想想。${ask.hint || ""}`,
        );
      } else if (wrong === 2) {
        if (ask.smaller) {
          data.smaller = ask.smaller;
        }
        this.stage.updNote(note.id, data);
        await this.say(
          ask.smaller ? `换个问法：${ask.smaller}` : "还差一点，再算一次。",
        );
      } else {
        data.wait = false;
        data.answer = ask.a;
        this.stage.updNote(note.id, data);
        await this.say(`我们一起来看：答案是 ${ask.a}。`);
        break;
      }
    }
    this.asking = null;
    this.early = null;
    this.lastSaid = "";
    const tq = this.s.stats.tq + 1;
    this.set({
      phase: this.s.finished ? "done" : "teaching",
      quick: [],
      placeholder: "想问什么，打字就行",
      stats: {
        ...this.s.stats,
        tq,
        tqOk: this.s.stats.tqOk + (ok && !wrong ? 1 : 0),
      },
    });
    void api
      .asks({
        add: {
          kind: "teacher",
          lesson: doc.id,
          step,
          q: ask.q,
          a: ask.a,
          said,
          ok,
          tries: data.tries.length,
          ms: Math.min(3_600_000, Date.now() - shownAt),
          hint: hinted,
        },
      })
      .catch(() => {});
    // 问答模式：她答对了是式子就用学生字写上并打勾，然后老师写这一步
    if (qaWrites) {
      // 她答对的那句用学生字留在板上：是式子照写，只答了数就写成「AB = √100」
      const qty = askedQty(ask.q);
      const line = /[=＝]/.test(said)
        ? said
        : qty && said
        ? `${qty} = ${said}`
        : "";
      if (ok && line) {
        await this.stage.addEq(step, line, { kid: true, tick: true });
      }
      for (const w of qaWrites) {
        const blk = await this.stage.addEq(step, w);
        this.lastEqId = blk.id;
      }
    }
  }

  private async judgeImage(step: number, ask: Ask, image: string) {
    const doc = this.doc!;
    try {
      return await api.judge({ lesson: doc.id, step, q: ask.q, image });
    } catch {
      return { ok: null, how: "network", pitfall: null, text: "" };
    }
  }

  private async judge(step: number, ask: Ask, input: string) {
    const doc = this.doc!;
    try {
      return await api.judge({ lesson: doc.id, step, q: ask.q, input });
    } catch {
      // 网断了：先用规则判，判不了当作没对上
      const r = judgeAnswer(ask, input, doc.script.pitfalls ?? []);
      return {
        ok: r.ok,
        how: "local",
        pitfall: r.ok === false ? r.pitfall ?? null : null,
      };
    }
  }

  // ── 你问 ──

  /** 老师问你在等回答时这一句当回答（读问时照着题目的问句答也算） */
  private takesAsAnswer(t: string) {
    const ask = this.asking;
    return takesAsAnswer(
      t,
      ask,
      ask && ask === this.doc?.script.readAsk ? this.text : null,
    );
  }

  /** 输入栏发送：老师问你在等回答时，像回答的当回答；其余都是提问 */
  send(text: string, circle: Pending["circle"] = null, image?: string) {
    const t = text.trim();
    if (image) {
      // 加图问：带图的都是提问
      this.ask(t || "这张图我没看懂", circle, image);
      return;
    }
    if (this.answerWaiter && t && !circle && this.takesAsAnswer(t)) {
      const w = this.answerWaiter;
      this.answerWaiter = null;
      w(t);
      return;
    }
    // 老师还在看上一句回答（慢手机上要几秒）：像回答的不当成提问——连点两下发送的同一句不要，换了说法的当下一次回答
    if (this.asking && t && !circle && this.takesAsAnswer(t)) {
      if (t !== this.lastSaid) {
        this.early = t;
      }
      this.set({ chip: "老师在看你的答案，等一下" });
      window.setTimeout(() => this.set({ chip: "" }), 2000);
      return;
    }
    if (!t && !circle) {
      return;
    }
    this.ask(t || "这里没看懂", circle);
  }

  /** 写在板上的回答（那几笔导出的图） */
  sendImage(dataUrl: string) {
    const w = this.answerWaiter;
    if (w) {
      this.answerWaiter = null;
      w(IMG + dataUrl);
    }
  }

  /** 顶上切换讲解 / 问答：只影响后面的步骤 */
  setMode(m: "teach" | "qa") {
    this.o.mode = m;
    this.event("setting", { mode: m });
  }

  quickAnswer(q: string) {
    const w = this.answerWaiter;
    if (w) {
      this.answerWaiter = null;
      w(q);
    }
  }

  private ask(question: string, circle: Pending["circle"], image?: string) {
    const doc = this.doc;
    if (!doc) {
      this.set({ chip: "老师还在备课，备好了就能问" });
      window.setTimeout(() => this.set({ chip: "" }), 2500);
      return;
    }
    const boxes = this.stage.boxes();
    const circled = circle
      ? boxes
          .filter((b) => b.text && overlap(b, circle) > 0.25)
          .map((b) => b.text!)
          .join("；")
          .slice(0, 300)
      : "";
    const g = identifyStep({
      question,
      steps: stepTextsOf(doc.script, this.text),
      current: this.current,
      finished: this.s.finished,
      circle,
      items: boxes.map((b) => ({
        x: b.x,
        y: b.y,
        w: b.w,
        h: b.h,
        step: b.step,
        figure: b.figure,
      })),
    });
    const guess =
      g && g.how !== "model" && g.how !== "current"
        ? { step: g.step, how: g.how }
        : null;
    if (circle) {
      this.stage.showBrk(circle);
    }
    this.set({
      chip: circle
        ? "老师看到你圈的地方了，写完这句就来"
        : "老师看到你的问题了，写完这句就来",
    });
    this.event("ask", { q: question, circle: !!circle });
    const reply = api
      .ask({
        lesson: doc.id,
        step: this.current,
        question,
        guess: guess?.step,
        guessHow: guess?.how,
        circled: circled || undefined,
        finished: this.s.finished,
        image,
      })
      .catch((e: unknown) => {
        // 服务端说了原因（额度用完、图太大）：答在卡上；真断网才说「网断了」
        if (e instanceof Error && navigator.onLine) {
          entry.err = e.message;
        }
        return null;
      });
    const entry: Pending = {
      text: image ? `${question}（附图）` : question,
      circle,
      circled,
      guess,
      reply,
      t: Date.now(),
    };
    this.pending.push(entry);
    // 讲完了、在等老师问你的回答：不用等「写完这句」，马上答
    if (this.s.finished || this.s.phase === "waiting" || this.s.paused) {
      void this.safePoint();
    }
  }

  /** 安全点（这句写完了）：有问题就一个一个答 */
  private async safePoint() {
    if (this.handling) {
      return;
    }
    this.handling = true;
    try {
      while (this.pending.length) {
        await this.handle(this.pending.shift()!);
      }
    } catch (e) {
      // 答到一半离开了（板子拆了）：不算出错
      if (!this.destroyed) {
        throw e;
      }
    } finally {
      this.handling = false;
    }
  }

  private async handle(q: Pending) {
    const doc = this.doc!;
    const back = this.current;
    this.subtitleBefore = this.s.subtitle;
    const guessStep = q.guess?.step ?? this.current;
    // 先放一张「老师在想」的卡，回答到了再写
    const data: NoteData & { t: "you" } = {
      t: "you",
      q: q.text,
      circled: q.circled || undefined,
      a: "",
      state: "thinking",
    };
    const r = await q.reply;
    const step = r ? r.step : guessStep;
    this.set({ chip: step ? `你问的是第 ${step} 步` : "你问的是读题这里" });
    if (step !== this.current && !this.s.finished) {
      this.stage.hereOn(this.current);
    }
    const lastBlk = this.stage.lastOf(step);
    if (lastBlk) {
      await this.stage.look(lastBlk.id, true);
    }
    if (!r) {
      if (!navigator.onLine) {
        this.goOffline("request");
      }
      data.state = "done";
      data.a = q.err ?? "网断了，这个问题没发出去。连上以后再问一次。";
      this.stage.addNote(step, data);
      await this.say(q.err ?? "网断了，这个问题没发出去。", this.qaCtl);
      this.stage.showBrk(null);
      this.set({ chip: "" });
      return;
    }
    if (r.fontMore) {
      await loadFontPack(r.fontMore);
    }
    data.a = (r.answer.card.length ? r.answer.card : r.answer.say).join("");
    data.state = "writing";
    const note = this.stage.addNote(step, data);
    note.data = data;
    if (r.id) {
      note.el!.dataset.ask = r.id;
    }
    await sleep(320);
    const mark = r.answer.mark;
    await Promise.all([
      this.say(r.answer.say.join(""), this.qaCtl),
      this.stage.writeNote(note.id, ".ans", this.answerCtl()),
      mark
        ? this.stage.markFigure(mark, C.blue, this.answerCtl())
        : Promise.resolve(),
    ]);
    data.state = "done";
    this.stage.updNote(note.id, data);
    this.stage.showBrk(null);
    this.set({
      chip: "",
      stats: { ...this.s.stats, asks: this.s.stats.asks + 1 },
    });
    this.event(
      "answer",
      { ms: Date.now() - q.t, off: r.answer.offTopic, how: r.how },
      step,
    );
    if (this.s.finished) {
      await this.say("还有不懂的，接着问。", this.qaCtl);
      return;
    }
    if (step !== back) {
      await this.goBackLater(back);
    }
    this.stage.hereOn(null);
    if (this.subtitleBefore) {
      this.set({ subtitle: this.subtitleBefore });
    }
    void doc;
  }

  /** 讲解停着（暂停）时回答也要能写：回答用不受暂停影响的控制器 */
  private qaCtl = new Ctl();

  private answerCtl() {
    return this.qaCtl;
  }

  /** 「回到第 N 步」：点了或 5 秒后自动回去 */
  private goBackLater(step: number) {
    this.set({ backTo: step });
    return new Promise<void>((res) => {
      const done = () => {
        clearTimeout(this.backTimer);
        this.backNow = null;
        this.set({ backTo: null });
        const last = this.stage.lastOf(step);
        if (last) {
          void this.stage.look(last.id, true);
        }
        void this.say(`好，我们回到第 ${step} 步。`).catch(() => {});
        res();
      };
      this.backNow = done;
      this.backTimer = window.setTimeout(done, 5000);
    });
  }

  private backNow: (() => void) | null = null;

  goBack() {
    this.backNow?.();
  }

  /** 镜头去第 step 步，你问卡闪一下（提问记录「去板上看」） */
  async lookStep(step: number) {
    const last = this.stage.lastOf(step);
    if (last) {
      await this.stage.look(last.id, true);
    }
    this.stage.flashStep(step);
  }

  // ── 讲完 ──

  private async finale(doc: LessonDoc) {
    const left = this.stage.pendingLayers();
    if (left.length) {
      await this.stage.drawLayers(left);
    }
    if (this.lastEqId) {
      await this.stage.ringEq(this.lastEqId, C.green);
    }
    // 易错卡：她的作答错过、或老师问你答错过才出；同一个错只出一张
    const seen = new Set<string>();
    for (const w of this.wrongs) {
      const pf = w.pitfall ?? (doc.script.pitfalls ?? [])[0] ?? null;
      const name = pf?.name ?? doc.script.pitfall;
      if (!name || seen.has(name)) {
        continue;
      }
      seen.add(name);
      this.stage.addNote(
        Math.max(
          1,
          Math.min(doc.script.steps.length, w.step || doc.script.steps.length),
        ),
        {
          t: "key",
          label: "易错",
          title: name,
          body: pf?.rule ?? "",
        },
      );
    }
    await this.safePoint();
    if (!this.fast) {
      await this.stage.overview();
    }
    const ms = Date.now() - this.t0;
    this.set({
      finished: true,
      phase: "done",
      stats: { ...this.s.stats, ms },
    });
    if (!this.fast) {
      this.event("finish", { ms });
    }
    void this.log.flush();
    await this.say("这道题讲完了。哪里不懂，拿笔圈出来问我。");
  }

  // ── 控制 ──

  pause() {
    if (this.s.paused) {
      return;
    }
    this.stage.ctl.pause();
    this.voice.cancel();
    this.set({ paused: true, talking: false });
    this.event("pause", { via: "button" });
  }

  resume() {
    if (!this.s.paused) {
      return;
    }
    this.set({ paused: false });
    this.stage.ctl.resume();
    this.event("resume");
  }

  // ── 断网（第 21 页）：停在这一笔，连上从这一笔接着写 ──

  /** 是断网让老师停下的（她自己点的暂停不算） */
  private offlinePaused = false;

  private onOffline = () => this.goOffline("event");

  private onOnline = () => this.backOnline();

  goOffline(via: "event" | "request") {
    if (this.s.offline || this.destroyed) {
      return;
    }
    this.offlinePaused = !this.s.paused && !this.s.finished;
    if (this.offlinePaused) {
      this.stage.ctl.pause();
      this.voice.cancel();
    }
    this.set({
      offline: true,
      paused: this.s.paused || this.offlinePaused,
      talking: false,
    });
    this.event("offline", { via });
  }

  backOnline() {
    if (!this.s.offline) {
      return;
    }
    this.set({ offline: false });
    this.event("online");
    if (this.offlinePaused) {
      this.offlinePaused = false;
      this.set({ paused: false });
      this.stage.ctl.resume();
    }
  }

  /** 「重新连接」：真连上了才接着讲 */
  reconnect() {
    if (navigator.onLine) {
      this.backOnline();
      return;
    }
    this.set({ chip: "还没连上网，连上会自动接着讲" });
    window.setTimeout(() => this.set({ chip: "" }), 2500);
  }

  // ── 这步可能讲错了（第 21 页、I4） ──

  /** 长按一行板书选了「这步可能讲错了」：重算这一步，像回答问题一样写在那一步下面 */
  doubt(step: number, line: string) {
    const doc = this.doc;
    if (!doc || step < 1 || step > doc.script.steps.length) {
      return;
    }
    const r = recheckStep(doc.script.steps[step - 1], line);
    this.event("doubt", { line: line.slice(0, 100), bad: r.bad }, step);
    this.pending.push({
      text: "这步可能讲错了",
      circle: null,
      circled: line.slice(0, 100),
      guess: { step, how: "circle" },
      reply: Promise.resolve({
        answer: { say: [r.say], card: [r.say], mark: null, offTopic: false },
        step,
        how: "doubt",
        id: null,
        fontMore: null,
        model: null,
        ms: 0,
      }),
      t: Date.now(),
    });
    this.set({ chip: "老师重新算一遍这一步，写完这句就来" });
    if (this.s.finished || this.s.phase === "waiting" || this.s.paused) {
      void this.safePoint();
    }
  }

  setRate(rate: number) {
    this.voice.rate = rate;
    this.stage.rate = rate;
    this.event("setting", { rate });
  }

  leave() {
    if (!this.s.finished && this.doc) {
      this.event("leave", { ms: Date.now() - this.t0 });
    }
    this.log.beacon();
  }

  destroy() {
    this.destroyed = true;
    window.removeEventListener("offline", this.onOffline);
    window.removeEventListener("online", this.onOnline);
    clearTimeout(this.backTimer);
    clearTimeout(this.idleTimer);
    this.voice.cancel();
    this.stage.ctl.abort(new Leave());
    this.qaCtl.abort(new Leave());
    this.answerWaiter?.("");
  }

  /** 板上写的回答（导出那一块的图）交给判答：先认字再判 */
  get waitingAnswer() {
    return !!this.answerWaiter;
  }
}

const overlap = (
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
) => {
  const ox = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const oy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return (ox * oy) / Math.max(1, a.w * a.h);
};
