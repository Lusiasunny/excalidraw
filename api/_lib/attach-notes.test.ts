/**
 * 写入时给没写 near 的便签补 near：问法和合并规则同 J1；Jev 换成假的。
 * 板子用第 5 项加难重测的 H2（部署五步）、H8（外卖订单）。
 */
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";

import { layoutBoard } from "../../board-core/layout.js";
import { H2_DEPLOY, H8_DELIVERY } from "../../board-core/phone/hardBoards.js";

import { guessNear, notesWithoutNear, withNear } from "./attach-notes.js";
import { SERVER_INFO, registerBoardTools } from "./server.js";
import { memoryStore } from "./store.js";

import type {
  JevAnswer,
  JevAsk,
  JevQuestion,
} from "../../board-core/phone/types.js";
import type { ItemInput } from "../../board-core/types.js";

/** 假 Jev：attach_<id> 按表回答，记下每次问了什么 */
const fakeJev = (table: Record<string, [string, number]>) => {
  const calls: Array<{ state: any; questions: Record<string, JevQuestion> }> =
    [];
  const ask: JevAsk = async (state, questions) => {
    calls.push({ state, questions });
    const answers: Record<string, JevAnswer> = {};
    for (const key of Object.keys(questions)) {
      const id = key.replace(/^attach_/, "");
      const [choice, confidence] = table[id] ?? ["none", 0.9];
      answers[key] = { type: "choice", choice, confidence };
    }
    return { answers, stats: { ms: 5, cached: false } };
  };
  return { ask, calls };
};

const H8_NOTES = H8_DELIVERY.filter((i) => i.type === "note").map((i) => i.id);

describe("guessNear", () => {
  const placed = layoutBoard(H8_DELIVERY as any, "document");

  it("asks only the attach question, once, with the whole board as state", async () => {
    const jev = fakeJev({
      n1: ["o2", 0.66],
      n2: ["o4", 0.62],
      n3: ["o7", 0.55], // 把握不够：不补
      n4: ["o9", 0.8],
    });
    const g = await guessNear(placed, H8_NOTES, jev.ask);
    expect(g.near).toEqual({ n1: "o2", n2: "o4", n4: "o9" });
    expect(g.asked).toEqual(H8_NOTES);
    expect(jev.calls).toHaveLength(1);
    expect(Object.keys(jev.calls[0].questions).sort()).toEqual(
      H8_NOTES.map((id) => `attach_${id}`).sort(),
    );
    expect(jev.calls[0].state.items).toHaveLength(
      H8_DELIVERY.filter((i) => i.type !== "arrow").length,
    );
    // 附着对象只在同一节里选，含 none
    expect(Object.keys(jev.calls[0].questions.attach_n1.criteria!)).toContain(
      "none",
    );
  });

  it("does not attach to an item that is not on the board, or to itself", async () => {
    const jev = fakeJev({ n1: ["nope", 0.9], n2: ["n2", 0.9] });
    const g = await guessNear(placed, ["n1", "n2"], jev.ask);
    expect(g.near).toEqual({});
  });

  it("writes nothing when Jev fails, and says why without the key", async () => {
    const jev: JevAsk = async () => {
      throw new Error("Jev 返回 429（请求太快或额度用完）");
    };
    const g = await guessNear(placed, H8_NOTES, jev);
    expect(g.near).toEqual({});
    expect(g.error).toContain("429");
  });

  it("does not call Jev without notes or without a client", async () => {
    const jev = fakeJev({});
    expect((await guessNear(placed, [], jev.ask)).asked).toEqual([]);
    expect((await guessNear(placed, H8_NOTES, null)).asked).toEqual([]);
    expect(jev.calls).toHaveLength(0);
  });
});

