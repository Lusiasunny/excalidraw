/**
 * 白板上 agent 的条目和「手放的东西」（手画的线框、VS Code）怎么一起排（只改这个浏览器里的显示）。
 *
 * 服务器从 (0,0) 起排 agent 的条目，但它不知道每个浏览器里人手画了什么、VS Code 放在哪（只存在本机）。
 * 12-18 用户在正式站上：板上先有手画的线、菱形和 VS Code，对话框画的东西直接压在上面、被 VS Code 盖住。
 *
 * 规则：
 * - 手放的东西不自动挪。
 * - agent 的条目按服务器排的顺序从上往下一行一行放；哪一行会压到手放的东西，这一行和它后面的
 *   都往下挪到那个东西下方，上面的行不动。只往下挪，前后顺序、行间距不变。
 *   所以新插入的 VS Code（放在所有内容后面）之后 agent 再写的，会排到 VS Code 下面。
 * - 例外：画在 agent 已有内容上的批注（下划线、圈）不算挡路，否则 agent 每改一次板，
 *   内容都从批注旁边跳开。判断：上次排版之后才画（或改）的、压在当时显示的 agent 内容上的。
 *   VS Code 永远算挡路（拖到内容上，内容就让开）。
 * - 第 9 条：挂在 VS Code 旁边的条目（dock，运行结果卡片和程序画的图，和解释它们的便签）先放：
 *   板上有 VS Code 时排成一列放在它右边，顶端对齐，压到手放的东西就往下挪；结果卡片排第一个，
 *   从 VS Code 画一根箭头连过去（dockToVSCode）。这一列也算挡路，其余条目照上面的规则绕开它。
 *   板上没有 VS Code 就照服务器排的位置放（排在所有内容最后）。
 */
import type { PlacedItem } from "../../board-core/types";

/** 场景坐标里的一块范围 [x1, y1, x2, y2] */
export type Box = [number, number, number, number];

/** 和挡路的东西之间至少留这么宽（场景坐标） */
export const CLEARANCE = 24;
/** 挪到挡路的东西下方时，中间空这么多 */
export const GAP_BELOW = 40;

export const intersects = (a: Box, b: Box, margin = 0) =>
  a[0] < b[2] + margin &&
  b[0] < a[2] + margin &&
  a[1] < b[3] + margin &&
  b[1] < a[3] + margin;

export const unionBox = (boxes: Box[]): Box => [
  Math.min(...boxes.map((b) => b[0])),
  Math.min(...boxes.map((b) => b[1])),
  Math.max(...boxes.map((b) => b[2])),
  Math.max(...boxes.map((b) => b[3])),
];

