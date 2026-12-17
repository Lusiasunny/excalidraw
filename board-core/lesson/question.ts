import { judgeAnswer } from "./judge.js";

import type { Ask } from "./script.js";

/**
 * 一句话是在问，还是在答（老师问你在等回答时她发来的一句；模型写的「问」的标准答案）。
 *
 * 问句开头（为什么、怎么……）是在问；句尾是「吗」「呢」也是在问；问号结尾还要带疑问词（什么、哪、几、多少……）才算在问。
 * 光有问号不算：她答「CD = 4.8？」是拿不准的回答，照题目抄「求直线的解析式……m 的值？」是在答「要求什么」。
 * 「可以」开头不算问：老师问「能不能直接相加？」，她答「可以」。
 * 12-18 预览上真模型跑 M3：读题问「这道题要求什么？」，答的那句以「？」结尾被当成你问，老师一直等、她一直发。
 */
const Q_START = /^(为什么|为啥|怎么|咋|如何|什么是|啥|能不能|可不可以|老师)/;
const Q_WORD =
  /吗|呢|什么|为什么|为啥|怎么|咋|哪|几|多少|是不是|对不对|能不能|可不可以|行不行|对吧/;

export const looksLikeQuestion = (s: string) => {
  const t = s.trim();
  return (
    Q_START.test(t) ||
    /[吗呢][?？]?\s*$/.test(t) ||
    (/[?？]\s*$/.test(t) && Q_WORD.test(t))
  );
};

const bare = (x: string) => x.replace(/[\s，。、；：？！,.;:?!（）()]/g, "");

/**
 * 老师问你在等回答时，她发来的这一句当回答：不像问句；或者和标准答案对得上；
 * 读问（read 给了题目原文）时照着题目的问句答——「这道题要我们求什么？」答「为什么要先把导管移出水面」
 * 本来就带疑问词，和题目有连着 6 个字一样就算回答。
 */
export const takesAsAnswer = (
  t: string,
  ask: Ask | null,
  read: string | null = null,
) => {
  if (!looksLikeQuestion(t)) {
    return true;
  }
  if (!ask) {
    return false;
  }
  if (judgeAnswer(ask, t).ok === true) {
    return true;
  }
  if (read === null) {
    return false;
  }
  const mine = bare(t);
  const prob = bare(read);
  if (mine.length < 4) {
    return false;
  }
  for (let i = 0; i + 6 <= mine.length; i++) {
    if (prob.includes(mine.slice(i, i + 6))) {
      return true;
    }
  }
  return mine.length < 6 && prob.includes(mine);
};
