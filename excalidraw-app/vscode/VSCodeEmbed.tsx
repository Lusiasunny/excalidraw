/**
 * VS Code 元素里显示的内容：顶部一条细栏（重新连接），下面是 code-server 的 iframe。
 * 打开时向后端要新的预览链接；链接只在内存里，不进白板数据。
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { askAccessKey, fetchPreview, VSCodeApiError } from "./vscode";

import type { CSSProperties } from "react";

type ViewState =
  | { status: "loading"; startedAt: number }
  | { status: "ready"; url: string }
  | { status: "error"; message: string; needAccessKey: boolean };

const styles: Record<string, CSSProperties> = {
  root: {
    display: "flex",
    flexDirection: "column",
    width: "100%",
    height: "100%",
    background: "#1e1e1e",
    color: "#cccccc",
    fontFamily: "system-ui, sans-serif",
    fontSize: 13,
    overflow: "hidden",
  },
  bar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    height: 28,
    flex: "0 0 28px",
    padding: "0 8px",
    background: "#2d2d2d",
    borderBottom: "1px solid #3c3c3c",
  },
  barButton: {
    background: "transparent",
    color: "#cccccc",
    border: "1px solid #555",
    borderRadius: 4,
    padding: "1px 8px",
    fontSize: 12,
    cursor: "pointer",
  },
  body: { position: "relative", flex: 1 },
  iframe: { width: "100%", height: "100%", border: 0, display: "block" },
  message: {
    position: "absolute",
    inset: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    padding: 24,
    textAlign: "center",
    lineHeight: 1.6,
  },
  button: {
    background: "#0e639c",
    color: "#ffffff",
    border: 0,
    borderRadius: 4,
    padding: "6px 14px",
    fontSize: 13,
    cursor: "pointer",
  },
};

const LoadingMessage = ({ startedAt }: { startedAt: number }) => {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.round((now - startedAt) / 1000));
  return (
    <div style={styles.message}>
      <div>正在启动云端 VS Code…（{seconds} 秒）</div>
      <div style={{ opacity: 0.6 }}>机器停着时要先开机，一般 10–20 秒</div>
    </div>
  );
};

export const VSCodeEmbed = () => {
  const [view, setView] = useState<ViewState>({
    status: "loading",
    startedAt: Date.now(),
  });
  const mountedRef = useRef(true);

  const connect = useCallback(async (force: boolean) => {
    setView({ status: "loading", startedAt: Date.now() });
    try {
      const { url } = await fetchPreview({ force });
      if (mountedRef.current) {
        setView({ status: "ready", url });
      }
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      const apiError =
        error instanceof VSCodeApiError
          ? error
          : new VSCodeApiError(0, "出错了，请重试");
      setView({
        status: "error",
        message:
          apiError.status === 401
            ? "访问口令不对或还没输入，打不开 VS Code。"
            : apiError.message,
        needAccessKey: apiError.status === 401,
      });
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    connect(false);
    return () => {
      mountedRef.current = false;
    };
  }, [connect]);

  const reenterAccessKey = () => {
    if (askAccessKey()) {
      connect(true);
    }
  };

  return (
    <div style={styles.root}>
      <div style={styles.bar}>
        <span>VS Code · 云端</span>
        <button
          type="button"
          style={styles.barButton}
          disabled={view.status === "loading"}
          title="机器停了或链接过期时点这里：重新开机、启动 VS Code、换新链接"
          onClick={() => connect(true)}
        >
          ↻ 重新连接
        </button>
      </div>
      <div style={styles.body}>
        {view.status === "ready" && (
          <iframe
            key={view.url}
            src={view.url}
            title="VS Code"
            style={styles.iframe}
            allow="clipboard-read; clipboard-write"
            sandbox="allow-same-origin allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"
          />
        )}
        {view.status === "loading" && (
          <LoadingMessage startedAt={view.startedAt} />
        )}
        {view.status === "error" && (
          <div style={styles.message}>
            <div>{view.message}</div>
            <button
              type="button"
              style={styles.button}
              onClick={
                view.needAccessKey ? reenterAccessKey : () => connect(true)
              }
            >
              {view.needAccessKey ? "输入访问口令" : "重试"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
