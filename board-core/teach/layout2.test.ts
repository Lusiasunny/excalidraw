import {
  defaultMode,
  dimsFor,
  keepSpotShift,
  layout2,
  linkPath,
  placePop,
  widthOf,
} from "./layout2";

import type { LItem } from "./layout2";

/** 原型里 M2 讲到第 3 步时的板：读题、三步、三张卡 */
const board = (): LItem[] => [
  { id: "r-h", kind: "read", step: 0, h: 30, gap: 0 },
  { id: "r-p", kind: "read", step: 0, h: 110, gap: 6 },
  { id: "r-f", kind: "read", step: 0, h: 260, gap: 16 },
  { id: "h1", kind: "head", step: 1, h: 34, gap: 0 },
  { id: "l1-0", kind: "eq", step: 1, h: 36, gap: 4, textW: 300 },
  { id: "n-tq", kind: "note", step: 1, h: 140, gap: 10, ntype: "tq" },
  { id: "h2", kind: "head", step: 2, h: 34, gap: 30 },
  { id: "l2-0", kind: "eq", step: 2, h: 36, gap: 4, textW: 280 },
  { id: "l2-1", kind: "eq", step: 2, h: 36, gap: 4, textW: 260 },
  { id: "n-key", kind: "note", step: 2, h: 110, gap: 10, ntype: "key" },
  { id: "n-you", kind: "note", step: 2, h: 140, gap: 10, ntype: "you" },
  { id: "h3", kind: "head", step: 3, h: 34, gap: 30 },
  { id: "l3-0", kind: "eq", step: 3, h: 36, gap: 4, textW: 250 },
];

