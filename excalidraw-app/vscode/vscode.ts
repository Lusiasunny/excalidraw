/**
 * 白板里的云端 VS Code：口令、调后端、插入元素。
 *
 * 白板数据里只存「这是一个 VS Code 元素」：
 *   - customData.type === "vscode"
 *   - link 固定为占位地址 VSCODE_PLACEHOLDER_LINK
 * 预览链接带临时口令、1 小时过期，只放在内存里，每次打开时向后端要新的。
 */
import { newEmbeddableElement } from "@excalidraw/element";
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
// 访问口令（后端接口要求；浏览器记住，口令错误时清掉）

const ACCESS_KEY_STORAGE_KEY = "excalidraw-vscode-access-key";

export const getAccessKey = () => {
  try {
    return localStorage.getItem(ACCESS_KEY_STORAGE_KEY);
  } catch {
    return null;
  }
};

/** 弹窗让用户输入口令；取消或留空返回 null */
export const askAccessKey = () => {
  const value = window.prompt("请输入 VS Code 访问口令")?.trim();
  if (!value) {
    return null;
  }
  try {
    localStorage.setItem(ACCESS_KEY_STORAGE_KEY, value);
  } catch {
    // 存不了也能用这一次
  }
  return value;
};

const clearAccessKey = () => {
  try {
    localStorage.removeItem(ACCESS_KEY_STORAGE_KEY);
  } catch {
    // ignore
  }
};

// ---------------------------------------------------------------------------
// 调后端 POST /api/vscode

export class VSCodeApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Preview = { url: string; expiresAt: string };

/** 只在内存里：多个 VS Code 元素共用，快过期（剩不到 5 分钟）就重新要 */
let cachedPreview: Preview | null = null;
let inflight: Promise<Preview> | null = null;

const requestPreview = async (): Promise<Preview> => {
  const accessKey = getAccessKey();
  if (!accessKey) {
    throw new VSCodeApiError(401, "还没有输入访问口令");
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
    throw new VSCodeApiError(0, "连不上后端，请检查网络后重试");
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

/**
 * 拿一个可用的预览链接。force=true 时不用缓存：机器停了、链接过期时用它，
 * 后端会重新开机、启动 code-server、换新链接。
 */
export const fetchPreview = ({ force = false } = {}): Promise<Preview> => {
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
// 工具栏「VS Code」：在当前视野中央插入一个 VS Code 元素

export const insertVSCodeElement = (api: ExcalidrawImperativeAPI) => {
  if (!getAccessKey() && !askAccessKey()) {
    api.setToast({
      message: "需要访问口令才能打开 VS Code",
      closable: true,
      duration: 4000,
    });
    return;
  }

  const { scrollX, scrollY, zoom, width, height } = api.getAppState();
  const viewportWidth = width / zoom.value;
  const viewportHeight = height / zoom.value;
  const elementWidth = Math.round(Math.min(960, viewportWidth * 0.8));
  const elementHeight = Math.round(Math.min(600, viewportHeight * 0.8));

  const element = newEmbeddableElement({
    type: "embeddable",
    x: -scrollX + viewportWidth / 2 - elementWidth / 2,
    y: -scrollY + viewportHeight / 2 - elementHeight / 2,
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
};
