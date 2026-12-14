#!/usr/bin/env node
/**
 * 把 hanzi-writer-data（Make Me a Hanzi 的笔画数据，Arphic 公共许可）压成讲题用的「笔画中线」文件：
 *   node scripts/build-hanzi-medians.mjs <hanzi-writer-data 包目录>
 * 输出 api/_lib/teacher/data/hanzi-medians.json：{ "字": "x,y x,y|x,y ...", ... }
 * 只留中线（medians，一笔一条折线，整数坐标，1024 见方、y 向上），不要轮廓，体积约为原包的十分之一。
 * 备课完成时，服务端只取这节课用到的字一起返回（技术方案 4.2 节），浏览器不下载整个字库。
 * 许可证原文复制到同目录的 ARPHICPL.TXT。
 */
import fs from "node:fs";
import path from "node:path";

const src = process.argv[2];
if (!src) {
  console.error(
    "用法：node scripts/build-hanzi-medians.mjs <hanzi-writer-data 目录>",
  );
  process.exit(2);
}
const out = path.resolve("api/_lib/teacher/data");
fs.mkdirSync(out, { recursive: true });
const data = {};
for (const f of fs.readdirSync(src).sort()) {
  const ch = f.replace(/\.json$/, "");
  if (!f.endsWith(".json") || [...ch].length !== 1 || f === "package.json") {
    continue;
  }
  const j = JSON.parse(fs.readFileSync(path.join(src, f), "utf8"));
  if (!Array.isArray(j.medians)) {
    continue;
  }
  data[ch] = j.medians
    .map((m) =>
      m.map(([x, y]) => `${Math.round(x)},${Math.round(y)}`).join(" "),
    )
    .join("|");
}
fs.writeFileSync(path.join(out, "hanzi-medians.json"), JSON.stringify(data));
fs.copyFileSync(path.join(src, "ARPHICPL.TXT"), path.join(out, "ARPHICPL.TXT"));
console.log(
  `${Object.keys(data).length} 字 → ${(
    fs.statSync(path.join(out, "hanzi-medians.json")).size / 1e6
  ).toFixed(2)} MB`,
);
