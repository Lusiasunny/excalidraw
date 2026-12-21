/**
 * 调 POST /api/chat，边收边把事件交给 onEvent（SSE：每条 "data: {...}\n\n"）。
 * 要登录（第 7 条，cookie 自动带上）；后端回 401 就当已经退出，让用户重新登录。
 */
import { isLoggedIn, markLoggedOut } from "../account/account";

import type { ChatEvent } from "../../board-core/types";

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export class ChatError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const sendChat = async (opts: {
  boardId: string;
  messages: ChatTurn[];
  onEvent: (e: ChatEvent) => void;
  signal?: AbortSignal;
}) => {
  if (!isLoggedIn()) {
    throw new ChatError(401, "请先登录");
  }
  let res: Response;
  try {
    res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        boardId: opts.boardId,
        messages: opts.messages,
      }),
      signal: opts.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw error;
    }
    throw new ChatError(0, "连不上后端，请检查网络后重试");
  }
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      markLoggedOut();
    }
    throw new ChatError(
      res.status,
      data.message || `后端返回 ${res.status}，请稍后重试`,
    );
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    let cut: number;
    while ((cut = buffer.indexOf("\n\n")) >= 0) {
      const chunk = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      const data = chunk
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .join("");
      if (data) {
        try {
          opts.onEvent(JSON.parse(data) as ChatEvent);
        } catch {
          // 坏掉的一条跳过
        }
      }
    }
  }
};
