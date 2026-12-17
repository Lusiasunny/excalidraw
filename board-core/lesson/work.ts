/**
 * 学生自己的作答和标准解法对上（v2 文档 5.8、9.5「作答和步骤对上」）。程序做，不用模型：
 * 作答每一行求值，和脚本里每一步的「写」比；算出来的数一样算对；不一样就找算同一个量（如 CD）的那一步，
 * 记成「作答第 3 行 ↔ 第 3 步」。看不出对错的行不打记号。
 */
import { valueOf } from "./judge.js";
import { chainsIn } from "./verify.js";

import type { Script } from "./script.js";

export type WorkMark = "ok" | "bad" | null;

export interface WorkLine {
  /** 第几行（从 0 开始） */
  i: number;
  text: string;
  mark: WorkMark;
  /** 对应标准解法的第几步（从 1 开始）；对不上是 null */
  step: number | null;
  /** 这一行算的是哪个量（「CD」「AB」「S」） */
  qty: string | null;
  /** 错的行：标准解法里这个量的值 */
  expect?: string;
}

/** 等号左边的量名：「CD = 24 ÷ 10 = 2.4」→ CD；「S△ABC=24」→ S */
export const qtyOf = (line: string): string | null => {
  const left = line.split(/=|＝/)[0]?.replace(/\$/g, "").trim() ?? "";
  const m = /^(S|∠?[A-Z][A-Z0-9'′]*|[a-z])(?:△?[A-Z]*)?$/.exec(
    left.replace(/\s+/g, ""),
  );
  return m ? m[1] : null;
};

/** 问句问的是哪个量：「CD 等于多少？」「那 AB 是多少」「…，CD = ?」→ CD */
export const askedQty = (q: string): string | null => {
  const last = q.split(/[，,。]/).pop() ?? "";
  const m =
    /(S△?[A-Z]*|∠?[A-Z][A-Z0-9'′]*|\b[a-z])\s*(?:等于|是|为|=|＝)\s*(?:多少|几|\?|？)/.exec(
      last.replace(/\$/g, ""),
    );
  if (m) {
    return m[1].startsWith("S") ? "S" : m[1];
  }
  return qtyOf(last);
};

/** 一行里最后算出的数 */
export const lastValue = (line: string): number | null => {
  const parts = line.split(/=|＝/);
  for (let i = parts.length - 1; i >= 1; i--) {
    const v = valueOf(parts[i]);
    if (v !== null) {
      return v;
    }
  }
  return null;
};

const near = (a: number, b: number) =>
  Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));

interface Std {
  step: number;
  qty: string | null;
  value: number | null;
  text: string;
}

const standard = (script: Script): Std[] => {
  const out: Std[] = [];
  script.steps.forEach((st, si) => {
    for (const b of st.beats) {
      for (const w of b.write) {
        const text = w.replace(/\$/g, "");
        out.push({
          step: si + 1,
          qty: qtyOf(text),
          value: lastValue(text),
          text,
        });
        // 「6×8 = 10×CD → CD = 6×8÷10 = 4.8」「…，所以 CD = 4.8」：箭头、所以后面的每段单算
        const segs = text.split(/→|⇒|=>|∴|所以|因此/).slice(1);
        for (const seg of segs) {
          const t = seg.replace(/^[\s，,:：]+/, "");
          const q = qtyOf(t);
          const v = lastValue(t);
          if (q && v !== null) {
            out.push({ step: si + 1, qty: q, value: v, text: t });
          }
        }
        // 一行里有几条等号链（逗号隔开）
        for (const ch of chainsIn(w)) {
          const v = ch.values.filter((x) => x !== null).pop() ?? null;
          const q = qtyOf(ch.parts.join("="));
          if (v !== null && q) {
            out.push({ step: si + 1, qty: q, value: v, text: ch.line });
          }
        }
      }
    }
    // 问的答案也算这一步算出的量
    for (const b of st.beats) {
      if (b.ask) {
        const v = valueOf(b.ask.a);
        if (v !== null) {
          out.push({
            step: si + 1,
            qty: qtyOf(b.ask.a) ?? askedQty(b.ask.q),
            value: v,
            text: b.ask.a,
          });
        }
      }
    }
  });
  return out;
};

export const fmt = (v: number) => String(Math.round(v * 1e4) / 1e4);

export const matchWork = (lines: string[], script: Script): WorkLine[] => {
  const std = standard(script);
  return lines.map((text, i) => {
    const qty = qtyOf(text);
    const v = lastValue(text);
    const base: WorkLine = { i, text, mark: null, step: null, qty };
    if (v === null) {
      // 没有数：式子和标准解法某一行一样（去空格）也算对
      const key = text.replace(/\s+/g, "");
      const same = std.find((s) => s.text.replace(/\s+/g, "") === key);
      return same ? { ...base, mark: "ok", step: same.step } : base;
    }
    if (qty) {
      const sameQty = std.filter((s) => s.qty === qty && s.value !== null);
      if (sameQty.length) {
        const hit = sameQty.find((s) => near(s.value!, v));
        if (hit) {
          return { ...base, mark: "ok", step: hit.step };
        }
        const last = sameQty[sameQty.length - 1];
        return {
          ...base,
          mark: "bad",
          step: last.step,
          expect: fmt(last.value!),
        };
      }
    }
    // 没写量名，或者标准解法里没有这个量：按值找
    const hit = std.find((s) => s.value !== null && near(s.value, v));
    if (hit) {
      return { ...base, mark: "ok", step: hit.step };
    }
    return base;
  });
};
