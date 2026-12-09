/**
 * 在服务端（没有浏览器）估算文字宽度、自己折行。
 *
 * 宽度表是从 Excalidraw 自带的字体文件里量的（fontWidths.ts），再加 6% 余量：
 * 宁可框大一点，也不能让浏览器里的字被截断或把框撑大。折好的行原样交给浏览器，
 * 浏览器不再自己折行，所以两边看到的行数一致。
 */
import {
  CJK_EM,
  COMIC_SHANNS_EM,
  EXCALIFONT_EM,
  LINE_HEIGHT,
  NUNITO_EM,
} from "./fontWidths.js";

export type FontKey = "excalifont" | "nunito" | "code" | "custom";

/** 估宽时乘的余量 */
export const SAFETY = 1.06;
/** 不认识的自定义字体：没有字宽表，按手写体再放宽 15% */
const CUSTOM_FACTOR = 1.15;

export const fontKeyOf = (font?: string): FontKey => {
  if (!font || font === "excalifont") {
    return "excalifont";
  }
  if (font === "nunito") {
    return "nunito";
  }
  if (font === "code") {
    return "code";
  }
  return "custom";
};

const isWide = (cp: number) =>
  (cp >= 0x1100 && cp <= 0x115f) ||
  (cp >= 0x2e80 && cp <= 0xa4cf) ||
  (cp >= 0xac00 && cp <= 0xd7a3) ||
  (cp >= 0xf900 && cp <= 0xfaff) ||
  (cp >= 0xfe30 && cp <= 0xfe4f) ||
  (cp >= 0xff00 && cp <= 0xff60) ||
  (cp >= 0xffe0 && cp <= 0xffe6) ||
  (cp >= 0x20000 && cp <= 0x3fffd);

const isEmoji = (cp: number) =>
  (cp >= 0x1f000 && cp <= 0x1faff) || (cp >= 0x2600 && cp <= 0x27bf);

/** 一个字符的宽度（em） */
export const charEm = (ch: string, font: FontKey): number => {
  const cp = ch.codePointAt(0) ?? 0;
  if (isWide(cp)) {
    return CJK_EM;
  }
  if (isEmoji(cp)) {
    return 1.3;
  }
  if (font === "code") {
    return cp < 0x7f ? COMIC_SHANNS_EM : 1;
  }
  const table = font === "nunito" ? NUNITO_EM : EXCALIFONT_EM;
  const em = table[ch] ?? 1;
  return font === "custom" ? em * CUSTOM_FACTOR : em;
};

/** 一行文字的宽度（像素，含余量） */
export const textWidth = (s: string, fontSize: number, font: FontKey) => {
  let em = 0;
  for (const ch of s) {
    em += charEm(ch, font);
  }
  return em * fontSize * SAFETY;
};

export const lineHeightPx = (fontSize: number) => fontSize * LINE_HEIGHT;

export const textBlockHeight = (lines: number, fontSize: number) =>
  Math.max(1, lines) * lineHeightPx(fontSize);

const isWideChar = (ch: string) => isWide(ch.codePointAt(0) ?? 0);

/** 不能出现在行首的标点（中文排版的「行首禁则」）：和前一个字连在一起 */
const NO_LINE_START = new Set([..."。，、；：！？）」』】》〉…%％,.;:!?)]}"]);
/** 不能出现在行尾的全角开括号、开引号：和后一个字连在一起 */
const NO_LINE_END = new Set([..."（「『【《〈“‘"]);

/** 一串连着的空格 / 制表符（tokenize 把连续的空白合成一块） */
const isSpaceToken = (t: string) => /^[ \t]+$/.test(t);

/**
 * 把一段话切成可以断行的小块：一串空白、一个中日韩字、或一串连着的其他字符（英文单词、网址）。
 * 句号、逗号、闭括号这类标点跟着前一块走，开括号跟着后一块走，所以不会出现以「。」开头的行。
 */
