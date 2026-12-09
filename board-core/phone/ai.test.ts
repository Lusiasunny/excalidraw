/**
 * 模型客户端：请求的样子、答案的解析、出错时的提示（不能带出密钥）。全部用假的 fetch，不联网。
 */
import { chatClient, jevClient } from "./ai.js";

const KEY = "test-key-do-not-leak";

const fakeFetch = (status: number, body: unknown) => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  };
  return { impl, calls };
};

describe("jevClient", () => {
  it("asks all questions in one request and parses the answers", async () => {
    const { impl, calls } = fakeFetch(200, {
      answers: {
        role: { type: "choice", choice: "step", confidence: 0.9 },
        loop: { type: "noul", noul: 0.8, confidence: 0.7 },
        weight: { type: "score", score: 1.6, confidence: 0.5 },
      },
      usage: { input_tokens: 120 },
    });
    const ask = jevClient({ key: KEY, fetchImpl: impl });
    const { answers, stats } = await ask(
      { text: "1. 收到任务" },
      {
        role: {
          type: "choice",
          instructions: "这一块是什么",
          criteria: { step: "流程里的一步", title: "标题" },
        },
        loop: { type: "noul", instructions: "有回环吗" },
        weight: {
          type: "score",
          instructions: "多重要",
          criteria: ["次要", "正常", "突出"],
        },
      },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(
      "https://ai-gateway.vercel.sh/typesafe/v1/systemone",
    );
    expect(
      (calls[0].init.headers as Record<string, string>).Authorization,
    ).toBe(`Bearer ${KEY}`);
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.model).toBe("typesafe-ai/jev");
    expect(Object.keys(body.questions)).toEqual(["role", "loop", "weight"]);
    expect(answers.role.choice).toBe("step");
    expect(answers.loop.noul).toBe(0.8);
    expect(answers.weight.score).toBe(1.6);
    expect(stats.inputTokens).toBe(120);
    expect(stats.cached).toBe(false);
  });

  it("can talk to TypeSafe directly", async () => {
    const { impl, calls } = fakeFetch(200, {
      answers: { q: { type: "noul", noul: 0.1 } },
    });
    await jevClient({
      key: KEY,
      base: "https://api.typesafe.ai/",
      model: "jev-latest",
      fetchImpl: impl,
    })("s", { q: { type: "noul", instructions: "?" } });
    expect(calls[0].url).toBe("https://api.typesafe.ai/v1/systemone");
    expect(JSON.parse(String(calls[0].init.body)).model).toBe("jev-latest");
  });

  it("explains errors without leaking the key", async () => {
    const { impl } = fakeFetch(402, {
      error: { type: "insufficient_funds", message: "no credits" },
    });
    const err = await jevClient({ key: KEY, fetchImpl: impl })("s", {
      q: { type: "noul", instructions: "?" },
    }).catch((e: Error) => e);
    expect(String(err)).toContain("402");
    expect(String(err)).toContain("余额不足");
    expect(String(err)).not.toContain(KEY);
  });

  it("refuses an answer set with a missing question", async () => {
    const { impl } = fakeFetch(200, { answers: {} });
    await expect(
      jevClient({ key: KEY, fetchImpl: impl })("s", {
        q: { type: "noul", instructions: "?" },
      }),
    ).rejects.toThrow("没有回答「q」");
  });
});

describe("chatClient", () => {
  it("sends temperature 0 and JSON mode, returns the text and usage", async () => {
    const { impl, calls } = fakeFetch(200, {
      choices: [{ message: { content: '{"rows":[]}' } }],
      usage: { prompt_tokens: 300, completion_tokens: 40, cost: 0.0004 },
    });
    const ask = chatClient({ key: KEY, model: "m/x", fetchImpl: impl });
    const { text, stats } = await ask([{ role: "user", content: "排一下" }], {
      json: true,
      maxTokens: 500,
    });
    expect(calls[0].url).toBe(
      "https://ai-gateway.vercel.sh/v1/chat/completions",
    );
    const body = JSON.parse(String(calls[0].init.body));
    expect(body).toMatchObject({
      model: "m/x",
      temperature: 0,
      max_tokens: 500,
      response_format: { type: "json_object" },
    });
    expect(text).toBe('{"rows":[]}');
    expect(stats).toMatchObject({
      inputTokens: 300,
      outputTokens: 40,
      cost: 0.0004,
    });
  });

  it("merges extra fields without overriding the core ones", async () => {
    const { impl, calls } = fakeFetch(200, {
      choices: [{ message: { content: "ok" } }],
    });
    await chatClient({
      key: KEY,
      base: "https://open.bigmodel.cn/api/paas/v4",
      model: "glm-4.5-flash",
      extra: { thinking: { type: "disabled" }, model: "other", temperature: 1 },
      fetchImpl: impl,
    })([{ role: "user", content: "hi" }]);
    expect(calls[0].url).toBe(
      "https://open.bigmodel.cn/api/paas/v4/chat/completions",
    );
    expect(JSON.parse(String(calls[0].init.body))).toMatchObject({
      thinking: { type: "disabled" },
      model: "glm-4.5-flash",
      temperature: 0,
    });
  });

  it("maps a 401 to a readable message", async () => {
    const { impl } = fakeFetch(401, { error: "bad key" });
    await expect(
      chatClient({ key: KEY, model: "m/x", fetchImpl: impl })([
        { role: "user", content: "hi" },
      ]),
    ).rejects.toThrow("密钥不对");
  });
});