/** 条目占的范围（箭头按折线算） */
export const itemBox = (it: PlacedItem): Box => {
  if (it.points?.length) {
    const xs = it.points.map((p) => p[0]);
    const ys = it.points.map((p) => p[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  return [it.x, it.y, it.x + it.w, it.y + it.h];
};

/** 条目整个平移（x、y、箭头折线、标签位置一起） */
export const moveItem = (it: PlacedItem, dx: number, dy: number): PlacedItem =>
  dx || dy
    ? {
        ...it,
        x: it.x + dx,
        y: it.y + dy,
        ...(it.points
          ? {
              points: it.points.map(
                ([x, y]) => [x + dx, y + dy] as [number, number],
              ),
            }
          : {}),
        ...(it.labelAt
          ? {
              labelAt: [it.labelAt[0] + dx, it.labelAt[1] + dy] as [
                number,
                number,
              ],
            }
          : {}),
      }
    : it;

/** 节点（箭头以外的条目）分成行：上下范围有重叠的算同一行。按从上到下排好 */
const rowsOf = (nodes: PlacedItem[]) => {
  const sorted = [...nodes].sort((a, b) => a.y - b.y);
  const rows: { box: Box; ids: string[] }[] = [];
  for (const it of sorted) {
    const box = itemBox(it);
    const last = rows[rows.length - 1];
    if (last && box[1] < last.box[3]) {
      last.box = unionBox([last.box, box]);
      last.ids.push(it.id);
    } else {
      rows.push({ box, ids: [it.id] });
    }
  }
  return rows;
};

/**
 * agent 的条目绕开挡路的东西：从上往下，哪一行压到了，这一行和后面的都往下挪到它下方。
 * 没有压到的原样返回（同一个数组）。
 */
export const flowAroundObstacles = (
  items: PlacedItem[],
  obstacles: Box[],
): PlacedItem[] => {
  if (!items.length || !obstacles.length) {
    return items;
  }
  const dyOf = new Map<string, number>();
  let shift = 0;
  for (const row of rowsOf(items.filter((it) => it.type !== "arrow"))) {
    // 每次至少挪过一个挡路的东西，次数有上限
    for (let i = 0; i <= obstacles.length; i++) {
      const placed: Box = [
        row.box[0],
        row.box[1] + shift,
        row.box[2],
        row.box[3] + shift,
      ];
      const hits = obstacles.filter((o) => intersects(placed, o, CLEARANCE));
      if (!hits.length) {
        break;
      }
      shift = Math.max(...hits.map((h) => h[3])) + GAP_BELOW - row.box[1];
    }
    for (const id of row.ids) {
      dyOf.set(id, shift);
    }
  }
  if (!shift) {
    return items;
  }
  return items.map((it) => {
    if (it.type !== "arrow") {
      return moveItem(it, 0, dyOf.get(it.id) ?? 0);
    }
    const dyFrom = dyOf.get(it.from ?? "") ?? 0;
    const dyTo = dyOf.get(it.to ?? "") ?? 0;
    const pts = it.points ?? [];
    if (dyFrom === dyTo || pts.length < 2) {
      return moveItem(it, 0, dyFrom);
    }
    // 两头挪得不一样（中间隔着挡路的东西）：起点跟起点的条目，终点跟终点的条目，中间拉直
    const a: [number, number] = [pts[0][0], pts[0][1] + dyFrom];
    const z = pts[pts.length - 1];
    const b: [number, number] = [z[0], z[1] + dyTo];
    return {
      ...it,
      points: [a, b],
      x: Math.min(a[0], b[0]),
      y: Math.min(a[1], b[1]),
      w: Math.abs(b[0] - a[0]),
      h: Math.abs(b[1] - a[1]),
      ...(it.labelAt
        ? {
            labelAt: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as [number, number],
          }
        : {}),
    };
  });
};

/** 手放的一个东西 */
export interface FreeElement {
  id: string;
  box: Box;
  /** 最后一次改动的时间（毫秒） */
  updated: number;
  vscode: boolean;
}

/** 每块白板记在本机：上次排版的时间、哪些手画的是批注 */
export interface FlowMemo {
  at: number;
  notes: string[];
}

/**
 * 分出哪些手放的东西挡路。agentShown：现在画布上 agent 内容占的范围（排版前的样子）。
 * memo 为空（这块板第一次按这套规则排）时，全都挡路。
 */
export const classifyFree = (
  free: FreeElement[],
  agentShown: Box[],
  memo: FlowMemo | null,
): { obstacles: Box[]; notes: string[] } => {
  const known = new Set(memo?.notes);
  const notes: string[] = [];
  const obstacles: Box[] = [];
  for (const el of free) {
    const isNote =
      !el.vscode &&
      (known.has(el.id) ||
        (!!memo &&
          el.updated > memo.at &&
          agentShown.some((b) => intersects(el.box, b))));
    if (isNote) {
      notes.push(el.id);
    } else {
      obstacles.push(el.box);
    }
  }
  return { obstacles, notes };
};

/** 两版白板之间新加或改了的条目（id）；箭头的位置跟着排版变，不算 */
export const changedIds = (
  before: PlacedItem[] | null,
  after: PlacedItem[],
): Set<string> => {
  const sig = (it: PlacedItem) =>
    JSON.stringify([
      it.type,
      it.text,
      it.items,
      it.label,
      it.from,
      it.to,
      it.shape,
      it.level,
      it.near,
      it.style,
      it.program,
      it.image?.sha,
    ]);
  const old = new Map((before ?? []).map((it) => [it.id, sig(it)]));
  return new Set(
    after.filter((it) => old.get(it.id) !== sig(it)).map((it) => it.id),
  );
};

/** VS Code 和挂在它旁边的那一列之间空多宽；列里上下之间空多少 */
export const DOCK_GAP_X = 80;
export const DOCK_GAP_Y = 24;

export interface DockResult {
  /** 挪好的：挂在 VS Code 旁边的条目、解释它们的便签、连着它们的箭头 */
  docked: PlacedItem[];
  /** 其余条目（原样，之后照常绕开挡路的东西） */
  rest: PlacedItem[];
  /** 挪好的每一组占的范围（算挡路） */
  boxes: Box[];
  /** 从 VS Code 指向结果卡片的箭头：起点、终点 */
  link: [[number, number], [number, number]] | null;
}

/**
 * 把挂在 VS Code 旁边的条目排成一列放到 vscode 右边。
 * obstacles：别的手放的东西（不含这个 VS Code），这一列压到了就往下挪。
 */
export const dockToVSCode = (
  items: PlacedItem[],
  vscode: Box,
  obstacles: Box[],
): DockResult => {
  const dockIds = new Set(
    items.filter((it) => it.dock && it.type !== "arrow").map((it) => it.id),
  );
  if (!dockIds.size) {
    return { docked: [], rest: items, boxes: [], link: null };
  }
  // 每个挂件一组：它自己 + near 指向它的便签
  const groups = items
    .filter((it) => dockIds.has(it.id))
    .sort(
      (a, b) =>
        Number(b.type === "code") - Number(a.type === "code") || a.seq - b.seq,
    )
    .map((head) => ({
      head,
      members: [
        head,
        ...items.filter(
          (it) => it.type === "note" && it.near === head.id && !it.dock,
        ),
      ],
    }));
  const delta = new Map<string, [number, number]>();
  const boxes: Box[] = [];
  const x0 = vscode[2] + DOCK_GAP_X;
  let y = vscode[1];
  for (const g of groups) {
    const box = unionBox(g.members.map(itemBox));
    const w = box[2] - box[0];
    const h = box[3] - box[1];
    // 压到手放的东西就挪到它下方，次数有上限
    for (let i = 0; i <= obstacles.length; i++) {
      const placed: Box = [x0, y, x0 + w, y + h];
      const hits = obstacles.filter((o) => intersects(placed, o, CLEARANCE));
      if (!hits.length) {
        break;
      }
      y = Math.max(...hits.map((o) => o[3])) + GAP_BELOW;
    }
    for (const m of g.members) {
      delta.set(m.id, [x0 - box[0], y - box[1]]);
    }
    boxes.push([x0, y, x0 + w, y + h]);
    y += h + DOCK_GAP_Y;
  }
  const docked: PlacedItem[] = [];
  const rest: PlacedItem[] = [];
  for (const it of items) {
    const d = delta.get(it.id);
    if (d) {
      docked.push(moveItem(it, d[0], d[1]));
      continue;
    }
    if (it.type === "arrow") {
      const df = delta.get(it.from ?? "");
      const dt = delta.get(it.to ?? "");
      const pts = it.points ?? [];
      if ((df || dt) && pts.length >= 2) {
        // 连着挂件的箭头：挂件那头跟着挪，另一头不动，中间拉直
        const a = pts[0];
        const z = pts[pts.length - 1];
        const from: [number, number] = df
          ? [a[0] + df[0], a[1] + df[1]]
          : [a[0], a[1]];
        const to: [number, number] = dt
          ? [z[0] + dt[0], z[1] + dt[1]]
          : [z[0], z[1]];
        docked.push({
          ...it,
          points: [from, to],
          x: Math.min(from[0], to[0]),
          y: Math.min(from[1], to[1]),
          w: Math.abs(to[0] - from[0]),
          h: Math.abs(to[1] - from[1]),
          ...(it.labelAt
            ? {
                labelAt: [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2] as [
                  number,
                  number,
                ],
              }
            : {}),
        });
        continue;
      }
    }
    rest.push(it);
  }
  // 箭头从 VS Code 右边指向第一组的挂件（结果卡片）的左边，高度取两者都有的那一段的中间
  const first = groups[0].head;
  const d0 = delta.get(first.id)!;
  const card = itemBox(moveItem(first, d0[0], d0[1]));
  const top = Math.max(vscode[1], card[1]);
  const bottom = Math.min(vscode[3], card[3]);
  const ly = top < bottom ? (top + bottom) / 2 : (card[1] + card[3]) / 2;
  const fromY = Math.min(Math.max(ly, vscode[1] + 20), vscode[3] - 20);
  return {
    docked,
    rest,
    boxes,
    link: [
      [vscode[2] + 4, fromY],
      [card[0] - 4, ly],
    ],
  };
};
