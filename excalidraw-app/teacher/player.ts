/**
 * 讲题播放器：读题 → 画图 → 分步讲（说、写、标同时开始，都做完才进下一句）→ 答案框和易错点。
 *
 * 产品需求第 4 节：打断时当前这一笔停住、声音停；提问后老师用语音加问答卡回答；继续时从停下的地方接着写，
 * 这一句整句重说。「重听这一步」把这一步的板书退回到开始时的样子再讲一遍。「你来试」在关键一步前停下等作答。
 * 讲解脚本还没备好时先读题、画图（B5）；备好了再讲第一步。
 */
import type { ExcalidrawElement } from "@excalidraw/element/types";

import { buildFigure } from "../../board-core/figure/index";
import { OFF_TOPIC_SAY } from "../../board-core/lesson/answer";
import { layersMentioned } from "../../board-core/lesson/marks";
import { checkTry } from "../../board-core/lesson/tryit";
import { Flow, SIZES } from "../../board-core/teach/layout";
import {
  markPrims,
  MARK_COLORS,
  placeFigure,
} from "../../board-core/teach/place";
import {
  plainText,
  segments,
  strokeText,
  texFallback,
  textWidth,
  wrapLine,
  wrapPlain,
} from "../../board-core/teach/write";

import { api, ApiError } from "./api";
import { imageSize } from "./photo";
import {
  BLUE,
  Ctl,
  ellipseEl,
  GREY,
  imageEl,
  INK,
  loadMathJax,
  ORANGE,
  primEls,
  rectEl,
  RED,
  strokeEls,
  textEl,
  typesetTex,
  wait,
} from "./board";

import type { Board, TexImage } from "./board";
import type { EventLog } from "./api";
import type { Speaker } from "./tts";
import type { Anchor, Prim } from "../../board-core/figure/types";
import type {
  Glyphs,
  LessonDoc,
  LessonFigure,
  PlanStreamEvent,
  Recognized,
} from "../../board-core/lesson/doc";
import type { EventKind } from "../../board-core/lesson/events";
import type { Mark } from "../../board-core/lesson/script";
import type { TryIt } from "../../board-core/lesson/tryit";
import type { Mode, Rect } from "../../board-core/teach/layout";
import type { Piece } from "../../board-core/teach/write";

/** 等下一帧画完再接着做（长任务切片用） */
const nextFrame = () =>
  new Promise<void>((res) => requestAnimationFrame(() => setTimeout(res, 0)));

export type Status =
  | "reading"
  | "planning"
  | "speaking"
  | "paused"
  | "answering"
  | "trying"
  | "done"
  | "error";

export const STATUS_TEXT: Record<Status, string> = {
  reading: "正在读题",
  planning: "老师在想怎么讲…",
  speaking: "正在讲",
  paused: "已暂停，等你提问",
  answering: "在回答你的问题…",
  trying: "等你作答",
  done: "讲完了",
  error: "出错了",
};

export interface QA {
  id: string;
  q: string;
  step: number;
  say: string[];
  card: string[];
  offTopic: boolean;
  pending: boolean;
  error?: string;
}

export interface TryState {
  question: string;
  math?: string;
  kind: TryIt["kind"];
  options?: string[];
  tries: number;
  wrong?: string;
  hint?: string;
  revealed?: string;
  ok?: boolean;
}

export interface PlayerState {
  status: Status;
  /** 备课时服务端发来的进度（老师在解题 / 老师在画图…） */
  planText: string;
  subtitle: string;
  step: number;
  steps: string[];
  lessonId: string | null;
  canAsk: boolean;
  paused: boolean;
  tryIt: TryState | null;
  qas: QA[];
  follow: boolean;
  confidence: "verified" | "unsure" | null;
  error: string | null;
  rate: number;
  muted: boolean;
}

class Replay extends Error {}
class Leave extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface PlayerOpts {
  board: Board;
  speaker: Speaker;
  log: EventLog;
  mode: Mode;
  problem: Recognized;
  photo: string | null;
  /** 从「我的题」打开、重讲 */
  replay?: boolean;
}

export class Player {
  private board: Board;
  private speaker: Speaker;
  private log: EventLog;
  private mode: Mode;
  private flow: Flow;
  private problem: Recognized;
  private photo: string | null;
  private replayMode: boolean;

  private state: PlayerState;
  private listeners = new Set<() => void>();

  private doc: LessonDoc | null = null;
  private glyphs: Glyphs = {};
  private docWaiters: Array<{
    res: (d: LessonDoc) => void;
    rej: (e: Error) => void;
  }> = [];
  private planError: Error | null = null;

  /** 图：画好的元素、锚点、讲解层 */
  private figProgram: string | null = null;
  private figRect: Rect | null = null;
  private figIds: string[] = [];
  private anchors: Record<string, Anchor> = {};
  private pending: Prim[] = [];
  private figTask: Promise<void> | null = null;

  private tex = new Map<string, TexImage | null>();
  private stepIds = new Map<number, string[]>();
  private lastLine: Rect | null = null;
  private stepBgId: string | null = null;
  /** 正在写的那一行原文（带 $公式$）；回放测试用它判断「写公式时」打断 */
  writing: string | null = null;
  private stepTop = 0;

