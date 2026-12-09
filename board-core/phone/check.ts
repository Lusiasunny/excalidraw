/**
 * 手机排版的评测：五种方案用同一把尺子量（作业报告里的指标表就是它算的）。
 *
 * 硬指标（必须全 0）：
 * - truncated：某行字比容器能放的宽
 * - overlap：两个非箭头条目的外框相交
 * - arrow_through：箭头穿过不是它两端的框
 * - label_overlap：箭头标签压在框上或互相压住
 * - label_crossed：别的箭头从标签中间穿过（看不清标签属于哪根线）
 * - out_of_bounds：超出屏幕两侧的留白（离屏幕边不到 4 px）
 * - lost_item：桌面版的条目在手机上不见了
 * - lost_topology：桌面版的箭头在手机上既没画出来、也没变成编号引用
 *
 * 易读指标：最小字号、总长度（折合几屏）、阅读顺序违反前向边的次数、箭头拐弯数、
 * 相邻两块（按写入顺序）之间的平均跳跃距离、便签离它解释的条目多远、编号引用了几条箭头、
 * 有几个英文单词被折行拆成了两半、有几对箭头互相交叉。
 */
import { checkLayout, labelRect, segmentThroughRect } from "../check.js";

import { PAD } from "../layout.js";
import { fontKeyOf, textWidth } from "../measure.js";

import { refId } from "./kernel.js";
import { PHONE_HEIGHT, PHONE_MARGIN, PHONE_WIDTH } from "./types.js";

import type { Issue } from "../check.js";
import type { PlacedItem } from "../types.js";

export type HardKind =
  | Issue["kind"]
  | "label_crossed"
  | "lost_item"
  | "lost_topology";

export interface PhoneIssue {
  kind: HardKind;
  ids: string[];
  detail?: string;
}

export interface PhoneMetrics {
  /** 硬伤总数（必须是 0） */
  hard: number;
  byKind: Partial<Record<HardKind, number>>;
  issues: PhoneIssue[];
  /** 屏幕上最小字号（px） */
  minFont: number;
  /** 内容总高度折合几屏（812 px 一屏） */
  screens: number;
  /** 前向箭头（桌面图里不是回环的）在手机上终点反而在起点上方的次数 */
  orderViolations: number;
  /** 画出来的箭头一共拐了几个弯 */
  bends: number;
  /** 按写入顺序相邻的两个条目，在手机上中心点的平均距离（px） */
  avgJump: number;
  /** 便签和它解释的条目之间的平均间距（px），没有便签时为 null */
  noteGap: number | null;
  /** 变成编号引用的箭头条数 */
  refs: number;
  /** 画出来的箭头条数 */
  drawn: number;
  /** 被折行拆成两半的英文单词 / 数字个数（格子太窄时按字硬断） */
  brokenWords: number;
  /** 互相交叉的箭头对数（端点相接不算） */
  crossings: number;
}

type P = [number, number];
const orient = (a: P, b: P, c: P) => {
  const v = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  return Math.abs(v) < 1e-6 ? 0 : Math.sign(v);
};
/** 两条线段在内部真正相交（共线、端点落在另一条线上都不算） */
const segmentsCross = (p1: P, p2: P, q1: P, q2: P) => {
  const [a, b, c, d] = [
    orient(p1, p2, q1),
    orient(p1, p2, q2),
    orient(q1, q2, p1),
    orient(q1, q2, p2),
  ];
  return a * b < 0 && c * d < 0;
};
const arrowsCross = (a: PlacedItem, b: PlacedItem) => {
  const pa = a.points ?? [];
  const pb = b.points ?? [];
  for (let i = 1; i < pa.length; i++) {
    for (let k = 1; k < pb.length; k++) {
      if (segmentsCross(pa[i - 1], pa[i], pb[k - 1], pb[k])) {
        return true;
      }
    }
  }
  return false;
};

/** 一行里最宽能放多宽的字：屏幕宽减两侧留白，再减方框内边距 */
const FULL_LINE = PHONE_WIDTH - 2 * PHONE_MARGIN - 2 * PAD;
const WORD_CHAR = /[A-Za-z0-9_./:-]/;

