/**
 * 第 9 条：code_run 带 boardId 时，运行结果卡片和程序画的图自动放上白板（不碰真机器：换掉跑命令的函数）。
 */
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";

import { imageSize, sniffImage } from "../../board-core/imageItem.js";
import { layoutBoard } from "../../board-core/layout.js";

import {
  MAX_IMAGE_BYTES,
  RUN_CARD_ID,
  imageItemId,
  readBoardImage,
  runCardText,
} from "./run-board.js";
import { SERVER_INFO, registerBoardTools } from "./server.js";
import { memoryKv, memoryStore } from "./store.js";

import type { RunResult } from "./code-tools.js";

/** 最小的 PNG 文件头（签名 + IHDR），宽 w 高 h */
const png = (w: number, h: number, pad = 0) => {
  const b = new Uint8Array(33 + pad);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  b.set([0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 8);
  const dv = new DataView(b.buffer);
  dv.setUint32(16, w);
  dv.setUint32(20, h);
  return b;
};

const BOARD = "l2-run";

const setup = (opts: {
  run?: Partial<RunResult>;
  status?: Partial<RunResult>;
  files?: Record<string, Uint8Array>;
}) => {
  const store = memoryStore();
  const kv = memoryKv();
  const calls: string[] = [];
  const base = {
    runId: "r1abc2de3f4",
    finished: true,
    exitCode: 0,
    output: "",
    truncated: false,
    log: "~/.mcp-runs/r1abc2de3f4.log",
  };
  const server = new McpServer(SERVER_INFO);
  registerBoardTools(server, {
    store,
    kv,
    client: "test",
    jev: null,
    code: {
      run: async (args) => {
        calls.push(`run:${args.command}`);
        return { ...base, ...opts.run } as RunResult;
      },
      status: async (args) => {
        calls.push(`status:${args.runId}`);
        return { ...base, runId: args.runId, ...opts.status } as RunResult;
      },
      fetchFiles: async (paths) => {
        calls.push(`fetch:${paths.join(",")}`);
        return paths
          .filter((p) => opts.files?.[p])
          .map((p) => ({ path: p, bytes: opts.files![p] }));
      },
    },
  });
  const connect = async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const mcp = new Client({ name: "test", version: "1.0.0" });
    await mcp.connect(b);
    return async (name: string, args: Record<string, unknown>) => {
      const res = (await mcp.callTool({ name, arguments: args })) as {
        content: Array<{ text: string }>;
        isError?: boolean;
      };
      const text = res.content[0].text;
      return { isError: !!res.isError, text, json: () => JSON.parse(text) };
    };
  };
  return { store, kv, calls, connect };
};

describe("runCardText（结果卡片上的字）", () => {
  it("命令、输出、退出码", () => {
    const t = runCardText({
      runId: "r1",
      command: "python3 fib.py",
      finished: true,
      exitCode: 0,
      output: "0 1 1 2 3 5 8 13 21 34\n",
    });
    expect(t.split("\n")).toEqual([
      "$ python3 fib.py",
      "0 1 1 2 3 5 8 13 21 34",
      "— 退出码 0",
    ]);
  });

  it("输出太长只留最后 16 行，说明前面还有几行；出错写明", () => {
    const output = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n");
    const t = runCardText({
      runId: "r1",
      command: "python3 a.py\npython3 b.py",
      finished: true,
      exitCode: 1,
      output,
    }).split("\n");
    expect(t[0]).toBe("$ python3 a.py …");
    expect(t[1]).toBe("…（前面还有 24 行）");
    expect(t[2]).toBe("line 24");
    expect(t[t.length - 2]).toBe("line 39");
    expect(t[t.length - 1]).toBe("— 退出码 1（出错了）");
  });

  it("没输出、没跑完", () => {
    const t = runCardText({
      runId: "r9",
      command: "sleep 100",
      finished: false,
      output: "",
    });
    expect(t).toContain("（没有输出）");
    expect(t).toContain("还在运行（r9）");
  });
});

