/**
 * 方案 J1（Jev 定角色 → 按角色套规则）：全部用假的 Jev，不联网。
 * 4 块测试白板的结构要求、退回规则（没有 Jev / 请求失败 / 把握不够 / 类型不符 / 跨节附着）、
 * 分批请求、随机白板 + 随机答案下不出硬伤、不违反阅读顺序。
 */
import { TEST_BOARDS } from "../../fixtures.js";
import { layoutBoard } from "../../layout.js";
import { phoneMetrics } from "../check.js";
import { layoutPhone } from "../kernel.js";
import { MIN_FONT } from "../types.js";

import { BATCH, ROLES } from "./J1-judge.js";
import { run } from "./J1.js";

import type { ItemInput, PlacedItem } from "../../types.js";
import type { JevAnswer, JevAsk, JevQuestion, PhonePlan } from "../types.js";

const desktop = (b: ItemInput[] | string) =>
  layoutBoard(typeof b === "string" ? TEST_BOARDS[b] : b, "document");
const rowOf = (plan: PhonePlan, id: string) =>
  plan.rows.findIndex((r) => r.ids.includes(id));
const byId = (items: PlacedItem[], id: string) =>
  items.find((i) => i.id === id)!;

interface Spec {
  role?: string;
  roleConf?: number;
  attach?: string;
  attachConf?: number;
  weight?: number;
}

/** 假的 Jev：按 spec 答；没写的块角色把握 0.1（退回规则）、附着 none、重要性 1 */
const fakeJev = (spec: Record<string, Spec> = {}) => {
  const calls: Array<Record<string, JevQuestion>> = [];
  const ask: JevAsk = async (_state, qs) => {
    calls.push(qs);
    const answers: Record<string, JevAnswer> = {};
    for (const key of Object.keys(qs)) {
      const [kind, ...rest] = key.split("_");
      const s = spec[rest.join("_")] ?? {};
      answers[key] =
        kind === "role"
          ? {
              type: "choice",
              choice: s.role ?? "concept",
              confidence: s.role ? s.roleConf ?? 0.95 : 0.1,
            }
          : kind === "attach"
          ? {
              type: "choice",
              choice: s.attach ?? "none",
              confidence: s.attachConf ?? 0.95,
            }
          : { type: "score", score: s.weight ?? 1, confidence: 0.8 };
    }
    return {
      answers,
      stats: { ms: 1, cached: false, inputTokens: 10, outputTokens: 5 },
    };
  };
  return { ask, calls };
};

/** 和真 Jev 在 4 块板上的答案一致（只写和默认不同的） */
const SPEC: Record<string, Record<string, Spec>> = {
  B1: {
    title: { role: "title", weight: 1.9 },
    intro: { role: "concept" },
    s1: { role: "step" },
    s2: { role: "step" },
    s3: { role: "step" },
    s4: { role: "step" },
    n1: { role: "aside", attach: "s3", weight: 0.38 },
    h2: { role: "title" },
    c1: { role: "peer" },
    c2: { role: "peer" },
    // 真 Jev 第一版问法下会把 l1 附着到 intro（跨节），规则不认
    l1: { role: "aside", attach: "intro" },
  },
  B2: {
    n1: { role: "aside", attach: "hook" },
    vm: { role: "output", roleConf: 0.21 },
  },
  B3: {
    code: { role: "code", weight: 1.9 },
    out: { role: "output", weight: 1.5 },
    n1: { role: "aside", attach: "code", weight: 0.7 },
    n2: { role: "aside", attach: "code", weight: 0.6 },
    n3: { role: "aside", attach: "out", weight: 0.3 },
  },
  B4: {
    center: { role: "title", roleConf: 0.24, weight: 1.68 },
    plan: { role: "output", weight: 1.6 },
    ...Object.fromEntries(
      [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [`i${i}`, { role: "peer" }]),
    ),
  },
};

