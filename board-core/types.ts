/**
 * 白板的语义层：带 id 的有类型条目。模型和各个 agent 只写这些条目，
 * 位置（x / y / w / h、箭头折线）一律由服务端的排版代码算，模型不给坐标。
 *
 * 服务端（api/）和浏览器（excalidraw-app/board/）共用这份定义，所以这里不依赖任何包。
 */

export const ITEM_TYPES = [
  "heading",
  "text",
  "list",
  "note",
  "box",
  "code",
  "arrow",
  "figure",
] as const;
export type ItemType = typeof ITEM_TYPES[number];

export const LAYOUT_MODES = ["document", "grid", "flow"] as const;
export type LayoutMode = typeof LAYOUT_MODES[number];

export type BoxShape = "rectangle" | "ellipse" | "diamond";

export interface ItemStyle {
  /** 文字和线条颜色，例如 #1e1e1e */
  color?: string;
  /** 背景色（方框、便签） */
  bg?: string;
  /** 字体：内置的 excalifont / nunito / code，或第 7 项上线的自定义字体名 */
  font?: string;
  /** 字号（像素），不给就按类型取默认 */
  fontSize?: number;
}

/** agent 写进来的样子（没有坐标） */
export interface ItemInput {
  id: string;
  type: ItemType;
  /** heading / text / note / box / code 的文字 */
  text?: string;
  /** list 的各项 */
  items?: string[];
  /** heading 的级别 */
  level?: 1 | 2;
  /** box 的形状 */
  shape?: BoxShape;
  /** arrow：从哪个条目指到哪个条目 */
  from?: string;
  to?: string;
  /** arrow 上的字 */
  label?: string;
  /** note：它在解释哪个条目（便签会放在那个条目旁边） */
  near?: string;
  /** figure：图程序（函数图、几何图、电路图，见 board-core/figureItem.ts） */
  program?: string;
  style?: ItemStyle;
}

/** 排好版之后的条目：服务端算出的几何信息都在这里 */
export interface PlacedItem extends ItemInput {
  /** 写入顺序，决定阅读顺序；改内容不改它 */
  seq: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** 折好行的文字（heading / text / list / note / box / code） */
  lines?: string[];
  /** 实际字号 */
  fontSize?: number;
  /** arrow：绝对坐标的折线，第一个点是起点 */
  points?: [number, number][];
  /** arrow：标签中心点 */
  labelAt?: [number, number];
  /** arrow：标签框大小 */
  labelW?: number;
  labelH?: number;
}

export interface BoardState {
  id: string;
  version: number;
  mode: LayoutMode;
  /** 下一个条目的写入序号 */
  nextSeq: number;
  items: PlacedItem[];
  /**
   * 第 7 项：板上用到的自定义字体（只在 GET /api/board 的响应里有，不存进白板）。
   * 字体名 → 编号（Excalidraw 的 fontFamily）、最新版本、下载地址。
   */
  fonts?: Record<string, BoardFont>;
}

export interface BoardFont {
  id: number;
  version: string;
  url: string;
}

export const isNode = (item: { type: ItemType }) => item.type !== "arrow";

/** 对话框（/api/chat）推给浏览器的事件，一条 SSE data 一个 */
export type ChatEvent =
  | { type: "step"; tool: string; ok: boolean; ms: number; note?: string }
  | { type: "board"; version: number }
  | { type: "text"; text: string }
  | { type: "error"; message: string }
  | { type: "done"; ms: number; steps: number; model: string };
