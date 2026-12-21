/**
 * 把服务器上的白板（agent 通过 MCP 写的条目）同步到画布上。
 *
 * - 轮询 GET /api/board?id=…&since=版本号：没变回 204。间隔自适应：最近 60 秒有动静（本地操作、
 *   远端改动、对话框）1 秒，之后 3 秒，5 分钟没动静 10 秒；标签页不可见就停，回来马上拉一次。
 * - 只替换 id 以 mcp_ 开头的元素，人手画的元素一个不动；不进撤销历史。
 * - 作业里的时序坑：
 *   1. 画布第一次 onChange 之前不 updateScene（初始数据还没载入，会被覆盖）；
 *   2. 字体加载完（document.fonts 的 loadingdone）再画一次，文字尺寸按真字体重算；
 *   3. 白板是空的就不移动视口（对空内容做缩放会放大到 3000%）；移视口最多放大到 100%。
 * - 和手放的东西（手画的线框、VS Code）一起排：见 boardFlow.ts。手放的不动，agent 的条目从 (0,0)
 *   起一行一行往下放，压到手放的东西就往下挪；VS Code 挪动、缩放、删掉后马上重排。
 * - 视口（12-18 用户在正式站上：对话框画好了，视口没动，条目在屏幕外，看起来像「没画」）：
 *   1. 打开页面（刷新、换一块板）：缩放到板上所有内容正好都看得见、在屏幕中间（最多 100%）；
 *   2. 对话框写完：移到这次新加 / 改了的条目上（是用户自己让画的）；
 *   3. 页面开着时板上变了（例如 Claude Code 经 MCP 写的），新的条目一个都不在眼前：移过去；
 *      看得见的时候不动，不打扰之后的浏览。
 * - 第 7 项：响应里的 fonts（板上用到的自定义字体）交给 boardFonts 加载；先按已有字体画出来，
 *   新字体（或新版本）加载好后再重画一次，板上的字换成新字形。
 * - 第 5 项：屏幕窄（手机）时，条目先按方案 R 重排成适合屏宽的一列再画（phoneView.ts），只改显示；
 *   屏幕宽窄变了（转屏、拉窗口）就按新的宽窄重画。
 * - 第 9 条：运行结果卡片、程序画的图（dock 条目）放在 VS Code 右边，从 VS Code 画箭头连过去
 *   （boardFlow.ts 的 dockToVSCode；箭头只在这个浏览器里画，id 是 mcp___dock-link）。
 *   图片条目的内容按 sha 从 /api/board?image= 下载，addFiles 放进画布（同一张图只下一次）。
 *   手机上不挂（VS Code 不跟着手机重排），照服务器的顺序排在最后。
 * - 第 7、8 条：白板要登录才看得到，只看得到自己账号的。没登录（接口回 401）就把画布上 agent 的条目
 *   拿掉、停止轮询，等登录；登录或换了账号就从头拉一遍（换账号 = 换了一批白板）。
 * - 已知限制：在画布上拖动 mcp_ 元素，下一次服务器改版会被覆盖（单向同步，作业不要求回写）。
 *   手机上人手画的元素（例如 VS Code）还在桌面坐标，不跟着重排。
 */
import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
  getCommonBounds,
} from "@excalidraw/excalidraw";

