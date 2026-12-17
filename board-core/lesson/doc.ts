/**
 * 一道题的完整数据（服务端存、浏览器播放都用这一份类型）：识题结果 + 图 + 讲解脚本 + 验算。
 * 只有类型，浏览器和函数都能引用，不带 Node 的依赖。
 */
import type { FigureCheck } from "../figure/types.js";
import type { Script } from "./script.js";
import type { TryIt } from "./tryit.js";
import type { Issue } from "./verify.js";

/** 照片上的一块：[左, 上, 右, 下]，按照片宽高的千分比（0–1000） */
export type PhotoBox = [number, number, number, number];

export interface Recognized {
  subject: "数学" | "物理" | "化学";
  text: string;
  figure: {
    kind?: string;
    labels?: { text: string; what?: string }[];
    objects?: string[];
    relations?: string[];
  } | null;
  /** v2：年级（认不出是空） */
  grade?: string;
  /** v2：学生自己写的作答，一行一项 */
  work?: { text: string; box?: PhotoBox }[];
  /** v2：拿不准的字和候选（06 页标黄） */
  unsure?: { text: string; cands: string[]; why?: string }[];
  /** v2：照片里不止一道题时，每道题的位置（21 页选一道） */
  problems?: { no: string; brief: string; box?: PhotoBox }[];
  /** v2：看不清的地方（「第 2 行看不清」） */
  unclear?: string[];
  /** v2：不是初中数理化的题时，说是什么（「语文阅读题」） */
  other?: string;
}

export interface LessonFigure {
  /** 图程序；浏览器用同一个内核重新算出图元 */
  program: string;
  /** math：模型按答案写；rule：规则写；model：模型填模板；photo：退回到照片；none：没有图 */
  how: "math" | "rule" | "model" | "photo" | "none";
  labels: string[];
  errors: string[];
  checks: FigureCheck[];
  why?: string;
}

export interface LessonPlan {
  figure: LessonFigure;
  script: Script;
  tryIt: TryIt | null;
  /** verified：通过验算；unsure：没通过也照样讲，老师先说一句「讲完请对一下答案」 */
  confidence: "verified" | "unsure";
  passed: string[];
  issues: Issue[];
  models: { solve: string; figure?: string };
  timings: Record<string, number>;
  notes: string[];
}

export interface LessonDoc extends LessonPlan {
  id: string;
  /** 1 = v1.0 备的课（没有读、问、键，板书可能有 LaTeX）；2 = v2 */
  v: 1 | 2;
  student: string;
  createdAt: number;
  problem: Recognized;
}

/** 汉字 → 笔画中线（"x,y x,y|x,y ..."，1024 见方、y 向上） */
export type Glyphs = Record<string, string>;

export type PlanEvent =
  | { type: "status"; text: string }
  | { type: "figure"; figure: LessonFigure };

export type PlanStreamEvent =
  | PlanEvent
  | { type: "done"; lesson: LessonDoc; font: string; glyphs?: Glyphs }
  | { type: "error"; message: string };

/** 「我的题」列表里一项 */
export interface LessonSummary {
  id: string;
  createdAt: number;
  subject: string;
  title: string;
  confidence: string;
  /** 这道题用的方法（最后一张「关键」卡的标题，如「等面积法」）：学习报告按它归类 */
  method?: string;
}

/** 打断提问的回答 */
export interface AskAnswer {
  say: string[];
  card: string[];
  mark: import("./script.js").Mark | null;
  offTopic: boolean;
}
