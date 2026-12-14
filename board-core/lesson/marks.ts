/**
 * 标注：讲到什么就在图上标什么（技术方案 5.3 节）。
 *
 * - 自动标注（主要）：在每一句「说」和「写」里找锚点名，最长匹配优先（「∠ACB」先于「AC」），
 *   「△ABC」不当成线段 AB，单位里的字母（「6 V」）不当成电压表；一句话最多一个标注。
 * - 模型写的「标：」：名字能对上锚点才用，和自动标注冲突时以模型的为准。
 * - 讲解层（辅助线、力、f/2f）：说到名字时画出来，见 layersMentioned。
 */

import type { Anchor, BuiltFigure } from "../figure/types.js";
import type { Mark, MarkAct, Script } from "./script.js";

/** 太大的东西圈出来没有意义 */
const SKIP = new Set(["电路", "杠杆", "光具座"]);

const SUB: Record<string, string> = {
  "₀": "0",
  "₁": "1",
  "₂": "2",
  "₃": "3",
  "₄": "4",
  "₅": "5",
  "₆": "6",
  "₇": "7",
  "₈": "8",
  "₉": "9",
};

const plain = (s: string) =>
  s
    .replace(/[₀-₉]/g, (d) => SUB[d])
    .replace(/_\{?(\d+)\}?/g, "$1")
    .replace(/\\angle\s*/g, "∠")
    .replace(/\\triangle\s*/g, "△")
    .replace(/\\odot\s*/g, "⊙")
    .replace(/\\perp/g, "⊥")
    .replace(/\$/g, " ");

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 名字在文字里出现的位置（字母名要有边界），没出现返回 -1 */
const findName = (text: string, key: string): number => {
  // 光具座的刻度只在说「20 cm 刻度」「20 cm 处」时标（「u = 30 cm」是距离，不是位置）
  const tick = /^(\d+)cm$/.exec(key);
  if (tick) {
    return (
      new RegExp(`(?<![\\d.])${tick[1]}\\s*cm\\s*(刻度|处)`).exec(text)
        ?.index ?? -1
    );
  }
  if (/[A-Za-z]/.test(key)) {
    const re = new RegExp(
      `(?<![A-Za-z△])(?<![\\d.]\\s?)${escapeRe(key)}(?![A-Za-z0-9'′])`,
    );
    return re.exec(text)?.index ?? -1;
  }
  return text.indexOf(key);
};

const actFor = (key: string, a: Anchor): MarkAct => {
  if (
    key === "电流方向" ||
    key === "电流" ||
    key === "气体流向" ||
    key === "倒吸"
  ) {
    return "箭头";
  }
  if (a.kind === "segment" || a.kind === "circle") {
    return "荧光";
  }
  return "圈";
};

