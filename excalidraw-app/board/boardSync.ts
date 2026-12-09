/**
 * 把服务器上的白板（agent 通过 MCP 写的条目）同步到画布上。
 *
 * - 轮询 GET /api/board?id=…&since=版本号：没变回 204。间隔自适应：最近 60 秒有动静（本地操作、
 *   远端改动、对话框）1 秒，之后 3 秒，5 分钟没动静 10 秒；标签页不可见就停，回来马上拉一次。
 * - 只替换 id 以 mcp_ 开头的元素，人手画的元素一个不动；不进撤销历史。
 * - 作业里的时序坑：
 *   1. 画布第一次 onChange 之前不 updateScene（初始数据还没载入，会被覆盖）；
 *   2. 字体加载完（document.fonts 的 loadingdone）再画一次，文字尺寸按真字体重算；
 *   3. 白板是空的就不移动视口（对空内容做缩放会放大到 3000%）；有内容时只在第一次
 *      把视口移过去，并且最多缩到 100%（scale-down），不打扰之后的浏览。
 * - 第 7 项：响应里的 fonts（板上用到的自定义字体）交给 boardFonts 加载；先按已有字体画出来，
 *   新字体（或新版本）加载好后再重画一次，板上的字换成新字形。
 * - 第 5 项：屏幕窄（手机）时，条目先按方案 R 重排成适合屏宽的一列再画（phoneView.ts），只改显示；
 *   屏幕宽窄变了（转屏、拉窗口）就按新的宽窄重画。
 * - 已知限制：在画布上拖动 mcp_ 元素，下一次服务器改版会被覆盖（单向同步，作业不要求回写）。
 *   手机上人手画的元素（例如 VS Code）还在桌面坐标，不跟着重排。
 */
import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
} from "@excalidraw/excalidraw";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { MCP_PREFIX, toSkeletons } from "../../board-core/skeleton";

import { syncBoardFonts } from "./boardFonts";
import {
  PHONE_QUERY,
  isPhoneScreen,
  phoneItems,
  phoneWidth,
} from "./phoneView";

import type { BoardState, PlacedItem } from "../../board-core/types";

const FAST_MS = 1_000;
const MEDIUM_MS = 3_000;
const SLOW_MS = 10_000;
const ACTIVE_WINDOW_MS = 60_000;
const IDLE_AFTER_MS = 5 * 60_000;

type Skeletons = Parameters<typeof convertToExcalidrawElements>[0];

/** 白板条目占的范围（场景坐标 [x1, y1, x2, y2]），用来把视口移过去 */
const boundsOf = (items: PlacedItem[]) => {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const it of items) {
    if (it.points) {
      for (const [x, y] of it.points) {
        xs.push(x);
        ys.push(y);
      }
    } else {
      xs.push(it.x, it.x + it.w);
      ys.push(it.y, it.y + it.h);
    }
  }
  return [
    Math.min(...xs),
    Math.min(...ys),
    Math.max(...xs),
    Math.max(...ys),
  ] as [number, number, number, number];
};

/**
 * 对话框开着时，它浮在白板右边（宽 360 px），刚画好的条目会被它挡住一截。
 * 第一次把视口移到条目上时，把它占的宽度从右边让出来。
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

/** 地址里的 ?board=xxx，没有就用 main */
export const boardIdFromUrl = () => {
  const id = new URLSearchParams(window.location.search).get("board");
  return id && /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : "main";
};

export class BoardSync {
  private version = -1;
  private board: BoardState | null = null;
  private ready = false;
  private stopped = false;
  private timer: number | undefined;
  private inflight: Promise<void> | null = null;
  private lastActivity = Date.now();
  private movedViewport = false;
  private failures = 0;
  /** 已经加载好的自定义字体：名字 → Excalidraw 字体编号 */
  private fontIds: Record<string, number> = {};
  /** 手机上：按屏宽重排过的条目（对应哪一版白板） */
  private phone: { board: BoardState; items: PlacedItem[] } | null = null;
  private phoneMode = isPhoneScreen();
  private media =
    typeof window !== "undefined"
      ? window.matchMedia?.(PHONE_QUERY)
      : undefined;

  constructor(private api: ExcalidrawImperativeAPI, readonly boardId: string) {}

  start() {
    document.addEventListener("visibilitychange", this.onVisibility);
    document.fonts?.addEventListener?.("loadingdone", this.onFontsLoaded);
    this.media?.addEventListener?.("change", this.onScreenChange);
    this.schedule(0);
  }

  stop() {
    this.stopped = true;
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

  /** 马上拉一次（对话框写完白板时调用） */
  pullNow() {
    this.lastActivity = Date.now();
    return this.poll();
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
    if (this.stopped || document.hidden) {
      return;
    }
    this.timer = window.setTimeout(async () => {
      await this.poll();
      this.schedule(this.interval());
    }, ms);
  }

  private onVisibility = () => {
    if (!document.hidden) {
      this.lastActivity = Date.now();
      this.schedule(0);
    } else {
      window.clearTimeout(this.timer);
    }
  };

  /** 屏幕在手机 / 桌面之间切换：按新的宽窄重画，视口重新对准内容 */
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
      this.movedViewport = false;
      this.apply(board);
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
    }
  }

  private async loadFonts(board: BoardState) {
    const { ids, changed } = await syncBoardFonts(board.fonts);
    this.fontIds = ids;
    if (changed && this.ready && this.board === board) {
      this.apply(board);
    }
  }

  private apply(board: BoardState) {
    if (this.api.isDestroyed) {
      return;
    }
    const items = this.displayItems(board);
    const skeletons = toSkeletons(items, {
      fontIds: this.fontIds,
    }) as unknown as Skeletons;
    const fresh = convertToExcalidrawElements(skeletons, {
      regenerateIds: false,
    });
    const others = this.api
      .getSceneElementsIncludingDeleted()
      .filter((el) => !el.id.startsWith(MCP_PREFIX));
    this.api.updateScene({
      elements: [...others, ...fresh],
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    if (!this.movedViewport && fresh.length) {
      this.movedViewport = true;
      const humanDrawn = others.some((el) => !el.isDeleted);
      if (!humanDrawn) {
        const right = chatPanelInset();
        this.api.setViewport({
          target: boundsOf(items),
          fit: "scale-down",
          animation: false,
          ...(right ? { offsets: { right: right + 24 } } : {}),
        });
      }
    }
  }
}
