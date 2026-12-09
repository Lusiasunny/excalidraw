/**
 * 方案 E（ELK）：4 块测试白板都要没有硬伤、结果可重复；B1–B3 走 ELK 自己的几何，
 * B4（8 路发散）ELK 排不进屏宽，这张图交给内核。
 */
import { TEST_BOARDS } from "../../fixtures.js";
import { layoutBoard } from "../../layout.js";
import { phoneMetrics } from "../check.js";
import { PHONE_WIDTH } from "../types.js";

import { run, runWith } from "./E.js";

const desktop = (name: string) => layoutBoard(TEST_BOARDS[name], "document");
const ctx = { width: PHONE_WIDTH };

describe("方案 E", () => {
  it.each(Object.keys(TEST_BOARDS))("%s：没有硬伤、可重复", async (name) => {
    const desk = desktop(name);
    const a = await run(structuredClone(desk), ctx);
    const b = await run(structuredClone(desk), ctx);
    const m = phoneMetrics(desk, a.items);
    expect(m.issues).toEqual([]);
    expect(m.crossings).toBe(0);
    expect(JSON.stringify(a.items)).toBe(JSON.stringify(b.items));
  });

  it("B1–B3 用 ELK 自己的几何，B4 的图交给内核", async () => {
    for (const name of ["B1", "B2", "B3"]) {
      const res = await run(desktop(name), ctx);
      expect(res.notes?.join("\n")).toContain("ELK 出几何");
    }
    const b4 = await run(desktop("B4"), ctx);
    expect(b4.notes?.join("\n")).toContain("交给内核");
  });

  it("B2：请求和结果两根线并排，都是直线", async () => {
    const res = await run(desktop("B2"), ctx);
    const m = phoneMetrics(desktop("B2"), res.items);
    expect(m.bends).toBe(0);
    const e5 = res.items.find((i) => i.id === "e5")!;
    const cc = res.items.find((i) => i.id === "cc")!;
    // 回边从 /api/mcp 往上指到 Claude Code 的下边
    expect(e5.points![e5.points!.length - 1][1]).toBeCloseTo(cc.y + cc.h, 0);
  });

  it("标签中心落在折线上", async () => {
    for (const name of Object.keys(TEST_BOARDS)) {
      const res = await run(desktop(name), ctx);
      for (const a of res.items.filter(
        (i) => i.type === "arrow" && i.labelAt,
      )) {
        const [x, y] = a.labelAt!;
        const pts = a.points!;
        const on = pts.slice(1).some((q, k) => {
          const p = pts[k];
          return (
            x >= Math.min(p[0], q[0]) - 0.6 &&
            x <= Math.max(p[0], q[0]) + 0.6 &&
            y >= Math.min(p[1], q[1]) - 0.6 &&
            y <= Math.max(p[1], q[1]) + 0.6
          );
        });
        expect(on).toBe(true);
      }
    }
  });

  it("plan 模式（只用 ELK 定分层）和窄屏也没有硬伤", async () => {
    for (const name of Object.keys(TEST_BOARDS)) {
      const desk = desktop(name);
      const plan = await runWith(structuredClone(desk), PHONE_WIDTH, "plan");
      expect(phoneMetrics(desk, plan.items).hard).toBe(0);
      const narrow = await run(structuredClone(desk), { width: 320 });
      expect(phoneMetrics(desk, narrow.items, 320).hard).toBe(0);
    }
  });
});
