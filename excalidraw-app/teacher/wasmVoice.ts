/**
 * 老师声音的第 2 层：本地模型（sherpa-onnx WebAssembly，matcha 中英 + vocos 16k），在学生的设备上合成（v2 文档 9.8）。
 *
 * - 文件不进 Git：scripts/fetch-tts.mjs 构建时下载、校验 sha256，放在 /tts/v1/，从我们自己的域名下（国内连不上 Hugging Face）。
 * - 合成在 public/tts/worker.js 里做，不卡板书；模型文件存进 Cache Storage，第二次不用再下。
 * - 一次只让 worker 合成一句：正在说的那句插到最前面，「下一句」（prepare）排在后面——边说这一句边合成下一句。
 * - 用 Web Audio 播放：AudioContext 在点「开始讲」那一下建好、解锁（speaker.ts 的 unlockAudio）。
 * - 每句都查：合成出来不是静音、时长和字数对得上、播放器是 running；不对就报错，由 Speaker 换到只有字幕。
 */
import { audioContext } from "./speaker";

import type { WasmVoice } from "./speaker";

/** 这几个模型的词典里没有拉丁字母（会直接丢掉）：换成中文近音字再合成（12-17 测过：字错率 0.149 → 0.072） */
const LETTER: Record<string, string> = {
  a: "诶",
  b: "比",
  c: "西",
  d: "迪",
  e: "伊",
  f: "艾弗",
  g: "吉",
  h: "艾尺",
  i: "艾",
  j: "杰",
  k: "开",
  l: "艾勒",
  m: "艾姆",
  n: "恩",
  o: "欧",
  p: "批",
  q: "扣",
  r: "阿",
  s: "艾斯",
  t: "踢",
  u: "优",
  v: "维",
  w: "达不溜",
  x: "艾克斯",
  y: "歪",
  z: "贼德",
};

