/**
 * VS Code 元素里显示的内容：顶部标题栏（提示 + 重新连接），下面是 code-server 的 iframe。
 * 打开时向后端要新的预览链接；链接只在内存里，不进白板数据。
 * 请求没到后端（断网、代理没就绪）时不停在报错上：网络恢复后自动重连。
 *
 * Excalidraw 的嵌入元素没激活时整块不接收鼠标事件（点中间才激活）。
 * 这里让标题栏始终「透传」给画布（按住标题栏就能拖动元素），
 * 而标题栏上的按钮、口令输入框、重试按钮始终可以直接点。
 *
 * 3 分钟没用就断开（去掉 iframe）并请求关机，点「重试」重新连上：规则见 machineIdle.ts。
 */
import { useCallback, useEffect, useRef, useState } from "react";

import {
  fetchPreview,
  getAccessKey,
  onAccessKeyChange,
  setAccessKey,
  VSCODE_UI_SCALE,
  VSCodeApiError,
} from "./vscode";
import {
  noteMachineResumed,
  noteMachineUse,
  onIdleEvent,
  registerVSCodeFrame,
} from "./machineIdle";

import type { StopResult } from "./machineIdle";

import type { CSSProperties } from "react";

type ViewState =
  | { status: "loading"; startedAt: number }
  | { status: "ready"; url: string }
  | { status: "needKey"; wrongKey: boolean }
  // network：请求没拿到任何回应（断网、代理没就绪）。只有这种错误会自动重连；
  // 后端回了错误（额度用完、OpenLabs 出错等）不自动重试，免得反复开机。retrying：自动重连正在试
  | { status: "error"; message: string; network: boolean; retrying?: boolean }
  // 3 分钟没用，断开了。stop：关机请求的结果，还没回来时是 undefined
  | { status: "idle"; stop?: StopResult };

// 连不上后端时自动重连：3、6、12、24 秒后各试一次，之后每 30 秒一次；
// 网络恢复（online 事件）、切回这个标签页时马上试。标签页看不见时不试，免得没人看时开机占额度
const RETRY_FIRST_MS = 3_000;
const RETRY_MAX_MS = 30_000;
// 自动重连时先不换成「正在启动」：断网时请求马上失败，来回切换会闪。
// 过了这么久还没失败，说明请求到了后端（可能在开机），再显示「正在启动」和秒数
const QUIET_MS = 1_500;

const clickable: CSSProperties = { pointerEvents: "auto" };

const styles: Record<string, CSSProperties> = {
  // 整体放大：先按 1/倍数 排版，再 scale 回元素大小。元素在白板上占的地方不变，
  // 里面的字、图标、按钮（包括 iframe 里的 VS Code）都放大。鼠标坐标由浏览器换算。
  frame: { width: "100%", height: "100%", overflow: "hidden" },
  root: {
    display: "flex",
    flexDirection: "column",
    width: `${100 / VSCODE_UI_SCALE}%`,
    height: `${100 / VSCODE_UI_SCALE}%`,
    transform: `scale(${VSCODE_UI_SCALE})`,
    transformOrigin: "0 0",
    background: "#1f1f1f",
    color: "#cccccc",
    fontFamily: "system-ui, sans-serif",
    fontSize: 13,
    overflow: "hidden",
  },
  bar: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    height: 28,
    flex: "0 0 28px",
    padding: "0 8px",
    background: "#2b2b2b",
    borderBottom: "1px solid #3c3c3c",
    pointerEvents: "none",
    userSelect: "none",
  },
  barTitle: { fontWeight: 600, color: "#e0e0e0" },
  barHint: { flex: 1, color: "#9d9d9d", fontSize: 12 },
  barButton: {
    ...clickable,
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
  form: {
    ...clickable,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 12,
    padding: "20px 24px",
    background: "#252526",
    border: "1px solid #3c3c3c",
    borderRadius: 8,
    cursor: "default",
  },
  formRow: { display: "flex", gap: 8 },
  input: {
    width: 220,
    padding: "6px 10px",
    background: "#3c3c3c",
    color: "#ffffff",
    border: "1px solid #555",
    borderRadius: 4,
    fontSize: 13,
    outline: "none",
  },
  button: {
    ...clickable,
    background: "#0e639c",
    color: "#ffffff",
    border: 0,
    borderRadius: 4,
    padding: "6px 14px",
    fontSize: 13,
    cursor: "pointer",
  },
  muted: { opacity: 0.6, fontSize: 12 },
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
      <div style={styles.muted}>
        机器停着时要先开机，一般 10–20 秒；VS Code 出现后终端会自动打开
      </div>
    </div>
  );
};

