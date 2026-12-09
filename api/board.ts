/**
 * GET /api/board?id=main&since=<版本号> — 浏览器轮询白板。
 *
 * - 版本号没变：204（只读 1 条 Redis 命令）；
 * - 变了：200 { id, version, mode, items, fonts }，items 是排好版的条目，浏览器自己转成 Excalidraw 元素；
 *   fonts 是板上用到的自定义字体（第 7 项）的编号和最新版本地址，浏览器据此加载字体。
 *
 * 只读、不带密钥：白板内容本来就显示在公开页面上；写入只能走 /api/mcp（要密钥）或对话框（要口令）。
 */
import { fontsForBoard, redisFontStore } from "./_lib/fonts.js";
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
    // 字体信息查不到不影响看白板：字用默认字体先显示
    const fonts = await fontsForBoard(board, redisFontStore).catch(() => ({}));
    return Response.json({ ...board, fonts }, { headers: NO_STORE });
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
