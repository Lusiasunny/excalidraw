/**
 * 登录框和「还没登录」的提示条（第 7 条）。
 * - 没登录时，画布上方一条提示：登录后才显示白板上助手画的内容、才能用对话框和云端 VS Code；
 * - 点「登录」（这里、对话框里、VS Code 元素里都有）弹出同一个登录框：账号 + 密码。
 * 账号由白板主人用脚本建好发给你，不能自己注册。
 */
import { useEffect, useRef, useState } from "react";

import {
  accountKnown,
  isLoggedIn,
  login,
  onAccountChange,
  onOpenLogin,
  openLogin,
} from "./account";

import "./LoginDialog.scss";

export const LoginDialog = ({ theme }: { theme: "light" | "dark" }) => {
  const [open, setOpen] = useState(false);
  const [loggedIn, setLoggedIn] = useState(isLoggedIn);
  const [known, setKnown] = useState(accountKnown);
  const [hideBar, setHideBar] = useState(false);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => onOpenLogin(() => setOpen(true)), []);
  useEffect(() => {
    const sync = () => {
      setLoggedIn(isLoggedIn());
      setKnown(accountKnown());
    };
    const unsubscribe = onAccountChange(sync);
    // 第一次渲染到这里之间，服务器可能已经答了「登没登录」：补看一次
    sync();
    return unsubscribe;
  }, []);
  useEffect(() => {
    if (open) {
      setError("");
      setTimeout(() => nameRef.current?.focus(), 0);
    }
  }, [open]);

  const submit = async () => {
    if (!name.trim() || !password || busy) {
      return;
    }
    setBusy(true);
    setError("");
    try {
      await login(name.trim(), password);
      setPassword("");
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "登录失败，请稍后再试");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`board-login${theme === "dark" ? " theme--dark" : ""}`}>
      {known && !loggedIn && !hideBar && !open && (
        <div className="board-login__bar" role="status">
          <span>
            登录后显示这块白板上助手画的内容，也才能用对话框和云端 VS Code
          </span>
          <button type="button" onClick={openLogin}>
            登录
          </button>
          <button
            type="button"
            className="board-login__dismiss"
            aria-label="先不登录"
            onClick={() => setHideBar(true)}
          >
            ×
          </button>
        </div>
      )}
      {open && (
        <div
          className="board-login__backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !busy) {
              setOpen(false);
            }
          }}
        >
          <form
            className="board-login__dialog"
            aria-label="登录"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape" && !busy) {
                setOpen(false);
              }
              // 别让 Excalidraw 把输入当成快捷键
              e.stopPropagation();
            }}
          >
            <h2>登录白板</h2>
            <p>账号由白板主人发给你。</p>
            {error && <div className="board-login__error">{error}</div>}
            <label>
              账号
              <input
                ref={nameRef}
                value={name}
                autoComplete="username"
                autoCapitalize="off"
                spellCheck={false}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              密码
              <input
                type="password"
                value={password}
                autoComplete="current-password"
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            <div className="board-login__actions">
              <button
                type="button"
                className="board-login__cancel"
                disabled={busy}
                onClick={() => setOpen(false)}
              >
                取消
              </button>
              <button
                type="submit"
                disabled={busy || !name.trim() || !password}
              >
                {busy ? "登录中…" : "登录"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
