/**
 * 第 5 项「手机排版」的公共约定。
 *
 * 手机排版 = 理解 → 规划 → 几何 → 连线 → 检查。五种方案只在「理解 + 规划」上不同：
 * 每个方案读桌面版的条目，产出一份 PhonePlan（哪几块放一行、谁先谁后、哪条箭头画线、
 * 哪条改成编号引用……），几何和连线交给共用内核 layoutPhone，检查交给 phoneMetrics。
 * 这样比较的是「决策从哪来」，而不是谁的折行写得好。方案 E 自带布局引擎，可以不走内核，
 * 但量字（measure.ts）和检查器照样共用。
 */
import type { PlacedItem } from "../types.js";

/** iPhone 13 mini / X 一类的竖屏宽度（CSS 像素） */
export const PHONE_WIDTH = 375;
export const PHONE_HEIGHT = 812;
/** 屏幕两侧留白 */
export const PHONE_MARGIN = 16;
/** 屏幕上最小可读字号 */
export const MIN_FONT = 14;

/** 一行：1–3 个条目从左到右并排；widths 是各自占的比例（不写就平分） */
export interface PlanRow {
  ids: string[];
  widths?: number[];
}

export type EdgeMode = "line" | "ref";

export interface PhonePlan {
  /** 从上到下的行。每个非箭头条目恰好出现一次（漏掉的内核会补在最后，并给出警告） */
  rows: PlanRow[];
  /**
   * 每条箭头怎么画（不写默认 line）：
   * - line：画线。相邻两行之间画短箭头；隔行或往回指的走屏幕两侧的通道
   * - ref：不画线，在起点条目下面加一行编号引用，例如「↩ 没完成：回到 ②」
   */
  edges?: Record<string, EdgeMode>;
  /** 强调：2 突出（字大 2 px）、1 正常（默认）、0 次要（字小 1 px、颜色淡，但不小于 14 px） */
  emphasis?: Record<string, 0 | 1 | 2>;
  /** 按这个顺序给条目编号 ①②③…，编号加在文字前面；编号引用（ref）会用到 */
  number?: string[];
}

// ---------------------------------------------------------------- 模型

export type JevQuestion =
  | { type: "noul"; instructions: string }
  | { type: "choice"; instructions: string; criteria: Record<string, string> }
  | { type: "score"; instructions: string; criteria: string[] };

export interface JevAnswer {
  type: "noul" | "choice" | "score";
  /** noul：为真的概率 */
  noul?: number;
  /** choice：选中的键 */
  choice?: string;
  /** score：0 … criteria.length-1 之间的位置 */
  score?: number;
  confidence?: number;
  probabilities?: unknown;
}

export interface AskStats {
  ms: number;
  inputTokens?: number;
  outputTokens?: number;
  cost?: number;
  cached: boolean;
}

/** Jev（TypeSafe 的 System One 模型）：给一个 state 和一组有类型的问题，返回每题的答案 */
export type JevAsk = (
  state: unknown,
  questions: Record<string, JevQuestion>,
) => Promise<{ answers: Record<string, JevAnswer>; stats: AskStats }>;

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** 聊天模型（OpenAI 兼容），返回文字 */
export type ChatAsk = (
  messages: ChatMessage[],
  opts?: { maxTokens?: number; json?: boolean },
) => Promise<{ text: string; stats: AskStats }>;

// ---------------------------------------------------------------- 方案

export interface SchemeContext {
  /** 屏幕宽度，默认 375 */
  width: number;
  /** 没配置密钥时为 undefined：方案要能退回不用模型的做法 */
  jev?: JevAsk;
  chat?: ChatAsk;
}

export interface SchemeResult {
  /** 排好的条目（手机坐标） */
  items: PlacedItem[];
  /** 走内核的方案交出规划，便于报告里解释 */
  plan?: PhonePlan;
  /** 内核的退让记录（行太挤拆开、线改成编号引用……），原样交出 */
  warnings?: string[];
  /** 方案自己的说明：判断依据、退回了什么、模型答了什么（写进评测结果） */
  notes?: string[];
}

/**
 * 每个方案一个文件，导出同一个接口（作业要求：run(items, {width, plan}) → items）。
 * items 是桌面版排好的条目（带 x/y/w/h、seq），可以利用桌面上的位置关系。
 */
export type Scheme = (
  items: PlacedItem[],
  ctx: SchemeContext,
) => Promise<SchemeResult>;