const idleNote = (stop?: StopResult) => {
  if (!stop) {
    return "正在关机，省下机器时长…";
  }
  if (stop.stopped) {
    return "机器已关，文件都还在。点「重试」重新开机连上（约 10–20 秒）";
  }
  if (stop.stopped === false && stop.reason === "in_use") {
    return "别处（别的页面或白板助手）还在用这台机器，没有关机。点「重试」马上连上";
  }
  if (stop.stopped === false) {
    return "机器已经停了。点「重试」重新开机连上（约 10–20 秒）";
  }
  return "没能关机（平台在没人用 30 分钟后会自动关）。点「重试」重新连上";
};

const AccessKeyForm = ({ wrongKey }: { wrongKey: boolean }) => {
  const [value, setValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  return (
    <div style={styles.message}>
      <form
        style={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          const key = value.trim();
          if (key) {
            setAccessKey(key);
          }
        }}
      >
        <div style={wrongKey ? { color: "#f48771" } : undefined}>
          {wrongKey ? "口令不对，请重新输入" : "输入访问口令，打开云端 VS Code"}
        </div>
        <div style={styles.formRow}>
          <input
            ref={inputRef}
            type="password"
            autoComplete="off"
            placeholder="访问口令"
            aria-label="访问口令"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            style={styles.input}
          />
          <button type="submit" style={styles.button}>
            打开
          </button>
        </div>
        <div style={styles.muted}>
          口令由白板主人提供，输入一次浏览器就会记住
        </div>
      </form>
    </div>
  );
};

