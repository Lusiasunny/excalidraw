/**
 * 讲题 v2 老师的声音：三层，不用服务端合成、不用收费 TTS（v2 文档 9.7、12-17 已定）。
 *
 *   1 浏览器自带的中文语音：只挑本机的（localService），在线语音（Chrome 的 Google 普通话）连不上 Google 时一声不出；
 *     说之前先确认真的开始了（onstart 1.5 秒内到），没开始就算这一层坏了，换下一层；
 *   2 本地模型（matcha 中英 + vocos，sherpa-onnx 的 WebAssembly，从我们自己的域名下载，第一次约 80 MB）：
 *     第 1 层不行时在后台加载，加载好了就用；
 *   3 都不行：只出字幕，并且明确告诉学生一次「这台设备放不出声音，老师的话都在字幕里」——不能悄悄没声。
 *
 * 踩过的坑（12-17 复现）：cancel() 之后马上 speak() 会被吞掉，要隔 50 毫秒；
 * 原来的兜底定时器把「根本没开始」当成「说完了」，所以没声也不报。
 */
import { speakable } from "./tts";
import { TESTING, TIME_SCALE } from "./testKnob";

import type { SpeakResult, Voice } from "./player2";

export type VoiceLayer = "local" | "wasm" | "silent";

/** 没有声音时一句话等多久：中文约每秒 4.5 个字，按语速缩放 */
export const readMs = (s: string, rate: number) =>
  Math.max(900, (([...speakable(s)].length / 4.5) * 1000) / rate);

/** 第 2 层：本地模型。实现在 wasmVoice.ts（按需加载） */
export interface WasmVoice {
  ready(): Promise<boolean>;
  speak(text: string, rate: number): { done: Promise<void>; stop: () => void };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const pickVoice = (vs: SpeechSynthesisVoice[]) => {
  const zh = vs.filter(
    (v) => /^zh(-|_)?(CN|Hans)?/i.test(v.lang) && !/HK|TW|yue/i.test(v.lang),
  );
  const local = zh.filter((v) => v.localService);
  return (
    local.find((v) => /Tingting|Xiaoxiao|Yunxi|Lili|婷婷/i.test(v.name)) ??
    local[0] ??
    null
  );
};

export class Speaker implements Voice {
  rate = 1;
  muted = false;
  layer: VoiceLayer = "local";
  /** 第 3 层：已经告诉过学生没有声音了 */
  private told = false;
  private voice: SpeechSynthesisVoice | null = null;
  private current: { cancel: () => void } | null = null;
  private localBroken = false;
  private wasm: WasmVoice | null = null;
  private wasmLoading: Promise<boolean> | null = null;
  private lastCancel = 0;
  readonly supported =
    typeof window !== "undefined" && "speechSynthesis" in window;

  constructor(
    private opts: {
      /** 换层、没有声音时告诉界面（界面出一句提示） */
      onLayer?: (layer: VoiceLayer, notice: string | null) => void;
      /** 第 2 层的加载器（按需 import） */
      loadWasm?: () => Promise<WasmVoice>;
    } = {},
  ) {
    if (!this.supported) {
      this.localBroken = true;
      return;
    }
    const pick = () => {
      this.voice = pickVoice(window.speechSynthesis.getVoices());
    };
    pick();
    window.speechSynthesis.addEventListener?.("voiceschanged", pick);
  }

  /** iOS / 微信要在一次点击里先说一句才能出声：开讲按钮里调 */
  unlock() {
    if (!this.supported) {
      return;
    }
    try {
      const u = new SpeechSynthesisUtterance(" ");
      u.volume = 0;
      window.speechSynthesis.speak(u);
    } catch {
      // 不支持就算了
    }
  }

  private setLayer(l: VoiceLayer) {
    if (this.layer === l) {
      return;
    }
    this.layer = l;
    let notice: string | null = null;
    if (l === "silent" && !this.told) {
      this.told = true;
      notice = "这台设备放不出老师的声音，老师的话都在字幕里。";
    }
    this.opts.onLayer?.(l, notice);
  }

