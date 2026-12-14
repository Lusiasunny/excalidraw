/**
 * AI 讲题（/teacher）：拍题 → 识题确认 → 老师边讲边写。交互参考 Gauth：首页一个大的拍题按钮，
 * 识题后先确认题目，讲题页一边是老师（字幕、状态、控制、提问），一边是白板；手机上老师条在上、提问栏在下。
 *
 * 只在 /teacher 路径按需加载，原来的白板页面不受影响（excalidraw-app/index.tsx）。
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {
  Excalidraw,
  exportScene,
  viewportCoordsToSceneCoords,
} from "@excalidraw/excalidraw";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { buildFigure } from "../../board-core/figure/index";
import { toSVG } from "../../board-core/figure/svg";
import { planFigure } from "../../board-core/lesson/figrules";
import { plainText } from "../../board-core/teach/write";

import { api, ApiError, EventLog, planLesson, takeInvite } from "./api";
import { Board, loadMathJax, warmMathJax } from "./board";
import { downscale, imageFromPaste, loadPhoto, savePhoto } from "./photo";
import { Player, STATUS_TEXT } from "./player";
import { TESTING } from "./testKnob";
import { Speaker } from "./tts";

import "./teacher.scss";

import type { Report } from "./api";
import type { PlayerState, QA } from "./player";
import type {
  Glyphs,
  LessonDoc,
  LessonFigure,
  LessonSummary,
  PlanStreamEvent,
  Recognized,
} from "../../board-core/lesson/doc";

// ───────────────────────── 备课会话（识题后马上开始，学生确认时多半已经在路上了） ─────────────────────────

class PlanSession {
  events: PlanStreamEvent[] = [];
  private listeners = new Set<(e: PlanStreamEvent) => void>();
  private ctrl = new AbortController();

  constructor(public problem: Recognized) {
    planLesson(problem, (e) => this.emit(e), this.ctrl.signal).catch(
      (err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        this.emit({
          type: "error",
          message: err instanceof Error ? err.message : "出错了，再试一次",
        });
      },
    );
  }

  private emit(e: PlanStreamEvent) {
    this.events.push(e);
    this.listeners.forEach((f) => f(e));
  }

  attach(fn: (e: PlanStreamEvent) => void) {
    this.events.forEach(fn);
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  same(p: Recognized) {
    return p.text === this.problem.text && p.subject === this.problem.subject;
  }

  abort() {
    this.ctrl.abort();
    this.listeners.clear();
  }
}

const isPhone = () => window.matchMedia("(max-width: 600px)").matches;

const SUBJECTS: Recognized["subject"][] = ["数学", "物理", "化学"];

const fmtDate = (t: number) => {
  const d = new Date(t);
  const today = new Date();
  const same = d.toDateString() === today.toDateString();
  return same
    ? `今天 ${String(d.getHours()).padStart(2, "0")}:${String(
        d.getMinutes(),
      ).padStart(2, "0")}`
    : `${d.getMonth() + 1}月${d.getDate()}日`;
};

/** 图程序 → SVG 预览（识题确认页） */
const figureSvg = (program: string, labels?: string[]) => {
  try {
    const fig = buildFigure(program, { labels });
    const svg = toSVG(fig, 0);
    return svg.replace(
      "<svg ",
      `<svg class="tc-figsvg" viewBox="0 0 ${fig.w} ${fig.h}" `,
    );
  } catch {
    return null;
  }
};

// ───────────────────────── 页面 ─────────────────────────

type Page =
  | { name: "home" }
  | { name: "recognize"; photo: string }
  | { name: "confirm"; photo: string; problem: Recognized; ms: number }
  | {
      name: "lesson";
      problem: Recognized;
      photo: string | null;
      session?: PlanSession;
      saved?: { doc: LessonDoc; glyphs: Glyphs };
    };

