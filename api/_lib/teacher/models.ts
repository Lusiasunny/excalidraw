/**
 * 讲题模块调模型：智谱的 OpenAI 兼容接口（MODEL_BASE_URL + MODEL_API_KEY，和对话框同一把钥匙）。
 *
 * 用哪个模型是按实测定的（《测试方案》第 3 节，12-14 收费模型对比）：
 * - 识题：glm-4.6v（收费，关思考）10 张照片全读对、中位 8 秒；不行再用免费的 glm-4.1v-thinking-flash。
 * - 解题：收费的 glm-4.6v（开思考，10/10，中位 24 秒）和免费的 glm-4.1v-thinking-flash（3 轮 30 次
 *   对 29 次，中位 14–18 秒）同时跑，以 glm-4.6v 为准，免费的只在它失败或太慢时用（全流程第 3 轮
 *   免费模型把 M1 的范围答反、验算查不出）。列表最后一个是「为准」的那个。不开思考的 4.5-air、4.7
 *   快但会做错（P4 凸透镜两个都错），不用来解题。
 * - 图程序、问答：快的收费模型（4.7 / 4.5-air 关思考），图程序有内核检查兜底。
 * 每一项都可以用环境变量改（逗号分隔，前一个 429 或出错就换下一个），不配就用这里的默认值。
 */

export interface ModelSpec {
  model: string;
  /** true 开思考、false 关思考、undefined 不传（免费思考模型本来就思考） */
  thinking?: boolean;
}

const parseList = (raw: string | undefined, def: ModelSpec[]): ModelSpec[] => {
  const list = (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const [model, t] = s.split(":");
      return {
        model,
        thinking: t === "on" ? true : t === "off" ? false : undefined,
      };
    });
  return list.length ? list : def;
};

/** 「换个老师」（第 21 页排队超过 30 秒）：备用的排到前面 */
export const rotate = <T>(list: T[], on?: boolean): T[] =>
  on && list.length > 1 ? [...list.slice(1), list[0]] : list;

export const MODELS = {
  recognize: () =>
    parseList(process.env.TEACHER_RECOGNIZE_MODELS, [
      { model: "glm-4.6v", thinking: false },
      { model: "glm-4.1v-thinking-flash" },
    ]),
  /** 同时跑的两个解题模型 */
  solve: () =>
    parseList(process.env.TEACHER_SOLVE_MODELS, [
      { model: "glm-4.1v-thinking-flash" },
      { model: "glm-4.6v", thinking: true },
    ]),
  figure: () =>
    parseList(process.env.TEACHER_FIGURE_MODELS, [
      { model: "glm-4.7", thinking: false },
      { model: "glm-4.5-air", thinking: false },
    ]),
  ask: () =>
    parseList(process.env.TEACHER_ASK_MODELS, [
      { model: "glm-4.5-air", thinking: false },
      { model: "glm-4.7-flash", thinking: false },
      { model: "glm-4.5-flash", thinking: false },
    ]),
};

export type Content =
  | string
  | (
      | { type: "text"; text: string }
      | { type: "image_url"; image_url: { url: string } }
    )[];

export interface Msg {
  role: "user" | "assistant" | "system";
  content: Content;
}

export interface CallResult {
  content: string;
  model: string;
  ms: number;
  usage?: Record<string, unknown>;
}

export class ModelError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export interface ModelEndpoint {
  url: string;
  key: string;
}

/** 讲题用的模型服务；没配（或只配了一半）返回 null，绝不退回到别家的凭据 */
export const teacherEndpoint = (env = process.env): ModelEndpoint | null => {
  const base = env.MODEL_BASE_URL?.trim();
  const key = env.MODEL_API_KEY?.trim();
  return base && key
    ? { url: `${base.replace(/\/+$/, "")}/chat/completions`, key }
    : null;
};

export type Fetch = typeof fetch;

/**
 * 调一个模型列表：前一个 429 / 5xx / 超时就换下一个；内容为空也换。
 * deadline 是整个请求的截止时间（函数有 maxDuration），每次调用的超时不超过它。
 */