const tokenize = (paragraph: string): string[] => {
  const tokens: string[] = [];
  let word = "";
  let prefix = "";
  const push = (t: string) => {
    tokens.push(prefix + t);
    prefix = "";
  };
  const flushWord = () => {
    if (word) {
      push(word);
      word = "";
    }
  };
  for (const ch of paragraph) {
    if (ch === " " || ch === "\t") {
      flushWord();
      if (prefix) {
        tokens.push(prefix);
        prefix = "";
      }
      if (tokens.length && isSpaceToken(tokens[tokens.length - 1])) {
        tokens[tokens.length - 1] += ch;
      } else {
        tokens.push(ch);
      }
    } else if (NO_LINE_START.has(ch)) {
      if (
        word ||
        prefix ||
        !tokens.length ||
        isSpaceToken(tokens[tokens.length - 1])
      ) {
        word += ch;
      } else {
        tokens[tokens.length - 1] += ch;
      }
    } else if (NO_LINE_END.has(ch)) {
      flushWord();
      prefix += ch;
    } else if (isWideChar(ch)) {
      flushWord();
      push(ch);
    } else {
      word += ch;
    }
  }
  flushWord();
  if (prefix) {
    tokens.push(prefix);
  }
  return tokens;
};

/**
 * 一个词比一整行还宽（长网址、长单词）：按字硬断。
 * 断点后面是不能放行首的标点（「CPU、」）时，把前一个字一起带到下一行。
 */
const breakWord = (
  word: string,
  maxWidth: number,
  fontSize: number,
  font: FontKey,
): string[] => {
  const parts: string[] = [];
  let cur = "";
  for (const ch of word) {
    if (cur && textWidth(cur + ch, fontSize, font) > maxWidth) {
      const chars = [...cur];
      const carry = chars[chars.length - 1];
      if (
        NO_LINE_START.has(ch) &&
        chars.length > 1 &&
        textWidth(carry + ch, fontSize, font) <= maxWidth
      ) {
        parts.push(chars.slice(0, -1).join(""));
        cur = carry + ch;
      } else {
        parts.push(cur);
        cur = ch;
      }
    } else {
      cur += ch;
    }
  }
  if (cur) {
    parts.push(cur);
  }
  return parts;
};

/**
 * 按最大宽度折行；保留原文里的换行。返回的每一行宽度都不超过 maxWidth（行首缩进本身比一行还宽时除外）。
 *
 * 普通文字：连续的空白当一个空格，行首行尾的空白去掉。
 * keepSpaces（代码）：空白原样保留——每段开头的缩进、中间的连续空格都不动，只有折行处的空白去掉；
 * 缩进加第一个词放不下时，连缩进一起按字硬断，缩进仍在行首。
 */
export const wrapText = (
  text: string,
  maxWidth: number,
  fontSize: number,
  font: FontKey,
  keepSpaces = false,
): string[] => {
  const out: string[] = [];
  for (const paragraph of text.replace(/\r\n?/g, "\n").split("\n")) {
    let line = "";
    /** 下一块前面要补的空白 */
    let space = "";
    /** 还没放下任何字：这一段开头的空白就是代码的缩进 */
    let fresh = true;
    for (const token of tokenize(paragraph)) {
      if (isSpaceToken(token)) {
        space = keepSpaces ? (line || fresh ? token : "") : line ? " " : "";
        continue;
      }
      const candidate = line + space + token;
      const indented = keepSpaces && fresh;
      space = "";
      fresh = false;
      if (textWidth(candidate, fontSize, font) <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) {
        out.push(line);
        line = "";
      }
      const start = indented ? candidate : token;
      if (textWidth(start, fontSize, font) <= maxWidth) {
        line = start;
      } else {
        const parts = breakWord(start, maxWidth, fontSize, font);
        out.push(...parts.slice(0, -1));
        line = parts[parts.length - 1] ?? "";
      }
    }
    out.push(line);
  }
  return out;
};

/** 最长的不可断开的一段（英文单词连同后面的标点、单个汉字……）有多宽：比它窄就只能把词拆开 */
export const longestWordWidth = (
  text: string,
  fontSize: number,
  font: FontKey,
) =>
  text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .flatMap(tokenize)
    .reduce(
      (m, t) =>
        isSpaceToken(t) ? m : Math.max(m, textWidth(t, fontSize, font)),
      0,
    );

/** 多行文字里最宽那一行的宽度 */
export const maxLineWidth = (
  lines: string[],
  fontSize: number,
  font: FontKey,
) => lines.reduce((m, l) => Math.max(m, textWidth(l, fontSize, font)), 0);
