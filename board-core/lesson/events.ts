/**
 * 讲题页记下的事件（学习报告 H1–H3 和夜间复盘 I1 用）。页面攒一批发给 /api/lesson 的 events。
 * 只记行为，不记照片和长文字；提问的原话截到 300 字以内。
 */

export const EVENT_KINDS = {
  /** 开讲（data.subject、data.replay：是不是从「我的题」重讲） */
  lesson_start: "lesson_start",
  /** 讲到第 step 步 */
  step_start: "step_start",
  /** 打断（data.via：button / key / ask_bar） */
  pause: "pause",
  /** 继续（data.ms：停了多久） */
  resume: "resume",
  /** 提问（data.q：原话；data.chip：点的是不是快捷问题） */
  ask: "ask",
  /** 老师答完（data.ms：等了多久；data.off：跑题） */
  answer: "answer",
  /** 「你来试」出现 */
  try_show: "try_show",
  /** 作答（data.ok、data.n：第几次、data.ms：从出题到作答） */
  try_answer: "try_answer",
  /** 点了「看答案」 */
  try_reveal: "try_reveal",
  /** 重听这一步 */
  replay: "replay",
  /** 讲完（data.ms：总时长） */
  finish: "finish",
  /** 没讲完就离开（data.ms） */
  leave: "leave",
  /** 存成图片 */
  save_png: "save_png",
  /** 回看（缩放、拖动白板） */
  review: "review",
  /** 改语速、静音 */
  setting: "setting",
  /** v2 答题报告「这次讲得清楚吗」（data.v；有一步没听懂时 step） */
  feedback: "feedback",
  /** v2 长按板书「这步可能讲错了」 */
  doubt: "doubt",
  /** v2 讲题中断网、连上 */
  offline: "offline",
  online: "online",
  /** v2 老师的声音换了一层（data.layer：local / loading / wasm / silent） */
  voice: "voice",
} as const;

export type EventKind = keyof typeof EVENT_KINDS;

export interface LessonEvent {
  /** 客户端时间（毫秒） */
  t: number;
  kind: EventKind;
  lesson?: string;
  step?: number;
  beat?: number;
  data?: Record<string, string | number | boolean>;
}
