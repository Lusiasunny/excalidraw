/**
 * 白板的纯函数操作：合并条目、检查引用、重新排版、删除。不碰存储，方便单测；
 * 存储那一步（比较版本再写）在 store.ts。
 */
import { checkLayout } from "../../board-core/check.js";
import {
  figureErrors,
  normalizeFigureProgram,
} from "../../board-core/figureItem.js";
import { layoutBoard } from "../../board-core/layout.js";

import { ToolError } from "./hooks.js";

import type {
  BoardState,
  ItemInput,
  LayoutMode,
  PlacedItem,
} from "../../board-core/types.js";

export const MAX_ITEMS = 300;
/** 整块白板 JSON 的上限（Upstash 单个值 / 单次请求都有上限，留足余量） */
export const MAX_BOARD_JSON = 400_000;

type Stored = ItemInput & { seq: number };

/** 去掉排版算出来的几何信息，只留语义（重新排版时从语义重算） */
export const stripGeometry = (item: PlacedItem): Stored => {
  const {
    x: _x,
    y: _y,
    w: _w,
    h: _h,
    lines: _lines,
    fontSize: _fontSize,
    points: _points,
    labelAt: _labelAt,
    labelW: _labelW,
    labelH: _labelH,
    ...rest
  } = item;
  return rest;
};

const TEXT_TYPES = new Set(["heading", "text", "note", "box", "code"]);

/** 检查整块白板的引用和必填字段；一次列出所有问题，模型可以一次改完 */
export const validateItems = (items: Stored[]) => {
  const problems: string[] = [];
  const nodes = new Map(
    items.filter((i) => i.type !== "arrow").map((i) => [i.id, i]),
  );
  for (const it of items) {
    if (TEXT_TYPES.has(it.type) && !it.text?.trim()) {
      problems.push(`${it.id}（${it.type}）缺少 text`);
    }
    if (it.type === "list" && !it.items?.length && !it.text?.trim()) {
      problems.push(`${it.id}（list）缺少 items`);
    }
    if (it.type === "arrow") {
      if (!it.from || !it.to) {
        problems.push(`${it.id}（arrow）要同时给 from 和 to`);
      } else {
        for (const end of [it.from, it.to]) {
          if (!nodes.has(end)) {
            problems.push(
              `${it.id}（arrow）指向的 ${end} 不存在（箭头只能连已有的、非箭头条目；同一次写入里的新条目也算）`,
            );
          }
        }
      }
    }
    if (it.type === "figure") {
      const errors = figureErrors(it.program);
      if (errors.length) {
        problems.push(`${it.id}（figure）的图程序要改：${errors.join("；")}`);
      }
    }
    if (it.near && !nodes.has(it.near)) {
      problems.push(`${it.id} 的 near 指向的 ${it.near} 不存在`);
    }
  }
  if (items.length > MAX_ITEMS) {
    problems.push(`条目太多（${items.length}），一块白板最多 ${MAX_ITEMS} 个`);
  }
  if (problems.length) {
    throw new ToolError(`没有写入，请改正后重试：${problems.join("；")}`);
  }
};

const relayout = (board: BoardState, items: Stored[], mode: LayoutMode) => {
  const placed = layoutBoard(items, mode);
  const next: BoardState = { ...board, mode, items: placed };
  const size = JSON.stringify(next).length;
  if (size > MAX_BOARD_JSON) {
    throw new ToolError(
      `白板内容太多（约 ${Math.round(size / 1000)} KB，上限 ${
        MAX_BOARD_JSON / 1000
      } KB），删掉一些条目或缩短文字`,
    );
  }
  return next;
};

export interface WriteReport {
  added: string[];
  updated: string[];
}

/**
 * 按 id 合并：新 id 追加在最后（阅读顺序），已有 id 用给出的字段覆盖旧值、阅读顺序不变；
 * 类型变了就整条替换。然后检查引用、整块重新排版。
 */
