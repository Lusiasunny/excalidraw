/**
 * 加难的测试板本身没写错：每块板能排出桌面版，箭头两头、改卷答案里的条目都存在，
 * 「不写 near」的板真的没有 near。只查题目，不跑任何方案。
 */
import { layoutBoard } from "../layout.js";

import { HARD_BOARDS, NOTE_TRUTH } from "./hardBoards.js";

describe("加难的测试板", () => {
  it.each(Object.keys(HARD_BOARDS))("%s：题目本身没写错", (name) => {
    const items = HARD_BOARDS[name];
    const ids = new Set(items.map((it) => it.id));
    expect(ids.size).toBe(items.length);
    for (const a of items.filter((it) => it.type === "arrow")) {
      expect(ids.has(a.from!)).toBe(true);
      expect(ids.has(a.to!)).toBe(true);
    }
    const notes = items.filter((it) => it.type === "note");
    const truth = NOTE_TRUTH[name];
    expect(Object.keys(truth).sort()).toEqual(notes.map((n) => n.id).sort());
    for (const target of Object.values(truth)) {
      for (const t of Array.isArray(target) ? target : [target]) {
        expect(ids.has(t)).toBe(true);
      }
    }
    const placed = layoutBoard(items, "document");
    expect(placed.filter((p) => p.type !== "arrow")).toHaveLength(
      items.filter((it) => it.type !== "arrow").length,
    );
  });

  it("B1n / B2n / B3n / H1 / H4 / H8 的便签都没有 near", () => {
    for (const name of ["B1n", "B2n", "B3n", "H1", "H4", "H8"]) {
      expect(
        HARD_BOARDS[name].filter((it) => it.type === "note" && it.near),
      ).toEqual([]);
    }
  });
});
