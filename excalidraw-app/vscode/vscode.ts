/**
 * 白板里的云端 VS Code：口令、调后端、插入元素。
 *
 * 白板数据里只存「这是一个 VS Code 元素」：
 *   - customData.type === "vscode"
 *   - link 固定为占位地址 VSCODE_PLACEHOLDER_LINK
 * 预览链接带临时口令、1 小时过期，只放在内存里，每次打开时向后端要新的。
 */
import { getCommonBounds, newEmbeddableElement } from "@excalidraw/element";
import { CaptureUpdateAction } from "@excalidraw/excalidraw";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

/** .invalid 是保留域名，永远打不开；只用来让元素通过嵌入校验 */
export const VSCODE_PLACEHOLDER_LINK = "https://vscode.sandbox.invalid/";

export const isVSCodeElement = (element: ExcalidrawElement) =>
  element.type === "embeddable" && element.customData?.type === "vscode";

/** 只放行占位地址；其他网址返回 undefined，交给 Excalidraw 默认的白名单 */
export const validateEmbeddable = (link: string) =>
  link === VSCODE_PLACEHOLDER_LINK ? true : undefined;

// ---------------------------------------------------------------------------
// 访问口令（后端接口要求）：浏览器记住，口令错误时清掉。
// 两种输入方式：VS Code 元素里的密码框；或打开带口令的链接 …/#key=口令。

const ACCESS_KEY_STORAGE_KEY = "excalidraw-vscode-access-key";
const accessKeyListeners = new Set<() => void>();

export const getAccessKey = () => {
  try {
    return localStorage.getItem(ACCESS_KEY_STORAGE_KEY);
  } catch {
    return null;
  }
};

/** 记住口令，并通知其他正在等口令的 VS Code 元素 */
export const setAccessKey = (value: string) => {
  try {
    localStorage.setItem(ACCESS_KEY_STORAGE_KEY, value);
  } catch {
    // 存不了也能用这一次
  }
  accessKeyListeners.forEach((listener) => listener());
};

export const onAccessKeyChange = (listener: () => void) => {
  accessKeyListeners.add(listener);
  return () => {
    accessKeyListeners.delete(listener);
  };
};

export const clearAccessKey = () => {
  try {
    localStorage.removeItem(ACCESS_KEY_STORAGE_KEY);
  } catch {
    // ignore
  }
};

/**
 * 带口令的链接：…/#key=口令。读到就记住，并立刻从地址栏去掉。
 * # 后面的部分不会发给服务器，也不会出现在 Vercel 日志里。
 */
export const consumeAccessKeyFromUrl = () => {
  const match = window.location.hash.match(/^#key=([^&#]+)$/);
  if (!match) {
    return;
  }
  try {
    setAccessKey(decodeURIComponent(match[1]));
  } catch {
    // 链接里的口令格式不对：忽略，元素里会提示输入
  }
  window.history.replaceState(
    window.history.state,
    "",
    window.location.pathname + window.location.search,
  );
};

// ---------------------------------------------------------------------------
// 调后端 POST /api/vscode

export class VSCodeApiError extends Error {
  status: number;
  /** 401 时区分：false = 还没输入口令，true = 输了但不对 */
  hadKey: boolean;
  constructor(status: number, message: string, hadKey = true) {
    super(message);
    this.status = status;
    this.hadKey = hadKey;
  }
}

type Preview = { url: string; expiresAt: string };

/** 只在内存里：多个 VS Code 元素共用，快过期（剩不到 5 分钟）就重新要 */
let cachedPreview: Preview | null = null;
let inflight: Promise<Preview> | null = null;

const requestPreview = async (): Promise<Preview> => {
  const accessKey = getAccessKey();
  if (!accessKey) {
    throw new VSCodeApiError(401, "还没有输入访问口令", false);
  }
  let res: Response;
  try {
    res = await fetch("/api/vscode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accessKey }),
      signal: AbortSignal.timeout(65_000),
    });
  } catch {
    // status 0 = 请求没拿到任何回应（断网、代理没就绪、65 秒超时）。元素会在网络恢复后自动重连
    throw new VSCodeApiError(0, "连不上后端，请检查网络");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || typeof data.url !== "string") {
    if (res.status === 401) {
      clearAccessKey();
    }
    throw new VSCodeApiError(
      res.status,
      data.message || `后端返回 ${res.status}，请稍后重试`,
    );
  }
  return { url: data.url, expiresAt: data.expiresAt };
};

