/**
 * 讲题 v2 讲完以后和以后再来的页（v2 文档 14–20 页），以及拍题时出问题的两页（21 页：一张照片几道题、不是能讲的题）。
 * 样子照原型 p14–p21；数字全由程序算（board-core/lesson/recap.ts、这里的 weekly）。
 */
import { useEffect, useMemo, useRef, useState } from "react";

import { judgeAnswer } from "../../../board-core/lesson/judge";
import { fmtDuration, recapOf } from "../../../board-core/lesson/recap";
import { handText } from "../../../board-core/lesson/hand";
import { api } from "../api";
import { getProgress } from "../local";
import { PI } from "../pageIcons";

import { Bot, Ic, figureSvg, html } from "./flow";
import { Shell, Thumb, askOf, fmtWhen, listTitle } from "./home";

import type { Recap } from "../../../board-core/lesson/recap";
import type { AskRecord, Report } from "../api";
import type { Progress, TPrefs } from "../local";
import type { Tab } from "./home";
import type {
  LessonDoc,
  LessonFigure,
  LessonSummary,
  PhotoBox,
  Recognized,
} from "../../../board-core/lesson/doc";

const Dot = ({ t }: { t: "tq" | "key" | "you" }) => (
  <span className={`dot ${t}`} dangerouslySetInnerHTML={html(PI[t])} />
);

const DAY = 86400000;
const dayStart = (t = Date.now()) =>
  new Date(new Date(t).toDateString()).getTime();

// ─────────────────────────── 21 一张照片里有几道题 ───────────────────────────

