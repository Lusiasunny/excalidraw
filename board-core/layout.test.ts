import { checkLayout } from "./check.js";
import { TEST_BOARDS } from "./fixtures.js";
import { CANVAS_WIDTH, layoutBoard } from "./layout.js";
import { textWidth, wrapText } from "./measure.js";
import { pathFraction, toSkeletons } from "./skeleton.js";

import type { LayoutMode } from "./types.js";

describe("measure", () => {
  it("wraps latin on spaces and CJK per character, never wider than max", () => {
    const text =
      "hello world 你好世界这是一段很长的中文 https://example.com/very/long/url/without/spaces";
    for (const max of [80, 160, 300]) {
      const lines = wrapText(text, max, 20, "excalifont");
      for (const l of lines) {
        expect(textWidth(l, 20, "excalifont")).toBeLessThanOrEqual(max + 0.01);
      }
      expect(lines.join("").replace(/\s/g, "")).toBe(text.replace(/\s/g, ""));
    }
  });

  it("keeps explicit line breaks", () => {
    expect(wrapText("a\nb", 500, 20, "excalifont")).toEqual(["a", "b"]);
  });

  it("collapses spaces in prose but keeps indentation and runs of spaces in code", () => {
    const src = "def f():\n    x  =  1\n\n        return x";
    expect(wrapText(src, 1000, 16, "excalifont")).toEqual([
      "def f():",
      "x = 1",
      "",
      "return x",
    ]);
    expect(wrapText(src, 1000, 16, "code", true)).toEqual([
      "def f():",
      "    x  =  1",
      "",
      "        return x",
    ]);
  });

  it("wraps long code lines without losing the indent or exceeding the width", () => {
    const line = "        result = compute(alpha, beta, gamma, delta)";
    for (const max of [120, 200, 320]) {
      const lines = wrapText(line, max, 16, "code", true);
      expect(lines[0].startsWith("        ")).toBe(true);
      for (const l of lines) {
        expect(textWidth(l, 16, "code")).toBeLessThanOrEqual(max + 0.01);
      }
      expect(lines.join("").replace(/\s/g, "")).toBe(line.replace(/\s/g, ""));
    }
  });
});

describe("layoutBoard", () => {
  const modes: LayoutMode[] = ["document", "grid", "flow"];
  for (const [name, items] of Object.entries(TEST_BOARDS)) {
    for (const mode of modes) {
      it(`${name} / ${mode}: no overlap, nothing truncated, nothing lost`, () => {
        const placed = layoutBoard(items, mode);
        const issues = checkLayout(placed, {
          width: CANVAS_WIDTH,
          expectArrows: items
            .filter((i) => i.type === "arrow")
            .map((i) => i.id),
        }).filter(
          // grid 模式的箭头是直线，允许穿过别的卡片；其余硬指标都必须为 0
          (x) =>
            !(
              mode === "grid" &&
              (x.kind === "arrow_through" || x.kind === "label_overlap")
            ),
        );
        expect(issues).toEqual([]);
        expect(placed.filter((p) => p.type !== "arrow")).toHaveLength(
          items.filter((i) => i.type !== "arrow").length,
        );
      });
    }
  }

  it("is deterministic", () => {
    const a = layoutBoard(TEST_BOARDS.B1);
    const b = layoutBoard(TEST_BOARDS.B1);
    expect(a).toEqual(b);
  });

  it("routes the loop-back arrow outside the boxes", () => {
    const placed = layoutBoard(TEST_BOARDS.B1);
    const loop = placed.find((p) => p.id === "a4")!;
    expect(loop.points!.length).toBe(4);
    const boxes = placed.filter((p) => ["s1", "s2", "s3", "s4"].includes(p.id));
    const bottom = Math.max(...boxes.map((b) => b.y + b.h));
    // 回边走在方框下方的通道里
    expect(loop.points![1][1]).toBeGreaterThan(bottom);
  });
});

describe("skeleton", () => {
  it("prefixes every element id with mcp_ and puts arrows last", () => {
    const sk = toSkeletons(layoutBoard(TEST_BOARDS.B1));
    expect(sk.every((s) => String(s.id).startsWith("mcp_"))).toBe(true);
    const firstArrow = sk.findIndex((s) => s.type === "arrow");
    expect(sk.slice(firstArrow).every((s) => s.type === "arrow")).toBe(true);
  });

  it("pathFraction finds the midpoint of a polyline", () => {
    expect(
      pathFraction(
        [
          [0, 0],
          [10, 0],
          [10, 10],
        ],
        [10, 0],
      ),
    ).toBeCloseTo(0.5);
  });
});
