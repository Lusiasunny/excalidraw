/**
 * 讲题 v2 进来的几页（v2 文档 01、03–07 页）：欢迎、拍题、框出一道题、正在看题、题目对吗、选模式。
 * 样子照原型 完整流程/p01–p07（app.css + 每页自己的样式，见 teacher2.scss 的 .tv2p.pg-NN）。
 */
import { Fragment, useEffect, useMemo, useRef, useState } from "react";

import { buildFigure } from "../../../board-core/figure/index";
import { toSVG } from "../../../board-core/figure/svg";
import { handText } from "../../../board-core/lesson/hand";
import { I } from "../icons";
import { PI } from "../pageIcons";
import { downscale } from "../photo";

import type { LessonFigure, Recognized } from "../../../board-core/lesson/doc";

export const html = (s: string) => ({ __html: s });

export const Ic = ({ n, cls }: { n: string; cls?: string }) => (
  <span className={cls} dangerouslySetInnerHTML={html(PI[n] ?? "")} />
);

export const Bot = ({
  talk,
  cls = "ava",
}: {
  talk?: boolean;
  cls?: string;
}) => (
  <span
    className={`${cls}${talk ? " talk" : ""}`}
    dangerouslySetInnerHTML={html(I.bot)}
  />
);

/** 拍题 · 确认 · 选模式 */
export const Steps = ({ at }: { at: 1 | 2 | 3 }) => (
  <div className="steps">
    {(["拍题", "确认", "选模式"] as const).map((t, i) => (
      <Fragment key={t}>
        {i > 0 && <span className="ln" />}
        <span className={i + 1 < at ? "done" : i + 1 === at ? "on" : ""}>
          <i>{i + 1 < at ? "✓" : i + 1}</i> <b>{t}</b>
        </span>
      </Fragment>
    ))}
  </div>
);

export const FlowBar = ({
  at,
  onBack,
  icon = "back",
}: {
  at: 1 | 2 | 3;
  onBack: () => void;
  icon?: string;
}) => (
  <div className="fbar">
    <button className="rb" onClick={onBack} aria-label="返回">
      <Ic n={icon} />
    </button>
    <Steps at={at} />
    <span className="sp" />
  </div>
);

// ─────────────────────────── 01 欢迎 ───────────────────────────

export interface Profile {
  name: string;
  grade: string;
  subjects: string[];
}

