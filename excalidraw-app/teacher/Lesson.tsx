/**
 * 讲题板（v2 文档 08–13 页）：一块 Excalidraw 板 + 盖在上面的卡片层，四周浮着顶栏、三个开关、字幕、输入栏。
 * 样子照定稿（第 8 轮）：浅灰底、D 窗口卡片、鸿雷板书；按钮白底、上沿一线高光、蓝紫色软影子。
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { Excalidraw, exportScene } from "@excalidraw/excalidraw";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { I } from "./icons";
import { askOf } from "./pages/home";
import { getProgress, saveProgress } from "./local";
import { downscale } from "./photo";
import { Player2 } from "./player2";
import { boardImage, shareOrDownload } from "./saveImage";
import { Speaker } from "./speaker";

import { Stage, TYPE_SHORT } from "./stage";
import { TESTING } from "./testKnob";

import type { EventLog } from "./api";
import type { PastAsk, PlayState } from "./player2";
import type { VoiceLayer } from "./speaker";
import type { NoteType } from "../../board-core/teach/layout2";
import type {
  LessonDoc,
  PlanStreamEvent,
  Recognized,
} from "../../board-core/lesson/doc";

export interface LessonProps {
  problem: Recognized;
  photo: string | null;
  log: EventLog;
  mode: "teach" | "qa";
  stopAsk: boolean;
  checkWork: boolean;
  rate: number;
  muted: boolean;
  hidden: NoteType[];
  deskMode?: "inline" | "margin";
  /** 备课流（新拍的题） */
  attach?: (fn: (e: PlanStreamEvent) => void) => () => void;
  /** 打开的旧题 */
  saved?: { doc: LessonDoc; font: string | null };
  /** 打开旧题：从第几步接着讲；review = 回看（整块板直接显示） */
  start?: { from: number; review: boolean };
  /** 这道题以前的提问记录（卡片放回原来那一步） */
  past?: PastAsk[];
  /** 从提问记录进来：镜头去那一步；again = 「再问一次」带上原来的问题 */
  focus?: { step: number; again?: string };
  /** 打开就存图（答题报告、我的题里点「存成图片」） */
  autoSave?: boolean;
  onBack: () => void;
  /** 第 21 页：备课排队超过 30 秒「换个老师」 */
  onAltTeacher?: () => void;
  /** 备课失败时「再试一次」 */
  onRetry?: () => void;
  onReport?: (lessonId: string) => void;
  onSimilar?: (lessonId: string) => void;
  /** 回看时「从头再听」 */
  onReplay?: () => void;
  /** 回看时 ··· 里的「删除这道题」 */
  onDelete?: () => void;
  /** 导出全部用：回看画完出的图交给它（不下载、不记讲到哪、不记事件） */
  onBoardImage?: (blob: Blob) => void;
}

const PENS: [string, string, string][] = [
  ["k", "黑", "#2a3263"],
  ["b", "蓝", "#4f7fe0"],
  ["r", "红", "#e2607a"],
  ["g", "绿", "#9b6bd6"],
  ["y", "黄", "#45c3e0"],
];

const RATES = [1, 1.25, 0.8];

const fmtMin = (ms: number) => Math.max(1, Math.round(ms / 60000));

const svg = (s: string) => ({ __html: s });

/** 回看时顶上写哪天讲的：「12月17日」 */
const whenOf = (t: number) => {
  const d = new Date(t);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
};

