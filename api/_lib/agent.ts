/**
 * 对话框背后的 agent：模型（默认经 Vercel AI Gateway，也可以换成任何 OpenAI 兼容的服务，见 modelConfig）
 * + 进程内连接的白板 MCP 服务器。
 *
 * - 工具、参数检查、hooks 和 /api/mcp 完全是同一份（registerBoardTools），客户端名记为 dialog。
 * - 省轮次：白板摘要直接放进提示词（不用先 board_read）；board_write 写完服务器自动排版
 *   （不用再 board_layout）；不开思考模式。
 * - 每一步都通过 emit 推给浏览器：调了什么工具、白板版本变了（浏览器马上拉新白板）、最后的回复。
 * - 模型默认会写 Markdown，回复要纯文本：提示词里要求，最后再清一遍 ** # ` 这些符号。
 */
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";

import { boardSummary } from "./board-ops.js";
import { scopedStore } from "./board-scope.js";
import { SERVER_INFO, registerBoardTools } from "./server.js";
import { redisStore } from "./store.js";

import type { Store } from "./store.js";
import type { ChatEvent } from "../../board-core/types.js";

export const GATEWAY_URL = "https://ai-gateway.vercel.sh/v1/chat/completions";
export const DEFAULT_MODEL = "anthropic/claude-haiku-5.5";
export const MAX_STEPS = 12;
/** 模型回 429 时最多再试几次；每次等 Retry-After（最多 5 秒），没有就等 1.5 秒、3 秒 */
export const RETRY_429 = 2;
/** 剩下的时间不到这么多就不再试，留给模型真正干活 */
const RETRY_MIN_LEFT_MS = 15_000;
/**
 * 列表里还有下一个模型时，一次请求最多等这么久。收费小模型一轮一般 10～20 秒，
 * 偶尔会卡住不回（12-10 正式站出过一次，等满 100 秒才报超时）：卡住就换下一个，别把时间耗光
 */
export const REQUEST_TIMEOUT_MS = 45_000;
/** AbortSignal.timeout 取消的请求抛 DOMException（名字是 TimeoutError）；不用 instanceof，不同运行环境的 DOMException 不一定算 Error */
export const isTimeout = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  (error as { name?: unknown }).name === "TimeoutError";
const retryDelay = (res: Response, retry: number) => {
  const after = Number(res.headers.get("retry-after"));
  return Number.isFinite(after) && after > 0
    ? Math.min(after, 5) * 1000
    : 1500 * retry;
};
const TOOL_RESULT_CHARS = 6000;

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export type AgentEvent = ChatEvent;

interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

type ModelMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export class GatewayError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const systemPrompt = (boardId: string, summary: string) =>
  `你是白板助手。用户在一块 Excalidraw 白板（boardId: ${boardId}）旁边和你对话，你用工具改这块白板。

怎么画：
- board_write 写条目：heading 标题、text 段落、list 列表、note 便签、box 方框、code 代码块、arrow 箭头。
- 位置由服务器排版，不要给坐标，layout 一般不用填（默认 document）；有箭头时不要用 grid（网格的箭头是直线，会穿过别的框）。尽量一次 board_write 写完所有条目和箭头（箭头可以连同一次写入里的新条目）。
- 讲解、介绍、「写到白板上」这类请求，四样都要有：① 一个 heading 标题；② 一段 text 说明（一两句讲清这个主题）；③ 要点画成 box；④ 用 arrow 连出 box 之间的关系（谁调用谁、谁接着谁、谁把结果交给谁）。不要只放几个孤立的方框。
  例：「把浏览器打开网页的三步写到白板上」→ 一次 board_write，items 是
  [{"id":"web-title","type":"heading","text":"浏览器打开网页的三步"},{"id":"web-intro","type":"text","text":"输入网址后，浏览器先找到服务器，再取回网页，最后把它画到屏幕上。"},{"id":"web-dns","type":"box","text":"查地址\\nDNS 把域名换成 IP"},{"id":"web-http","type":"box","text":"取网页\\n向服务器发 HTTP 请求"},{"id":"web-render","type":"box","text":"画页面\\n解析 HTML 和 CSS"},{"id":"web-a1","type":"arrow","from":"web-dns","to":"web-http","label":"IP 地址"},{"id":"web-a2","type":"arrow","from":"web-http","to":"web-render","label":"HTML"}]
  照这个结构写，内容换成用户问的主题。
- 流程、步骤、调用关系画成 box + arrow；补充说明用 note，并用 near 指向它解释的条目。
- 函数图像、几何图、电路图用 figure，不要用方框和箭头去拼。例：「画 y = x² 在 -3 到 3 的图像」→
  [{"id":"fig-x2-title","type":"heading","text":"y = x² 的图像","level":2},{"id":"fig-x2","type":"figure","program":"坐标系 x=-3..3 y=-1..9\n曲线 y=x^2 x=-3..3"}]
  电路图的 program 开头一定是「模板 电路」，例如 "模板 电路 串联 电源=U 开关=S 电阻=R1 电流表=A"。
  图程序的写法见 board_write 的 program 参数；工具说图程序有错时照着改了再写，不要原样再交一次。
- id 规则：用户要画新的东西（「画一个……」「再画」「新增」「另外加」），一律用白板上还没有的新 id（按内容起名，如 fig-x2-plus5），不要覆盖已有条目。
  只有用户明确说改、换、更新某个已有条目时，才用它原来的 id 再写一次。删除用 board_delete。不要动用户没提到的条目。
- 白板上的变化只能通过调用工具完成。没有调用工具，就不能说「已画好 / 已新增 / 已更新」。
- 用户要写代码、跑代码时用 code_write / code_run（文件在云端机器的 ~/project 里，VS Code 里能看到）。
  code_run 跑完，结果会自动变成一张卡片放在白板上 VS Code 旁边（id vscode-run），程序画的图片也会自动放上去；
  不要再用 board_write 把输出抄一遍。用户明确要便签时再写 note，near 写 vscode-run。

白板现在的内容（每行一个条目：id 类型 文字 @位置）：
${summary}

回复：用一两句简短的中文纯文本说你做了什么。不要用 Markdown（不要 **、#、反引号、列表符号）。`;

