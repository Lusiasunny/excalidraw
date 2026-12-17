/**
 * 讲题 v2 的外框（电脑左边导航、手机底部标签）和首页（v2 文档 02 页）。样子照原型 p02-home 和 app.js 的 shell。
 */
import { useEffect, useRef, useState } from "react";

import { splitProblem } from "../../../board-core/lesson/lesson2";

import { PI, TH } from "../pageIcons";

import { Bot, Ic, html, pasteFromClipboard } from "./flow";

import type { AskRecord } from "../api";
import type { Progress, TPrefs } from "../local";
import type { LessonSummary } from "../../../board-core/lesson/doc";
import type { ReactNode } from "react";

export type Tab = "home" | "mine" | "asks" | "report" | "set";

export function Shell(props: {
  tab: Tab;
  page: string;
  prefs: TPrefs;
  nav: (t: Tab) => void;
  onShoot: () => void;
  children: ReactNode;
}) {
  const { tab, nav, prefs } = props;
  const navs: [Tab, string, string][] = [
    ["home", "拍题", "home"],
    ["mine", "我的题", "list"],
    ["asks", "提问记录", "ask"],
    ["report", "学习报告", "chart"],
  ];
  return (
    <div className={`tv2p ${props.page}`}>
      <div className="app">
        <aside className="side">
          <div className="logo">
            <span className="bot" dangerouslySetInnerHTML={html(BOT_SVG)} />
            AI 讲题
          </div>
          {navs.map(([t, label, icon]) => (
            <a
              key={t}
              href={`/teacher?tab=${t}`}
              className={`nav${t === tab ? " on" : ""}`}
              onClick={(e) => {
                e.preventDefault();
                nav(t);
              }}
            >
              <span
                style={{ display: "contents" }}
                dangerouslySetInnerHTML={html(PI[icon])}
              />
              {label}
            </a>
          ))}
          <span className="sp" />
          <a
            href="/teacher?tab=set"
            className={`nav${tab === "set" ? " on" : ""}`}
            onClick={(e) => {
              e.preventDefault();
              nav("set");
            }}
          >
            <span
              style={{ display: "contents" }}
              dangerouslySetInnerHTML={html(PI.gear)}
            />
            设置
          </a>
          <div className="me">
            <span className="av">{[...prefs.name].pop()}</span>
            <span>
              {prefs.name}
              <small>
                {[prefs.grade, prefs.subjects.join(" ")]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
            </span>
          </div>
        </aside>
        <main className="main">
          <div className="wrap">{props.children}</div>
        </main>
      </div>
      <nav className="tabs">
        {(
          [
            ["home", "首页", "home"],
            ["mine", "我的题", "list"],
          ] as [Tab, string, string][]
        ).map(([t, label, icon]) => (
          <TabLink
            key={t}
            on={tab === t}
            label={label}
            icon={icon}
            onClick={() => nav(t)}
          />
        ))}
        <a
          href="/teacher?tab=capture"
          className="cam"
          aria-label="拍一道题"
          onClick={(e) => {
            e.preventDefault();
            props.onShoot();
          }}
        >
          <span dangerouslySetInnerHTML={html(PI.cam)} />
        </a>
        {(
          [
            ["asks", "提问", "ask"],
            ["report", "报告", "chart"],
          ] as [Tab, string, string][]
        ).map(([t, label, icon]) => (
          <TabLink
            key={t}
            on={tab === t}
            label={label}
            icon={icon}
            onClick={() => nav(t)}
          />
        ))}
      </nav>
    </div>
  );
}

const TabLink = (p: {
  on: boolean;
  label: string;
  icon: string;
  onClick: () => void;
}) => (
  <a
    href="/teacher"
    className={p.on ? "on" : ""}
    onClick={(e) => {
      e.preventDefault();
      p.onClick();
    }}
  >
    <span
      style={{ display: "contents" }}
      dangerouslySetInnerHTML={html(PI[p.icon])}
    />
    {p.label}
  </a>
);

const BOT_SVG =
  '<svg class="bot" viewBox="0 0 160 130"><line class="ant" x1="80" y1="30" x2="80" y2="14"/><circle class="bulb" cx="80" cy="11" r="6"/>' +
  '<rect x="14" y="62" width="10" height="30" rx="4" fill="#2d3038"/><rect x="136" y="62" width="10" height="30" rx="4" fill="#2d3038"/>' +
  '<rect class="head" x="22" y="30" width="116" height="96" rx="26"/><rect class="screen" x="34" y="42" width="92" height="66" rx="16"/>' +
  '<rect class="eye" x="58" y="56" width="11" height="18" rx="3"/><rect class="eye" x="91" y="56" width="11" height="18" rx="3"/>' +
  '<g class="mouth"><rect x="68" y="86" width="4" height="10" rx="2"/><rect x="74" y="84" width="4" height="14" rx="2"/>' +
  '<rect x="80" y="86" width="4" height="10" rx="2"/><rect x="86" y="84" width="4" height="14" rx="2"/></g></svg>';

// ─────────────────────────── 小工具 ───────────────────────────

export const greet = (d = new Date()) => {
  const h = d.getHours();
  return h >= 5 && h < 11 ? "早上好" : h >= 11 && h < 18 ? "下午好" : "晚上好";
};

const pad = (n: number) => String(n).padStart(2, "0");

/** 列表里的题目：去掉开头的「如图，」（每道几何题都有，占地方） */
export const listTitle = (t: string) => t.replace(/^如图[，,：:]?\s*/, "");

/** 一道题的短名字：问的那句（「求 CD 的长」），没有就用题目开头 */
export const askOf = (t: string, max = 16) => {
  const a = splitProblem(t).asks.pop();
  const s = a ? a.replace(/^[（(]\s*\d\s*[)）]\s*/, "") : listTitle(t);
  return s.length > max ? `${s.slice(0, max)}…` : s;
};

export const fmtWhen = (t: number, now = Date.now()) => {
  const d = new Date(t);
  const n = new Date(now);
  const day = 86400000;
  const start = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (t >= start) {
    return `今天 ${hm}`;
  }
  if (t >= start - day) {
    return `昨天 ${hm}`;
  }
  return `${d.getMonth() + 1}月${d.getDate()}日`;
};

/** 题目小图：按题目里的字猜是哪种图（列表不带图程序，照片也不存） */
export const thumbOf = (subject: string, title: string) => {
  const t = title;
  if (subject === "化学") {
    return "flask";
  }
  if (subject === "物理") {
    return /杠杆|滑轮|力臂/.test(t)
      ? "lever"
      : /斜面|木块|滑动|摩擦/.test(t)
      ? "slope"
      : /电路|电阻|电流|电压|灯泡|电源/.test(t)
      ? "circuit"
      : /透镜|凸|凹|焦距|成像/.test(t)
      ? "lens"
      : "lever";
  }
  return /抛物线|二次函数|x²|x\^2/.test(t)
    ? "para"
    : /一次函数|直线|y ?= ?[-\d.]*x/.test(t)
    ? "line"
    : /圆|⊙|切线|弦/.test(t)
    ? "circle"
    : "tri";
};

export const Thumb = ({
  subject,
  title,
}: {
  subject: string;
  title: string;
}) => (
  <span
    className="th"
    dangerouslySetInnerHTML={html(TH[thumbOf(subject, title)])}
  />
);

const startOfWeek = (now = new Date()) => {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dow = (d.getDay() + 6) % 7;
  return d.getTime() - dow * 86400000;
};

export interface WeekStats {
  lessons: number;
  bySubject: Record<string, number>;
  tqRate: number | null;
  asks: number;
  topAsk: string | null;
}

export const weekStats = (
  lessons: LessonSummary[],
  asks: AskRecord[],
  now = new Date(),
): WeekStats => {
  const t0 = startOfWeek(now);
  const ls = lessons.filter((l) => l.createdAt >= t0);
  const bySubject: Record<string, number> = {};
  for (const l of ls) {
    bySubject[l.subject] = (bySubject[l.subject] ?? 0) + 1;
  }
  const wk = asks.filter((a) => a.t >= t0);
  const tq = wk.filter(
    (a) => a.kind === "teacher" && typeof a.ok === "boolean",
  );
  const you = wk.filter((a) => a.kind === "you");
  return {
    lessons: ls.length,
    bySubject,
    tqRate: tq.length
      ? Math.round((tq.filter((a) => a.ok).length / tq.length) * 100)
      : null,
    asks: you.length,
    topAsk: null,
  };
};

const useDropPaste = (onFile: (f: Blob) => void) => {
  const cb = useRef(onFile);
  cb.current = onFile;
  useEffect(() => {
    const on = (e: ClipboardEvent) => {
      for (const it of Array.from(e.clipboardData?.items ?? [])) {
        if (it.kind === "file" && it.type.startsWith("image/")) {
          const f = it.getAsFile();
          if (f) {
            e.preventDefault();
            cb.current(f);
            return;
          }
        }
      }
    };
    window.addEventListener("paste", on);
    return () => window.removeEventListener("paste", on);
  }, []);
};

// ─────────────────────────── 02 首页 ───────────────────────────

export function Home(props: {
  prefs: TPrefs;
  lessons: LessonSummary[] | null;
  asks: AskRecord[] | null;
  progress: Record<string, Progress>;
  full: boolean;
  error: string | null;
  nav: (t: Tab) => void;
  onShoot: () => void;
  onFile: (f: Blob) => void;
  onOpen: (id: string) => void;
}) {
  const album = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  useDropPaste(props.onFile);
  const { lessons, progress } = props;
  const now = Date.now();
  const dayStart = new Date(new Date().toDateString()).getTime();
  const todays = (lessons ?? []).filter((l) => l.createdAt >= dayStart);
  const unfinished = (lessons ?? [])
    .map((l) => ({ l, p: progress[l.id] }))
    .filter((x) => x.p && !x.p.finished && x.p.steps > 0)
    .sort((a, b) => b.p.t - a.p.t);
  const todayUnfinished = unfinished.filter(
    (x) => x.l.createdAt >= dayStart,
  ).length;
  const recent = (lessons ?? []).slice(0, 3);
  const wk = weekStats(lessons ?? [], props.asks ?? []);
  const first = lessons !== null && lessons.length === 0;

  return (
    <Shell
      tab="home"
      page="pg-02"
      prefs={props.prefs}
      nav={props.nav}
      onShoot={props.onShoot}
    >
      <input
        ref={album}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) {
            props.onFile(f);
          }
          e.target.value = "";
        }}
      />
      <div className="hdr hi">
        <Bot />
        <div>
          <h1>
            {greet()}，{props.prefs.name}
          </h1>
          <div className="sub">
            {first
              ? "拍一道你今天卡住的题"
              : `今天讲了 ${todays.length} 道题${
                  todayUnfinished ? ` · 有 ${todayUnfinished} 道没讲完` : ""
                }`}
          </div>
        </div>
        <span className="sp" />
        <a
          className="rb only-phone"
          href="/teacher?tab=set"
          aria-label="设置"
          onClick={(e) => {
            e.preventDefault();
            props.nav("set");
          }}
          dangerouslySetInnerHTML={html(PI.gear)}
        />
      </div>
      <section className="panel hero">
        <div>
          <div className="big">卡在哪道题了？</div>
          <p className="muted">
            {props.full
              ? "今天已经讲了 30 道题，过了今晚 12 点就能再讲。讲过的题能回看、接着问。"
              : "拍下来发给我。一次拍一道，题目和图都拍进来。你自己写了一半的，也一起拍上，我帮你看哪里出了错。"}
          </p>
        </div>
        <div className="shoot">
          <button
            className="btn main"
            disabled={props.full}
            style={props.full ? { opacity: 0.45 } : undefined}
            onClick={props.onShoot}
          >
            <Ic n="cam" />
            拍一道题
          </button>
          <div className="two">
            <button
              className="btn sec sm"
              disabled={props.full}
              onClick={() => album.current?.click()}
            >
              <Ic n="img" />
              从相册选
            </button>
            <button
              className="btn sec sm"
              disabled={props.full}
              onClick={async () => {
                const b = await pasteFromClipboard();
                if (b) {
                  props.onFile(b);
                } else {
                  setErr("剪贴板里没有图片：先截图，再按 ⌘V / Ctrl+V");
                }
              }}
            >
              <Ic n="clip" />
              粘贴截图
            </button>
          </div>
          <div
            className="drop hide-phone"
            style={
              over
                ? { borderColor: "var(--tc)", background: "#fff" }
                : undefined
            }
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              const f = e.dataTransfer.files?.[0];
              if (f) {
                props.onFile(f);
              }
            }}
          >
            <span dangerouslySetInnerHTML={html(PI.up)} />
            <br />
            也可以把题目图片拖到这里
          </div>
          {(err || props.error) && (
            <div className="note" style={{ color: "var(--red)" }}>
              {props.error || err}
            </div>
          )}
        </div>
      </section>
      {!first && (
        <div className="cols">
          <div className="stack">
            {unfinished.length > 0 && (
              <section className="panel">
                <div className="ph">
                  没讲完的
                  <span className="sp" />
                </div>
                {unfinished.slice(0, 1).map(({ l, p }) => (
                  <div className="goon" key={l.id}>
                    <Thumb subject={l.subject} title={l.title} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        className="hand"
                        style={{
                          fontSize: 17,
                          display: "-webkit-box",
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: "vertical",
                          overflow: "hidden",
                        }}
                      >
                        {listTitle(l.title)}
                      </div>
                      <div className="prog">
                        <i
                          style={{
                            width: `${Math.round(
                              (p.step / Math.max(1, p.steps)) * 100,
                            )}%`,
                          }}
                        />
                      </div>
                      <div className="note" style={{ marginTop: 4 }}>
                        讲到第 {Math.max(1, p.step)} 步（共 {p.steps} 步）·{" "}
                        {fmtWhen(p.t, now)}
                      </div>
                    </div>
                    <button
                      className="btn sec sm"
                      onClick={() => props.onOpen(l.id)}
                    >
                      接着听
                    </button>
                  </div>
                ))}
              </section>
            )}
            <section className="panel">
              <div className="ph">
                最近的题
                <span className="sp" />
                <a
                  href="/teacher?tab=mine"
                  onClick={(e) => {
                    e.preventDefault();
                    props.nav("mine");
                  }}
                >
                  全部
                </a>
              </div>
              {lessons === null && <p className="note">正在取……</p>}
              {recent.map((l) => {
                const p = progress[l.id];
                return (
                  <a
                    key={l.id}
                    className="item"
                    href={`/teacher?id=${l.id}`}
                    style={{ textDecoration: "none", color: "inherit" }}
                    onClick={(e) => {
                      e.preventDefault();
                      props.onOpen(l.id);
                    }}
                  >
                    <Thumb subject={l.subject} title={l.title} />
                    <div className="tx">
                      <div className="t">{listTitle(l.title)}</div>
                      <div className="m">
                        <span className="tag">{l.subject}</span>
                        {p && !p.finished && p.steps ? (
                          <span className="tag">
                            讲到第 {Math.max(1, p.step)} 步
                          </span>
                        ) : (
                          <span className="tag ok">讲完了</span>
                        )}
                        {fmtWhen(l.createdAt, now)}
                        {p?.asks ? ` · 你问 ${p.asks} 次` : ""}
                        {p?.tq ? ` · 老师问你 ${p.tq} 次` : ""}
                      </div>
                    </div>
                    <span
                      className="go"
                      dangerouslySetInnerHTML={html(PI.right)}
                    />
                  </a>
                );
              })}
            </section>
          </div>
          <section className="panel">
            <div className="ph">
              这一周
              <span className="sp" />
              <a
                href="/teacher?tab=report"
                onClick={(e) => {
                  e.preventDefault();
                  props.nav("report");
                }}
              >
                学习报告
              </a>
            </div>
            <div className="wk">
              <div>
                <div className="num">
                  {wk.lessons}
                  <small>道题</small>
                </div>
                <div className="note">
                  {Object.entries(wk.bySubject)
                    .map(([s, n]) => `${s} ${n}`)
                    .join(" · ") || "这周还没讲题"}
                </div>
              </div>
              <div>
                <div className="num">
                  {wk.tqRate ?? "—"}
                  <small>%</small>
                </div>
                <div className="note">老师问你，答对的比例</div>
              </div>
              <div>
                <div className="num">
                  {wk.asks}
                  <small>次</small>
                </div>
                <div className="note">你问的问题</div>
              </div>
              <div>
                <div className="num">
                  {unfinished.length}
                  <small>道</small>
                </div>
                <div className="note">还没讲完的</div>
              </div>
            </div>
          </section>
        </div>
      )}
    </Shell>
  );
}