  /** 问答卡用自己的控制器：讲解暂停时也能画 */
  private qaCtl = new Ctl();
  private openCards: Array<{ qa: QA; rect: Rect; ids: string[] }> = [];
  private askAbort: AbortController | null = null;
  private pausedAt = 0;

  private tryWaiter: (() => void) | null = null;
  private tryDone = false;
  private tryShownAt = 0;

  private t0 = Date.now();
  private finished = false;
  private destroyed = false;
  /** 题目还没印上去时先到的图：等题目放好再画（图在题目下面） */
  private problemPlaced = false;
  private queuedFig: LessonFigure | null = null;
  /** 停着的时候主流程往前走了（例如备课完成）：继续时显示这个状态 */
  private resumeStatus: Status = "speaking";
  /** 暂停前的字幕：问答把字幕换成了回答，继续讲时换回讲到的那句 */
  private resumeSubtitle = "";

  constructor(o: PlayerOpts) {
    this.board = o.board;
    this.speaker = o.speaker;
    this.log = o.log;
    this.mode = o.mode;
    this.flow = new Flow(o.mode);
    this.problem = o.problem;
    this.photo = o.photo;
    this.replayMode = !!o.replay;
    this.state = {
      status: "reading",
      planText: "",
      subtitle: "",
      step: -1,
      steps: [],
      lessonId: null,
      canAsk: false,
      paused: false,
      tryIt: null,
      qas: [],
      follow: true,
      confidence: null,
      error: null,
      rate: o.speaker.rate,
      muted: o.speaker.muted,
    };
    this.board.onUserMove = () => {
      this.set({ follow: false });
      this.event("review");
    };
  }

  // ───────────── 状态给界面 ─────────────

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getState = () => this.state;

  private set(p: Partial<PlayerState>) {
    this.state = { ...this.state, ...p };
    this.listeners.forEach((f) => f());
  }

  private setStatus(status: Status) {
    this.set({ status });
  }

  /** 主流程改状态：停着的时候先记下，继续时再显示 */
  private go(status: Status) {
    if (this.state.paused) {
      this.resumeStatus = status;
    } else {
      this.setStatus(status);
    }
  }

  private event(
    kind: EventKind,
    extra: {
      step?: number;
      beat?: number;
      data?: Record<string, string | number | boolean>;
    } = {},
  ) {
    this.log.add({
      kind,
      lesson: this.doc?.id,
      step: extra.step ?? (this.state.step >= 0 ? this.state.step : undefined),
      beat: extra.beat,
      data: extra.data,
    });
  }

  // ───────────── 备课的结果 ─────────────

  onPlanEvent(e: PlanStreamEvent) {
    if (e.type === "status") {
      this.set({ planText: e.text });
    } else if (e.type === "figure") {
      this.showFigure(e.figure);
    } else if (e.type === "done") {
      this.setLesson(e.lesson, e.glyphs ?? {});
    } else if (e.type === "error") {
      this.planFailed(new Error(e.message));
    }
  }

  setLesson(doc: LessonDoc, glyphs: Glyphs) {
    this.doc = doc;
    this.glyphs = glyphs;
    this.set({
      lessonId: doc.id,
      canAsk: true,
      steps: doc.script.steps.map((s) => s.title),
      confidence: doc.confidence,
    });
    this.showFigure(doc.figure);
    const w = this.docWaiters;
    this.docWaiters = [];
    w.forEach((x) => x.res(doc));
  }

  planFailed(err: Error) {
    this.planError = err;
    const w = this.docWaiters;
    this.docWaiters = [];
    w.forEach((x) => x.rej(err));
  }

  private lessonReady(): Promise<LessonDoc> {
    if (this.doc) {
      return Promise.resolve(this.doc);
    }
    if (this.planError) {
      return Promise.reject(this.planError);
    }
    return new Promise((res, rej) => this.docWaiters.push({ res, rej }));
  }

  // ───────────── 主流程 ─────────────

  async run() {
    try {
      await this.intro();
      if (!this.doc) {
        this.go("planning");
      }
      const doc = await this.lessonReady();
      // 备课结果到了以后分几帧做：收到结果、排公式、开始写第一步各占一帧，不挤进同一帧
      // （12-15 预览手机 P3 两次：备课结果的回调连着排公式、写第 0 步，一帧 50–60 ms）
      await nextFrame();
      this.event("lesson_start", {
        data: { subject: doc.problem.subject, replay: this.replayMode },
      });
      await this.figTask;
      await this.prepareTex(doc);
      await nextFrame();
      this.go("speaking");
      if (doc.confidence === "unsure") {
        await this.say("这道题我还没有完全把握，讲完请你对一下答案。");
      }
      for (let i = 0; i < doc.script.steps.length; i++) {
        await this.stepLoop(i);
      }
      await this.finale(doc);
      this.finished = true;
      this.setStatus("done");
      this.set({ subtitle: "讲完了。有不懂的地方随时问我。" });
      this.event("finish", { data: { ms: Date.now() - this.t0 } });
      void this.log.flush();
    } catch (e) {
      if (e instanceof Leave || this.destroyed) {
        return;
      }
      const msg =
        e instanceof ApiError || e instanceof Error
          ? e.message
          : "出错了，再试一次";
      this.set({ status: "error", error: msg });
    }
  }

