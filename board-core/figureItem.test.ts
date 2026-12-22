/**
 * 白板上的「图」条目（第 6 条）：图程序检查、桌面排版、手机重排、画成元素。
 */
import {
  FIGURE_MIN_W,
  figureErrors,
  figureOf,
  figureSize,
  normalizeFigureProgram,
} from "./figureItem.js";
import { checkLayout } from "./check.js";
import { layoutBoard } from "./layout.js";
import { phoneMetrics } from "./phone/check.js";
import { run as runR } from "./phone/schemes/R.js";
import { toSkeletons } from "./skeleton.js";

import type { ItemInput } from "./types.js";

const PARABOLA = "坐标系 x=-3..3 y=-1..9\n曲线 y=x^2 x=-3..3";
const CIRCUIT =
  "模板 电路 串联 电源=U 开关=S 电阻=R1 电阻=R2 电流表=A\n并联 电压表=V 在=R1";

const BOARD: ItemInput[] = [
  { id: "t", type: "heading", text: "两张图" },
  { id: "intro", type: "text", text: "上面是抛物线，下面是一个串联电路。" },
  { id: "f1", type: "figure", program: PARABOLA },
  { id: "n1", type: "note", text: "顶点在原点", near: "f1" },
  { id: "f2", type: "figure", program: CIRCUIT },
  { id: "b1", type: "box", text: "电流表测电流" },
  { id: "a1", type: "arrow", from: "f2", to: "b1" },
];

describe("figureErrors", () => {
  it("accepts function, geometry and circuit programs", () => {
    expect(figureErrors(PARABOLA)).toEqual([]);
    expect(figureErrors(CIRCUIT)).toEqual([]);
    expect(
      figureErrors(
        "点 A 0 0\n点 B 4 0\n点 C 0 3\n线段 A B\n线段 B C\n线段 C A",
      ),
    ).toEqual([]);
  });

  it("explains what to fix", () => {
    expect(figureErrors(undefined)).toEqual(["缺少 program（图程序）"]);
    expect(figureErrors("曲线 y=x^2 x=-3..3").join("")).toContain("坐标系");
  });
});

describe("normalizeFigureProgram (12-22: the model left out 模板)", () => {
  const fixed = "模板 电路 串联 电源=U 开关=S 电阻=R1 电阻=R2 电流表=A";

  it("adds 模板 in front of a template name, with or without 图 and a colon", () => {
    for (const p of [
      "电路 串联 电源=U 开关=S 电阻=R1 电阻=R2 电流表=A",
      "电路图 串联 电源=U 开关=S 电阻=R1 电阻=R2 电流表=A",
      "电路：串联 电源=U 开关=S 电阻=R1 电阻=R2 电流表=A",
      "串联 电源=U 开关=S 电阻=R1 电阻=R2 电流表=A",
    ]) {
      expect(normalizeFigureProgram(p)).toBe(fixed);
      expect(figureErrors(p)).toEqual([]);
      expect(figureOf(p).prims.length).toBe(figureOf(fixed).prims.length);
    }
    expect(normalizeFigureProgram("杠杆 支点=O")).toBe("模板 杠杆 支点=O");
  });

  it("keeps the other lines and leaves correct programs alone", () => {
    expect(
      normalizeFigureProgram(
        "电路 串联 电源=U 电阻=R1 电流表=A\n并联 电压表=V 在=R1",
      ),
    ).toBe("模板 电路 串联 电源=U 电阻=R1 电流表=A\n并联 电压表=V 在=R1");
    expect(normalizeFigureProgram(CIRCUIT)).toBe(CIRCUIT);
    expect(normalizeFigureProgram(PARABOLA)).toBe(PARABOLA);
    // 「电路」只在行首、而且是一个词时才算
    expect(normalizeFigureProgram("电路板 x")).toBe("电路板 x");
  });

  it("says which lines were not understood instead of 「图程序是空的」", () => {
    const msg = figureErrors("画一个电路\n里面有电源").join("");
    expect(msg).not.toContain("图程序是空的");
    expect(msg).toContain("「画一个电路」");
    expect(msg).toContain("模板 电路");
  });
});

describe("figureSize", () => {
  it("keeps the natural size and only shrinks", () => {
    const big = figureSize(PARABOLA, 2000);
    expect(big.scale).toBe(1);
    const small = figureSize(PARABOLA, big.w * 0.8);
    expect(small.w).toBe(Math.round(big.w * 0.8));
    expect(small.h / small.w).toBeCloseTo(big.h / big.w, 1);
    expect(figureSize(PARABOLA, 10).w).toBeGreaterThanOrEqual(
      Math.min(FIGURE_MIN_W, big.w),
    );
  });
});

describe("figure on the board", () => {
  const placed = layoutBoard(
    BOARD.map((i, seq) => ({ ...i, seq })),
    "document",
  );
  const byId = new Map(placed.map((i) => [i.id, i]));

  it("lays out as one block that does not overlap anything", () => {
    const f1 = byId.get("f1")!;
    expect(f1.w).toBe(figureSize(PARABOLA, 2000).w);
    expect(checkLayout(placed)).toEqual([]);
    // 便签挂在图旁边
    const n1 = byId.get("n1")!;
    expect(n1.y < f1.y + f1.h && f1.y < n1.y + n1.h).toBe(true);
  });

  it("draws as a white card plus lines and text, grouped, inside the card", () => {
    const sk = toSkeletons(placed).filter((s) =>
      String(s.id).startsWith("mcp_f1"),
    );
    const f1 = byId.get("f1")!;
    expect(sk[0]).toMatchObject({ type: "rectangle", id: "mcp_f1" });
    expect(sk.some((s) => s.type === "line" || s.type === "arrow")).toBe(true);
    expect(sk.some((s) => s.type === "text")).toBe(true);
    for (const s of sk) {
      expect(s.groupIds).toEqual(["mcp_f1__group"]);
      expect(s.customData).toEqual({ mcp: true });
      expect(Number(s.x)).toBeGreaterThanOrEqual(f1.x - 2);
      expect(Number(s.y)).toBeGreaterThanOrEqual(f1.y - 2);
      expect(Number(s.x)).toBeLessThanOrEqual(f1.x + f1.w + 2);
      expect(Number(s.y)).toBeLessThanOrEqual(f1.y + f1.h + 2);
    }
    // 箭头能连到图上
    const a1 = toSkeletons(placed).find((s) => s.id === "mcp_a1")!;
    expect(a1.start).toEqual({ id: "mcp_f2" });
  });

  it("fits the phone screen without hard problems", async () => {
    const res = await runR(placed, { width: 375 });
    const m = phoneMetrics(placed, res.items);
    expect(m.issues).toEqual([]);
    for (const id of ["f1", "f2"]) {
      const it = res.items.find((i) => i.id === id)!;
      expect(it.x).toBeGreaterThanOrEqual(0);
      expect(it.x + it.w).toBeLessThanOrEqual(375);
    }
  });
});
