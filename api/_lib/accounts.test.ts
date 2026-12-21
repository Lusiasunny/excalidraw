/**
 * 第 7、8 条：账号、网页登录、插件的浏览器登录（OAuth 2.1 + PKCE），以及每个账号各看各的白板。
 * Redis 换成内存的；OAuth 按 Claude Code 的走法从头走一遍：注册 → 登录页 → 授权码 → 令牌 → 刷新。
 */
import { createHash, randomBytes } from "node:crypto";

import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";

import {
  MAX_LOGIN_FAILS,
  accountFromRequest,
  hashPassword,
  newPassword,
  putAccount,
  redirectMatches,
  tokenInfo,
  verifyPassword,
} from "./accounts.js";
import { handleAuth } from "./auth-routes.js";
import { scopedStore, storageBoardId } from "./board-scope.js";
import { SERVER_INFO, registerBoardTools } from "./server.js";
import { memoryKv, memoryStore } from "./store.js";

const ORIGIN = "https://board.example";

const setup = async () => {
  const kv = memoryKv();
  for (const [name, password] of [
    ["alice", "alice-pass-1234"],
    ["bob", "bob-pass-5678"],
  ]) {
    await putAccount(kv, {
      name,
      hash: await hashPassword(password),
      created: "2026-12-21T00:00:00Z",
    });
  }
  const call = (
    route: string,
    init: RequestInit & { query?: Record<string, string> } = {},
  ) => {
    const u = new URL(`${ORIGIN}/api/auth`);
    u.searchParams.set("route", route);
    for (const [k, v] of Object.entries(init.query ?? {})) {
      u.searchParams.set(k, v);
    }
    return handleAuth(kv, new Request(u, init));
  };
  return { kv, call };
};

describe("密码", () => {
  it("scrypt 加盐：同一个密码两次哈希不一样，都能验过；错的验不过", async () => {
    const a = await hashPassword("hello-world-1");
    const b = await hashPassword("hello-world-1");
    expect(a).not.toBe(b);
    expect(a.startsWith("scrypt$")).toBe(true);
    expect(await verifyPassword("hello-world-1", a)).toBe(true);
    expect(await verifyPassword("hello-world-2", a)).toBe(false);
  });

  it("随机密码：4 组 4 个字符，没有容易看错的字", () => {
    const p = newPassword();
    expect(p).toMatch(/^[a-z2-9]{4}(-[a-z2-9]{4}){3}$/);
    expect(p).not.toMatch(/[01ilo]/);
  });
});