describe("方案 J1：4 块测试白板", () => {
  for (const name of Object.keys(TEST_BOARDS)) {
    for (const mode of ["jev", "rules"] as const) {
      it(`${name}（${mode}）：没有硬伤、不违反阅读顺序、字不小于 ${MIN_FONT} px、warnings 来自内核`, async () => {
        const items = desktop(name);
        const res = await run(items, {
          width: 375,
          jev: mode === "jev" ? fakeJev(SPEC[name]).ask : undefined,
        });
        const m = phoneMetrics(items, res.items);
        expect(m.issues).toEqual([]);
        expect(m.orderViolations).toBe(0);
        expect(m.crossings).toBe(0);
        expect(m.brokenWords).toBe(0);
        expect(m.minFont).toBeGreaterThanOrEqual(MIN_FONT);
        expect(res.warnings).toEqual(layoutPhone(items, res.plan!).warnings);
        expect(res.notes?.length).toBeGreaterThan(1);
      });
    }

    it(`${name}：同样的答案同样的输出`, async () => {
      const a = await run(desktop(name), {
        width: 375,
        jev: fakeJev(SPEC[name]).ask,
      });
      const b = await run(desktop(name), {
        width: 375,
        jev: fakeJev(SPEC[name]).ask,
      });
      // notes 里有请求耗时，不比
      expect(JSON.stringify([b.items, b.plan])).toBe(
        JSON.stringify([a.items, a.plan]),
      );
    });
  }

  it("B1：一次请求问完；4 步竖排、便签挨着第 3 步、对比框并排、l1 不跨标题附着到 intro", async () => {
    const { ask, calls } = fakeJev(SPEC.B1);
    const items = desktop("B1");
    const res = await run(items, { width: 375, jev: ask });
    expect(calls).toHaveLength(1);
    expect(Object.keys(calls[0])).toHaveLength(11 * 3);
    // 附着候选只有同一节的条目
    const crit = (calls[0].attach_l1 as { criteria: Record<string, string> })
      .criteria;
    expect(Object.keys(crit).sort()).toEqual(["c1", "c2", "h2", "none"]);
    const plan = res.plan!;
    const steps = ["s1", "s2", "s3", "s4"].map((id) => rowOf(plan, id));
    expect(new Set(steps).size).toBe(4);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    expect(rowOf(plan, "n1")).toBe(rowOf(plan, "s3"));
    expect(rowOf(plan, "c1")).toBe(rowOf(plan, "c2"));
    expect(rowOf(plan, "l1")).toBe(rowOf(plan, "c1") + 1);
    expect(res.notes!.join("\n")).toContain("l1（附着到 intro 不成立");
    // 3. 调用工具 并排后不折行（按通道估宽度）
    expect(byId(res.items, "s3").lines).toHaveLength(1);
    expect(plan.emphasis?.n1).toBe(0);
  });

  it("B3：便签放在代码紧上面，代码和输出之间的「运行」是直的", async () => {
    const items = desktop("B3");
    const res = await run(items, { width: 375, jev: fakeJev(SPEC.B3).ask });
    const plan = res.plan!;
    expect(rowOf(plan, "n1")).toBe(rowOf(plan, "code") - 1);
    expect(rowOf(plan, "n2")).toBe(rowOf(plan, "code") - 1);
    expect(rowOf(plan, "out")).toBe(rowOf(plan, "code") + 1);
    expect(rowOf(plan, "n3")).toBe(rowOf(plan, "out") + 1);
    expect(byId(res.items, "run").points).toHaveLength(2);
    const code = byId(res.items, "code");
    expect(code.lines).toHaveLength(code.text!.split("\n").length);
  });

  it("B4：中心把握不够退回规则；8 个想法竖排，中心和计划字大一号", async () => {
    const res = await run(desktop("B4"), {
      width: 375,
      jev: fakeJev(SPEC.B4).ask,
    });
    const plan = res.plan!;
    expect(res.notes!.join("\n")).toContain("center（角色把握 0.24");
    for (let i = 0; i < 8; i++) {
      expect(plan.rows[rowOf(plan, `i${i}`)].ids).toHaveLength(1);
    }
    expect(plan.emphasis).toMatchObject({ center: 2, plan: 2 });
  });
});