  /** 读题：题目印在左上角，老师一句一句读；图到了就画 */
  private async intro() {
    this.setStatus("reading");
    const sz = SIZES[this.mode];
    const col = this.flow.cols.left;
    const lines = wrapPlain(this.problem.text, sz.problem, col.w - 24);
    const lineH = sz.problem * 1.35;
    const r = this.flow.left(col.w, lines.length * lineH + 24);
    const bg = rectEl(r, "#e9ecef", "#f8f9fa", { width: 1 });
    const txt = textEl(lines.join("\n"), r.x + 12, r.y + 12, sz.problem, GREY);
    this.board.put([bg, txt]);
    this.board.focus(r);
    this.problemPlaced = true;
    if (this.queuedFig) {
      this.showFigure(this.queuedFig);
    }
    // 读题：按句读，题号、小问编号不读出来
    const sentences = this.problem.text
      .replace(/^\s*\d+[.．、]\s*/, "")
      .split(/(?<=[。；？！?;])|\n/)
      .map((s) => s.replace(/^\s*[(（]\d+[)）]\s*/, "").trim())
      .filter((s) => s && !/^第\s*\d+\s*题图$/.test(s));
    await this.say("我们先来读题。");
    for (const s of sentences) {
      this.set({ subtitle: s });
      await this.speakPausable(s);
    }
    this.set({ subtitle: "" });
  }

  private async stepLoop(i: number) {
    for (;;) {
      const snap = this.flow.snapshot();
      const pendingSnap = [...this.pending];
      this.stepIds.set(i, []);
      try {
        await this.doStep(i);
        return;
      } catch (e) {
        if (!(e instanceof Replay)) {
          throw e;
        }
        // 退回到这一步开始时的样子
        this.board.ctl.reset();
        this.board.showPointer(null);
        this.board.remove(new Set(this.stepIds.get(i) ?? []));
        this.flow.stepY = snap.stepY;
        this.pending = pendingSnap;
        this.openCards = this.openCards.filter((c) => c.qa.step !== i);
        this.chips = this.chips.filter(
          (c) => this.state.qas.find((q) => q.id === c.qa)?.step !== i,
        );
        this.go("speaking");
      }
    }
  }

  private tag(i: number, els: ExcalidrawElement[]) {
    const list = this.stepIds.get(i) ?? [];
    list.push(...els.map((e) => e.id));
    this.stepIds.set(i, list);
  }

  private async doStep(i: number) {
    const doc = this.doc!;
    const st = doc.script.steps[i];
    this.set({ step: i });
    this.event("step_start", { step: i });
    const sz = SIZES[this.mode];
    const col = this.flow.cols.steps;

    // 标题：蓝色圆圈编号 + 蓝色手写标题
    const badge = sz.title * 1.1;
    const indent = badge + 10;
    const segs = segments(st.title || `第 ${i + 1} 步`);
    const tlines = wrapLine(segs, sz.title, col.w - indent, (tex) =>
      this.texSize(tex, sz.title, BLUE, col.w - indent),
    );
    this.stepTop =
      this.flow.stepY + (i === 0 && this.mode === "desk" ? 0 : sz.stepGap);
    let first = true;
    for (const vis of tlines) {
      const h = this.lineHeight(vis, sz.title);
      const r = this.flow.step(
        col.w,
        h,
        first ? (i === 0 && this.mode === "desk" ? 0 : sz.stepGap) : 0,
        indent,
      );
      if (first) {
        const cx = col.x + badge / 2;
        const cy = r.y + h / 2;
        const dot = ellipseEl(cx, cy, badge / 2, BLUE, BLUE);
        const num = textEl(
          String(i + 1),
          cx - sz.title * 0.18,
          cy - sz.title * 0.45,
          sz.title * 0.68,
          "#ffffff",
        );
        this.tag(i, [dot, num]);
        this.board.put([dot, num]);
        this.stepTop = r.y - 6;
      }
      first = false;
      this.lastLine = r;
      this.board.focus(r);
      this.updateStepBg(i);
      await this.writePieces(i, vis, r, sz.title, BLUE);
    }

    // 这一步开头要画的（没有名字的讲解层）
    await this.drawPrims(
      i,
      this.pending.filter((p) => p.step === i + 1 && !p.layer),
    );

    for (let j = 0; j < st.beats.length; j++) {
      const t = doc.tryIt;
      if (t && !this.tryDone && t.step === i && t.beat === j) {
        await this.runTry(t, i, j);
      }
      await this.beat(i, j);
    }
    // 一直没说到的讲解层，这一步讲完补上
    const layers = [
      ...new Set(
        this.pending
          .filter((p) => p.layer && p.step === i + 1)
          .map((p) => p.layer!),
      ),
    ];
    for (const l of layers) {
      await this.drawLayer(i, l);
    }
  }

