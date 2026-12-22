/**
 * board_write 写「图」条目（第 6 条）：图程序有错就不写，把内核的说明原样给模型；对了就排进白板。
 */
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";

import { SERVER_INFO, registerBoardTools } from "./server.js";
import { memoryStore } from "./store.js";

const connect = async () => {
  const store = memoryStore();
  const server = new McpServer(SERVER_INFO);
  registerBoardTools(server, { store, client: "test", jev: null });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const mcp = new Client({ name: "test", version: "1.0.0" });
  await mcp.connect(b);
  const write = async (items: unknown[]) => {
    const res = (await mcp.callTool({
      name: "board_write",
      arguments: { boardId: "l2-figure", items },
    })) as { content: Array<{ text: string }>; isError?: boolean };
    return { isError: !!res.isError, text: res.content[0].text };
  };
  return { store, write, mcp };
};

describe("board_write with figure items", () => {
  it("rejects a broken program with the kernel's explanation and writes nothing", async () => {
    const { store, write } = await connect();
    const r = await write([
      { id: "f", type: "figure", program: "曲线 y=x^2 x=-3..3" },
    ]);
    expect(r.isError).toBe(true);
    expect(r.text).toContain("f（figure）的图程序要改");
    expect(r.text).toContain("坐标系");
    expect((await store.readBoard("l2-figure")).items).toEqual([]);
  });

  it("stores a circuit written without 模板 in the fixed form (12-22)", async () => {
    const { store, write } = await connect();
    const r = await write([
      {
        id: "c",
        type: "figure",
        program: "电路 串联 电源=U 开关=S 电阻=R1 电阻=R2 电流表=A",
      },
    ]);
    expect(r.isError).toBe(false);
    const [item] = (await store.readBoard("l2-figure")).items;
    expect(item.program).toBe(
      "模板 电路 串联 电源=U 开关=S 电阻=R1 电阻=R2 电流表=A",
    );
  });

  it("rejects a figure without a program", async () => {
    const { write } = await connect();
    const r = await write([{ id: "f", type: "figure" }]);
    expect(r.isError).toBe(true);
    expect(r.text).toContain("缺少 program");
  });

  it("writes a parabola and a circuit as blocks", async () => {
    const { store, write } = await connect();
    const r = await write([
      { id: "t", type: "heading", text: "y = x²", level: 2 },
      {
        id: "f",
        type: "figure",
        program: "坐标系 x=-3..3 y=-1..9\n曲线 y=x^2 x=-3..3",
      },
      {
        id: "c",
        type: "figure",
        program: "模板 电路 串联 电源=U 开关=S 灯=L 电流表=A",
      },
    ]);
    expect(r.isError).toBe(false);
    const items = (await store.readBoard("l2-figure")).items;
    const f = items.find((i) => i.id === "f")!;
    const c = items.find((i) => i.id === "c")!;
    expect(f.w).toBeGreaterThan(100);
    expect(c.y).toBeGreaterThanOrEqual(f.y + f.h);
  });

  it("tells the model how to write a figure program", async () => {
    const { mcp } = await connect();
    const { tools } = await mcp.listTools();
    const w = tools.find((t) => t.name === "board_write")!;
    const schema = JSON.stringify(w.inputSchema);
    expect(schema).toContain("figure");
    expect(schema).toContain("坐标系 x=-3..3 y=-1..9");
    expect(schema).toContain("模板 电路");
  });
});
