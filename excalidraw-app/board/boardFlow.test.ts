import { layoutBoard } from "../../board-core/layout";

import {
  DOCK_GAP_X,
  changedIds,
  classifyFree,
  dockToVSCode,
  flowAroundObstacles,
  intersects,
  itemBox,
} from "./boardFlow";

import type { Box, FreeElement } from "./boardFlow";

import type { ItemInput, PlacedItem } from "../../board-core/types";

/** 用服务器同一套排版排出来（12-18 那句「agent 的三个部件」的样子） */
const agentBoard = (extra: ItemInput[] = []) =>
  layoutBoard([
    { id: "h", type: "heading", text: "Agent 的三个部件" },
    { id: "p", type: "text", text: "感知、决策、行动三个模块依次处理信息。" },
    { id: "a", type: "box", text: "感知" },
    { id: "b", type: "box", text: "决策" },
    { id: "c", type: "box", text: "行动" },
    { id: "ab", type: "arrow", from: "a", to: "b" },
    { id: "bc", type: "arrow", from: "b", to: "c" },
    ...extra,
  ]);

const byId = (items: PlacedItem[], id: string) =>
  items.find((it) => it.id === id)!;

const hitsAny = (items: PlacedItem[], obstacles: Box[]) =>
  items.filter(
    (it) =>
      it.type !== "arrow" && obstacles.some((o) => intersects(itemBox(it), o)),
  );

describe("flowAroundObstacles（agent 的条目绕开手放的东西）", () => {
  it("没有挡路的：原样返回，从 (0,0) 起", () => {
    const items = agentBoard();
    expect(flowAroundObstacles(items, [])).toBe(items);
    expect(flowAroundObstacles(items, [[3000, 3000, 3100, 3100]])).toBe(items);
    expect(byId(items, "h")).toMatchObject({ x: 0, y: 0 });
  });

  it("工具栏插的 VS Code 压在方框那一行：标题、段落不动，方框那行和后面的挪到 VS Code 下方", () => {
    const items = agentBoard();
    const row = byId(items, "a");
    // 段落底边离方框那行 28，VS Code 顶边压进方框那行 5
    const vscode: Box = [240, row.y + 5, 1169, row.y + 600];
    const out = flowAroundObstacles(items, [vscode]);
    expect(byId(out, "h")).toEqual(byId(items, "h"));
    expect(byId(out, "p")).toEqual(byId(items, "p"));
    expect(byId(out, "a").y).toBeGreaterThanOrEqual(vscode[3] + 24);
    // 同一行一起挪，箭头跟着挪
    expect(byId(out, "b").y).toBe(byId(out, "a").y);
    expect(byId(out, "ab").points?.[0][1]).toBe(
      byId(items, "ab").points![0][1] + (byId(out, "a").y - row.y),
    );
    expect(hitsAny(out, [vscode])).toEqual([]);
  });

  it("手画的线和菱形压在最上面（12-18 截图）：整块排到它们下方，前后顺序、行间距不变", () => {
    const items = agentBoard();
    // 竖线穿过标题、段落、方框（截图里穿过「区」字）
    const line: Box = [200, -20, 204, 460];
    const diamond: Box = [820, -60, 1080, 210];
    const out = flowAroundObstacles(items, [line, diamond]);
    expect(hitsAny(out, [line, diamond])).toEqual([]);
    const dy = byId(out, "h").y - byId(items, "h").y;
    expect(dy).toBeGreaterThan(0);
    for (const id of ["p", "a", "b", "c"]) {
      expect(byId(out, id).y - byId(items, id).y).toBe(dy);
    }
  });

  it("挡路的东西在两行之间：只有后面的行挪，跨过去的箭头两头各跟各的", () => {
    const items = [
      { id: "a", type: "box", seq: 0, x: 0, y: 0, w: 140, h: 64 },
      { id: "b", type: "box", seq: 1, x: 0, y: 200, w: 140, h: 64 },
      {
        id: "ab",
        type: "arrow",
        from: "a",
        to: "b",
        seq: 2,
        x: 70,
        y: 64,
        w: 0,
        h: 136,
        points: [
          [70, 64],
          [70, 200],
        ],
      },
    ] as PlacedItem[];
    // 手画的东西横在 b 的上半截
    const doodle: Box = [-50, 150, 2000, 210];
    const out = flowAroundObstacles(items, [doodle]);
    expect(byId(out, "a")).toEqual(items[0]);
    expect(byId(out, "b").y).toBe(210 + 40);
    expect(byId(out, "ab").points).toEqual([
      [70, 64],
      [70, 250],
    ]);
  });
});