  /** 第 1 层坏了：试第 2 层（后台加载），加载失败就只出字幕 */
  private fallBack() {
    this.localBroken = true;
    if (this.wasm) {
      this.setLayer("wasm");
      return;
    }
    if (!this.opts.loadWasm) {
      this.setLayer("silent");
      return;
    }
    this.setLayer("silent");
    if (!this.wasmLoading) {
      this.wasmLoading = this.opts
        .loadWasm()
        .then(async (w) => {
          const ok = await w.ready();
          if (ok) {
            this.wasm = w;
            this.layer = "wasm";
            this.opts.onLayer?.("wasm", null);
          }
          return ok;
        })
        .catch(() => false);
    }
  }

  async speak(text: string): Promise<SpeakResult> {
    this.cancel();
    const plain = speakable(text);
    const est = readMs(text, this.rate);
    if (!plain || this.muted || TESTING) {
      return this.silent(est / TIME_SCALE);
    }
    // cancel() 之后马上说会被吞掉
    const gap = 60 - (performance.now() - this.lastCancel);
    if (gap > 0) {
      await sleep(gap);
    }
    if (!this.localBroken && !this.voice && this.supported) {
      // 声音列表有时晚到
      await sleep(300);
      this.voice = pickVoice(window.speechSynthesis.getVoices());
    }
    if (!this.localBroken && this.voice) {
      const r = await this.speakLocal(plain, est);
      if (r !== "broken") {
        return r;
      }
      this.fallBack();
    } else if (!this.localBroken) {
      this.fallBack();
    }
    if (this.wasm) {
      return this.speakWasm(plain, est);
    }
    return this.silent(est);
  }

  private speakLocal(
    plain: string,
    est: number,
  ): Promise<SpeakResult | "broken"> {
    return new Promise((resolve) => {
      let settled = false;
      let started = false;
      const finish = (r: SpeakResult | "broken") => {
        if (settled) {
          return;
        }
        settled = true;
        window.clearTimeout(startGuard);
        window.clearTimeout(endGuard);
        this.current = null;
        resolve(r);
      };
      const u = new SpeechSynthesisUtterance(plain);
      u.lang = "zh-CN";
      u.voice = this.voice;
      u.rate = this.rate;
      u.onstart = () => {
        started = true;
        this.setLayer("local");
      };
      u.onend = () => finish(started ? "done" : "broken");
      u.onerror = (e) =>
        finish(
          e.error === "interrupted" || e.error === "canceled"
            ? "cancelled"
            : started
            ? "done"
            : "broken",
        );
      // 1.5 秒还没开始：这一层坏了（不是「说完了」）
      const startGuard = window.setTimeout(() => {
        if (!started) {
          try {
            window.speechSynthesis.cancel();
          } catch {
            // 忽略
          }
          finish("broken");
        }
      }, 1500);
      // Chrome 偶尔不发 end：按字数估一个上限
      const endGuard = window.setTimeout(
        () => finish("done"),
        est * 2.5 + 3000,
      );
      this.current = {
        cancel: () => {
          window.speechSynthesis.cancel();
          finish("cancelled");
        },
      };
      window.speechSynthesis.speak(u);
    });
  }

  private speakWasm(plain: string, est: number): Promise<SpeakResult> {
    return new Promise((resolve) => {
      const h = this.wasm!.speak(plain, this.rate);
      let settled = false;
      const finish = (r: SpeakResult) => {
        if (!settled) {
          settled = true;
          this.current = null;
          resolve(r);
        }
      };
      h.done.then(
        () => finish("done"),
        () => {
          // 合成出错：这一句按字幕时间等
          window.setTimeout(() => finish("done"), est);
        },
      );
      this.current = {
        cancel: () => {
          h.stop();
          finish("cancelled");
        },
      };
    });
  }

  private silent(ms: number) {
    return new Promise<SpeakResult>((resolve) => {
      const t = window.setTimeout(() => {
        this.current = null;
        resolve("done");
      }, ms);
      this.current = {
        cancel: () => {
          window.clearTimeout(t);
          this.current = null;
          resolve("cancelled");
        },
      };
    });
  }

  cancel() {
    const c = this.current;
    this.current = null;
    c?.cancel();
    if (this.supported && this.layer === "local") {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // 忽略
      }
    }
    this.lastCancel = performance.now();
  }
}
