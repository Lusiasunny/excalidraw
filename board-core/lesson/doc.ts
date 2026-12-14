/**
 * 一道题的完整数据（服务端存、浏览器播放都用这一份类型）：识题结果 + 图 + 讲解脚本 + 验算。
 * 只有类型，浏览器和函数都能引用，不带 Node 的依赖。
 */
import type { FigureCheck } from "../figure/types.js";
import type { Script } from "./script.js";
import type { TryIt } from "./tryit.js";
import type { Issue } from "./verify.js";

export interface Recognized {
  subject: "数学" | "物理" | "化学";
  text: string;
  figure: {
    kind?: string;
    labels?: { text: string; what?: string }[];
    objects?: string[];
    relations?: string[];
  } | null;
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
  v: 1;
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
  | { type: "done"; lesson: LessonDoc; glyphs: Glyphs }
  | { type: "error"; message: string };

/** 「我的题」列表里一项 */
export interface LessonSummary {
  id: string;
  createdAt: number;
  subject: string;
  title: string;
  confidence: string;
}

/** 打断提问的回答 */
export interface AskAnswer {
  say: string[];
  card: string[];
  mark: import("./script.js").Mark | null;
  offTopic: boolean;
}
