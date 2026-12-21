/**
 * GET /api/board?id=main&since=<版本号> — 浏览器轮询白板。
 *
 * - 版本号没变：204（只读 1 条 Redis 命令）；
 * - 变了：200 { id, version, mode, items, fonts }，items 是排好版的条目，浏览器自己转成 Excalidraw 元素；
 *   fonts 是板上用到的自定义字体（第 7 项）的编号和最新版本地址，浏览器据此加载字体。
 * GET /api/board?id=main&image=<条目 id>&v=<sha> — 程序画的图（第 9 条，见 _lib/run-board.ts）。
 *   v 对得上才给（内容不变，浏览器永久缓存）；对不上回 404，浏览器下次拉到新白板再要。
 *
 * 第 8 条：要登录（cookie，见 _lib/accounts.ts），只给这个账号自己的白板（_lib/board-scope.ts）。
 * 没登录 401 { error: "login_required" }，页面据此请人登录、不显示白板内容。
 */
import { accountFromRequest } from "./_lib/accounts.js";
import { scopedStore, storageBoardId } from "./_lib/board-scope.js";
import { fontsForBoard, redisFontStore } from "./_lib/fonts.js";
import { readBoardImage } from "./_lib/run-board.js";
import { redisKv, redisStore } from "./_lib/store.js";

const BOARD_ID = /^[A-Za-z0-9_-]{1,64}$/;
const ITEM_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SHA = /^[0-9a-f]{64}$/;
const NO_STORE = { "Cache-Control": "no-store" };

const serveImage = async (boardId: string, itemId: string, v: string) => {
  if (!ITEM_ID.test(itemId) || !SHA.test(v)) {
    return Response.json(
      { error: "bad_image", message: "image 或 v 的格式不对" },
      { status: 400, headers: NO_STORE },
    );
  }
  const img = await readBoardImage(redisKv, boardId, itemId);
  if (!img || img.sha !== v) {
    return Response.json(
      { error: "image_not_found", message: "没有这张图（或已经换成新的了）" },
      { status: 404, headers: NO_STORE },
    );
  }
  return new Response(new Uint8Array(img.bytes), {
    headers: {
      "Content-Type": img.mime,
      "Cache-Control": "private, max-age=31536000, immutable",
    },
  });
};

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
    const account = await accountFromRequest(redisKv, request);
    if (!account) {
      return Response.json(
        { error: "login_required", message: "登录后才能看白板" },
        { status: 401, headers: NO_STORE },
      );
    }
    const image = url.searchParams.get("image");
    if (image !== null) {
      return await serveImage(
        storageBoardId(account, id),
        image,
        url.searchParams.get("v") ?? "",
      );
    }
    const store = scopedStore(redisStore, account);
    const version = await store.readVersion(id);
    if (version === since) {
      return new Response(null, { status: 204, headers: NO_STORE });
    }
    const board = await store.readBoard(id);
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
