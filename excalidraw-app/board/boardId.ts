/**
 * 当前是哪块白板（地址里的 ?board=xxx，没有就是 main），以及按白板分开的本机存档键。
 *
 * 12-18 用户：每块板要独立。以前手画的东西和 VS Code 存在同一份本机存档里，所有 ?board= 共用，
 * 在一块板上插的 VS Code 别的板上也有。现在每块板各存一份；main（不带 ?board）用原来的键，
 * 原来画的都还在 main 上。这个文件不依赖别的模块，app_constants 在加载时就要用。
 */
export const MAIN_BOARD = "main";

const BOARD_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** 地址里的 ?board=xxx，没有或不合法就用 main */
export const boardIdFromUrl = (search = window.location.search) => {
  const id = new URLSearchParams(search).get("board");
  return id && BOARD_ID_RE.test(id) ? id : MAIN_BOARD;
};

/** 本机存档键按白板分开：main 用原来的键，别的板加后缀 */
export const boardStorageKey = (base: string, boardId: string) =>
  boardId === MAIN_BOARD ? base : `${base}:board:${boardId}`;

/** 某个键是不是（某块板的）这个存档 */
export const isBoardStorageKey = (key: string, base: string) =>
  key === base || key.startsWith(`${base}:board:`);