  private async beat(i: number, j: number) {
    const b = this.doc!.script.steps[i].beats[j];
    this.set({ subtitle: plainText(b.say) });
    const text = [b.say, ...b.write].join(" ");
    const layers = [
      ...new Set(this.pending.flatMap((p) => (p.layer ? [p.layer] : []))),
    ];
    const mentioned = layersMentioned(text, layers);
    const speaking = this.speakPausable(b.say);
    const acting = (async () => {
      for (const l of mentioned) {
        await this.drawLayer(i, l);
      }
      for (const m of b.marks) {
        await this.drawMark(i, m);
      }
      for (const line of b.write) {
        await this.writeLine(i, line, SIZES[this.mode].text, INK);
      }
    })();
    // 两边都要等完；一边出错（中止）另一边也停
    try {
      await Promise.all([speaking, acting]);
    } catch (e) {
      this.speaker.cancel();
      await Promise.allSettled([speaking, acting]);
      throw e;
    }
  }

  // ───────────── 板书 ─────────────

  private texKey = (tex: string, size: number, color: string) =>
    `${color}|${size}|${tex}`;

  /** 开讲前把所有公式排好（实验 2：边讲边排会卡一下） */
  private async prepareTex(doc: LessonDoc) {
    const sz = SIZES[this.mode];
    const jobs: Array<[string, number, string]> = [];
    for (const st of doc.script.steps) {
      for (const s of segments(st.title)) {
        if (s.kind === "tex") {
          jobs.push([s.tex, sz.title, BLUE]);
        }
      }
      for (const b of st.beats) {
        for (const w of b.write) {
          for (const s of segments(w)) {
            if (s.kind === "tex") {
              jobs.push([s.tex, sz.text, INK]);
            }
          }
        }
      }
    }
    for (const a of Object.values(doc.script.answers)) {
      for (const s of segments(String(a))) {
        if (s.kind === "tex") {
          jobs.push([s.tex, sz.text, RED]);
        }
      }
    }
    if (!jobs.length) {
      return;
    }
    try {
      await Promise.race([
        loadMathJax(),
        sleep(15_000).then(() => Promise.reject(new Error("timeout"))),
      ]);
    } catch {
      return; // 公式退成手写文字
    }
    // 分片排：每片最多 8 ms，片和片之间让出一帧（12-15 界面测试：一口气排完 C2 的公式，
    // 开讲第一帧卡了 59 ms）
    const imgs: TexImage[] = [];
    const t0 = performance.now();
    let slice = t0;
    for (const [tex, size, color] of jobs) {
      const k = this.texKey(tex, size, color);
      if (this.tex.has(k)) {
        continue;
      }
      if (performance.now() - slice > 8) {
        await nextFrame();
        slice = performance.now();
      }
      const img = typesetTex(tex, size, color);
      this.tex.set(k, img);
      if (img) {
        imgs.push(img);
      }
    }
    this.board.addFiles(imgs);
    try {
      performance.measure("teacher:tex", { start: t0 });
    } catch {
      // 老浏览器没有带参数的 measure
    }
  }

  /** 公式图片的尺寸（比栏宽就按比例缩小）；排不出来返回退路文字的宽 */
  private texSize(tex: string, size: number, color: string, maxW: number) {
    const img = this.tex.get(this.texKey(tex, size, color));
    if (!img) {
      return { w: textWidth(texFallback(tex), size), h: size * 1.25 };
    }
    const k = Math.min(1, maxW / img.w);
    return { w: img.w * k, h: img.h * k };
  }

  private lineHeight(vis: Piece[], size: number) {
    return Math.max(
      size * 1.3,
      ...vis.map((p) => (p.kind === "tex" ? p.h + 6 : 0)),
    );
  }

  private async writeLine(
    i: number,
    line: string,
    size: number,
    color: string,
    indent = 0,
    bg = true,
    padRight = 0,
  ) {
    const col = this.flow.cols.steps;
    const maxW = col.w - indent - padRight;
    const lines = wrapLine(segments(line), size, maxW, (tex) =>
      this.texSize(tex, size, color, maxW),
    );
    this.writing = line;
    try {
      for (const vis of lines) {
        const h = this.lineHeight(vis, size);
        const r = this.flow.step(col.w, h, 0, indent);
        this.lastLine = r;
        this.board.focus(r);
        if (bg) {
          this.updateStepBg(i);
        }
        await this.writePieces(i, vis, r, size, color);
      }
    } finally {
      this.writing = null;
    }
  }

