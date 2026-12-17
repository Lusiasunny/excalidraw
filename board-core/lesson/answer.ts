/**
 * 打断提问的回答（技术方案第 8 节）：模型按行写「说：」「卡：」「标：」。
 *
 * - 说：念出来的话，每句不超过 60 字（长的按标点切开），最多 4 句；
 * - 卡：写在问答卡上的要点，最多 3 行；
 * - 标：名字要能对上图上的锚点才用（resolveName），对不上就丢掉；
 * - 模型没按格式写（整段话）：整段当「说」，卡片用第一句。
 */

import { resolveName } from "./marks.js";
import { MARK_ACTS, parseMark, splitSay, stripThink } from "./script.js";

import type { Anchor } from "../figure/types.js";
import type { Mark } from "./script.js";

export interface Answer {
  say: string[];
  card: string[];
  mark: Mark | null;
  /** 模型判断问题和这道题无关 */
  offTopic: boolean;
}

// 行首可以带列表符号、引用、标题（「- 卡：」「1. 卡：」「> 卡：」「### 卡：」）
const TAG =
  /^\s*(?:[>#]+\s*|[-*·•]\s*|\d+\s*[.、)）]\s*)?(?:\*\*)?\s*(说|卡|标)\s*(?:\*\*)?\s*[：:]\s*(.*)$/;
/** 重复的标签（「卡：卡：…」「说：卡：…」） */
const MORE_TAGS = /^(?:(?:\*\*)?\s*(?:说|卡|标)\s*(?:\*\*)?\s*[：:]\s*)+/;

export const OFF_TOPIC_SAY = "这个问题我们讲完这道题再聊，先接着看这一步。";

export const parseAnswer = (
  text: string,
  anchors: Record<string, Anchor> = {},
): Answer => {
  const say: string[] = [];
  const card: string[] = [];
  let mark: Mark | null = null;
  const loose: string[] = [];
  // 模型有时把几条写在同一行（「卡：勾股定理… 卡：AB² = 100 卡：AB = 10」，12-18 预览上真模型）：
  // 空格或句号后面紧跟着「说：」「卡：」「标：」「步：」的地方当换行
  const lines = stripThink(text).replace(
    /(?:[ \t\u3000]+|(?<=[。！？!?；;]))(?=(?:\*\*)?\s*(?:说|卡|标|步)\s*(?:\*\*)?\s*[：:])/g,
    "\n",
  );
  for (const raw of lines.split(/\r?\n/)) {
    const line = raw.replace(/[\u200b\ufeff]/g, "").trim();
    if (!line) {
      continue;
    }
    // v2：第一行「步：2」（问的是第几步，服务端另外解析）
    if (/^\s*(?:\*\*)?\s*步\s*(?:\*\*)?\s*[：:]/.test(line)) {
      continue;
    }
    const m = TAG.exec(line);
    if (!m) {
      loose.push(line.replace(/^[-*·]\s*/, "").replace(MORE_TAGS, ""));
      continue;
    }
    const val = m[2]
      .replace(MORE_TAGS, "")
      .replace(/^(老师|AI)\s*[：:]\s*/, "")
      .trim();
    if (!val) {
      continue;
    }
    if (m[1] === "说") {
      say.push(...splitSay(val));
    } else if (m[1] === "卡") {
      card.push(val);
    } else if (!mark) {
      const mk = parseMark(val.replace(/^标\s*[：:]\s*/, ""));
      const key = mk && resolveName(mk.on, anchors);
      if (mk && key && MARK_ACTS.includes(mk.act)) {
        mark = { ...mk, on: key };
      }
    }
  }
  if (!say.length && loose.length) {
    say.push(...loose.flatMap((l) => splitSay(l)));
  }
  const offTopic = say.some((s) => s.includes("讲完这道题再聊"));
  return {
    say: say.slice(0, 4),
    card: (card.length ? card : say.slice(0, 1)).slice(0, 3),
    mark: offTopic ? null : mark,
    offTopic,
  };
};

/**
 * 学生打字提问时先用规则判断是不是跑题（技术方案第 8 节）：图上的名字、这道题和这一步的关键词
 * 一个都没出现，而且不是「为什么」「怎么」这类追问，就算跑题，不调模型。
 */
export const looksOffTopic = (
  question: string,
  context: string,
  names: string[],
): boolean => {
  const q = question.replace(/\s+/g, "");
  // 短的追问（快捷按钮的话也在这里）：「为什么」「这一步没听懂」「再讲一遍」
  if (
    q.length <= 16 &&
    /为什么|怎么|啥|什么意思|懂|没听|再说|再讲|哪来|哪里来|从哪|这一步|这步|上一步|慢一点|没看清/.test(
      q,
    )
  ) {
    return false;
  }
  const has = (w: string) =>
    /[A-Za-z]/.test(w)
      ? new RegExp(
          `(?<![A-Za-z])${w.replace(
            /[.*+?^${}()|[\]\\]/g,
            "\\$&",
          )}(?![A-Za-z])`,
        ).test(q)
      : q.includes(w);
  if (names.some((n) => n && has(n))) {
    return false;
  }
  // 题目和这一步里出现的两字词（中文）、字母数字串
  const words = new Set<string>();
  const ctx = context.replace(/\s+/g, "");
  for (const m of ctx.matchAll(/[A-Za-z0-9.]+/g)) {
    if (m[0].length >= 1 && /[A-Za-z]/.test(m[0])) {
      words.add(m[0]);
    }
  }
  for (let i = 0; i + 2 <= ctx.length; i++) {
    const w = ctx.slice(i, i + 2);
    if (/^[一-龥]{2}$/.test(w)) {
      words.add(w);
    }
  }
  for (const w of words) {
    if (COMMON.has(w)) {
      continue;
    }
    if (has(w)) {
      return false;
    }
  }
  return true;
};

/** 太常见、不能说明「问的是这道题」的词 */
const COMMON = new Set([
  "这个",
  "那个",
  "什么",
  "我们",
  "你们",
  "可以",
  "一个",
  "如果",
  "因为",
  "所以",
  "就是",
  "已知",
  "如图",
  "下列",
  "所示",
  "问题",
  "老师",
]);
