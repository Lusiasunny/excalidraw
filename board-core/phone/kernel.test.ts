/**
 * 手机排版内核：无论方案给出什么样的规划，排出来都不能有硬伤（截字、重叠、箭头穿框、
 * 标签压框、出界、丢条目、丢箭头）。方案只管「好不好看」，正确性由内核保证。
 */
import { layoutBoard } from "../layout.js";
import { TEST_BOARDS } from "../fixtures.js";

import { layoutBaseline } from "./baseline.js";
import { phoneMetrics } from "./check.js";
import { layoutPhone, refId, seqPlan } from "./kernel.js";
import { MIN_FONT, PHONE_WIDTH } from "./types.js";

import type { PlacedItem } from "../types.js";
import type { PhonePlan } from "./types.js";

const desktop = (name: string) => layoutBoard(TEST_BOARDS[name], "document");
const BOARDS = Object.keys(TEST_BOARDS);

/** 可复现的伪随机数（mulberry32） */
const rng = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** 随机规划：随机顺序、随机把 1–3 个条目并成一行、随机把箭头改成编号引用、随机编号和强调 */
const randomPlan = (items: PlacedItem[], rand: () => number): PhonePlan => {
  const ids = items.filter((i) => i.type !== "arrow").map((i) => i.id);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  const rows: PhonePlan["rows"] = [];
  for (let i = 0; i < ids.length; ) {
    const n = rand() < 0.6 ? 1 : rand() < 0.7 ? 2 : 3;
    const chunk = ids.slice(i, i + n);
    rows.push({
      ids: chunk,
      widths: rand() < 0.3 ? chunk.map(() => 0.5 + rand()) : undefined,
    });
    i += n;
  }
  const edges: PhonePlan["edges"] = {};
  for (const a of items.filter((i) => i.type === "arrow")) {
    if (rand() < 0.2) {
      edges[a.id] = "ref";
    }
  }
  const emphasis: PhonePlan["emphasis"] = {};
  for (const id of ids) {
    const r = rand();
    if (r < 0.15) {
      emphasis[id] = 0;
    } else if (r < 0.3) {
      emphasis[id] = 2;
    }
  }
  return {
    rows,
    edges,
    emphasis,
    number: rand() < 0.5 ? ids.filter(() => rand() < 0.5) : undefined,
  };
};

