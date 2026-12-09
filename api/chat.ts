/**
 * POST /api/chat — 白板右下角的对话框。
 *
 * 请求体：{ password, boardId, messages: [{ role: "user" | "assistant", content }] }
 * 响应：text/event-stream，每条 data 是一个 AgentEvent（step / board / text / error / done）。
 *
 * 口令：CHAT_PASSWORD，没配就用第 1 课的访问口令 VSCODE_ACCESS_KEY（能开 VS Code 的人本来就能跑代码，
 * 信任边界相同）。两个都没配就不开放（503）。「同源检查不是锁」：不靠 Origin 判断，默认关门。
 * 口令不对 401，且不调用模型、不碰白板。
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
  modelConfig,
  runDialog,
} from "./_lib/agent.js";
import { sameSecret } from "./_lib/sandbox.js";

import type { AgentEvent } from "./_lib/agent.js";

/** 留几秒给收尾，函数上限见 vercel.json 的 maxDuration */
const BUDGET_MS = 100_000;
const NO_STORE = { "Cache-Control": "no-store" };

const bodySchema = z.object({
  password: z.string().max(200),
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
  const expected = process.env.CHAT_PASSWORD || process.env.VSCODE_ACCESS_KEY;
  if (!expected) {
    return fail(503, "chat_closed", "对话框没有开放（服务器没有配置口令）");
  }
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return fail(400, "bad_request", "请求格式不对");
  }
  const { password, boardId, messages } = parsed.data;
  if (!password || !sameSecret(password, expected)) {
    return fail(401, "bad_password", "口令不对");
  }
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
            : error instanceof Error && error.name === "TimeoutError"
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
