/**
 * 方案 J2：假的 Jev（不联网）。看一次请求问完、按答案套模板、把握不够 / 结构对不上 / 没模型时退回，
 * 以及每个模板套在每块测试板上都没有硬伤（「判错一次整板都错」的代价有上限）。
 */
import { TEST_BOARDS } from "../../fixtures.js";
import { layoutBoard } from "../../layout.js";
import { phoneMetrics } from "../check.js";
import { PHONE_WIDTH } from "../types.js";

import { features, readBoard } from "./J2-board.js";
import { KINDS, planTemplate } from "./J2-templates.js";
import { decide, fitsKind, run } from "./J2.js";

import type { JevAnswer, JevAsk, JevQuestion } from "../types.js";

const desktopOf = (name: string) => layoutBoard(TEST_BOARDS[name], "document");

const KIND_OF: Record<string, string> = {
  B1: "loop",
  B2: "loop",
  B3: "doc",
  B4: "tree",
};

/** 假 Jev：按板的标题认板，记下每次问了什么 */
const fakeJev = (pick: (state: any) => Record<string, JevAnswer>) => {
  const calls: Array<Record<string, JevQuestion>> = [];
  const ask: JevAsk = async (state, questions) => {
    calls.push(questions);
    return { answers: pick(state), stats: { ms: 1, cached: false } };
  };
  return { ask, calls };
};

const answer = (choice: string, p = 0.95): JevAnswer => ({
  type: "choice",
  choice,
  confidence: p,
  probabilities: { [choice]: p, mixed: 1 - p },
});

const boardOf = (state: any) => {
  const title = String(state.items[0]);
  return title.includes("Agent")
    ? "B1"
    : title.includes("MCP")
    ? "B2"
    : title.includes("斐波那契")
    ? "B3"
    : "B4";
};

describe("J2 run", () => {
  it("asks Jev once per board and follows its answer", async () => {
    const { ask, calls } = fakeJev((s) => ({
      kind: answer(KIND_OF[boardOf(s)]),
      center: answer("center"),
    }));
    for (const name of Object.keys(TEST_BOARDS)) {
      const desktop = desktopOf(name);
      const res = await run(desktop, { width: PHONE_WIDTH, jev: ask });
      const m = phoneMetrics(desktop, res.items);
      expect(m.hard).toBe(0);
      expect(m.orderViolations).toBe(0);
      expect(res.notes!.join("\n")).toContain(`模板：${KIND_OF[name]}`);
    }
    expect(calls).toHaveLength(4);
    // 只有 B4 有两个以上的中心候选（center 发出 8 条、plan 进 8 条），才多问一题
    expect(calls.map((q) => Object.keys(q).join("+"))).toEqual([
      "kind",
      "kind",
      "kind",
      "kind+center",
    ]);
  });

  it("numbers the loop steps on B1 and emphasizes the center on B4", async () => {
    const { ask } = fakeJev((s) => ({
      kind: answer(KIND_OF[boardOf(s)]),
      center: answer("center"),
    }));
    const b1 = await run(desktopOf("B1"), { width: PHONE_WIDTH, jev: ask });
    expect(b1.plan!.number).toEqual(["s1", "s2", "s3", "s4"]);
    expect(b1.items.find((i) => i.id === "s1")!.lines![0]).toMatch(/^① /);
    const b4 = await run(desktopOf("B4"), { width: PHONE_WIDTH, jev: ask });
    expect(b4.plan!.emphasis).toEqual({ center: 2 });
  });

  it("falls back to the generic layout without Jev or when it fails", async () => {
    for (const name of Object.keys(TEST_BOARDS)) {
      const desktop = desktopOf(name);
      const none = await run(desktop, { width: PHONE_WIDTH });
      expect(none.notes!.join("\n")).toContain("没有配置 Jev");
      expect(none.notes!.join("\n")).toContain("模板：mixed");
      const down = await run(desktop, {
        width: PHONE_WIDTH,
        jev: async () => {
          throw new Error("离线");
        },
      });
      expect(down.notes!.join("\n")).toContain("Jev 请求失败：离线");
      for (const res of [none, down]) {
        expect(phoneMetrics(desktop, res.items).hard).toBe(0);
      }
    }
  });

  it("puts B3's code notes right above the code (the arrow below stays short)", async () => {
    const { ask } = fakeJev(() => ({ kind: answer("doc") }));
    const res = await run(desktopOf("B3"), { width: PHONE_WIDTH, jev: ask });
    expect(res.plan!.rows.map((r) => r.ids.join("+"))).toEqual([
      "title",
      "n1+n2",
      "code",
      "out+n3",
    ]);
    const m = phoneMetrics(desktopOf("B3"), res.items);
    expect(m.bends).toBe(0);
    expect(m.noteGap).toBeLessThan(20);
  });
});

describe("J2 decide", () => {
  const f1 = features(readBoard(desktopOf("B1")));
  const f3 = features(readBoard(desktopOf("B3")));

  it("uses the generic layout when Jev is unsure", () => {
    const d = decide(f1, { kind: answer("loop", 0.55) });
    expect(d.kind).toBe("mixed");
    expect(d.notes.join()).toContain("把握不够");
  });

  it("rejects a choice the structure contradicts and tries the runner-up", () => {
    // B3 没有回边：loop 对不上，第二选择 doc 对得上
    const d = decide(f3, {
      kind: {
        type: "choice",
        choice: "loop",
        confidence: 0.7,
        probabilities: { loop: 0.7, doc: 0.3 },
      },
    });
    expect(d.kind).toBe("doc");
    // 第二选择概率太低：通用排法
    const d2 = decide(f3, {
      kind: {
        type: "choice",
        choice: "loop",
        confidence: 0.9,
        probabilities: { loop: 0.9, doc: 0.1 },
      },
    });
    expect(d2.kind).toBe("mixed");
  });

  it("ignores answers it does not know", () => {
    expect(decide(f1, { kind: answer("spiral") }).kind).toBe("mixed");
    expect(decide(f1, null, "没有配置 Jev").notes.join()).toContain("没有配置");
  });

  it("checks the structure each kind needs", () => {
    expect(fitsKind("loop", f1)).toBeNull();
    expect(fitsKind("loop", f3)).not.toBeNull();
    expect(fitsKind("timeline", f1)).not.toBeNull();
    expect(fitsKind("mixed", f3)).toBeNull();
  });
});

describe("J2 templates", () => {
  it("every template on every board: no hard issues, reading order kept", () => {
    for (const name of Object.keys(TEST_BOARDS)) {
      const desktop = desktopOf(name);
      const b = readBoard(desktop);
      for (const k of KINDS) {
        const { layout } = planTemplate(desktop, b, k);
        const m = phoneMetrics(desktop, layout.items);
        expect({ name, k, hard: m.hard, order: m.orderViolations }).toEqual({
          name,
          k,
          hard: 0,
          order: 0,
        });
      }
    }
  });
});
