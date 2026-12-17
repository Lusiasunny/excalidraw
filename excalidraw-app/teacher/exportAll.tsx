/**
 * 设置 →「导出我所有的题」（v2 文档 I2、9 节：浏览器里一道题一道题重建板子、出 PNG、打包 zip）。
 * 每道题在屏幕外开一块回看的板（和「存成图片」同一条路：回看画完就出图），一道一道来，不同时开几块板占内存。
 * 不记事件（不算「回看」）、不改本机的讲到哪一步。
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "./api";
import Lesson from "./Lesson";
import { listTitle } from "./pages/home";
import { makeZip, safeNames } from "./zip";

import type { AskRecord, EventLog } from "./api";
import type { TPrefs } from "./local";
import type { LessonDoc, LessonSummary } from "../../board-core/lesson/doc";

/** 导出时开的板不记事件 */
const quietLog = {
  add() {},
  flush: async () => {},
  beacon() {},
} as unknown as EventLog;

/** 一道题 40 秒还没出图就跳过（打不开、字体下不来） */
const PER_LESSON_MS = 40_000;

export function ExportAll(props: {
  lessons: LessonSummary[];
  prefs: TPrefs;
  onDone: (msg: string) => void;
}) {
  const { lessons, prefs, onDone } = props;
  const [i, setI] = useState(0);
  const [cur, setCur] = useState<{
    doc: LessonDoc;
    font: string | null;
    past: AskRecord[];
  } | null>(null);
  const files = useRef<{ name: string; data: Uint8Array }[]>([]);
  const asks = useRef<AskRecord[] | null>(null);
  const skipped = useRef(0);
  const stopped = useRef(false);
  const total = lessons.length;

  const next = useCallback(() => {
    setCur(null);
    setI((k) => k + 1);
  }, []);

  // 都做完了：打包下载
  useEffect(() => {
    if (i < total || stopped.current) {
      return;
    }
    stopped.current = true;
    if (!files.current.length) {
      onDone("一道题也没导出来，过一会儿再试");
      return;
    }
    const names = safeNames(files.current.map((f) => f.name));
    const blob = makeZip(
      files.current.map((f, k) => ({ name: names[k], data: f.data })),
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `讲题-全部-${new Date().toISOString().slice(0, 10)}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    onDone(
      `导出了 ${files.current.length} 道题${
        skipped.current ? `，${skipped.current} 道没导出来` : ""
      }`,
    );
  }, [i, total, onDone]);

  // 取下一道题
  useEffect(() => {
    if (i >= total) {
      return;
    }
    let off = false;
    const id = lessons[i].id;
    (async () => {
      try {
        if (!asks.current) {
          asks.current = (
            await api.asks().catch(() => ({ asks: [] as AskRecord[] }))
          ).asks;
        }
        const r = await api.get(id);
        if (!off) {
          setCur({
            doc: r.lesson,
            font: r.font ?? null,
            past: asks.current.filter((a) => a.lesson === id),
          });
        }
      } catch {
        if (!off) {
          skipped.current++;
          next();
        }
      }
    })();
    return () => {
      off = true;
    };
  }, [i, total, lessons, next]);

  // 一道题太久没出图：跳过
  useEffect(() => {
    if (!cur) {
      return;
    }
    const t = window.setTimeout(() => {
      skipped.current++;
      next();
    }, PER_LESSON_MS);
    return () => window.clearTimeout(t);
  }, [cur, next]);

  const onImage = useCallback(
    async (blob: Blob) => {
      const s = lessons[i];
      const data = new Uint8Array(await blob.arrayBuffer());
      files.current.push({
        name: `${String(i + 1).padStart(2, "0")} ${listTitle(s.title)
          .slice(0, 30)
          .trim()}.png`,
        data,
      });
      next();
    },
    [i, lessons, next],
  );

  return (
    <>
      <div className="export-mask" role="status">
        <div className="export-box">
          <b>正在导出</b>
          <span>
            第 {Math.min(i + 1, total)} / {total} 道
          </span>
          <div className="vl-bar">
            <i
              style={{
                width: `${Math.round((i / Math.max(1, total)) * 100)}%`,
              }}
            />
          </div>
          <small>一道一道重建板书、出图片，别关这个页面</small>
        </div>
      </div>
      {cur && (
        <div className="export-stage" aria-hidden>
          <Lesson
            key={cur.doc.id}
            problem={cur.doc.problem}
            photo={null}
            log={quietLog}
            mode="teach"
            stopAsk={prefs.stopAsk}
            checkWork={false}
            rate={prefs.rate}
            muted
            hidden={prefs.hidden}
            deskMode={prefs.deskMode}
            saved={{ doc: cur.doc, font: cur.font }}
            start={{ from: Infinity, review: true }}
            past={cur.past}
            autoSave
            onBoardImage={(b) => void onImage(b)}
            onBack={() => {}}
          />
        </div>
      )}
    </>
  );
}
