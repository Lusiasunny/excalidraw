/**
 * /api/auth — 账号登录（网页 cookie）和插件的浏览器登录（OAuth 2.1）。路由见 _lib/auth-routes.ts。
 * 不记密码、令牌；日志里只有「谁授权给了哪类插件」。
 */
import { handleAuth } from "./_lib/auth-routes.js";
import { redisKv } from "./_lib/store.js";

const handle = async (request: Request) => {
  try {
    return await handleAuth(redisKv, request);
  } catch (error) {
    console.error("[auth] failed:", error instanceof Error ? error.name : "?");
    return Response.json(
      { error: "server_error", message: "登录服务暂时不可用" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
};

export { handle as GET, handle as POST };
