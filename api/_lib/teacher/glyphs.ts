/**
 * 板书汉字的笔画中线（技术方案 4.2 节）：备课完成、打开旧题时，只把这节课板书上要写的字一起返回，
 * 浏览器不下载整个字库（9574 字，5 MB）。数据由 scripts/build-hanzi-medians.mjs 从 hanzi-writer-data
 * （Make Me a Hanzi，Arphic 公共许可，许可证见 data/ARPHICPL.TXT）生成。
 *
 * 格式：{ "字": "x,y x,y|x,y ..." }，一笔一段，1024 见方、y 向上。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { Script } from "../../../board-core/lesson/script.js";

let cache: Record<string, string> | null = null;

const load = (): Record<string, string> => {
  if (cache) {
    return cache;
  }
  // 本机：和这个文件同目录；Vercel：vercel.json 的 includeFiles 把 data/ 一起打进函数
  const candidates = [
    () =>
      path.join(
        path.dirname(fileURLToPath(String(import.meta.url))),
        "data/hanzi-medians.json",
      ),
    () => path.join(process.cwd(), "api/_lib/teacher/data/hanzi-medians.json"),
  ];
  for (const file of candidates) {
    try {
      cache = JSON.parse(fs.readFileSync(file(), "utf8")) as Record<
        string,
        string
      >;
      return cache;
    } catch {
      // 换下一个位置
    }
  }
  console.error("[lesson] 找不到汉字笔画数据，板书退回手写字体");
  cache = {};
  return cache;
};

/** 板书上会写的文字：步骤标题、写的行（公式 $...$ 外面的部分）、答案 */
export const boardText = (script: Script) =>
  [
    ...script.steps.flatMap((s) => [
      s.title,
      ...s.beats.flatMap((b) => b.write),
    ]),
    ...Object.values(script.answers),
  ]
    .join("")
    .replace(/\$[^$]*\$/g, "");

export const glyphsFor = (text: string): Record<string, string> => {
  const data = load();
  const out: Record<string, string> = {};
  for (const ch of new Set(text)) {
    if (/[㐀-鿿]/.test(ch) && data[ch]) {
      out[ch] = data[ch];
    }
  }
  return out;
};
