/**
 * 手机上看白板：四块测试白板按常见手机屏宽重排后没有硬伤、不出屏，桌面条目不被改动。
 */
import { TEST_BOARDS } from "../../board-core/fixtures";
import { layoutBoard } from "../../board-core/layout";
import { phoneMetrics } from "../../board-core/phone/check";

import { keepOriginalLayout, phoneItems, phoneWidth } from "./phoneView";

describe("phoneView", () => {
  it("lays out to the screen width, clamped to 320–480 px", () => {
    expect(phoneWidth(280)).toBe(320);
    expect(phoneWidth(390.4)).toBe(390);
    expect(phoneWidth(600)).toBe(480);
  });

  it.each([320, 375, 430])(
    "re-lays the test boards at %i px with no hard issues, inside the screen",
    async (width) => {
      for (const [name, board] of Object.entries(TEST_BOARDS)) {
        const desktop = layoutBoard(board, "document");
        const before = JSON.stringify(desktop);
        const phone = await phoneItems(desktop, width);
        const m = phoneMetrics(desktop, phone, width);
        expect({ name, hard: m.hard }).toEqual({ name, hard: 0 });
        expect(m.minFont).toBeGreaterThanOrEqual(14);
        for (const it of phone.filter((i) => i.type !== "arrow")) {
          expect(it.x).toBeGreaterThanOrEqual(0);
          expect(it.x + it.w).toBeLessThanOrEqual(width);
        }
        // 只改显示：传进来的桌面条目原样不动
        expect(JSON.stringify(desktop)).toBe(before);
      }
    },
  );

  it("draws the items as they are with ?layout=original", () => {
    expect(keepOriginalLayout("?board=b1&layout=original")).toBe(true);
    expect(keepOriginalLayout("?board=b1")).toBe(false);
  });

  it("leaves an empty board alone", async () => {
    expect(await phoneItems([], 375)).toEqual([]);
  });
});
