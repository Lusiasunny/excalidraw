/**
 * 合约测试：真的 MCP Client ↔ 服务器（进程内连接），内存存储，云端机器的 exec 换成假的。
 * 对话框（进程内）和 /api/mcp（HTTP）用的是同一个 registerBoardTools，这里测的规则两边都适用。
 */
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";

import { B1_AGENT_FLOW } from "../../board-core/fixtures.js";

import { clientForKey, parseKeys } from "./auth.js";
import { cleanTerminalText, projectPath } from "./code-tools.js";
import { summarizeArgs } from "./hooks.js";
import { exec } from "./sandbox.js";
import { SERVER_INFO, registerBoardTools } from "./server.js";
import { memoryStore } from "./store.js";

vi.mock("./sandbox.js", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./sandbox.js")>();
  return { ...mod, exec: vi.fn(), sandboxStatus: vi.fn() };
});

const execMock = vi.mocked(exec);

const connect = async (client = "dialog") => {
  const store = memoryStore();
  const server = new McpServer(SERVER_INFO);
  registerBoardTools(server, { store, client });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const mcp = new Client({ name: "test", version: "1.0.0" });
  await mcp.connect(b);
  const call = async (name: string, args: Record<string, unknown>) => {
    const res = (await mcp.callTool({ name, arguments: args })) as {
      content: Array<{ type: string; text: string }>;
      isError?: boolean;
    };
    const text = res.content.map((c) => c.text).join("");
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      // 不是 JSON 的说明文字
    }
    return { isError: !!res.isError, text, json };
  };
  return { mcp, store, call };
};

beforeEach(() => {
  execMock.mockReset();
});