/**
 * 被折行拆开、而且本来能整个放进一行的英文单词 / 数字个数。
 * 相邻两行，上一行以字母数字结尾、下一行以字母数字开头，两段直接连起来在原文里出现过，
 * 说明原文这里没有空格（原文有空格的「Claude」/「Code」不算）。
 * 比一整行还宽的词（长网址）怎么排都得拆，不算。
 */
export const countBrokenWords = (it: PlacedItem) => {
  const lines = it.lines ?? [];
  const source = (it.items?.join("\n") ?? it.text ?? "").replace(/\s+/g, " ");
  const font = it.type === "code" ? "code" : fontKeyOf(it.style?.font);
  let n = 0;
  for (let i = 1; i < lines.length; i++) {
    const tail = /[A-Za-z0-9_]+$/.exec(lines[i - 1])?.[0];
    const head = /^\s*(?:• )?([A-Za-z0-9_]+)/.exec(lines[i])?.[1];
    const at = tail && head ? source.indexOf(tail + head) : -1;
    if (at < 0) {
      continue;
    }
    // 把这个词在原文里补全，量整个词有多宽
    let a = at;
    let b = at + tail!.length + head!.length;
    while (a > 0 && WORD_CHAR.test(source[a - 1])) {
      a--;
    }
    while (b < source.length && WORD_CHAR.test(source[b])) {
      b++;
    }
    if (textWidth(source.slice(a, b), it.fontSize ?? 16, font) <= FULL_LINE) {
      n++;
    }
  }
  return n;
};

const SCREEN_EDGE = 4;

const center = (b: PlacedItem) => [b.x + b.w / 2, b.y + b.h / 2] as const;

/** 两个矩形之间的距离（相交或贴边为 0） */
const rectGap = (a: PlacedItem, b: PlacedItem) => {
  const dx = Math.max(0, a.x - (b.x + b.w), b.x - (a.x + a.w));
  const dy = Math.max(0, a.y - (b.y + b.h), b.y - (a.y + a.h));
  return Math.hypot(dx, dy);
};

/** 桌面图里的回边（深度优先、按写入顺序），回边不算阅读顺序 */
const backEdges = (items: PlacedItem[]) => {
  const arrows = items.filter((i) => i.type === "arrow" && i.from && i.to);
  const order = items
    .filter((i) => i.type !== "arrow")
    .sort((a, b) => a.seq - b.seq);
  const state = new Map<string, 0 | 1 | 2>();
  const back = new Set<string>();
  const visit = (id: string) => {
    state.set(id, 1);
    for (const e of arrows) {
      if (e.from !== id) {
        continue;
      }
      const s = state.get(e.to!) ?? 0;
      if (s === 1) {
        back.add(e.id);
      } else if (s === 0) {
        visit(e.to!);
      }
    }
    state.set(id, 2);
  };
  for (const n of order) {
    if (!state.get(n.id)) {
      visit(n.id);
    }
  }
  return back;
};

