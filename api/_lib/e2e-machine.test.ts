/**
 * 真机测试：code_* 工具在 OpenLabs 云端机器上跑（会占用当天的机器时长，默认跳过）。
 *
 *   E2E_MACHINE=1 OPENLABS_TOKEN=… yarn vitest run api/_lib/e2e-machine.test.ts
 *
 * 只用 e2e_* 文件，测完删掉（不碰用户自己的 hello.py）；开测前机器是停着的，测完就停回去。
 */
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";

import { openlabs, sandboxStatus } from "./sandbox.js";
import { SERVER_INFO, registerBoardTools } from "./server.js";
import { memoryStore } from "./store.js";

const enabled = process.env.E2E_MACHINE === "1";

describe.skipIf(!enabled)("code tools on the real machine", () => {
  let call: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ isError: boolean; text: string; json: any; ms: number }>;
  let wasRunning = true;
  const store = memoryStore();

  beforeAll(async () => {
    wasRunning = (await sandboxStatus()).state === "started";
    const server = new McpServer(SERVER_INFO);
    registerBoardTools(server, { store, client: "e2e" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const mcp = new Client({ name: "e2e", version: "1.0.0" });
    await mcp.connect(b);
    call = async (name, args) => {
      const t0 = Date.now();
      const res = (await mcp.callTool(
        { name, arguments: args },
        { timeout: 180_000 },
      )) as {
        content: Array<{ text: string }>;
        isError?: boolean;
      };
      const text = res.content.map((c) => c.text).join("");
      let json: any = null;
      try {
        json = JSON.parse(text);
      } catch {
        // 说明文字
      }
      return { isError: !!res.isError, text, json, ms: Date.now() - t0 };
    };
  }, 30_000);

  afterAll(async () => {
    if (!call) {
      return;
    }
    await call("code_run", {
      command:
        'pkill -x yes; pkill -f "[h]ttp[.]server 18"; rm -rf e2e_fib.py e2e_big.txt e2e_dir e2e_link; true',
    }).catch(() => undefined);
    if (!wasRunning) {
      await openlabs("POST", "/sandbox/stop").catch(() => undefined);
      for (let i = 0; i < 30; i++) {
        const { state } = await sandboxStatus();
        console.info(`[e2e] machine state after stop: ${state}`);
        if (state !== "started" && state !== "stopping") {
          break;
        }
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    console.info(
      `[e2e] runs: ${JSON.stringify(
        (await store.recentRuns({})).map((r) => [r.tool, r.outcome, r.ms]),
      )}`,
    );
  }, 180_000);

  it("editor_setup installs tmux", async () => {
    const r = await call("editor_setup", {});
    console.info(`[e2e] editor_setup ${r.ms}ms ${r.text}`);
    expect(r.isError).toBe(false);
    expect(r.json.tmux).toMatch(/^tmux \d/);
  }, 180_000);

  it("code_write writes the exact bytes (inline and chunked) and refuses escapes", async () => {
    const fib =
      "def fib(n):\n    a, b = 0, 1\n    for _ in range(n):\n        a, b = b, a + b\n    return a\n\nprint('fib(30) =', fib(30))\n";
    const w = await call("code_write", { path: "e2e_fib.py", content: fib });
    console.info(`[e2e] code_write small ${w.ms}ms ${w.text}`);
    expect(w.json.verified).toBe(true);

    const big = Array.from(
      { length: 3000 },
      (_, i) => `${i} ${Math.random().toString(36)} 中文行\n`,
    ).join("");
    const wb = await call("code_write", {
      path: "e2e_dir/e2e_big.txt",
      content: big,
      open: false,
    });
    console.info(
      `[e2e] code_write ${big.length} chars ${wb.ms}ms verified=${wb.json?.verified}`,
    );
    expect(wb.json.verified).toBe(true);

    await call("code_run", { command: "ln -sfn /etc e2e_link" });
    const esc = await call("code_write", {
      path: "e2e_link/e2e_x",
      content: "x",
    });
    expect(esc.isError).toBe(true);
    expect(esc.text).toContain("符号链接");
    const abs = await call("code_write", { path: "/etc/e2e_x", content: "x" });
    expect(abs.isError).toBe(true);
  }, 180_000);

  it("code_run returns output and exit codes; reports timing", async () => {
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await call("code_run", { command: "python3 e2e_fib.py" });
      times.push(r.ms);
      expect(r.json).toMatchObject({ finished: true, exitCode: 0 });
      expect(r.json.output).toContain("fib(30) = 832040");
    }
    times.sort((a, b) => a - b);
    console.info(`[e2e] code_run times ${times.join(",")} p50=${times[2]}`);

    const fail = await call("code_run", { command: "echo oops >&2; exit 3" });
    expect(fail.json).toMatchObject({ finished: true, exitCode: 3 });
    expect(fail.json.output).toContain("oops");
  }, 180_000);

  it("long runs return a runId and finish via code_run_status", async () => {
    const r = await call("code_run", {
      command: "for i in 1 2 3 4; do echo tick $i; sleep 1; done",
      wait: 1,
    });
    expect(r.json.finished).toBe(false);
    const s = await call("code_run_status", { runId: r.json.runId, wait: 10 });
    expect(s.json).toMatchObject({ finished: true, exitCode: 0 });
    expect(s.json.output).toContain("tick 4");
  }, 120_000);

  it("does not type into a busy terminal", async () => {
    const port = 18000 + Math.floor(Math.random() * 1000);
    const srv = await call("code_run", {
      command: `python3 -m http.server ${port}`,
      wait: 2,
    });
    expect(srv.json.finished).toBe(false);
    const r = await call("code_run", {
      command: `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:${port}/`,
    });
    console.info(`[e2e] busy terminal -> ${r.json.terminal}`);
    expect(r.json.terminal).toContain("new_window");
    expect(r.json.output).toContain("200");
  }, 120_000);

  it("CPU gate blocks while the machine is busy and recovers after", async () => {
    await call("code_run", {
      command:
        "for i in 1 2; do nohup yes >/dev/null 2>&1 & done; sleep 1; echo started",
    });
    const blocked = await call("code_run", { command: "echo should-not-run" });
    console.info(`[e2e] gate: ${blocked.text}`);
    expect(blocked.isError).toBe(true);
    expect(blocked.text).toContain("yes");

    // 闸门把运行拦下了，结束 yes 只能直接用 exec（用户那边就是在终端里 pkill）
    const { exec } = await import("./sandbox.js");
    await exec("pkill -x yes; true", { timeout: 20 });
    const ok = await call("code_run", { command: "echo recovered" });
    expect(ok.json).toMatchObject({ finished: true, exitCode: 0 });
    const runs = await call("runs_recent", {});
    expect(runs.json.byOutcome.blocked).toBeGreaterThanOrEqual(1);
  }, 120_000);
});