/** 机器因为 3 分钟没用被关了：手上的链接打不开了，下次连接要新的 */
export const forgetPreview = () => {
  cachedPreview = null;
};

/**
 * 拿一个可用的预览链接。force=true 时不用缓存：机器停了、链接过期时用它，
 * 后端会重新开机、启动 code-server、换新链接。
 */
export const fetchPreview = ({ force = false } = {}): Promise<Preview> => {
  if (force) {
    // 点了重试 / 重新连接，说明手上的链接不能用了：之后自动重连（不带 force）也不能再拿它
    cachedPreview = null;
  }
  if (
    !force &&
    cachedPreview &&
    Date.parse(cachedPreview.expiresAt) - Date.now() > 5 * 60_000
  ) {
    return Promise.resolve(cachedPreview);
  }
  if (!inflight) {
    inflight = requestPreview()
      .then((preview) => {
        cachedPreview = preview;
        return preview;
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
};

// ---------------------------------------------------------------------------
// 工具栏「VS Code」：插入一个 VS Code 元素，接在板上已有内容的后面（下方），视口移过去

// VS Code 元素里的内容（标题栏 + VS Code）整体放大的倍数。VS Code 在 Mac 浏览器里默认
// 编辑器 12px、界面 13px，放进白板显得太小；放大 1.25 倍后是 15px / 16px（见 VSCodeEmbed）。
export const VSCODE_UI_SCALE = 1.25;

// 选中元素时左边会出现属性面板（约 210px 宽）。屏幕够宽时，视口移过去时元素放在面板右边，
// 免得面板挡住 VS Code 左侧的图标栏和标题。单位是屏幕 px。
const PANEL_SPACE = 240;
const RIGHT_MARGIN = 40;
const MIN_AREA_WIDTH = 600;
// 视口上下留的空（工具栏、底部按钮），和白板同步移视口时一样
const TOP_SPACE = 90;
const BOTTOM_SPACE = 90;
// 和上面的内容隔开多少（场景坐标）
const GAP_ABOVE = 40;

/**
 * 12-18 以前放在视野中央，会直接盖住已有的内容和别的 VS Code。现在 VS Code 也是内容之一，
 * 按先后顺序排：放在所有内容下方、和内容左边对齐（板上没东西就放在 (0,0)），再把视口移过去。
 * 大小按 100% 缩放时正好放得下算，移过去以后就是 100%。
 * rightInset：右边被对话框占掉的宽度（屏幕 px）。
 */
export const insertVSCodeElement = (
  api: ExcalidrawImperativeAPI,
  rightInset = 0,
) => {
  const { width, height } = api.getAppState();
  const right = Math.max(RIGHT_MARGIN, rightInset + 24);
  const besidePanel = width - PANEL_SPACE - right >= MIN_AREA_WIDTH;
  const left = besidePanel ? PANEL_SPACE : width * 0.1;
  const areaWidth = besidePanel ? width - PANEL_SPACE - right : width * 0.8;
  // 元素跟着放大，VS Code 里面能用的空间最多仍是 960×600
  const elementWidth = Math.round(Math.min(960 * VSCODE_UI_SCALE, areaWidth));
  const elementHeight = Math.round(
    Math.max(
      240,
      Math.min(600 * VSCODE_UI_SCALE, height - TOP_SPACE - BOTTOM_SPACE),
    ),
  );

  const content = api.getSceneElements().filter((el) => !el.isDeleted);
  const [x1, , , y2] = content.length ? getCommonBounds(content) : [0, 0, 0, 0];
  const x = content.length ? x1 : 0;
  const y = content.length ? y2 + GAP_ABOVE : 0;

  const element = newEmbeddableElement({
    type: "embeddable",
    x,
    y,
    width: elementWidth,
    height: elementHeight,
    strokeColor: "transparent",
    backgroundColor: "transparent",
    link: VSCODE_PLACEHOLDER_LINK,
    customData: { type: "vscode" },
  });

  api.updateScene({
    elements: [...api.getSceneElementsIncludingDeleted(), element],
    appState: { selectedElementIds: { [element.id]: true } },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
  api.setViewport({
    target: [x, y, x + elementWidth, y + elementHeight],
    fit: "scale-down",
    animation: false,
    offsets: {
      top: TOP_SPACE,
      bottom: BOTTOM_SPACE,
      left: besidePanel ? left : (width - areaWidth) / 2,
      right: besidePanel ? right : (width - areaWidth) / 2,
    },
  });
  return element;
};