  private async writePieces(
    i: number,
    vis: Piece[],
    r: Rect,
    size: number,
    color: string,
  ) {
    let x = r.x;
    for (const p of vis) {
      if (p.kind === "text") {
        const run = strokeText(p.s, size, this.glyphs);
        const els = strokeEls(
          run,
          [x, r.y + (r.h - run.height) / 2],
          size,
          color,
        );
        this.tag(i, els);
        await this.board.draw(els, { size, gapMs: 10 });
        x += p.w;
      } else {
        const img = this.tex.get(this.texKey(p.tex, size, color));
        if (img) {
          const el = imageEl(img.fileId, x, r.y + (r.h - p.h) / 2, p.w, p.h);
          this.tag(i, [el]);
          await this.board.draw([el], { size });
        } else {
          const run = strokeText(texFallback(p.tex), size, this.glyphs);
          const els = strokeEls(
            run,
            [x, r.y + (r.h - run.height) / 2],
            size,
            color,
          );
          this.tag(i, els);
          await this.board.draw(els, { size, gapMs: 10 });
        }
        x += p.w;
      }
    }
  }

  /** 当前这一步垫一层浅蓝底色（讲到哪亮到哪，C6） */
  private updateStepBg(i: number) {
    const col = this.flow.cols.steps;
    const id = `stepbg_${i}`;
    if (this.stepBgId && this.stepBgId !== id) {
      this.board.remove(new Set([this.stepBgId]));
    }
    this.stepBgId = id;
    const el = rectEl(
      {
        x: col.x - 10,
        y: this.stepTop,
        w: col.w + 20,
        h: this.flow.stepY - this.stepTop,
      },
      "transparent",
      "#e7f5ff",
      { width: 0, opacity: 70 },
    );
    this.board.setUnder({ ...el, id } as ExcalidrawElement);
    this.tag(i, [{ ...el, id } as ExcalidrawElement]);
  }

  // ───────────── 图 ─────────────

  private showFigure(fig: LessonFigure) {
    if (this.figProgram !== null || this.destroyed) {
      return;
    }
    if (!this.problemPlaced) {
      this.queuedFig = fig;
      return;
    }
    if (fig.how === "photo" || fig.how === "none" || !fig.program) {
      this.figProgram = "";
      if (fig.how === "photo" && this.photo) {
        this.figTask = this.drawPhoto(this.photo).catch(() => {});
      }
      return;
    }
    let built;
    try {
      built = buildFigure(fig.program, { labels: fig.labels });
    } catch {
      this.figProgram = "";
      return;
    }
    this.figProgram = fig.program;
    const col = this.flow.cols.left;
    const maxScale = this.mode === "phone" ? 1.2 : 1.25;
    const probe = placeFigure(built, [0, 0], col.w, maxScale);
    const r = this.flow.left(probe.w, probe.h);
    const placed = placeFigure(
      built,
      [col.x + (col.w - probe.w) / 2, r.y],
      col.w,
      maxScale,
    );
    this.figRect = { x: col.x, y: r.y, w: col.w, h: probe.h };
    this.anchors = placed.anchors;
    const given = placed.prims.filter((p) => p.step === 0);
    this.pending = placed.prims.filter((p) => p.step > 0);
    this.figTask = this.drawGiven(
      given,
      built.kind === "几何" || built.kind === "函数",
    ).catch((e) => {
      if (!(e instanceof Leave) && !(e instanceof Replay)) {
        // 画图出错不挡讲解
      }
    });
  }

  /** 题目给的图：数学一笔一笔画；物理化学的器材一件一件出现（方案 C） */
  private async drawGiven(prims: Prim[], math: boolean) {
    const ctl = this.board.ctl;
    if (math) {
      const ordered = [...prims].sort((a, b) => a.group - b.group);
      const els = primEls(ordered);
      this.figIds.push(...els.map((e) => e.id));
      const lines = els.filter((e) => e.type !== "text");
      const texts = els.filter((e) => e.type === "text");
      await this.board.draw(lines, { ctl, pointer: false });
      await this.board.appear(
        texts.map((t) => [t]),
        60,
        ctl,
      );
      return;
    }
    const groups = new Map<number, Prim[]>();
    for (const p of prims) {
      groups.set(p.group, [...(groups.get(p.group) ?? []), p]);
    }
    const els = [...groups.keys()]
      .sort((a, b) => a - b)
      .map((g) => primEls(groups.get(g)!));
    this.figIds.push(...els.flat().map((e) => e.id));
    await this.board.appear(els, 300, ctl);
  }

  private async drawPhoto(dataUrl: string) {
    const { w, h } = await imageSize(dataUrl);
    const col = this.flow.cols.left;
    const k = Math.min(1, col.w / w, (this.mode === "phone" ? 300 : 380) / h);
    const r = this.flow.left(w * k, h * k);
    const fileId = `photo_${Date.now().toString(36)}` as never;
    this.board.api.addFiles([
      {
        id: fileId,
        dataURL: dataUrl as never,
        mimeType: "image/jpeg",
        created: Date.now(),
      } as never,
    ]);
    const el = imageEl(fileId, col.x + (col.w - w * k) / 2, r.y, w * k, h * k);
    this.figRect = { x: col.x, y: r.y, w: col.w, h: h * k };
    this.board.put([el]);
  }

