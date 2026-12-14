/**
 * 老师的声音：浏览器自带的中文语音（产品需求 D1–D4）。
 *
 * - 没有中文语音、或者静音时，按阅读速度等同样长的时间，板书照样推进（D1）。
 * - 打断时直接 cancel，继续时整句重说（各浏览器的 pause/resume 不可靠，安卓上经常没反应）。
 * - iOS 要在一次点击里先说一句（哪怕是空的）才能出声：开讲按钮里调 unlock()。
 * - Chrome 偶尔不发 end 事件：按字数估一个上限，到时间就当说完了。
 */

import { TESTING, TIME_SCALE } from "./testKnob";

export type SpeakResult = "done" | "cancelled";

/** 板书里的符号读出来 */
export const speakable = (s: string) =>
  s
    .replace(/\\ce\{([^}]*)\}/g, "$1")
    .replace(/\\frac\{([^}]*)\}\{([^}]*)\}/g, "$2分之$1")
    .replace(/\\dfrac\{([^}]*)\}\{([^}]*)\}/g, "$2分之$1")
    .replace(/\\sqrt\{([^}]*)\}/g, "根号$1")
    .replace(/\\(?:text|mathrm)\{([^}]*)\}/g, "$1")
    .replace(/\\times/g, "乘")
    .replace(/\\div/g, "除以")
    .replace(/\\angle\s*/g, "角")
    .replace(/\\triangle\s*/g, "三角形")
    .replace(/\\perp/g, "垂直于")
    .replace(/\^\s*\{?\\circ\}?/g, "度")
    .replace(/\\Omega/g, "欧")
    .replace(/\\[a-zA-Z]+/g, "")
    .replace(/[{}$\\]/g, "")
    .replace(/∠/g, "角")
    .replace(/△/g, "三角形")
    .replace(/⊥/g, "垂直于")
    .replace(/(\d)\s*°/g, "$1度")
    .replace(/×/g, "乘")
    .replace(/÷/g, "除以")
    .replace(/²/g, "的平方")
    .replace(/³/g, "的立方")
    .replace(/√/g, "根号")
    .replace(/Ω/g, "欧")
    .replace(/℃/g, "摄氏度")
    .replace(/≈/g, "约等于")
    .replace(/≤/g, "小于等于")
    .replace(/≥/g, "大于等于")
    .replace(/≠/g, "不等于")
    .replace(/(^|[^\d)A-Za-z])-(\d)/g, "$1负$2")
    .replace(/\s+/g, " ")
    .trim();

/** 没有声音时一句话等多久：中文约每秒 4.5 个字，按语速缩放 */
export const readMs = (s: string, rate: number) =>
  Math.max(900, (([...speakable(s)].length / 4.5) * 1000) / rate);

export class Speaker {
  rate = 1;
  muted = false;
  private voice: SpeechSynthesisVoice | null = null;
  private current: { cancel: () => void } | null = null;
  readonly supported =
    typeof window !== "undefined" && "speechSynthesis" in window;

  constructor() {
    if (!this.supported) {
      return;
    }
    const pick = () => {
      const vs = window.speechSynthesis.getVoices();
      const zh = vs.filter(
        (v) =>
          /^zh(-|_)?(CN|Hans)?/i.test(v.lang) && !/HK|TW|yue/i.test(v.lang),
      );
      this.voice =
        zh.find((v) =>
          /Xiaoxiao|Tingting|Yunxi|普通话|Mandarin/i.test(v.name),
        ) ??
        zh.find((v) => v.localService) ??
        zh[0] ??
        null;
    };
    pick();
    window.speechSynthesis.addEventListener?.("voiceschanged", pick);
  }

  /** 有没有能用的中文声音 */
  get hasVoice() {
    return this.supported && !!this.voice;
  }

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

  /** 说一句；cancel() 时以 cancelled 结束 */
  speak(text: string): Promise<SpeakResult> {
    this.cancel();
    const plain = speakable(text);
    const est = readMs(text, this.rate);
    if (!plain || this.muted || !this.hasVoice || TESTING) {
      return this.silent(est / TIME_SCALE);
    }
    return new Promise<SpeakResult>((resolve) => {
      let settled = false;
      const finish = (r: SpeakResult) => {
        if (settled) {
          return;
        }
        settled = true;
        window.clearTimeout(guard);
        this.current = null;
        resolve(r);
      };
      const u = new SpeechSynthesisUtterance(plain);
      u.lang = "zh-CN";
      u.voice = this.voice;
      u.rate = this.rate;
      u.onend = () => finish("done");
      u.onerror = (e) =>
        finish(
          e.error === "interrupted" || e.error === "canceled"
            ? "cancelled"
            : "done",
        );
      const guard = window.setTimeout(() => finish("done"), est * 2.5 + 3000);
      this.current = {
        cancel: () => {
          window.speechSynthesis.cancel();
          finish("cancelled");
        },
      };
      window.speechSynthesis.speak(u);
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
    if (this.supported) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // 忽略
      }
    }
  }
}