export const callModels = async (
  ep: ModelEndpoint,
  specs: ModelSpec[],
  messages: Msg[],
  opts: {
    deadline: number;
    timeoutMs: number;
    maxTokens?: number;
    temperature?: number;
    fetchImpl?: Fetch;
    signal?: AbortSignal;
    /**
     * 给了就用流式读，边读边检查：返回一句原因就立刻停下（算这个模型失败）。
     * 用来尽早发现模型卡住、一直重复（实测 12-14 P3 免费模型把一行写了 100 遍，白等 60 多秒）。
     */
    guard?: (content: string, reasoning: string) => string | null;
  },
): Promise<CallResult> => {
  const doFetch = opts.fetchImpl ?? fetch;
  let lastErr: ModelError | null = null;
  for (const spec of specs) {
    const left = opts.deadline - Date.now();
    if (left < 3000 || opts.signal?.aborted) {
      break;
    }
    const body: Record<string, unknown> = {
      model: spec.model,
      messages,
      temperature: opts.temperature ?? 0.2,
      max_tokens: opts.maxTokens ?? 8192,
    };
    if (spec.thinking !== undefined) {
      body.thinking = { type: spec.thinking ? "enabled" : "disabled" };
    }
    if (opts.guard) {
      body.stream = true;
    }
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort();
    opts.signal?.addEventListener("abort", onAbort);
    const timer = setTimeout(
      () => ctrl.abort(),
      Math.min(opts.timeoutMs, left - 1000),
    );
    const t0 = Date.now();
    try {
      const r = await doFetch(ep.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${ep.key}`,
        },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (
        r.ok &&
        opts.guard &&
        r.body &&
        (r.headers.get("content-type") ?? "").includes("event-stream")
      ) {
        const got = await readStream(r.body, opts.guard);
        if (got.stopped) {
          ctrl.abort();
          lastErr = new ModelError(`${spec.model} ${got.stopped}`, 502);
          continue;
        }
        if (!got.content.trim()) {
          lastErr = new ModelError(`${spec.model} 回了空内容`, 502);
          continue;
        }
        return {
          content: got.content,
          model: spec.model,
          ms: Date.now() - t0,
          usage: got.usage,
        };
      }
      const j = (await r.json().catch(() => ({}))) as {
        choices?: { message?: { content?: string } }[];
        usage?: Record<string, unknown>;
        error?: { code?: string; message?: string };
      };
      if (!r.ok) {
        lastErr = new ModelError(
          `${spec.model} ${r.status} ${j.error?.code ?? ""}`.trim(),
          r.status,
        );
        continue;
      }
      const content = String(j.choices?.[0]?.message?.content ?? "");
      if (!content.trim()) {
        lastErr = new ModelError(`${spec.model} 回了空内容`, 502);
        continue;
      }
      return {
        content,
        model: spec.model,
        ms: Date.now() - t0,
        usage: j.usage,
      };
    } catch (e) {
      lastErr = new ModelError(
        `${spec.model} ${ctrl.signal.aborted ? "超时" : (e as Error).message}`,
        ctrl.signal.aborted ? 504 : 502,
      );
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
    }
  }
  throw lastErr ?? new ModelError("没有可用的模型（时间不够了）", 504);
};

/**
 * 同一个请求最多发两份，谁先成功用谁，另一份取消。
 * 第二份在 delayMs 后还没结果时发；第一份失败、而且 again(错误) 为真时马上发（不等 delayMs）。
 * 两份都失败就抛后失败的那个错误。
 */
export const hedged = <T>(
  run: (signal: AbortSignal) => Promise<T>,
  delayMs: number,
  again: (e: unknown) => boolean,
): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const ctrls: AbortController[] = [];
    let pending = 0;
    let done = false;
    const start = () => {
      const ctrl = new AbortController();
      ctrls.push(ctrl);
      pending++;
      run(ctrl.signal).then(
        (v) => {
          pending--;
          if (!done) {
            done = true;
            clearTimeout(timer);
            ctrls.forEach((c) => c !== ctrl && c.abort());
            resolve(v);
          }
        },
        (e) => {
          pending--;
          if (done) {
            return;
          }
          if (ctrls.length < 2 && again(e)) {
            start();
          } else if (!pending) {
            done = true;
            clearTimeout(timer);
            reject(e);
          }
        },
      );
    };
    start();
    // 回调都在 run 的结果出来之后才执行，那时 timer 已经有值
    const timer = setTimeout(() => {
      if (!done && ctrls.length < 2) {
        start();
      }
    }, delayMs);
  });

/** 读 OpenAI 兼容的流式响应（data: {...} 一行一个），每多 400 个字检查一次 guard */
const readStream = async (
  body: ReadableStream<Uint8Array>,
  guard: (content: string, reasoning: string) => string | null,
): Promise<{
  content: string;
  usage?: Record<string, unknown>;
  stopped?: string;
}> => {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let content = "";
  let reasoning = "";
  let usage: Record<string, unknown> | undefined;
  let checked = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) {
        continue;
      }
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") {
        continue;
      }
      try {
        const j = JSON.parse(data) as {
          choices?: {
            delta?: { content?: string; reasoning_content?: string };
          }[];
          usage?: Record<string, unknown>;
        };
        content += j.choices?.[0]?.delta?.content ?? "";
        reasoning += j.choices?.[0]?.delta?.reasoning_content ?? "";
        usage = j.usage ?? usage;
      } catch {
        // 坏的一行跳过
      }
    }
    if (content.length + reasoning.length - checked >= 400) {
      checked = content.length + reasoning.length;
      const why = guard(content, reasoning);
      if (why) {
        await reader.cancel().catch(() => {});
        return { content, usage, stopped: why };
      }
    }
  }
  return { content, usage };
};