describe("网页登录", () => {
  it("登录成功发 HttpOnly cookie；带着它 me 认得出是谁；退出后就不认了", async () => {
    const { kv, call } = await setup();
    const res = await call("login", {
      method: "POST",
      body: JSON.stringify({ name: "Alice", password: "alice-pass-1234" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ name: "alice" });
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toMatch(
      /^board_session=[\w-]+; Path=\/; HttpOnly; Secure; SameSite=Lax/,
    );
    const token = cookie.split(";")[0];
    const me = await call("me", { headers: { cookie: token } });
    expect(await me.json()).toEqual({ name: "alice" });
    expect(
      await accountFromRequest(
        kv,
        new Request(ORIGIN, { headers: { cookie: `x=1; ${token}` } }),
      ),
    ).toBe("alice");
    // 服务器只存令牌的哈希
    expect(
      [...kv.data.keys()].some((k) => k.includes(token.split("=")[1])),
    ).toBe(false);
    await call("logout", { method: "POST", headers: { cookie: token } });
    expect((await call("me", { headers: { cookie: token } })).status).toBe(401);
  });

  it("密码不对 401（不说是账号还是密码错）；连错太多次先拒绝", async () => {
    const { call } = await setup();
    const wrong = () =>
      call("login", {
        method: "POST",
        body: JSON.stringify({ name: "alice", password: "nope" }),
      });
    const first = await wrong();
    expect(first.status).toBe(401);
    expect((await first.json()).message).toBe("账号或密码不对");
    for (let i = 1; i < MAX_LOGIN_FAILS; i++) {
      await wrong();
    }
    const locked = await call("login", {
      method: "POST",
      body: JSON.stringify({ name: "alice", password: "alice-pass-1234" }),
    });
    expect(locked.status).toBe(429);
  });

  it("停用的账号登不上，已经登录的也马上失效", async () => {
    const { kv, call } = await setup();
    const res = await call("login", {
      method: "POST",
      body: JSON.stringify({ name: "bob", password: "bob-pass-5678" }),
    });
    const cookie = res.headers.get("set-cookie")!.split(";")[0];
    const bob = JSON.parse((await kv.get("account:bob"))!);
    await putAccount(kv, { ...bob, disabled: true });
    expect((await call("me", { headers: { cookie } })).status).toBe(401);
  });
});

describe("插件的浏览器登录（OAuth 2.1）", () => {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const REDIRECT = "http://localhost:53682/callback";

  const registerAndAuthorize = async (
    call: Awaited<ReturnType<typeof setup>>["call"],
  ) => {
    const reg = await call("register", {
      method: "POST",
      body: JSON.stringify({
        client_name: "Claude Code (board)",
        redirect_uris: [REDIRECT],
      }),
    });
    expect(reg.status).toBe(201);
    const client = await reg.json();
    const params = {
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: REDIRECT,
      state: "st-123",
      code_challenge: challenge,
      code_challenge_method: "S256",
      scope: "board",
      resource: `${ORIGIN}/api/mcp`,
    };
    return { client, params };
  };

  it("元数据：白板 MCP 指向这个登录服务，登录服务给出各个地址", async () => {
    const { call } = await setup();
    const pr = await (await call("resource")).json();
    expect(pr).toMatchObject({
      resource: `${ORIGIN}/api/mcp`,
      authorization_servers: [ORIGIN],
    });
    const as = await (await call("metadata")).json();
    expect(as).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/oauth/authorize`,
      token_endpoint: `${ORIGIN}/oauth/token`,
      registration_endpoint: `${ORIGIN}/oauth/register`,
      code_challenge_methods_supported: ["S256"],
    });
  });

  it("走一遍：登录页 → 输错密码留在页上 → 输对了带授权码跳回 → 换令牌 → 令牌认得出账号 → 刷新", async () => {
    const { kv, call } = await setup();
    const { client, params } = await registerAndAuthorize(call);

    const pageRes = await call("authorize", { query: params });
    expect(pageRes.status).toBe(200);
    expect(pageRes.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'",
    );
    const html = await pageRes.text();
    expect(html).toContain("Claude Code (board)");
    expect(html).toContain('name="password"');

    const post = (password: string) =>
      call("authorize", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          ...params,
          name: "alice",
          password,
        }).toString(),
      });
    const bad = await post("wrong");
    expect(bad.status).toBe(200);
    expect(await bad.text()).toContain("账号或密码不对");

    const ok = await post("alice-pass-1234");
    expect(ok.status).toBe(302);
    const back = new URL(ok.headers.get("location")!);
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get("state")).toBe("st-123");
    const code = back.searchParams.get("code")!;

    const exchange = (extra: Record<string, string>) =>
      call("token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: client.client_id,
          redirect_uri: REDIRECT,
          code,
          ...extra,
        }).toString(),
      });
    // verifier 不对：拒绝（授权码也就用掉了）
    const wrongVerifier = await exchange({
      code_verifier: randomBytes(32).toString("base64url"),
    });
    expect(wrongVerifier.status).toBe(400);
    expect((await wrongVerifier.json()).error).toBe("invalid_grant");

    // 重新拿一个码，用对的 verifier
    const ok2 = await post("alice-pass-1234");
    const code2 = new URL(ok2.headers.get("location")!).searchParams.get(
      "code",
    )!;
    const tokenRes = await call("token", {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client.client_id,
        redirect_uri: REDIRECT,
        code: code2,
        code_verifier: verifier,
      }).toString(),
    });
    expect(tokenRes.status).toBe(200);
    const tokens = await tokenRes.json();
    expect(tokens.token_type).toBe("Bearer");
    expect(await tokenInfo(kv, tokens.access_token)).toMatchObject({
      account: "alice",
      client: "claude",
    });
    // 同一个码不能用第二次
    const again = await call("token", {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client.client_id,
        redirect_uri: REDIRECT,
        code: code2,
        code_verifier: verifier,
      }).toString(),
    });
    expect(again.status).toBe(400);

    // 刷新：换一对新的，旧的刷新令牌作废
    const refresh = (rt: string) =>
      call("token", {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: client.client_id,
          refresh_token: rt,
        }).toString(),
      });
    const r1 = await refresh(tokens.refresh_token);
    expect(r1.status).toBe(200);
    const fresh = await r1.json();
    expect(await tokenInfo(kv, fresh.access_token)).toMatchObject({
      account: "alice",
    });
    expect((await refresh(tokens.refresh_token)).status).toBe(400);
  });

  it("不认识的插件、回调地址对不上：只显示错误页，不跳回去", async () => {
    const { call } = await setup();
    const { params } = await registerAndAuthorize(call);
    const unknown = await call("authorize", {
      query: { ...params, client_id: "c_unknownclient" },
    });
    expect(unknown.status).toBe(400);
    const evil = await call("authorize", {
      query: { ...params, redirect_uri: "https://evil.example/cb" },
    });
    expect(evil.status).toBe(400);
    expect(evil.headers.get("location")).toBeNull();
  });

  it("没有 PKCE：带错误跳回插件", async () => {
    const { call } = await setup();
    const { params } = await registerAndAuthorize(call);
    const res = await call("authorize", {
      query: { ...params, code_challenge_method: "plain" },
    });
    expect(res.status).toBe(302);
    expect(
      new URL(res.headers.get("location")!).searchParams.get("error"),
    ).toBe("invalid_request");
  });

  it("注册只收 https 或本机 http 的回调地址；本机回调不比端口", async () => {
    const { call } = await setup();
    for (const uri of [
      "http://evil.example/cb",
      // eslint-disable-next-line no-script-url
      "javascript:alert(1)",
      "file:///x",
    ]) {
      const res = await call("register", {
        method: "POST",
        body: JSON.stringify({ redirect_uris: [uri] }),
      });
      expect(res.status).toBe(400);
    }
    const client = {
      client_id: "c_x",
      client_name: "x",
      created: "",
      redirect_uris: ["http://127.0.0.1:1234/callback"],
    };
    expect(redirectMatches(client, "http://127.0.0.1:9999/callback")).toBe(
      true,
    );
    expect(redirectMatches(client, "http://127.0.0.1:9999/other")).toBe(false);
    expect(redirectMatches(client, "http://localhost:1234/callback")).toBe(
      false,
    );
  });
});

describe("每个账号各看各的白板（第 8 条）", () => {
  const connect = async (
    store: ReturnType<typeof memoryStore>,
    account: string,
  ) => {
    const server = new McpServer(SERVER_INFO);
    registerBoardTools(server, {
      store,
      client: "test",
      jev: null,
      account,
      owner: "owner",
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const mcp = new Client({ name: "test", version: "1.0.0" });
    await mcp.connect(b);
    return async (name: string, args: Record<string, unknown>) => {
      const res = (await mcp.callTool({ name, arguments: args })) as {
        content: Array<{ text: string }>;
      };
      return JSON.parse(res.content[0].text);
    };
  };

  it("同名白板：alice 写的 bob 看不到、改不了；主人用原来的键（以前的白板都归主人）", async () => {
    const store = memoryStore();
    // 以前就有的白板 main（没有账号的时候写的）
    await store.updateBoard("main", (b) => ({
      ...b,
      items: [
        {
          id: "old",
          type: "text",
          text: "以前的",
          seq: 0,
          x: 0,
          y: 0,
          w: 10,
          h: 10,
        },
      ],
      nextSeq: 1,
    }));
    const alice = await connect(store, "alice");
    const bob = await connect(store, "bob");
    const owner = await connect(store, "owner");

    await alice("board_write", {
      boardId: "main",
      items: [{ id: "a1", type: "box", text: "alice 的" }],
    });
    const seenByBob = await bob("board_read", { boardId: "main" });
    expect(seenByBob.items).toEqual([]);
    expect(seenByBob.boardId).toBe("main");
    await bob("board_clear", { boardId: "main" });

    const seenByAlice = await alice("board_read", { boardId: "main" });
    expect(seenByAlice.items.map((i: { id: string }) => i.id)).toEqual(["a1"]);
    expect(seenByAlice.boardId).toBe("main");

    const seenByOwner = await owner("board_read", { boardId: "main" });
    expect(seenByOwner.items.map((i: { id: string }) => i.id)).toEqual(["old"]);

    expect([...store.boards.keys()].sort()).toEqual([
      "alice.main",
      "bob.main",
      "main",
    ]);
  });

  it("调用记录带账号：主人看得到所有人的，别人只看得到自己的", async () => {
    const store = memoryStore();
    const alice = await connect(store, "alice");
    const bob = await connect(store, "bob");
    const owner = await connect(store, "owner");
    await alice("board_read", { boardId: "x" });
    await bob("board_read", { boardId: "x" });
    await owner("board_read", { boardId: "x" });
    const mine = await bob("runs_recent", {});
    expect(
      mine.records.every((r: { account: string }) => r.account === "bob"),
    ).toBe(true);
    const all = await owner("runs_recent", {});
    expect(
      new Set(all.records.map((r: { account: string }) => r.account)),
    ).toEqual(new Set(["alice", "bob", "owner"]));
  });

  it("存储名：主人不变，别人加前缀；没配主人时一律不变", () => {
    expect(storageBoardId("owner", "main", "owner")).toBe("main");
    expect(storageBoardId("alice", "main", "owner")).toBe("alice.main");
    expect(storageBoardId("alice", "main", null)).toBe("main");
    expect(storageBoardId(null, "main", "owner")).toBe("main");
    const store = memoryStore();
    expect(scopedStore(store, null, "owner")).toBe(store);
  });
});
