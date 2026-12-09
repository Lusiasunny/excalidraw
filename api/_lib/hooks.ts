/**
 * 服务端 hooks：每个工具调用都经过 withHooks。
 *
 * - 调用前的闸门策略写在这里（目前只有 code_run 的 CPU 闸门）。闸门的采样放在 code_run 那一次
 *   exec 里执行（省一次往返），但阈值、窗口长度这些「策略」只在这里定义，exec 只负责「机制」。
 * - 调用后记账：{时间, 工具, 客户端, ok|error|blocked, 耗时, 原因, 参数摘要}。
 *   不记密钥、不记文件内容（只记长度）、不记预览链接。同步写，函数提前结束也不丢。
 *
 * MCP（api/mcp.ts）和对话框（api/chat.ts，进程内连接）走同一个服务器工厂，所以规则只有这一份。
 */
import { HttpError, toClientError } from "./sandbox.js";
import { ConflictError } from "./store.js";

import type { RunRecord, Store } from "./store.js";
import type { ZodType, infer as zInfer } from "zod";

/** code_run 的 CPU 闸门：采样 0.25 秒，整台机器（容器配额）忙于 85% 就拒绝 */
export const CPU_GATE = { windowSec: 0.25, maxBusyPct: 85 } as const;

/** 被闸门拦下：告诉模型为什么、怎么办 */
export class BlockedError extends Error {}

/** 参数不对、路径越界等：原样把说明给模型看 */
export class ToolError extends Error {}

export interface ToolResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

const MAX_ARG_STRING = 60;
const MAX_ARGS_SUMMARY = 300;

/** 参数摘要：长字符串截断，文件内容只记长度，条目只记数量和 id */
export const summarizeArgs = (args: unknown): string => {
  const walk = (v: unknown, key = ""): unknown => {
    if (typeof v === "string") {
      if (key === "content") {
        return `<${v.length} 字符>`;
      }
      return v.length > MAX_ARG_STRING ? `${v.slice(0, MAX_ARG_STRING)}…` : v;
    }
    if (Array.isArray(v)) {
      if (key === "items" && v.every((x) => x && typeof x === "object")) {
        const ids = v.map((x) => (x as { id?: unknown }).id).slice(0, 12);
        return `<${v.length} 个条目: ${ids.join(",")}${
          v.length > 12 ? ",…" : ""
        }>`;
      }
      return v.slice(0, 12).map((x) => walk(x));
    }
    if (v && typeof v === "object") {
      return Object.fromEntries(
        Object.entries(v).map(([k, x]) => [k, walk(x, k)]),
      );
    }
    return v;
  };
  const s = JSON.stringify(walk(args ?? {}));
  return s.length > MAX_ARGS_SUMMARY ? `${s.slice(0, MAX_ARGS_SUMMARY)}…` : s;
};

/** 给模型看的错误说明。不认识的错误只说「内部错误」，细节进服务器日志（不含密钥） */
export const describeError = (error: unknown): string => {
  if (error instanceof ToolError || error instanceof ConflictError) {
    return error.message;
  }
  if (error && typeof error === "object" && "issues" in error) {
    // zod 校验错误
    const issues = (
      error as { issues: Array<{ path: unknown[]; message: string }> }
    ).issues;
    return `参数不对：${issues
      .slice(0, 8)
      .map((i) => `${i.path.join(".") || "(参数)"} ${i.message}`)
      .join("；")}`;
  }
  if (error instanceof HttpError || error instanceof Error) {
    const e = toClientError(error);
    if (e.code === "internal") {
      console.error(
        `[hooks] internal error: ${error instanceof Error ? error.name : "?"}`,
        error instanceof Error ? error.message.slice(0, 200) : "",
      );
    }
    return e.message;
  }
  return "服务器内部错误";
};

export const textResult = (text: string, isError = false): ToolResult =>
  isError
    ? { content: [{ type: "text", text }], isError: true }
    : { content: [{ type: "text", text }] };

/**
 * 包一层：检查参数 → 执行 → 记账 → 统一成 MCP 结果。
 * 参数检查放在这里（不在 SDK 那层），参数不对的调用也会被记下来，日报里的失败次数才准。
 * handler 返回字符串就原样给模型，返回对象就转成 JSON。
 */
export const withHooks =
  <S extends ZodType, C>(
    tool: string,
    deps: { store: Store; clientOf: (ctx: C) => string },
    schema: S,
    handler: (args: zInfer<S>, ctx: C) => Promise<unknown>,
  ) =>
  async (args: unknown, ctx: C): Promise<ToolResult> => {
    const startedAt = Date.now();
    let outcome: RunRecord["outcome"] = "ok";
    let reason: string | undefined;
    let text: string;
    try {
      const value = await handler(schema.parse(args), ctx);
      text = typeof value === "string" ? value : JSON.stringify(value);
    } catch (error) {
      outcome = error instanceof BlockedError ? "blocked" : "error";
      reason =
        error instanceof BlockedError ? error.message : describeError(error);
      text = outcome === "blocked" ? `被拦下：${reason}` : reason;
    }
    const record: RunRecord = {
      at: new Date(startedAt).toISOString(),
      tool,
      client: deps.clientOf(ctx),
      outcome,
      ms: Date.now() - startedAt,
      ...(reason ? { reason: reason.slice(0, 300) } : {}),
      args: summarizeArgs(args),
    };
    try {
      await deps.store.recordRun(record);
    } catch (error) {
      // 记账失败不影响这次调用的结果，但要在服务器日志里看得到
      console.error(
        `[hooks] recordRun failed for ${tool}:`,
        error instanceof Error ? error.message.slice(0, 200) : "",
      );
    }
    return textResult(text, outcome !== "ok");
  };