/** 模型或学生写的名字 → 锚点表里的键 */
export const resolveName = (
  raw: string,
  anchors: Record<string, Anchor>,
): string | null => {
  const n = plain(raw)
    .replace(/^(点|线段|直线|器材)/, "")
    .replace(/\s+/g, "");
  if (!n || n.startsWith("△")) {
    return null;
  }
  if (anchors[n]) {
    return n;
  }
  if (/^[A-Z]{2}$/.test(n) && anchors[n[1] + n[0]]) {
    return n[1] + n[0];
  }
  // ∠C：找顶点是 C 的角
  const ang = /^∠([A-Z][0-9']*)$/.exec(n);
  if (ang) {
    const key = Object.keys(anchors).find(
      (k) => k.startsWith("∠") && k.length === 4 && k[2] === ang[1],
    );
    return key ?? (anchors[ang[1]] ? ang[1] : null);
  }
  const ang3 = /^∠([A-Z])([A-Z])([A-Z])$/.exec(n);
  if (ang3) {
    const rev = `∠${ang3[3]}${ang3[2]}${ang3[1]}`;
    return anchors[rev] ? rev : anchors[ang3[2]] ? ang3[2] : null;
  }
  // 中文器材名：包含关系（「试管口」→「试管口」，「这个酒精灯」→「酒精灯」）
  if (/[一-龥]/.test(n)) {
    const keys = Object.keys(anchors)
      .filter((k) => /[一-龥]/.test(k) && k.length >= 2)
      .sort((a, b) => b.length - a.length);
    return (
      keys.find((k) => n.includes(k)) ?? keys.find((k) => k.includes(n)) ?? null
    );
  }
  return null;
};

/** 一句话自动加的标注（最多一个） */
export const autoMark = (
  text: string,
  anchors: Record<string, Anchor>,
): Mark | null => {
  const t = plain(text);
  // 「CD⊥AB」：在垂足画直角
  const perp = /([A-Z])([A-Z])\s*⊥\s*([A-Z])([A-Z])/.exec(t);
  if (perp) {
    const [, a, b, c, d] = perp;
    const l1 = [a, b];
    const l2 = [c, d];
    // 找一个角：顶点在这两条线上，两条边一条在第一条线上、一条在第二条线上（CD⊥AB → ∠CDB）
    const key = Object.keys(anchors).find((k) => {
      if (!k.startsWith("∠") || k.length !== 4) {
        return false;
      }
      const [x, v, y] = [k[1], k[2], k[3]];
      return (
        [...l1, ...l2].includes(v) &&
        ((l1.includes(x) && l2.includes(y)) ||
          (l2.includes(x) && l1.includes(y)))
      );
    });
    if (key) {
      return { act: "直角", on: key, from: "auto" };
    }
  }
  let best: { key: string; at: number } | null = null;
  for (const key of Object.keys(anchors)) {
    if (SKIP.has(key) || key.length === 0) {
      continue;
    }
    const at = findName(t, key);
    if (at < 0) {
      continue;
    }
    if (
      !best ||
      key.length > best.key.length ||
      (key.length === best.key.length && at < best.at)
    ) {
      best = { key, at };
    }
  }
  if (!best) {
    return null;
  }
  return {
    act: actFor(best.key, anchors[best.key]),
    on: best.key,
    from: "auto",
  };
};

/** 讲解层里这句话说到的名字（CD、G、F、2f…） */
export const layersMentioned = (text: string, layers: string[]): string[] => {
  const t = plain(text);
  return layers.filter(
    (l) => findName(t, l) >= 0 || (l === "图像" && /图像|抛物线|直线/.test(t)),
  );
};

/** 讲解层的名字 */
export const layerNames = (fig: BuiltFigure) => [
  ...new Set(fig.prims.flatMap((p) => (p.layer ? [p.layer] : []))),
];

/**
 * 给脚本的每一句定标注：模型写的能对上锚点就用（最多两个），否则用自动标注。
 * 返回标注被丢掉的个数（报告里记一笔）。
 */
export const attachMarks = (script: Script, fig: BuiltFigure | null) => {
  let dropped = 0;
  const anchors = fig?.anchors ?? {};
  for (const st of script.steps) {
    // 同一步里上一句刚标过的，这一句不再标（一次一个重点，不反复扫同一条线）
    let last = "";
    for (const b of st.beats) {
      const fromModel: Mark[] = [];
      for (const m of b.marks) {
        const on = resolveName(m.on, anchors);
        if (!on) {
          dropped++;
          continue;
        }
        // 「直角」只能标在角上；标在点、线上就按那个东西的默认动作
        const act =
          m.act === "直角" && anchors[on].kind !== "angle"
            ? actFor(on, anchors[on])
            : m.act;
        fromModel.push({ ...m, act, on, from: "model" });
      }
      if (fromModel.length) {
        b.marks = fromModel.slice(0, 2);
        last = b.marks[0].on;
        continue;
      }
      const auto = autoMark([b.say, ...b.write].join(" "), anchors);
      b.marks = auto && auto.on !== last ? [auto] : [];
      if (auto) {
        last = auto.on;
      }
    }
  }
  return dropped;
};