  private async drawPrims(i: number, prims: Prim[]) {
    if (!prims.length) {
      return;
    }
    const ids = new Set(prims.map((p) => p.id));
    this.pending = this.pending.filter((p) => !ids.has(p.id));
    const els = primEls([...prims].sort((a, b) => a.group - b.group));
    this.tag(i, els);
    await this.lookAtFigure();
    const draw = els.filter(
      (e) => prims.find((p) => p.id === e.id)?.reveal !== "appear",
    );
    const appear = els.filter(
      (e) => prims.find((p) => p.id === e.id)?.reveal === "appear",
    );
    if (appear.length) {
      await this.board.appear([appear], 200);
    }
    await this.board.draw(draw, {});
    this.lookBack();
  }

  private async drawLayer(i: number, layer: string) {
    await this.drawPrims(
      i,
      this.pending.filter((p) => p.layer === layer),
    );
  }

  private async drawMark(i: number, m: Mark, color?: string, ctl?: Ctl) {
    const a = this.anchors[m.on];
    if (!a) {
      return;
    }
    const prims = markPrims(m, a, color);
    const els = primEls(prims);
    if (!ctl) {
      this.tag(i, els);
    }
    await this.lookAtFigure();
    await this.board.draw(els, { ctl, under: m.act === "荧光" });
    this.lookBack();
  }

  /** 手机上图在上面、步骤在下面：要标图时镜头先回到图，标完再回来（产品需求 5.2） */
  private async lookAtFigure() {
    if (this.mode !== "phone" || !this.figRect) {
      return;
    }
    const v = this.board.visible();
    const f = this.figRect;
    if (f.y >= v.top && f.y + f.h <= v.top + v.h) {
      return;
    }
    const back = this.lastLine;
    this.board.focus(f);
    this.lastLine = back;
    await wait(this.board.ctl, 380);
  }

  private lookBack() {
    if (this.mode === "phone" && this.lastLine) {
      this.board.focus(this.lastLine);
    }
  }

  // ───────────── 结尾 ─────────────

  private async finale(doc: LessonDoc) {
    const i = doc.script.steps.length - 1;
    for (const l of [
      ...new Set(this.pending.flatMap((p) => (p.layer ? [p.layer] : []))),
    ]) {
      await this.drawLayer(i, l);
    }
    if (this.stepBgId) {
      this.board.remove(new Set([this.stepBgId]));
      this.stepBgId = null;
    }
    const sz = SIZES[this.mode];
    const col = this.flow.cols.steps;
    const answers = Object.entries(doc.script.answers)
      .sort((a, b) => Number(a[0]) - Number(b[0]))
      .map(([k, v]) => String(v).trim())
      .filter(Boolean);
    if (answers.length) {
      this.set({ subtitle: "最后把答案写在这里。" });
      const top = this.flow.stepY + sz.stepGap;
      this.flow.stepY = top + 12;
      const label = textEl(
        "答案",
        col.x + 14,
        this.flow.stepY,
        sz.text * 0.8,
        RED,
      );
      this.board.put([label]);
      this.flow.stepY += sz.text * 1.2;
      const say = this.say(
        `答案是：${answers
          .map((a, k) => (answers.length > 1 ? `第${k + 1}问，${a}` : a))
          .join("；")}`,
      );
      for (let k = 0; k < answers.length; k++) {
        const line =
          answers.length > 1 ? `(${k + 1}) ${answers[k]}` : answers[k];
        // 左右都留 14：公式写满一行时不压答案框的边（12-15 界面测试：C2 的 ↑ 压在框上）
        await this.writeLine(i, line, sz.text, RED, 14, false, 14);
      }
      await say;
      const box = rectEl(
        { x: col.x, y: top, w: col.w, h: this.flow.stepY - top + 4 },
        RED,
        "transparent",
        { width: 2 },
      );
      this.board.put([box]);
      this.flow.stepY += 12;
    }
    const pit = doc.script.pitfall?.trim();
    if (pit) {
      const lines = wrapPlain(`易错点：${pit}`, sz.card + 1, col.w - 20);
      const h = lines.length * (sz.card + 1) * 1.35 + 16;
      const r = this.flow.step(col.w, h, sz.gap);
      const bg = rectEl(r, "#ffd8a8", "#fff4e6", { width: 1 });
      const t = textEl(
        lines.join("\n"),
        r.x + 10,
        r.y + 8,
        sz.card + 1,
        ORANGE,
      );
      this.board.put([bg]);
      this.board.focus(r);
      const say = this.say(`最后提醒一下：${pit}`);
      await this.board.draw([t], { fast: 2.5, pointer: false });
      await say;
    }
  }

  // ───────────── 说话 ─────────────

  /** 说一句；被打断时等继续，再整句重说 */
  private async speakPausable(text: string) {
    for (;;) {
      await this.board.ctl.gate();
      const r = await this.speaker.speak(text);
      if (r === "done") {
        return;
      }
      await this.board.ctl.gate();
    }
  }

  private async say(text: string) {
    this.set({ subtitle: plainText(text) });
    await this.speakPausable(text);
  }

  // ───────────── 你来试 ─────────────