describe("phone kernel", () => {
  it.each(BOARDS)(
    "lays out %s in writing order without hard issues",
    (name) => {
      const d = desktop(name);
      const { items, warnings } = layoutPhone(d, seqPlan(d));
      const m = phoneMetrics(d, items);
      expect(warnings).toEqual([]);
      expect(m.issues).toEqual([]);
      expect(m.minFont).toBeGreaterThanOrEqual(MIN_FONT);
      expect(m.refs).toBe(0);
      expect(m.brokenWords).toBe(0);
      expect(m.crossings).toBe(0);
      expect(m.drawn).toBe(d.filter((i) => i.type === "arrow").length);
    },
  );

  // 默认每块板 150 个随机规划；本地加压：PHONE_FUZZ=3000 PHONE_SEED=1 yarn vitest run board-core/phone
  it("never produces a hard issue, whatever the plan (random plans)", () => {
    const rand = rng(Number(process.env.PHONE_SEED ?? 20261209));
    const failures: string[] = [];
    for (const name of BOARDS) {
      const d = desktop(name);
      for (let k = 0; k < Number(process.env.PHONE_FUZZ ?? 150); k++) {
        const plan = randomPlan(d, rand);
        const { items } = layoutPhone(d, plan);
        const m = phoneMetrics(d, items);
        if (m.hard) {
          failures.push(
            `${name}#${k}: ${JSON.stringify(
              m.issues.slice(0, 3),
            )} plan=${JSON.stringify(plan)}`,
          );
        }
        if (m.minFont < MIN_FONT) {
          failures.push(`${name}#${k}: font ${m.minFont}`);
        }
      }
    }
    expect(failures.slice(0, 5)).toEqual([]);
  });

  it("is deterministic", () => {
    const d = desktop("B4");
    const plan = randomPlan(d, rng(7));
    expect(layoutPhone(d, plan)).toEqual(layoutPhone(d, plan));
  });

  it("keeps everything on screen and inside the margins", () => {
    for (const name of BOARDS) {
      const d = desktop(name);
      for (const it of layoutPhone(d, seqPlan(d)).items) {
        const xs =
          it.type === "arrow"
            ? (it.points ?? []).map((p) => p[0])
            : [it.x, it.x + it.w];
        expect(Math.min(...xs)).toBeGreaterThanOrEqual(4);
        expect(Math.max(...xs)).toBeLessThanOrEqual(PHONE_WIDTH - 4);
      }
    }
  });

  it("turns an edge into a numbered reference", () => {
    const d = desktop("B1");
    const { items } = layoutPhone(d, {
      ...seqPlan(d),
      edges: { a4: "ref" },
      number: ["s1", "s2", "s3", "s4"],
    });
    const ref = items.find((i) => i.id === refId("a4"));
    expect(ref?.text).toBe("↩ 没完成：回到 ②");
    // 原文的「2. 」被编号替换，不会出现「② 2. 模型想下一步」
    expect(items.find((i) => i.id === "s2")?.lines?.join("")).toBe(
      "② 模型想下一步",
    );
    expect(items.some((i) => i.id === "a4")).toBe(false);
    const s4 = items.find((i) => i.id === "s4")!;
    expect(ref!.y).toBeGreaterThan(s4.y + s4.h);
    expect(phoneMetrics(d, items).issues).toEqual([]);
  });

  it("routes a back edge through the right-hand channel and keeps the chain straight", () => {
    const d = desktop("B1");
    const { items } = layoutPhone(d, seqPlan(d));
    const a4 = items.find((i) => i.id === "a4")!;
    const steps = ["s1", "s2", "s3", "s4"].map(
      (id) => items.find((i) => i.id === id)!,
    );
    // 回环在右侧：通道比每个步骤框都靠右
    expect(Math.max(...a4.points!.map((p) => p[0]))).toBeGreaterThan(
      Math.max(...steps.map((s) => s.x + s.w)),
    );
    // 步骤框宽度一样、中心对齐，所以 a1 a3 是直的
    expect(new Set(steps.map((s) => s.w)).size).toBe(1);
    for (const id of ["a1", "a3"]) {
      expect(items.find((i) => i.id === id)!.points).toHaveLength(2);
    }
  });

  it("shares one exit for a fan-out and one entry for a fan-in", () => {
    const d = desktop("B4");
    const { items } = layoutPhone(d, seqPlan(d));
    const fanOut = items.filter(
      (i) =>
        i.type === "arrow" && i.from === "center" && i.points!.length === 4,
    );
    const fanIn = items.filter(
      (i) => i.type === "arrow" && i.to === "plan" && i.points!.length === 4,
    );
    expect(fanOut.length).toBeGreaterThan(2);
    expect(fanIn.length).toBeGreaterThan(2);
    expect(new Set(fanOut.map((a) => a.points![0].join())).size).toBe(1);
    expect(new Set(fanIn.map((a) => a.points![3].join())).size).toBe(1);
    // 发散在左、汇入在右
    expect(fanOut[0].points![1][0]).toBeLessThan(fanOut[0].points![0][0]);
    expect(fanIn[0].points![2][0]).toBeGreaterThan(fanIn[0].points![3][0]);
  });

  it("straightens a fork whose targets sit side by side under the source", () => {
    const d = desktop("B2");
    const plan = seqPlan(d);
    plan.rows = plan.rows.filter((r) => !["store", "vm"].includes(r.ids[0]));
    const at = plan.rows.findIndex((r) => r.ids[0] === "hook") + 1;
    plan.rows.splice(at, 0, { ids: ["store", "vm"] });
    const { items, warnings } = layoutPhone(d, plan);
    expect(warnings).toEqual([]);
    const fork = items.filter((i) => i.type === "arrow" && i.from === "hook");
    expect(fork.map((a) => a.to).sort()).toEqual(["store", "vm"]);
    // 两条都带标签，两端横向有重叠：都画成直线，标签在线上
    for (const a of fork) {
      expect(a.points!.length).toBe(2);
    }
    const m = phoneMetrics(d, items);
    expect(m.issues).toEqual([]);
    expect(m.crossings).toBe(0);
  });

  it("puts two items side by side and draws an arrow between them", () => {
    const d = desktop("B1");
    const plan = seqPlan(d);
    plan.rows = plan.rows.filter(
      (r) => !["s3", "n1", "c1", "c2"].includes(r.ids[0]),
    );
    plan.rows.splice(4, 0, { ids: ["s3", "n1"], widths: [3, 2] });
    plan.rows.push({ ids: ["c1", "c2"] });
    const { items, warnings } = layoutPhone(d, plan);
    expect(warnings).toEqual([]);
    const get = (id: string) => items.find((i) => i.id === id)!;
    expect(get("c1").y + get("c1").h / 2).toBe(get("c2").y + get("c2").h / 2);
    expect(get("c1").x + get("c1").w).toBeLessThan(get("c2").x);
    expect(get("n1").x).toBeGreaterThan(get("s3").x);
    expect(phoneMetrics(d, items).issues).toEqual([]);
  });

  it("reports problems in the plan instead of throwing", () => {
    const d = desktop("B3");
    const { items, warnings } = layoutPhone(d, {
      rows: [
        { ids: ["title", "nope"] },
        { ids: ["title"] },
        { ids: ["code", "out", "n1", "n2"] },
      ],
    });
    expect(warnings.join("\n")).toMatch(/nope 不存在/);
    expect(warnings.join("\n")).toMatch(/title 在规划里出现了两次/);
    expect(warnings.join("\n")).toMatch(/一行最多 3 个/);
    expect(warnings.join("\n")).toMatch(/规划漏了 n3/);
    const m = phoneMetrics(d, items);
    expect(m.byKind.lost_item).toBeUndefined();
    expect(m.issues).toEqual([]);
  });

  it("falls back to a reference when a line would have to cross another item", () => {
    const d = desktop("B3");
    // code 和 out 在同一行、中间隔着 n1：画线必然穿过 n1
    const { items, warnings } = layoutPhone(d, {
      rows: [
        { ids: ["title"] },
        { ids: ["code", "n1", "out"] },
        { ids: ["n2"] },
        { ids: ["n3"] },
      ],
    });
    expect(warnings.join("\n")).toMatch(
      /箭头 run 画线会穿过别的条目，改成了编号引用/,
    );
    expect(items.find((i) => i.id === refId("run"))?.text).toBe(
      "↪ 运行：接着看 「[0, 1, 1, 2, …」",
    );
    expect(phoneMetrics(d, items).issues).toEqual([]);
  });
});

describe("baseline (one column)", () => {
  it("shows the problems the homework describes: labels on text, loops through boxes", () => {
    const d = desktop("B1");
    const m = phoneMetrics(d, layoutBaseline(d));
    expect(m.byKind.arrow_through).toBeGreaterThan(0);
    expect(m.byKind.label_overlap).toBeGreaterThan(0);
  });
});