export const phoneMetrics = (
  desktop: PlacedItem[],
  phone: PlacedItem[],
  width = PHONE_WIDTH,
): PhoneMetrics => {
  const issues: PhoneIssue[] = checkLayout(phone, {}).map((i) => ({ ...i }));
  const byId = new Map(phone.map((i) => [i.id, i]));
  const nodes = phone.filter((i) => i.type !== "arrow");
  const drawnArrows = phone.filter(
    (i) => i.type === "arrow" && (i.points?.length ?? 0) >= 2,
  );

  // 别的箭头从标签中间穿过
  for (const a of drawnArrows) {
    const r = labelRect(a);
    if (!r) {
      continue;
    }
    for (const b of drawnArrows) {
      const pts = b.points ?? [];
      if (
        b.id !== a.id &&
        pts.some((p, k) => k > 0 && segmentThroughRect(pts[k - 1], p, r, 1))
      ) {
        issues.push({ kind: "label_crossed", ids: [a.id, b.id] });
      }
    }
  }

  // 出界：离屏幕边不到 4 px
  for (const it of phone) {
    const label =
      it.type === "arrow" && it.labelAt && it.labelW
        ? [it.labelAt[0] - it.labelW / 2, it.labelAt[0] + it.labelW / 2]
        : [];
    const xs =
      it.type === "arrow"
        ? [...(it.points ?? []).map((p) => p[0]), ...label]
        : [it.x, it.x + it.w];
    const lo = Math.min(...xs);
    const hi = Math.max(...xs);
    if (lo < SCREEN_EDGE - 0.5 || hi > width - SCREEN_EDGE + 0.5) {
      issues.push({
        kind: "out_of_bounds",
        ids: [it.id],
        detail: `${Math.round(lo)}..${Math.round(hi)}`,
      });
    }
  }

  // 内容和拓扑：桌面版的每个条目都要在，每条箭头要么画出来，要么变成编号引用
  for (const d of desktop) {
    if (d.type !== "arrow" && !byId.has(d.id)) {
      issues.push({ kind: "lost_item", ids: [d.id] });
    }
  }
  let refs = 0;
  for (const d of desktop.filter((i) => i.type === "arrow")) {
    const drawn = drawnArrows.some(
      (a) => a.id === d.id && a.from === d.from && a.to === d.to,
    );
    const ref = byId.has(refId(d.id));
    if (ref) {
      refs++;
    }
    if (!drawn && !ref) {
      issues.push({ kind: "lost_topology", ids: [d.id] });
    }
  }

  const byKind: Partial<Record<HardKind, number>> = {};
  for (const i of issues) {
    byKind[i.kind] = (byKind[i.kind] ?? 0) + 1;
  }

  // 易读指标
  const fonts = nodes.map((n) => n.fontSize ?? 20);
  const labels = drawnArrows
    .filter((a) => a.lines?.length)
    .map((a) => a.fontSize ?? 16);
  const minFont = Math.min(...fonts, ...labels);
  const bottom = Math.max(0, ...phone.map((i) => i.y + i.h));
  const top = Math.min(0, ...phone.map((i) => i.y));
  const screens = Math.round(((bottom - top + 16) / PHONE_HEIGHT) * 100) / 100;

  const back = backEdges(desktop);
  let orderViolations = 0;
  for (const d of desktop.filter(
    (i) => i.type === "arrow" && !back.has(i.id),
  )) {
    const s = byId.get(d.from!);
    const t = byId.get(d.to!);
    if (s && t && t.y + t.h / 2 < s.y + s.h / 2 - 1 && t.y + t.h <= s.y) {
      orderViolations++;
    }
  }

  const bends = drawnArrows.reduce(
    (sum, a) => sum + Math.max(0, (a.points?.length ?? 2) - 2),
    0,
  );

  const seqNodes = desktop
    .filter((i) => i.type !== "arrow" && byId.has(i.id))
    .sort((a, b) => a.seq - b.seq)
    .map((d) => byId.get(d.id)!);
  let jump = 0;
  for (let i = 1; i < seqNodes.length; i++) {
    const [ax, ay] = center(seqNodes[i - 1]);
    const [bx, by] = center(seqNodes[i]);
    jump += Math.hypot(bx - ax, by - ay);
  }
  const avgJump =
    seqNodes.length > 1 ? Math.round(jump / (seqNodes.length - 1)) : 0;

  const noteGaps = nodes
    .filter((n) => n.type === "note" && n.near && byId.has(n.near))
    .map((n) => rectGap(n, byId.get(n.near!)!));
  const noteGap = noteGaps.length
    ? Math.round(noteGaps.reduce((s, v) => s + v, 0) / noteGaps.length)
    : null;

  return {
    hard: issues.length,
    byKind,
    issues,
    minFont,
    screens,
    orderViolations,
    bends,
    avgJump,
    noteGap,
    refs,
    drawn: drawnArrows.length,
    brokenWords: phone
      .filter((i) => i.type !== "arrow")
      .reduce((s, i) => s + countBrokenWords(i), 0),
    crossings: drawnArrows.reduce(
      (n, a, i) =>
        n + drawnArrows.slice(i + 1).filter((b) => arrowsCross(a, b)).length,
      0,
    ),
  };
};