  private async runTry(t: TryIt, i: number, j: number) {
    this.setStatus("trying");
    this.set({
      tryIt: {
        question: t.question,
        math: t.math,
        kind: t.kind,
        options: t.options,
        tries: 0,
      },
    });
    this.event("try_show", { step: i, beat: j, data: { kind: t.kind } });
    this.tryShownAt = Date.now();
    // 先开始等作答，再读题：学生不等老师读完就答了也接得住（12-15 界面测试：读完题才开始等，答对了还卡住）
    const answered = new Promise<void>((res) => {
      this.tryWaiter = res;
    });
    const q = `你来试一下：${t.question}${t.math ? ` ${t.math}` : ""}`;
    this.set({ subtitle: plainText(q) });
    void this.speaker.speak(q);
    // 重听、离开时也要从这里出来
    await Promise.race([answered, this.board.ctl.whenAborted()]);
    this.tryDone = true;
    await wait(this.board.ctl, 600);
    this.set({ tryIt: null });
    this.setStatus("speaking");
  }

  async answerTry(input: string) {
    const t = this.doc?.tryIt;
    const s = this.state.tryIt;
    if (!t || !s || s.ok || s.revealed || !input.trim()) {
      return;
    }
    const ok = checkTry(t, input);
    const tries = s.tries + 1;
    this.event("try_answer", {
      data: { ok, n: tries, ms: Date.now() - this.tryShownAt },
    });
    if (ok) {
      this.set({ tryIt: { ...s, tries, ok: true, wrong: undefined } });
      await this.speaker.speak("对了！我们接着看。");
      this.finishTry();
      return;
    }
    if (tries === 1) {
      this.set({ tryIt: { ...s, tries, wrong: input } });
      await this.speaker.speak("不对哦，再想一想。");
    } else {
      this.set({ tryIt: { ...s, tries, wrong: input, hint: t.hint } });
      await this.speaker.speak(`提示一下：${t.hint}`);
    }
  }

  revealTry() {
    const t = this.doc?.tryIt;
    const s = this.state.tryIt;
    if (!t || !s) {
      return;
    }
    this.event("try_reveal", { data: { n: s.tries } });
    this.set({ tryIt: { ...s, revealed: t.answer } });
    void this.speaker
      .speak(`答案是 ${t.answer}。我们接着看。`)
      .then(() => this.finishTry());
  }

  private finishTry() {
    const w = this.tryWaiter;
    this.tryWaiter = null;
    w?.();
  }

  // ───────────── 打断与提问 ─────────────

  pause(via: "button" | "key" | "ask_bar" | "hidden" = "button") {
    const st = this.state.status;
    if (
      this.state.paused ||
      st === "done" ||
      st === "error" ||
      st === "trying"
    ) {
      return;
    }
    this.board.ctl.pause();
    this.speaker.cancel();
    this.pausedAt = Date.now();
    this.resumeStatus = st === "answering" ? "speaking" : st;
    this.resumeSubtitle = this.state.subtitle;
    this.set({ paused: true, status: "paused" });
    this.event("pause", { data: { via } });
  }

  resume() {
    if (!this.state.paused) {
      return;
    }
    this.askAbort?.abort();
    this.speaker.cancel();
    this.collapseCards();
    this.event("resume", { data: { ms: Date.now() - this.pausedAt } });
    this.set({
      paused: false,
      status: this.resumeStatus,
      subtitle: this.resumeSubtitle,
    });
    this.board.ctl.resume();
    this.lookBack();
  }