import type {
  ExcalidrawElement,
  FileId,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";
import type {
  AppState,
  BinaryFileData,
  DataURL,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";

import { MCP_PREFIX, toSkeletons } from "../../board-core/skeleton";

import { isLoggedIn, markLoggedOut, onAccountChange } from "../account/account";
import { isVSCodeElement } from "../vscode/vscode";

import {
  changedIds,
  classifyFree,
  dockToVSCode,
  flowAroundObstacles,
  intersects,
  itemBox,
  unionBox,
} from "./boardFlow";
import { syncBoardFonts } from "./boardFonts";
import {
  PHONE_QUERY,
  isPhoneScreen,
  phoneItems,
  phoneWidth,
} from "./phoneView";

import type { Box, FlowMemo, FreeElement } from "./boardFlow";

import type { BoardState, PlacedItem } from "../../board-core/types";

export { boardIdFromUrl } from "./boardId";

const FAST_MS = 1_000;
const MEDIUM_MS = 3_000;
const SLOW_MS = 10_000;
const ACTIVE_WINDOW_MS = 60_000;
const IDLE_AFTER_MS = 5 * 60_000;

/** 移视口时四周留的空（屏幕 px）：上面是工具栏，下面是缩放、撤销和对话按钮 */
const VIEW_MARGIN = { top: 90, bottom: 90, left: 40, right: 40 };

type Skeletons = NonNullable<Parameters<typeof convertToExcalidrawElements>[0]>;

/**
 * 对话框开着时，它浮在白板右边（宽 360 px），刚画好的条目会被它挡住一截。
 * 移视口时把它占的宽度从右边让出来。
 * 手机上对话框铺满整屏（左边缘在屏幕左半边），白板本来就看不见，不用让。
 */
export const chatPanelInset = () => {
  const panel = document.querySelector(".board-chat__panel");
  if (!panel) {
    return 0;
  }
  const { left } = panel.getBoundingClientRect();
  return left > window.innerWidth / 2 ? Math.ceil(window.innerWidth - left) : 0;
};

/** 移视口时可用区域四周的空（屏幕 px），right 里含对话框 */
export const viewOffsets = (left: number = VIEW_MARGIN.left) => ({
  ...VIEW_MARGIN,
  left,
  right: VIEW_MARGIN.right + chatPanelInset(),
});

/** 元素占的范围 */
const elementBox = (el: ExcalidrawElement) => getCommonBounds([el]) as Box;

/** 从 VS Code 指向结果卡片的箭头（只在浏览器里画；条目 id 不能含 __，所以不会和 agent 的撞） */
export const DOCK_LINK_ID = `${MCP_PREFIX}__dock-link`;

const blobToDataURL = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

const memoKey = (boardId: string) => `board-flow:${boardId}`;

const loadMemo = (boardId: string): FlowMemo | null => {
  try {
    const value = JSON.parse(localStorage.getItem(memoKey(boardId)) ?? "");
    if (typeof value?.at === "number" && Array.isArray(value.notes)) {
      return { at: value.at, notes: value.notes.map(String) };
    }
  } catch {
    // 没存过或坏了：这块板第一次按这套规则排
  }
  return null;
};

const saveMemo = (boardId: string, memo: FlowMemo) => {
  try {
    localStorage.setItem(memoKey(boardId), JSON.stringify(memo));
  } catch {
    // 存不了（隐私模式、满了）：下次手画的都按挡路算
  }
};

/** VS Code 元素的位置和大小，变了就重排 */
const vscodeSignature = (elements: readonly ExcalidrawElement[]) =>
  elements
    .filter((el) => !el.isDeleted && isVSCodeElement(el))
    .map(
      (el) =>
        `${el.id}:${Math.round(el.x)}:${Math.round(el.y)}:${Math.round(
          el.width,
        )}:${Math.round(el.height)}`,
    )
    .join("|");

export class BoardSync {
  private version = -1;
  private board: BoardState | null = null;
  private ready = false;
  private stopped = false;
  private timer: number | undefined;
  private inflight: Promise<void> | null = null;
  private lastActivity = Date.now();
  private failures = 0;
  /** 打开页面后有没有把视口对准过板上的内容 */
  private fitted = false;
  /** 上一次画到画布上的白板版本（-1 = 还没画过）：用来分辨「页面开着时板上变了」 */
  private shownVersion = -1;
  /** 上一次画到画布上的条目（排好版的样子） */
  private shown: PlacedItem[] = [];
  /** 上一版白板的条目（服务器给的），用来找出新加 / 改了的 */
  private prevItems: PlacedItem[] | null = null;
  /** 最近一次板上变化里新加 / 改了的条目 */
  private changed = new Set<string>();
  /** 上一次排版时 VS Code 的位置和大小 */
  private vscodeSig = "";
  /** 已经加载好的自定义字体：名字 → Excalidraw 字体编号 */
  private fontIds: Record<string, number> = {};
  /** 图片（按 sha）：正在下 / 下好了 / 下不了（下不了的过 30 秒再试） */
  private files = new Map<string, "loading" | "ready" | number>();
  /** 手机上：按屏宽重排过的条目（对应哪一版白板） */
  private phone: { board: BoardState; items: PlacedItem[] } | null = null;
  private phoneMode = isPhoneScreen();
  private media =
    typeof window !== "undefined"
      ? window.matchMedia?.(PHONE_QUERY)
      : undefined;

  /** 这一版内容是哪个登录状态拉到的：登录、退出、换账号时重来 */
  private unsubscribeAccount: (() => void) | null = null;

  constructor(private api: ExcalidrawImperativeAPI, readonly boardId: string) {}

  start() {
    this.unsubscribeAccount = onAccountChange(this.onAccountChange);
    document.addEventListener("visibilitychange", this.onVisibility);
    document.fonts?.addEventListener?.("loadingdone", this.onFontsLoaded);
    this.media?.addEventListener?.("change", this.onScreenChange);
    this.schedule(0);
  }

  stop() {
    this.stopped = true;
    this.unsubscribeAccount?.();
    window.clearTimeout(this.timer);
    document.removeEventListener("visibilitychange", this.onVisibility);
    document.fonts?.removeEventListener?.("loadingdone", this.onFontsLoaded);
    this.media?.removeEventListener?.("change", this.onScreenChange);
  }

  /** 画布第一次 onChange 之后调用：之前拉到的白板这时才画上去 */
  markReady() {
    if (this.ready) {
      return;
    }
    this.ready = true;
    if (this.board) {
      this.apply(this.board);
    } else if (this.failures) {
      // 白板没拉到：先把本机已有的内容对准
      this.fitAll();
    }
  }

  /** 用户在动（画、拖、缩放）：回到 1 秒一次 */
  noteActivity() {
    const wasSlow = this.interval() > FAST_MS;
    this.lastActivity = Date.now();
    if (wasSlow) {
      this.schedule(0);
    }
  }

  /**
   * 画布每次变化时调用：VS Code 挪动、缩放、删掉（松手以后）就重排 agent 的条目，
   * 让它们绕开新位置的 VS Code，或者回到让出来的地方。
   */
  noteScene(elements: readonly ExcalidrawElement[], appState: AppState) {
    if (
      !this.ready ||
      !this.board ||
      appState.isResizing ||
      appState.isRotating ||
      appState.selectedElementsAreBeingDragged ||
      appState.newElement
    ) {
      return;
    }
    if (vscodeSignature(elements) !== this.vscodeSig) {
      this.apply(this.board);
    }
  }

  /**
   * 马上拉一次（对话框写完白板时调用）。focus：拉完把视口移到这次新加 / 改了的条目上。
   * 正在拉的那次可能是写入之前发出的，拿到的还是旧版本，所以等它回来再拉一次。
   */
  async pullNow(focus = false) {
    this.lastActivity = Date.now();
    if (this.inflight) {
      await this.inflight;
    }
    await this.poll();
    if (focus) {
      this.focusChanged();
    }
  }

  /** 把视口移到某块范围上：正好看得见、在中间，最多放大到 100% */
  private focusBox(target: Box) {
    if (!this.ready || this.api.isDestroyed) {
      return;
    }
    this.api.setViewport({
      target,
      fit: "scale-down",
      animation: false,
      offsets: viewOffsets(),
    });
  }

  /** 板上所有内容（手放的、agent 的）正好都看得见 */
  private fitAll() {
    const elements = this.api
      .getSceneElements()
      .filter((el: NonDeletedExcalidrawElement) => !el.isDeleted);
    if (!elements.length) {
      return;
    }
    this.fitted = true;
    this.focusBox(getCommonBounds(elements) as Box);
  }

  /** 这次新加 / 改了的条目（没有就是全部 agent 的条目） */
  private changedItems() {
    const changed = this.shown.filter((it) => this.changed.has(it.id));
    return changed.length ? changed : this.shown;
  }

  private focusChanged() {
    const items = this.changedItems();
    if (items.length) {
      this.focusBox(unionBox(items.map(itemBox)));
    }
  }

  /** 条目里有没有哪个在眼前（被右边的对话框挡住的不算） */
  private anyVisible(items: PlacedItem[]) {
    const { scrollX, scrollY, zoom, width, height } = this.api.getAppState();
    const z = zoom.value;
    const view: Box = [
      -scrollX,
      -scrollY,
      -scrollX + (width - chatPanelInset()) / z,
      -scrollY + height / z,
    ];
    return items.some((it) => intersects(itemBox(it), view));
  }

  private interval() {
    const idle = Date.now() - this.lastActivity;
    const base =
      idle < ACTIVE_WINDOW_MS
        ? FAST_MS
        : idle < IDLE_AFTER_MS
        ? MEDIUM_MS
        : SLOW_MS;
    // 连不上时退避，最多 30 秒
    return this.failures
      ? Math.min(30_000, base * 2 ** Math.min(this.failures, 5))
      : base;
  }

  private schedule(ms: number) {
    window.clearTimeout(this.timer);
    // 没登录就不轮询（登录后 onAccountChange 会重新开始）
    if (this.stopped || document.hidden || !isLoggedIn()) {
      return;
    }
    this.timer = window.setTimeout(async () => {
      await this.poll();
      this.schedule(this.interval());
    }, ms);
  }

  /** 登录、退出、换账号：从头来（换账号 = 换了一批白板），退出就拿掉画布上 agent 的条目 */
  private onAccountChange = () => {
    this.version = -1;
    this.board = null;
    this.prevItems = null;
    this.shownVersion = -1;
    this.phone = null;
    if (!isLoggedIn()) {
      this.clearAgentItems();
      return;
    }
    this.fitted = false;
    this.lastActivity = Date.now();
    this.schedule(0);
  };

  /** 画布上 agent 的条目都拿掉（没登录时不显示白板内容） */
  private clearAgentItems() {
    if (this.api.isDestroyed) {
      return;
    }
    const scene = this.api.getSceneElementsIncludingDeleted();
    if (scene.some((el) => el.id.startsWith(MCP_PREFIX) && !el.isDeleted)) {
      this.api.updateScene({
        elements: scene.filter((el) => !el.id.startsWith(MCP_PREFIX)),
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    }
    this.shown = [];
  }

  private onVisibility = () => {
    if (!document.hidden) {
      this.lastActivity = Date.now();
      this.schedule(0);
    } else {
      window.clearTimeout(this.timer);
    }
  };

  /** 屏幕在手机 / 桌面之间切换：按新的宽窄重画，视口重新对准所有内容 */
  private onScreenChange = async () => {
    this.phoneMode = isPhoneScreen();
    const board = this.board;
    if (!board) {
      return;
    }
    if (this.phoneMode) {
      await this.preparePhone(board);
    }
    if (this.ready && this.board === board) {
      this.apply(board);
      this.fitAll();
    }
  };

  private async preparePhone(board: BoardState) {
    try {
      this.phone = {
        board,
        items: await phoneItems(board.items, phoneWidth(window.innerWidth)),
      };
    } catch {
      // 排版代码没加载上或出错：照桌面样子画，白板照样能看
      this.phone = null;
    }
  }

  private displayItems(board: BoardState) {
    return this.phoneMode && this.phone?.board === board
      ? this.phone.items
      : board.items;
  }

  private onFontsLoaded = () => {
    if (this.board && this.ready) {
      this.apply(this.board);
    }
  };

  private poll() {
    if (!this.inflight) {
      this.inflight = this.fetchBoard().finally(() => {
        this.inflight = null;
      });
    }
    return this.inflight;
  }

  private async fetchBoard() {
    try {
      const res = await fetch(
        `/api/board?id=${encodeURIComponent(this.boardId)}&since=${
          this.version
        }`,
        { cache: "no-store" },
      );
      if (res.status === 204) {
        this.failures = 0;
        return;
      }
      if (res.status === 401) {
        // 登录过期或在别处退出了
        this.failures = 0;
        markLoggedOut();
        return;
      }
      if (!res.ok) {
        throw new Error(String(res.status));
      }
      const board = (await res.json()) as BoardState;
      this.failures = 0;
      if (board.version === this.version) {
        return;
      }
      this.version = board.version;
      if (this.phoneMode) {
        await this.preparePhone(board);
      }
      this.board = board;
      this.lastActivity = Date.now();
      if (this.ready) {
        this.apply(board);
      }
      void this.loadFonts(board);
    } catch {
      this.failures++;
      if (this.ready && !this.fitted && !this.board) {
        this.fitAll();
      }
    }
  }

  private async loadFonts(board: BoardState) {
    const { ids, changed } = await syncBoardFonts(board.fonts);
    this.fontIds = ids;
    if (changed && this.ready && this.board === board) {
      this.apply(board);
    }
  }

  /** agent 的条目和手放的东西一起排（boardFlow.ts）；link = VS Code 到结果卡片的箭头 */
  private layout(board: BoardState, scene: readonly ExcalidrawElement[]) {
    const raw = this.displayItems(board);
    const free: FreeElement[] = scene
      .filter((el) => !el.isDeleted && !el.id.startsWith(MCP_PREFIX))
      .map((el) => ({
        id: el.id,
        box: elementBox(el),
        updated: el.updated,
        vscode: isVSCodeElement(el),
      }));
    const agentShown = scene
      .filter((el) => !el.isDeleted && el.id.startsWith(MCP_PREFIX))
      .map(elementBox);
    const { obstacles, notes } = classifyFree(
      free,
      agentShown,
      loadMemo(this.boardId),
    );
    saveMemo(this.boardId, { at: Date.now(), notes });
    // 挂到最后一个 VS Code 旁边（一般只有一个）；手机上不挂
    const vscodes = scene.filter((el) => !el.isDeleted && isVSCodeElement(el));
    const target = vscodes[vscodes.length - 1];
    if (!target || this.phoneMode || !raw.some((it) => it.dock)) {
      return { items: flowAroundObstacles(raw, obstacles), link: null };
    }
    const vbox = elementBox(target);
    const dock = dockToVSCode(
      raw,
      vbox,
      obstacles.filter((o) => o.some((v, i) => v !== vbox[i])),
    );
    return {
      items: [
        ...flowAroundObstacles(dock.rest, [...obstacles, ...dock.boxes]),
        ...dock.docked,
      ],
      link: dock.link,
    };
  }

  /** 板上图片条目的内容：没下过的去下，下好了 addFiles，画布自己会重画 */
  private loadImages(items: PlacedItem[]) {
    const have = this.api.getFiles();
    for (const it of items) {
      const sha = it.type === "image" ? it.image?.sha : undefined;
      if (!sha) {
        continue;
      }
      const state = this.files.get(sha);
      if (have[sha]) {
        this.files.set(sha, "ready");
        continue;
      }
      if (
        state === "loading" ||
        state === "ready" ||
        (typeof state === "number" && Date.now() - state < 30_000)
      ) {
        continue;
      }
      this.files.set(sha, "loading");
      const url = `/api/board?id=${encodeURIComponent(
        this.boardId,
      )}&image=${encodeURIComponent(it.id)}&v=${sha}`;
      void fetch(url)
        .then(async (res) => {
          if (!res.ok) {
            throw new Error(String(res.status));
          }
          const blob = await res.blob();
          const file: BinaryFileData = {
            id: sha as FileId,
            mimeType: (it.image?.mime ??
              blob.type) as BinaryFileData["mimeType"],
            dataURL: (await blobToDataURL(blob)) as DataURL,
            created: Date.now(),
          };
          if (!this.api.isDestroyed) {
            this.api.addFiles([file]);
          }
          this.files.set(sha, "ready");
        })
        .catch(() => {
          this.files.set(sha, Date.now());
        });
    }
  }

  private apply(board: BoardState) {
    if (this.api.isDestroyed) {
      return;
    }
    const scene = this.api.getSceneElementsIncludingDeleted();
    const others = scene.filter((el) => !el.id.startsWith(MCP_PREFIX));
    const { items, link } = this.layout(board, scene);
    const skeletons = toSkeletons(items, {
      fontIds: this.fontIds,
    }) as unknown as Skeletons;
    if (link) {
      const [[x0, y0], [x1, y1]] = link;
      skeletons.push({
        type: "arrow",
        id: DOCK_LINK_ID,
        x: x0,
        y: y0,
        points: [
          [0, 0],
          [x1 - x0, y1 - y0],
        ],
        strokeColor: "#495057",
        endArrowhead: "arrow",
        startArrowhead: null,
        roundness: null,
        customData: { mcp: true },
      } as unknown as Skeletons[number]);
    }
    this.loadImages(items);
    const fresh = convertToExcalidrawElements(skeletons, {
      regenerateIds: false,
    });
    this.api.updateScene({
      elements: [...others, ...fresh],
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    this.vscodeSig = vscodeSignature(others);

    const newVersion = board.version !== this.shownVersion;
    // 页面开着时板上变了（不是刚打开页面拉到的第一版）
    const liveChange = newVersion && this.shownVersion !== -1;
    if (newVersion) {
      this.changed = changedIds(this.prevItems, board.items);
      this.prevItems = board.items;
    }
    this.shownVersion = board.version;
    this.shown = items;

    if (!this.fitted) {
      this.fitAll();
    } else if (
      liveChange &&
      this.changed.size &&
      !this.anyVisible(this.changedItems())
    ) {
      this.focusChanged();
    }
  }
}