describe("board tools", () => {
  it("lists every tool", async () => {
    const { mcp } = await connect();
    const { tools } = await mcp.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        "board_clear",
        "board_delete",
        "board_layout",
        "board_read",
        "board_write",
        "code_open",
        "code_run",
        "code_run_status",
        "code_write",
        "editor_setup",
        "font_list",
        "font_publish",
        "machine_status",
        "runs_recent",
      ].sort(),
    );
    const write = tools.find((t) => t.name === "board_write")!;
    const props = (write.inputSchema as any).properties;
    expect(Object.keys(props)).toEqual(["boardId", "items", "layout"]);
    expect(props.items.items.properties.type.enum).toContain("arrow");
    expect((write.inputSchema as any).required).toEqual(["boardId", "items"]);
  });

  it("requires boardId (no silent default)", async () => {
    const { call } = await connect();
    const res = await call("board_read", {}).catch((e) => ({
      isError: true,
      text: String(e),
      json: null,
    }));
    expect(res.isError).toBe(true);
  });

  it("writes a full board, lays it out cleanly, and reads it back", async () => {
    const { call } = await connect();
    const w = await call("board_write", {
      boardId: "t1",
      items: B1_AGENT_FLOW,
    });
    expect(w.isError).toBe(false);
    expect(w.json.version).toBe(1);
    expect(w.json.added).toHaveLength(B1_AGENT_FLOW.length);
    expect(w.json.check).toMatch(/没有重叠/);

    const r = await call("board_read", { boardId: "t1" });
    expect(r.json.items).toHaveLength(B1_AGENT_FLOW.length);
    const box = r.json.items.find((i: any) => i.id === "s1");
    expect(box.at).toHaveLength(4);
    expect(box.seq).toBeUndefined();
  });

  it("rejects dangling arrows and writes nothing", async () => {
    const { call } = await connect();
    await call("board_write", {
      boardId: "t2",
      items: [{ id: "a", type: "box", text: "A" }],
    });
    const w = await call("board_write", {
      boardId: "t2",
      items: [
        { id: "b", type: "box", text: "B" },
        { id: "x", type: "arrow", from: "a", to: "ghost" },
      ],
    });
    expect(w.isError).toBe(true);
    expect(w.text).toContain("ghost");
    const r = await call("board_read", { boardId: "t2" });
    expect(r.json.version).toBe(1);
    expect(r.json.items.map((i: any) => i.id)).toEqual(["a"]);
  });

  it("updates by id keeping reading order; arrows may target items in the same write", async () => {
    const { call } = await connect();
    await call("board_write", {
      boardId: "t3",
      items: [
        { id: "a", type: "box", text: "A" },
        { id: "b", type: "box", text: "B" },
        { id: "ab", type: "arrow", from: "a", to: "b", label: "then" },
      ],
    });
    const w = await call("board_write", {
      boardId: "t3",
      items: [
        { id: "a", type: "box", text: "A (edited)" },
        { id: "c", type: "box", text: "C" },
        { id: "bc", type: "arrow", from: "b", to: "c" },
      ],
    });
    expect(w.json.updated).toEqual(["a"]);
    expect(w.json.added).toEqual(["c", "bc"]);
    const r = await call("board_read", { boardId: "t3" });
    expect(r.json.items.find((i: any) => i.id === "a").text).toBe("A (edited)");
  });

  it("deletes with arrow cascade, relayouts, and clears", async () => {
    const { call } = await connect();
    await call("board_write", {
      boardId: "t4",
      items: [
        { id: "a", type: "box", text: "A" },
        { id: "b", type: "box", text: "B" },
        { id: "ab", type: "arrow", from: "a", to: "b" },
        { id: "n", type: "note", text: "about b", near: "b" },
      ],
    });
    const d = await call("board_delete", { boardId: "t4", ids: ["b", "zz"] });
    expect(d.json.removed).toEqual(["b"]);
    expect(d.json.alsoRemoved).toEqual(["ab"]);
    expect(d.json.missing).toEqual(["zz"]);
    const l = await call("board_layout", { boardId: "t4", mode: "grid" });
    expect(l.json.mode).toBe("grid");
    const c = await call("board_clear", { boardId: "t4" });
    expect(c.json.total).toBe(0);
    const after = await call("board_read", { boardId: "t4" });
    expect(after.json).toMatchObject({ mode: "document", items: [] });
    expect(after.json.version).toBe(c.json.version);
  });

  it("rejects reserved ids and unknown fields", async () => {
    const { call } = await connect();
    const bad1 = await call("board_write", {
      boardId: "t5",
      items: [{ id: "a__label", type: "box", text: "A" }],
    }).catch(() => ({ isError: true, text: "", json: null }));
    expect(bad1.isError).toBe(true);
    const bad2 = await call("board_write", {
      boardId: "t5",
      items: [{ id: "a", type: "box", text: "A", x: 10 }],
    }).catch(() => ({ isError: true, text: "", json: null }));
    expect(bad2.isError).toBe(true);
  });

  it("records every call with client, outcome and a summary without file content", async () => {
    const { call } = await connect("dialog");
    await call("board_write", {
      boardId: "t6",
      items: [{ id: "a", type: "box", text: "A" }],
    });
    await call("board_write", {
      boardId: "t6",
      items: [{ id: "x", type: "arrow", from: "a", to: "nope" }],
    });
    await call("code_write", {
      path: "../etc/passwd",
      content: "SECRET-CONTENT",
    });
    const invalid = await call("board_read", {}); // 参数不对也要记下来
    expect(invalid.isError).toBe(true);
    expect(invalid.text).toContain("boardId");
    const runs = await call("runs_recent", {});
    expect(runs.json.byOutcome).toMatchObject({ ok: 1, error: 3 });
    expect(runs.json.byClient).toMatchObject({ dialog: 4 });
    expect(JSON.stringify(runs.json.records)).not.toContain("SECRET-CONTENT");
    expect(execMock).not.toHaveBeenCalled();
  });
});

