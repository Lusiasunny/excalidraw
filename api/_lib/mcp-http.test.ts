/**
 * /api/mcp 的 HTTP 层：不带密钥、密钥不对一律 401；对的密钥能初始化、列出工具。
 * （放在 _lib 里：api/ 下不以 _ 开头的文件都会被 Vercel 当成函数部署）
 */
const KEY = "test-key-0123456789abcdef";

const rpc = (body: unknown, auth?: string) =>
  new Request("https://example.test/api/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-06-18",
      ...(auth ? { Authorization: auth } : {}),
    },
    body: JSON.stringify(body),
  });

const INIT = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "t", version: "1" },
  },
};

/** 响应可能是 JSON，也可能是 SSE（data: 行） */
const readJson = async (res: Response) => {
  const text = await res.text();
  const data = text
    .split("\n")
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim())
    .pop();
  return JSON.parse(data ?? text);
};

describe("/api/mcp auth", () => {
  let POST: (req: Request) => Promise<Response>;

  beforeAll(async () => {
    process.env.MCP_KEYS = `claude:${KEY}`;
    ({ POST } = await import("../mcp.js"));
  });

  it("401 without a key", async () => {
    const res = await POST(rpc(INIT));
    expect(res.status).toBe(401);
  });

  it("401 with a wrong key", async () => {
    const res = await POST(rpc(INIT, "Bearer not-the-right-key-at-all"));
    expect(res.status).toBe(401);
  });

  it("initializes and lists tools with the right key", async () => {
    const init = await POST(rpc(INIT, `Bearer ${KEY}`));
    expect(init.status).toBe(200);
    expect((await readJson(init)).result.serverInfo.name).toBe(
      "excalidraw-board",
    );

    const list = await POST(
      rpc(
        { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
        `Bearer ${KEY}`,
      ),
    );
    expect(list.status).toBe(200);
    const names = (await readJson(list)).result.tools.map(
      (t: { name: string }) => t.name,
    );
    expect(names).toContain("board_write");
    expect(names).toContain("code_run");
  });
});