export default function Lesson(props: LessonProps) {
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const layerHost = useRef<HTMLDivElement>(null);
  const [player, setPlayer] = useState<Player2 | null>(null);
  const [stage, setStage] = useState<Stage | null>(null);
  const [hidden, setHidden] = useState<Set<NoteType>>(
    () => new Set(props.hidden),
  );
  const [penMode, setPenMode] = useState(false);
  const [tool, setTool] = useState<"pen" | "hl" | "er">("pen");
  const [color, setColor] = useState("b");
  const [text, setText] = useState("");
  const [deskMode, setDeskMode] = useState<"inline" | "margin" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // 加图问（F7）：选好的一张图，和下一句问题一起发
  const [att, setAtt] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [voiceLayer, setVoiceLayer] = useState<VoiceLayer>("local");
  const noticeTimer = useRef(0);
  const logRef = useRef(props.log);
  logRef.current = props.log;
  // 回看：讲完的那张单子先收起来（顶上有「从头再听」，底下小条能打开）
  const [sheetOpen, setSheetOpen] = useState(!props.start?.review);
  const [rate, setRate] = useState(props.rate);
  const [mode, setMode] = useState(props.mode);
  const [modeMenu, setModeMenu] = useState(false);
  const [moreMenu, setMoreMenu] = useState(false);
  // 第 21 页：要离开（点返回、切走回来）
  const [leaveAsk, setLeaveAsk] = useState(false);
  const leavePaused = useRef(false);
  // 长按一行板书：「这步可能讲错了」
  const [lp, setLp] = useState<{
    x: number;
    y: number;
    step: number;
    text: string;
  } | null>(null);
  const lpAt = useRef<{ x: number; y: number } | null>(null);
  const lpTimer = useRef(0);
  // 备课排队
  const [now, setNow] = useState(() => Date.now());
  const [altUsed, setAltUsed] = useState(false);
  const draftBase = useRef<Set<string>>(new Set());
  const [phone, setPhone] = useState(
    () => window.matchMedia("(max-width: 600px)").matches,
  );
  const speaker = useMemo(
    () =>
      new Speaker({
        onLayer: (l, n) => {
          setVoiceLayer(l);
          logRef.current.add({ kind: "voice", data: { layer: l } });
          window.clearTimeout(noticeTimer.current);
          if (n) {
            setNotice(n);
            // 下载进度一直显示到下完；别的提示 6 秒后收起
            if (l !== "loading") {
              noticeTimer.current = window.setTimeout(
                () => setNotice(null),
                6000,
              );
            }
          } else if (l !== "loading") {
            setNotice(null);
          }
        },
        loadWasm: (onProgress) =>
          import("./wasmVoice").then((m) => m.createWasmVoice({ onProgress })),
      }),
    [],
  );

  useEffect(() => {
    speaker.rate = props.rate;
    speaker.muted = props.muted;
  }, [speaker, props.rate, props.muted]);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 600px)");
    const on = () => setPhone(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  // 板子好了：建 Stage 和播放器，开讲
  useEffect(() => {
    if (!api || !layerHost.current) {
      return;
    }
    let p: Player2 | null = null;
    const st = new Stage(api, layerHost.current, {
      onFollow: (f, out) => p?.setFollow(f, out),
      onFeedback: (id, m) => {
        const el = layerHost.current?.querySelector<HTMLElement>(
          `.nt[data-id="${id}"]`,
        );
        const askId = el?.dataset.ask;
        if (askId) {
          void import("./api").then(({ api: a }) =>
            a.asks({ mark: { id: askId, understood: m === "got" } }),
          );
        }
      },
    });
    for (const t of props.hidden) {
      st.setHidden(t, true);
    }
    if (props.deskMode && !st.d.phone) {
      st.mode = props.deskMode;
    }
    setDeskMode(st.d.phone ? null : (st.mode as "inline" | "margin"));
    p = new Player2({
      stage: st,
      voice: speaker,
      log: props.log,
      problem: props.problem,
      photo: props.photo,
      mode: props.mode,
      stopAsk: props.stopAsk,
      checkWork: props.checkWork,
      start: props.saved ? props.start : undefined,
      past: props.past,
    });
    const unsub = props.attach?.((e) => p!.onPlanEvent(e));
    if (props.saved) {
      p.setLesson(props.saved.doc, props.saved.font);
    }
    setStage(st);
    setPlayer(p);
    if (TESTING) {
      (window as unknown as { __teacher2?: unknown }).__teacher2 = {
        player: p,
        stage: st,
        api,
        speaker,
      };
    }
    void p.run();
    const focus = props.focus;
    void p.started.then(() => {
      if (focus) {
        void p?.lookStep(focus.step);
        if (focus.again) {
          setText(focus.again);
        }
      }
    });
    const onResize = () => {
      const s = api.getAppState();
      st.resize(s.width, s.height);
    };
    window.addEventListener("resize", onResize);
    const onHide = () => p?.leave();
    window.addEventListener("pagehide", onHide);
    return () => {
      unsub?.();
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pagehide", onHide);
      p?.leave();
      p?.destroy();
      st.destroy();
    };
    // 只在板子建好时跑一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  const st = useSyncExternalStore(
    player?.subscribe ?? noopSub,
    player?.getState ?? nullState,
  );

  // ── 讲到哪了（接着听、首页「没讲完的」用） ──

  const baseMs = useMemo(
    () => (props.saved ? getProgress(props.saved.doc.id)?.ms ?? 0 : 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const review = !!props.saved && !!props.start?.review;
  /** 导出全部开的板：不记讲到哪、出图交给它 */
  const onBoardImage = props.onBoardImage;
  const exporting = !!onBoardImage;
  useEffect(() => {
    if (!st?.lessonId || !st.steps.length || exporting) {
      return;
    }
    const prev = getProgress(st.lessonId);
    saveProgress({
      id: st.lessonId,
      step: Math.max(st.step, prev?.step ?? 0),
      steps: st.steps.length,
      finished: st.finished || !!prev?.finished,
      t: Date.now(),
      asks: st.stats.asks,
      tq: Math.max(st.stats.tq, prev?.tq ?? 0),
      ms: review ? prev?.ms ?? 0 : baseMs + st.stats.ms,
      mode: review ? prev?.mode ?? mode : mode,
    });
  }, [
    exporting,
    st?.lessonId,
    st?.step,
    st?.finished,
    st?.stats,
    st?.steps.length,
    baseMs,
    review,
    mode,
  ]);

  // 切走：先停下；切回来问「先离开吗」
  useEffect(() => {
    const on = () => {
      const cur = player?.getState();
      if (!player || !cur || cur.finished || review) {
        return;
      }
      if (document.hidden) {
        if (!cur.paused) {
          player.pause();
          leavePaused.current = true;
        }
      } else if (leavePaused.current) {
        setLeaveAsk(true);
      }
    };
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, [player, review]);

  // 等备课时每秒走一下（排队超过 30 秒给「换个老师」）
  const planSince = st?.phase === "planning" ? st.planSince : null;
  useEffect(() => {
    if (!planSince) {
      return;
    }
    setNow(Date.now());
    const iv = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(iv);
  }, [planSince]);

  // ── 存成图片 ──

  const [saving, setSaving] = useState(false);
  const saveImage = useCallback(async () => {
    if (!api || !stage || saving) {
      return;
    }
    setSaving(true);
    try {
      const blob = await boardImage(api, stage.cards());
      if (onBoardImage) {
        onBoardImage(blob);
        return;
      }
      await shareOrDownload(
        blob,
        `讲题-${new Date().toISOString().slice(0, 10)}.png`,
      );
      props.log.add({ kind: "save_png", lesson: st?.lessonId ?? undefined });
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "存不了图片");
    } finally {
      setSaving(false);
    }
  }, [api, stage, saving, props.log, st?.lessonId, onBoardImage]);

  useEffect(() => {
    if (props.autoSave && st?.finished) {
      void saveImage();
    }
    // 只在讲完（回看画完）时存一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.autoSave, st?.finished]);

  // ── 画笔 ──

  const applyTool = useCallback(
    (t: "pen" | "hl" | "er", c: string) => {
      if (!api) {
        return;
      }
      if (t === "er") {
        api.setActiveTool({ type: "eraser" });
        return;
      }
      const hex = PENS.find((p) => p[0] === c)?.[2] ?? "#4f7fe0";
      api.updateScene({
        appState: {
          currentItemStrokeColor: hex,
          currentItemStrokeWidth: t === "hl" ? 14 : 2,
          currentItemOpacity: t === "hl" ? 38 : 100,
          currentItemRoughness: 0,
        } as never,
      });
      api.setActiveTool({ type: "freedraw" });
    },
    [api],
  );

  const enterPen = () => {
    if (!stage) {
      return;
    }
    draftBase.current = new Set(stage.studentEls().map((e) => e.id));
    setPenMode(true);
    applyTool(tool, color);
  };

  const exitPen = () => {
    setPenMode(false);
    api?.setActiveTool({ type: "hand" });
  };

  useEffect(() => {
    if (api) {
      api.setActiveTool({ type: "hand" });
    }
  }, [api]);

  const draft = () =>
    stage ? stage.studentEls().filter((e) => !draftBase.current.has(e.id)) : [];

  const dropDraft = () => {
    if (!api || !stage) {
      return;
    }
    const ids = new Set(draft().map((e) => e.id));
    api.updateScene({
      elements: api
        .getSceneElementsIncludingDeleted()
        .map((e) => (ids.has(e.id) ? { ...e, isDeleted: true } : e)),
    });
  };

  const undoDraft = () => {
    if (!api) {
      return;
    }
    const d = draft();
    const last = d[d.length - 1];
    if (!last) {
      return;
    }
    api.updateScene({
      elements: api
        .getSceneElementsIncludingDeleted()
        .map((e) => (e.id === last.id ? { ...e, isDeleted: true } : e)),
    });
  };

  const send = async () => {
    if (!player) {
      return;
    }
    const t = text.trim();
    if (att) {
      const img = att;
      setAtt(null);
      setText("");
      player.send(t, null, img);
      return;
    }
    const strokes = penMode ? draft() : [];
    if (!t && !strokes.length) {
      return;
    }
    let circle: { x: number; y: number; w: number; h: number } | null = null;
    if (strokes.length) {
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const e of strokes) {
        x0 = Math.min(x0, e.x);
        y0 = Math.min(y0, e.y);
        x1 = Math.max(x1, e.x + e.width);
        y1 = Math.max(y1, e.y + e.height);
      }
      circle = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
    setText("");
    if (penMode) {
      exitPen();
    }
    // 老师问你在等回答、写在板上的：导出那几笔的图交给判答
    if (player.waitingAnswer && strokes.length && !t && api) {
      try {
        const blob = await exportScene({
          type: "png",
          data: {
            elements: strokes,
            files: null,
            appState: { viewBackgroundColor: "#ffffff" } as never,
          },
          config: { padding: 16, scale: 1 },
        });
        const url = await new Promise<string>((res) => {
          const r = new FileReader();
          r.onload = () => res(String(r.result));
          r.readAsDataURL(blob);
        });
        player.sendImage(url);
      } catch {
        player.send("（写在板上的没认出来）");
      }
      return;
    }
    player.send(t, circle);
  };

  // ── 开关 ──

  const toggleType = (t: NoteType) => {
    const v = !hidden.has(t);
    const next = new Set(hidden);
    if (v) {
      next.add(t);
    } else {
      next.delete(t);
    }
    setHidden(next);
    stage?.setHidden(t, v);
  };

  const switchDesk = (m: "inline" | "margin") => {
    setDeskMode(m);
    stage?.setMode(m);
  };

  const cycleRate = () => {
    const i = RATES.indexOf(rate);
    const r = RATES[(i + 1) % RATES.length];
    setRate(r);
    player?.setRate(r);
  };

  const s: PlayState | null = st;

  // ── 第 21 页：离开、断网、排队、这步可能讲错了 ──

  const inLesson = !!s && !s.finished && !review && !s.error;
  const askLeave = () => {
    if (player && s && !s.paused) {
      player.pause();
      leavePaused.current = true;
    }
    setLeaveAsk(true);
  };
  const stay = () => {
    setLeaveAsk(false);
    if (leavePaused.current) {
      leavePaused.current = false;
      player?.resume();
    }
  };
  const planWait =
    s?.phase === "planning" && s.planSince
      ? Math.floor((now - s.planSince) / 1000)
      : 0;
  const lpCancel = () => {
    window.clearTimeout(lpTimer.current);
    lpAt.current = null;
  };
  const can = !!text.trim() || !!att || (penMode && draft().length > 0);
  // 话筒（F6）：浏览器没有语音输入就不显示话筒，按钮只当发送用
  const mic = hasDictation();
  const cls = [
    "tv2b",
    phone ? "phone" : "desk",
    ...[...hidden].map((t) => `hide-${t}`),
    penMode ? "penmode" : "",
    s?.finished && sheetOpen ? "has-sheet" : "",
    deskMode ? `m-${deskMode}` : "",
  ]
    .filter(Boolean)
    .join(" ");

  const statLine = s
    ? `用时 ${fmtMin(review ? baseMs : baseMs + s.stats.ms)} 分钟 · 你问了 ${
        s.stats.asks
      } 次 · 老师问你 ${s.stats.tq} 次${
        s.stats.tq
          ? s.stats.tqOk === s.stats.tq
            ? "，都答对了"
            : `，一次答对 ${s.stats.tqOk} 次`
          : ""
      }`
    : "";

  return (
    <div className={cls} data-voice={voiceLayer}>
      <div
        className="tv2-canvas"
        onPointerDown={() => s?.finished && setSheetOpen(false)}
        onPointerDownCapture={(e) => {
          lpCancel();
          if (penMode || !stage || !e.isPrimary) {
            return;
          }
          const at = { x: e.clientX, y: e.clientY };
          lpAt.current = at;
          lpTimer.current = window.setTimeout(() => {
            if (lpAt.current !== at) {
              return;
            }
            lpAt.current = null;
            const hit = stage.lineAt(at.x, at.y);
            if (hit) {
              setLp({ ...at, ...hit });
            }
          }, 550);
        }}
        onPointerMoveCapture={(e) => {
          const p = lpAt.current;
          if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) {
            lpCancel();
          }
        }}
        onPointerUpCapture={lpCancel}
        onPointerCancelCapture={lpCancel}
        onContextMenu={(e) => e.preventDefault()}
      >
        <Excalidraw
          onExcalidrawAPI={setApi}
          ui={false}
          handleKeyboardGlobally={false}
          autoFocus={false}
          initialData={{
            appState: {
              viewBackgroundColor: "#F1F2F7",
              activeTool: {
                type: "hand",
                customType: null,
                locked: false,
                fromSelection: false,
                lastActiveTool: null,
              },
            } as never,
          }}
        />
      </div>
      <div className="tv2-host" ref={layerHost} />

      <div className="topbar">
        <button
          className="tb-btn tb-back"
          aria-label="返回"
          onClick={() => (inLesson ? askLeave() : props.onBack())}
        >
          ‹
        </button>
        {review && props.saved ? (
          <span className="tb-mode tb-when">
            {whenOf(props.saved.doc.createdAt)} ·{" "}
            {askOf(props.problem.text, 12)}
          </span>
        ) : (
          <span className="tb-mode" onClick={() => setModeMenu((v) => !v)}>
            {mode === "qa" ? "问答模式" : "讲解模式"} <i>▾</i>
            {modeMenu && (
              <span className="tb-menu">
                {(["teach", "qa"] as const).map((m) => (
                  <button
                    key={m}
                    className={m === mode ? "on" : ""}
                    onClick={(e) => {
                      e.stopPropagation();
                      setMode(m);
                      setModeMenu(false);
                      player?.setMode(m);
                    }}
                  >
                    {m === "qa" ? "问答模式" : "讲解模式"}
                    <small>
                      {m === "qa"
                        ? "你来说思路，老师一步步问"
                        : "老师讲，关键处停下来问你"}
                    </small>
                  </button>
                ))}
              </span>
            )}
          </span>
        )}
        <span className="tb-sp" />
        {deskMode && (
          <span className="modesw" id="modesw">
            <span>旁注</span>
            <button
              className={deskMode === "inline" ? "on" : ""}
              onClick={() => switchDesk("inline")}
            >
              插在步骤里
            </button>
            <button
              className={deskMode === "margin" ? "on" : ""}
              onClick={() => switchDesk("margin")}
            >
              放在右边
            </button>
          </span>
        )}
        {review && props.onReplay && (
          <button className="tb-btn tb-replay" onClick={props.onReplay}>
            ▶ 从头再听
          </button>
        )}
        {review && !phone && (
          <span className="tb-more">
            <button
              className="tb-btn"
              aria-label="更多"
              onClick={() => setMoreMenu((v) => !v)}
            >
              ···
            </button>
            {moreMenu && (
              <span className="tb-menu tb-menu-r">
                <button
                  onClick={() => {
                    setMoreMenu(false);
                    void saveImage();
                  }}
                >
                  存成图片
                </button>
                {props.onDelete && (
                  <button
                    className="danger"
                    onClick={() => {
                      setMoreMenu(false);
                      if (
                        window.confirm("删除这道题？题、板书和提问都会删掉。")
                      ) {
                        props.onDelete?.();
                      }
                    }}
                  >
                    删除这道题
                  </button>
                )}
              </span>
            )}
          </span>
        )}
        {!(review && s?.finished && !s.talking && !s.paused) && (
          <>
            <button className="tb-btn" onClick={cycleRate} aria-label="语速">
              {rate === 1 ? "1x" : `${rate}x`}
            </button>
            <button
              className="tb-btn"
              aria-label={s?.paused ? "接着讲" : "暂停"}
              onClick={() => (s?.paused ? player?.resume() : player?.pause())}
              dangerouslySetInnerHTML={svg(s?.paused ? PLAY : I.pause)}
            />
          </>
        )}
        {!(review && phone && !s?.talking) && (
          <span
            className={`tb-ava${s?.talking ? " talk" : ""}`}
            dangerouslySetInnerHTML={svg(I.bot)}
          />
        )}
      </div>

      <div className="legend" id="legend">
        {(["tq", "key", "you"] as NoteType[]).map((t) => (
          <button
            key={t}
            className={`lg ty-${t}`}
            aria-pressed={!hidden.has(t)}
            onClick={() => toggleType(t)}
            dangerouslySetInnerHTML={svg(
              `${I[t]}<span>${TYPE_SHORT[t]}</span>${I.eye}${I.eyeoff}`,
            )}
          />
        ))}
      </div>

      <div className="dock" id="dock">
        <div className="frow">
          {s?.backTo ? (
            <button
              className="follow show back"
              onClick={() => player?.goBack()}
            >
              回到第 {s.backTo} 步
            </button>
          ) : (
            <button
              className={`follow${s && !s.follow ? " show" : ""}${
                s?.penOut ? " pulse" : ""
              }`}
              onClick={() => stage?.backToTeacher()}
              dangerouslySetInnerHTML={svg(`${I.tpen}跟随老师`)}
            />
          )}
        </div>
        <div className={`chip${s?.chip || notice ? " show" : ""}`}>
          <i>✦</i>
          <span>{s?.chip || notice}</span>
        </div>
        {s?.offline && (
          <div className="offline-bar" role="status">
            <span>网断了，老师停在这一笔</span>
            <button onClick={() => player?.reconnect()}>重新连接</button>
          </div>
        )}
        {s?.error &&
          !s.lessonId &&
          props.onRetry &&
          !/讲满|今天/.test(s.error) && (
            <button className="alt-teacher retry" onClick={props.onRetry}>
              再试一次
            </button>
          )}
        {planWait >= 30 && !altUsed && props.onAltTeacher && (
          <button
            className="alt-teacher"
            onClick={() => {
              setAltUsed(true);
              props.onAltTeacher?.();
            }}
          >
            换个老师
          </button>
        )}
        {s?.finished && (
          <div className={`sheet${sheetOpen ? " show" : ""}`}>
            <div className="sh-hd">
              <b>{review ? "回看板书" : "这道题讲完了"}</b>
              <span>{statLine}</span>
            </div>
            <div className="sh-acts">
              <button
                className="sa"
                onClick={() => {
                  setSheetOpen(false);
                  document
                    .querySelector<HTMLInputElement>(".tv2b .b-in")
                    ?.focus();
                }}
              >
                <i>?</i>接着问
              </button>
              <button
                className="sa"
                onClick={() => s.lessonId && props.onSimilar?.(s.lessonId)}
              >
                <i>≈</i>做同类题
              </button>
              <button className="sa" onClick={() => void saveImage()}>
                <i>↓</i>
                {saving ? "正在存……" : "存成图片"}
              </button>
              <button
                className="sa main"
                onClick={() => s.lessonId && props.onReport?.(s.lessonId)}
              >
                结束，看答题报告
              </button>
            </div>
          </div>
        )}
        {s?.finished && !sheetOpen && (
          <button className="sheet-mini" onClick={() => setSheetOpen(true)}>
            {review ? "回看板书" : "这道题讲完了"} · {statLine}
          </button>
        )}
        <div className={`qk${s?.quick.length ? " show" : ""}`}>
          {s?.quick.map((q) => (
            <button
              key={q}
              className="qb"
              onClick={() => player?.quickAnswer(q)}
            >
              {q}
            </button>
          ))}
        </div>
        {(() => {
          const cap =
            s?.phase === "planning" && !s.subtitle
              ? altUsed
                ? "换了一位老师，再等一下……"
                : planWait >= 30
                ? "人有点多，老师在排队，约 10 秒"
                : s.planText || "老师在备课……"
              : s?.error ?? s?.subtitle ?? "";
          // 没有字幕（回看刚打开）就不出这一条
          return cap ? (
            <div className={`cap${s?.talking ? " talking" : ""}`}>
              <span className="wave">
                <i />
                <i />
                <i />
                <i />
              </span>
              <span id="capt">{cap}</span>
            </div>
          ) : null;
        })()}
        <div className="tools" id="tools">
          <span className="tl-grp">
            {(
              [
                ["pen", "笔", I.t_pen],
                ["hl", "荧光笔", I.t_hl],
                ["er", "橡皮", I.t_er],
              ] as const
            ).map(([k, label, icon]) => (
              <button
                key={k}
                className={`tl${tool === k ? " on" : ""}`}
                aria-label={label}
                style={{
                  ["--tool-c" as string]: PENS.find((p) => p[0] === color)?.[2],
                }}
                onClick={() => {
                  setTool(k);
                  applyTool(k, color);
                }}
                dangerouslySetInnerHTML={svg(icon)}
              />
            ))}
          </span>
          <i className="tl-sep" />
          <span className="tl-grp">
            {PENS.map(([k, label]) => (
              <button
                key={k}
                className={`sw${color === k ? " on" : ""}`}
                aria-label={label}
                style={{ ["--sw" as string]: `var(--pen-${k})` }}
                onClick={() => {
                  setColor(k);
                  const t = tool === "er" ? "pen" : tool;
                  setTool(t);
                  applyTool(t, k);
                }}
              >
                <i />
              </button>
            ))}
          </span>
          <i className="tl-sep" />
          <button
            className="tl-btn t-undo"
            aria-label="撤销"
            onClick={undoDraft}
            dangerouslySetInnerHTML={svg(I.undo)}
          />
          <button
            className="tl-btn t-x"
            aria-label="收起"
            onClick={() => {
              dropDraft();
              exitPen();
            }}
            dangerouslySetInnerHTML={svg(I.x)}
          />
        </div>
        {att && (
          <div className="b-att">
            <img src={att} alt="" />
            <span>这张图会和你的问题一起发给老师</span>
            <button aria-label="不要这张图" onClick={() => setAtt(null)}>
              ×
            </button>
          </div>
        )}
        <div
          className={`bar${can ? " can" : ""}${mic ? "" : " nomic"}`}
          id="bar"
        >
          <button
            className="b-pen"
            aria-label="画笔"
            onClick={() => (penMode ? exitPen() : enterPen())}
            dangerouslySetInnerHTML={svg(I.pen)}
          />
          <input
            className="b-in"
            id="inp"
            value={text}
            placeholder={
              penMode
                ? "想问什么？也可以不写"
                : review &&
                  s?.finished &&
                  s.placeholder === "想问什么，打字就行"
                ? "接着问这道题，打字或拿笔圈"
                : s?.placeholder ?? "想问什么，打字就行"
            }
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                void send();
              }
            }}
          />
          <button
            className="b-plus"
            aria-label="加图"
            onClick={() => fileRef.current?.click()}
            dangerouslySetInnerHTML={svg(I.plus)}
          />
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) {
                downscale(f).then(setAtt, (err) =>
                  setNotice(err instanceof Error ? err.message : "图片打不开"),
                );
              }
            }}
          />
          <button
            className="b-go"
            id="go"
            aria-label={can || !mic ? "发送" : "说话"}
            onClick={() => (can ? void send() : startDictation(setText))}
            dangerouslySetInnerHTML={svg(I.mic + I.send)}
          />
        </div>
      </div>

      {!phone && (
        <div className="zoom">
          <button aria-label="缩小" onClick={() => stage?.zoomBy(1 / 1.2)}>
            −
          </button>
          <span id="zl">
            {Math.round((api?.getAppState().zoom.value ?? 1) * 100)}%
          </span>
          <button aria-label="放大" onClick={() => stage?.zoomBy(1.2)}>
            +
          </button>
        </div>
      )}
      {leaveAsk && (
        <div className="leave-mask" onClick={stay}>
          <div className="leave" onClick={(e) => e.stopPropagation()}>
            <b>先离开吗？</b>
            <span>板会自动存好，回来从这一步接着讲。</span>
            <div className="lv-acts">
              <button
                className="lv-go"
                onClick={() => {
                  setLeaveAsk(false);
                  props.onBack();
                }}
              >
                离开
              </button>
              <button className="lv-stay" onClick={stay}>
                接着听
              </button>
            </div>
          </div>
        </div>
      )}
      {lp && (
        <div className="lp-mask" onPointerDown={() => setLp(null)}>
          <div
            className="lp-menu"
            style={{
              left: Math.min(lp.x, window.innerWidth - 190),
              top: Math.min(lp.y + 8, window.innerHeight - 110),
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => {
                player?.doubt(lp.step, lp.text);
                setLp(null);
              }}
            >
              这步可能讲错了
            </button>
            <button className="lp-x" onClick={() => setLp(null)}>
              取消
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

const PLAY =
  '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L8.5 4.64A1 1 0 0 0 7 5.5z"/></svg>';

const noopSub = () => () => {};
const nullState = () => null;

const hasDictation = () => {
  const W = window as unknown as {
    SpeechRecognition?: unknown;
    webkitSpeechRecognition?: unknown;
  };
  return !!(W.SpeechRecognition ?? W.webkitSpeechRecognition);
};

/** 话筒：浏览器有语音输入就用（说完填进输入框） */
const startDictation = (setText: (s: string) => void) => {
  const W = window as unknown as {
    SpeechRecognition?: new () => SpeechRec;
    webkitSpeechRecognition?: new () => SpeechRec;
  };
  const R = W.SpeechRecognition ?? W.webkitSpeechRecognition;
  if (!R) {
    document.querySelector<HTMLInputElement>(".tv2b .b-in")?.focus();
    return;
  }
  const r = new R();
  r.lang = "zh-CN";
  r.interimResults = false;
  r.onresult = (e) => {
    const t = e.results[0]?.[0]?.transcript ?? "";
    if (t) {
      setText(t);
    }
  };
  try {
    r.start();
  } catch {
    // 正在听
  }
};

interface SpeechRec {
  lang: string;
  interimResults: boolean;
  onresult: (e: { results: { 0?: { 0?: { transcript: string } } } }) => void;
  start(): void;
}
