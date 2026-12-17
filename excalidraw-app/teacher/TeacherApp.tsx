/**
 * AI 讲题 v2（/teacher）：欢迎 → 首页 → 拍题 → 框题 → 正在看题 → 题目对吗 → 选模式 → 讲题板 → 讲完以后。
 * 页面照 讲题版/设计/完整流程 的 21 页原型；讲题板见 Lesson.tsx。
 *
 * 只在 /teacher 路径按需加载，原来的白板页面不受影响（excalidraw-app/index.tsx）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { api, ApiError, EventLog, planLesson, takeInvite } from "./api";
import { loadFallback, loadFontPack } from "./font";
import {
  allProgress,
  getProgress,
  saveProgress,
  cachedPrefs,
  cachePrefs,
  DEFAULT_PREFS,
  isFull,
  markFull,
  readPrefs,
  wipeLocal,
} from "./local";
import Lesson from "./Lesson";
import {
  AskList,
  Mine,
  PickProblem,
  NotSubject,
  ReportPage,
  Settings,
  Similar,
  Summary,
} from "./pages/after";
import {
  Capture,
  Confirm,
  Crop,
  ModePick,
  Reading,
  Welcome,
  cropPhoto,
} from "./pages/flow";
import { Home } from "./pages/home";
import { VoicePage } from "./pages/voice";
import { ExportAll } from "./exportAll";
import { prewarmAudioWhenIdle, unlockAudio } from "./speaker";
import { downscale, loadPhoto, savePhoto } from "./photo";

import "./teacher2.scss";

import type { AskRecord } from "./api";
import type { PastAsk } from "./player2";
import type { CheckState } from "./pages/flow";
import type { Tab } from "./pages/home";
import type { TPrefs } from "./local";
import type {
  LessonDoc,
  LessonFigure,
  LessonSummary,
  PlanStreamEvent,
  Recognized,
} from "../../board-core/lesson/doc";

// ───────────────────── 备课会话（识题后马上开始，学生确认时多半已经在路上了） ─────────────────────

export class PlanSession {
  events: PlanStreamEvent[] = [];
  private listeners = new Set<(e: PlanStreamEvent) => void>();
  private ctrl = new AbortController();

  /** 「换个老师」重新备过 */
  alt = false;

  constructor(public problem: Recognized) {
    this.start();
  }

  private start() {
    const signal = this.ctrl.signal;
    planLesson(this.problem, (e) => this.emit(e), signal, this.alt).catch(
      (err: unknown) => {
        if (signal.aborted) {
          return;
        }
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

  /** 第 21 页「换个老师」：停掉这次备课，用备用模型重新备（已经来的图、状态留着） */
  restart() {
    if (this.events.some((e) => e.type === "done")) {
      return;
    }
    this.ctrl.abort();
    this.ctrl = new AbortController();
    this.alt = true;
    this.start();
  }

  private emit(e: PlanStreamEvent) {
    this.events.push(e);
    this.listeners.forEach((f) => f(e));
  }

  attach = (fn: (e: PlanStreamEvent) => void) => {
    this.events.forEach(fn);
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  /** 题目的字和科目没变就接着用这次备课（改作答不影响备课） */
  same(p: Recognized) {
    return p.text === this.problem.text && p.subject === this.problem.subject;
  }

  abort() {
    this.ctrl.abort();
    this.listeners.clear();
  }
}

// ───────────────────── 页面 ─────────────────────

type Page =
  | { name: "welcome" }
  | { name: Tab }
  | { name: "capture" }
  | { name: "crop"; photo: string }
  | { name: "reading"; photo: string }
  | { name: "pick"; photo: string; problem: Recognized }
  | { name: "other"; photo: string; problem: Recognized }
  | { name: "confirm"; photo: string; problem: Recognized }
  | { name: "mode"; photo: string; problem: Recognized }
  | {
      name: "lesson";
      problem: Recognized;
      photo: string | null;
      mode: "teach" | "qa";
      checkWork: boolean;
      session?: PlanSession;
      saved?: { doc: LessonDoc; font: string | null };
      start?: { from: number; review: boolean };
      past?: PastAsk[];
      /** 从提问记录「去板上看」「再问一次」进来 */
      focus?: { step: number; again?: string };
      autoSave?: boolean;
      /** 备课失败点「再试一次」的次数：换一个 key 让讲题页重新挂上 */
      retry?: number;
    }
  | { name: "summary"; id: string }
  | { name: "similar"; id: string }
  | { name: "voice" };

const ID_RE = /^[a-z0-9]{12}$/;

export default function TeacherApp() {
  const [invite] = useState(() => takeInvite());
  const [prefs, setPrefsState] = useState<TPrefs>(
    () => cachedPrefs() ?? DEFAULT_PREFS,
  );
  const [page, setPage] = useState<Page>(() =>
    cachedPrefs()?.welcomed ? { name: "home" } : { name: "welcome" },
  );
  const session = useRef<PlanSession | null>(null);
  const log = useMemo(() => new EventLog(), []);
  const [error, setError] = useState<string | null>(null);
  const [lessons, setLessons] = useState<LessonSummary[] | null>(null);
  const [asks, setAsks] = useState<AskRecord[] | null>(null);
  const [full, setFull] = useState(isFull);
  const [quotaLeft, setQuotaLeft] = useState<number | null>(null);
  // 设置 →「导出我所有的题」：正在导出
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState<string | null>(null);

  useEffect(() => {
    if (invite && page.name === "set") {
      api.quota().then(
        (r) => setQuotaLeft(r.left),
        () => {},
      );
    }
  }, [invite, page.name]);

  useEffect(() => {
    document.title = "AI 讲题";
    document.documentElement.classList.add("teacher-root");
    const flush = () => log.beacon();
    window.addEventListener("pagehide", flush);
    // 播放器提前建（暂停着），「开始讲」那一下就不用等声音设备初始化
    const stopWarm = prewarmAudioWhenIdle();
    return () => {
      stopWarm();
      window.removeEventListener("pagehide", flush);
      document.documentElement.classList.remove("teacher-root");
    };
  }, [log]);

  // 设置在服务端，换设备也在；本机缓存一份，打开时不用等
  useEffect(() => {
    if (!invite) {
      return;
    }
    api.prefs().then(
      (r) => {
        const p = readPrefs(r.prefs);
        setPrefsState(p);
        cachePrefs(p);
        setPage((cur) =>
          cur.name === "welcome" && p.welcomed
            ? { name: "home" }
            : cur.name === "home" && !p.welcomed
            ? { name: "welcome" }
            : cur,
        );
      },
      () => {},
    );
  }, [invite]);

  const savePrefs = useCallback((patch: Partial<TPrefs>) => {
    setPrefsState((cur) => {
      const p = { ...cur, ...patch };
      cachePrefs(p);
      void api.prefs(patch as Record<string, never>).catch(() => {});
      return p;
    });
  }, []);

  const refresh = useCallback(() => {
    api.list().then(
      (r) => {
        setLessons(r.lessons);
        void loadFontPack(r.font);
      },
      () => setLessons((l) => l ?? []),
    );
    api.asks().then(
      (r) => {
        setAsks(r.asks);
        void loadFontPack(r.font);
      },
      () => setAsks((a) => a ?? []),
    );
  }, []);

  useEffect(() => {
    if (invite) {
      refresh();
    }
  }, [invite, refresh]);

  const go = useCallback((p: Page) => {
    setError(null);
    setPage(p);
    const tabs = ["home", "mine", "asks", "report", "set"];
    if (tabs.includes(p.name)) {
      window.history.pushState(null, "", "/teacher");
    }
  }, []);

  const nav = useCallback(
    (t: Tab) => {
      if (t === "home" || t === "mine") {
        refresh();
      }
      go({ name: t });
    },
    [go, refresh],
  );

  const openSaved = useCallback(
    async (
      id: string,
      focus?: { step: number; again?: string },
      o: { replay?: boolean; autoSave?: boolean } = {},
    ) => {
      // 这一下还在点击里：先解锁声音（iOS / 微信不在点击里建的播放器放不出声）
      unlockAudio();
      try {
        const [r, list] = await Promise.all([
          api.get(id),
          api.asks().catch(() => ({ asks: [] as AskRecord[] })),
        ]);
        setAsks(list.asks);
        const photo = await loadPhoto(id).catch(() => null);
        const prog = getProgress(id);
        // 讲完的（或别的设备上讲的、没有记录）打开是回看；没讲完的从讲到的那一步接着讲
        const start = o.replay
          ? undefined
          : !prog || prog.finished || o.autoSave
          ? { from: Infinity, review: true }
          : prog.step >= 1
          ? { from: prog.step, review: false }
          : undefined;
        if (start?.review && prog?.finished && !o.autoSave) {
          saveProgress({ ...prog, reviews: (prog.reviews ?? 0) + 1 });
        }
        setPage({
          name: "lesson",
          problem: r.lesson.problem,
          photo,
          mode: prog?.mode ?? prefs.defMode,
          checkWork: false,
          saved: { doc: r.lesson, font: r.font ?? null },
          start,
          past: list.asks.filter((a) => a.lesson === id),
          focus,
          autoSave: o.autoSave,
        });
        window.history.replaceState(null, "", `/teacher?id=${id}`);
      } catch (e) {
        setError(e instanceof Error ? e.message : "打不开这道题");
        setPage({ name: "home" });
      }
    },
    [prefs.defMode],
  );

  // 地址里带 ?id=（v1 的链接、刷新）或 ?open= 的打开那道题
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const id = q.get("id") ?? q.get("open");
    const tab = q.get("tab");
    if (invite && id && ID_RE.test(id)) {
      void openSaved(id);
    } else if (invite && tab === "capture") {
      go({ name: "capture" });
    } else if (invite && tab === "voice") {
      go({ name: "voice" });
    } else if (
      invite &&
      (tab === "mine" || tab === "asks" || tab === "report" || tab === "set")
    ) {
      // 侧栏、底栏的链接在新标签页打开（中键、长按）时直接到那一页
      nav(tab);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invite]);

  useEffect(() => {
    const onPop = () => {
      if (!new URLSearchParams(window.location.search).get("id")) {
        setPage((cur) => (cur.name === "lesson" ? { name: "home" } : cur));
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const takeFile = useCallback(async (f: Blob) => {
    setError(null);
    try {
      setPage({ name: "crop", photo: await downscale(f) });
    } catch (e) {
      setError(e instanceof Error ? e.message : "图片打不开");
    }
  }, []);

  const dropSession = () => {
    session.current?.abort();
    session.current = null;
  };

  /** 跟着一次备课：备好了存照片、地址换成这道题；讲满了标上 */
  const watchSession = (s: PlanSession, photo: string | null) => {
    // 备课可能已经结束：attach 会先同步重放已到的事件，所以不能在回调里直接用 off
    let saved = false;
    const off = s.attach((e) => {
      if (e.type === "done" && !saved) {
        saved = true;
        if (photo) {
          void savePhoto(e.lesson.id, photo).catch(() => {});
        }
        window.history.replaceState(null, "", `/teacher?id=${e.lesson.id}`);
        queueMicrotask(() => off());
      }
      if (
        e.type === "error" &&
        /今天|明天|讲满/.test(e.message) &&
        /30|太多|满/.test(e.message)
      ) {
        markFull();
        setFull(true);
      }
    });
  };

  if (!invite) {
    return (
      <div
        className="tv2p pg-21"
        style={{ display: "grid", placeItems: "center", minHeight: "100%" }}
      >
        <section className="panel" style={{ maxWidth: 420, margin: 20 }}>
          <div className="big" style={{ marginBottom: 8 }}>
            AI 讲题
          </div>
          <p className="muted">
            需要老师给你的邀请链接才能用。请向老师要一个链接，用它打开这个页面。
          </p>
        </section>
      </div>
    );
  }

  switch (page.name) {
    case "welcome":
      return (
        <Welcome
          onStart={(p) => {
            savePrefs({ ...p, welcomed: true });
            go({ name: "home" });
          }}
        />
      );
    case "capture":
      return (
        <Capture
          onClose={() => go({ name: "home" })}
          onPhoto={(photo) => setPage({ name: "crop", photo })}
        />
      );
    case "crop":
      return (
        <Crop
          photo={page.photo}
          onBack={() => go({ name: "capture" })}
          onDone={(photo) => setPage({ name: "reading", photo })}
        />
      );
    case "reading":
      return (
        <Recognizing
          photo={page.photo}
          onCancel={() => go({ name: "capture" })}
          onFull={() => {
            markFull();
            setFull(true);
            go({ name: "home" });
          }}
          onDone={(problem) => {
            if (problem.other) {
              setPage({ name: "other", photo: page.photo, problem });
            } else if ((problem.problems?.length ?? 0) > 1) {
              setPage({ name: "pick", photo: page.photo, problem });
            } else {
              dropSession();
              session.current = new PlanSession(problem);
              setPage({ name: "confirm", photo: page.photo, problem });
            }
          }}
        />
      );
    case "pick":
      return (
        <PickProblem
          photo={page.photo}
          problem={page.problem}
          onBack={() => go({ name: "capture" })}
          onPick={async (box) => {
            const photo = box
              ? await cropPhoto(page.photo, {
                  x: box[0] / 1000,
                  y: box[1] / 1000,
                  w: (box[2] - box[0]) / 1000,
                  h: (box[3] - box[1]) / 1000,
                })
              : page.photo;
            setPage({ name: "reading", photo });
          }}
        />
      );
    case "other":
      return (
        <NotSubject
          problem={page.problem}
          onRetake={() => go({ name: "capture" })}
          onMath={() => {
            const problem: Recognized = {
              ...page.problem,
              subject: "数学",
              other: undefined,
            };
            dropSession();
            session.current = new PlanSession(problem);
            setPage({ name: "confirm", photo: page.photo, problem });
          }}
        />
      );
    case "confirm":
      return (
        <ConfirmPage
          photo={page.photo}
          problem={page.problem}
          session={session.current}
          onBack={() => {
            dropSession();
            go({ name: "capture" });
          }}
          onRetake={() => {
            dropSession();
            go({ name: "capture" });
          }}
          onChange={(problem) => {
            // 改了题目的字：取消这次备课，按新题重来
            if (session.current && !session.current.same(problem)) {
              dropSession();
              session.current = new PlanSession(problem);
            }
            setPage({ ...page, problem });
          }}
          onNext={() =>
            setPage({ name: "mode", photo: page.photo, problem: page.problem })
          }
        />
      );
    case "mode":
      return (
        <ModePick
          hasWork={(page.problem.work?.length ?? 0) > 0}
          defMode={prefs.defMode}
          onBack={() =>
            setPage({
              name: "confirm",
              photo: page.photo,
              problem: page.problem,
            })
          }
          onStart={(o) => {
            unlockAudio();
            if (o.remember) {
              savePrefs({ defMode: o.mode });
            }
            let s = session.current;
            if (!s || !s.same(page.problem)) {
              s?.abort();
              s = new PlanSession(page.problem);
            }
            session.current = null;
            const photo = page.photo;
            watchSession(s, photo);
            setPage({
              name: "lesson",
              problem: page.problem,
              photo,
              mode: o.mode,
              checkWork: o.checkWork,
              session: s,
            });
          }}
        />
      );
    case "lesson":
      return (
        <Lesson
          key={`${page.saved?.doc.id ?? "live"}-${page.retry ?? 0}`}
          problem={page.problem}
          photo={page.photo}
          log={log}
          mode={page.mode}
          stopAsk={prefs.stopAsk}
          checkWork={page.checkWork}
          rate={prefs.rate}
          muted={!prefs.voice}
          hidden={prefs.hidden}
          deskMode={prefs.deskMode}
          attach={page.session?.attach}
          saved={page.saved}
          start={page.start}
          past={page.past}
          focus={page.focus}
          autoSave={page.autoSave}
          onReplay={
            page.saved
              ? () =>
                  void openSaved(page.saved!.doc.id, undefined, {
                    replay: true,
                  })
              : undefined
          }
          onDelete={
            page.saved
              ? () => {
                  const id = page.saved!.doc.id;
                  setLessons((l) => (l ?? []).filter((x) => x.id !== id));
                  void api.del(id).catch(() => refresh());
                  go({ name: "mine" });
                }
              : undefined
          }
          onBack={() => {
            page.session?.abort();
            refresh();
            go({ name: "home" });
          }}
          onAltTeacher={
            page.session ? () => page.session?.restart() : undefined
          }
          onRetry={
            page.session && !page.saved
              ? () => {
                  // 第 21 页：备课失败（模型忙、超时）给下一步——同一道题重新备，讲题页重新挂上
                  page.session?.abort();
                  const s = new PlanSession(page.problem);
                  watchSession(s, page.photo);
                  setPage({
                    ...page,
                    session: s,
                    retry: (page.retry ?? 0) + 1,
                  });
                }
              : undefined
          }
          onReport={(id) => go({ name: "summary", id })}
          onSimilar={(id) => go({ name: "similar", id })}
        />
      );
    case "summary":
      return (
        <Summary
          id={page.id}
          prefs={prefs}
          nav={nav}
          onShoot={() => go({ name: "capture" })}
          onOpen={(id) => void openSaved(id)}
          onSimilar={(id) => go({ name: "similar", id })}
          onSave={(id) => void openSaved(id, undefined, { autoSave: true })}
        />
      );
    case "similar":
      return (
        <Similar
          id={page.id}
          onBack={() => go({ name: "summary", id: page.id })}
          onLesson={(problem) => {
            dropSession();
            const s = new PlanSession(problem);
            setPage({
              name: "lesson",
              problem,
              photo: null,
              mode: "qa",
              checkWork: false,
              session: s,
            });
          }}
        />
      );
    case "mine":
      return (
        <Mine
          prefs={prefs}
          lessons={lessons}
          asks={asks}
          progress={allProgress()}
          nav={nav}
          onShoot={() => go({ name: "capture" })}
          onOpen={(id) => void openSaved(id)}
          onReport={(id) => go({ name: "summary", id })}
          onSave={(id) => void openSaved(id, undefined, { autoSave: true })}
          onDelete={(id) => {
            setLessons((l) => (l ?? []).filter((x) => x.id !== id));
            void api.del(id).catch(() => refresh());
          }}
        />
      );
    case "asks":
      return (
        <AskList
          prefs={prefs}
          lessons={lessons}
          asks={asks}
          nav={nav}
          onShoot={() => go({ name: "capture" })}
          onOpen={(id, step, again) => void openSaved(id, { step, again })}
          onMark={(id, understood) => {
            setAsks((list) =>
              (list ?? []).map((a) => (a.id === id ? { ...a, understood } : a)),
            );
            void api.asks({ mark: { id, understood } }).catch(() => {});
          }}
        />
      );
    case "report":
      return (
        <ReportPage
          prefs={prefs}
          lessons={lessons}
          asks={asks}
          progress={allProgress()}
          nav={nav}
          onShoot={() => go({ name: "capture" })}
          onOpen={(id) => void openSaved(id)}
        />
      );
    case "voice":
      return (
        <VoicePage
          prefs={prefs}
          nav={nav}
          onShoot={() => go({ name: "capture" })}
          onBack={() => go({ name: "set" })}
        />
      );
    case "set":
      return (
        <>
          <Settings
            exportNote={exporting ? "正在导出……" : exportNote}
            prefs={prefs}
            quotaLeft={quotaLeft}
            nav={nav}
            onShoot={() => go({ name: "capture" })}
            onChange={savePrefs}
            onVoice={() => go({ name: "voice" })}
            onExport={
              lessons?.length && !exporting
                ? () => setExporting(true)
                : undefined
            }
            lessons={lessons}
            onWipe={async () => {
              await api.wipe();
              wipeLocal();
              setPrefsState(DEFAULT_PREFS);
              setLessons([]);
              setAsks([]);
              go({ name: "welcome" });
            }}
          />
          {exporting && lessons && (
            <ExportAll
              lessons={lessons}
              prefs={prefs}
              onDone={(m) => {
                setExporting(false);
                setExportNote(m);
              }}
            />
          )}
        </>
      );
    default:
      return (
        <Home
          prefs={prefs}
          lessons={lessons}
          asks={asks}
          progress={allProgress()}
          full={full}
          error={error}
          nav={nav}
          onShoot={() => go({ name: "capture" })}
          onFile={takeFile}
          onOpen={(id) => void openSaved(id)}
        />
      );
  }
}

// ───────────────────── 05 正在看题（识题请求在这里发） ─────────────────────

function Recognizing(props: {
  photo: string;
  onDone: (p: Recognized) => void;
  onCancel: () => void;
  onFull: () => void;
}) {
  const [rows, setRows] = useState<{
    text: CheckState;
    figure: CheckState;
    work: CheckState;
  }>({ text: "ing", figure: "wait", work: "wait" });
  const [detail, setDetail] = useState<{
    text?: string;
    figure?: string;
    work?: string;
  }>({});
  const [sec, setSec] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // 「换个老师」：重新认，先用备用模型
  const [alt, setAlt] = useState(false);
  const { photo, onDone, onFull } = props;

  // 等识题的这十几秒她只是看着：播放器还没建就趁这会儿建
  useEffect(() => prewarmAudioWhenIdle(), []);

  useEffect(() => {
    const ctrl = new AbortController();
    const timers: number[] = [];
    const later = (ms: number, f: () => void) =>
      timers.push(window.setTimeout(f, ms));
    // 等的时候后两项也转起来，告诉她在看图、在找作答
    later(2500, () =>
      setRows((r) => (r.figure === "wait" ? { ...r, figure: "ing" } : r)),
    );
    later(5000, () =>
      setRows((r) => (r.work === "wait" ? { ...r, work: "ing" } : r)),
    );
    api.recognize(photo, ctrl.signal, alt).then(
      (r) => {
        const p = r.problem;
        const kind = p.figure?.kind;
        // 确认页用手写字显示题目、作答
        void loadFontPack(r.font);
        void loadFallback((p.work ?? []).map((w) => w.text).join("") || "的");
        // 三项按顺序打钩，打完自动进下一页
        setRows((x) => ({ ...x, text: "ok" }));
        setDetail((d) => ({
          ...d,
          text: p.other
            ? `这道好像是${p.other}`
            : (p.problems?.length ?? 0) > 1
            ? `认出 ${p.problems!.length} 道题`
            : `认出 1 道题：${p.grade ?? ""}${p.subject}`,
        }));
        later(350, () => {
          setRows((x) => ({ ...x, figure: "ok" }));
          setDetail((d) => ({
            ...d,
            figure: p.figure
              ? `${kind || "有图"}：正在按题目重画`
              : "这道题没有图",
          }));
        });
        later(700, () => {
          setRows((x) => ({ ...x, work: "ok" }));
          setDetail((d) => ({
            ...d,
            work: p.work?.length
              ? `认出你写的 ${p.work.length} 行`
              : "没看到手写的作答",
          }));
        });
        later(1300, () => onDone(p));
      },
      (e: unknown) => {
        if (e instanceof DOMException && e.name === "AbortError") {
          return;
        }
        if (e instanceof ApiError && e.code === "quota") {
          onFull();
          return;
        }
        setError(e instanceof Error ? e.message : "出错了，再试一次");
      },
    );
    const iv = window.setInterval(() => setSec((x) => x + 1), 1000);
    return () => {
      ctrl.abort();
      timers.forEach((t) => window.clearTimeout(t));
      window.clearInterval(iv);
    };
  }, [photo, onDone, onFull, alt]);

  return (
    <Reading
      photo={photo}
      rows={rows}
      detail={detail}
      sec={sec}
      error={error}
      onCancel={props.onCancel}
      alt={alt}
      onAlt={() => {
        setSec(0);
        setAlt(true);
      }}
    />
  );
}

// ───────────────────── 06 题目对吗（图从备课流里来） ─────────────────────

function ConfirmPage(props: {
  photo: string;
  problem: Recognized;
  session: PlanSession | null;
  onBack: () => void;
  onRetake: () => void;
  onChange: (p: Recognized) => void;
  onNext: () => void;
}) {
  const [figure, setFigure] = useState<LessonFigure | null>(null);
  const [planning, setPlanning] = useState(true);
  const { session } = props;

  useEffect(() => {
    setFigure(null);
    setPlanning(true);
    if (!session) {
      setPlanning(false);
      return;
    }
    return session.attach((e) => {
      if (e.type === "figure") {
        setFigure(e.figure);
        setPlanning(false);
      } else if (e.type === "done") {
        setFigure(e.lesson.figure);
        setPlanning(false);
      } else if (e.type === "error") {
        setPlanning(false);
      }
    });
  }, [session]);

  return (
    <Confirm
      photo={props.photo}
      problem={props.problem}
      figure={figure}
      planning={planning && !!props.problem.figure}
      onBack={props.onBack}
      onRetake={props.onRetake}
      onChange={props.onChange}
      onNext={props.onNext}
    />
  );
}