/**
 * 模型给的工具参数（JSON 文本）→ 对象。
 * 小模型常在字符串里直接换行（图程序、代码），JSON 不允许：先把字符串里的换行、制表符转义了再试。
 * 还是不合法就返回 error，告诉模型哪里不对（12-21 正式站：参数解析失败被当成空参数，模型只看到
 * 「items 缺了」，连着重试 11 次都一样）。
 */
export const parseToolArgs = (
  raw: string | undefined,
): { args: Record<string, unknown> } | { error: string } => {
  const text = (raw ?? "").trim() || "{}";
  const asObject = (s: string) => {
    const v = JSON.parse(s);
    if (!v || typeof v !== "object" || Array.isArray(v)) {
      throw new Error("not an object");
    }
    return v as Record<string, unknown>;
  };
  try {
    return { args: asObject(text) };
  } catch {
    // 下面试着修
  }
  let fixed = "";
  let inString = false;
  let escaped = false;
  for (const ch of text) {
    if (inString && !escaped && (ch === "\n" || ch === "\r" || ch === "\t")) {
      fixed += ch === "\n" ? "\\n" : ch === "\r" ? "\\r" : "\\t";
      continue;
    }
    if (inString && ch === "\\" && !escaped) {
      escaped = true;
      fixed += ch;
      continue;
    }
    if (ch === '"' && !escaped) {
      inString = !inString;
    }
    escaped = false;
    fixed += ch;
  }
  try {
    return { args: asObject(fixed) };
  } catch (e) {
    return {
      error: `工具参数不是合法的 JSON（${
        e instanceof Error ? e.message.slice(0, 80) : "解析失败"
      }），没有执行。参数开头是：${text.slice(
        0,
        120,
      )}。字符串里的换行写成 \\n、双引号写成 \\"，整个参数是一个 JSON 对象，再调一次`,
    };
  }
};