describe("图片", () => {
  it("认出 PNG / GIF / JPEG 的宽高，显示时只缩小不放大", () => {
    expect(sniffImage(png(640, 480))).toEqual({
      mime: "image/png",
      w: 640,
      h: 480,
    });
    const gif = new Uint8Array([
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x20, 0x00, 0x10, 0x00,
    ]);
    expect(sniffImage(gif)).toEqual({ mime: "image/gif", w: 32, h: 16 });
    // SOI, APP0（长 16）, SOF0：高 300 宽 400
    const jpeg = new Uint8Array([
      0xff,
      0xd8,
      0xff,
      0xe0,
      0x00,
      0x10,
      ...new Array(14).fill(0),
      0xff,
      0xc0,
      0x00,
      0x11,
      0x08,
      0x01,
      0x2c,
      0x01,
      0x90,
      0x03,
    ]);
    expect(sniffImage(jpeg)).toEqual({ mime: "image/jpeg", w: 400, h: 300 });
    expect(sniffImage(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(
      imageSize({ sha: "", mime: "image/png", w: 640, h: 480, name: "" }, 960),
    ).toEqual({ w: 520, h: 390 });
    expect(
      imageSize({ sha: "", mime: "image/png", w: 100, h: 50, name: "" }, 960),
    ).toEqual({ w: 100, h: 50 });
  });
});

describe("code_run 带 boardId", () => {
  it("跑完：白板上出现结果卡片（挂在 VS Code 旁边），返回里说明", async () => {
    const { store, calls, connect } = setup({
      run: { output: "0 1 1 2 3 5 8 13 21 34\n" },
    });
    const call = await connect();
    const r = await call("code_run", {
      command: "python3 fib.py",
      boardId: BOARD,
    });
    expect(r.isError).toBe(false);
    const out = r.json();
    expect(out.exitCode).toBe(0);
    expect(out.board).toMatchObject({
      boardId: BOARD,
      card: RUN_CARD_ID,
      images: [],
    });
    const board = await store.readBoard(BOARD);
    const card = board.items.find((i) => i.id === RUN_CARD_ID)!;
    expect(card).toMatchObject({ type: "code", dock: "vscode" });
    expect(card.text).toContain("0 1 1 2 3 5 8 13 21 34");
    expect(out.board.version).toBe(board.version);
    // 没有图片就不去机器上取文件
    expect(calls).toEqual(["run:python3 fib.py"]);
  });

  it("不带 boardId：和以前一样，不碰白板", async () => {
    const { store, connect } = setup({ run: { output: "hi\n" } });
    const call = await connect();
    const out = (await call("code_run", { command: "echo hi" })).json();
    expect(out.board).toBeUndefined();
    expect((await store.readBoard(BOARD)).items).toEqual([]);
  });

  it("再跑一次覆盖同一张卡片，不会越堆越多", async () => {
    const { store, connect } = setup({ run: { output: "x\n" } });
    const call = await connect();
    await call("code_run", { command: "python3 a.py", boardId: BOARD });
    await call("code_run", { command: "python3 b.py", boardId: BOARD });
    const items = (await store.readBoard(BOARD)).items;
    expect(items.filter((i) => i.id === RUN_CARD_ID)).toHaveLength(1);
    expect(items[0].text).toContain("python3 b.py");
  });

  it("程序画的图放上白板，图片存好能取回；太大的跳过并说明", async () => {
    const plot = png(640, 480, 100);
    const { store, kv, calls, connect } = setup({
      run: {
        output: "saved plot.png\n",
        images: [
          { path: "plot.png", size: plot.length },
          { path: "huge.png", size: MAX_IMAGE_BYTES + 1 },
        ],
      },
      files: { "plot.png": plot },
    });
    const call = await connect();
    const out = (
      await call("code_run", { command: "python3 plot.py", boardId: BOARD })
    ).json();
    expect(calls).toContain("fetch:plot.png");
    expect(out.board.images).toEqual(["plot.png"]);
    expect(out.board.imagesSkipped[0]).toContain("huge.png");
    const id = imageItemId("plot.png");
    const img = (await store.readBoard(BOARD)).items.find((i) => i.id === id)!;
    expect(img).toMatchObject({
      type: "image",
      dock: "vscode",
      w: 520,
      h: 390,
      image: { mime: "image/png", w: 640, h: 480, name: "plot.png" },
    });
    const saved = await readBoardImage(kv, BOARD, id);
    expect(saved?.sha).toBe(img.image!.sha);
    expect(new Uint8Array(saved!.bytes)).toEqual(plot);
  });

  it("没跑完：卡片写「还在运行」；之后 code_run_status 不给 boardId 也会更新卡片", async () => {
    const { store, connect } = setup({
      run: { finished: false, exitCode: undefined, output: "step 1\n" },
      status: { output: "step 1\nstep 2\ndone\n" },
    });
    const call = await connect();
    const first = (
      await call("code_run", { command: "python3 slow.py", boardId: BOARD })
    ).json();
    let card = (await store.readBoard(BOARD)).items[0];
    expect(card.text).toContain("还在运行");
    const later = (
      await call("code_run_status", { runId: first.runId })
    ).json();
    expect(later.board.card).toBe(RUN_CARD_ID);
    card = (await store.readBoard(BOARD)).items[0];
    expect(card.text).toContain("$ python3 slow.py");
    expect(card.text).toContain("done");
    expect(card.text).toContain("退出码 0");
  });

  it("模型在 board_write 里写不了 image 类型", async () => {
    const { connect } = setup({});
    const call = await connect();
    const r = await call("board_write", {
      boardId: BOARD,
      items: [{ id: "x", type: "image" }],
    });
    expect(r.isError).toBe(true);
  });
});

describe("服务器排版：挂件排在最后", () => {
  it("后写的条目排在先写的挂件前面，中间不空一块", () => {
    const items = layoutBoard([
      { id: "t", type: "heading", text: "标题", seq: 0 },
      {
        id: RUN_CARD_ID,
        type: "code",
        text: "$ ls\nfib.py",
        dock: "vscode",
        seq: 1,
      },
      { id: "b", type: "box", text: "后写的", seq: 2 },
    ]);
    const y = (id: string) => items.find((i) => i.id === id)!.y;
    expect(y("t")).toBeLessThan(y("b"));
    expect(y("b")).toBeLessThan(y(RUN_CARD_ID));
  });
});
