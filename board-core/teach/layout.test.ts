import { describe, expect, it } from "vitest";

import { REFERENCE } from "../figure/__fixtures__/reference";
import { buildFigure } from "../figure/index";
import { MARK_ACTS } from "../lesson/script";

import { COLUMNS, Flow, boardWidth, overlaps } from "./layout";
import { markPrims, placeFigure, primsBox } from "./place";

import type { Rect } from "./layout";

/** 固定种子的随机数，失败了能复现 */
const rng = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) % 2 ** 31;
  return seed / 2 ** 31;
};

const noOverlap = (rects: Rect[]) => {
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      expect(
        overlaps(rects[i], rects[j]),
        `${JSON.stringify(rects[i])} × ${JSON.stringify(rects[j])}`,
      ).toBe(false);
    }
  }
};

describe("排版：块和块任何时候都不重叠（C5）", () => {
  for (const mode of ["desk", "phone"] as const) {
    it(`${mode}：随机的讲题过程（题目、图、标题、板书、问答、折叠）`, () => {
      for (let seed = 1; seed <= 40; seed++) {
        const r = rng(seed);
        const f = new Flow(mode);
        const placed: Rect[] = [];
        placed.push(f.left(400, 60 + r() * 120));
        placed.push(f.left(300 + r() * 300, 150 + r() * 200));
        let open: { idx: number; rect: Rect }[] = [];
        for (let k = 0; k < 40; k++) {
          const x = r();
          if (x < 0.15) {
            placed.push(f.step(300, 30, f.sz.stepGap));
          } else if (x < 0.75) {
            if (open.length) {
              // 继续讲：手机上把打开的卡折起来
              const folded = f.collapse(
                open.map((o) => o.rect),
                30,
              );
              open.forEach((o, i) => (placed[o.idx] = folded[i]));
              open = [];
            }
            placed.push(f.step(100 + r() * 600, 24 + r() * 40));
          } else {
            const last = placed[placed.length - 1];
            const rect = f.qa(80 + r() * 200, last.y);
            placed.push(rect);
            open.push({ idx: placed.length - 1, rect });
          }
        }
        noOverlap(placed);
        const width = boardWidth(mode);
        for (const p of placed) {
          expect(p.x).toBeGreaterThanOrEqual(0);
          expect(p.x + p.w).toBeLessThanOrEqual(width + 0.01);
        }
      }
    });
  }

  it("桌面：问答卡和提问时的那一行对齐，不挤动板书", () => {
    const f = new Flow("desk");
    f.left(400, 100);
    const a = f.step(300, 30);
    const b = f.step(300, 30);
    const card = f.qa(120, b.y);
    expect(card.y).toBe(b.y);
    expect(card.x).toBe(COLUMNS.desk.qa.x);
    const c = f.step(300, 30);
    expect(c.y).toBe(b.y + 30 + f.sz.gap);
    expect(a.y).toBeLessThan(b.y);
    // 下一张卡对齐的行在上一张卡里面：排到上一张卡下面
    const card2 = f.qa(50, c.y);
    expect(card2.y).toBeGreaterThanOrEqual(card.y + card.h);
  });

  it("手机：问答插在当前写到的地方，继续时折成一行，后面接着写", () => {
    const f = new Flow("phone");
    f.left(360, 80);
    f.left(360, 200);
    const line = f.step(200, 26);
    const card = f.qa(150, line.y);
    expect(card.y).toBeGreaterThan(line.y + line.h);
    const [chip] = f.collapse([card], 30);
    expect(chip.y).toBe(card.y);
    expect(chip.h).toBe(30);
    const next = f.step(200, 26);
    expect(next.y).toBe(chip.y + 30 + f.sz.gap);
    // 连着问了两次：两张卡一起折
    const c1 = f.qa(100, next.y);
    const c2 = f.qa(120, next.y);
    const folded = f.collapse([c1, c2], 30);
    expect(folded[1].y).toBe(folded[0].y + 30 + 2 * f.sz.gap);
    expect(f.step(200, 26).y).toBe(folded[1].y + 30 + f.sz.gap);
  });

  it("重听这一步：回到这一步开始时的游标", () => {
    const f = new Flow("desk");
    f.step(300, 30);
    const snap = f.snapshot();
    const a = f.step(300, 30);
    f.step(300, 30);
    f.restore(snap);
    expect(f.step(300, 30).y).toBe(a.y);
  });
});

describe("图放到板上", () => {
  for (const [id, ref] of Object.entries(REFERENCE)) {
    it(`${id}：缩放后不超出左列，锚点跟着走`, () => {
      const fig = buildFigure(ref.program, { labels: ref.labels });
      for (const mode of ["desk", "phone"] as const) {
        const col = COLUMNS[mode].left;
        const p = placeFigure(fig, [col.x, 100], col.w);
        expect(p.w).toBeLessThanOrEqual(col.w + 0.01);
        const box = primsBox(p.prims);
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(col.x - 2);
        expect(box!.x + box!.w).toBeLessThanOrEqual(col.x + col.w + 2);
        expect(box!.y).toBeGreaterThanOrEqual(100 - 2);
        expect(box!.y + box!.h).toBeLessThanOrEqual(100 + p.h + 2);
        expect(Object.keys(p.anchors)).toEqual(Object.keys(fig.anchors));
      }
    });
  }

  it("每种标注在每种锚点上都画得出来，且就在锚点附近", () => {
    const fig = buildFigure(REFERENCE.M2.program, {
      labels: REFERENCE.M2.labels,
    });
    const p = placeFigure(fig, [0, 0], 460);
    for (const [name, a] of Object.entries(p.anchors)) {
      for (const act of MARK_ACTS) {
        const prims = markPrims(
          { act, on: name, text: "90°", from: "model" },
          a,
        );
        expect(prims.length, `${act} ${name}`).toBeGreaterThan(0);
        const box = primsBox(prims)!;
        // 标注不跑到图外面太远
        expect(box.x).toBeGreaterThan(-80);
        expect(box.y).toBeGreaterThan(-80);
        expect(box.x + box.w).toBeLessThan(p.w + 80);
        expect(box.y + box.h).toBeLessThan(p.h + 80);
      }
    }
  });

  it("回答提问时的标注用传进来的颜色", () => {
    const prims = markPrims(
      { act: "圈", on: "D", from: "model" },
      { kind: "point", at: [10, 10] },
      "#862e9c",
    );
    expect(prims[0].kind === "path" && prims[0].pen.color).toBe("#862e9c");
  });
});

describe("v2 标注：描、长、直角", () => {
  const seg = {
    kind: "segment" as const,
    a: [0, 0] as [number, number],
    b: [0, 100] as [number, number],
  };
  it("描：沿线段画红色粗线", () => {
    const p = markPrims({ act: "描", on: "CD", from: "model" }, seg);
    expect(p).toHaveLength(1);
    expect(p[0].kind === "path" && p[0].pen.color).toBe("#E2607A");
    expect(p[0].kind === "path" && p[0].pen.width).toBe(3);
  });
  it("长：数写在线段远离图中心的一侧，板书色", () => {
    const p = markPrims(
      { act: "长", on: "AC", text: "6", from: "model" },
      seg,
      undefined,
      [50, 50],
    );
    expect(p[0].kind).toBe("text");
    if (p[0].kind === "text") {
      expect(p[0].text).toBe("6");
      expect(p[0].at[0]).toBeLessThan(0);
      expect(p[0].color).toBe("#13173A");
    }
  });
  it("长：没写数退回圈", () => {
    const p = markPrims({ act: "长", on: "AC", from: "model" }, seg);
    expect(p[0].kind).toBe("path");
  });
});