  /** 提问：讲着的时候先停下；讲完了也能问 */
  async ask(question: string, chip = false) {
    const q = question.trim().slice(0, 300);
    if (!q || !this.doc || this.state.status === "answering") {
      return;
    }
    const wasDone = this.state.status === "done";
    const wasTrying = this.state.status === "trying";
    if (!wasDone && !wasTrying) {
      this.pause("ask_bar");
    }
    const step = Math.max(0, this.state.step);
    const qa: QA = {
      id: `qa${Date.now().toString(36)}`,
      q,
      step,
      say: [],
      card: [],
      offTopic: false,
      pending: true,
    };
    this.set({ qas: [...this.state.qas, qa], status: "answering" });
    this.event("ask", { step, data: { q, chip } });
    const t0 = Date.now();
    this.askAbort = new AbortController();
    let done: QA;
    try {
      const r = await api.ask(this.doc.id, step, q, this.askAbort.signal);
      done = {
        ...qa,
        pending: false,
        say: r.answer.say,
        card: r.answer.offTopic ? [OFF_TOPIC_SAY] : r.answer.card,
        offTopic: r.answer.offTopic,
      };
      this.event("answer", {
        step,
        data: { ms: Date.now() - t0, off: r.answer.offTopic },
      });
      this.replaceQa(done);
      const cardTask = this.placeCard(done, r.answer.mark);
      for (const s of done.say) {
        this.set({ subtitle: plainText(s) });
        if ((await this.speaker.speak(s)) === "cancelled") {
          break;
        }
      }
      await cardTask.catch(() => {});
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") {
        this.replaceQa({ ...qa, pending: false, error: "没问完就继续讲了" });
      } else {
        this.replaceQa({
          ...qa,
          pending: false,
          error: e instanceof Error ? e.message : "出错了，再试一次",
        });
      }
    } finally {
      this.askAbort = null;
      // 等回答的时候状态可能变了（继续、重听）：只有还在「正在想」时才改回去
      if (this.getState().status === "answering") {
        this.setStatus(wasDone ? "done" : wasTrying ? "trying" : "paused");
      }
    }
  }

  private replaceQa(qa: QA) {
    this.set({ qas: this.state.qas.map((x) => (x.id === qa.id ? qa : x)) });
  }

  /** 问答卡：桌面放问答列和当前行对齐，手机插在当前写到的地方 */
  private async placeCard(qa: QA, mark: Mark | null) {
    const sz = SIZES[this.mode];
    const col = this.flow.cols.qa;
    const qLines = wrapPlain(`问：${qa.q}`, sz.card, col.w - 24);
    const aLines = wrapPlain(
      plainText(qa.card.join("\n") || qa.say.join("")),
      sz.card,
      col.w - 24,
    );
    const lh = sz.card * 1.35;
    const h = 12 + qLines.length * lh + 6 + aLines.length * lh + 12;
    const r = this.flow.qa(h, this.lastLine?.y ?? this.flow.stepY);
    const bg = rectEl(r, "#fcc419", "#fff9db", { width: 1.2 });
    const qt = textEl(qLines.join("\n"), r.x + 12, r.y + 12, sz.card, GREY);
    const at = textEl(
      aLines.join("\n"),
      r.x + 12,
      r.y + 12 + qLines.length * lh + 6,
      sz.card,
      INK,
    );
    const ids = [bg.id, qt.id, at.id];
    if (this.mode === "phone") {
      this.tag(qa.step, [bg, qt, at]);
      this.openCards.push({ qa, rect: r, ids });
    }
    this.board.put([bg, qt]);
    this.board.focus(r, false);
    const drawing = this.board.draw([at], {
      ctl: this.qaCtl,
      fast: 2.5,
      pointer: false,
    });
    if (mark) {
      await this.drawMark(qa.step, mark, MARK_COLORS.answer, this.qaCtl);
    }
    await drawing;
  }

  /** 手机：继续讲时把这次停下来时出的卡折成一行（产品需求 5.2，12-14 暂定） */
  private collapseCards() {
    if (this.mode !== "phone" || !this.openCards.length) {
      return;
    }
    const sz = SIZES[this.mode];
    const chipH = sz.card * 1.35 + 14;
    const cards = this.openCards;
    this.openCards = [];
    const rects = this.flow.collapse(
      cards.map((c) => c.rect),
      chipH,
    );
    const remove = new Set(cards.flatMap((c) => c.ids));
    this.board.remove(remove);
    const add: ExcalidrawElement[] = [];
    cards.forEach((c, k) => {
      const r = rects[k];
      const label =
        `💬 ${c.qa.q}`.slice(0, 22) + (c.qa.q.length > 20 ? "…" : "");
      const bg = rectEl(r, "#fcc419", "#fff9db", { width: 1 });
      const t = textEl(`${label}  （点开）`, r.x + 10, r.y + 7, sz.card, GREY);
      this.tag(c.qa.step, [bg, t]);
      this.chips.push({ qa: c.qa.id, rect: r });
      add.push(bg, t);
    });
    this.board.put(add);
  }

  /** 手机上折起来的卡，点一下看全文 */
  chips: Array<{ qa: string; rect: Rect }> = [];

  chipAt(x: number, y: number) {
    return (
      this.chips.find(
        (c) =>
          x >= c.rect.x &&
          x <= c.rect.x + c.rect.w &&
          y >= c.rect.y &&
          y <= c.rect.y + c.rect.h,
      )?.qa ?? null
    );
  }

  // ───────────── 其他控制 ─────────────

  replay() {
    const st = this.state.status;
    if (!this.doc || this.state.step < 0 || st === "done" || st === "error") {
      return;
    }
    this.event("replay");
    this.speaker.cancel();
    this.askAbort?.abort();
    this.set({ paused: false, tryIt: null });
    this.tryWaiter = null;
    this.board.ctl.abort(new Replay("replay"));
  }

  setRate(rate: number) {
    this.speaker.rate = rate;
    this.board.speed.rate = rate;
    this.set({ rate });
    this.event("setting", { data: { rate } });
  }

  setMuted(muted: boolean) {
    this.speaker.muted = muted;
    if (muted) {
      // 正在说的这句马上停，按阅读速度接着走
      if (!this.state.paused) {
        this.speaker.cancel();
      }
    }
    this.set({ muted });
    this.event("setting", { data: { muted } });
  }

  backToTeacher() {
    this.board.backToTeacher();
    this.set({ follow: true });
  }

  destroy() {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    if (!this.finished && this.doc) {
      this.event("leave", { data: { ms: Date.now() - this.t0 } });
    }
    this.speaker.cancel();
    this.askAbort?.abort();
    this.board.ctl.abort(new Leave("leave"));
    this.qaCtl.abort(new Leave("leave"));
    this.planFailed(new Leave("leave"));
    this.listeners.clear();
  }
}
