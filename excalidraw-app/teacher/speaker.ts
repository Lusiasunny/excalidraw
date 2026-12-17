/**
 * 讲题 v2 老师的声音：三层，不用服务端合成、不用收费 TTS（v2 文档 9.7、12-17 已定）。
 *
 *   1 浏览器自带的中文语音：只挑本机的（localService），在线语音（Chrome 的 Google 普通话）连不上 Google 时一声不出；
 *     说之前先确认真的开始了（onstart 1.5 秒内到），没开始就算这一层坏了，换下一层；
 *   2 本地模型（matcha 中英 + vocos，sherpa-onnx 的 WebAssembly，从我们自己的域名下载，第一次约 125 MB）：
 *     第 1 层不行时在后台加载，下载时显示进度、先只出字幕，加载好了就用；边说这一句边合成下一句（prepare）；
 *     用 Web Audio 播放，AudioContext 在点「开始讲」那一下建好（unlockAudio）；
 *   3 都不行：只出字幕，并且明确告诉学生一次「这台设备放不出声音，老师的话都在字幕里」——不能悄悄没声。
 *
 * 踩过的坑（12-17 复现）：cancel() 之后马上 speak() 会被吞掉，要隔 50 毫秒；
 * 原来的兜底定时器把「根本没开始」当成「说完了」，所以没声也不报。
 */
import { speakable } from "./tts";
import { TESTING, TEST_VOICE, TIME_SCALE } from "./testKnob";

import type { SpeakResult, Voice } from "./player2";

export type VoiceLayer = "local" | "loading" | "wasm" | "silent";

// ── 播放器（第 2 层用）：要在一次点击里建好、恢复，iOS / 微信才放得出声 ──

let audioCtx: AudioContext | null = null;

export const audioContext = () => audioCtx;

const audioCtor = () =>
  window.AudioContext ??
  (window as unknown as { webkitAudioContext?: typeof AudioContext })
    .webkitAudioContext;

/**
 * 提前建好播放器，不放在点击里：第一次 new AudioContext 要初始化声音设备，本机 Chrome 量到约 550 ms，
 * 放在「开始讲」的点击里整页卡半秒（手机更久，12-18 e2e 量到的开讲长帧就是它）。
 * 提前建的是暂停状态（浏览器不让没点过就出声），点击里 unlockAudio 再 resume，iOS / 微信照样能解锁。
 */
export const prewarmAudio = () => {
  if (audioCtx) {
    return;
  }
  try {
    const AC = audioCtor();
    if (AC) {
      audioCtx = new AC();
    }
  } catch {
    // 没有 Web Audio：第 2 层用不了，落到只有字幕
  }
};

