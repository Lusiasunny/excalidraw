/**
 * 服务端 hooks：每个工具调用都经过 withHooks。
 *
 * - 调用前的闸门策略写在这里：
 *   1. code_run 的危险命令闸门（dangerReason）：一跑就收不回来的命令（删家目录、写坏磁盘、关机、
 *      fork 炸弹、关掉 VS Code 或终端）直接拦下，不开机、不碰机器。规则和 Claude Code 插件的
 *      hooks/gate.sh 一样（12-21 搬到服务端：Codex、Kimi、白板助手发来的也拦，拦下的记成 blocked）；
 *      插件那道保留，是本机的第一道。
 *   2. code_run 的 CPU 闸门。采样放在 code_run 那一次 exec 里执行（省一次往返），但阈值、
 *      窗口长度这些「策略」只在这里定义，exec 只负责「机制」。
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

// ---------------------------------------------------------------- 危险命令闸门

/** 词的开头：行首，或空白、引号、反引号、; & | ( 之后 */
const B = String.raw`(?:^|[\s"'\x60;&|(])`;
/** 参数的结尾（只看不吃）：空白、引号、反引号、; & | )，或行尾 */
const E = String.raw`(?=[\s"'\x60;&|)]|$)`;
/** 家目录的几种写法 */
const H = String.raw`(?:~|\$HOME|\$\{HOME\})`;
/** 删了、改了就收不回来的位置：根目录、系统目录、家目录、~/project（用户的全部代码） */
const T = String.raw`(?:/|/\*|/(?:bin|boot|dev|etc|home|lib|lib64|opt|root|sbin|srv|sys|usr|var)/?|${H}(?:/|/\*|/project/?|/project/\*)?)`;
/** 整块磁盘的设备名 */
const DISKS = "sd|nvme|vd|xvd|hd|mmcblk";

/**
 * 拦哪些命令、为什么。前 11 条和插件 gate.sh 一样；最后两条是服务端加的：
 * code_run 默认就在 ~/project 里跑，`rm -rf .` / `rm -rf *` 等于删掉用户的全部代码；
 * `tmux kill-session` 关掉的就是 VS Code 终端接着的会话。
 */
export const DANGEROUS_COMMANDS: ReadonlyArray<{ re: RegExp; why: string }> = [
  [
    String.raw`${B}rm\s+(?:-[^\s"']+\s+)+${T}${E}`,
    "会删掉根目录、系统目录、家目录或 ~/project（用户的全部代码）",
  ],
  [
    String.raw`${B}(?:chmod|chown|chgrp)\s+(?:-[^\s"']*R|--recursive)[^\n]*\s${T}${E}`,
    "会把根目录、系统目录或家目录整个改掉权限",
  ],
  [
    String.raw`${B}(?:mkfs(?:\.[a-z0-9]+)?|wipefs|shred)${E}`,
    "会直接写坏云端机器的磁盘",
  ],
  [
    String.raw`${B}dd\s[^\n]*of=/dev/(?:${DISKS}|disk)`,
    "会直接写坏云端机器的磁盘",
  ],
  [String.raw`>\s*/dev/(?:${DISKS})`, "会直接写坏云端机器的磁盘"],
  [
    String.raw`${B}(?:shutdown|reboot|halt|poweroff)${E}`,
    "会关掉或重启云端机器",
  ],
  [
    String.raw`${B}(?:(?:init|telinit)\s+[06]|systemctl\s+(?:poweroff|reboot|halt))${E}`,
    "会关掉或重启云端机器",
  ],
  [String.raw`:\s*\(\)\s*\{`, "这是 fork 炸弹，会把云端机器拖死"],
  [
    String.raw`${B}kill\s+(?:-[^\s"']+\s+)*-?1${E}`,
    "会结束机器上的全部进程（包括 VS Code 和终端）",
  ],
  [
    String.raw`${B}(?:pkill|killall)\s[^"|;&\n]*(?:code-server|tmux)`,
    "会关掉 VS Code（code-server）或终端（tmux），用户正在用的窗口会断开",
  ],
  [
    String.raw`${B}tmux\s+kill-server`,
    "会关掉终端（tmux），用户正在用的窗口会断开",
  ],
  [
    String.raw`${B}rm\s+(?:-[^\s"']+\s+)*-[^\s"']*[rR][^\s"']*\s+(?:-[^\s"']+\s+)*(?:\.|\./|\*|\./\*)${E}`,
    "会删掉当前目录（code_run 默认在 ~/project，也就是用户的全部代码）",
  ],
  [
    String.raw`${B}tmux\s+kill-session`,
    "会关掉终端（tmux）会话，VS Code 里的终端会断开",
  ],
].map(([re, why]) => ({ re: new RegExp(re, "m"), why }));

/** 命令为什么危险；不危险返回 undefined。只看命令文本，不联网、不改命令 */
export const dangerReason = (command: string): string | undefined =>
  DANGEROUS_COMMANDS.find(({ re }) => re.test(command))?.why;

/** code_run 之前调：危险就抛 BlockedError（withHooks 记成 blocked，模型看得到原因） */
export const commandGate = (command: string) => {
  const why = dangerReason(command);
  if (why) {
    throw new BlockedError(
      `服务器的闸门拦下了这条命令：${why}。没有运行，也没有开机。不要换个写法绕过去；确实需要的话，先向用户说明，由用户自己在 VS Code 终端里执行`,
    );
  }
};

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
    deps: {
      store: Store;
      clientOf: (ctx: C) => string;
      /** 第 8 条：调用者的账号，记进调用记录 */
      accountOf?: (ctx: C) => string | null;
    },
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
    const account = deps.accountOf?.(ctx);
    const record: RunRecord = {
      at: new Date(startedAt).toISOString(),
      tool,
      client: deps.clientOf(ctx),
      ...(account ? { account } : {}),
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