describe("code tools", () => {
  it("confines paths to ~/project", () => {
    expect(projectPath("fib.py")).toBe("fib.py");
    expect(projectPath("~/project/src/./a.py")).toBe("src/a.py");
    for (const bad of [
      "/etc/passwd",
      "../x",
      "a/../../x",
      "~/x",
      "",
      "~/project",
    ]) {
      expect(() => projectPath(bad)).toThrow();
    }
  });

  it("writes in one exec with verified sha256 and no raw content in the command", async () => {
    const { call } = await connect();
    const content = "print('fib')\n".repeat(20);
    const { createHash } = await import("node:crypto");
    const sha = createHash("sha256").update(content).digest("hex");
    execMock.mockResolvedValueOnce({
      exitCode: 0,
      result: `SHA=${sha}\nBYTES=${content.length}\nOPEN=opened\n`,
    });
    const w = await call("code_write", { path: "fib.py", content });
    expect(w.isError).toBe(false);
    expect(w.json).toMatchObject({
      path: "~/project/fib.py",
      verified: true,
      opened: true,
    });
    expect(execMock).toHaveBeenCalledTimes(1);
    const cmd = execMock.mock.calls[0][0];
    expect(cmd).not.toContain("print('fib')");
    expect(cmd.length).toBeLessThan(20_000);
  });

  it("chunks large files under the exec length limit", async () => {
    const { call } = await connect();
    const { randomBytes } = await import("node:crypto");
    const content = randomBytes(60_000).toString("base64"); // 不可压缩，约 80 K 字符
    execMock.mockResolvedValue({
      exitCode: 0,
      result: "SHA=x\nBYTES=1\nOPEN=no_window\n",
    });
    const w = await call("code_write", { path: "big.txt", content });
    expect(w.json.verified).toBe(false); // 假 exec 返回的 sha 不对
    expect(execMock.mock.calls.length).toBeGreaterThan(2);
    for (const [cmd] of execMock.mock.calls) {
      expect(cmd.length).toBeLessThan(20_000);
    }
  });

  it("reports the CPU gate as blocked with the busy processes", async () => {
    const { call } = await connect();
    execMock.mockResolvedValueOnce({
      exitCode: 0,
      result:
        "CPU=97\nCORES=2\nTOP=yes (pid 11) 99%; yes (pid 12) 98%\nGATE=blocked\n",
    });
    const r = await call("code_run", { command: "python3 fib.py" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("97%");
    expect(r.text).toContain("yes (pid 11)");
    const runs = await call("runs_recent", {});
    expect(runs.json.byOutcome).toMatchObject({ blocked: 1 });
  });

  it("returns exit code and cleaned output; unfinished runs return a runId", async () => {
    const { call } = await connect();
    execMock.mockResolvedValueOnce({
      exitCode: 0,
      result:
        "CPU=3\nWHERE=current\nEXIT=0\nLOG_BYTES=20\n---MCP-LOG---\n\x1b[32mhello\x1b[0m\r\n55\n",
    });
    const r = await call("code_run", { command: "python3 fib.py" });
    expect(r.json).toMatchObject({
      finished: true,
      exitCode: 0,
      terminal: "current",
    });
    expect(r.json.output).toBe("hello\n55\n");

    execMock.mockResolvedValueOnce({
      exitCode: 0,
      result: "CPU=3\nWHERE=current\nLOG_BYTES=5\n---MCP-LOG---\n1\n2\n",
    });
    const slow = await call("code_run", { command: "sleep 100", wait: 2 });
    expect(slow.json.finished).toBe(false);
    expect(slow.json.runId).toMatch(/^r[0-9a-z]+$/);
  });

  it("strips terminal control sequences", () => {
    expect(
      cleanTerminalText(
        "\x1b]0;title\x07a\x1b[1;31mb\x1b[0m\n10%\r50%\r100%\n",
      ),
    ).toBe("ab\n100%\n");
  });
});

describe("hooks + auth", () => {
  it("summarizes args without file content", () => {
    const s = summarizeArgs({ path: "a.py", content: "x".repeat(1000) });
    expect(s).toContain("<1000 字符>");
    expect(s).not.toContain("xxxx");
  });

  it("maps keys to clients with constant-time compare and ignores short keys", () => {
    const raw =
      "claude:aaaaaaaaaaaaaaaa1,codex:bbbbbbbbbbbbbbbb2,weak:short,Bad Name:cccccccccccccccc3";
    expect(parseKeys(raw).map((k) => k.client)).toEqual(["claude", "codex"]);
    expect(clientForKey("bbbbbbbbbbbbbbbb2", raw)).toBe("codex");
    expect(clientForKey("short", raw)).toBeUndefined();
    expect(clientForKey(undefined, raw)).toBeUndefined();
    expect(clientForKey("wrong-key-wrong-key", raw)).toBeUndefined();
  });
});