describe("notesWithoutNear / withNear", () => {
  it("picks only notes that still have no near after merging", () => {
    const input: ItemInput[] = [
      { id: "a", type: "box", text: "A" },
      { id: "n1", type: "note", text: "x" },
      { id: "n2", type: "note", text: "y", near: "a" },
      { id: "n3", type: "note", text: "z" },
    ];
    const placed = layoutBoard(
      [
        ...input.map((i, seq) => ({ ...i, seq })),
        // n3 之前写过 near，这次没带 near：合并后还有，不问
      ].map((i) => (i.id === "n3" ? { ...i, near: "a" } : i)) as any,
      "document",
    );
    expect(notesWithoutNear(input, placed)).toEqual(["n1"]);
  });

  it("fills near only on notes without near and only to existing targets", () => {
    const input: ItemInput[] = [
      { id: "n1", type: "note", text: "x" },
      { id: "n2", type: "note", text: "y", near: "b" },
      { id: "n3", type: "note", text: "z" },
    ];
    const out = withNear(input, { n1: "a", n2: "a", n3: "gone" }, ["a", "b"]);
    expect(out.map((i) => i.near)).toEqual(["a", "b", undefined]);
  });
});

describe("board_write fills missing near", () => {
  const connect = async (jev: JevAsk | null) => {
    const store = memoryStore();
    const server = new McpServer(SERVER_INFO);
    registerBoardTools(server, { store, client: "test", jev });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const mcp = new Client({ name: "test", version: "1.0.0" });
    await mcp.connect(b);
    const write = async (boardId: string, items: ItemInput[]) => {
      const res = (await mcp.callTool({
        name: "board_write",
        arguments: { boardId, items },
      })) as { content: Array<{ text: string }>; isError?: boolean };
      const text = res.content[0].text;
      return {
        isError: !!res.isError,
        text,
        json: res.isError ? null : JSON.parse(text),
      };
    };
    return { store, write };
  };

  it("stores the guessed near and places the note next to its step", async () => {
    const jev = fakeJev({
      n1: ["s1", 0.65],
      n2: ["s3", 0.91],
      n3: ["s5", 0.79],
    });
    const { store, write } = await connect(jev.ask);
    const { isError, json } = await write("l2-near", H2_DEPLOY);
    expect(isError).toBe(false);
    expect(json.nearFilled).toEqual({ n1: "s1", n2: "s3", n3: "s5" });
    expect(json.nearNote).toContain("near");
    const board = await store.readBoard("l2-near");
    const byId = new Map(board.items.map((i) => [i.id, i]));
    expect(byId.get("n2")!.near).toBe("s3");
    // 桌面排版按 near 把便签放在步骤旁边：和 s3 在同一行（竖直方向重叠）
    const n2 = byId.get("n2")!;
    const s3 = byId.get("s3")!;
    expect(n2.y < s3.y + s3.h && s3.y < n2.y + n2.h).toBe(true);
    expect(jev.calls).toHaveLength(1);
  });

  it("does not ask when every note has near, and writes as before without Jev", async () => {
    const jev = fakeJev({});
    const { write } = await connect(jev.ask);
    const r = await write("l2-near2", [
      { id: "a", type: "box", text: "A" },
      { id: "n", type: "note", text: "说明", near: "a" },
    ]);
    expect(r.isError).toBe(false);
    expect(r.json.nearFilled).toBeUndefined();
    expect(jev.calls).toHaveLength(0);

    const plain = await connect(null);
    const r2 = await plain.write("l2-near3", H2_DEPLOY);
    expect(r2.isError).toBe(false);
    expect(r2.json.nearFilled).toBeUndefined();
  });

  it("still writes when Jev fails", async () => {
    const { store, write } = await connect(async () => {
      throw new Error("timeout");
    });
    const r = await write("l2-near4", H2_DEPLOY);
    expect(r.isError).toBe(false);
    expect((await store.readBoard("l2-near4")).items).toHaveLength(
      H2_DEPLOY.length,
    );
  });

  it("reports the real error when the write itself is invalid", async () => {
    const jev = fakeJev({});
    const { write } = await connect(jev.ask);
    const r = await write("l2-near5", [
      { id: "n", type: "note", text: "x" },
      { id: "e", type: "arrow", from: "n", to: "missing" },
    ]);
    expect(r.isError).toBe(true);
    expect(r.text).toContain("missing 不存在");
    expect(jev.calls).toHaveLength(0);
  });
});
