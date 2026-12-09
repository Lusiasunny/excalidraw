/**
 * 方案 R（规则拓扑）：4 块测试白板上的结构要求 + 可复现 + 随机白板上不出硬伤、不违反阅读顺序。
 */
import { TEST_BOARDS } from "../../fixtures.js";
import { layoutBoard } from "../../layout.js";
import { phoneMetrics } from "../check.js";
import { layoutPhone, refId } from "../kernel.js";
import { MIN_FONT } from "../types.js";

import { buildGraph } from "./R-graph.js";
import { planR, run } from "./R.js";

import type { ItemInput, PlacedItem } from "../../types.js";
import type { PhonePlan } from "../types.js";

const desktop = (name: string) => layoutBoard(TEST_BOARDS[name], "document");
const ctx = { width: 375 };
const rowOf = (plan: PhonePlan, id: string) =>
  plan.rows.findIndex((r) => r.ids.includes(id));
const byId = (items: PlacedItem[], id: string) =>
  items.find((i) => i.id === id)!;

describe("方案 R：4 块测试白板", () => {
  for (const name of Object.keys(TEST_BOARDS)) {
    it(`${name}：没有硬伤、不违反阅读顺序、字不小于 ${MIN_FONT} px，warnings 原样来自内核`, async () => {
      const items = desktop(name);
      const t0 = performance.now();
      const res = await run(items, ctx);
      expect(performance.now() - t0).toBeLessThan(200);
      const m = phoneMetrics(items, res.items);
      expect(m.issues).toEqual([]);
      expect(m.orderViolations).toBe(0);
      expect(m.minFont).toBeGreaterThanOrEqual(MIN_FONT);
      expect(res.warnings).toEqual(
        layoutPhone(items, res.plan!, ctx.width).warnings,
      );
      expect(res.notes?.length).toBeGreaterThan(0);
    });

    it(`${name}：同样输入同样输出`, async () => {
      const a = await run(desktop(name), ctx);
      const b = await run(desktop(name), ctx);
      expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    });
  }

  it("B1：4 步竖排、回边画线、对比框并排、列表留在自己那一节末尾、便签挨着第 3 步", async () => {
    const items = desktop("B1");
    const res = await run(items, ctx);
    const plan = res.plan!;
    const steps = ["s1", "s2", "s3", "s4"].map((id) => rowOf(plan, id));
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    expect(new Set(steps).size).toBe(4);
    const a4 = byId(res.items, "a4");
    expect(a4.points?.length).toBeGreaterThanOrEqual(2);
    expect(res.items.some((i) => i.id === refId("a4"))).toBe(false);
    expect(rowOf(plan, "c1")).toBe(rowOf(plan, "c2"));
    // 标题是硬边界：l1 写在「MCP 和函数调用」那一节，就留在那一节、跟在对比框后面
    expect(rowOf(plan, "l1")).toBe(rowOf(plan, "c1") + 1);
    expect(rowOf(plan, "l1")).toBeGreaterThan(rowOf(plan, "h2"));
    expect(rowOf(plan, "n1")).toBe(rowOf(plan, "s3"));
  });

  it("B2：Upstash 和云端机器同层并排，便签在 hooks 旁边，「结果」回边画线", async () => {
    const items = desktop("B2");
    const res = await run(items, ctx);
    const plan = res.plan!;
    expect(rowOf(plan, "store")).toBe(rowOf(plan, "vm"));
    expect(rowOf(plan, "hook")).toBe(rowOf(plan, "store") - 1);
    expect(rowOf(plan, "n1")).toBe(rowOf(plan, "hook"));
    const order = ["cc", "mcp", "hook", "store"].map((id) => rowOf(plan, id));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(byId(res.items, "e5").points?.length).toBeGreaterThanOrEqual(2);
    expect(phoneMetrics(items, res.items).refs).toBe(0);
  });

  it("B3：代码不折行、等宽字不小于 14 px；「运行」是直的短箭头；注释在代码紧上面（不打断「运行」）", async () => {
    const items = desktop("B3");
    const res = await run(items, ctx);
    const plan = res.plan!;
    const code = byId(res.items, "code");
    expect(code.fontSize).toBeGreaterThanOrEqual(14);
    expect(code.lines?.length).toBe(code.text!.split("\n").length);
    expect(byId(res.items, "run").points).toHaveLength(2);
    expect(rowOf(plan, "out")).toBe(rowOf(plan, "code") + 1);
    expect(rowOf(plan, "n3")).toBe(rowOf(plan, "out"));
    expect(rowOf(plan, "n1")).toBe(rowOf(plan, "code") - 1);
    expect(rowOf(plan, "n2")).toBe(rowOf(plan, "code") - 1);
    expect(phoneMetrics(items, res.items).noteGap).toBeLessThan(30);
  });

  it("B4：中心在上、8 个想法竖排、计划在下；全部画线、不交叉、中心字大一号", async () => {
    const items = desktop("B4");
    const res = await run(items, ctx);
    const plan = res.plan!;
    const ideas = Array.from({ length: 8 }, (_, i) => rowOf(plan, `i${i}`));
    expect(new Set(ideas).size).toBe(8);
    expect(Math.min(...ideas)).toBeGreaterThan(rowOf(plan, "center"));
    expect(Math.max(...ideas)).toBeLessThan(rowOf(plan, "plan"));
    const m = phoneMetrics(items, res.items);
    expect(m.refs).toBe(0);
    expect(m.crossings).toBe(0);
    expect(m.brokenWords).toBe(0);
    expect(plan.emphasis).toMatchObject({ center: 2, plan: 2 });
  });
});