/** 模型偶尔还是会写 Markdown：去掉加粗、标题、代码标记和列表符号 */
export const plainText = (s: string) =>
  s
    .replace(/```[a-z]*\n?/gi, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*]\s+/gm, "")
    .trim();

/** 进程内连上同一个白板服务器 */
export const connectBoard = async (store: Store, account?: string | null) => {
  const server = new McpServer(SERVER_INFO);
  registerBoardTools(server, {
    store,
    client: "dialog",
    ...(account !== undefined ? { account } : {}),
  });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "dialog", version: "1.0.0" });
  await client.connect(clientSide);
  return client;
};

const gatewayError = (status: number, body: string) => {
  if (status === 401) {
    return new GatewayError(status, "服务器连不上模型服务（认证失败）");
  }
  if (status === 402 || status === 403) {
    return new GatewayError(
      status,
      /customer_verification|credit card|verification/i.test(body)
        ? "AI Gateway 的免费额度还没解锁（Vercel 团队需要先绑定银行卡）"
        : "模型服务额度不足或没有权限",
    );
  }
  if (status === 429) {
    return new GatewayError(status, "模型请求太频繁，稍后再试");
  }
  return new GatewayError(status, `模型服务暂时不可用（${status}）`);
};

/**
 * MODEL_EXTRA_BODY：合并进每次请求的额外字段（JSON 对象），
 * 例如智谱关掉思考 {"thinking":{"type":"disabled"}}。没配是 {}，不是 JSON 对象返回 null。
 */
export const extraBody = (
  raw: string | undefined,
): Record<string, unknown> | null => {
  if (!raw?.trim()) {
    return {};
  }
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value)
      ? value
      : null;
  } catch {
    return null;
  }
};

/**
 * 用哪个模型服务（都是 OpenAI 兼容的 /chat/completions）：
 * - 默认 Vercel AI Gateway：部署后用 OIDC 令牌，本地用 AI_GATEWAY_API_KEY；
 * - 配了 MODEL_BASE_URL（例如 https://open.bigmodel.cn/api/paas/v4）就改用它，密钥必须放 MODEL_API_KEY。
 *   只配了地址没配密钥返回 null（不开放），绝不把 Vercel 的 OIDC 令牌发给别家。
 * - MODEL_EXTRA_BODY 写错（不是 JSON 对象）也返回 null。
 */
export const modelConfig = (
  env: Record<string, string | undefined>,
  oidc: () => Promise<string>,
): {
  url: string;
  token: () => Promise<string>;
  extra: Record<string, unknown>;
} | null => {
  const extra = extraBody(env.MODEL_EXTRA_BODY);
  if (!extra) {
    return null;
  }
  const base = env.MODEL_BASE_URL?.trim();
  if (base) {
    const key = env.MODEL_API_KEY?.trim();
    return key
      ? {
          url: `${base.replace(/\/+$/, "")}/chat/completions`,
          token: async () => key,
          extra,
        }
      : null;
  }
  return {
    url: GATEWAY_URL,
    token: async () => env.AI_GATEWAY_API_KEY || (await oidc()),
    extra,
  };
};

export interface RunDialogOptions {
  boardId: string;
  /** 第 8 条：登录的账号，只读写这个账号的白板（board-scope.ts）；不给 = 主人（测试） */
  account?: string | null;
  messages: ChatMessage[];
  emit: (e: AgentEvent) => void;
  /** 模型服务的 /chat/completions 地址，默认 AI Gateway */
  url?: string;
  /** 模型服务的认证（见 modelConfig） */
  token: () => Promise<string>;
  /** 合并进请求的额外字段（见 extraBody）；模型名、消息、工具等核心字段不会被它覆盖 */
  extra?: Record<string, unknown>;
  deadline: number;
  /**
   * 模型名；可以写成逗号分隔的列表（例如 "glm-4.7-flash,glm-4.5-flash"）：
   * 前一个回 429 就立刻换下一个，并在这次对话里一直用它；最后一个才按 Retry-After 等一等再试。
   * 还没执行过工具时，前一个超过 requestTimeoutMs 不回也换下一个
   */
  model?: string;
  /** 列表里还有下一个模型时，一次请求最多等多久（毫秒），默认 REQUEST_TIMEOUT_MS；测试里调小 */
  requestTimeoutMs?: number;
  store?: Store;
  fetchImpl?: typeof fetch;
}

/**
 * 模型的回复像是在说「白板已经改好了」（12-22 正式站：说「新增」，模型一个工具都没调，
 * 却回「已在白板上新增了……」，连着两次）。只用来决定要不要提醒它一次。
 */
export const claimsBoardChange = (text: string) =>
  /(已|已经|好了|完成)/.test(text) &&
  /(新增|添加|加上|加了|画|写|放|更新|改|删|替换|覆盖)/.test(text);

/** 没调工具却说改好了：提醒一次，让它真的去改或者如实说 */
export const NO_TOOL_NUDGE =
  "（系统提示）你这一轮没有调用任何工具，白板上什么都没有变。如果用户要画、新增或修改，请现在调用 board_write（新内容用白板上还没有的新 id）；如果确实不需要改白板，就如实回答，不要说已经画好或新增了。";

/** 同一个调用（工具名 + 参数）失败过，再原样交一次也不会成功 */
const callKey = (name: string, args: Record<string, unknown>) => {
  const { boardId: _boardId, ...rest } = args;
  return `${name} ${JSON.stringify(rest)}`;
};

/** 原样重交被拦下时给模型的说明 */
export const SAME_FAILED_CALL =
  "没有执行：这次的参数和前面失败的那次一模一样，再交一次还是同样的错误。照着上面的错误说明改了再写；改不了就别再调这个工具，如实告诉用户哪里画不了。";

/** "a, b" → ["a", "b"]；空的就用默认模型 */
export const modelList = (raw: string | undefined) => {
  const names = (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return names.length ? names : [DEFAULT_MODEL];
};

export const runDialog = async (opts: RunDialogOptions) => {
  const startedAt = Date.now();
  const store = opts.store ?? redisStore;
  const models = modelList(opts.model);
  const requestTimeout = opts.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  let current = 0;
  const doFetch = opts.fetchImpl ?? fetch;
  const client = await connectBoard(store, opts.account);
  let steps = 0;
  /** 这次对话里有没有工具真的执行成功（board_read 不算） */
  let acted = false;
  /** 没调工具却说改好了，已经提醒过一次 */
  let nudged = false;
  /** 失败过的调用（工具名 + 参数）；原样再交就不执行（12-22 正式站：同一段错的图程序连交 9 次） */
  const failedCalls = new Set<string>();
  let repeatedFailures = 0;
  let lastError = "";
  try {
    const { tools } = await client.listTools();
    const modelTools = tools.map((t) => ({
      type: "function" as const,
      function: {
        name: t.name,
        description: t.description ?? "",
        parameters: t.inputSchema,
      },
    }));
    const board = await scopedStore(store, opts.account).readBoard(
      opts.boardId,
    );
    const history: ModelMessage[] = [
      {
        role: "system",
        content: systemPrompt(opts.boardId, boardSummary(board)),
      },
      ...opts.messages.map(
        (m) => ({ role: m.role, content: m.content } as ModelMessage),
      ),
    ];

    const timeLeft = () => opts.deadline - Date.now();
    // 列表里还有下一个模型时，一次请求最多等 requestTimeoutMs，超时好换下一个；最后一个模型可以用完剩下的时间
    const request = async () =>
      doFetch(opts.url ?? GATEWAY_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${await opts.token()}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ...opts.extra,
          model: models[current],
          messages: history,
          tools: modelTools,
          max_tokens: 4000,
          temperature: 0.2,
        }),
        signal: AbortSignal.timeout(
          Math.max(
            5_000,
            current < models.length - 1
              ? Math.min(requestTimeout, timeLeft())
              : timeLeft(),
          ),
        ),
      });
    /** 发一次请求；还没执行过工具时超时就换下一个模型（剩的时间够的话）。执行过工具后的超时在下面收尾 */
    const send = async (): Promise<Response> => {
      for (;;) {
        try {
          return await request();
        } catch (error) {
          if (
            !isTimeout(error) ||
            steps > 0 ||
            current >= models.length - 1 ||
            timeLeft() < RETRY_MIN_LEFT_MS
          ) {
            throw error;
          }
          current++;
        }
      }
    };

    for (;;) {
      if (Date.now() > opts.deadline) {
        opts.emit({
          type: "text",
          text: "这次花的时间太长，先停在这里。白板上已经完成的部分都保留了。",
        });
        break;
      }
      let res: Response;
      try {
        res = await send();
        // 列表里还有别的模型：429 就立刻换下一个，不等
        while (res.status === 429 && current < models.length - 1) {
          await res.body?.cancel().catch(() => undefined);
          current++;
          res = await send();
        }
        // 429 多半是模型服务一时太忙（免费模型常见），过一两秒就好：时间够就再试，最多两次
        for (let retry = 1; res.status === 429 && retry <= RETRY_429; retry++) {
          const wait = retryDelay(res, retry);
          if (timeLeft() < wait + RETRY_MIN_LEFT_MS) {
            break;
          }
          await res.body?.cancel().catch(() => undefined);
          await new Promise((r) => setTimeout(r, wait));
          res = await send();
        }
      } catch (error) {
        if (isTimeout(error) && steps > 0) {
          // 工具已经跑过了（白板多半已经改好），只是模型迟迟不回下一轮：停下来说明，不当成失败
          opts.emit({
            type: "text",
            text: "模型这会儿回得太慢，先停在这里。上面列出的工具都已经执行完，白板上的改动都保留了。",
          });
          break;
        }
        throw error;
      }
      if (res.status === 429 && steps > 0) {
        // 工具已经跑过了（白板多半已经改好），只是下一轮要不到模型：停下来说明，不当成失败
        await res.body?.cancel().catch(() => undefined);
        opts.emit({
          type: "text",
          text: "模型这会儿太忙，先停在这里。上面列出的工具都已经执行完，白板上的改动都保留了。",
        });
        break;
      }
      if (!res.ok) {
        throw gatewayError(res.status, await res.text().catch(() => ""));
      }
      const data = (await res.json()) as {
        choices?: Array<{
          message?: { content?: string | null; tool_calls?: ToolCall[] };
        }>;
      };
      const message = data.choices?.[0]?.message ?? {};
      const calls = message.tool_calls ?? [];
      if (!calls.length) {
        const reply = plainText(message.content ?? "");
        if (!acted && !nudged && claimsBoardChange(reply)) {
          nudged = true;
          history.push({ role: "assistant", content: message.content ?? "" });
          history.push({ role: "user", content: NO_TOOL_NUDGE });
          continue;
        }
        opts.emit({ type: "text", text: reply || "好了。" });
        break;
      }
      if (steps >= MAX_STEPS) {
        opts.emit({
          type: "text",
          text: `已经用了 ${MAX_STEPS} 步工具，先停在这里。白板上已经完成的部分都保留了。`,
        });
        break;
      }
      steps++;
      history.push({
        role: "assistant",
        content: message.content ?? null,
        tool_calls: calls,
      });
      for (const call of calls) {
        const t0 = Date.now();
        const parsed = parseToolArgs(call.function.arguments);
        const args = "args" in parsed ? parsed.args : {};
        // 对话框只改它旁边这块白板；跑代码的结果也放到这块白板上（第 9 条）
        if (
          "boardId" in args ||
          call.function.name.startsWith("board_") ||
          call.function.name === "code_run" ||
          call.function.name === "code_run_status"
        ) {
          args.boardId = opts.boardId;
        }
        const key = callKey(call.function.name, args);
        const repeat = !("error" in parsed) && failedCalls.has(key);
        if (repeat) {
          repeatedFailures++;
        }
        // 参数修不好：不调工具，把原因直接告诉模型；和失败过的一模一样：也不调
        const result =
          "error" in parsed
            ? { content: [{ text: parsed.error }], isError: true }
            : repeat
            ? { content: [{ text: SAME_FAILED_CALL }], isError: true }
            : ((await client.callTool({
                name: call.function.name,
                arguments: args,
              })) as {
                content: Array<{ text?: string }>;
                isError?: boolean;
              });
        const text = result.content.map((c) => c.text ?? "").join("");
        const ok = !result.isError;
        if (ok && call.function.name !== "board_read") {
          acted = true;
        }
        if (!ok && !repeat && !("error" in parsed)) {
          failedCalls.add(key);
          lastError = text;
        }
        opts.emit({
          type: "step",
          tool: call.function.name,
          ok,
          ms: Date.now() - t0,
          ...(ok ? {} : { note: text.slice(0, 200) }),
        });
        const writesBoard =
          (call.function.name.startsWith("board_") &&
            call.function.name !== "board_read") ||
          call.function.name.startsWith("code_run");
        if (ok && writesBoard) {
          try {
            const parsedText = JSON.parse(text);
            // board_* 的版本号在最外层，code_run 的在 board 里
            const version = parsedText.board?.version ?? parsedText.version;
            if (typeof version === "number") {
              opts.emit({ type: "board", version });
            }
          } catch {
            // 不是 JSON 就不推版本，浏览器靠轮询
          }
        }
        history.push({
          role: "tool",
          tool_call_id: call.id,
          content:
            text.length > TOOL_RESULT_CHARS
              ? `${text.slice(0, TOOL_RESULT_CHARS)}…（截断）`
              : text,
        });
      }
      // 提醒过还原样再交：它改不出来了，别把时间耗光，直接告诉用户卡在哪
      if (repeatedFailures >= 2) {
        opts.emit({
          type: "text",
          text: `这次没做成：模型反复交同一份有错的内容。错误是：${lastError
            .replace(/^没有写入，请改正后重试：/, "")
            .slice(0, 160)}。可以换个说法再试一次。${
            acted ? "白板上已经完成的部分都保留了。" : ""
          }`,
        });
        break;
      }
    }
  } finally {
    await client.close().catch(() => undefined);
  }
  opts.emit({
    type: "done",
    ms: Date.now() - startedAt,
    steps,
    model: models[current],
  });
};
