/**
 * POST /api/vscode 的 ping、stop（3 分钟没用就关机）。OpenLabs 和 Redis 都换成假的。
 */
import { POST } from "../vscode.js";

import { openlabs, sandboxStatus } from "./sandbox.js";
import { machineLastUse, markMachineUse } from "./store.js";

vi.mock("./sandbox.js", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./sandbox.js")>();
  return {
    ...mod,
    openlabs: vi.fn(),
    sandboxStatus: vi.fn(),
    ensureStarted: vi.fn(),
    ensureCodeServer: vi.fn(),
  };
});
// 第 7 条：要登录。带 cookie board_session=ok 就算登录了
vi.mock("./accounts.js", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./accounts.js")>();
  return {
    ...mod,
    accountFromRequest: vi.fn(async (_kv: unknown, req: Request) =>
      req.headers.get("cookie") === "board_session=ok" ? "tester" : null,
    ),
  };
});
vi.mock("./store.js", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./store.js")>();
  return { ...mod, machineLastUse: vi.fn(), markMachineUse: vi.fn() };
});

const call = async (body: Record<string, unknown>, loggedIn = true) => {
  const res = await POST(
    new Request("http://x/api/vscode", {
      method: "POST",
      headers: loggedIn ? { cookie: "board_session=ok" } : {},
      body: JSON.stringify(body),
    }),
  );
  return { status: res.status, json: await res.json() };
};

beforeEach(() => {
  vi.mocked(openlabs).mockReset();
  vi.mocked(sandboxStatus).mockReset();
  vi.mocked(machineLastUse).mockReset();
  vi.mocked(markMachineUse).mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("POST /api/vscode：ping 和 stop", () => {
  it("没登录：401，不记时间、不碰 OpenLabs（以前的访问口令也不再管用）", async () => {
    for (const action of ["ping", "stop"]) {
      const r = await call({ accessKey: "old-key", action }, false);
      expect(r.status).toBe(401);
    }
    expect(markMachineUse).not.toHaveBeenCalled();
    expect(openlabs).not.toHaveBeenCalled();
    expect(sandboxStatus).not.toHaveBeenCalled();
  });

  it("ping：按「多久以前」记时间，不碰 OpenLabs", async () => {
    const r = await call({ action: "ping", idleMs: 20_000 });
    expect(r).toEqual({ status: 200, json: { ok: true } });
    expect(markMachineUse).toHaveBeenCalledWith(20_000);
    expect(openlabs).not.toHaveBeenCalled();
  });

  it("stop：别处 3 分钟内用过机器就不关", async () => {
    vi.mocked(machineLastUse).mockResolvedValue(Date.now() - 60_000);
    const r = await call({ action: "stop" });
    expect(r.json).toEqual({ stopped: false, reason: "in_use" });
    expect(openlabs).not.toHaveBeenCalled();
  });

  it("stop：3 分钟没人用、机器开着就关", async () => {
    vi.mocked(machineLastUse).mockResolvedValue(Date.now() - 3 * 60_000);
    vi.mocked(sandboxStatus).mockResolvedValue({
      state: "started",
      usage: undefined,
    });
    const r = await call({ action: "stop" });
    expect(r.json).toEqual({ stopped: true });
    expect(openlabs).toHaveBeenCalledWith("POST", "/sandbox/stop");
  });

  it("stop：机器已经停了就不再关", async () => {
    vi.mocked(machineLastUse).mockResolvedValue(0);
    vi.mocked(sandboxStatus).mockResolvedValue({
      state: "stopped",
      usage: undefined,
    });
    const r = await call({ action: "stop" });
    expect(r.json).toEqual({ stopped: false, reason: "not_running" });
    expect(openlabs).not.toHaveBeenCalled();
  });

  it("open（不带 action）照旧：开机前先记一笔「在用」，再要预览链接", async () => {
    vi.mocked(openlabs).mockResolvedValue({
      url: "https://preview.example/",
      expiresAt: "2026-12-19T00:00:00.000Z",
    });
    const r = await call({});
    expect(r.status).toBe(200);
    expect(r.json.url).toBe("https://preview.example/");
    expect(markMachineUse).toHaveBeenCalled();
    expect(openlabs).toHaveBeenCalledWith("POST", "/sandbox/preview", {
      port: 8080,
    });
  });

  it("不认识的 action：400", async () => {
    const r = await call({ action: "reboot" });
    expect(r.status).toBe(400);
  });
});