/** 送给模型的字：speakable 之后再把符号、字母换成读音（模型不认识的符号会被丢掉） */
export const forModel = (plain: string) =>
  plain
    .replace(/(\d+(?:\.\d+)?)\s*%/g, "百分之$1")
    .replace(/(\d)\s*-\s*(?=\d)/g, "$1减")
    .replace(/=/g, "等于")
    .replace(/\+/g, "加")
    .replace(/</g, "小于")
    .replace(/>/g, "大于")
    .replace(/[()（）[\]【】"“”'‘’]/g, " ")
    .replace(/[A-Za-z]/g, (c) => `${LETTER[c.toLowerCase()]} `)
    .replace(/ +/g, " ")
    .replace(/ ([，。？！、；：,.?!;:])/g, "$1")
    .trim();

export interface AudioCheck {
  ok: boolean;
  /** 秒 */
  dur: number;
  rmsDb: number;
  peak: number;
  /** 按字数估的时长（秒，1 倍速） */
  expect: number;
}

/** 合成出来的声音能不能用：不是静音、时长和字数对得上（中文约每秒 4.5 个字） */
export const checkAudio = (
  samples: Float32Array,
  sampleRate: number,
  text: string,
  rate = 1,
): AudioCheck => {
  const dur = samples.length / sampleRate;
  let sum = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    sum += x * x;
    const a = x < 0 ? -x : x;
    if (a > peak) {
      peak = a;
    }
  }
  const rms = Math.sqrt(sum / Math.max(1, samples.length));
  const rmsDb = 20 * Math.log10(rms + 1e-9);
  const chars = [...text.replace(/[\s，。？！、；：,.?!;:]/g, "")].length;
  const expect = chars / 4.5;
  const ok =
    rmsDb > -45 &&
    peak > 0.02 &&
    dur >= Math.max(0.2, (expect * 0.3) / rate) &&
    dur <= (expect * 3 + 1.5) / rate;
  return {
    ok,
    dur: +dur.toFixed(2),
    rmsDb: +rmsDb.toFixed(1),
    peak: +peak.toFixed(2),
    expect: +expect.toFixed(2),
  };
};

interface Clip {
  samples: Float32Array;
  sampleRate: number;
  /** 合成用时（毫秒） */
  ms: number;
  check: AudioCheck;
}

interface Job {
  id: number;
  text: string;
  rate: number;
  /** 正在等着说的那句（不是「下一句」） */
  urgent: boolean;
  res: (c: Clip) => void;
  rej: (e: Error) => void;
}

export interface WasmVoiceStats {
  state: "idle" | "loading" | "ready" | "failed";
  loaded: number;
  total: number;
  loadMs: number | null;
  error: string | null;
  last: (AudioCheck & { ms: number; rtf: number; text: string }) | null;
  audio: AudioContextState | "none";
}

export interface WasmVoiceOpts {
  base?: string;
  onProgress?: (loaded: number, total: number) => void;
  /** 调试：引擎的输出 */
  onLog?: (text: string) => void;
}

const SELF_TEST = "好，我们开始。";

class SherpaVoice implements WasmVoice {
  stats: WasmVoiceStats = {
    state: "idle",
    loaded: 0,
    total: 0,
    loadMs: null,
    error: null,
    last: null,
    audio: "none",
  };
  private worker: Worker | null = null;
  private starting: Promise<boolean> | null = null;
  private queue: Job[] = [];
  private busy: Job | null = null;
  private seq = 0;
  /** 合成好的、正在合成的：key = 语速|字 */
  private clips = new Map<string, Promise<Clip>>();

  constructor(private o: WasmVoiceOpts = {}) {}

  /** 下载、启动、合成一句自检（不是静音、时长对） */
  ready(): Promise<boolean> {
    if (!this.starting) {
      this.starting = this.start().catch((e) => {
        this.stats.state = "failed";
        this.stats.error = e instanceof Error ? e.message : String(e);
        this.worker?.terminate();
        this.worker = null;
        return false;
      });
    }
    return this.starting;
  }

  private async start() {
    if (typeof Worker === "undefined" || typeof WebAssembly === "undefined") {
      throw new Error("这个浏览器不支持 WebAssembly / Worker");
    }
    this.stats.state = "loading";
    const base = this.o.base ?? "/tts/v1/";
    const w = new Worker("/tts/worker.js");
    this.worker = w;
    await new Promise<void>((resolve, reject) => {
      let stall = 0;
      const arm = () => {
        window.clearTimeout(stall);
        // 60 秒一点进展都没有：算失败（慢网也会一直有进度）
        stall = window.setTimeout(
          () => reject(new Error("下载语音模型 60 秒没有进展")),
          60_000,
        );
      };
      arm();
      w.onmessage = (e: MessageEvent) => {
        const m = e.data;
        if (m.type === "progress") {
          arm();
          this.stats.loaded = m.loaded;
          this.stats.total = m.total;
          this.o.onProgress?.(m.loaded, m.total);
        } else if (m.type === "ready") {
          window.clearTimeout(stall);
          this.stats.loadMs = m.loadMs;
          resolve();
        } else if (m.type === "log") {
          this.o.onLog?.(m.text);
        } else if (m.type === "fail") {
          window.clearTimeout(stall);
          reject(new Error(m.message));
        }
      };
      w.onerror = (e) => {
        window.clearTimeout(stall);
        reject(new Error(e.message || "语音 worker 出错"));
      };
      w.postMessage({ type: "init", base, debug: !!this.o.onLog });
    });
    w.onmessage = (e: MessageEvent) => this.onResult(e.data);
    w.onerror = (e) => this.failAll(new Error(e.message || "语音 worker 出错"));
    const c = await this.clip(SELF_TEST, 1, true);
    if (!c.check.ok) {
      throw new Error(
        `自检的声音不对（${c.check.dur} 秒，${c.check.rmsDb} dB）`,
      );
    }
    this.stats.state = "ready";
    return true;
  }

  private onResult(m: {
    type: string;
    id: number;
    samples?: Float32Array;
    sampleRate?: number;
    ms?: number;
    message?: string;
  }) {
    const job = this.busy;
    if (!job || job.id !== m.id) {
      return;
    }
    this.busy = null;
    if (m.type === "audio" && m.samples && m.sampleRate) {
      const check = checkAudio(m.samples, m.sampleRate, job.text, job.rate);
      const ms = m.ms ?? 0;
      this.stats.last = {
        ...check,
        ms,
        rtf: +(ms / 1000 / Math.max(0.01, check.dur)).toFixed(2),
        text: job.text.slice(0, 40),
      };
      job.res({ samples: m.samples, sampleRate: m.sampleRate, ms, check });
    } else {
      job.rej(new Error(m.message || "合成失败"));
    }
    this.pump();
  }

  private failAll(e: Error) {
    const all = [...(this.busy ? [this.busy] : []), ...this.queue];
    this.busy = null;
    this.queue = [];
    all.forEach((j) => j.rej(e));
  }

  private pump() {
    if (this.busy || !this.worker || !this.queue.length) {
      return;
    }
    const job = this.queue.shift()!;
    this.busy = job;
    this.worker.postMessage({
      type: "gen",
      id: job.id,
      text: job.text,
      speed: job.rate,
    });
  }

  /** 合成一句（有了就直接用）；urgent：正在等着说的这句，插到最前面 */
  private clip(plain: string, rate: number, urgent: boolean): Promise<Clip> {
    const text = forModel(plain);
    const key = `${rate}|${text}`;
    const had = this.clips.get(key);
    if (had) {
      if (urgent) {
        // 还在排队的「下一句」：提到最前面
        const i = this.queue.findIndex(
          (j) => j.text === text && j.rate === rate,
        );
        if (i >= 0) {
          const [j] = this.queue.splice(i, 1);
          j.urgent = true;
          this.queue.unshift(j);
        }
      }
      return had;
    }
    const p = new Promise<Clip>((res, rej) => {
      const job: Job = { id: ++this.seq, text, rate, urgent, res, rej };
      if (urgent) {
        this.queue.unshift(job);
      } else {
        this.queue.push(job);
      }
      this.pump();
    });
    this.clips.set(key, p);
    p.catch(() => this.clips.delete(key));
    // 只留最近几句
    if (this.clips.size > 6) {
      const first = this.clips.keys().next().value;
      if (first !== undefined && first !== key) {
        this.clips.delete(first);
      }
    }
    return p;
  }

  /** 边说这一句边合成下一句。晚一点再排：正在等着说的那句（speak 前有一小段间隔）要先进队 */
  prepare(plain: string, rate: number) {
    if (this.stats.state !== "ready" || !plain.trim()) {
      return;
    }
    window.setTimeout(() => this.queueNext(plain, rate), 150);
  }

  private queueNext(plain: string, rate: number) {
    const text = forModel(plain);
    // 只排一句「下一句」：还没开始合成的旧「下一句」不要了
    this.queue = this.queue.filter((j) => {
      if (j.urgent || (j.text === text && j.rate === rate)) {
        return true;
      }
      this.clips.delete(`${j.rate}|${j.text}`);
      j.rej(new Error("不用了"));
      return false;
    });
    void this.clip(plain, rate, false).catch(() => {});
  }

  speak(plain: string, rate: number) {
    let stopped = false;
    let stopNow: () => void = () => {};
    const done = (async () => {
      const c = await this.clip(plain, rate, true);
      if (stopped) {
        return;
      }
      if (!c.check.ok) {
        throw new Error(
          `合成的声音不对（${c.check.dur} 秒，${c.check.rmsDb} dB）`,
        );
      }
      const ctx = audioContext();
      if (!ctx) {
        throw new Error("没有 AudioContext");
      }
      if (ctx.state !== "running") {
        await ctx.resume().catch(() => {});
      }
      this.stats.audio = ctx.state;
      if (ctx.state !== "running") {
        throw new Error(`播放器没有解锁（${ctx.state}）`);
      }
      const buf = ctx.createBuffer(1, c.samples.length, c.sampleRate);
      buf.getChannelData(0).set(c.samples);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      await new Promise<void>((res) => {
        let over = false;
        const end = () => {
          if (!over) {
            over = true;
            window.clearTimeout(guard);
            res();
          }
        };
        src.onended = end;
        // onended 偶尔不来：按时长兜底
        const guard = window.setTimeout(end, buf.duration * 1000 + 1500);
        stopNow = () => {
          try {
            src.stop();
          } catch {
            // 还没开始或已经停了
          }
          end();
        };
        if (stopped) {
          end();
          return;
        }
        src.start();
      });
    })();
    return {
      done,
      stop: () => {
        stopped = true;
        stopNow();
      },
    };
  }

  /** 听音页用：合成一句、返回检查结果（不播放） */
  async test(plain: string, rate = 1) {
    const c = await this.clip(plain, rate, true);
    return {
      ...c.check,
      ms: c.ms,
      rtf: +(c.ms / 1000 / Math.max(0.01, c.check.dur)).toFixed(2),
    };
  }
}

export type { SherpaVoice };

export const createWasmVoice = async (
  o: WasmVoiceOpts = {},
): Promise<SherpaVoice> => new SherpaVoice(o);
