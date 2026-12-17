/**
 * 把整理好的鸿雷板书（Honglei Board，含补上的数理符号）存进 Upstash，给 /api/lesson?op=font 切小包用。
 * 整个字体不进 Git（仓库是公开的，鸿雷的授权还没核实）：只存在 Upstash，学生只拿到每道题用到的字。
 *
 *   node --env-file=<含 KV_REST_API_URL / KV_REST_API_TOKEN 的 600 文件> \
 *     node_modules/vite-node/vite-node.mjs scripts/teacher-font-upload.ts <honglei-board.woff2>
 *
 * 分块存（Upstash 一次请求 ≤ 1 MB）：teacher:font:hb:<版本>:meta 和 :0 :1 …；同一个版本只写一次（NX）。
 */
/* eslint-disable no-console */
import { createHash } from "node:crypto";
import fs from "node:fs";

import { Redis } from "@upstash/redis";

import {
  BOARD_FONT_VERSION,
  FONT_CHUNK_BYTES,
  fontKey,
} from "../api/_lib/teacher/fontpack.js";

const file = process.argv.slice(2).filter((a) => a !== "--")[0];
if (!file || !process.env.KV_REST_API_URL || !process.env.KV_REST_API_TOKEN) {
  console.error("用法见文件头");
  process.exit(2);
}
const bytes = fs.readFileSync(file);
const sha256 = createHash("sha256").update(bytes).digest("hex");
const redis = new Redis({
  url: process.env.KV_REST_API_URL,
  token: process.env.KV_REST_API_TOKEN,
  automaticDeserialization: false,
});
const old = await redis.get(fontKey("meta"));
if (old) {
  console.log(
    `版本 ${BOARD_FONT_VERSION} 已经有了：${String(old).slice(0, 120)}`,
  );
  process.exit(0);
}
const n = Math.ceil(bytes.length / FONT_CHUNK_BYTES);
for (let i = 0; i < n; i++) {
  const part = bytes.subarray(i * FONT_CHUNK_BYTES, (i + 1) * FONT_CHUNK_BYTES);
  await redis.set(fontKey(String(i)), part.toString("base64"), { nx: true });
  console.log(`块 ${i + 1}/${n}：${part.length} 字节`);
}
await redis.set(
  fontKey("meta"),
  JSON.stringify({ n, bytes: bytes.length, sha256, at: Date.now() }),
  { nx: true },
);
console.log(
  `存好了：版本 ${BOARD_FONT_VERSION}，${
    bytes.length
  } 字节，${n} 块，sha256 ${sha256.slice(0, 12)}…`,
);
