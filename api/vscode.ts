/**
 * POST /api/vscode — 白板上的 VS Code 元素用。
 *
 * 请求体：{ "accessKey": "<访问口令>", "action"?: "open" | "ping" | "stop", "idleMs"?: number }
 * - open（默认）：要一个新的预览链接。成功 200 { url, expiresAt }
 *   流程：校验口令 → 机器没开就开，等到 started → code-server 没装就装 →
 *   没在跑就启动（文件锁保证只有一个）→ 申请 8080 端口的预览链接。
 * - ping：页面上 VS Code 里有操作（idleMs = 那次操作发生在多久以前）。只记时间，不碰 OpenLabs。200 { ok }
 * - stop：页面上 VS Code 3 分钟没用了，请求关机。别处（别的页面的 VS Code、对话框或 MCP 跑代码）
 *   3 分钟内用过机器就不关。200 { stopped, reason? }，reason = in_use | not_running
 * 失败：{ error, message }，401 = 访问口令不对（此时不会调用 OpenLabs）
 *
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
  sandboxStatus,
  toClientError,
} from "./_lib/sandbox.js";
import { machineLastUse, markMachineUse } from "./_lib/store.js";

/** 留几秒给返回响应，函数上限见 vercel.json 的 maxDuration（60 秒） */
const BUDGET_MS = 55_000;

/** 多久没人用就可以关机。和页面上的 MACHINE_IDLE_MS（excalidraw-app/vscode/machineIdle.ts）一致 */
const MACHINE_IDLE_MS = 3 * 60_000;
/** 页面和服务器的计时差、请求在路上的时间 */
const IDLE_TOLERANCE_MS = 10_000;

const open = async () => {
  const deadline = Date.now() + BUDGET_MS;
  // 开机要 10–20 秒：先记一笔，免得别的页面这时请求关机
  await markMachineUse();
  await ensureStarted(deadline - 20_000);
  await ensureCodeServer();
  const { url, expiresAt } = await openlabs("POST", "/sandbox/preview", {
    port: CS_PORT,
  });
  return { url, expiresAt };
};

const stop = async () => {
  const idle = Date.now() - (await machineLastUse());
  if (idle < MACHINE_IDLE_MS - IDLE_TOLERANCE_MS) {
    return { stopped: false, reason: "in_use" };
  }
  const { state } = await sandboxStatus();
  if (state !== "started" && state !== "starting") {
    return { stopped: false, reason: "not_running" };
  }
  await openlabs("POST", "/sandbox/stop");
  return { stopped: true };
};

const handle = async (request: Request) => {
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

  const action = body?.action ?? "open";
  if (action === "ping") {
    const idleMs = Number(body?.idleMs);
    await markMachineUse(Number.isFinite(idleMs) ? idleMs : 0);
    return { action, result: { ok: true } };
  }
  if (action === "stop") {
    return { action, result: await stop() };
  }
  if (action !== "open") {
    throw new HttpError(400, "bad_action", "不认识的 action");
  }
  return { action, result: await open() };
};

export async function POST(request: Request) {
  const startedAt = Date.now();
  try {
    const { action, result } = await handle(request);
    const detail =
      "stopped" in result
        ? ` stopped=${result.stopped}${
            "reason" in result ? ` ${result.reason}` : ""
          }`
        : "";
    if (action !== "ping") {
      console.info(
        `[vscode] ${action} ok in ${Date.now() - startedAt}ms${detail}`,
      );
    }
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
