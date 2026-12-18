/**
 * 云端机器「3 分钟没用就断开、关机」。
 * 12-18 用户在正式站上：VS Code 开着不用，iframe 一直连着，平台「空闲 30 分钟自动停机」就不生效，
 * 一天 3 小时的机器时长用完了，VS Code 和白板助手跑代码都用不了。
 *
 * 这个页面上「用机器」的时刻：
 *   - VS Code 里有操作：按键、点击、滚轮、鼠标移动。VS Code 在跨域 iframe 里，页面看不到，
 *     靠后端往 VS Code 启动页里加的小脚本报上来（api/_lib/sandbox.ts 的 ACTIVITY_SCRIPT）；
 *     脚本没装上时退回「焦点在 VS Code 里就算在用」。点进 VS Code、激活元素也算；
 *   - VS Code 开始连接、连上的时候；
 *   - 白板助手跑了 code_* 工具（机器是它开的，也要它没用了才关）。
 * 最后一次用机器 MACHINE_IDLE_MS 后：页面上所有 VS Code 断开（去掉 iframe），再请求后端关机。
 * 后端看到别处（别的页面的 VS Code、白板助手、MCP）3 分钟内用过机器就不关。
 * 用户点「重试」重新连上（停着就开机）；一个元素连上后，其余断开的元素跟着连。
 * VS Code 里有操作时每 PING_EVERY_MS 最多告诉后端一次，别的页面要关机时后端就知道这里还在用。
 */
import { forgetPreview, getAccessKey } from "./vscode";

/** 和后端 api/vscode.ts 的 MACHINE_IDLE_MS 一致 */
export const MACHINE_IDLE_MS = 3 * 60_000;
export const PING_EVERY_MS = 30_000;
/** 脚本没装上时，多久看一次焦点在不在 VS Code 里 */
const FOCUS_CHECK_MS = 15_000;

export type StopResult = {
  /** null：关机请求没成功（没口令、断网、后端出错） */
  stopped: boolean | null;
  reason?: string;
};

export type IdleEvent =
  /** 3 分钟没用：连着的 VS Code 都断开 */
  | { type: "idle" }
  /** 关机请求的结果 */
  | ({ type: "stopResult" } & StopResult)
  /** 有一个 VS Code 重新连上了：其余断开的跟着连 */
  | { type: "resumed" };

export type UseSource = "vscode" | "connect" | "chat";

let lastUse = 0;
/** 这个页面用过机器才会去关；断开后要重新用了才再关 */
let armed = false;
let idleTimer = 0;
let lastPingAt = 0;
let pingTimer = 0;
let focusTimer = 0;
const listeners = new Set<(e: IdleEvent) => void>();
const frames = new Set<HTMLIFrameElement>();
/** 报过消息的 VS Code（启动页脚本装上了），这些不再用「焦点在里面」判断 */
const scriptSeen = new WeakSet<object>();

const emit = (e: IdleEvent) => listeners.forEach((listener) => listener(e));

export const onIdleEvent = (listener: (e: IdleEvent) => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const post = async (body: Record<string, unknown>) => {
  const accessKey = getAccessKey();
  if (!accessKey) {
    return null;
  }
  try {
    const res = await fetch("/api/vscode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accessKey, ...body }),
      signal: AbortSignal.timeout(30_000),
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
};

const sendPing = () => {
  window.clearTimeout(pingTimer);
  pingTimer = 0;
  lastPingAt = Date.now();
  void post({ action: "ping", idleMs: Math.max(0, Date.now() - lastUse) });
};

/** 每 PING_EVERY_MS 最多一次：先报一次，窗口里又有操作就在窗口结束时再报（带上「多久以前」） */
const schedulePing = () => {
  const wait = lastPingAt + PING_EVERY_MS - Date.now();
  if (wait <= 0) {
    sendPing();
  } else if (!pingTimer) {
    pingTimer = window.setTimeout(sendPing, wait);
  }
};

const goIdle = async () => {
  armed = false;
  window.clearTimeout(idleTimer);
  window.clearTimeout(pingTimer);
  pingTimer = 0;
  forgetPreview();
  emit({ type: "idle" });
  const data = await post({ action: "stop" });
  emit(
    data && typeof data.stopped === "boolean"
      ? { type: "stopResult", stopped: data.stopped, reason: data.reason }
      : { type: "stopResult", stopped: null },
  );
};

const checkIdle = () => {
  window.clearTimeout(idleTimer);
  if (!armed) {
    return;
  }
  const left = lastUse + MACHINE_IDLE_MS - Date.now();
  if (left <= 0) {
    void goIdle();
  } else {
    idleTimer = window.setTimeout(checkIdle, left);
  }
};

/** 后台标签页里定时器会被推迟：切回来时马上看一次 */
const onVisible = () => {
  if (!document.hidden) {
    checkIdle();
  }
};

let visibilityHooked = false;

/** 记一次「这个页面在用机器」 */
export const noteMachineUse = (source: UseSource) => {
  if (!visibilityHooked) {
    visibilityHooked = true;
    document.addEventListener("visibilitychange", onVisible);
  }
  lastUse = Date.now();
  armed = true;
  checkIdle();
  if (source === "vscode") {
    schedulePing();
  }
};

/** 某个 VS Code 连上了：通知其余断开的跟着连 */
export const noteMachineResumed = () => {
  noteMachineUse("connect");
  emit({ type: "resumed" });
};

const frameOf = (source: MessageEventSource | null) => {
  for (const frame of frames) {
    if (frame.contentWindow && frame.contentWindow === source) {
      return frame;
    }
  }
  return null;
};

const onMessage = (event: MessageEvent) => {
  const data = event.data;
  if (!data || data.type !== "excalidraw-vscode" || !frameOf(event.source)) {
    return;
  }
  scriptSeen.add(event.source as object);
  if (data.event === "activity") {
    noteMachineUse("vscode");
  }
};

/** 焦点从页面移进 VS Code（点了 VS Code 里面）时，页面收到 blur */
const onBlur = () => {
  window.setTimeout(() => {
    const active = document.activeElement;
    if (active instanceof HTMLIFrameElement && frames.has(active)) {
      noteMachineUse("vscode");
    }
  }, 0);
};

/** 启动页脚本没装上的 VS Code：焦点在里面、页面看得见就算在用 */
const checkFocus = () => {
  const active = document.activeElement;
  if (
    armed &&
    !document.hidden &&
    active instanceof HTMLIFrameElement &&
    frames.has(active) &&
    active.contentWindow &&
    !scriptSeen.has(active.contentWindow) &&
    document.hasFocus()
  ) {
    noteMachineUse("vscode");
  }
};

/** VS Code 的 iframe 出现时登记，返回取消登记 */
export const registerVSCodeFrame = (frame: HTMLIFrameElement) => {
  if (!frames.size) {
    window.addEventListener("message", onMessage);
    window.addEventListener("blur", onBlur);
    focusTimer = window.setInterval(checkFocus, FOCUS_CHECK_MS);
  }
  frames.add(frame);
  return () => {
    frames.delete(frame);
    if (!frames.size) {
      window.removeEventListener("message", onMessage);
      window.removeEventListener("blur", onBlur);
      window.clearInterval(focusTimer);
    }
  };
};

/** 只给测试用：回到初始状态 */
export const resetMachineIdleForTests = () => {
  window.clearTimeout(idleTimer);
  window.clearTimeout(pingTimer);
  window.clearInterval(focusTimer);
  lastUse = 0;
  armed = false;
  lastPingAt = 0;
  pingTimer = 0;
  listeners.clear();
  frames.clear();
};