export const applyWrite = (
  board: BoardState,
  input: ItemInput[],
  mode?: LayoutMode,
): { board: BoardState; report: WriteReport } => {
  const seen = new Set<string>();
  for (const it of input) {
    if (seen.has(it.id)) {
      throw new ToolError(`同一次写入里 id ${it.id} 出现了两次`);
    }
    seen.add(it.id);
  }
  const items = new Map(board.items.map((i) => [i.id, stripGeometry(i)]));
  let nextSeq = board.nextSeq;
  const report: WriteReport = { added: [], updated: [] };
  for (const raw of input) {
    // 漏写「模板」的图程序存成补好的样子（白板摘要里模型看到的就是对的写法）
    const it =
      raw.type === "figure" && raw.program
        ? { ...raw, program: normalizeFigureProgram(raw.program) }
        : raw;
    const prev = items.get(it.id);
    if (prev) {
      const merged =
        prev.type === it.type ? { ...prev, ...it } : { ...it, seq: prev.seq };
      items.set(it.id, { ...merged, seq: prev.seq });
      report.updated.push(it.id);
    } else {
      items.set(it.id, { ...it, seq: nextSeq++ });
      report.added.push(it.id);
    }
  }
  const list = [...items.values()];
  validateItems(list);
  return {
    board: { ...relayout(board, list, mode ?? board.mode), nextSeq },
    report,
  };
};

export const applyLayout = (board: BoardState, mode: LayoutMode) =>
  relayout(board, board.items.map(stripGeometry), mode);

/** 删除条目；连着被删条目的箭头一起删；便签的 near 指向被删条目就去掉 near */
export const applyDelete = (board: BoardState, ids: string[]) => {
  const remove = new Set(ids);
  const existing = new Set(board.items.map((i) => i.id));
  const missing = ids.filter((id) => !existing.has(id));
  const alsoRemoved: string[] = [];
  const kept: Stored[] = [];
  for (const item of board.items.map(stripGeometry)) {
    if (remove.has(item.id)) {
      continue;
    }
    if (
      item.type === "arrow" &&
      ((item.from && remove.has(item.from)) || (item.to && remove.has(item.to)))
    ) {
      alsoRemoved.push(item.id);
      continue;
    }
    kept.push(
      item.near && remove.has(item.near) ? { ...item, near: undefined } : item,
    );
  }
  return {
    board: relayout(board, kept, board.mode),
    removed: ids.filter((id) => existing.has(id)),
    alsoRemoved,
    missing,
  };
};

/**
 * 排版检查的结果，一句话给模型。
 * 网格模式的箭头按设计是直线（可能穿过别的格子），所以那两类不算问题。
 */
export const layoutCheck = (items: PlacedItem[], mode: LayoutMode) => {
  const issues = checkLayout(items).filter(
    (i) =>
      mode !== "grid" ||
      (i.kind !== "arrow_through" && i.kind !== "label_overlap"),
  );
  return issues.length
    ? `排版检查发现 ${issues.length} 个问题：${issues
        .slice(0, 5)
        .map((i) => `${i.kind}(${i.ids.join(",")})`)
        .join("；")}`
    : "排版检查：没有重叠、没有越界、箭头都连上了";
};

const short = (s: string | undefined, n: number) =>
  s && s.length > n ? `${s.slice(0, n)}…` : s ?? "";

/** 给模型看的白板（只有语义 + 位置框，不带折行、折线这些细节） */
export const boardForModel = (board: BoardState) => ({
  boardId: board.id,
  version: board.version,
  mode: board.mode,
  items: board.items.map((i) => {
    const { x, y, w, h } = i;
    const sem = stripGeometry(i) as Partial<Stored>;
    delete sem.seq;
    return i.type === "arrow" ? sem : { ...sem, at: [x, y, w, h] };
  }),
});

/** 一行一个条目的摘要（对话框把它放进提示词，省掉一轮 board_read） */
export const boardSummary = (board: BoardState) =>
  board.items.length
    ? board.items
        .map((i) =>
          i.type === "arrow"
            ? `${i.id} arrow ${i.from}→${i.to}${
                i.label ? ` "${short(i.label, 40)}"` : ""
              }`
            : `${i.id} ${i.type}${i.near ? ` near=${i.near}` : ""} "${short(
                i.text ?? i.items?.join(" / ") ?? i.program ?? i.image?.name,
                80,
              ).replace(/\n/g, " ")}" @(${Math.round(i.x)},${Math.round(i.y)})`,
        )
        .join("\n")
    : "（空白板）";