describe("方案 R：图算法", () => {
  it("回边和检查器一致（按写入顺序深度优先），层级让前向边都往下", () => {
    const g = buildGraph(desktop("B1"));
    expect([...g.back]).toEqual(["a4"]);
    expect(["s1", "s2", "s3", "s4"].map((id) => g.layer.get(id))).toEqual([
      0, 1, 2, 3,
    ]);
    expect(g.scc.get("s2")).toBe(g.scc.get("s4"));
    expect(g.scc.get("s1")).not.toBe(g.scc.get("s2"));
    const g2 = buildGraph(desktop("B2"));
    expect([...g2.back]).toEqual(["e5"]);
    expect(g2.layer.get("store")).toBe(g2.layer.get("vm"));
  });
});

/** 可复现的伪随机数（mulberry32） */
const rng = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const WORDS = [
  "收到任务",
  "调用工具",
  "Upstash Redis",
  "一段比较长的说明文字，用来测试折行",
  "Supercalifragilisticexpialidocious",
  "OK",
  "https://example.com/a/b/c",
];

/** 随机白板：方框、正文、便签（near 随机）、列表、代码、标题，随机箭头（含环、自环、汇入发散） */
const randomBoard = (rand: () => number): ItemInput[] => {
  const n = 3 + Math.floor(rand() * 12);
  const items: ItemInput[] = [];
  const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
  for (let i = 0; i < n; i++) {
    const r = rand();
    const id = `n${i}`;
    if (r < 0.55) {
      items.push({ id, type: "box", text: pick(WORDS) });
    } else if (r < 0.65) {
      items.push({ id, type: "text", text: pick(WORDS) + pick(WORDS) });
    } else if (r < 0.75) {
      items.push({
        id,
        type: "note",
        near: `n${Math.floor(rand() * n)}`,
        text: pick(WORDS),
      });
    } else if (r < 0.82) {
      items.push({
        id,
        type: "list",
        items: ["模型：想", "工具：做", pick(WORDS)],
      });
    } else if (r < 0.9) {
      items.push({
        id,
        type: "code",
        text: "x = 1\nfor i in range(3):\n    print(i)",
      });
    } else {
      items.push({
        id,
        type: "heading",
        level: rand() < 0.5 ? 1 : 2,
        text: pick(WORDS),
      });
    }
  }
  const m = Math.floor(rand() * n * 1.5);
  for (let k = 0; k < m; k++) {
    items.push({
      id: `a${k}`,
      type: "arrow",
      from: `n${Math.floor(rand() * n)}`,
      to: `n${Math.floor(rand() * n)}`,
      label:
        rand() < 0.3 ? pick(["是", "没完成", "tool call", "结果"]) : undefined,
    });
  }
  return items;
};

describe("方案 R：随机白板", () => {
  it("300 块随机白板：没有硬伤、不违反阅读顺序、每个条目恰好排一次", async () => {
    const rand = rng(20261209);
    for (let t = 0; t < 300; t++) {
      const desk = layoutBoard(randomBoard(rand), "document");
      const { plan } = planR(desk, 375);
      const ids = plan.rows.flatMap((r) => r.ids);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.sort()).toEqual(
        desk
          .filter((i) => i.type !== "arrow")
          .map((i) => i.id)
          .sort(),
      );
      expect(
        plan.rows.every((r) => r.ids.length >= 1 && r.ids.length <= 3),
      ).toBe(true);
      const res = await run(desk, ctx);
      const m = phoneMetrics(desk, res.items);
      if (m.hard || m.orderViolations) {
        throw new Error(
          `第 ${t} 块：${JSON.stringify({
            issues: m.issues,
            order: m.orderViolations,
            plan,
          })}`,
        );
      }
    }
  });

  it("列表只在同一节里附着到它展开的那段正文，不跨标题", () => {
    const list: ItemInput = {
      id: "l",
      type: "list",
      items: ["模型：想", "工具：做"],
    };
    const para: ItemInput = { id: "p", type: "text", text: "由模型和工具组成" };
    const box: ItemInput = { id: "b", type: "box", text: "别的" };
    const same = planR(layoutBoard([para, box, list], "document")).plan;
    expect(rowOf(same, "l")).toBe(rowOf(same, "p") + 1);
    const cross = planR(
      layoutBoard(
        [
          para,
          { id: "h", type: "heading", level: 2, text: "下一节" },
          box,
          list,
        ],
        "document",
      ),
    ).plan;
    expect(rowOf(cross, "l")).toBe(rowOf(cross, "b") + 1);
  });

  it("空白板和只有箭头指向不存在条目的白板也能排", async () => {
    expect((await run([], ctx)).items).toEqual([]);
    const desk = layoutBoard(
      [
        { id: "a", type: "box", text: "A" },
        { id: "x", type: "arrow", from: "a", to: "nope" },
        { id: "n", type: "note", near: "nope", text: "孤零零的便签" },
      ],
      "document",
    );
    const res = await run(desk, ctx);
    expect(phoneMetrics(desk, res.items).hard).toBe(0);
  });
});
