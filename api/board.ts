/**
 * GET /api/board?id=main&since=<版本号> — 浏览器轮询白板。
 *
 * - 版本号没变：204（只读 1 条 Redis 命令）；
 * - 变了：200 { id, version, mode, items }，items 是排好版的条目，浏览器自己转成 Excalidraw 元素。
 *
 * 只读、不带密钥：白板内容本来就显示在公开页面上；写入只能走 /api/mcp（要密钥）或对话框（要口令）。
 */
import { redisStore } from "./_lib/store.js";

const BOARD_ID = /^[A-Za-z0-9_-]{1,64}$/;
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  const url = new URL(request.url);
  const id = url.searchParams.get("id") ?? "";
  if (!BOARD_ID.test(id)) {
    return Response.json(
      { error: "bad_board_id", message: "id 只能用字母、数字、_、-" },
      { status: 400, headers: NO_STORE },
    );
  }
  const since = Number(url.searchParams.get("since") ?? "-1");
  try {
    const version = await redisStore.readVersion(id);
    if (version === since) {
      return new Response(null, { status: 204, headers: NO_STORE });
    }
    const board = await redisStore.readBoard(id);
    return Response.json(board, { headers: NO_STORE });
  } catch (error) {
    console.error(
      "[board] read failed:",
      error instanceof Error ? error.message.slice(0, 200) : "",
    );
    return Response.json(
      { error: "store_unavailable", message: "白板存储暂时不可用" },
      { status: 503, headers: NO_STORE },
    );
  }
}
