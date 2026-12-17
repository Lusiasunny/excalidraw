/**
 * 听音页（设置 → 老师的声音）：三层声音各试一遍，看这台设备到底用哪一层、出没出声（v2 文档 9.8）。
 * 手机上测声音、真机录音时打开这一页；结果写在 data-* 上，自动测试读 DOM。
 */
import { useEffect, useRef, useState } from "react";

import { PI } from "../pageIcons";
import { pickVoice, unlockAudio } from "../speaker";

import { html } from "./flow";
import { Shell } from "./home";

import type { TPrefs } from "../local";
import type { Tab } from "./home";
import type { SherpaVoice, WasmVoiceStats } from "../wasmVoice";

const SAMPLE = "在直角三角形 ABC 中，AC 等于 6，BC 等于 8，所以 AB 等于 10。";

type L1 =
  | { s: "idle" }
  | { s: "none"; why: string }
  | { s: "trying" }
  | { s: "ok"; startMs: number; dur: number }
  | { s: "bad"; why: string };

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(0)} MB`;

export function VoicePage(props: {
  prefs: TPrefs;
  nav: (t: Tab) => void;
  onShoot: () => void;
  onBack: () => void;
}) {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [l1, setL1] = useState<L1>({ s: "idle" });
  const [l2, setL2] = useState<WasmVoiceStats | null>(null);
  const [l2Msg, setL2Msg] = useState("");
  const wasm = useRef<SherpaVoice | null>(null);
  const supported =
    typeof window !== "undefined" && "speechSynthesis" in window;

  useEffect(() => {
    if (!supported) {
      return;
    }
    const pick = () => setVoices(window.speechSynthesis.getVoices());
    pick();
    window.speechSynthesis.addEventListener?.("voiceschanged", pick);
    return () =>
      window.speechSynthesis.removeEventListener?.("voiceschanged", pick);
  }, [supported]);

  const zh = voices.filter(
    (v) => /^zh(-|_)?(CN|Hans)?/i.test(v.lang) && !/HK|TW|yue/i.test(v.lang),
  );
  const local = pickVoice(voices);

  const tryLocal = () => {
    if (!supported) {
      setL1({ s: "none", why: "这个浏览器没有朗读功能" });
      return;
    }
    if (!local) {
      setL1({
        s: "none",
        why: zh.length
          ? `只有在线的中文声音（${zh.length} 个），连不上就没声，不用`
          : "没有中文声音",
      });
      return;
    }
    setL1({ s: "trying" });
    window.speechSynthesis.cancel();
    const t0 = performance.now();
    let started = 0;
    window.setTimeout(() => {
      const u = new SpeechSynthesisUtterance(SAMPLE);
      u.lang = "zh-CN";
      u.voice = local;
      u.onstart = () => {
        started = performance.now();
      };
      u.onend = () => {
        if (!started) {
          setL1({ s: "bad", why: "没有开始就结束了" });
          return;
        }
        setL1({
          s: "ok",
          startMs: Math.round(started - t0),
          dur: +((performance.now() - started) / 1000).toFixed(1),
        });
      };
      u.onerror = (e) => setL1({ s: "bad", why: `出错：${e.error}` });
      window.speechSynthesis.speak(u);
      window.setTimeout(() => {
        if (!started) {
          window.speechSynthesis.cancel();
          setL1({ s: "bad", why: "1.5 秒还没开始说" });
        }
      }, 1500);
    }, 60);
  };

  const tryWasm = async () => {
    unlockAudio();
    if (!wasm.current) {
      const m = await import("../wasmVoice");
      const v = await m.createWasmVoice({
        onProgress: () => setL2({ ...v.stats }),
      });
      wasm.current = v;
    }
    const v = wasm.current;
    setL2({ ...v.stats, state: "loading" });
    setL2Msg("");
    const ok = await v.ready();
    setL2({ ...v.stats });
    if (!ok) {
      setL2Msg(v.stats.error ?? "没准备好");
      return;
    }
    try {
      const h = v.speak(SAMPLE, props.prefs.rate || 1);
      await h.done;
      setL2({ ...v.stats });
      setL2Msg("放完了");
    } catch (e) {
      setL2({ ...v.stats });
      setL2Msg(e instanceof Error ? e.message : String(e));
    }
  };

  const l2State = l2?.state ?? "idle";
  const last = l2?.last;
  const using =
    l1.s === "ok"
      ? "第 1 层：浏览器自带的声音"
      : l2State === "ready" && last?.ok && l2Msg === "放完了"
      ? "第 2 层：本地模型"
      : l1.s === "idle" && l2State === "idle"
      ? "还没试"
      : l2State === "failed" || l1.s === "bad" || l1.s === "none"
      ? l2State === "failed"
        ? "第 3 层：只有字幕"
        : "第 1 层不行，试一下第 2 层"
      : "正在试";

  return (
    <Shell
      tab="set"
      page="pg-20 pg-voice"
      prefs={props.prefs}
      nav={props.nav}
      onShoot={props.onShoot}
    >
      <div className="hdr">
        <a
          className="rb"
          href="/teacher?tab=set"
          aria-label="返回"
          onClick={(e) => {
            e.preventDefault();
            props.onBack();
          }}
          dangerouslySetInnerHTML={html(PI.back)}
        />
        <h1>老师的声音</h1>
      </div>
      <div className="setg">
        <div className="stack">
          <section className="panel">
            <div className="ph">这台设备</div>
            <p className="note vl-using" data-using={using}>
              {using}
              <br />
              <small>
                讲题时先用第 1 层；第 1 层出不了声，自动下载第 2
                层，下载时先看字幕；都不行就只有字幕，并且会告诉你。
              </small>
            </p>
          </section>

          <section className="panel vl-l1" data-state={l1.s}>
            <div className="ph">第 1 层 · 浏览器自带</div>
            <div className="set">
              <div className="tx">
                {local ? local.name : "没有本机中文声音"}
                <small>
                  中文声音 {zh.length} 个，本机的{" "}
                  {zh.filter((v) => v.localService).length} 个（只用本机的）
                </small>
              </div>
              <button className="btn sec sm" onClick={tryLocal}>
                试听
              </button>
            </div>
            <p className="note vl-l1-res">
              {l1.s === "idle" && "点「试听」，听到老师读一句题就是好的。"}
              {l1.s === "trying" && "正在说……"}
              {l1.s === "ok" &&
                `出声了：${l1.startMs} 毫秒开始，说了 ${l1.dur} 秒。`}
              {(l1.s === "bad" || l1.s === "none") && `不能用：${l1.why}`}
            </p>
          </section>

          <section className="panel vl-l2" data-state={l2State}>
            <div className="ph">第 2 层 · 本地模型（matcha 中英）</div>
            <div className="set">
              <div className="tx">
                在这台设备上合成，不用网上的声音
                <small>第一次要下载约 125 MB，存在浏览器里，下次不用再下</small>
              </div>
              <button
                className="btn sec sm"
                disabled={l2State === "loading"}
                onClick={() => void tryWasm()}
              >
                {l2State === "ready" ? "再听一遍" : "下载并试听"}
              </button>
            </div>
            {l2State === "loading" && l2 && (
              <div className="vl-bar">
                <i
                  style={{
                    width: `${
                      l2.total ? Math.round((l2.loaded / l2.total) * 100) : 2
                    }%`,
                  }}
                />
                <span>
                  {l2.total
                    ? `下载中 ${mb(l2.loaded)} / ${mb(l2.total)}`
                    : "准备中……"}
                </span>
              </div>
            )}
            <p
              className="note vl-l2-res"
              data-ok={last ? String(last.ok) : ""}
              data-dur={last?.dur ?? ""}
              data-db={last?.rmsDb ?? ""}
              data-rtf={last?.rtf ?? ""}
              data-audio={l2?.audio ?? ""}
              data-msg={l2Msg}
            >
              {l2State === "idle" && "第 1 层能出声就不用它。"}
              {l2State === "failed" && `不能用：${l2?.error ?? ""}`}
              {last &&
                `合成 ${last.dur} 秒的声音用了 ${(last.ms / 1000).toFixed(
                  1,
                )} 秒（${last.rtf} 倍），音量 ${last.rmsDb} dB，${
                  last.ok ? "不是静音、时长对" : "不对"
                }。`}
              {l2?.loadMs
                ? ` 下载和启动用了 ${(l2.loadMs / 1000).toFixed(0)} 秒。`
                : ""}
              {l2Msg && ` ${l2Msg}`}
            </p>
          </section>

          <section className="panel">
            <div className="ph">第 3 层 · 只有字幕</div>
            <p className="note">
              两层都不行时，老师的话照常出在字幕里，板书照常写；开讲时会说一次「这台设备放不出老师的声音」。
            </p>
          </section>
        </div>
      </div>
    </Shell>
  );
}