export function Welcome(props: { onStart: (p: Profile) => void }) {
  const [name, setName] = useState("");
  const [grade, setGrade] = useState("");
  const [subs, setSubs] = useState<string[]>(["数学"]);
  return (
    <div className="tv2p pg-01">
      <div className="wel">
        <div className="wcard">
          <div className="wl">
            <Bot talk />
            <div className="big">你好，我是莫诺老师</div>
            <div className="bubble">
              拍一道题给我，我像老师坐在你旁边一样，一步一步讲给你听。哪里没懂，随时拿笔圈出来问我。
            </div>
            <div className="feat">
              <div>
                <Ic n="cam" cls="dot tq" />
                拍一道题，我先把题和图重新抄清楚
              </div>
              <div>
                <Ic n="key" cls="dot key" />
                讲到关键的地方，我会停下来问你
              </div>
              <div>
                <Ic n="you" cls="dot you" />
                不懂就打断我，问题留在那一步旁边
              </div>
            </div>
          </div>
          <div className="panel form">
            <div className="grp">
              <label>怎么称呼你？</label>
              <input
                className="field"
                value={name}
                maxLength={12}
                placeholder="同学"
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="grp">
              <label>你上几年级？讲题时会按你学过的内容来讲</label>
              <div className="seg">
                {["初一", "初二", "初三"].map((g) => (
                  <button
                    key={g}
                    className={grade === g ? "on" : ""}
                    onClick={() => setGrade(g)}
                  >
                    {g}
                  </button>
                ))}
              </div>
            </div>
            <div className="grp">
              <label>平时卡得多的科目（可以多选）</label>
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                {["数学", "物理", "化学"].map((s) => (
                  <button
                    key={s}
                    className={`chip${subs.includes(s) ? " on" : ""}`}
                    onClick={() =>
                      setSubs(
                        subs.includes(s)
                          ? subs.filter((x) => x !== s)
                          : [...subs, s],
                      )
                    }
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
            <div className="grp">
              <button
                className="btn main wide"
                disabled={!grade}
                style={grade ? undefined : { opacity: 0.45 }}
                onClick={() =>
                  props.onStart({
                    name: name.trim() || "同学",
                    grade,
                    subjects: subs,
                  })
                }
              >
                开始
              </button>
            </div>
            <p className="note" style={{ marginTop: 12 }}>
              打开邀请链接就能用，不用注册。你的题和提问只有你自己看得到；照片认完题就删掉。
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────── 03 拍题 ───────────────────────────

/** 选图片、粘贴：缩到长边 1600 的 JPEG */
const usePaste = (onFile: (f: Blob) => void) => {
  useEffect(() => {
    const on = (e: ClipboardEvent) => {
      for (const it of Array.from(e.clipboardData?.items ?? [])) {
        if (it.kind === "file" && it.type.startsWith("image/")) {
          const f = it.getAsFile();
          if (f) {
            e.preventDefault();
            onFile(f);
            return;
          }
        }
      }
    };
    window.addEventListener("paste", on);
    return () => window.removeEventListener("paste", on);
  }, [onFile]);
};

export const pasteFromClipboard = async (): Promise<Blob | null> => {
  try {
    const items = await (
      navigator.clipboard as Clipboard & {
        read?: () => Promise<ClipboardItem[]>;
      }
    ).read?.();
    for (const it of items ?? []) {
      const t = it.types.find((x) => x.startsWith("image/"));
      if (t) {
        return await it.getType(t);
      }
    }
  } catch {
    // 没给权限
  }
  return null;
};

export function Capture(props: {
  onPhoto: (dataUrl: string) => void;
  onClose: () => void;
}) {
  const phone = window.matchMedia("(max-width: 600px)").matches;
  const video = useRef<HTMLVideoElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const [camOk, setCamOk] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const streamRef = useRef<MediaStream | null>(null);
  const [facing, setFacing] = useState<"environment" | "user">("environment");

  const take = async (f: Blob) => {
    setBusy(true);
    try {
      props.onPhoto(await downscale(f));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "图片打不开");
    } finally {
      setBusy(false);
    }
  };
  usePaste(take);

  useEffect(() => {
    if (!phone || !navigator.mediaDevices?.getUserMedia) {
      setCamOk(false);
      return;
    }
    let stop = false;
    navigator.mediaDevices
      .getUserMedia({
        video: {
          facingMode: facing,
          width: { ideal: 1920 },
          height: { ideal: 1440 },
        },
        audio: false,
      })
      .then((s) => {
        if (stop) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = s;
        if (video.current) {
          video.current.srcObject = s;
          void video.current.play().catch(() => {});
        }
        setCamOk(true);
      })
      .catch(() => setCamOk(false));
    return () => {
      stop = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [phone, facing]);

  const shoot = () => {
    const v = video.current;
    if (!v || !v.videoWidth) {
      file.current?.click();
      return;
    }
    const c = document.createElement("canvas");
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext("2d")!.drawImage(v, 0, 0);
    c.toBlob((b) => b && void take(b), "image/jpeg", 0.92);
  };

  const picker = (
    <input
      ref={file}
      type="file"
      accept="image/*"
      hidden
      onChange={(e) => {
        const f = e.target.files?.[0];
        if (f) {
          void take(f);
        }
        e.target.value = "";
      }}
    />
  );

  if (phone) {
    return (
      <div className="tv2p pg-03">
        {picker}
        <div className="cam">
          <div className="vf" style={{ background: "#0e0f16" }}>
            <video
              ref={video}
              playsInline
              muted
              style={{ width: "100%", height: "100%", objectFit: "cover" }}
            />
          </div>
          <div className="ctop">
            <button className="cb" onClick={props.onClose} aria-label="关闭">
              <Ic n="x" />
            </button>
            <span style={{ fontSize: 15, fontWeight: 600 }}>拍一道题</span>
            <span style={{ width: 40 }} />
          </div>
          <div className="hintc">
            {camOk === false
              ? "没打开相机：在浏览器设置里允许使用相机，或者从相册选"
              : "一次拍一道题，题目和图都放进框里"}
          </div>
          <div className="frame">
            <i />
            <i />
            <i />
            <i />
          </div>
          <div className="cbot">
            <div className="modes">
              <span onClick={() => file.current?.click()}>多道题</span>
              <b>一道题</b>
              <span
                onClick={async () => {
                  const b = await pasteFromClipboard();
                  if (b) {
                    void take(b);
                  } else {
                    setErr("剪贴板里没有图片");
                  }
                }}
              >
                粘贴截图
              </span>
            </div>
            <div className="shut">
              <button
                className="gal"
                onClick={() => file.current?.click()}
                aria-label="从相册选"
              >
                <Ic n="img" />
              </button>
              <button
                className="sh"
                onClick={shoot}
                aria-label="拍照"
                disabled={busy}
              />
              <button
                className="cb"
                aria-label="翻转"
                onClick={() =>
                  setFacing(facing === "environment" ? "user" : "environment")
                }
              >
                <Ic n="rot" />
              </button>
            </div>
            {err && (
              <div className="note" style={{ color: "#fff" }}>
                {err}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="tv2p pg-03">
      {picker}
      <div
        className="flow"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const f = e.dataTransfer.files?.[0];
          if (f) {
            void take(f);
          }
        }}
      >
        <FlowBar at={1} onBack={props.onClose} icon="x" />
        <div className="fbody">
          <h1 className="big" style={{ margin: "6px 0 18px" }}>
            把题目发给我
          </h1>
          <div className="up">
            <div className="dz">
              <Ic n="up" cls="ic" />
              <div style={{ fontSize: 18, fontWeight: 600 }}>
                把题目图片拖到这里
              </div>
              <div className="muted">或者按 ⌘V 粘贴截图，支持 JPG、PNG</div>
              <div className="row" style={{ marginTop: 6 }}>
                <button
                  className="btn main sm"
                  onClick={() => file.current?.click()}
                >
                  <Ic n="img" />
                  选择图片
                </button>
                <button
                  className="btn sec sm"
                  onClick={async () => {
                    const b = await pasteFromClipboard();
                    if (b) {
                      void take(b);
                    } else {
                      setErr("剪贴板里没有图片：先截图，再按 ⌘V");
                    }
                  }}
                >
                  <Ic n="clip" />
                  粘贴截图
                </button>
              </div>
              {err && (
                <div className="note" style={{ color: "var(--red)" }}>
                  {err}
                </div>
              )}
              {busy && <div className="note">正在读图片……</div>}
            </div>
            <div className="stack">
              <div className="panel">
                <div className="ph">
                  <Ic n="phone" />
                  用手机拍
                </div>
                <p className="muted" style={{ fontSize: 14 }}>
                  在手机上打开同一个邀请链接，拍好的题会出现在「我的题」里，电脑上点开就能接着看。
                </p>
              </div>
              <div className="panel">
                <div className="ph">怎么拍更清楚</div>
                <ul className="tips">
                  <li>一次拍一道题，题目和图都要在里面</li>
                  <li>纸放平，正对着拍，别有影子</li>
                  <li>自己写了一半的，一起拍上，老师会帮你看</li>
                </ul>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────── 04 框出一道题 ───────────────────────────

const loadImg = (src: string) =>
  new Promise<HTMLImageElement>((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = rej;
    im.src = src;
  });

/** 照片转 90°（顺时针） */
const rotate = async (src: string) => {
  const im = await loadImg(src);
  const c = document.createElement("canvas");
  c.width = im.height;
  c.height = im.width;
  const g = c.getContext("2d")!;
  g.translate(c.width, 0);
  g.rotate(Math.PI / 2);
  g.drawImage(im, 0, 0);
  return c.toDataURL("image/jpeg", 0.9);
};

/** 按比例（0–1）裁一块 */
export const cropPhoto = async (
  src: string,
  r: { x: number; y: number; w: number; h: number },
) => {
  const im = await loadImg(src);
  const sx = Math.round(r.x * im.width);
  const sy = Math.round(r.y * im.height);
  const sw = Math.max(16, Math.round(r.w * im.width));
  const sh = Math.max(16, Math.round(r.h * im.height));
  const c = document.createElement("canvas");
  c.width = sw;
  c.height = sh;
  c.getContext("2d")!.drawImage(im, sx, sy, sw, sh, 0, 0, sw, sh);
  return c.toDataURL("image/jpeg", 0.88);
};

export function Crop(props: {
  photo: string;
  onBack: () => void;
  onDone: (photo: string) => void;
}) {
  const [src, setSrc] = useState(props.photo);
  const [r, setR] = useState({ x: 0.06, y: 0.06, w: 0.88, h: 0.88 });
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    k: number;
    x0: number;
    y0: number;
    r0: typeof r;
  } | null>(null);

  const onDown = (k: number) => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { k, x0: e.clientX, y0: e.clientY, r0: r };
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    const el = box.current;
    if (!d || !el) {
      return;
    }
    const b = el.getBoundingClientRect();
    const dx = (e.clientX - d.x0) / b.width;
    const dy = (e.clientY - d.y0) / b.height;
    let { x, y, w, h } = d.r0;
    const min = 0.08;
    if (d.k === 4) {
      x = Math.max(0, Math.min(1 - w, x + dx));
      y = Math.max(0, Math.min(1 - h, y + dy));
    } else {
      if (d.k === 0 || d.k === 2) {
        const nx = Math.max(0, Math.min(x + w - min, x + dx));
        w += x - nx;
        x = nx;
      } else {
        w = Math.max(min, Math.min(1 - x, w + dx));
      }
      if (d.k === 0 || d.k === 1) {
        const ny = Math.max(0, Math.min(y + h - min, y + dy));
        h += y - ny;
        y = ny;
      } else {
        h = Math.max(min, Math.min(1 - y, h + dy));
      }
    }
    setR({ x, y, w, h });
  };
  const onUp = () => {
    drag.current = null;
  };

  return (
    <div className="tv2p pg-04">
      <div className="flow">
        <FlowBar at={1} onBack={props.onBack} />
        <div className="fbody">
          <p className="muted" style={{ margin: "0 0 30px" }}>
            拖四个角，框住要讲的那一道题。照片里有几道题时，只框要讲的那道。
          </p>
          <div
            className="ph0"
            ref={box}
            onPointerMove={onMove}
            onPointerUp={onUp}
            style={{ touchAction: "none" }}
          >
            <img src={src} alt="拍的题" draggable={false} />
            <div
              className="crop"
              onPointerDown={onDown(4)}
              style={{
                left: `${r.x * 100}%`,
                top: `${r.y * 100}%`,
                width: `${r.w * 100}%`,
                height: `${r.h * 100}%`,
              }}
            >
              {[0, 1, 2, 3].map((k) => (
                <i
                  key={k}
                  onPointerDown={onDown(k)}
                  style={{ touchAction: "none", cursor: "nwse-resize" }}
                />
              ))}
              <b>要讲的这道</b>
            </div>
          </div>
          <div className="tool">
            <button
              className="btn sec sm"
              onClick={async () => setSrc(await rotate(src))}
            >
              <Ic n="rot" />
              转一下
            </button>
            <button
              className="btn sec sm"
              onClick={() => setR({ x: 0, y: 0, w: 1, h: 1 })}
            >
              整张都要
            </button>
          </div>
        </div>
        <div className="ffoot">
          <div className="in">
            <button className="btn sec" onClick={props.onBack}>
              重拍
            </button>
            <button
              className="btn main"
              onClick={async () => {
                const full = r.w > 0.98 && r.h > 0.98;
                props.onDone(full ? src : await cropPhoto(src, r));
              }}
            >
              就讲这道
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────── 05 正在看题 ───────────────────────────

export type CheckState = "wait" | "ing" | "ok";

export function Reading(props: {
  photo: string;
  rows: { text: CheckState; figure: CheckState; work: CheckState };
  detail: { text?: string; figure?: string; work?: string };
  sec: number;
  error: string | null;
  onCancel: () => void;
  /** 已经换过老师了 */
  alt?: boolean;
  /** 第 21 页：排队超过 30 秒给「换个老师」 */
  onAlt?: () => void;
}) {
  const { sec, error } = props;
  const queued = sec >= 30;
  const row = (k: "text" | "figure" | "work", title: string, ing: string) => {
    const s = props.rows[k];
    // 识题失败：没完成的不再转圈
    const stopped = !!error && s !== "ok";
    return (
      <div className="ckr">
        <span className={`st ${stopped ? "stop" : s}`}>
          {s === "ok" && <Ic n="check" />}
        </span>
        <div className="tx">
          <b>{title}</b>
          <span>
            {stopped
              ? "没认出来"
              : props.detail[k] ?? (s === "wait" ? "等一下" : ing)}
          </span>
        </div>
      </div>
    );
  };
  return (
    <div className="tv2p pg-05">
      <div className="flow">
        <FlowBar at={1} onBack={props.onCancel} />
        <div className="fbody">
          <div className="rd">
            <div className={error ? "scan done" : "scan"}>
              <img src={props.photo} alt="" />
            </div>
            <div>
              <div className="who">
                <Bot talk={!error} />
                <div className="bubble">
                  我先看看题……
                  <br />
                  趁这会儿，你也想想：题目给了哪些条件？
                </div>
              </div>
              <div className="panel ck">
                {row("text", "题目的字", "正在认")}
                {row("figure", "图", "正在看图")}
                {row("work", "你写的作答", "正在找你写的")}
              </div>
              {error ? (
                <div className="panel warn" style={{ marginTop: 12 }}>
                  {error}
                  <br />
                  拍的时候让题目占满画面、光线亮一些、只拍一道题。
                </div>
              ) : (
                <p className="note" style={{ marginTop: 12 }}>
                  {queued
                    ? "人有点多，老师在排队，约 10 秒……"
                    : sec >= 20
                    ? "还在认，有点慢……"
                    : props.alt
                    ? "换了一位老师，再等一下……"
                    : "一般 10 秒左右。题目对不对，下一步你来确认。"}
                </p>
              )}
            </div>
          </div>
        </div>
        <div className="ffoot">
          <div className="in">
            <button
              className={error ? "btn main" : "btn ghost"}
              onClick={props.onCancel}
            >
              {error ? "重拍" : "不看了，重拍"}
            </button>
            {queued && !error && !props.alt && props.onAlt && (
              <button className="btn main" onClick={props.onAlt}>
                换个老师
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────── 06 题目对吗 ───────────────────────────

/** 图程序 → SVG（确认页的「重新画的」） */
/** 题目里给的边长（「AC = 6」）写在那条边旁边，朝图外 */
const lengthLabels = (f: ReturnType<typeof buildFigure>, text: string) => {
  const pts = Object.values(f.anchors).flatMap((a) =>
    a.kind === "point" ? [a.at] : [],
  );
  if (!pts.length) {
    return "";
  }
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(
    /([A-Z])\s*([A-Z])\s*[=＝]\s*(\d+(?:\.\d+)?)(?![\d.]|\s*[×*÷/+-])/g,
  )) {
    const [, x, y, v] = m;
    const pa = f.anchors[x];
    const pb = f.anchors[y];
    if (
      pa?.kind !== "point" ||
      pb?.kind !== "point" ||
      seen.has(x + y) ||
      seen.has(y + x)
    ) {
      continue;
    }
    seen.add(x + y);
    const mx = (pa.at[0] + pb.at[0]) / 2;
    const my = (pa.at[1] + pb.at[1]) / 2;
    const dx = pb.at[0] - pa.at[0];
    const dy = pb.at[1] - pa.at[1];
    const len = Math.hypot(dx, dy) || 1;
    let nx = -dy / len;
    let ny = dx / len;
    if ((mx - cx) * nx + (my - cy) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }
    out.push(
      `<text x="${(mx + nx * 16).toFixed(1)}" y="${(my + ny * 16).toFixed(
        1,
      )}" font-size="18" text-anchor="middle" dominant-baseline="central" fill="#1e1e1e">${v}</text>`,
    );
  }
  return out.join("");
};

export const figureSvg = (
  fig: LessonFigure | null,
  cls = "rfig",
  text = "",
) => {
  if (!fig || !fig.program || fig.how === "photo" || fig.how === "none") {
    return null;
  }
  try {
    const f = buildFigure(fig.program, { labels: fig.labels });
    // 页面里的图：不要白底框（CSS 给 svg 设了描边，底框会变成一圈边），宽高交给 CSS 按比例缩
    return toSVG(f, 0)
      .replace(/<rect width="100%" height="100%" fill="#fff"\/>/, "")
      .replace(
        /<svg [^>]*?width="[^"]*" height="[^"]*"/,
        `<svg xmlns="http://www.w3.org/2000/svg" class="${cls}"`,
      )
      .replace(/<\/svg>$/, `${text ? lengthLabels(f, text) : ""}</svg>`);
  } catch {
    return null;
  }
};

export function Confirm(props: {
  photo: string;
  problem: Recognized;
  figure: LessonFigure | null;
  planning: boolean;
  onBack: () => void;
  onRetake: () => void;
  onChange: (p: Recognized) => void;
  onNext: () => void;
}) {
  const p = props.problem;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(p.text);
  const [editWork, setEditWork] = useState(false);
  const [workDraft, setWorkDraft] = useState(
    (p.work ?? []).map((w) => w.text).join("\n"),
  );
  const [showPhoto, setShowPhoto] = useState(false);
  const [pick, setPick] = useState<number | null>(null);
  const text = handText(p.text);
  const unsure = (p.unsure ?? []).filter(
    (u) => u.text && text.includes(u.text),
  );
  const fig = useMemo(
    () => figureSvg(props.figure, "rfig", props.problem.text),
    [props.figure, props.problem.text],
  );
  const figPhoto = props.figure?.how === "photo";

  // 题目：拿不准的字黄底，点一下出候选
  const parts: (string | { u: number; t: string })[] = [];
  {
    let rest = text;
    const used = unsure.map((u, i) => ({ ...u, i }));
    while (rest) {
      let best: { at: number; i: number; t: string } | null = null;
      for (const u of used) {
        const at = rest.indexOf(u.text);
        if (at >= 0 && (!best || at < best.at)) {
          best = { at, i: u.i, t: u.text };
        }
      }
      if (!best) {
        parts.push(rest);
        break;
      }
      parts.push(rest.slice(0, best.at));
      parts.push({ u: best.i, t: best.t });
      rest = rest.slice(best.at + best.t.length);
      used.splice(
        used.findIndex((x) => x.i === best!.i),
        1,
      );
    }
  }

  const replaceUnsure = (i: number, c: string) => {
    const u = unsure[i];
    const t = p.text.includes(u.text)
      ? p.text.replace(u.text, c)
      : text.replace(u.text, c);
    props.onChange({
      ...p,
      text: t,
      unsure: (p.unsure ?? []).filter((x) => x !== u),
    });
    setPick(null);
  };

  return (
    <div className="tv2p pg-06">
      <div className="flow">
        <FlowBar at={2} onBack={props.onBack} />
        <div className="fbody">
          <h1 className="big" style={{ margin: "4px 0 6px" }}>
            题目对吗？
          </h1>
          <p className="muted" style={{ marginBottom: 16 }}>
            我把题和图重新抄了一遍。点一下哪里就能改。
          </p>
          {!!p.unclear?.length && (
            <div className="panel warn" style={{ marginBottom: 14 }}>
              照片有点糊：{p.unclear.join("；")}。可以打字补上，或者重拍。
            </div>
          )}
          <div className="cf">
            <div className="orig hide-phone">
              <div className="ph">你拍的照片</div>
              <div className="ph0">
                <img src={props.photo} alt="" />
              </div>
            </div>
            <div className="stack">
              <section className="panel">
                <div className="ph">
                  题目
                  <span className="tag">
                    {p.subject}
                    {p.grade ? ` · ${p.grade}` : ""}
                  </span>
                  <span className="sp" />
                  <button
                    className="ed"
                    onClick={() => {
                      setDraft(p.text);
                      setEditing(!editing);
                    }}
                  >
                    <Ic n="edit" />改
                  </button>
                </div>
                {editing ? (
                  <div>
                    <textarea
                      className="field ta"
                      value={draft}
                      rows={5}
                      onChange={(e) => setDraft(e.target.value)}
                    />
                    <div
                      className="row"
                      style={{ marginTop: 8, justifyContent: "flex-end" }}
                    >
                      <button
                        className="btn ghost sm"
                        onClick={() => setEditing(false)}
                      >
                        取消
                      </button>
                      <button
                        className="btn main sm"
                        onClick={() => {
                          setEditing(false);
                          if (draft.trim() && draft !== p.text) {
                            props.onChange({
                              ...p,
                              text: draft.trim(),
                              unsure: [],
                            });
                          }
                        }}
                      >
                        改好了
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="prob">
                    {parts.map((x, k) =>
                      typeof x === "string" ? (
                        <span key={k}>{x}</span>
                      ) : (
                        <span
                          key={k}
                          className="unsure"
                          onClick={() => setPick(pick === x.u ? null : x.u)}
                        >
                          {x.t}
                        </span>
                      ),
                    )}
                  </p>
                )}
                {unsure.map((u, i) => (
                  <div className="tip" key={i}>
                    <span>●</span>
                    {u.why ||
                      `「${u.text}」这里有点糊，我认成了 ${u.text}。不对就点一下改。`}
                    {pick === i && (
                      <span className="cands">
                        {[u.text, ...u.cands.filter((c) => c !== u.text)]
                          .slice(0, 4)
                          .map((c) => (
                            <button
                              key={c}
                              className="chip on"
                              onClick={() => replaceUnsure(i, c)}
                            >
                              {c}
                            </button>
                          ))}
                      </span>
                    )}
                  </div>
                ))}
              </section>
              <section className="panel">
                <div className="ph">
                  图<span className="sp" />
                  <div className="seg">
                    <button
                      className={!showPhoto ? "on" : ""}
                      onClick={() => setShowPhoto(false)}
                    >
                      重新画的
                    </button>
                    <button
                      className={showPhoto ? "on" : ""}
                      onClick={() => setShowPhoto(true)}
                    >
                      原照片
                    </button>
                  </div>
                </div>
                {showPhoto || (!fig && !props.planning) || figPhoto ? (
                  <>
                    <img
                      src={props.photo}
                      alt=""
                      style={{ width: "100%", borderRadius: 12 }}
                    />
                    {!showPhoto && (
                      <p className="note" style={{ textAlign: "center" }}>
                        这道图我没画准，先用你的照片讲。
                      </p>
                    )}
                  </>
                ) : fig ? (
                  <>
                    <div
                      className="figbox"
                      dangerouslySetInnerHTML={html(fig)}
                    />
                    <p className="note" style={{ textAlign: "center" }}>
                      按题目的数重新画：直角、垂直都是准的，长度按比例。
                    </p>
                  </>
                ) : (
                  <p
                    className="note"
                    style={{ textAlign: "center", padding: "30px 0" }}
                  >
                    正在按题目重新画图……
                  </p>
                )}
              </section>
              {(p.work?.length ?? 0) > 0 && (
                <section className="panel zd">
                  <div className="ph">
                    你写的作答
                    <span className="tag">认出 {p.work!.length} 行</span>
                    <span className="sp" />
                    <button
                      className="ed"
                      onClick={() => setEditWork(!editWork)}
                    >
                      <Ic n="edit" />改
                    </button>
                  </div>
                  {editWork ? (
                    <>
                      <textarea
                        className="field ta"
                        rows={4}
                        value={workDraft}
                        onChange={(e) => setWorkDraft(e.target.value)}
                      />
                      <div
                        className="row"
                        style={{ marginTop: 8, justifyContent: "flex-end" }}
                      >
                        <button
                          className="btn main sm"
                          onClick={() => {
                            setEditWork(false);
                            props.onChange({
                              ...p,
                              work: workDraft
                                .split("\n")
                                .map((t) => t.trim())
                                .filter(Boolean)
                                .map((t) => ({ text: t })),
                            });
                          }}
                        >
                          改好了
                        </button>
                      </div>
                    </>
                  ) : (
                    p.work!.map((w, i) => <p key={i}>{w.text}</p>)
                  )}
                  <p
                    className="note"
                    style={{ fontFamily: "var(--sans)", marginTop: 6 }}
                  >
                    对不对先不说，讲的时候我会告诉你哪几行对、哪一步出了错。
                  </p>
                </section>
              )}
            </div>
          </div>
        </div>
        <div className="ffoot">
          <div className="in">
            <button className="btn sec" onClick={props.onRetake}>
              重拍
            </button>
            <button className="btn main" onClick={props.onNext}>
              都对，下一步
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────── 07 选模式 ───────────────────────────

export function ModePick(props: {
  hasWork: boolean;
  defMode: "teach" | "qa";
  onBack: () => void;
  onStart: (o: {
    mode: "teach" | "qa";
    checkWork: boolean;
    remember: boolean;
  }) => void;
}) {
  const [mode, setMode] = useState(props.defMode);
  const [checkWork, setCheckWork] = useState(true);
  const [remember, setRemember] = useState(false);
  return (
    <div className="tv2p pg-07">
      <div className="flow">
        <FlowBar at={3} onBack={props.onBack} />
        <div className="fbody">
          <h1 className="big" style={{ margin: "4px 0 16px" }}>
            这道题，你想怎么学？
          </h1>
          <div className="md">
            <button
              className={`opt${mode === "teach" ? " on" : ""}`}
              onClick={() => setMode("teach")}
            >
              <span className="rd" />
              <h3>讲解模式</h3>
              <p>老师讲给你听。讲到关键的地方会停下来问你，答对了再往下讲。</p>
              <div className="pv">
                ① 先求斜边 AB
                <br />
                AB = √(6² + 8²) = 10
                <div className="q">
                  <b>老师问你</b>
                  <span>两条直角边知道了，斜边用什么求？</span>
                </div>
              </div>
              <p className="fit">适合：完全没思路，想先听懂</p>
            </button>
            <button
              className={`opt${mode === "qa" ? " on" : ""}`}
              onClick={() => setMode("qa")}
            >
              <span className="rd" />
              <h3>问答模式</h3>
              <p>你来说思路、你来写，老师一步步问你、帮你看，不直接给答案。</p>
              <div className="pv">
                <div className="q">
                  <b>老师问你</b>
                  <span>要求 CD，你觉得先得知道哪条边？</span>
                </div>
                <span className="k">AB = √(36 + 64) = 10</span>
                <span className="ok">✓</span>
              </div>
              <p className="fit">适合：有点思路，想自己做出来</p>
            </button>
          </div>
          <section className="panel more">
            {props.hasWork && (
              <div className="set" onClick={() => setCheckWork(!checkWork)}>
                <div className="tx">
                  先看看我写的作答
                  <small>老师会先说哪几行对，错的那一步讲到时一起看</small>
                </div>
                <span className={`tg${checkWork ? " on" : ""}`} />
              </div>
            )}
            <div className="set" onClick={() => setRemember(!remember)}>
              <div className="tx">
                下次默认用这个模式<small>讲的时候也能随时切换</small>
              </div>
              <span className={`tg${remember ? " on" : ""}`} />
            </div>
          </section>
        </div>
        <div className="ffoot">
          <div className="in">
            <button
              className="btn main"
              onClick={() =>
                props.onStart({
                  mode,
                  checkWork: props.hasWork && checkWork,
                  remember,
                })
              }
            >
              开始讲
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