/** 浏览器空闲时再建（别挡住她正在点的东西）；返回取消 */
export const prewarmAudioWhenIdle = () => {
  if (audioCtx) {
    return () => {};
  }
  const w = window as unknown as {
    requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  if (w.requestIdleCallback) {
    const id = w.requestIdleCallback(prewarmAudio, { timeout: 4000 });
    return () => w.cancelIdleCallback?.(id);
  }
  const t = window.setTimeout(prewarmAudio, 1500);
  return () => window.clearTimeout(t);
};

/** 在点击里调（开始讲、接着听、听音页）：先让浏览器朗读空说一句、恢复 AudioContext（没提前建好就现建），放 1 个样本的静音 */
export const unlockAudio = () => {
  try {
    if ("speechSynthesis" in window) {
      const u = new SpeechSynthesisUtterance(" ");
      u.volume = 0;
      window.speechSynthesis.speak(u);
    }
  } catch {
    // 不支持就算了
  }
  try {
    const AC = audioCtor();
    if (!AC) {
      return;
    }
    audioCtx = audioCtx ?? new AC();
    if (audioCtx.state !== "running") {
      void audioCtx.resume().catch(() => {});
    }
    const b = audioCtx.createBuffer(1, 1, 22050);
    const src = audioCtx.createBufferSource();
    src.buffer = b;
    src.connect(audioCtx.destination);
    src.start(0);
  } catch {
    // 没有 Web Audio：第 2 层用不了，落到只有字幕
  }
};

/** 没有声音时一句话等多久：中文约每秒 4.5 个字，按语速缩放 */
export const readMs = (s: string, rate: number) =>
  Math.max(900, (([...speakable(s)].length / 4.5) * 1000) / rate);

/** 第 2 层：本地模型。实现在 wasmVoice.ts（按需加载） */
export interface WasmVoice {
  ready(): Promise<boolean>;
  speak(text: string, rate: number): { done: Promise<void>; stop: () => void };
  /** 边说这一句边合成下一句 */
  prepare?(text: string, rate: number): void;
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
  private localBroken = TEST_VOICE === "wasm";
  /** 每一层说了几句（测试、听音页看） */
  played: Record<"local" | "wasm" | "silent", number> = {
    local: 0,
    wasm: 0,
    silent: 0,
  };
  private wasm: WasmVoice | null = null;
  private wasmLoading: Promise<boolean> | null = null;
  /** 第 2 层连着出错几次（两次就不用了） */
  private wasmFails = 0;
  private lastCancel = 0;
  readonly supported =
    typeof window !== "undefined" && "speechSynthesis" in window;

  constructor(
    private opts: {
      /** 换层、没有声音时告诉界面（界面出一句提示） */
      onLayer?: (layer: VoiceLayer, notice: string | null) => void;
      /** 第 2 层的加载器（按需 import）；onProgress 报下载进度 */
      loadWasm?: (
        onProgress: (loaded: number, total: number) => void,
      ) => Promise<WasmVoice>;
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

  /** iOS / 微信要在一次点击里先出过声才能出声：开讲按钮里调 */
  unlock() {
    unlockAudio();
  }

  private setLayer(l: VoiceLayer, notice: string | null = null) {
    if (this.layer === l && !notice) {
      return;
    }
    this.layer = l;
    if (l === "silent" && !this.told) {
      this.told = true;
      notice = "这台设备放不出老师的声音，老师的话都在字幕里。";
    }
    this.opts.onLayer?.(l, notice);
  }

  /** 第 1 层坏了：试第 2 层（后台下载，先只出字幕、显示进度），不行就只出字幕并明说 */
  private fallBack() {
    this.localBroken = true;
    if (this.wasm) {
      this.setLayer("wasm");
      return;
    }
    const saveData = !!(
      navigator as unknown as { connection?: { saveData?: boolean } }
    ).connection?.saveData;
    if (!this.opts.loadWasm || saveData) {
      this.setLayer("silent");
      return;
    }
    if (this.wasmLoading) {
      return;
    }
    this.setLayer("loading", "老师的声音在下载，先看字幕");
    let shown = -1;
    this.wasmLoading = this.opts
      .loadWasm((loaded, total) => {
        const pct = total ? Math.floor((loaded / total) * 100) : 0;
        // 每 5% 报一次就够了
        if (this.layer === "loading" && pct >= shown + 5) {
          shown = pct;
          this.opts.onLayer?.(
            "loading",
            `老师的声音在下载（${pct}%），先看字幕`,
          );
        }
      })
      .then((w) => w.ready().then((ok) => ({ ok, w })))
      .then(({ ok, w }) => {
        if (ok) {
          this.wasm = w;
          this.wasmFails = 0;
          this.setLayer("wasm", "老师的声音准备好了");
        } else {
          this.setLayer("silent");
        }
        return ok;
      })
      .catch(() => {
        this.setLayer("silent");
        return false;
      });
  }

  /** 边说这一句边合成下一句：只有第 2 层用得上（第 1 层是浏览器自己读） */
  prepare(text: string) {
    if (
      this.layer !== "wasm" ||
      !this.wasm?.prepare ||
      this.muted ||
      (TESTING && !TEST_VOICE)
    ) {
      return;
    }
    const plain = speakable(text);
    if (plain) {
      this.wasm.prepare(plain, this.rate);
    }
  }

  async speak(text: string): Promise<SpeakResult> {
    this.cancel();
    const plain = speakable(text);
    const est = readMs(text, this.rate);
    if (!plain || this.muted || (TESTING && !TEST_VOICE)) {
      return this.silent(est / TIME_SCALE);
    }
    if (this.localBroken && !this.wasm && !this.wasmLoading) {
      // 一开始就知道第 1 层用不了（测试强制第 2 层）
      this.fallBack();
    }
    if (this.localBroken && this.wasm) {
      // 第 2 层不走浏览器朗读，不用等 cancel 的间隔
      return this.speakWasm(plain, est);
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
        this.played.local++;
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
        () => {
          this.wasmFails = 0;
          this.played.wasm++;
          finish("done");
        },
        () => {
          // 合成或播放出错：这一句按字幕时间等；连着两句都不行就不用第 2 层了，明说只有字幕
          this.wasmFails++;
          if (this.wasmFails >= 2) {
            this.wasm = null;
            this.setLayer("silent");
          }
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
    this.played.silent++;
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