describe("classifyFree（哪些手放的东西挡路）", () => {
  const agent: Box[] = [[0, 0, 700, 230]];
  const el = (id: string, box: Box, updated: number, vscode = false) =>
    ({ id, box, updated, vscode } as FreeElement);

  it("这块板第一次按新规则排：全都挡路（修好 12-18 以前已经压在一起的）", () => {
    const r = classifyFree([el("s", [10, 10, 50, 50], 5)], agent, null);
    expect(r.obstacles).toHaveLength(1);
    expect(r.notes).toEqual([]);
  });

  it("上次排版以后画在 agent 内容上的：批注，不挡路，以后也一直不挡", () => {
    const memo = { at: 100, notes: [] };
    const r = classifyFree([el("u", [10, 200, 600, 204], 150)], agent, memo);
    expect(r.notes).toEqual(["u"]);
    expect(r.obstacles).toEqual([]);
    const again = classifyFree([el("u", [10, 200, 600, 204], 150)], agent, {
      at: 200,
      notes: r.notes,
    });
    expect(again.notes).toEqual(["u"]);
  });

  it("上次排版以前就有的、画在空白处的：挡路", () => {
    const memo = { at: 100, notes: [] };
    const r = classifyFree(
      [el("old", [10, 10, 50, 50], 50), el("far", [2000, 0, 2100, 50], 150)],
      agent,
      memo,
    );
    expect(r.obstacles).toHaveLength(2);
  });

  it("VS Code 永远挡路（拖到内容上，内容就让开）", () => {
    const memo = { at: 100, notes: [] };
    const r = classifyFree(
      [el("v", [100, 100, 1000, 700], 150, true)],
      agent,
      memo,
    );
    expect(r.obstacles).toHaveLength(1);
  });
});

describe("changedIds（新加 / 改了的条目，视口移到它们上面）", () => {
  it("新加的条目；没改的不算，排版挪了位置也不算", () => {
    const before = agentBoard();
    const after = agentBoard([{ id: "n", type: "note", text: "新便签" }]);
    expect([...changedIds(before, after)]).toEqual(["n"]);
  });

  it("改了字的算", () => {
    const before = agentBoard();
    const after = before.map((it) =>
      it.id === "p" ? { ...it, text: "改过的段落" } : it,
    );
    expect([...changedIds(before, after)]).toEqual(["p"]);
  });

  it("第一次（没有上一版）：全部都算", () => {
    expect(changedIds(null, agentBoard()).size).toBe(7);
  });
});

describe("dockToVSCode（第 9 条：运行结果挂在 VS Code 旁边）", () => {
  const runBoard = () =>
    agentBoard([
      {
        id: "vscode-run",
        type: "code",
        text: "$ python3 fib.py\n0 1 1 2 3 5 8 13 21 34\n— 退出码 0",
        dock: "vscode",
      },
      {
        id: "vscode-img-1",
        type: "image",
        dock: "vscode",
        image: {
          sha: "a".repeat(64),
          mime: "image/png",
          w: 640,
          h: 480,
          name: "plot.png",
        },
      },
      { id: "n", type: "note", text: "斐波那契前 10 项", near: "vscode-run" },
    ]);
  /** VS Code 在 agent 内容下面（新插入的 VS Code 接在所有内容后面） */
  const vscode: Box = [0, 600, 1000, 1240];

  it("没有挂件：原样返回、不画箭头", () => {
    const items = agentBoard();
    const r = dockToVSCode(items, vscode, []);
    expect(r.rest).toBe(items);
    expect(r.docked).toEqual([]);
    expect(r.link).toBeNull();
  });

  it("卡片、便签、图片排成一列放在 VS Code 右边，顶端对齐；箭头从 VS Code 右边连到卡片左边", () => {
    const r = dockToVSCode(runBoard(), vscode, []);
    const card = byId(r.docked, "vscode-run");
    const img = byId(r.docked, "vscode-img-1");
    const note = byId(r.docked, "n");
    // 卡片和它的便签一组，左上角对齐到 VS Code 右边
    const group = [itemBox(card), itemBox(note)];
    expect(Math.min(...group.map((b) => b[0]))).toBe(vscode[2] + DOCK_GAP_X);
    expect(Math.min(...group.map((b) => b[1]))).toBe(vscode[1]);
    // 图片在下面
    expect(img.y).toBeGreaterThan(Math.max(...group.map((b) => b[3])));
    expect(img.x).toBe(vscode[2] + DOCK_GAP_X);
    // 箭头
    const [from, to] = r.link!;
    expect(from[0]).toBeCloseTo(vscode[2] + 4);
    expect(to[0]).toBeCloseTo(card.x - 4);
    expect(to[1]).toBeGreaterThan(card.y);
    expect(to[1]).toBeLessThan(card.y + card.h);
    // 其余条目原样
    expect(r.rest.map((i) => i.id)).toEqual([
      "h",
      "p",
      "a",
      "b",
      "c",
      "ab",
      "bc",
    ]);
  });

  it("右边有手画的东西：这一列挪到它下面，谁都不压谁", () => {
    const drawn: Box = [1050, 560, 1500, 900];
    const r = dockToVSCode(runBoard(), vscode, [drawn]);
    expect(hitsAny(r.docked, [drawn])).toEqual([]);
    for (const b of r.boxes) {
      expect(intersects(b, vscode)).toBe(false);
    }
  });

  it("其余条目绕开 VS Code 和挂件那一列后，没有任何重叠", () => {
    const items = runBoard();
    const r = dockToVSCode(items, vscode, []);
    const rest = flowAroundObstacles(r.rest, [vscode, ...r.boxes]);
    const all = [...rest, ...r.docked].filter((i) => i.type !== "arrow");
    expect(hitsAny(rest, [vscode, ...r.boxes])).toEqual([]);
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        expect(intersects(itemBox(all[i]), itemBox(all[j]))).toBe(false);
      }
    }
  });
});
