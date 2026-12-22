/**
 * 对话框：模型换成假的（按顺序返回预设回复），白板用内存存储。
 * 测口令（默认关门、不对 401）、工具循环、推送事件的顺序、纯文本回复、调用记录里的客户端名。
 */
import {
  DEFAULT_MODEL,
  GATEWAY_URL,
  NO_TOOL_NUDGE,
  SAME_FAILED_CALL,
  claimsBoardChange,
  modelConfig,
  modelList,
  plainText,
  runDialog,
  systemPrompt,
} from "./agent.js";
import { memoryStore } from "./store.js";

import type { AgentEvent } from "./agent.js";

// 第 7 条：/api/chat 要登录。带 cookie board_session=ok 就算登录了（不连 Redis）
vi.mock("./accounts.js", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./accounts.js")>();
  return {
    ...mod,
    accountFromRequest: vi.fn(async (_kv: unknown, req: Request) =>
      req.headers.get("cookie") === "board_session=ok" ? "tester" : null,
    ),
  };
});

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

  const writeCall = (id: string, items: unknown[]) => ({
    content: null,
    tool_calls: [
      {
        id,
        type: "function",
        function: { name: "board_write", arguments: JSON.stringify({ items }) },
      },
    ],
  });

  it("reminds the model once when it claims a change without calling a tool (12-22)", async () => {
    const store = memoryStore();
    const fig = {
      id: "fig-x-plus5",
      type: "figure",
      program: "坐标系 x=-3..3 y=0..9\n直线 y=x+5 x=-3..3",
    };
    const model = fakeModel(
      { content: "已在白板上新增了 y = x + 5 在 -3 到 3 的图像。" },
      writeCall("c1", [fig]),
      { content: "已在白板上新增了 y = x + 5 的图像。" },
    );
    const events: AgentEvent[] = [];
    await runDialog({
      boardId: "l2-nudge",
      messages: [{ role: "user", content: "新增y=x+5 在 -3 到 3 的图像" }],
      emit: (e) => events.push(e),
      token: async () => "t",
      deadline: Date.now() + 30_000,
      store,
      fetchImpl: model.impl,
    });
    expect(model.calls).toHaveLength(3);
    expect(model.calls[1].messages.at(-1)).toEqual({
      role: "user",
      content: NO_TOOL_NUDGE,
    });
    expect(events.map((e) => e.type)).toEqual([
      "step",
      "board",
      "text",
      "done",
    ]);
    expect((await store.readBoard("l2-nudge")).items.map((i) => i.id)).toEqual([
      "fig-x-plus5",
    ]);
  });

  it("reminds only once, and not when a tool already ran or nothing is claimed", async () => {
    const twice = fakeModel(
      { content: "已经画好了。" },
      { content: "已经画好了。" },
    );
    const events: AgentEvent[] = [];
    await runDialog({
      boardId: "l2-nudge2",
      messages: [{ role: "user", content: "画个图" }],
      emit: (e) => events.push(e),
      token: async () => "t",
      deadline: Date.now() + 30_000,
      store: memoryStore(),
      fetchImpl: twice.impl,
    });
    expect(twice.calls).toHaveLength(2);
    expect(events.find((e) => e.type === "text")).toMatchObject({
      text: "已经画好了。",
    });

    expect(claimsBoardChange("已在白板上更新了 y = x² + 5 的图像。")).toBe(
      true,
    );
    expect(claimsBoardChange("箭头两端的条目还不存在，没有写入。")).toBe(false);
    expect(claimsBoardChange("你好，我能帮你在白板上画图。")).toBe(false);
  });

  it("does not resubmit a call that already failed with the same arguments (12-22)", async () => {
    const store = memoryStore();
    const bad = [{ id: "circuit", type: "figure", program: "画一个电路" }];
    const model = fakeModel(
      writeCall("c1", bad),
      writeCall("c2", bad),
      writeCall("c3", bad),
      { content: "不该走到这里" },
    );
    const events: AgentEvent[] = [];
    await runDialog({
      boardId: "l2-repeat",
      messages: [{ role: "user", content: "画一个串联电路" }],
      emit: (e) => events.push(e),
      token: async () => "t",
      deadline: Date.now() + 30_000,
      store,
      fetchImpl: model.impl,
    });
    // 第一次真的执行（失败），后两次原样重交不执行；第三次就停下告诉用户
    expect(model.calls).toHaveLength(3);
    expect(model.calls[2].messages.at(-1).content).toBe(SAME_FAILED_CALL);
    expect(events.map((e) => e.type)).toEqual([
      "step",
      "step",
      "step",
      "text",
      "done",
    ]);
    const text = events.find((e) => e.type === "text") as { text: string };
    expect(text.text).toContain("没做成");
    expect(text.text).toContain("circuit（figure）的图程序要改");
    const runs = await store.recentRuns({});
    expect(runs.map((r) => [r.tool, r.outcome])).toEqual([
      ["board_write", "error"],
    ]);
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
  const body = (loggedIn: boolean, raw?: string) =>
    new Request("https://example.test/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(loggedIn ? { cookie: "board_session=ok" } : {}),
      },
      body:
        raw ??
        JSON.stringify({
          boardId: "main",
          messages: [{ role: "user", content: "hi" }],
        }),
    });

  it("401 when not logged in (the old access password no longer works), 400 on a bad body", async () => {
    const { POST } = await import("../chat.js");
    expect((await POST(body(false))).status).toBe(401);
    const old = new Request("https://example.test/api/chat", {
      method: "POST",
      body: JSON.stringify({
        password: "old-access-key",
        boardId: "main",
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    expect((await POST(old)).status).toBe(401);
    expect((await POST(body(true, "{"))).status).toBe(400);
  });

  it("refuses to run when MODEL_EXTRA_BODY is not a JSON object", async () => {
    process.env.MODEL_EXTRA_BODY = "{thinking: off}";
    try {
      const { POST } = await import("../chat.js");
      const res = await POST(body(true));
      expect(res.status).toBe(503);
      expect((await res.json()).error).toBe("model_not_configured");
    } finally {
      delete process.env.MODEL_EXTRA_BODY;
    }
  });

  it("refuses to run when a model URL is set without its key", async () => {
    process.env.MODEL_BASE_URL = "https://models.example/v1";
    try {
      const { POST } = await import("../chat.js");
      const res = await POST(body(true));
      expect(res.status).toBe(503);
      expect((await res.json()).error).toBe("model_not_configured");
    } finally {
      delete process.env.MODEL_BASE_URL;
    }
  });
});

describe("modelConfig", () => {
  const oidc = async () => "oidc-token";

  it("defaults to AI Gateway with the API key, else the OIDC token", async () => {
    const withKey = modelConfig({ AI_GATEWAY_API_KEY: "gw" }, oidc)!;
    expect(withKey.url).toBe(GATEWAY_URL);
    expect(await withKey.token()).toBe("gw");
    expect(await modelConfig({}, oidc)!.token()).toBe("oidc-token");
  });

  it("uses another OpenAI-compatible service only with its own key, never the OIDC token", async () => {
    const other = modelConfig(
      {
        MODEL_BASE_URL: "https://open.bigmodel.cn/api/paas/v4/",
        MODEL_API_KEY: "k",
      },
      oidc,
    )!;
    expect(other.url).toBe(
      "https://open.bigmodel.cn/api/paas/v4/chat/completions",
    );
    expect(await other.token()).toBe("k");
    expect(
      modelConfig({ MODEL_BASE_URL: "https://x.example/v1" }, oidc),
    ).toBeNull();
  });

  it("sends the dialog to the configured URL", async () => {
    const urls: string[] = [];
    const impl = (async (url: string) => {
      urls.push(url);
      return reply({ content: "好了" });
    }) as unknown as typeof fetch;
    await runDialog({
      boardId: "b9",
      messages: [{ role: "user", content: "hi" }],
      emit: () => undefined,
      url: "https://models.example/v1/chat/completions",
      token: async () => "k",
      deadline: Date.now() + 30_000,
      store: memoryStore(),
      fetchImpl: impl,
    });
    expect(urls).toEqual(["https://models.example/v1/chat/completions"]);
  });

  it("retries a 429 while there is time, then gives up with a readable error", async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const busy = () =>
        new Response('{"error":{"code":"1305"}}', {
          status: 429,
          headers: { "retry-after": "1" },
        });
      const impl = (async () => {
        calls++;
        return calls < 3 ? busy() : reply({ content: "好了" });
      }) as unknown as typeof fetch;
      const events: AgentEvent[] = [];
      const run = runDialog({
        boardId: "b11",
        messages: [{ role: "user", content: "hi" }],
        emit: (e) => events.push(e),
        token: async () => "k",
        deadline: Date.now() + 60_000,
        store: memoryStore(),
        fetchImpl: impl,
      });
      await vi.runAllTimersAsync();
      await run;
      expect(calls).toBe(3);
      expect(events.find((e) => e.type === "text")).toMatchObject({
        text: "好了",
      });

      // 一直 429：试满两次就报错，不无限重试
      calls = -100;
      const run2 = runDialog({
        boardId: "b12",
        messages: [{ role: "user", content: "hi" }],
        emit: () => undefined,
        token: async () => "k",
        deadline: Date.now() + 60_000,
        store: memoryStore(),
        fetchImpl: (async () => {
          calls++;
          return busy();
        }) as unknown as typeof fetch,
      });
      const settled = run2.catch((e) => e);
      await vi.runAllTimersAsync();
      expect((await settled).message).toBe("模型请求太频繁，稍后再试");
      expect(calls).toBe(-97);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops politely instead of failing when the model is busy after tools already ran", async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const impl = (async () => {
        calls++;
        if (calls === 1) {
          return reply({
            tool_calls: [
              {
                id: "c1",
                type: "function",
                function: {
                  name: "board_write",
                  arguments: JSON.stringify({
                    items: [{ id: "h", type: "heading", text: "标题" }],
                  }),
                },
              },
            ],
          });
        }
        return new Response("{}", { status: 429 });
      }) as unknown as typeof fetch;
      const events: AgentEvent[] = [];
      const store = memoryStore();
      const run = runDialog({
        boardId: "b14",
        messages: [{ role: "user", content: "hi" }],
        emit: (e) => events.push(e),
        token: async () => "k",
        deadline: Date.now() + 60_000,
        store,
        fetchImpl: impl,
      });
      await vi.runAllTimersAsync();
      await run;
      expect(events.map((e) => e.type)).toEqual([
        "step",
        "board",
        "text",
        "done",
      ]);
      expect(events.find((e) => e.type === "text")).toMatchObject({
        text: expect.stringContaining("太忙"),
      });
      expect((await store.readBoard("b14"))?.items).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("switches to the next model on a 429 without waiting, and stays on it", async () => {
    const sent: string[] = [];
    let first = true;
    const impl = (async (_url: string, init: RequestInit) => {
      const { model } = JSON.parse(String(init.body));
      sent.push(model);
      if (model === "fast") {
        return new Response("{}", { status: 429 });
      }
      if (first) {
        first = false;
        return reply({
          tool_calls: [
            {
              id: "c1",
              type: "function",
              function: { name: "board_read", arguments: "{}" },
            },
          ],
        });
      }
      return reply({ content: "好了" });
    }) as unknown as typeof fetch;
    const events: AgentEvent[] = [];
    const t0 = Date.now();
    await runDialog({
      boardId: "b13",
      messages: [{ role: "user", content: "hi" }],
      emit: (e) => events.push(e),
      token: async () => "k",
      deadline: Date.now() + 30_000,
      model: " fast , steady ",
      store: memoryStore(),
      fetchImpl: impl,
    });
    // 第一轮 fast 429 → 立刻换 steady；第二轮直接用 steady，不再回头试 fast
    expect(sent).toEqual(["fast", "steady", "steady"]);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(events.find((e) => e.type === "done")).toMatchObject({
      model: "steady",
    });
    expect(modelList(undefined)).toEqual([DEFAULT_MODEL]);
    expect(modelList(" , ")).toEqual([DEFAULT_MODEL]);
  });

  // 超时：fetch 被 AbortSignal.timeout 取消时，抛的是名为 TimeoutError 的错误
  const timedOut = () =>
    Promise.reject(new DOMException("timed out", "TimeoutError"));
  // Response 的内容只能读一次：每次要新的
  const writeHeading = () =>
    reply({
      tool_calls: [
        {
          id: "c1",
          type: "function",
          function: {
            name: "board_write",
            arguments: JSON.stringify({
              items: [{ id: "h", type: "heading", text: "标题" }],
            }),
          },
        },
      ],
    });

  it("switches to the next model when one times out before any tool ran", async () => {
    const sent: string[] = [];
    const answers = [writeHeading(), reply({ content: "好了" })];
    const impl = (async (_url: string, init: RequestInit) => {
      const { model } = JSON.parse(String(init.body));
      sent.push(model);
      return model === "slow" ? timedOut() : answers.shift();
    }) as unknown as typeof fetch;
    const events: AgentEvent[] = [];
    await runDialog({
      boardId: "b15",
      messages: [{ role: "user", content: "hi" }],
      emit: (e) => events.push(e),
      token: async () => "k",
      deadline: Date.now() + 60_000,
      model: "slow,steady",
      store: memoryStore(),
      fetchImpl: impl,
    });
    expect(sent).toEqual(["slow", "steady", "steady"]);
    expect(events.find((e) => e.type === "done")).toMatchObject({
      model: "steady",
    });
    expect(events.find((e) => e.type === "text")).toMatchObject({
      text: "好了",
    });
  });

  it("stops politely when the model times out after tools already ran", async () => {
    const sent: string[] = [];
    const impl = (async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)).model);
      return sent.length === 1 ? writeHeading() : timedOut();
    }) as unknown as typeof fetch;
    const events: AgentEvent[] = [];
    const store = memoryStore();
    await runDialog({
      boardId: "b16",
      messages: [{ role: "user", content: "hi" }],
      emit: (e) => events.push(e),
      token: async () => "k",
      deadline: Date.now() + 60_000,
      model: "paid,free",
      store,
      fetchImpl: impl,
    });
    // 白板已经改好：不再换模型多等一轮，直接说明
    expect(sent).toEqual(["paid", "paid"]);
    expect(events.map((e) => e.type)).toEqual([
      "step",
      "board",
      "text",
      "done",
    ]);
    expect(events.find((e) => e.type === "text")).toMatchObject({
      text: expect.stringContaining("太慢"),
    });
    expect((await store.readBoard("b16"))?.items).toHaveLength(1);
  });

  it("still reports a timeout when the last model times out before any tool ran", async () => {
    await expect(
      runDialog({
        boardId: "b17",
        messages: [{ role: "user", content: "hi" }],
        emit: () => undefined,
        token: async () => "k",
        deadline: Date.now() + 60_000,
        model: "only",
        store: memoryStore(),
        fetchImpl: timedOut as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("reads MODEL_EXTRA_BODY and refuses one that is not a JSON object", () => {
    expect(
      modelConfig(
        {
          AI_GATEWAY_API_KEY: "gw",
          MODEL_EXTRA_BODY: '{"thinking":{"type":"disabled"}}',
        },
        oidc,
      )!.extra,
    ).toEqual({ thinking: { type: "disabled" } });
    expect(modelConfig({ AI_GATEWAY_API_KEY: "gw" }, oidc)!.extra).toEqual({});
    for (const bad of ["{", "[1]", "3", "null"]) {
      expect(
        modelConfig({ AI_GATEWAY_API_KEY: "gw", MODEL_EXTRA_BODY: bad }, oidc),
      ).toBeNull();
    }
  });

  it("merges the extra fields into every request without overriding the core ones", async () => {
    const bodies: any[] = [];
    const impl = (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return reply({ content: "好了" });
    }) as unknown as typeof fetch;
    await runDialog({
      boardId: "b10",
      messages: [{ role: "user", content: "hi" }],
      emit: () => undefined,
      token: async () => "k",
      extra: { thinking: { type: "disabled" }, model: "other", messages: [] },
      deadline: Date.now() + 30_000,
      model: "glm-4.5-flash",
      store: memoryStore(),
      fetchImpl: impl,
    });
    expect(bodies[0].thinking).toEqual({ type: "disabled" });
    expect(bodies[0].model).toBe("glm-4.5-flash");
    expect(bodies[0].messages.length).toBeGreaterThan(1);
  });
});