export function PickProblem(props: {
  photo: string;
  problem: Recognized;
  onBack: () => void;
  onPick: (box: PhotoBox | null) => void;
}) {
  const list = props.problem.problems ?? [];
  const [sel, setSel] = useState(0);
  return (
    <div className="tv2p pg-04">
      <div className="flow">
        <div className="fbar">
          <button className="rb" onClick={props.onBack} aria-label="返回">
            <Ic n="back" />
          </button>
          <b style={{ fontSize: 16 }}>讲哪一道？</b>
          <span className="sp" />
        </div>
        <div className="fbody">
          <p className="muted" style={{ margin: "0 0 18px" }}>
            照片里有 {list.length}{" "}
            道题，讲哪一道？点一下要讲的那道。讲完可以接着讲下一道。
          </p>
          <div className="ph0" style={{ position: "relative" }}>
            <img src={props.photo} alt="" />
            {list.map((p, i) =>
              p.box ? (
                <div
                  key={i}
                  className="crop"
                  onClick={() => setSel(i)}
                  style={{
                    left: `${p.box[0] / 10}%`,
                    top: `${p.box[1] / 10}%`,
                    width: `${(p.box[2] - p.box[0]) / 10}%`,
                    height: `${(p.box[3] - p.box[1]) / 10}%`,
                    opacity: i === sel ? 1 : 0.45,
                    cursor: "pointer",
                  }}
                >
                  <b>第 {p.no || i + 1} 道</b>
                </div>
              ) : null,
            )}
          </div>
          <div className="stack" style={{ marginTop: 16 }}>
            {list.map((p, i) => (
              <button
                key={i}
                className={`opt${i === sel ? " on" : ""}`}
                style={{
                  textAlign: "left",
                  padding: "12px 16px",
                  borderRadius: 16,
                }}
                onClick={() => setSel(i)}
              >
                <b>第 {p.no || i + 1} 道</b>{" "}
                <span className="muted">{p.brief}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="ffoot">
          <div className="in">
            <button className="btn sec" onClick={props.onBack}>
              重拍
            </button>
            <button
              className="btn main"
              onClick={() => props.onPick(list[sel]?.box ?? null)}
            >
              就讲第 {list[sel]?.no || sel + 1} 道
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────── 21 不是能讲的题 ───────────────────────────

export function NotSubject(props: {
  problem: Recognized;
  onMath: () => void;
  onRetake: () => void;
}) {
  return (
    <div className="tv2p pg-05">
      <div className="flow">
        <div className="fbar">
          <button className="rb" onClick={props.onRetake} aria-label="返回">
            <Ic n="back" />
          </button>
          <span className="sp" />
        </div>
        <div className="fbody">
          <div className="who" style={{ marginTop: 20 }}>
            <Bot talk />
            <div className="bubble">
              这道好像是{props.problem.other}。<br />
              我现在只会讲初中的数学、物理、化学。换一道试试？
            </div>
          </div>
        </div>
        <div className="ffoot">
          <div className="in">
            <button className="btn sec" onClick={props.onMath}>
              不对，是数学题
            </button>
            <button className="btn main" onClick={props.onRetake}>
              换一道
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────── 14 答题报告 ───────────────────────────

const useLesson = (id: string) => {
  const [doc, setDoc] = useState<LessonDoc | null>(null);
  const [asks, setAsks] = useState<AskRecord[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.get(id).then(
      (r) => setDoc(r.lesson),
      (e) => setErr(e instanceof Error ? e.message : "打不开这道题"),
    );
    api.asks().then(
      (r) => setAsks(r.asks),
      () => setAsks([]),
    );
  }, [id]);
  return { doc, asks, err };
};

const Parts = ({
  parts,
}: {
  parts: Recap["steps"][number]["events"][number]["parts"];
}) => (
  <span>
    {parts.map((p, i) =>
      p.kind === "kid" ? (
        <span key={i} className="kid">
          {p.t}
        </span>
      ) : p.kind === "bad" ? (
        <span key={i} className="kid bad">
          {p.t}
        </span>
      ) : p.kind === "hand" ? (
        <span key={i} className="hand">
          {handText(p.t)}
        </span>
      ) : (
        <span key={i}>{p.t}</span>
      ),
    )}
  </span>
);

export function Summary(props: {
  id: string;
  prefs: TPrefs;
  nav: (t: Tab) => void;
  onShoot: () => void;
  onOpen: (id: string) => void;
  onSimilar: (id: string) => void;
  onSave?: (id: string) => void;
  onBack?: () => void;
}) {
  const { doc, asks, err } = useLesson(props.id);
  const [fb, setFb] = useState<string | null>(null);
  const [fbStep, setFbStep] = useState<number | null>(null);
  const prog = getProgress(props.id);
  const r = useMemo(
    () => (doc && asks ? recapOf(doc, asks, prog) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [doc, asks],
  );
  const sendFb = (v: string, step?: number) => {
    setFb(v);
    void api
      .events([
        {
          t: Date.now(),
          kind: "feedback",
          lesson: props.id,
          step,
          data: { v },
        },
      ])
      .catch(() => {});
  };
  const back = props.onBack ?? (() => props.onOpen(props.id));
  const dur = r?.ms ? fmtDuration(r.ms) : null;

  return (
    <div className="tv2p pg-14">
      <div className="flow">
        <div className="fbar">
          <button className="rb" onClick={back} aria-label="返回">
            <Ic n="back" />
          </button>
          <b style={{ fontSize: 16 }}>答题报告</b>
          <span className="sp" />
          {props.onSave && (
            <button
              className="btn sec sm hide-phone"
              onClick={() => props.onSave!(props.id)}
            >
              <Ic n="down" />
              存成图片
            </button>
          )}
        </div>
        <div className="fbody">
          {err && <div className="panel warn">{err}</div>}
          {!doc && !err && <p className="note">正在取……</p>}
          {doc && r && (
            <>
              <section className="panel top">
                <Thumb subject={doc.problem.subject} title={doc.problem.text} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="t">{handText(doc.problem.text)}</div>
                  <div
                    className="row"
                    style={{ gap: 6, marginTop: 6, flexWrap: "wrap" }}
                  >
                    {r.tags.map((t) => (
                      <span className="tag" key={t}>
                        {t}
                      </span>
                    ))}
                    <span className={`tag ${r.finished ? "ok" : "warn"}`}>
                      {r.finished
                        ? "讲完了"
                        : prog
                        ? `讲到第 ${Math.max(1, prog.step)} 步`
                        : "还没讲"}
                    </span>
                    <span className="note">
                      {fmtWhen(doc.createdAt)}
                      {prog?.mode
                        ? ` · ${prog.mode === "qa" ? "问答模式" : "讲解模式"}`
                        : ""}
                    </span>
                  </div>
                </div>
              </section>
              <div className="stats">
                <div className="stat">
                  <div className="lb">
                    <Ic n="clock" />
                    用时
                  </div>
                  <div className="num">
                    {dur ? (
                      <>
                        {dur.a}
                        <small>{dur.au}</small>
                        {dur.b !== null && (
                          <>
                            {dur.b}
                            <small>{dur.bu}</small>
                          </>
                        )}
                      </>
                    ) : (
                      "—"
                    )}
                  </div>
                  <div className="note">
                    {r.finished ? "听完了" : "还没听完"}
                  </div>
                </div>
                <div className="stat">
                  <div className="lb">
                    <Dot t="tq" />
                    老师问你
                  </div>
                  <div className="num">
                    {r.tq.n}
                    <small>次</small>
                  </div>
                  <div className="note">
                    {r.tq.n
                      ? [
                          r.tq.first && `${r.tq.first} 次一下答对`,
                          r.tq.hinted && `${r.tq.hinted} 次看了提示后答对`,
                          r.tq.revealed && `${r.tq.revealed} 次看了答案`,
                        ]
                          .filter(Boolean)
                          .join("，")
                      : "这道题没有停下来问"}
                  </div>
                </div>
                <div className="stat">
                  <div className="lb">
                    <Dot t="you" />
                    你问
                  </div>
                  <div className="num">
                    {r.you.n}
                    <small>次</small>
                  </div>
                  <div className="note">{r.you.where || "没有问"}</div>
                </div>
                <div className="stat">
                  <div className="lb">
                    <Dot t="key" />
                    你的作答
                  </div>
                  <div className="num">
                    {r.work ? (
                      <>
                        {r.work.ok}
                        <small>/ {r.work.n} 行对</small>
                      </>
                    ) : (
                      "—"
                    )}
                  </div>
                  <div className="note">
                    {r.work ? r.work.note : "没拍作答"}
                  </div>
                </div>
              </div>
              <div className="cols">
                <section className="panel">
                  <div className="ph">一步一步看</div>
                  <div className="tl">
                    {r.steps.map((s) => (
                      <div className="st" key={s.n}>
                        <span className="n">{s.n}</span>
                        <div>
                          <div className="h">{s.title}</div>
                          {s.events.map((e, i) => (
                            <div className="ev" key={i}>
                              <Dot t={e.kind} />
                              <Parts parts={e.parts} />
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                  {r.findings.map((f) => (
                    <div className="same" key={f}>
                      {f}
                    </div>
                  ))}
                </section>
                <div>
                  {r.keys.length > 0 && (
                    <section className="panel">
                      <div className="ph">这道题要记住的</div>
                      {r.keys.map((k) => (
                        <div className="win key" key={k.label + k.title}>
                          <div className="wh">
                            <Dot t="key" />
                            {k.label}
                          </div>
                          <p>
                            <b>{handText(k.title)}</b>
                            {handText(k.body)}
                          </p>
                        </div>
                      ))}
                    </section>
                  )}
                  <section className="panel">
                    <div className="ph">接下来</div>
                    <button
                      className="btn main wide"
                      onClick={() => props.onSimilar(props.id)}
                    >
                      做一道同类题 · 约 2 分钟
                    </button>
                    <div className="row" style={{ marginTop: 10 }}>
                      <button
                        className="btn sec sm"
                        style={{ flex: 1 }}
                        onClick={() => props.onOpen(props.id)}
                      >
                        回看板书
                      </button>
                      {props.onSave && (
                        <button
                          className="btn sec sm"
                          style={{ flex: 1 }}
                          onClick={() => props.onSave!(props.id)}
                        >
                          存成图片
                        </button>
                      )}
                    </div>
                  </section>
                  <section className="panel">
                    <div className="ph">这次讲得清楚吗？</div>
                    <div className="fb chips">
                      {["很清楚", "有一步没听懂", "太快了", "太慢了"].map(
                        (v) => (
                          <button
                            key={v}
                            className={`chip${fb === v ? " on" : ""}`}
                            onClick={() =>
                              v === "有一步没听懂" ? setFb(v) : sendFb(v)
                            }
                          >
                            {v}
                          </button>
                        ),
                      )}
                    </div>
                    {fb === "有一步没听懂" && (
                      <div className="chips" style={{ marginTop: 8 }}>
                        {r.steps.map((s, i) => (
                          <button
                            key={s.n}
                            className={`chip${fbStep === i ? " on" : ""}`}
                            onClick={() => {
                              setFbStep(i);
                              sendFb("有一步没听懂", i);
                            }}
                          >
                            {i === 0 ? "读题" : `第 ${i} 步`}
                          </button>
                        ))}
                      </div>
                    )}
                    <p className="note" style={{ marginTop: 8 }}>
                      {fb && (fb !== "有一步没听懂" || fbStep !== null)
                        ? "收到了，谢谢你。"
                        : "你选的会告诉老师，下次讲得更好。"}
                    </p>
                  </section>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────── 15 同类题 ───────────────────────────

export function Similar(props: {
  id: string;
  onBack: () => void;
  onLesson: (p: Recognized) => void;
}) {
  const [data, setData] = useState<{
    problem: Recognized;
    answer: string;
    alts: string[];
    method: string;
    say: string;
    figure: LessonFigure | null;
  } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [lines, setLines] = useState<{ t: string; ok: boolean | null }[]>([]);
  const [input, setInput] = useState("");
  const [result, setResult] = useState<{ ok: boolean; ms: number } | null>(
    null,
  );
  const [t0, setT0] = useState(Date.now());
  const [wrong, setWrong] = useState(0);

  useEffect(() => {
    setData(null);
    setErr(null);
    setLines([]);
    setResult(null);
    setWrong(0);
    api.similar(props.id).then(
      (r) => {
        setData(r);
        setT0(Date.now());
      },
      (e) => setErr(e instanceof Error ? e.message : "同类题没出好，再试一次"),
    );
  }, [props.id, round]);

  const fig = useMemo(
    () => figureSvg(data?.figure ?? null, "rfig", data?.problem.text ?? ""),
    [data],
  );

  const submit = () => {
    const t = input.trim();
    if (!t || !data) {
      return;
    }
    setInput("");
    const j = judgeAnswer(
      { q: "", a: data.answer, alts: data.alts, hint: "" },
      t,
    );
    if (j.ok === true) {
      setLines((l) => [...l, { t, ok: true }]);
      setResult({ ok: true, ms: Date.now() - t0 });
    } else if (/[=＝]/.test(t) && j.ok === null) {
      // 中间的式子：先记下，不判
      setLines((l) => [...l, { t, ok: null }]);
    } else {
      setLines((l) => [...l, { t, ok: false }]);
      setWrong((w) => w + 1);
    }
  };

  return (
    <div className="tv2p pg-15">
      <div className="flow">
        <div className="fbar">
          <button className="rb" onClick={props.onBack} aria-label="返回">
            <Ic n="back" />
          </button>
          <b style={{ fontSize: 16 }}>同类题 · 巩固一下</b>
          <span className="sp" />
          <span className="tag">和刚才那道用同一个方法</span>
        </div>
        <div className="fbody">
          {err && (
            <div className="panel warn">
              {err}
              <div className="row" style={{ marginTop: 10 }}>
                <button
                  className="btn sec sm"
                  onClick={() => setRound((x) => x + 1)}
                >
                  再试一次
                </button>
              </div>
            </div>
          )}
          {!data && !err && (
            <div className="who">
              <Bot talk />
              <div className="bubble">
                我按刚才那道题的方法，换几个数出一道……
              </div>
            </div>
          )}
          {data && (
            <div className="sm2">
              <section className="panel">
                <div className="ph">
                  题目
                  <span className="tag">
                    {data.problem.subject}
                    {data.method ? ` · ${data.method}` : ""}
                  </span>
                </div>
                <p className="prob">{handText(data.problem.text)}</p>
                {fig && <div dangerouslySetInnerHTML={html(fig)} />}
              </section>
              <section className="panel">
                <div className="ph">你的答案</div>
                {lines.length > 0 && (
                  <div className="work">
                    {lines.map((l, i) => (
                      <div key={i}>
                        {l.t}
                        {l.ok === true && <span className="tk">✓</span>}
                        {l.ok === false && (
                          <span className="tk" style={{ color: "var(--red)" }}>
                            ✗
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {result ? (
                  <>
                    <div className="ans" style={{ marginTop: 12 }}>
                      <span>
                        <span className="kid">
                          {lines[lines.length - 1]?.t}
                        </span>
                      </span>
                      <span className="ok">
                        ✓ 对了 · 用时{" "}
                        {Math.max(1, Math.round(result.ms / 1000))} 秒
                      </span>
                    </div>
                    <div className="say">
                      <Bot />
                      <div className="bubble">
                        {data.say || "对了！和刚才那道用的是同一个方法。"}
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="row" style={{ marginTop: 10 }}>
                      <input
                        className="field"
                        style={{ flex: 1 }}
                        value={input}
                        placeholder="一行一行写，最后写答案"
                        onChange={(e) => setInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                            submit();
                          }
                        }}
                      />
                      <button className="btn main sm" onClick={submit}>
                        写上
                      </button>
                    </div>
                    {wrong > 0 && (
                      <p
                        className="note"
                        style={{ marginTop: 8, color: "var(--red)" }}
                      >
                        还不对。可以再算一次，或者让老师从你写的地方开始讲。
                      </p>
                    )}
                  </>
                )}
                <div className="row" style={{ marginTop: 16 }}>
                  <button
                    className="btn sec sm"
                    style={{ flex: 1 }}
                    onClick={props.onBack}
                  >
                    回到报告
                  </button>
                  {result ? (
                    <button
                      className="btn main sm"
                      style={{ flex: 1 }}
                      onClick={() => setRound((x) => x + 1)}
                    >
                      再来一道
                    </button>
                  ) : (
                    <button
                      className="btn main sm"
                      style={{ flex: 1 }}
                      onClick={() =>
                        props.onLesson({
                          ...data.problem,
                          work: lines.map((l) => ({ text: l.t })),
                        })
                      }
                    >
                      {wrong ? "讲给我听" : "看答案"}
                    </button>
                  )}
                </div>
                <p className="note" style={{ marginTop: 10 }}>
                  卡住了可以点「看答案」，老师用问答模式陪你做一遍。报告里只记你做了什么。
                </p>
              </section>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────── 16 我的题 ───────────────────────────

type MineFilter = "all" | "数学" | "物理" | "化学" | "unfinished" | "notyet";

/** 左滑露出的「删除」宽度 */
const SWIPE_W = 84;

export function Mine(props: {
  prefs: TPrefs;
  lessons: LessonSummary[] | null;
  asks: AskRecord[] | null;
  progress: Record<string, Progress>;
  nav: (t: Tab) => void;
  onShoot: () => void;
  onOpen: (id: string) => void;
  onReport?: (id: string) => void;
  onDelete?: (id: string) => void;
  onSave?: (id: string) => void;
}) {
  const [q, setQ] = useState("");
  const [f, setF] = useState<MineFilter>("all");
  const [sel, setSel] = useState<string | null>(null);
  const [pv, setPv] = useState<LessonDoc | null>(null);
  const [searching, setSearching] = useState(false);
  // 手机上左滑一行露出「删除」（v2 文档 16 页）；同时只开一行
  const [swiped, setSwiped] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ id: string; dx: number } | null>(null);
  const touch = useRef<{
    id: string;
    x: number;
    y: number;
    h: boolean | null;
  } | null>(null);
  const { lessons, progress } = props;
  const asks = props.asks ?? [];
  const notyet = new Set(
    asks.filter((a) => a.understood === false).map((a) => a.lesson),
  );
  const all = lessons ?? [];
  const unfinished = (id: string) => {
    const p = progress[id];
    return !!p && !p.finished && p.steps > 0;
  };
  const pass = (l: LessonSummary, ff: MineFilter) =>
    ff === "all" ||
    (ff === "unfinished"
      ? unfinished(l.id)
      : ff === "notyet"
      ? notyet.has(l.id)
      : l.subject === ff);
  const count = (ff: MineFilter) => all.filter((l) => pass(l, ff)).length;
  const shown = all.filter(
    (l) => pass(l, f) && (!q || l.title.includes(q.trim())),
  );
  const t0 = dayStart();
  const w0 = t0 - ((new Date().getDay() + 6) % 7) * DAY;
  const groups: [string, LessonSummary[]][] = [
    ["今天", shown.filter((l) => l.createdAt >= t0)],
    ["本周", shown.filter((l) => l.createdAt < t0 && l.createdAt >= w0)],
    ["更早", shown.filter((l) => l.createdAt < w0)],
  ];
  const desk = !window.matchMedia("(max-width: 600px)").matches;
  const selId = sel ?? (desk ? shown[0]?.id ?? null : null);

  useEffect(() => {
    if (!selId || !desk) {
      setPv(null);
      return;
    }
    let live = true;
    api.get(selId).then(
      (r) => live && setPv(r.lesson),
      () => live && setPv(null),
    );
    return () => {
      live = false;
    };
  }, [selId, desk]);

  const meta = (l: LessonSummary) => {
    const p = progress[l.id];
    const n = asks.filter((a) => a.lesson === l.id);
    const you = n.filter((a) => a.kind === "you").length;
    const tq = n.filter((a) => a.kind === "teacher").length;
    return (
      <>
        <span className="tag">{l.subject}</span>
        {p && !p.finished && p.steps ? (
          <span className="tag warn">讲到第 {Math.max(1, p.step)} 步</span>
        ) : (
          <span className="tag ok">讲完了</span>
        )}{" "}
        {fmtWhen(l.createdAt).replace(/^今天 /, "")}
        {you ? ` · 你问 ${you}` : ""}
        {tq ? ` · 老师问你 ${tq}` : ""}
        {notyet.has(l.id) ? " · 有没懂的" : ""}
      </>
    );
  };

  const chips: [MineFilter, string][] = [
    ["all", "全部"],
    ["数学", "数学"],
    ["物理", "物理"],
    ["化学", "化学"],
    ["unfinished", "没讲完"],
    ["notyet", "有没懂的"],
  ];

  return (
    <Shell
      tab="mine"
      page="pg-16"
      prefs={props.prefs}
      nav={props.nav}
      onShoot={props.onShoot}
    >
      <div className="hdr">
        <h1>我的题</h1>
        <span className="sp" />
        <label className="srch" onClick={() => setSearching(true)}>
          <span dangerouslySetInnerHTML={html(PI.search)} />
          {searching || q ? (
            <input
              autoFocus
              value={q}
              placeholder="搜题目里的字"
              onChange={(e) => setQ(e.target.value)}
              onBlur={() => setSearching(false)}
              style={{ width: 140 }}
            />
          ) : (
            "搜题目里的字"
          )}
        </label>
      </div>
      <div className="chips">
        {chips.map(([k, label]) => (
          <button
            key={k}
            className={`chip${f === k ? " on" : ""}`}
            onClick={() => setF(k)}
          >
            {label} {count(k)}
          </button>
        ))}
      </div>
      <div className="mine">
        <section className="panel">
          {lessons === null && <p className="note">正在取……</p>}
          {lessons !== null && !shown.length && (
            <p className="note">
              {all.length
                ? "没有找到这样的题"
                : "还没有讲过题。拍一道你今天卡住的题吧。"}
            </p>
          )}
          {groups.map(([g, ls]) =>
            ls.length ? (
              <div key={g}>
                <div className="grp">{g}</div>
                {ls.map((l) => {
                  const canSwipe = !desk && !!props.onDelete;
                  const dx =
                    drag?.id === l.id
                      ? drag.dx
                      : swiped === l.id
                      ? -SWIPE_W
                      : 0;
                  const row = (
                    <a
                      key={l.id}
                      href={`/teacher?id=${l.id}`}
                      className={`item${desk && l.id === selId ? " sel" : ""}`}
                      style={
                        canSwipe
                          ? {
                              transform: dx ? `translateX(${dx}px)` : undefined,
                              transition:
                                drag?.id === l.id ? "none" : undefined,
                            }
                          : undefined
                      }
                      onTouchStart={
                        canSwipe
                          ? (e) => {
                              const t = e.touches[0];
                              touch.current = {
                                id: l.id,
                                x: t.clientX,
                                y: t.clientY,
                                h: null,
                              };
                            }
                          : undefined
                      }
                      onTouchMove={
                        canSwipe
                          ? (e) => {
                              const s = touch.current;
                              if (!s || s.id !== l.id) {
                                return;
                              }
                              const t = e.touches[0];
                              const mx = t.clientX - s.x;
                              const my = t.clientY - s.y;
                              if (
                                s.h === null &&
                                Math.abs(mx) + Math.abs(my) > 8
                              ) {
                                s.h = Math.abs(mx) > Math.abs(my);
                              }
                              if (s.h) {
                                const base = swiped === l.id ? -SWIPE_W : 0;
                                setDrag({
                                  id: l.id,
                                  dx: Math.max(
                                    -SWIPE_W - 20,
                                    Math.min(0, base + mx),
                                  ),
                                });
                              }
                            }
                          : undefined
                      }
                      onTouchEnd={
                        canSwipe
                          ? () => {
                              const s = touch.current;
                              touch.current = null;
                              if (!s?.h) {
                                return;
                              }
                              const d = drag?.id === l.id ? drag.dx : 0;
                              setDrag(null);
                              setSwiped(d < -SWIPE_W / 2 ? l.id : null);
                            }
                          : undefined
                      }
                      onClick={(e) => {
                        e.preventDefault();
                        if (swiped) {
                          // 开着「删除」时点一下是收起，不是打开
                          setSwiped(null);
                          return;
                        }
                        if (desk) {
                          setSel(l.id);
                        } else {
                          props.onOpen(l.id);
                        }
                      }}
                      onDoubleClick={() => props.onOpen(l.id)}
                    >
                      <Thumb subject={l.subject} title={l.title} />
                      <div className="tx">
                        <div className="t">{listTitle(l.title)}</div>
                        <div className="m">{meta(l)}</div>
                      </div>
                      <span
                        className="go"
                        dangerouslySetInnerHTML={html(PI.right)}
                      />
                    </a>
                  );
                  return canSwipe ? (
                    <div key={l.id} className="sw-row">
                      <button
                        className="sw-del"
                        tabIndex={swiped === l.id ? 0 : -1}
                        onClick={() => {
                          if (
                            window.confirm(
                              "删除这道题？题、板书和提问都会删掉。",
                            )
                          ) {
                            props.onDelete!(l.id);
                          }
                          setSwiped(null);
                        }}
                      >
                        删除
                      </button>
                      {row}
                    </div>
                  ) : (
                    row
                  );
                })}
              </div>
            ) : null,
          )}
        </section>
        {desk && selId && (
          <aside className="panel pv">
            {(() => {
              const l = all.find((x) => x.id === selId);
              const p = progress[selId];
              return (
                <>
                  <div className="ph">
                    {l ? fmtWhen(l.createdAt) : ""}
                    <span className="sp" />
                    {p?.ms || p?.mode ? (
                      <span className="tag">
                        {[
                          p.mode
                            ? p.mode === "qa"
                              ? "问答模式"
                              : "讲解模式"
                            : "",
                          p.ms
                            ? `${Math.max(1, Math.round(p.ms / 60000))} 分钟`
                            : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    ) : null}
                  </div>
                  <div className="t">
                    {listTitle(
                      pv && pv.id === selId ? pv.problem.text : l?.title ?? "",
                    )}
                  </div>
                  {pv ? (
                    <div className="snap">
                      {pv.script.steps.map((s, i) => {
                        const has = asks.filter(
                          (a) => a.lesson === selId && a.step === i + 1,
                        );
                        const key = s.beats.some((b) => b.key);
                        const tq =
                          s.beats.some((b) => b.ask) ||
                          has.some((a) => a.kind === "teacher");
                        const you = has.some((a) => a.kind === "you");
                        return (
                          <div key={i}>
                            <span className="n">{i + 1}</span>
                            {s.title}
                            <span className="pl">
                              {tq && <Dot t="tq" />}
                              {key && <Dot t="key" />}
                              {you && <Dot t="you" />}
                            </span>
                          </div>
                        );
                      })}
                      {pv.script.answers[1] && (
                        <span style={{ marginLeft: 28 }} className="fin">
                          {handText(pv.script.answers[1])}
                        </span>
                      )}
                    </div>
                  ) : (
                    <p className="note">正在取……</p>
                  )}
                  <button
                    className="btn main wide"
                    style={{ marginTop: 14 }}
                    onClick={() => props.onOpen(selId)}
                  >
                    打开板书
                  </button>
                  {props.onReport && (
                    <div className="row" style={{ marginTop: 10 }}>
                      <button
                        className="btn sec sm"
                        style={{ flex: 1 }}
                        onClick={() => props.onReport!(selId)}
                      >
                        答题报告
                      </button>
                      {props.onSave && (
                        <button
                          className="btn sec sm"
                          style={{ flex: 1 }}
                          onClick={() => props.onSave!(selId)}
                        >
                          存成图片
                        </button>
                      )}
                    </div>
                  )}
                  {props.onDelete && (
                    <button
                      className="btn ghost sm"
                      style={{ marginTop: 6 }}
                      onClick={() => {
                        if (
                          window.confirm("删除这道题？题、板书和提问都会删掉。")
                        ) {
                          props.onDelete!(selId);
                          setSel(null);
                        }
                      }}
                    >
                      删除这道题
                    </button>
                  )}
                </>
              );
            })()}
          </aside>
        )}
      </div>
    </Shell>
  );
}

// ─────────────────────────── 18 提问记录 ───────────────────────────

const VIA: Record<string, string> = {
  after: "讲完后问的",
  circle: "圈了这里",
  interrupt: "讲的时候打断问的",
};

export function AskList(props: {
  prefs: TPrefs;
  lessons: LessonSummary[] | null;
  asks: AskRecord[] | null;
  nav: (t: Tab) => void;
  onShoot: () => void;
  onOpen: (lesson: string, step: number, again?: string) => void;
  onMark: (id: string, understood: boolean) => void;
}) {
  const [tab, setTab] = useState<"you" | "teacher">("you");
  const [f, setF] = useState<"all" | "notyet" | "数学" | "物理" | "化学">(
    "all",
  );
  const asks = props.asks ?? [];
  const lessonOf = new Map((props.lessons ?? []).map((l) => [l.id, l]));
  const you = asks.filter((a) => a.kind === "you");
  const tq = asks.filter((a) => a.kind === "teacher");
  const list = (tab === "you" ? you : tq)
    .filter((a) =>
      f === "all"
        ? true
        : f === "notyet"
        ? a.understood === false
        : lessonOf.get(a.lesson)?.subject === f,
    )
    .sort((a, b) => b.t - a.t);
  const groups = new Map<string, AskRecord[]>();
  for (const a of list) {
    const k = a.t >= dayStart() ? "今天" : fmtWhen(a.t).replace(/ .*/, "");
    groups.set(k, [...(groups.get(k) ?? []), a]);
  }
  const short = (id: string) => askOf(lessonOf.get(id)?.title ?? "");
  const seg = (
    <>
      <button
        className={tab === "you" ? "on" : ""}
        onClick={() => setTab("you")}
      >
        我问的 {you.length}
      </button>
      <button
        className={tab === "teacher" ? "on" : ""}
        onClick={() => setTab("teacher")}
      >
        老师问我的 {tq.length}
      </button>
    </>
  );
  return (
    <Shell
      tab="asks"
      page="pg-18"
      prefs={props.prefs}
      nav={props.nav}
      onShoot={props.onShoot}
    >
      <div className="hdr">
        <h1>提问记录</h1>
        <span className="sp" />
        <div className="seg hide-phone">{seg}</div>
      </div>
      <div className="seg only-phone" style={{ display: "flex" }}>
        {seg}
      </div>
      <div className="chips">
        {(
          [
            ["all", "全部"],
            [
              "notyet",
              `还没懂 ${you.filter((a) => a.understood === false).length}`,
            ],
            ["数学", "数学"],
            ["物理", "物理"],
            ["化学", "化学"],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            className={`chip${f === k ? " on" : ""}`}
            onClick={() => setF(k)}
          >
            {label}
          </button>
        ))}
      </div>
      {props.asks === null && <p className="note">正在取……</p>}
      {props.asks !== null && !list.length && (
        <p className="note" style={{ marginTop: 12 }}>
          {tab === "you"
            ? "还没有问过问题。讲题时哪里没懂，拿笔圈出来问老师。"
            : "老师还没问过你。"}
        </p>
      )}
      {[...groups.entries()].map(([g, items]) => (
        <div key={g}>
          <div className="grp">{g}</div>
          <div className="qa">
            {items.map((a) =>
              a.kind === "you" ? (
                <div className="qc" key={a.id}>
                  <div className="q">
                    <Dot t="you" />
                    {a.q}
                  </div>
                  <div className="from">
                    {VIA[a.via ?? ""] ?? "你问的"} ·{" "}
                    <span className="hand">{short(a.lesson)}</span> ·{" "}
                    {a.step ? `第 ${a.step} 步` : "读题"}
                  </div>
                  {a.circled && (
                    <div className="circ">{handText(a.circled)}</div>
                  )}
                  <div className="a">{handText(a.a)}</div>
                  <div className="ft">
                    {a.understood === true && (
                      <span className="tag ok">懂了</span>
                    )}
                    {a.understood === false && (
                      <span className="tag warn">还没懂</span>
                    )}
                    {a.understood === undefined && (
                      <>
                        <button
                          className="lnk"
                          onClick={() => props.onMark(a.id, true)}
                        >
                          懂了
                        </button>
                        <button
                          className="lnk"
                          onClick={() => props.onMark(a.id, false)}
                        >
                          还没懂
                        </button>
                      </>
                    )}
                    <span className="sp" />
                    {a.understood === false && (
                      <button
                        className="lnk"
                        onClick={() => props.onOpen(a.lesson, a.step, a.q)}
                      >
                        再问一次
                      </button>
                    )}
                    <button
                      className="lnk"
                      onClick={() => props.onOpen(a.lesson, a.step)}
                    >
                      去板上看
                    </button>
                  </div>
                </div>
              ) : (
                <div className="qc" key={a.id}>
                  <div className="q">
                    <Dot t="tq" />
                    老师问：{a.q}
                  </div>
                  <div className="from">
                    老师问我的 · <span className="hand">{short(a.lesson)}</span>{" "}
                    · {a.step ? `第 ${a.step} 步` : "读题"}
                  </div>
                  <div className="ft">
                    <span className="ans">{a.said || a.a}</span>
                    {a.ok === true ? (
                      <span className="ok">
                        ✓ 对{(a.tries ?? 1) > 1 ? `（第 ${a.tries} 次）` : ""}
                        {a.hint ? " · 看了提示" : ""}
                        {a.ms
                          ? ` · ${Math.max(1, Math.round(a.ms / 1000))} 秒`
                          : ""}
                      </span>
                    ) : (
                      <span className="tag warn">看了答案：{a.a}</span>
                    )}
                  </div>
                </div>
              ),
            )}
          </div>
        </div>
      ))}
    </Shell>
  );
}

// ─────────────────────────── 19 学习报告 ───────────────────────────

const weekStart = (t = Date.now()) =>
  dayStart(t) - ((new Date(t).getDay() + 6) % 7) * DAY;

export const periodStats = (
  lessons: LessonSummary[],
  asks: AskRecord[],
  progress: Record<string, Progress>,
  from: number,
  to: number,
) => {
  const ls = lessons.filter((l) => l.createdAt >= from && l.createdAt < to);
  const ids = new Set(ls.map((l) => l.id));
  const as = asks.filter((a) => a.t >= from && a.t < to);
  const tq = as.filter((a) => a.kind === "teacher");
  const tqJudged = tq.filter((a) => typeof a.ok === "boolean");
  const timed = tq.filter((a) => typeof a.ms === "number");
  const bySubject: Record<
    string,
    { n: number; tq: number; ok: number; ask: number }
  > = {};
  const subj = new Map(lessons.map((l) => [l.id, l.subject]));
  for (const l of ls) {
    bySubject[l.subject] = bySubject[l.subject] ?? {
      n: 0,
      tq: 0,
      ok: 0,
      ask: 0,
    };
    bySubject[l.subject].n++;
  }
  for (const a of as) {
    const s = subj.get(a.lesson);
    if (!s) {
      continue;
    }
    bySubject[s] = bySubject[s] ?? { n: 0, tq: 0, ok: 0, ask: 0 };
    if (a.kind === "teacher") {
      bySubject[s].tq++;
      bySubject[s].ok += a.ok ? 1 : 0;
    } else {
      bySubject[s].ask++;
    }
  }
  return {
    lessons: ls,
    n: ls.length,
    tqRate: tqJudged.length
      ? Math.round(
          (tqJudged.filter((a) => a.ok).length / tqJudged.length) * 100,
        )
      : null,
    avgSec: timed.length
      ? Math.round(
          timed.reduce((s, a) => s + (a.ms ?? 0), 0) / timed.length / 1000,
        )
      : null,
    asks: as.filter((a) => a.kind === "you").length,
    finished: ls.filter((l) => progress[l.id]?.finished).length,
    answered: tq.filter((a) => a.ok !== false).length,
    revealed: tq.filter((a) => a.ok === false).length,
    reviews: ls.reduce((n, l) => n + (progress[l.id]?.reviews ?? 0), 0),
    bySubject,
    stepAsks: as.filter((a) => a.kind === "you" && ids.has(a.lesson)),
  };
};

export function ReportPage(props: {
  prefs: TPrefs;
  lessons: LessonSummary[] | null;
  asks: AskRecord[] | null;
  progress?: Record<string, Progress>;
  nav: (t: Tab) => void;
  onShoot: () => void;
  onOpen?: (id: string) => void;
}) {
  const [span, setSpan] = useState<"week" | "month">("week");
  const [rep, setRep] = useState<Report | null>(null);
  useEffect(() => {
    api.report().then(
      (r) => setRep(r.report),
      () => {},
    );
  }, []);
  const lessons = props.lessons ?? [];
  const asks = props.asks ?? [];
  const progress = props.progress ?? {};
  const now = Date.now();
  const from =
    span === "week"
      ? weekStart(now)
      : new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime();
  const prevFrom =
    span === "week"
      ? from - 7 * DAY
      : new Date(
          new Date().getFullYear(),
          new Date().getMonth() - 1,
          1,
        ).getTime();
  const cur = periodStats(lessons, asks, progress, from, now + 1);
  const prev = periodStats(lessons, asks, progress, prevFrom, from);
  const days =
    span === "week"
      ? ["一", "二", "三", "四", "五", "六", "日"].map((d, i) => ({
          d,
          n: lessons.filter(
            (l) =>
              l.createdAt >= from + i * DAY &&
              l.createdAt < from + (i + 1) * DAY,
          ).length,
        }))
      : Array.from({ length: 5 }, (_, i) => ({
          d: `第${i + 1}周`,
          n: lessons.filter(
            (l) =>
              l.createdAt >= from + i * 7 * DAY &&
              l.createdAt < from + (i + 1) * 7 * DAY,
          ).length,
        }));
  const maxN = Math.max(1, ...days.map((x) => x.n));
  // 卡住最多的地方：按方法归类（「等面积法」问了几次、在几道题里），没有方法的按题
  const groups = new Map<
    string,
    { name: string; n: number; per: Map<string, number> }
  >();
  for (const a of cur.stepAsks) {
    const l = lessons.find((x) => x.id === a.lesson);
    if (!l) {
      continue;
    }
    const k = l.method ? `m:${l.method}` : l.id;
    const g = groups.get(k) ?? {
      name: l.method ?? askOf(l.title, 18),
      n: 0,
      per: new Map(),
    };
    g.n++;
    g.per.set(l.id, (g.per.get(l.id) ?? 0) + 1);
    groups.set(k, g);
  }
  const stuck = [...groups.entries()]
    .sort((a, b) => b[1].n - a[1].n)
    .slice(0, 3)
    .map(([k, g]) => {
      const top = [...g.per.entries()].sort((a, b) => b[1] - a[1])[0][0];
      return {
        k,
        name: g.name,
        n: g.n,
        count: g.per.size,
        l: lessons.find((x) => x.id === top),
        notyet: asks.some((a) => g.per.has(a.lesson) && a.understood === false),
      };
    })
    .filter((x) => x.l);
  const text =
    rep?.text && span === "week"
      ? rep.text
      : cur.n
      ? `${span === "week" ? "这周" : "这个月"}讲了 ${cur.n} 道题${
          prev.n ? `，${span === "week" ? "上周" : "上个月"} ${prev.n} 道` : ""
        }。${cur.tqRate !== null ? `老师问你的问题答对 ${cur.tqRate}%。` : ""}${
          cur.asks ? `你问了 ${cur.asks} 次。` : ""
        }`
      : `${span === "week" ? "这周" : "这个月"}还没讲题。`;
  const d0 = new Date(from);
  const range = `${d0.getMonth() + 1}月${d0.getDate()}日 – ${
    new Date().getMonth() + 1
  }月${new Date().getDate()}日`;
  const cmp = (
    a: number | null,
    b: number | null,
    unit: string,
    lowerBetter = false,
  ) => {
    if (a === null || b === null) {
      return (
        <div className="note">
          {b === null
            ? span === "week"
              ? "上周没有记录"
              : "上个月没有记录"
            : ""}
        </div>
      );
    }
    const up = a >= b;
    const better = lowerBetter ? a < b : a > b;
    return (
      <div className={better ? (lowerBetter ? "dn" : "up") : "note"}>
        {up ? "↑" : "↓"} {span === "week" ? "上周" : "上个月"} {b}
        {unit}
      </div>
    );
  };
  return (
    <Shell
      tab="report"
      page="pg-19"
      prefs={props.prefs}
      nav={props.nav}
      onShoot={props.onShoot}
    >
      <div className="hdr">
        <h1>学习报告</h1>
        <span className="sub hide-phone">{range}</span>
        <span className="sp" />
        <div className="seg">
          <button
            className={span === "week" ? "on" : ""}
            onClick={() => setSpan("week")}
          >
            这周
          </button>
          <button
            className={span === "month" ? "on" : ""}
            onClick={() => setSpan("month")}
          >
            这个月
          </button>
        </div>
      </div>
      <section className="panel sum" style={{ marginBottom: 14 }}>
        <Bot />
        <div>
          <div className="ph" style={{ marginBottom: 4 }}>
            {span === "week" ? "这一周" : "这个月"}
          </div>
          <p style={{ fontSize: 15, lineHeight: 1.7 }}>{text}</p>
          <p className="note" style={{ marginTop: 6 }}>
            每晚 23:00 更新。只记你做了什么，不给你贴标签。
          </p>
        </div>
      </section>
      <div className="kpi">
        <div className="k">
          <div className="lb">讲了</div>
          <div className="num">
            {cur.n}
            <small>道题</small>
          </div>
          <div className="note">
            {Object.entries(cur.bySubject)
              .filter(([, v]) => v.n)
              .map(([s, v]) => `${s} ${v.n}`)
              .join(" · ") || "—"}
          </div>
        </div>
        <div className="k">
          <div className="lb">老师问你，答对</div>
          <div className="num">
            {cur.tqRate ?? "—"}
            <small>%</small>
          </div>
          {cmp(cur.tqRate, prev.tqRate, "%")}
        </div>
        <div className="k">
          <div className="lb">每次作答平均</div>
          <div className="num">
            {cur.avgSec ?? "—"}
            <small>秒</small>
          </div>
          {cmp(cur.avgSec, prev.avgSec, " 秒", true)}
        </div>
        <div className="k">
          <div className="lb">你问了</div>
          <div className="num">
            {cur.asks}
            <small>次</small>
          </div>
          <div className="note">
            {span === "week" ? "上周" : "上个月"} {prev.asks} 次
          </div>
        </div>
      </div>
      <div className="cols">
        <div className="stack">
          <section className="panel">
            <div className="ph">每天讲的题</div>
            <div className="bars">
              {days.map((x) => (
                <div key={x.d}>
                  <b>{x.n}</b>
                  <i
                    className={x.n ? "" : "z"}
                    style={{ height: `${x.n ? (x.n / maxN) * 50 : 4}%` }}
                  />
                  {x.d}
                </div>
              ))}
            </div>
          </section>
          <section className="panel">
            <div className="ph">卡住最多的地方</div>
            {!stuck.length && <p className="note">没有哪道题问得特别多。</p>}
            {stuck.map(({ k, name, l, n, count, notyet }) => (
              <div className="stuck" key={k}>
                <Thumb subject={l!.subject} title={l!.title} />
                <div className="tx">
                  <b>{name}</b>
                  <div>
                    问了 {n} 次{count > 1 ? ` · ${count} 道题里` : ""}
                    {notyet ? " · 「还没懂」" : ""}
                    {progress[l!.id] && !progress[l!.id].finished
                      ? " · 那道题没讲完"
                      : ""}
                  </div>
                </div>
                {props.onOpen && (
                  <button
                    className="btn sec sm"
                    onClick={() => props.onOpen!(l!.id)}
                  >
                    {progress[l!.id] && !progress[l!.id].finished
                      ? "接着听"
                      : "回看"}
                  </button>
                )}
              </div>
            ))}
          </section>
        </div>
        <div className="stack">
          <section className="panel">
            <div className="ph">怎么学的</div>
            <div className="hab">
              <div>
                <b>
                  {cur.finished} / {cur.n}
                </b>
                道题听完了
              </div>
              <div>
                <b>{cur.answered} 次</b>老师问你，自己作答
              </div>
              <div>
                <b>{cur.revealed} 次</b>点了「看答案」
              </div>
              <div>
                <b>{cur.reviews} 次</b>讲完后回看板书
              </div>
            </div>
          </section>
          <section className="panel">
            <div className="ph">按科目</div>
            {(["数学", "物理", "化学"] as const).map((s, i) => {
              const v = cur.bySubject[s];
              return (
                <div className="stuck" key={s}>
                  <Dot t={(["tq", "you", "key"] as const)[i]} />
                  <div className="tx">
                    <b style={{ fontFamily: "var(--sans)", fontSize: 15 }}>
                      {s}
                    </b>
                    <div>
                      {v
                        ? `${v.n} 道 · ${
                            v.tq
                              ? `答对 ${Math.round((v.ok / v.tq) * 100)}%`
                              : "没有老师问你"
                          } · 问 ${v.ask} 次`
                        : "没讲"}
                    </div>
                  </div>
                </div>
              );
            })}
          </section>
          <button className="btn sec wide" disabled style={{ opacity: 0.6 }}>
            <Ic n="phone" />
            发给家长看（下一版）
          </button>
        </div>
      </div>
    </Shell>
  );
}

// ─────────────────────────── 20 设置 ───────────────────────────

const Toggle = ({ on, onClick }: { on: boolean; onClick: () => void }) => (
  <span
    className={`tg${on ? " on" : ""}`}
    role="switch"
    aria-checked={on}
    onClick={onClick}
  />
);

export function Settings(props: {
  prefs: TPrefs;
  lessons: LessonSummary[] | null;
  nav: (t: Tab) => void;
  onShoot: () => void;
  onChange: (p: Partial<TPrefs>) => void;
  onWipe: () => Promise<void>;
  onExport?: () => void;
  /** 导出的进度、结果（导出完了写在这一行下面） */
  exportNote?: string | null;
  onVoice?: () => void;
  quotaLeft?: number | null;
}) {
  const p = props.prefs;
  const [editName, setEditName] = useState(false);
  const [name, setName] = useState(p.name);
  const [wiping, setWiping] = useState(false);
  const toggleHidden = (t: "tq" | "key" | "you") =>
    props.onChange({
      hidden: p.hidden.includes(t)
        ? p.hidden.filter((x) => x !== t)
        : [...p.hidden, t],
    });
  return (
    <Shell
      tab="set"
      page="pg-20"
      prefs={p}
      nav={props.nav}
      onShoot={props.onShoot}
    >
      <div className="hdr">
        <a
          className="rb only-phone"
          href="/teacher?tab=home"
          aria-label="返回"
          onClick={(e) => {
            e.preventDefault();
            props.nav("home");
          }}
          dangerouslySetInnerHTML={html(PI.back)}
        />
        <h1>设置</h1>
      </div>
      <div className="setg">
        <div className="stack">
          <section className="panel">
            <div className="ph">老师</div>
            <div className="set">
              <div className="tx">
                开口讲<small>关掉就只写不说，字幕照常</small>
              </div>
              <Toggle
                on={p.voice}
                onClick={() => props.onChange({ voice: !p.voice })}
              />
            </div>
            {props.onVoice && (
              <div
                className="set set-voice"
                onClick={props.onVoice}
                style={{ cursor: "pointer" }}
              >
                <div className="tx">
                  试听老师的声音
                  <small>看这台设备放不放得出声、用的是哪一种声音</small>
                </div>
                <span
                  className="muted"
                  dangerouslySetInnerHTML={html(PI.right)}
                />
              </div>
            )}
            <div className="set">
              <div className="tx">语速</div>
              <div className="seg">
                {[0.8, 1, 1.25].map((r) => (
                  <button
                    key={r}
                    className={p.rate === r ? "on" : ""}
                    onClick={() => props.onChange({ rate: r })}
                  >
                    {r}×
                  </button>
                ))}
              </div>
            </div>
            <div className="set">
              <div className="tx">默认模式</div>
              <div className="seg">
                <button
                  className={p.defMode === "teach" ? "on" : ""}
                  onClick={() => props.onChange({ defMode: "teach" })}
                >
                  讲解
                </button>
                <button
                  className={p.defMode === "qa" ? "on" : ""}
                  onClick={() => props.onChange({ defMode: "qa" })}
                >
                  问答
                </button>
              </div>
            </div>
            <div className="set">
              <div className="tx">
                讲到关键处停下来问我
                <small>关掉后，老师问的会直接说出答案</small>
              </div>
              <Toggle
                on={p.stopAsk}
                onClick={() => props.onChange({ stopAsk: !p.stopAsk })}
              />
            </div>
          </section>
          <section className="panel">
            <div className="ph">板子</div>
            <div className="set">
              <div className="tx">
                旁注默认显示<small>讲的时候点顶上的开关也能收起</small>
              </div>
            </div>
            {(
              [
                ["tq", "老师问"],
                ["key", "关键"],
                ["you", "你问"],
              ] as const
            ).map(([t, label]) => (
              <div className="set" key={t}>
                <div className="tx">
                  <span
                    style={{
                      marginRight: 8,
                      verticalAlign: -3,
                      display: "inline-block",
                    }}
                  >
                    <Dot t={t} />
                  </span>
                  {label}
                </div>
                <Toggle
                  on={!p.hidden.includes(t)}
                  onClick={() => toggleHidden(t)}
                />
              </div>
            ))}
            <div className="set hide-phone">
              <div className="tx">电脑上旁注放在</div>
              <div className="seg">
                <button
                  className={p.deskMode === "inline" ? "on" : ""}
                  onClick={() => props.onChange({ deskMode: "inline" })}
                >
                  插在步骤里
                </button>
                <button
                  className={p.deskMode === "margin" ? "on" : ""}
                  onClick={() => props.onChange({ deskMode: "margin" })}
                >
                  放在右边
                </button>
              </div>
            </div>
          </section>
        </div>
        <div className="stack">
          <section className="panel">
            <div className="ph">我</div>
            <div
              className="set"
              onClick={() => !editName && setEditName(true)}
              style={{ cursor: "pointer" }}
            >
              <div className="tx">称呼</div>
              {editName ? (
                <input
                  className="field"
                  autoFocus
                  maxLength={12}
                  value={name}
                  style={{ width: 140, height: 36 }}
                  onChange={(e) => setName(e.target.value)}
                  onBlur={() => {
                    setEditName(false);
                    props.onChange({ name: name.trim() || "同学" });
                  }}
                  onKeyDown={(e) =>
                    e.key === "Enter" && (e.target as HTMLInputElement).blur()
                  }
                />
              ) : (
                <>
                  <span className="muted">{p.name}</span>
                  <span
                    className="muted"
                    dangerouslySetInnerHTML={html(PI.right)}
                  />
                </>
              )}
            </div>
            <div className="set">
              <div className="tx">年级</div>
              <div className="seg">
                {["初一", "初二", "初三"].map((g) => (
                  <button
                    key={g}
                    className={p.grade === g ? "on" : ""}
                    onClick={() => props.onChange({ grade: g })}
                  >
                    {g}
                  </button>
                ))}
              </div>
            </div>
          </section>
          <section className="panel">
            <div className="ph">记录</div>
            {props.onExport && (
              <div
                className="set"
                onClick={props.onExport}
                style={{ cursor: "pointer" }}
              >
                <div className="tx">
                  导出我所有的题
                  <small>
                    {props.exportNote ?? "每道题一张板书图片，打包下载"}
                  </small>
                </div>
                <span
                  className="muted"
                  dangerouslySetInnerHTML={html(PI.down)}
                />
              </div>
            )}
            <div
              className="set"
              style={{ cursor: "pointer" }}
              onClick={async () => {
                if (wiping) {
                  return;
                }
                if (
                  window.confirm(
                    "删除所有记录？题、板书、提问、报告都会删掉，删了找不回来。",
                  ) &&
                  window.confirm("真的删除吗？")
                ) {
                  setWiping(true);
                  try {
                    await props.onWipe();
                  } finally {
                    setWiping(false);
                  }
                }
              }}
            >
              <div className="tx" style={{ color: "var(--red)" }}>
                {wiping ? "正在删除……" : "删除所有记录"}
                <small>题、板书、提问、报告都删掉，删了找不回来</small>
              </div>
            </div>
          </section>
          <section className="panel">
            <div className="ph">说明</div>
            <p className="note">
              照片认完题就删掉，不保存。你的题和提问只有你自己能看到。
              <br />
              {typeof props.quotaLeft === "number"
                ? `今天还能讲 ${props.quotaLeft} 道题（每天 30 道）。`
                : "每天能讲 30 道题。"}
            </p>
          </section>
        </div>
      </div>
    </Shell>
  );
}
