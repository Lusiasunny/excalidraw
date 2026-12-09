/**
 * 白板右下角的对话框：用一句话让 agent 改白板（或者写、跑代码）。
 *
 * - 放在 Excalidraw 容器外面：容器里的 textarea 上滚动滚轮会被画布当成缩放/平移。
 * - 右上角（renderTopRightUI）在本应用里不总显示（第 1 课踩过），所以放右下角，避开帮助按钮。
 * - 手机上收成一个按钮，点开是底部弹出的面板。
 * - 每一步调了什么工具、成没成功、多久，都列在回复下面；白板一改就马上拉新白板。
 */
import clsx from "clsx";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  getAccessKey,
  onAccessKeyChange,
  setAccessKey,
} from "../vscode/vscode";

import { ChatError, sendChat } from "./chatClient";

import "./ChatPanel.scss";

import type { ChatEvent } from "../../board-core/types";
import type { ChatTurn } from "./chatClient";

type Step = Extract<ChatEvent, { type: "step" }>;

interface Turn extends ChatTurn {
  steps?: Step[];
  error?: boolean;
  ms?: number;
}

const HISTORY_TURNS = 12;

export const ChatPanel = ({
  boardId,
  theme,
  onBoardChanged,
}: {
  boardId: string;
  theme: "light" | "dark";
  onBoardChanged: () => void;
}) => {
  const [open, setOpen] = useState(false);
  const [hasKey, setHasKey] = useState(() => !!getAccessKey());
  const [keyInput, setKeyInput] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => onAccessKeyChange(() => setHasKey(!!getAccessKey())), []);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [turns, open]);

  useEffect(() => {
    if (open && hasKey) {
      inputRef.current?.focus();
    }
  }, [open, hasKey]);

  useEffect(() => {
    if (!busy) {
      return;
    }
    const startedAt = Date.now();
    const timer = window.setInterval(
      () => setElapsed(Math.round((Date.now() - startedAt) / 1000)),
      500,
    );
    return () => window.clearInterval(timer);
  }, [busy]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const send = useCallback(async () => {
    const text = input.trim();
    if (!text || busy) {
      return;
    }
    const history: ChatTurn[] = turns
      .filter((t) => !t.error && t.content)
      .map(({ role, content }): ChatTurn => ({ role, content }))
      .concat({ role: "user", content: text })
      .slice(-HISTORY_TURNS);
    setInput("");
    setBusy(true);
    setElapsed(0);
    setTurns((prev) => [
      ...prev,
      { role: "user", content: text },
      { role: "assistant", content: "", steps: [] },
    ]);
    const updateLast = (patch: (t: Turn) => Turn) =>
      setTurns((prev) => [...prev.slice(0, -1), patch(prev[prev.length - 1])]);

    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await sendChat({
        boardId,
        messages: history,
        signal: controller.signal,
        onEvent: (e) => {
          if (e.type === "step") {
            updateLast((t) => ({ ...t, steps: [...(t.steps ?? []), e] }));
          } else if (e.type === "board") {
            onBoardChanged();
          } else if (e.type === "text") {
            updateLast((t) => ({ ...t, content: e.text }));
          } else if (e.type === "error") {
            updateLast((t) => ({ ...t, content: e.message, error: true }));
          } else if (e.type === "done") {
            updateLast((t) => ({ ...t, ms: e.ms }));
          }
        },
      });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        updateLast((t) => ({
          ...t,
          content:
            error instanceof ChatError ? error.message : "出错了，请再试一次",
          error: true,
        }));
      }
    } finally {
      abortRef.current = null;
      setBusy(false);
    }
  }, [boardId, busy, input, onBoardChanged, turns]);

  const saveKey = () => {
    const value = keyInput.trim();
    if (value) {
      setAccessKey(value);
      setKeyInput("");
    }
  };

  return (
    <div
      className={clsx("board-chat", { "theme--dark": theme === "dark" })}
      data-testid="board-chat"
    >
      {!open && (
        <button
          type="button"
          className="board-chat__toggle"
          onClick={() => setOpen(true)}
          title="让 AI 改白板"
          aria-label="白板助手"
        >
          <span aria-hidden>💬</span>
          <span className="board-chat__toggle-label">对话</span>
        </button>
      )}
      {open && (
        <section className="board-chat__panel" aria-label="白板对话框">
          <header className="board-chat__header">
            <span>白板助手</span>
            <button
              type="button"
              className="board-chat__close"
              onClick={() => setOpen(false)}
              aria-label="收起对话框"
            >
              ×
            </button>
          </header>

          <div className="board-chat__list" ref={listRef}>
            {!turns.length && (
              <p className="board-chat__hint">
                说一句话，让 AI 在白板上画出来。例如：「画一个 agent
                工作流程：理解任务、调工具、检查结果、没完成就回到调工具」
              </p>
            )}
            {turns.map((t, i) => (
              <div
                key={i}
                className={clsx("board-chat__turn", `is-${t.role}`, {
                  "is-error": t.error,
                })}
              >
                {t.content && (
                  <div className="board-chat__bubble">{t.content}</div>
                )}
                {!!t.steps?.length && (
                  <ul className="board-chat__steps">
                    {t.steps.map((s, j) => (
                      <li key={j} className={clsx({ "is-failed": !s.ok })}>
                        {s.ok ? "✓" : "✗"} {s.tool}{" "}
                        <span>{(s.ms / 1000).toFixed(1)}s</span>
                        {s.note && (
                          <div className="board-chat__note">{s.note}</div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {t.ms !== undefined && (
                  <div className="board-chat__meta">
                    用时 {(t.ms / 1000).toFixed(1)} 秒
                  </div>
                )}
              </div>
            ))}
            {busy && (
              <div className="board-chat__meta">处理中… {elapsed} 秒</div>
            )}
          </div>

          {hasKey ? (
            <form
              className="board-chat__form"
              onSubmit={(e) => {
                e.preventDefault();
                send();
              }}
            >
              <textarea
                ref={inputRef}
                value={input}
                rows={2}
                maxLength={4000}
                placeholder="想在白板上画什么？（Enter 发送，Shift+Enter 换行）"
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault();
                    send();
                  }
                }}
              />
              {busy ? (
                <button type="button" onClick={() => abortRef.current?.abort()}>
                  停止
                </button>
              ) : (
                <button type="submit" disabled={!input.trim()}>
                  发送
                </button>
              )}
            </form>
          ) : (
            <form
              className="board-chat__form"
              onSubmit={(e) => {
                e.preventDefault();
                saveKey();
              }}
            >
              <input
                type="password"
                value={keyInput}
                placeholder="访问口令（和 VS Code 的一样）"
                autoComplete="current-password"
                onChange={(e) => setKeyInput(e.target.value)}
              />
              <button type="submit" disabled={!keyInput.trim()}>
                确定
              </button>
            </form>
          )}
        </section>
      )}
    </div>
  );
};