describe("v2 排版内核", () => {
  it("屏幕尺寸：手机一栏，电脑按原型的数", () => {
    const p = dimsFor(390, 844);
    expect(p.phone).toBe(true);
    expect(p.colW).toBe(358);
    expect(defaultMode(p)).toBe("phone");
    const d = dimsFor(1440, 900);
    expect(d.phone).toBe(false);
    expect(d.zoom).toBe(1);
    expect(d.BOTTOM).toBe(708);
    expect(defaultMode(d)).toBe("margin");
    // 窄的电脑：缩小一点，放不下右边就默认插在步骤里
    const n = dimsFor(800, 700);
    expect(n.zoom).toBeLessThan(1);
    expect(defaultMode(n)).toBe("inline");
  });

  it("每一块的宽：卡片缩进，读题一栏单独", () => {
    const d = dimsFor(1440, 900);
    expect(widthOf(d, "margin", { kind: "eq", step: 1 })).toBe(360);
    expect(widthOf(d, "margin", { kind: "note", step: 1 })).toBe(330);
    expect(widthOf(d, "inline", { kind: "note", step: 1 })).toBe(362);
    expect(widthOf(d, "inline", { kind: "note", step: 0 })).toBe(380);
    const p = dimsFor(390, 844);
    expect(widthOf(p, "phone", { kind: "note", step: 2 })).toBe(324);
    expect(widthOf(p, "phone", { kind: "read", step: 0 })).toBe(358);
  });

  it("手机：读题在上，步骤往下排，卡片缩进插在它那一步后面", () => {
    const d = dimsFor(390, 844);
    const r = layout2(board(), d, "phone");
    expect(r.pos["r-h"]).toMatchObject({ x: 16, y: 108 });
    expect(r.pos["r-p"].y).toBe(108 + 30 + 6);
    // 读题下面空 34 再开始第 1 步
    expect(r.pos.h1.y).toBe(108 + 30 + 6 + 110 + 16 + 260 + 34);
    expect(r.pos["n-tq"].x).toBe(16 + 34);
    expect(r.pos["n-tq"].y).toBe(r.pos["l1-0"].y + 36 + 10);
    expect(r.pos.h2.y).toBe(r.pos["n-tq"].y + 140 + 30);
    expect(r.dividers).toEqual([]);
    expect(r.bottom).toBe(r.pos["l3-0"].y + 36);
  });

  it("收起一类卡片：不占位置，下面的往上收", () => {
    const d = dimsFor(390, 844);
    const items = board();
    const before = layout2(items, d, "phone");
    items.forEach((it) => {
      if (it.ntype === "tq") {
        it.hidden = true;
      }
    });
    const after = layout2(items, d, "phone");
    expect(after.pos["n-tq"]).toBeUndefined();
    expect(after.pos.h2.y).toBe(before.pos.h2.y - 140 - 10);
    // 屏幕中间那一行留在原地：镜头跟着往上挪同样的距离
    const shift = keepSpotShift(before.pos, after.pos, items, {
      top: before.pos.h2.y - 200,
      bottom: before.pos.h2.y + 200,
    });
    expect(shift).toBe(-150);
  });

  it("电脑插在步骤里：读题在左栏，一栏排满换下一栏，小标题带着下一块走", () => {
    const d = dimsFor(1440, 900);
    const r = layout2(board(), d, "inline");
    expect(r.pos["r-h"]).toMatchObject({ x: 44, y: 86, w: 380 });
    expect(r.pos.h1).toMatchObject({ x: 500, y: 92, col: 1 });
    expect(r.pos["n-tq"].x).toBe(538);
    // 第 1 栏排到 n-key 为止（708 以下放不下 140 高的你问卡），你问卡换到第 2 栏顶上
    expect(r.pos["n-key"]).toMatchObject({ col: 1, y: 470 });
    expect(r.pos["n-you"]).toMatchObject({ x: 970 + 38, y: 92, col: 2 });
    expect(r.pos.h3).toMatchObject({ x: 970, y: 92 + 140 + 30, col: 2 });
    expect(r.cols).toBe(2);
    expect(r.dividers.map((x) => x.x)).toEqual([464, 934]);
    // 小标题不孤零零留在栏底：只差一点放不下下一行时，小标题也换栏
    const tight = board().slice(0, 10);
    tight.push(
      { id: "h3", kind: "head", step: 3, h: 34, gap: 30 },
      { id: "l3-0", kind: "eq", step: 3, h: 36, gap: 4 },
    );
    tight[9] = { ...tight[9], h: 60 };
    const t = layout2(tight, d, "inline");
    // n-key 底 530；h3 本身放得下（530+30+34=594），带上下一行 634 也放得下
    expect(t.pos.h3.col).toBe(1);
    tight[9] = { ...tight[9], h: 150 };
    const t2 = layout2(tight, d, "inline");
    // n-key 底 620：h3 到 684 放得下，带上下一行 724 放不下 → 一起换栏
    expect(t2.pos.h3).toMatchObject({ col: 2, y: 92 });
    expect(t2.pos["l3-0"]).toMatchObject({ col: 2, y: 130 });
  });

  it("电脑放在右边：卡片和它说的那一行齐平，挤不下往下排并连线", () => {
    const d = dimsFor(1440, 900);
    const r = layout2(board(), d, "margin");
    expect(r.pos.h1).toMatchObject({ x: 500, y: 92, w: 360 });
    // 主线里没有卡片：第 2 步紧跟在第 1 步后面
    expect(r.pos.h2.y).toBe(r.pos["l1-0"].y + 36 + 30);
    expect(r.pos["n-tq"]).toMatchObject({
      x: 500 + 360 + 40,
      y: r.pos["l1-0"].y - 4,
      anchor: "l1-0",
    });
    // 上一张卡的底 + 14 比这一行低：往下挤
    expect(r.pos["n-key"].y).toBe(
      Math.max(r.pos["l2-1"].y - 4, r.pos["n-tq"].y + 140 + 14),
    );
    // 第二张卡挤到下面去了，离它那一行远：有连线
    expect(r.pos["n-you"].y).toBe(r.pos["n-key"].y + 110 + 14);
    expect(r.links.map((l) => l.id)).toEqual(["n-you"]);
    const l = r.links[0];
    expect(l.from).toEqual([500 + 38 + 260 + 10, r.pos["l2-1"].y + 18]);
    expect(l.to).toEqual([897, r.pos["n-you"].y + 16]);
    expect(linkPath(l)).toMatch(/^M808\.0 \d+\.0 C868\.0/);
  });

  it("点开的卡：手机放在小标签下面，电脑让开别的卡", () => {
    const p = dimsFor(390, 844);
    const pp = placePop(p, "phone", { x: 200, y: 500, w: 70, h: 26 }, 150);
    expect(pp).toMatchObject({ x: 16, y: 538, w: 358 });
    expect(pp.caret).toBe(200 + 35 - 16 - 7);

    const d = dimsFor(1440, 900);
    const pill = { x: 700, y: 300, w: 80, h: 26 };
    const free = placePop(d, "margin", pill, 160, { col: 1 });
    expect(free.x).toBe(900 - 18);
    expect(free.y).toBe(313 - 24);
    expect(free.noCaret).toBe(false);
    // 右边那一列这里已经有一张卡：挪到它下面
    const busy = placePop(d, "margin", pill, 160, {
      col: 1,
      notes: [{ x: 900, y: 250, w: 330, h: 120 }],
    });
    expect(busy.y).toBe(250 + 120 + 12);
    expect(busy.noCaret).toBe(true);
  });
});