export default function TeacherApp() {
  const [invite] = useState(() => takeInvite());
  const [page, setPage] = useState<Page>({ name: "home" });
  const session = useRef<PlanSession | null>(null);
  const log = useMemo(() => new EventLog(), []);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    document.title = "AI 讲题";
    document.documentElement.classList.add("teacher-root");
    const flush = () => log.beacon();
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.documentElement.classList.remove("teacher-root");
    };
  }, [log]);

  // 地址里带 ?id= 的打开那道题（刷新、回看）
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("id");
    if (!invite || !id || !/^[a-z0-9]{12}$/.test(id)) {
      return;
    }
    void openSaved(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invite]);

  useEffect(() => {
    const onPop = () => {
      if (!new URLSearchParams(window.location.search).get("id")) {
        setPage({ name: "home" });
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const go = useCallback((p: Page, push = true) => {
    setError(null);
    if (p.name === "home") {
      window.history.pushState(null, "", "/teacher");
    } else if (push && p.name === "lesson" && p.saved) {
      window.history.pushState(null, "", `/teacher?id=${p.saved.doc.id}`);
    }
    setPage(p);
  }, []);

  const startPhoto = useCallback(async (file: Blob) => {
    setError(null);
    let photo: string;
    try {
      photo = await downscale(file);
    } catch (e) {
      setError(e instanceof Error ? e.message : "图片打不开");
      return;
    }
    setPage({ name: "recognize", photo });
  }, []);

  const openSaved = useCallback(
    async (id: string) => {
      try {
        const r = await api.get(id);
        const photo = await loadPhoto(id);
        go(
          {
            name: "lesson",
            problem: r.lesson.problem,
            photo,
            saved: { doc: r.lesson, glyphs: r.glyphs },
          },
          false,
        );
        window.history.replaceState(null, "", `/teacher?id=${id}`);
      } catch (e) {
        setError(e instanceof Error ? e.message : "打不开这道题");
      }
    },
    [go],
  );

  if (!invite) {
    return (
      <div className="tc tc-center">
        <div className="tc-card tc-narrow">
          <h2>AI 讲题</h2>
          <p>
            需要老师给你的邀请链接才能用。请向老师要一个链接，用它打开这个页面。
          </p>
        </div>
      </div>
    );
  }

  if (page.name === "recognize") {
    return (
      <Recognizing
        photo={page.photo}
        onDone={(problem, ms) => {
          session.current?.abort();
          session.current = new PlanSession(problem);
          setPage({ name: "confirm", photo: page.photo, problem, ms });
        }}
        onCancel={() => go({ name: "home" })}
      />
    );
  }
  if (page.name === "confirm") {
    return (
      <Confirm
        photo={page.photo}
        problem={page.problem}
        session={session.current}
        onRetake={() => {
          session.current?.abort();
          session.current = null;
          go({ name: "home" });
        }}
        onReRecognize={() => {
          session.current?.abort();
          session.current = null;
          setPage({ name: "recognize", photo: page.photo });
        }}
        onStart={(problem) => {
          let s = session.current;
          if (!s || !s.same(problem)) {
            s?.abort();
            s = new PlanSession(problem);
          }
          session.current = null;
          setPage({ name: "lesson", problem, photo: page.photo, session: s });
        }}
      />
    );
  }
  if (page.name === "lesson") {
    return (
      <Lesson
        key={page.saved?.doc.id ?? "live"}
        problem={page.problem}
        photo={page.photo}
        session={page.session}
        saved={page.saved}
        log={log}
        onHome={() => {
          page.session?.abort();
          go({ name: "home" });
        }}
      />
    );
  }
  return <Home error={error} onPhoto={startPhoto} onOpen={openSaved} />;
}

// ───────────────────────── 首页 ─────────────────────────

/** 报告里程序算好的几个数字（夜间任务写的 facts.chips）；格式不对就不显示 */
const reportChips = (r: Report): { label: string; value: string }[] => {
  const chips = (r.facts as { chips?: unknown }).chips;
  return Array.isArray(chips)
    ? chips.filter(
        (c): c is { label: string; value: string } =>
          typeof c?.label === "string" && typeof c?.value === "string",
      )
    : [];
};

function Home(props: {
  error: string | null;
  onPhoto: (f: Blob) => void;
  onOpen: (id: string) => void;
}) {
  const camera = useRef<HTMLInputElement>(null);
  const album = useRef<HTMLInputElement>(null);
  const [lessons, setLessons] = useState<LessonSummary[] | null>(null);
  const [report, setReport] = useState<{
    date: string;
    report: Report | null;
  } | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const { onPhoto } = props;

  useEffect(() => {
    api.list().then(
      (r) => setLessons(r.lessons),
      (e) => setListError(e instanceof ApiError ? e.message : "列表没取到"),
    );
    api.report().then(setReport, () => {});
  }, []);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const f = imageFromPaste(e);
      if (f) {
        e.preventDefault();
        onPhoto(f);
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [onPhoto]);

  const pick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (f) {
      onPhoto(f);
    }
  };

  return (
    <div className="tc tc-home">
      <header className="tc-top">
        <div className="tc-logo">
          <TeacherAvatar size={30} />
          <span>AI 讲题</span>
        </div>
        <span className="tc-sub">初中数学 · 物理 · 化学</span>
      </header>

      <section className="tc-hero">
        <h1>拍一道题，老师边讲边写给你看</h1>
        <p>老师会读题、画图、一步一步讲；没听懂随时打断提问。</p>
        <button
          className="tc-snap"
          onClick={() => camera.current?.click()}
          aria-label="拍题"
        >
          <CameraIcon />
          <span>拍题</span>
        </button>
        <div className="tc-hero-alt">
          <button className="tc-link" onClick={() => album.current?.click()}>
            从相册选
          </button>
          <span className="tc-dot">·</span>
          <span className="tc-paste">电脑上可以直接粘贴截图（Ctrl/⌘ + V）</span>
        </div>
        <input
          ref={camera}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={pick}
        />
        <input
          ref={album}
          type="file"
          accept="image/*"
          hidden
          onChange={pick}
        />
        {props.error && <div className="tc-error">{props.error}</div>}
      </section>

      {report?.report && (
        <section className="tc-card tc-report">
          <div className="tc-card-head">
            <h3>学习报告</h3>
            <span className="tc-sub">{report.date}</span>
          </div>
          {reportChips(report.report).length > 0 && (
            <div className="tc-report-chips">
              {reportChips(report.report).map((c) => (
                <span key={c.label}>
                  <b>{c.value}</b>
                  {c.label}
                </span>
              ))}
            </div>
          )}
          <p className="tc-report-text">{report.report.text}</p>
        </section>
      )}

      <section className="tc-card">
        <div className="tc-card-head">
          <h3>我的题</h3>
          {lessons && <span className="tc-sub">{lessons.length} 道</span>}
        </div>
        {listError && <div className="tc-error">{listError}</div>}
        {!lessons && !listError && <div className="tc-muted">正在加载…</div>}
        {lessons && !lessons.length && (
          <div className="tc-muted">还没有题。拍一道试试。</div>
        )}
        <ul className="tc-list">
          {lessons?.map((l) => (
            <li key={l.id}>
              <button onClick={() => props.onOpen(l.id)}>
                <span className={`tc-chip tc-chip-${l.subject}`}>
                  {l.subject}
                </span>
                <span className="tc-list-title">
                  {l.title.replace(/^\d+[.．、]\s*/, "")}
                </span>
                <span className="tc-list-date">{fmtDate(l.createdAt)}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

// ───────────────────────── 识题中 ─────────────────────────

/**
 * 识题、看题的时候，空闲里先把公式排版工具（2.2 MB）加载好，开讲后不再卡这一下。
 * 只排一次、离开页面也不取消（12-15 界面测试：确认页停留短，空闲回调被取消，
 * 结果开讲时才加载，手机上卡了 59 ms）。
 */
let mathJaxQueued = false;
const preloadMathJax = () => {
  if (mathJaxQueued) {
    return;
  }
  mathJaxQueued = true;
  const w = window as Window & {
    requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number;
  };
  const idle = (cb: () => void) => {
    if (w.requestIdleCallback) {
      w.requestIdleCallback(cb, { timeout: 2000 });
    } else {
      window.setTimeout(cb, 800);
    }
  };
  // 加载和热身分两次空闲做，各占一小段
  idle(
    () =>
      void loadMathJax().then(
        () => idle(warmMathJax),
        () => {},
      ),
  );
};

function Recognizing(props: {
  photo: string;
  onDone: (p: Recognized, ms: number) => void;
  onCancel: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const { photo, onDone } = props;

  useEffect(preloadMathJax, []);

  useEffect(() => {
    const ctrl = new AbortController();
    const t0 = Date.now();
    api.recognize(photo, ctrl.signal).then(
      (r) => onDone(r.problem, Date.now() - t0),
      (e: unknown) => {
        if (!(e instanceof DOMException && e.name === "AbortError")) {
          setError(e instanceof Error ? e.message : "出错了，再试一次");
        }
      },
    );
    const iv = window.setInterval(() => setTick((x) => x + 1), 1000);
    return () => {
      ctrl.abort();
      window.clearInterval(iv);
    };
  }, [photo, onDone]);

  return (
    <div className="tc tc-center">
      <div className="tc-card tc-narrow tc-recog">
        <div className={`tc-scan ${error ? "" : "on"}`}>
          <img src={photo} alt="题目照片" />
        </div>
        {error ? (
          <>
            <div className="tc-error">{error}</div>
            <p className="tc-muted">
              拍的时候让题目占满画面、光线亮一些、只拍一道题。
            </p>
            <div className="tc-row">
              <button className="tc-btn" onClick={props.onCancel}>
                重拍
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="tc-status-line">
              <span className="tc-spinner" />
              正在看题…{tick > 3 ? ` ${tick} 秒` : ""}
            </div>
            <button className="tc-link" onClick={props.onCancel}>
              取消
            </button>
          </>
        )}
      </div>
    </div>
  );
}

// ───────────────────────── 识题确认 ─────────────────────────

function Confirm(props: {
  photo: string;
  problem: Recognized;
  session: PlanSession | null;
  onRetake: () => void;
  onReRecognize: () => void;
  onStart: (p: Recognized) => void;
}) {
  const [text, setText] = useState(props.problem.text);
  const [subject, setSubject] = useState(props.problem.subject);
  const [fig, setFig] = useState<LessonFigure | null>(null);
  const [planNote, setPlanNote] = useState("");

  useEffect(preloadMathJax, []);

  // 规则就能画的图（斜面、光具座、实验装置）马上出预览；其他的等备课发来
  const rulePreview = useMemo(() => {
    const plan = planFigure(props.problem);
    return plan.how === "rule" ? figureSvg(plan.program) : null;
  }, [props.problem]);

  useEffect(
    () =>
      props.session?.attach((e) => {
        if (e.type === "figure") {
          setFig(e.figure);
        } else if (e.type === "done") {
          setFig(e.lesson.figure);
        } else if (e.type === "status") {
          setPlanNote(e.text);
        }
      }),
    [props.session],
  );

  const planned =
    fig && fig.program && fig.how !== "photo"
      ? figureSvg(fig.program, fig.labels)
      : null;
  const preview = planned ?? rulePreview;
  const howNote =
    fig?.how === "photo"
      ? "这张图比较复杂，讲的时候用你拍的原图。"
      : !props.problem.figure
      ? "这道题没有图。"
      : preview
      ? "重画的图（和右边的照片对一下）"
      : "老师正在重画这张图…";

  return (
    <div className="tc tc-confirm">
      <header className="tc-top">
        <button className="tc-back" onClick={props.onRetake} aria-label="返回">
          ‹
        </button>
        <span className="tc-title">题目对吗？</span>
        <span />
      </header>
      <div className="tc-confirm-body">
        <section className="tc-card">
          <div className="tc-seg">
            {SUBJECTS.map((s) => (
              <button
                key={s}
                className={s === subject ? "on" : ""}
                onClick={() => setSubject(s)}
              >
                {s}
              </button>
            ))}
          </div>
          <textarea
            className="tc-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={Math.min(12, Math.max(4, text.split("\n").length + 2))}
            aria-label="识别出的题目"
          />
          <p className="tc-muted">字认错了可以直接改。</p>
        </section>
        <section className="tc-card tc-compare">
          <div>
            <div className="tc-sub">{howNote}</div>
            {preview ? (
              <div
                className="tc-figbox"
                dangerouslySetInnerHTML={{ __html: preview }}
              />
            ) : props.problem.figure && fig?.how !== "photo" ? (
              <div className="tc-figbox tc-muted">
                <span className="tc-spinner" /> {planNote || "正在画图…"}
              </div>
            ) : null}
          </div>
          <div>
            <div className="tc-sub">原照片</div>
            <img className="tc-photo" src={props.photo} alt="原照片" />
          </div>
        </section>
      </div>
      <footer className="tc-actions">
        <button className="tc-btn" onClick={props.onReRecognize}>
          重新识别
        </button>
        <button className="tc-btn" onClick={props.onRetake}>
          重拍
        </button>
        <button
          className="tc-btn tc-primary"
          disabled={text.trim().length < 4}
          onClick={() =>
            props.onStart({ ...props.problem, text: text.trim(), subject })
          }
        >
          开始讲题
        </button>
      </footer>
    </div>
  );
}

// ───────────────────────── 讲题 ─────────────────────────

const CHIPS = ["没听懂这一步", "为什么可以这样？", "这个数怎么来的？"];

function Lesson(props: {
  problem: Recognized;
  photo: string | null;
  session?: PlanSession;
  saved?: { doc: LessonDoc; glyphs: Glyphs };
  log: EventLog;
  onHome: () => void;
}) {
  const [excalidraw, setExcalidraw] = useState<ExcalidrawImperativeAPI | null>(
    null,
  );
  const [phone, setPhone] = useState(isPhone);
  const [player, setPlayer] = useState<Player | null>(null);
  const speaker = useMemo(() => new Speaker(), []);
  const [started, setStarted] = useState(false);
  const [showQa, setShowQa] = useState<string | null>(null);
  const [showPhoto, setShowPhoto] = useState(false);
  const [saving, setSaving] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const { session, saved, log, problem, photo } = props;

  // 从「我的题」直接打开的题没经过识题和确认页：在等学生点「开始」的时候加载
  useEffect(preloadMathJax, []);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 600px)");
    const on = () => setPhone(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  // 白板好了、学生点了开讲：建播放器（手机和桌面排版不同，转屏换排版时从头讲）
  useEffect(() => {
    if (!excalidraw || !started) {
      return;
    }
    const board = new Board(excalidraw, phone ? "phone" : "desk");
    board.clear();
    const p = new Player({
      board,
      speaker,
      log,
      mode: phone ? "phone" : "desk",
      problem,
      photo,
      replay: !!saved,
    });
    let detach: (() => void) | undefined;
    if (saved) {
      p.setLesson(saved.doc, saved.glyphs);
    } else if (session) {
      detach = session.attach((e) => {
        if (e.type === "done" && photo) {
          void savePhoto(e.lesson.id, photo);
          window.history.replaceState(null, "", `/teacher?id=${e.lesson.id}`);
        }
        p.onPlanEvent(e);
      });
    }
    setPlayer(p);
    if (TESTING) {
      (window as unknown as { __teacher: object }).__teacher = {
        api: excalidraw,
        board,
        player: p,
      };
    }
    void p.run();
    const onResize = () => board.relayout();
    window.addEventListener("resize", onResize);
    const onVis = () => {
      if (document.hidden) {
        p.pause("hidden");
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      detach?.();
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVis);
      p.destroy();
      board.destroy();
      void log.flush();
    };
  }, [
    excalidraw,
    started,
    phone,
    speaker,
    log,
    problem,
    photo,
    saved,
    session,
  ]);

  const noopSubscribe = useCallback(() => () => {}, []);
  const st: PlayerState | null = useSyncExternalStore(
    player?.subscribe ?? noopSubscribe,
    player?.getState ?? (() => null),
  );

  // 空格键：打断 / 继续（输入框里不算）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Space" || !player || !st) {
        return;
      }
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, button")) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (st.paused) {
        player.resume();
      } else {
        player.pause("key");
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [player, st]);

  // 手机上折起来的问答卡：点一下看全文
  const down = useRef<{ x: number; y: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    down.current = { x: e.clientX, y: e.clientY };
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = down.current;
    down.current = null;
    if (
      !d ||
      !excalidraw ||
      !player ||
      Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8
    ) {
      return;
    }
    const s = excalidraw.getAppState();
    const p = viewportCoordsToSceneCoords(
      { clientX: e.clientX, clientY: e.clientY },
      s,
    );
    const id = player.chipAt(p.x, p.y);
    if (id) {
      setShowQa(id);
    }
  };

  const savePng = async () => {
    if (!excalidraw || !player) {
      return;
    }
    setSaving(true);
    try {
      const blob = await exportScene({
        type: "png",
        data: {
          elements: excalidraw.getSceneElements(),
          files: excalidraw.getFiles(),
          appState: { viewBackgroundColor: "#ffffff" } as never,
        },
        config: { padding: 28, scale: 2 },
      });
      const name = `讲题-${new Date().toISOString().slice(0, 10)}.png`;
      const file = new File([blob], name, { type: "image/png" });
      const nav = navigator as Navigator & {
        canShare?: (d: object) => boolean;
      };
      if (phone && nav.canShare?.({ files: [file] })) {
        await navigator
          .share({ files: [file], title: "讲题板书" })
          .catch(() => {});
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      }
      log.add({ kind: "save_png", lesson: st?.lessonId ?? undefined });
    } finally {
      setSaving(false);
    }
  };

  const start = () => {
    speaker.unlock();
    setStarted(true);
  };

  const qa = showQa ? st?.qas.find((q) => q.id === showQa) ?? null : null;

  return (
    <div className={`tc tc-lesson ${phone ? "is-phone" : "is-desk"}`}>
      {phone ? (
        <PhoneTop st={st} onHome={props.onHome} />
      ) : (
        <DeskPanel
          st={st}
          player={player}
          onHome={props.onHome}
          onSave={savePng}
          saving={saving}
          onPhoto={photo ? () => setShowPhoto(true) : null}
          onOpenQa={setShowQa}
        />
      )}
      <div
        className="tc-board"
        ref={wrap}
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
      >
        <Excalidraw
          onExcalidrawAPI={setExcalidraw}
          viewModeEnabled
          ui={false}
          interaction={{ enabled: { navigation: true } }}
          handleKeyboardGlobally={false}
          autoFocus={false}
          initialData={{ appState: { viewBackgroundColor: "#ffffff" } }}
        />
        {st && !st.follow && (
          <button className="tc-follow" onClick={() => player?.backToTeacher()}>
            回到老师这里
          </button>
        )}
        {!started && (
          <div className="tc-start">
            <div className="tc-card tc-narrow">
              <TeacherAvatar size={56} />
              <h3>{saved ? "再讲一遍这道题" : "老师准备好了"}</h3>
              <p className="tc-muted">
                {speaker.hasVoice
                  ? "打开声音听老师讲；"
                  : "这台设备没有中文语音，老师会用字幕讲；"}
                没听懂随时点「打断」提问。
              </p>
              <button className="tc-btn tc-primary tc-big" onClick={start}>
                开始
              </button>
            </div>
          </div>
        )}
        {phone && st?.tryIt && player && (
          <TryCard st={st} player={player} floating />
        )}
      </div>
      {phone && (
        <PhoneBottom
          st={st}
          player={player}
          onSave={savePng}
          onOpenQa={setShowQa}
        />
      )}
      {qa && <QaSheet qa={qa} onClose={() => setShowQa(null)} />}
      {showPhoto && photo && (
        <div className="tc-modal" onClick={() => setShowPhoto(false)}>
          <img src={photo} alt="原题照片" />
        </div>
      )}
    </div>
  );
}

// ───────────────────────── 讲题页的部件 ─────────────────────────

function statusLine(st: PlayerState | null) {
  if (!st) {
    return "";
  }
  if (st.status === "error") {
    return st.error ?? "出错了";
  }
  if (
    (st.status === "planning" || st.status === "reading") &&
    !st.lessonId &&
    st.planText
  ) {
    return `${STATUS_TEXT[st.status]}（${st.planText}）`;
  }
  return STATUS_TEXT[st.status];
}

function Controls({
  st,
  player,
  compact,
}: {
  st: PlayerState | null;
  player: Player | null;
  compact?: boolean;
}) {
  if (!st || !player) {
    return null;
  }
  const busy = st.status !== "done" && st.status !== "error";
  return (
    <div className={`tc-controls ${compact ? "compact" : ""}`}>
      {busy && st.status !== "trying" && (
        <button
          className={`tc-btn ${st.paused ? "tc-primary" : "tc-warn"}`}
          onClick={() => (st.paused ? player.resume() : player.pause("button"))}
        >
          {st.paused ? "▶ 继续" : "✋ 打断"}
        </button>
      )}
      {busy && st.step >= 0 && (
        <button className="tc-btn" onClick={() => player.replay()}>
          ↻ 重听这一步
        </button>
      )}
      <div className="tc-seg small" role="group" aria-label="语速">
        {[0.8, 1, 1.25].map((r) => (
          <button
            key={r}
            className={st.rate === r ? "on" : ""}
            onClick={() => player.setRate(r)}
          >
            {r}×
          </button>
        ))}
      </div>
      <button className="tc-btn" onClick={() => player.setMuted(!st.muted)}>
        {st.muted ? "🔇 静音中" : "🔊 声音"}
      </button>
    </div>
  );
}

function AskBox({
  st,
  player,
}: {
  st: PlayerState | null;
  player: Player | null;
}) {
  const [q, setQ] = useState("");
  if (!st || !player) {
    return null;
  }
  if (!st.canAsk) {
    return (
      <div className="tc-muted tc-askwait">
        老师还在备课，开始讲步骤后就能提问。
      </div>
    );
  }
  const send = (text: string, chip: boolean) => {
    if (!text.trim()) {
      return;
    }
    void player.ask(text, chip);
    setQ("");
  };
  const busy = st.status === "answering";
  return (
    <div className="tc-ask">
      <div className="tc-chips">
        {CHIPS.map((c) => (
          <button key={c} disabled={busy} onClick={() => send(c, true)}>
            {c}
          </button>
        ))}
      </div>
      <form
        className="tc-askrow"
        onSubmit={(e) => {
          e.preventDefault();
          send(q, false);
        }}
      >
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="打字问老师…"
          maxLength={300}
          onFocus={() => {
            if (st.status === "speaking" || st.status === "reading") {
              player.pause("ask_bar");
            }
          }}
        />
        <button className="tc-btn tc-primary" disabled={busy || !q.trim()}>
          问
        </button>
      </form>
    </div>
  );
}

function TryCard({
  st,
  player,
  floating,
}: {
  st: PlayerState;
  player: Player;
  floating?: boolean;
}) {
  const t = st.tryIt!;
  const [v, setV] = useState("");
  const done = t.ok || !!t.revealed;
  return (
    <div
      className={`tc-try ${floating ? "floating" : ""} ${
        t.wrong && !done ? "wrong" : ""
      } ${t.ok ? "ok" : ""}`}
    >
      <div className="tc-try-head">你来试</div>
      <div className="tc-try-q">
        {plainText(`${t.question}${t.math ? ` ${t.math}` : ""}`)}
      </div>
      {t.kind === "choice" && t.options ? (
        <div className="tc-options">
          {t.options.map((o) => (
            <button
              key={o}
              disabled={done}
              className={
                t.wrong === o
                  ? "bad"
                  : t.ok && t.revealed !== o && v === o
                  ? "good"
                  : ""
              }
              onClick={() => {
                setV(o);
                void player.answerTry(o);
              }}
            >
              {o}
            </button>
          ))}
        </div>
      ) : t.kind === "reveal" ? null : (
        <form
          className="tc-askrow"
          onSubmit={(e) => {
            e.preventDefault();
            void player.answerTry(v);
          }}
        >
          <input
            value={v}
            onChange={(e) => setV(e.target.value)}
            placeholder="写你的答案"
            disabled={done}
            inputMode="text"
          />
          <button className="tc-btn tc-primary" disabled={done || !v.trim()}>
            提交
          </button>
        </form>
      )}
      {t.ok && <div className="tc-good">对了！</div>}
      {t.wrong && !done && (
        <div className="tc-bad">不对哦{t.tries >= 2 ? "" : "，再想一想"}</div>
      )}
      {t.hint && !done && <div className="tc-hint">提示：{t.hint}</div>}
      {t.revealed && <div className="tc-good">答案：{t.revealed}</div>}
      {!done && (
        <button className="tc-link" onClick={() => player.revealTry()}>
          {t.kind === "reveal" ? "想好了，看答案" : "看答案"}
        </button>
      )}
    </div>
  );
}

function QaList({
  st,
  onOpen,
}: {
  st: PlayerState;
  onOpen: (id: string) => void;
}) {
  if (!st.qas.length) {
    return null;
  }
  return (
    <div className="tc-qalist">
      <div className="tc-sub">问答（{st.qas.length}）</div>
      {st.qas.map((q) => (
        <button key={q.id} onClick={() => onOpen(q.id)}>
          <span className="tc-q">问：{q.q}</span>
          <span className="tc-a">
            {q.pending
              ? "老师在想…"
              : q.error ?? plainText(q.card[0] ?? q.say[0] ?? "")}
          </span>
        </button>
      ))}
    </div>
  );
}

function QaSheet({ qa, onClose }: { qa: QA; onClose: () => void }) {
  return (
    <div className="tc-modal" onClick={onClose}>
      <div className="tc-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="tc-card-head">
          <h3>问答</h3>
          <button className="tc-link" onClick={onClose}>
            关闭
          </button>
        </div>
        <p className="tc-q">问：{qa.q}</p>
        {qa.pending && <p className="tc-muted">老师在想…</p>}
        {qa.error && <p className="tc-error">{qa.error}</p>}
        {qa.say.map((s, i) => (
          <p key={`s${i}`}>{plainText(s)}</p>
        ))}
        {qa.card.length > 0 && (
          <div className="tc-qacard">
            {qa.card.map((s, i) => (
              <p key={`c${i}`}>{plainText(s)}</p>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function DeskPanel(props: {
  st: PlayerState | null;
  player: Player | null;
  onHome: () => void;
  onSave: () => void;
  saving: boolean;
  onPhoto: (() => void) | null;
  onOpenQa: (id: string) => void;
}) {
  const { st, player } = props;
  return (
    <aside className="tc-panel">
      <div className="tc-panel-top">
        <button
          className="tc-back"
          onClick={props.onHome}
          aria-label="返回首页"
        >
          ‹
        </button>
        <TeacherAvatar
          size={44}
          talking={st?.status === "speaking" || st?.status === "reading"}
        />
        <div>
          <div className="tc-name">AI 老师</div>
          <div className={`tc-status s-${st?.status ?? "idle"}`}>
            {statusLine(st)}
          </div>
        </div>
      </div>
      <div className="tc-subtitle" aria-live="polite">
        {st?.subtitle || " "}
      </div>
      {st?.confidence === "unsure" && (
        <div className="tc-unsure">
          这道题老师没有完全把握，讲完请对一下答案。
        </div>
      )}
      {st && st.steps.length > 0 && (
        <ol className="tc-steps">
          {st.steps.map((s, i) => (
            <li
              key={i}
              className={i === st.step ? "on" : i < st.step ? "past" : ""}
            >
              {plainText(s)}
            </li>
          ))}
        </ol>
      )}
      {st?.tryIt && player && <TryCard st={st} player={player} />}
      <Controls st={st} player={player} />
      <AskBox st={st} player={player} />
      {st && <QaList st={st} onOpen={props.onOpenQa} />}
      <div className="tc-panel-foot">
        {props.onPhoto && (
          <button className="tc-link" onClick={props.onPhoto}>
            看原题照片
          </button>
        )}
        <button
          className="tc-link"
          onClick={props.onSave}
          disabled={props.saving || !st}
        >
          {props.saving ? "正在存…" : "板书存成图片"}
        </button>
      </div>
    </aside>
  );
}

function PhoneTop({
  st,
  onHome,
}: {
  st: PlayerState | null;
  onHome: () => void;
}) {
  const [open, setOpen] = useState(false);
  // 打断和继续都只在底栏（拇指够得着的地方）：12-15 界面测试时顶部还有一个 ✋，两个打断按钮重复
  return (
    <header className={`tc-phone-top ${open ? "open" : ""}`}>
      <button className="tc-back" onClick={onHome} aria-label="返回首页">
        ‹
      </button>
      <TeacherAvatar
        size={32}
        talking={st?.status === "speaking" || st?.status === "reading"}
      />
      <button
        className="tc-phone-sub"
        onClick={() => setOpen(!open)}
        aria-label="字幕，点一下展开"
      >
        <span className={`tc-status s-${st?.status ?? "idle"}`}>
          {statusLine(st)}
        </span>
        <span className="tc-subtitle">{st?.subtitle || " "}</span>
      </button>
    </header>
  );
}

function PhoneBottom(props: {
  st: PlayerState | null;
  player: Player | null;
  onSave: () => void;
  onOpenQa: (id: string) => void;
}) {
  const { st, player } = props;
  const [more, setMore] = useState(false);
  if (!st || !player) {
    return null;
  }
  const asking = st.paused || st.status === "answering" || st.status === "done";
  return (
    <footer className="tc-phone-bottom">
      {asking ? (
        <>
          {st.paused && (
            <div className="tc-row">
              <span className="tc-paused-note">已暂停，可以问老师</span>
              <button
                className="tc-btn tc-primary"
                onClick={() => player.resume()}
              >
                ▶ 继续讲
              </button>
            </div>
          )}
          <AskBox st={st} player={player} />
        </>
      ) : (
        <div className="tc-row">
          {st.status !== "trying" && st.status !== "error" && (
            <button
              className="tc-btn tc-warn grow"
              onClick={() => player.pause("button")}
            >
              ✋ 打断提问
            </button>
          )}
          {st.step >= 0 && st.status !== "error" && (
            <button className="tc-btn" onClick={() => player.replay()}>
              ↻ 重听
            </button>
          )}
          <button
            className="tc-btn"
            onClick={() => setMore(!more)}
            aria-label="更多"
          >
            ⋯
          </button>
        </div>
      )}
      {(more || st.status === "done") && (
        <div className="tc-more">
          <Controls st={st} player={player} compact />
          <div className="tc-row">
            {st.qas.length > 0 && (
              <button
                className="tc-link"
                onClick={() => props.onOpenQa(st.qas[st.qas.length - 1].id)}
              >
                看问答（{st.qas.length}）
              </button>
            )}
            <button className="tc-link" onClick={props.onSave}>
              板书存成图片
            </button>
          </div>
        </div>
      )}
    </footer>
  );
}

function TeacherAvatar({ size, talking }: { size: number; talking?: boolean }) {
  return (
    <svg
      className={`tc-avatar ${talking ? "talking" : ""}`}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      aria-hidden
    >
      <circle cx="32" cy="32" r="32" fill="#e7f5ff" />
      <path d="M14 58c2-11 9-17 18-17s16 6 18 17" fill="#1c7ed6" />
      <circle cx="32" cy="26" r="12" fill="#ffd8a8" />
      <path
        d="M20 24c0-9 6-13 12-13s12 4 12 13c-3-4-8-6-12-6s-9 2-12 6z"
        fill="#343a40"
      />
      <rect
        x="23"
        y="24"
        width="7"
        height="5"
        rx="2"
        fill="none"
        stroke="#343a40"
        strokeWidth="1.5"
      />
      <rect
        x="34"
        y="24"
        width="7"
        height="5"
        rx="2"
        fill="none"
        stroke="#343a40"
        strokeWidth="1.5"
      />
      <path
        className="mouth"
        d="M28 33q4 3 8 0"
        fill="none"
        stroke="#c92a2a"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

function CameraIcon() {
  return (
    <svg
      width="34"
      height="34"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" />
      <circle cx="12" cy="13.5" r="4" />
    </svg>
  );
}
