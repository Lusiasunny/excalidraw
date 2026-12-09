/**
 * 固定的测试白板（第 1 项的排版测试和第 5 项的手机排版评测共用）。
 * B1–B3 对应作业要求的三类：带流程图的文章、代码讲解、头脑风暴；B4 是压力测试。
 */
import type { ItemInput } from "./types.js";

export const B1_AGENT_FLOW: ItemInput[] = [
  { id: "title", type: "heading", text: "Agent 是怎么工作的" },
  {
    id: "intro",
    type: "text",
    text: "一个 agent 由模型、工具和记忆三部分组成。它不断循环：想下一步、调工具、看结果，直到任务完成。",
  },
  { id: "s1", type: "box", text: "1. 收到任务" },
  { id: "s2", type: "box", text: "2. 模型想下一步" },
  { id: "s3", type: "box", text: "3. 调用工具" },
  { id: "s4", type: "box", text: "4. 看结果" },
  { id: "a1", type: "arrow", from: "s1", to: "s2" },
  { id: "a2", type: "arrow", from: "s2", to: "s3", label: "tool call" },
  { id: "a3", type: "arrow", from: "s3", to: "s4" },
  { id: "a4", type: "arrow", from: "s4", to: "s2", label: "没完成" },
  { id: "n1", type: "note", near: "s3", text: "工具通过 MCP 暴露给模型" },
  { id: "h2", type: "heading", level: 2, text: "MCP 和函数调用有什么不同" },
  { id: "c1", type: "box", text: "函数调用：工具写死在应用里" },
  { id: "c2", type: "box", text: "MCP：工具是独立的服务器，谁都能连" },
  {
    id: "l1",
    type: "list",
    items: [
      "模型：决定下一步做什么",
      "工具：读写外部世界",
      "记忆：记住做过什么",
    ],
  },
];

export const B2_MCP_CALL: ItemInput[] = [
  { id: "title", type: "heading", text: "一次 MCP 工具调用" },
  {
    id: "desc",
    type: "text",
    text: "Claude Code 通过 HTTP 调用白板的 MCP 服务器，服务器检查密钥、跑 hooks，再读写 Upstash。",
  },
  { id: "cc", type: "box", text: "Claude Code" },
  { id: "mcp", type: "box", text: "/api/mcp" },
  { id: "hook", type: "box", text: "hooks：查 CPU、记一笔" },
  { id: "store", type: "box", text: "Upstash Redis" },
  { id: "vm", type: "box", text: "云端机器" },
  { id: "e1", type: "arrow", from: "cc", to: "mcp", label: "Bearer 密钥" },
  { id: "e2", type: "arrow", from: "mcp", to: "hook" },
  { id: "e3", type: "arrow", from: "hook", to: "store", label: "board_*" },
  { id: "e4", type: "arrow", from: "hook", to: "vm", label: "code_run" },
  { id: "e5", type: "arrow", from: "mcp", to: "cc", label: "结果" },
  {
    id: "n1",
    type: "note",
    near: "hook",
    text: "CPU 太忙时直接拒绝，并说明原因",
  },
];

export const B3_CODE: ItemInput[] = [
  { id: "title", type: "heading", text: "代码讲解：斐波那契" },
  {
    id: "code",
    type: "code",
    text: "def fib(n):\n    a, b = 0, 1\n    for _ in range(n):\n        a, b = b, a + b\n    return a\n\nprint([fib(i) for i in range(10)])",
  },
  { id: "out", type: "box", text: "[0, 1, 1, 2, 3, 5, 8, 13, 21, 34]" },
  { id: "run", type: "arrow", from: "code", to: "out", label: "运行" },
  {
    id: "n1",
    type: "note",
    near: "code",
    text: "a、b 同时更新，不需要临时变量",
  },
  { id: "n2", type: "note", near: "code", text: "循环 n 次，时间复杂度 O(n)" },
  { id: "n3", type: "note", near: "out", text: "前 10 项" },
];

export const B4_BRAINSTORM: ItemInput[] = [
  { id: "title", type: "heading", text: "头脑风暴：周末做什么 🎉" },
  {
    id: "p",
    type: "text",
    text: "规则：先发散，不评判。每个想法写成一个方框，最后汇总成一个计划。这一段故意写得很长，用来测试中文长段落在窄屏上的折行是否正确，不会被截断，也不会和下面的方框重叠。参考：https://example.com/a/very/long/url/that/cannot/be/broken/by/spaces/at/all",
  },
  { id: "center", type: "box", text: "周末" },
  ...[
    "爬山",
    "看电影",
    "学做饭",
    "写代码",
    "读书",
    "睡懒觉",
    "见朋友",
    "Supercalifragilisticexpialidocious",
  ].map((text, i): ItemInput => ({ id: `i${i}`, type: "box", text })),
  ...Array.from(
    { length: 8 },
    (_, i): ItemInput => ({
      id: `e${i}`,
      type: "arrow",
      from: "center",
      to: `i${i}`,
    }),
  ),
  { id: "plan", type: "box", text: "最后的计划" },
  ...Array.from(
    { length: 8 },
    (_, i): ItemInput => ({
      id: `m${i}`,
      type: "arrow",
      from: `i${i}`,
      to: "plan",
    }),
  ),
];

export const TEST_BOARDS: Record<string, ItemInput[]> = {
  B1: B1_AGENT_FLOW,
  B2: B2_MCP_CALL,
  B3: B3_CODE,
  B4: B4_BRAINSTORM,
};
