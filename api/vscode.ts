/**
 * POST /api/vscode — 给白板上的 VS Code 元素要一个新的预览链接。
 *
 * 请求体：{ "accessKey": "<访问口令>" }
 * 成功：200 { url, expiresAt }
 * 失败：{ error, message }，401 = 访问口令不对（此时不会调用 OpenLabs）
 *
 * 流程：校验口令 → 机器没开就开，等到 started → code-server 没装就装 →
 * 没在跑就启动（文件锁保证只有一个）→ 申请 8080 端口的预览链接。
 * OpenLabs 客户端和安装脚本在 _lib/sandbox.ts（第 2 课的 code_* 工具也用它）。
 *
 * 安全：OPENLABS_TOKEN 只在后端使用；预览链接带临时口令，不写进日志。
 */
import {
  CS_PORT,
  HttpError,
  ensureCodeServer,
  ensureStarted,
  openlabs,
  sameSecret,
  toClientError,
} from "./_lib/sandbox.js";

/** 留几秒给返回响应，函数上限见 vercel.json 的 maxDuration（60 秒） */
const BUDGET_MS = 55_000;

const handle = async (request: Request) => {
  const deadline = Date.now() + BUDGET_MS;

  // 1. 访问口令：不对就直接拒绝，不碰 OpenLabs
  const expected = process.env.VSCODE_ACCESS_KEY;
  if (!expected) {
    throw new HttpError(500, "no_access_key", "服务器没有配置访问口令");
  }
  const body = await request.json().catch(() => ({}));
  const given = typeof body?.accessKey === "string" ? body.accessKey : "";
  if (!given || !sameSecret(given, expected)) {
    throw new HttpError(401, "bad_access_key", "访问口令不对");
  }

  // 2. 开机 → 3. code-server → 4. 预览链接
  await ensureStarted(deadline - 20_000);
  await ensureCodeServer();
  const { url, expiresAt } = await openlabs("POST", "/sandbox/preview", {
    port: CS_PORT,
  });
  return { url, expiresAt };
};

export async function POST(request: Request) {
  const startedAt = Date.now();
  try {
    const result = await handle(request);
    console.info(`[vscode] ok in ${Date.now() - startedAt}ms`);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const e = toClientError(error);
    // 只记状态码和错误类型，不记 token、口令和链接
    console.error(
      `[vscode] ${e.status} ${e.code} in ${Date.now() - startedAt}ms`,
    );
    return Response.json(
      { error: e.code, message: e.message },
      { status: e.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}
