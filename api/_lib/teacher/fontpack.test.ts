/** 字体小包：woff2 解压 → harfbuzz 切字 → 再压成 woff2（用仓库里的 Assistant 字体代替鸿雷，鸿雷不进 Git） */
import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { subsetBoardFont } from "./fontpack";
import { loadWoff2 } from "./woff2";

const FONT = path.resolve(
  __dirname,
  "../../../packages/excalidraw/fonts/Assistant/Assistant-Regular.woff2",
);

describe("字体小包", () => {
  it("切出来的是 woff2，只含要的字，比整个字体小得多", async () => {
    const whole = new Uint8Array(fs.readFileSync(FONT));
    const src = { load: async () => whole };
    const out = await subsetBoardFont(src, "test-1", "ABC123");
    expect(out).not.toBeNull();
    // woff2 文件头 wOF2
    expect(String.fromCharCode(...out!.slice(0, 4))).toBe("wOF2");
    expect(out!.length).toBeLessThan(whole.length / 2);
    // 解得开
    const w = await loadWoff2();
    const ttf = w.decompress(out!.slice().buffer as ArrayBuffer);
    expect(ttf.length).toBeGreaterThan(100);
  });
  it("字体没上传返回 null", async () => {
    expect(
      await subsetBoardFont({ load: async () => null }, "test-2", "A"),
    ).toBeNull();
  });
});