describe("方案 J1：退回规则", () => {
  it("没有 Jev、请求失败：结果和纯规则一样，notes 里写明", async () => {
    const items = desktop("B2");
    const none = await run(items, { width: 375 });
    const down = await run(items, {
      width: 375,
      jev: async () => {
        throw new Error("离线：模型接口连不上");
      },
    });
    expect(none.notes![0]).toContain("没有 Jev");
    expect(down.notes![0]).toContain("Jev 请求失败（离线");
    expect(JSON.stringify(down.items)).toBe(JSON.stringify(none.items));
  });

  it("角色和类型对不上、附着把握不够的不认", async () => {
    const res = await run(desktop("B3"), {
      width: 375,
      jev: fakeJev({
        code: { role: "title" },
        n1: { role: "aside", attach: "out", attachConf: 0.3 },
      }).ask,
    });
    const notes = res.notes!.join("\n");
    expect(notes).toContain("code（模型说是标题，和类型 code 不符");
    expect(notes).toContain("n1（附着把握 0.30");
    // n1 退回 near：仍然跟着代码
    expect(rowOf(res.plan!, "n1")).toBe(rowOf(res.plan!, "code") - 1);
  });

  it("便签没写 near 时，规则只能按写入顺序放，Jev 能把它放回被注解的条目旁边", async () => {
    const board = TEST_BOARDS.B1.map((it) => {
      const { near: _n, ...rest } = it;
      return rest as ItemInput;
    });
    const items = desktop(board);
    const rules = await run(items, { width: 375 });
    const jev = await run(items, { width: 375, jev: fakeJev(SPEC.B1).ask });
    expect(rowOf(rules.plan!, "n1")).toBe(rowOf(rules.plan!, "s4") + 1);
    expect(rowOf(jev.plan!, "n1")).toBe(rowOf(jev.plan!, "s3"));
  });

  it(`块多于 ${BATCH} 个时分批问，每批带整板 state；一批失败只影响那一批`, async () => {
    const board: ItemInput[] = Array.from({ length: 40 }, (_, i) => ({
      id: `b${i}`,
      type: "box",
      text: `第 ${i} 块`,
    }));
    const items = desktop(board);
    const { ask, calls } = fakeJev();
    await run(items, { width: 375, jev: ask });
    expect(calls).toHaveLength(Math.ceil(40 / BATCH));
    expect(calls.reduce((s, q) => s + Object.keys(q).length, 0)).toBe(120);
    let n = 0;
    const flaky: JevAsk = async (state, qs) => {
      if (n++ === 1) {
        throw new Error("超时");
      }
      return ask(state, qs);
    };
    const res = await run(items, { width: 375, jev: flaky });
    expect(res.notes![0]).toContain("失败 1 批");
    expect(phoneMetrics(items, res.items).hard).toBe(0);
  });
});

describe("方案 J1：随机白板 + 随机答案", () => {
  // 可复现的伪随机数
  let seed = 7;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed / 2 ** 31;
  };
  const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
  const WORDS = [
    "想法",
    "模型想下一步",
    "调用工具",
    "Upstash Redis",
    "看结果",
    "/api/mcp",
    "云端机器 code_run",
  ];

  const randomBoard = (): ItemInput[] => {
    const n = 3 + Math.floor(rnd() * 12);
    const items: ItemInput[] = [];
    for (let i = 0; i < n; i++) {
      const type = pick([
        "box",
        "box",
        "box",
        "note",
        "text",
        "heading",
        "list",
        "code",
      ] as const);
      const id = `x${i}`;
      if (type === "list") {
        items.push({ id, type, items: [pick(WORDS), pick(WORDS)] });
      } else if (type === "code") {
        items.push({ id, type, text: "for i in range(3):\n    print(i)" });
      } else {
        items.push({
          id,
          type,
          text: Array.from({ length: 1 + Math.floor(rnd() * 3) }, () =>
            pick(WORDS),
          ).join("，"),
          ...(type === "note" && i > 0
            ? { near: `x${Math.floor(rnd() * i)}` }
            : {}),
        });
      }
    }
    const boxes = items.filter((i) => i.type === "box" || i.type === "code");
    const m = Math.floor(rnd() * boxes.length * 1.5);
    for (let k = 0; k < m; k++) {
      const [a, b] = [pick(boxes), pick(boxes)];
      if (a.id !== b.id) {
        items.push({
          id: `e${k}`,
          type: "arrow",
          from: a.id,
          to: b.id,
          ...(rnd() < 0.3
            ? { label: pick(["是", "没完成", "tool call"]) }
            : {}),
        });
      }
    }
    return items;
  };

  const randomJev: JevAsk = async (_state, qs) => {
    const answers: Record<string, JevAnswer> = {};
    for (const [key, q] of Object.entries(qs)) {
      answers[key] =
        q.type === "score"
          ? { type: "score", score: rnd() * 2, confidence: rnd() }
          : {
              type: "choice",
              choice: pick(
                Object.keys(q.type === "choice" ? q.criteria : ROLES),
              ),
              confidence: rnd(),
            };
    }
    return { answers, stats: { ms: 0, cached: false } };
  };

  it("150 块随机白板：没有硬伤、不违反阅读顺序", async () => {
    for (let t = 0; t < 150; t++) {
      const items = desktop(randomBoard());
      const res = await run(items, {
        width: 375,
        jev: t % 3 === 0 ? undefined : randomJev,
      });
      const m = phoneMetrics(items, res.items);
      if (m.hard || m.orderViolations) {
        throw new Error(
          `第 ${t} 块：${JSON.stringify(m.issues)} 顺序违反 ${
            m.orderViolations
          }\n${JSON.stringify(res.plan)}`,
        );
      }
    }
  });
});
