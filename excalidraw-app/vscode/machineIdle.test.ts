/**
 * 「3 分钟没用就断开、关机」的计时、上报和关机请求（规则见 machineIdle.ts 文件头）。
 * 后端换成假的 fetch：只看页面发了什么请求、收到结果后发了什么事件。
 */
import { setAccountForTests } from "../account/account";

import {
  MACHINE_IDLE_MS,
  PING_EVERY_MS,
  noteMachineResumed,
  noteMachineUse,
  onIdleEvent,
  registerVSCodeFrame,
  resetMachineIdleForTests,
} from "./machineIdle";

import type { IdleEvent } from "./machineIdle";

type Sent = { action: string; idleMs?: number };

let sent: Sent[];
let stopReply: Record<string, unknown>;
let events: IdleEvent[];

beforeEach(() => {
  vi.useFakeTimers();
  resetMachineIdleForTests();
  setAccountForTests("tester");
  sent = [];
  stopReply = { stopped: true };
  events = [];
  onIdleEvent((e) => events.push(e));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      sent.push({ action: body.action, idleMs: body.idleMs });
      return new Response(
        JSON.stringify(body.action === "stop" ? stopReply : { ok: true }),
        { status: 200 },
      );
    }),
  );
});

afterEach(() => {
  resetMachineIdleForTests();
  setAccountForTests(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const stops = () => sent.filter((s) => s.action === "stop");
const pings = () => sent.filter((s) => s.action === "ping");
const types = () => events.map((e) => e.type);

describe("3 分钟没用就断开、关机", () => {
  it("连上后 3 分钟没操作：先发断开事件，再请求关机，收到结果再发一次", async () => {
    noteMachineUse("connect");
    await vi.advanceTimersByTimeAsync(MACHINE_IDLE_MS - 1000);
    expect(types()).toEqual([]);
    expect(stops()).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1000);
    expect(types()).toEqual(["idle", "stopResult"]);
    expect(stops()).toHaveLength(1);
    expect(events[1]).toMatchObject({ stopped: true });
  });

  it("中途有操作就从那一刻重新算 3 分钟", async () => {
    noteMachineUse("connect");
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    noteMachineUse("vscode");
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(types()).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(types()).toEqual(["idle", "stopResult"]);
  });

  it("断开后不会再请求关机，重新用了才再算", async () => {
    noteMachineUse("chat");
    await vi.advanceTimersByTimeAsync(MACHINE_IDLE_MS);
    await vi.advanceTimersByTimeAsync(10 * MACHINE_IDLE_MS);
    expect(stops()).toHaveLength(1);

    noteMachineResumed();
    expect(types()).toContain("resumed");
    await vi.advanceTimersByTimeAsync(MACHINE_IDLE_MS);
    expect(stops()).toHaveLength(2);
  });

  it("后端说别处在用：结果原样带给元素（元素据此提示没关机）", async () => {
    stopReply = { stopped: false, reason: "in_use" };
    noteMachineUse("connect");
    await vi.advanceTimersByTimeAsync(MACHINE_IDLE_MS);
    expect(events[1]).toMatchObject({
      type: "stopResult",
      stopped: false,
      reason: "in_use",
    });
  });

  it("没登录：照样断开，但不发请求，结果是 null", async () => {
    setAccountForTests(null);
    noteMachineUse("connect");
    await vi.advanceTimersByTimeAsync(MACHINE_IDLE_MS);
    expect(sent).toHaveLength(0);
    expect(events).toEqual([
      { type: "idle" },
      { type: "stopResult", stopped: null },
    ]);
  });
});

describe("VS Code 里有操作时告诉后端", () => {
  it("每 30 秒最多一次：先马上报，窗口里又有操作就在窗口结束时补报", async () => {
    noteMachineUse("vscode");
    expect(pings()).toEqual([{ action: "ping", idleMs: 0 }]);

    await vi.advanceTimersByTimeAsync(5_000);
    noteMachineUse("vscode");
    await vi.advanceTimersByTimeAsync(5_000);
    noteMachineUse("vscode");
    expect(pings()).toHaveLength(1);

    // 窗口结束（第 30 秒）补报一次，带上「最后一次操作在 20 秒前」
    await vi.advanceTimersByTimeAsync(PING_EVERY_MS - 10_000);
    expect(pings()).toEqual([
      { action: "ping", idleMs: 0 },
      { action: "ping", idleMs: 20_000 },
    ]);
    await vi.advanceTimersByTimeAsync(PING_EVERY_MS);
    expect(pings()).toHaveLength(2);
  });

  it("开始连接、白板助手跑代码不上报（后端自己记）", () => {
    noteMachineUse("connect");
    noteMachineUse("chat");
    expect(pings()).toHaveLength(0);
  });

  it("只认登记过的 VS Code 发来的消息", async () => {
    const frame = document.createElement("iframe");
    document.body.appendChild(frame);
    const unregister = registerVSCodeFrame(frame);
    const post = (source: MessageEventSource | null, event: string) =>
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { type: "excalidraw-vscode", event },
          source,
        }),
      );

    post(window, "activity");
    expect(pings()).toHaveLength(0);

    post(frame.contentWindow, "ready");
    expect(pings()).toHaveLength(0);

    post(frame.contentWindow, "activity");
    expect(pings()).toHaveLength(1);

    unregister();
    frame.remove();
  });
});
