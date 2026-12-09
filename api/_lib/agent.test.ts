/**
 * 对话框：模型换成假的（按顺序返回预设回复），白板用内存存储。
 * 测口令（默认关门、不对 401）、工具循环、推送事件的顺序、纯文本回复、调用记录里的客户端名。
 */
import { plainText, runDialog, systemPrompt } from "./agent.js";
import { memoryStore } from "./store.js";

import type { AgentEvent } from "./agent.js";

const reply = (message: unknown) =>
  new Response(JSON.stringify({ choices: [{ message }] }), { status: 200 });

const fakeModel = (...messages: unknown[]) => {
  const calls: any[] = [];
  const impl = (async (_url: string, init: RequestInit) => {
    calls.push(JSON.parse(String(init.body)));
    const next = messages.shift();
    return next instanceof Response ? next : reply(next);
  }) as unknown as typeof fetch;
  return { impl, calls };
};

describe("runDialog", () => {
  it("runs the tool loop, pushes board versions, and returns plain text", async () => {
    const store = memoryStore();
    const model = fakeModel(
      {
        content: null,
        tool_calls: [
          {
            id: "c1",
            type: "function",
            function: {
              name: "board_write",
              // 不带 boardId：对话框会补上旁边这块白板的 id
              arguments: JSON.stringify({
                items: [
                  { id: "a", type: "box", text: "用户" },
                  { id: "b", type: "box", text: "Agent" },
                  {
                    id: "ab",
                    type: "arrow",
                    from: "a",
                    to: "b",
                    label: "提问",
                  },
                ],
              }),
            },
          },
        ],
      },
      { content: "**好了**，我在白板上画了 `2` 个方框。" },
    );
    const events: AgentEvent[] = [];
    await runDialog({
      boardId: "main",
      messages: [{ role: "user", content: "画一个用户向 agent 提问的图" }],
      emit: (e) => events.push(e),
      token: async () => "test-token",
      deadline: Date.now() + 30_000,
      store,
      fetchImpl: model.impl,
    });

    expect(events.map((e) => e.type)).toEqual([
      "step",
      "board",
      "text",
      "done",
    ]);
    expect(events[0]).toMatchObject({
      type: "step",
      tool: "board_write",
      ok: true,
    });
    expect(events[1]).toMatchObject({ type: "board", version: 1 });
    expect(events[2]).toMatchObject({
      type: "text",
      text: "好了，我在白板上画了 2 个方框。",
    });
    expect((await store.readBoard("main")).items).toHaveLength(3);

    // 第一轮的提示词里已经有白板摘要和全部工具；第二轮带上了工具结果
    expect(model.calls[0].messages[0].content).toContain("（空白板）");
    expect(model.calls[0].tools.map((t: any) => t.function.name)).toContain(
      "board_write",
    );
    expect(model.calls[1].messages.at(-1)).toMatchObject({
      role: "tool",
      tool_call_id: "c1",
    });

    const runs = await store.recentRuns({});
    expect(runs.map((r) => [r.tool, r.client, r.outcome])).toEqual([
      ["board_write", "dialog", "ok"],
    ]);
  });

  it("feeds tool errors back to the model instead of failing", async () => {
    const store = memoryStore();
    const model = fakeModel(
      {
        content: null,
        tool_calls: [
          {
            id: "c1",
            type: "function",
            function: {
              name: "board_write",
              arguments: JSON.stringify({
                items: [{ id: "x", type: "arrow", from: "a", to: "nope" }],
              }),
            },
          },
        ],
      },
      { content: "箭头两端的条目还不存在，没有写入。" },
    );
    const events: AgentEvent[] = [];
    await runDialog({
      boardId: "b2",
      messages: [{ role: "user", content: "连一条箭头" }],
      emit: (e) => events.push(e),
      token: async () => "t",
      deadline: Date.now() + 30_000,
      store,
      fetchImpl: model.impl,
    });
    expect(events[0]).toMatchObject({ type: "step", ok: false });
    expect(events.map((e) => e.type)).toEqual(["step", "text", "done"]);
    expect(model.calls[1].messages.at(-1).content).toContain("nope");
  });

  it("explains gateway credit errors", async () => {
    const model = fakeModel(
      new Response('{"error":{"type":"customer_verification_required"}}', {
        status: 403,
      }),
    );
    await expect(
      runDialog({
        boardId: "b3",
        messages: [{ role: "user", content: "hi" }],
        emit: () => undefined,
        token: async () => "t",
        deadline: Date.now() + 30_000,
        store: memoryStore(),
        fetchImpl: model.impl,
      }),
    ).rejects.toThrow("绑定银行卡");
  });

  it("strips markdown and puts the board summary in the prompt", () => {
    expect(plainText("## 标题\n- **一**\n- `二`")).toBe("标题\n一\n二");
    expect(systemPrompt("main", 'a box "A" @(0,0)')).toContain('a box "A"');
  });
});

describe("/api/chat gatekeeping", () => {
  const body = (password: string) =>
    new Request("https://example.test/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        password,
        boardId: "main",
        messages: [{ role: "user", content: "hi" }],
      }),
    });

  afterEach(() => {
    delete process.env.CHAT_PASSWORD;
    delete process.env.VSCODE_ACCESS_KEY;
  });

  it("is closed when no password is configured", async () => {
    const { POST } = await import("../chat.js");
    expect((await POST(body("anything"))).status).toBe(503);
  });

  it("401 on a wrong password, 400 on a bad body", async () => {
    process.env.VSCODE_ACCESS_KEY = "the-right-access-key";
    const { POST } = await import("../chat.js");
    expect((await POST(body("wrong"))).status).toBe(401);
    expect((await POST(body(""))).status).toBe(401);
    const bad = new Request("https://example.test/api/chat", {
      method: "POST",
      body: "{",
    });
    expect((await POST(bad)).status).toBe(400);
  });
});
