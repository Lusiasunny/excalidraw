/**
 * POST /api/chat — 白板右下角的对话框。
 *
 * 请求体：{ boardId, messages: [{ role: "user" | "assistant", content }] }
 * 响应：text/event-stream，每条 data 是一个 AgentEvent（step / board / text / error / done）。
 *
 * 登录（第 7 条）：要账号登录的 cookie（_lib/accounts.ts），以前的访问口令不再管用。
 * 没登录 401，且不调用模型、不碰白板。只读写这个账号自己的白板（_lib/board-scope.ts）。
 *
 * 模型默认走 Vercel AI Gateway：部署后用 OIDC（不用存密钥），本地用 AI_GATEWAY_API_KEY。
 * 配了 MODEL_BASE_URL + MODEL_API_KEY 就改用那个 OpenAI 兼容的服务（见 modelConfig），模型名 CHAT_MODEL。
 * CHAT_MODEL 可以写逗号分隔的列表（例如 glm-4.7-flash,glm-4.5-flash）：前一个回 429 就换下一个。
 */
import { getVercelOidcToken } from "@vercel/oidc";
import { z } from "zod";

import {
  DEFAULT_MODEL,
  GatewayError,
  isTimeout,
  modelConfig,
  runDialog,
} from "./_lib/agent.js";
import { accountFromRequest } from "./_lib/accounts.js";
import { redisKv } from "./_lib/store.js";

import type { AgentEvent } from "./_lib/agent.js";

/** 留几秒给收尾，函数上限见 vercel.json 的 maxDuration */
const BUDGET_MS = 100_000;
const NO_STORE = { "Cache-Control": "no-store" };

const bodySchema = z.object({
  boardId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().min(1).max(4000),
      }),
    )
    .min(1)
    .max(20),
});

const fail = (status: number, error: string, message: string) =>
  Response.json({ error, message }, { status, headers: NO_STORE });

export async function POST(request: Request) {
  const deadline = Date.now() + BUDGET_MS;
  const account = await accountFromRequest(redisKv, request).catch(() => null);
  if (!account) {
    return fail(401, "login_required", "请先登录");
  }
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return fail(400, "bad_request", "请求格式不对");
  }
  const { boardId, messages } = parsed.data;
  const model = modelConfig(process.env, getVercelOidcToken);
  if (!model) {
    return fail(
      503,
      "model_not_configured",
      "对话框的模型服务没配好（有 MODEL_BASE_URL 但没有 MODEL_API_KEY，或 MODEL_EXTRA_BODY 不是 JSON 对象）",
    );
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (e: AgentEvent) =>
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
      const startedAt = Date.now();
      try {
        await runDialog({
          boardId,
          account,
          messages,
          emit,
          url: model.url,
          token: model.token,
          extra: model.extra,
          deadline,
          model: process.env.CHAT_MODEL || DEFAULT_MODEL,
        });
        console.info(`[chat] ok in ${Date.now() - startedAt}ms`);
      } catch (error) {
        const message =
          error instanceof GatewayError
            ? error.message
            : isTimeout(error)
            ? "模型响应超时，请再试一次"
            : "对话出错了，请再试一次";
        // 只记错误类型和状态，不记口令、不记对话内容
        console.error(
          `[chat] failed in ${Date.now() - startedAt}ms:`,
          error instanceof GatewayError
            ? `gateway ${error.status}`
            : error instanceof Error
            ? error.name
            : "?",
        );
        emit({ type: "error", message });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      ...NO_STORE,
      "Content-Type": "text/event-stream; charset=utf-8",
      "X-Accel-Buffering": "no",
    },
  });
}
