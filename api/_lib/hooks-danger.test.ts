/**
 * 服务端危险命令闸门（第 2 课第 6 项，12-21 从插件 gate.sh 搬过来）：
 * 该拦的拦、不该拦的放；拦下时不碰机器（exec 一次都不调），调用记录里是 blocked。
 */
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";

import { dangerReason } from "./hooks.js";
import { exec } from "./sandbox.js";
import { SERVER_INFO, registerBoardTools } from "./server.js";
import { memoryStore } from "./store.js";

vi.mock("./sandbox.js", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./sandbox.js")>();
  return { ...mod, exec: vi.fn(), sandboxStatus: vi.fn() };
});

const BLOCKED = [
  "tmux kill-server",
  "cd ~ && tmux kill-server",
  "tmux kill-session -t main",
  "rm -rf /",
  "rm -rf ~",
  "rm -rf ~/",
  "rm -rf $HOME",
  // eslint-disable-next-line no-template-curly-in-string -- 就是要测 shell 的 ${HOME} 写法
  "rm -rf ${HOME}/project",
  "rm -rf ~/project/*",
  "sudo rm -rf /usr",
  "rm -r -f /etc/",
  "rm -rf .",
  "rm -rf *",
  "rm -fr ./*",
  "ls; rm -rf ~/project",
  "chmod -R 777 /",
  "chown --recursive me ~",
  "mkfs.ext4 /dev/sda1",
  "dd if=/dev/zero of=/dev/sda bs=1M",
  "cat x > /dev/nvme0n1",
  "shutdown -h now",
  "sudo reboot",
  "systemctl poweroff",
  "init 0",
  ":(){ :|:& };:",
  "kill -9 -1",
  "kill -1",
  "pkill -f code-server",
  "killall tmux",
  "echo ok\nrm -rf ~",
  // 换个写法也拦（和插件一样按词匹配，不只看行首）
  "bash -c 'tmux kill-server'",
  "eval reboot",
  // 宁可多拦：只是提到这个词也会拦，模型会去问用户（插件 gate.sh 也这样）
  "echo reboot later",
];

const ALLOWED = [
  "python3 fib.py",
  "rm -rf build",
  "rm -rf ./dist",
  "rm -f out.txt",
  "rm -rf ~/project/tmp",
  "rm -rf /tmp/x",
  "chmod +x run.sh",
  "chmod -R 755 ./scripts",
  "kill 12345",
  "kill -9 12",
  "pkill -f http.server",
  "tmux ls",
  "python3 -c 'print(1)'",
  "ls -la ~/project",
  "dd if=a.img of=b.img",
];

describe("dangerReason", () => {
  it.each(BLOCKED)("blocks %s", (cmd) => {
    expect(dangerReason(cmd)).toBeTruthy();
  });
  it.each(ALLOWED)("allows %s", (cmd) => {
    expect(dangerReason(cmd)).toBeUndefined();
  });
});

describe("code_run with a dangerous command", () => {
  it("is blocked before touching the machine and recorded as blocked", async () => {
    const store = memoryStore();
    const server = new McpServer(SERVER_INFO);
    registerBoardTools(server, { store, client: "codex" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const mcp = new Client({ name: "test", version: "1.0.0" });
    await mcp.connect(b);
    const res = (await mcp.callTool({
      name: "code_run",
      arguments: { command: "tmux kill-server" },
    })) as { content: Array<{ text: string }>; isError?: boolean };
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("被拦下");
    expect(res.content[0].text).toContain("tmux");
    expect(vi.mocked(exec)).not.toHaveBeenCalled();
    const runs = await store.recentRuns({ limit: 10 });
    expect(runs[0]).toMatchObject({
      tool: "code_run",
      client: "codex",
      outcome: "blocked",
    });
  });
});
