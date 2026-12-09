/**
 * 第 5 项方案用的两种模型客户端。密钥和 fetch 都由调用方传进来：这里不读环境变量、不读文件，
 * 出错信息里也不带密钥。没有密钥时调用方应该不创建客户端（SchemeContext 里留空），方案自己退回规则。
 *
 * - Jev（TypeSafe 的 System One）：默认经 Vercel AI Gateway 的 TypeSafe 兼容接口
 *   POST {base}/v1/systemone，模型 typesafe-ai/jev；也可以直连 TypeSafe（base https://api.typesafe.ai，
 *   模型 jev-latest）。问题类型是 noul（真假概率）/ choice（选一个键）/ score（有序档位）。
 * - 聊天模型：AI Gateway 的 OpenAI 兼容接口 POST {base}/chat/completions，温度 0。
 */
import type {
  AskStats,
  ChatAsk,
  ChatMessage,
  JevAnswer,
  JevAsk,
  JevQuestion,
} from "./types.js";

export const GATEWAY = "https://ai-gateway.vercel.sh";
export const JEV_GATEWAY_BASE = `${GATEWAY}/typesafe`;
export const JEV_GATEWAY_MODEL = "typesafe-ai/jev";
export const CHAT_BASE = `${GATEWAY}/v1`;

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

interface ClientOptions {
  key: string;
  base?: string;
  model?: string;
  fetchImpl?: FetchLike;
  /** 单次请求超时（毫秒），默认 30 秒 */
  timeoutMs?: number;
  /** 聊天模型：合并进请求的额外字段（例如智谱关掉思考），核心字段不会被它覆盖 */
  extra?: Record<string, unknown>;
}

/** 把接口的错误变成一句能看懂的话（不带密钥、不带请求内容） */
const describeError = async (res: Response, who: string) => {
  let detail = "";
  try {
    const body = (await res.json()) as {
      error?: { type?: string; message?: string } | string;
      message?: string;
    };
    const e = body.error;
    detail =
      typeof e === "string"
        ? e
        : [e?.type, e?.message ?? body.message].filter(Boolean).join("：");
  } catch {
    // 不是 JSON：只报状态码
  }
  const hint =
    res.status === 401 || res.status === 403
      ? "（密钥不对或没有权限）"
      : res.status === 402
      ? "（余额不足：AI Gateway 要先绑卡领免费额度，别家要先充值）"
      : res.status === 429
      ? "（请求太快或额度用完）"
      : "";
  return new Error(
    `${who} 返回 ${res.status}${hint}${
      detail ? `：${detail.slice(0, 200)}` : ""
    }`,
  );
};

const post = async (
  opts: ClientOptions,
  url: string,
  body: unknown,
  who: string,
) => {
  const doFetch = opts.fetchImpl ?? (fetch as FetchLike);
  const t0 = Date.now();
  const res = await doFetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${opts.key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
  });
  if (!res.ok) {
    throw await describeError(res, who);
  }
  return { json: (await res.json()) as any, ms: Date.now() - t0 };
};

const num = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

/** 从 usage 里取 token 数和费用（不同接口字段名不一样，都试一下） */
const usageOf = (json: any): Omit<AskStats, "ms" | "cached"> => {
  const u = json?.usage ?? {};
  const gw =
    json?.provider_metadata?.gateway ?? json?.providerMetadata?.gateway;
  return {
    inputTokens: num(u.input_tokens ?? u.prompt_tokens ?? u.inputTokens),
    outputTokens: num(u.output_tokens ?? u.completion_tokens ?? u.outputTokens),
    cost: num(Number(u.cost ?? gw?.cost ?? NaN)),
  };
};

/** Jev：一个 state + 一组有类型的问题，一次请求问完 */
export const jevClient = (opts: ClientOptions): JevAsk => {
  const base = (opts.base ?? JEV_GATEWAY_BASE).replace(/\/$/, "");
  const model = opts.model ?? JEV_GATEWAY_MODEL;
  return async (state: unknown, questions: Record<string, JevQuestion>) => {
    const { json, ms } = await post(
      opts,
      `${base}/v1/systemone`,
      { model, state, questions },
      "Jev",
    );
    const raw = (json?.answers ?? {}) as Record<string, any>;
    const answers: Record<string, JevAnswer> = {};
    for (const [key, q] of Object.entries(questions)) {
      const a = raw[key];
      if (!a) {
        throw new Error(`Jev 没有回答「${key}」`);
      }
      answers[key] = {
        type: q.type,
        noul: num(a.noul),
        choice: typeof a.choice === "string" ? a.choice : undefined,
        score: num(a.score),
        confidence: num(a.confidence),
        probabilities: a.probabilities ?? a.legend,
      };
    }
    return { answers, stats: { ms, cached: false, ...usageOf(json) } };
  };
};

/** 聊天模型：温度 0；json=true 时要求只回 JSON 对象 */
export const chatClient = (
  opts: ClientOptions & { model: string },
): ChatAsk => {
  const base = (opts.base ?? CHAT_BASE).replace(/\/$/, "");
  return async (messages: ChatMessage[], o = {}) => {
    const { json, ms } = await post(
      opts,
      `${base}/chat/completions`,
      {
        ...opts.extra,
        model: opts.model,
        messages,
        temperature: 0,
        max_tokens: o.maxTokens ?? 2000,
        ...(o.json ? { response_format: { type: "json_object" } } : {}),
      },
      "聊天模型",
    );
    const text = json?.choices?.[0]?.message?.content;
    if (typeof text !== "string") {
      throw new Error("聊天模型没有返回文字");
    }
    return { text, stats: { ms, cached: false, ...usageOf(json) } };
  };
};