export const VSCodeEmbed = ({ active }: { active: boolean }) => {
  const [view, setView] = useState<ViewState>(() =>
    getAccessKey()
      ? { status: "loading", startedAt: Date.now() }
      : { status: "needKey", wrongKey: false },
  );
  const viewRef = useRef(view);
  viewRef.current = view;
  // 同时改 viewRef：事件监听里要马上看到新状态，不能等 React 重新渲染
  const show = useCallback((next: ViewState) => {
    viewRef.current = next;
    setView(next);
  }, []);
  const mountedRef = useRef(true);

  /** quiet：自动重连用，先留在出错画面显示「正在重连…」，QUIET_MS 后还没结果才换成「正在启动」 */
  const connect = useCallback(
    async (force: boolean, quiet = false) => {
      const startedAt = Date.now();
      // 开机要 10–20 秒，这段时间也算在用，不会刚开就因为「3 分钟没用」被关
      noteMachineUse("connect");
      let loadingTimer = 0;
      if (quiet) {
        const current = viewRef.current;
        if (current.status === "error") {
          show({ ...current, retrying: true });
        }
        loadingTimer = window.setTimeout(() => {
          if (mountedRef.current) {
            show({ status: "loading", startedAt });
          }
        }, QUIET_MS);
      } else {
        show({ status: "loading", startedAt });
      }
      try {
        const { url } = await fetchPreview({ force });
        if (mountedRef.current) {
          show({ status: "ready", url });
          if (force) {
            // 用户点了重试 / 重新连接：其余因为 3 分钟没用断开的元素跟着连（用同一个链接）。
            // 只在用户点的时候发，跟着连的元素自己连上后不再发，免得互相触发
            noteMachineResumed();
          } else {
            noteMachineUse("connect");
          }
        }
      } catch (error) {
        if (!mountedRef.current) {
          return;
        }
        if (error instanceof VSCodeApiError && error.status === 401) {
          show({ status: "needKey", wrongKey: error.hadKey });
        } else {
          show({
            status: "error",
            message:
              error instanceof VSCodeApiError
                ? error.message
                : "出错了，请重试",
            network: error instanceof VSCodeApiError && error.status === 0,
          });
        }
      } finally {
        window.clearTimeout(loadingTimer);
      }
    },
    [show],
  );

  // 连不上后端时自动重连（见 RETRY_FIRST_MS）。不带 force：链接缓存在点「重试」时已清掉，
  // 而几个元素都在重连时，第一个连上后其余的直接用它拿到的链接，不会各自开一次
  const retriesRef = useRef(0);
  useEffect(() => {
    if (view.status === "ready") {
      retriesRef.current = 0;
    }
    if (view.status !== "error" || !view.network || view.retrying) {
      return;
    }
    const retry = () => {
      if (document.hidden) {
        return;
      }
      retriesRef.current++;
      connect(false, true);
    };
    const onVisible = () => {
      if (!document.hidden) {
        retry();
      }
    };
    const delay = Math.min(
      RETRY_MAX_MS,
      RETRY_FIRST_MS * 2 ** Math.min(retriesRef.current, 4),
    );
    const timer = window.setTimeout(retry, delay);
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [view, connect]);

  useEffect(() => {
    mountedRef.current = true;
    // 标签页看不见时（比如浏览器恢复上次的标签页）先不连，免得没人看时开机占额度
    const connectWhenVisible = () => {
      if (!document.hidden) {
        document.removeEventListener("visibilitychange", connectWhenVisible);
        if (getAccessKey() && viewRef.current.status === "loading") {
          connect(false);
        }
      }
    };
    if (getAccessKey()) {
      if (document.hidden) {
        document.addEventListener("visibilitychange", connectWhenVisible);
      } else {
        connect(false);
      }
    }
    const unsubscribeIdle = onIdleEvent((e) => {
      const status = viewRef.current.status;
      if (e.type === "idle" && status === "ready") {
        show({ status: "idle" });
      } else if (e.type === "stopResult" && status === "idle") {
        show({ status: "idle", stop: e });
      } else if (e.type === "resumed" && status === "idle") {
        connect(false);
      }
    });
    // 在任一 VS Code 元素里输入口令（或打开带口令的链接）后，正在等口令的元素都自动连接
    const unsubscribe = onAccessKeyChange(() => {
      if (viewRef.current.status === "needKey") {
        connect(false);
      }
    });
    return () => {
      mountedRef.current = false;
      unsubscribe();
      unsubscribeIdle();
      document.removeEventListener("visibilitychange", connectWhenVisible);
    };
  }, [connect, show]);

  const readyUrl = view.status === "ready" ? view.url : null;

  // 连着的时候点中间激活元素（要开始用 VS Code 了）也算在用
  useEffect(() => {
    if (active && readyUrl) {
      noteMachineUse("vscode");
    }
  }, [active, readyUrl]);

  // iframe 出现时登记：收 VS Code 里报上来的操作、看焦点在不在里面
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  useEffect(() => {
    const frame = iframeRef.current;
    return readyUrl && frame ? registerVSCodeFrame(frame) : undefined;
  }, [readyUrl]);

  return (
    <div style={styles.frame}>
      <div style={styles.root}>
        <div style={styles.bar}>
          <span style={styles.barTitle}>VS Code · 云端</span>
          <span style={styles.barHint}>
            {view.status === "ready" &&
              (active ? "使用中 · 点白板空白处退出" : "点中间开始使用")}
            {view.status === "idle" && "3 分钟没用，已断开"}
          </span>
          {view.status !== "needKey" && (
            <button
              type="button"
              style={styles.barButton}
              disabled={view.status === "loading"}
              title="机器停了或链接过期时点这里：重新开机、启动 VS Code、换新链接"
              onClick={() => connect(true)}
            >
              ↻ 重新连接
            </button>
          )}
        </div>
        <div style={styles.body}>
          {view.status === "ready" && (
            <iframe
              ref={iframeRef}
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
          {view.status === "needKey" && (
            <AccessKeyForm wrongKey={view.wrongKey} />
          )}
          {view.status === "idle" && (
            <div style={styles.message}>
              <div>3 分钟没有使用，已断开连接</div>
              <div style={styles.muted}>{idleNote(view.stop)}</div>
              <button
                type="button"
                style={styles.button}
                onClick={() => connect(true)}
              >
                重试
              </button>
            </div>
          )}
          {view.status === "error" && (
            <div style={styles.message}>
              <div>{view.message}</div>
              {view.network && (
                <div style={styles.muted}>
                  {view.retrying ? "正在重连…" : "网络恢复后会自动重连"}
                </div>
              )}
              <button
                type="button"
                style={styles.button}
                onClick={() => connect(true)}
              >
                重试
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
