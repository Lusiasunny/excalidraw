/**
 * /api/font — 第 7 项的自定义字体文件。
 *
 * - GET  /api/font?family=Sprout&v=2   下载某个版本。地址带版本号、内容永远不变，所以
 *   Cache-Control 设成一年 + immutable，CDN 和浏览器都缓存，几乎不回源。
 * - PUT  /api/font?upload=<令牌>         上传。令牌由 font_publish 发（10 分钟、只能用一次）；
 *   请求体就是字体文件本身（curl -X PUT --data-binary @file）。不需要 MCP 密钥：令牌就是许可。
 *
 * 校验和存储都在 _lib/fonts.ts。
 */
import { fail, serveFont, uploadFont } from "./_lib/font-http.js";
import { redisFontStore } from "./_lib/fonts.js";

import type { FontStore } from "./_lib/fonts.js";

const guarded =
  (fn: (request: Request, store: FontStore) => Promise<Response>) =>
  async (request: Request) => {
    try {
      return await fn(request, redisFontStore);
    } catch (error) {
      console.error(
        "[font] failed:",
        error instanceof Error ? error.message.slice(0, 200) : "",
      );
      return fail(503, "store_unavailable", "字体存储暂时不可用");
    }
  };

export const GET = guarded(serveFont);
export const PUT = guarded(uploadFont);
