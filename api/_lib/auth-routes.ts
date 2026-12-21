/**
 * /api/auth 的各个路由（第 7、8 条）。按 ?route= 分，好看的地址在 vercel.json 里改写过来：
 *
 * 网页登录
 *   POST ?route=login   { name, password } → 发 cookie，200 { name }；错了 401，输错太多 429
 *   POST ?route=logout  清 cookie
 *   GET  ?route=me      200 { name } / 401
 * 插件的浏览器登录（OAuth 2.1，MCP 规范的做法；Claude Code、Codex 自己会走）
 *   GET  /.well-known/oauth-protected-resource[/api/mcp] → ?route=resource   白板 MCP 用哪个登录服务
 *   GET  /.well-known/oauth-authorization-server         → ?route=metadata   登录服务的各个地址
 *   POST /oauth/register  → ?route=register   插件自己注册（回调地址只能是 https 或本机 http）
 *   GET  /oauth/authorize → ?route=authorize  登录页（账号 + 密码）；POST 同一地址：登录成功就带授权码跳回插件
 *   POST /oauth/token     → ?route=token      授权码（要 PKCE）或刷新令牌 → 访问令牌
 *
 * 登录页只认账号密码，不认 cookie（不会被别的网站骗着点一下就授权），也不许被嵌进别的网页。
 */
import {
  LoginError,
  SESSION_COOKIE,
  accountFromRequest,
  checkLogin,
  clientLabel,
  createSession,
  deleteSession,
  getClient,
  issueCode,
  issueTokens,
  pkceMatches,
  readCookie,
  redirectAllowed,
  redirectMatches,
  refreshTokens,
  saveClient,
  sessionCookie,
  takeCode,
} from "./accounts.js";

import type { Kv } from "./store.js";

const NO_STORE = { "Cache-Control": "no-store" };
export const SCOPE = "board";

const json = (
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
) => Response.json(body, { status, headers: { ...NO_STORE, ...headers } });

const oauthError = (error: string, description: string, status = 400) =>
  json({ error, error_description: description }, status);

export const originOf = (request: Request) => new URL(request.url).origin;

// ---------------------------------------------------------------- 网页登录

const login = async (kv: Kv, request: Request) => {
  const body = (await request.json().catch(() => null)) as {
    name?: unknown;
    password?: unknown;
  } | null;
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  try {
    const account = await checkLogin(kv, name.toLowerCase(), password);
    const token = await createSession(kv, account);
    return json({ name: account }, 200, { "Set-Cookie": sessionCookie(token) });
  } catch (error) {
    if (error instanceof LoginError) {
      return json({ error: "bad_login", message: error.message }, error.status);
    }
    throw error;
  }
};

const logout = async (kv: Kv, request: Request) => {
  const token = readCookie(request, SESSION_COOKIE);
  if (token) {
    await deleteSession(kv, token);
  }
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("", 0) });
};

const me = async (kv: Kv, request: Request) => {
  const name = await accountFromRequest(kv, request);
  return name
    ? json({ name })
    : json({ error: "login_required", message: "还没登录" }, 401);
};

// ---------------------------------------------------------------- OAuth 元数据

export const resourceMetadata = (origin: string) => ({
  resource: `${origin}/api/mcp`,
  authorization_servers: [origin],
  scopes_supported: [SCOPE],
  bearer_methods_supported: ["header"],
  resource_name: "Excalidraw 白板 + 云端 VS Code",
});

export const serverMetadata = (origin: string) => ({
  issuer: origin,
  authorization_endpoint: `${origin}/oauth/authorize`,
  token_endpoint: `${origin}/oauth/token`,
  registration_endpoint: `${origin}/oauth/register`,
  response_types_supported: ["code"],
  grant_types_supported: ["authorization_code", "refresh_token"],
  code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["none"],
  scopes_supported: [SCOPE],
});

// ---------------------------------------------------------------- 注册

const register = async (kv: Kv, request: Request) => {
  const body = (await request.json().catch(() => null)) as {
    client_name?: unknown;
    redirect_uris?: unknown;
  } | null;
  const uris = Array.isArray(body?.redirect_uris)
    ? (body!.redirect_uris as unknown[]).filter(
        (u): u is string => typeof u === "string" && u.length <= 500,
      )
    : [];
  if (!uris.length || uris.length > 10 || !uris.every(redirectAllowed)) {
    return oauthError(
      "invalid_redirect_uri",
      "redirect_uris 要给 1–10 个，只能是 https 地址或本机的 http 地址",
    );
  }
  const name =
    typeof body?.client_name === "string" && body.client_name.trim()
      ? body.client_name.trim().slice(0, 100)
      : "MCP 客户端";
  const client = await saveClient(kv, {
    client_name: name,
    redirect_uris: uris,
  });
  return json(
    {
      client_id: client.client_id,
      client_name: client.client_name,
      redirect_uris: client.redirect_uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      client_id_issued_at: Math.floor(Date.parse(client.created) / 1000),
    },
    201,
  );
};

// ---------------------------------------------------------------- 登录页

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[
        c
      ]!),
  );

const PAGE_HEADERS = {
  ...NO_STORE,
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
};

const page = (title: string, inner: string, status = 200) =>
  new Response(
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(
      title,
    )}</title><style>
body{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Segoe UI",sans-serif;background:#f4f5f7;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;color:#1e1e1e}
main{background:#fff;border-radius:12px;box-shadow:0 4px 24px rgba(0,0,0,.08);padding:28px 32px;width:min(360px,90vw)}
h1{font-size:20px;margin:0 0 6px}p{font-size:14px;color:#555;line-height:1.6;margin:6px 0 16px}
label{display:block;font-size:13px;color:#444;margin:12px 0 4px}input{width:100%;box-sizing:border-box;font-size:15px;padding:9px 10px;border:1px solid #ccc;border-radius:8px}
button{margin-top:18px;width:100%;padding:10px;font-size:15px;border:0;border-radius:8px;background:#6965db;color:#fff;cursor:pointer}
.err{color:#c92a2a;background:#fff5f5;border-radius:8px;padding:8px 10px;font-size:13px}.who{font-weight:600;color:#1e1e1e}
</style></head><body><main>${inner}</main></body></html>`,
    { status, headers: PAGE_HEADERS },
  );

const AUTH_PARAMS = [
  "response_type",
  "client_id",
  "redirect_uri",
  "state",
  "code_challenge",
  "code_challenge_method",
  "scope",
  "resource",
] as const;

type AuthParams = Partial<Record<typeof AUTH_PARAMS[number], string>>;

const readParams = (src: URLSearchParams): AuthParams =>
  Object.fromEntries(
    AUTH_PARAMS.flatMap((k) => {
      const v = src.get(k);
      return v !== null ? [[k, v.slice(0, 600)]] : [];
    }),
  );

/** 检查授权请求；client 或回调地址不对就不能跳回去，只能显示错误页 */
const checkAuthRequest = async (kv: Kv, p: AuthParams, origin: string) => {
  const client = p.client_id ? await getClient(kv, p.client_id) : null;
  if (!client) {
    return {
      fatal: "不认识这个插件（client_id 不对或已过期），请在插件里重新连接",
    };
  }
  if (!p.redirect_uri || !redirectMatches(client, p.redirect_uri)) {
    return { fatal: "回调地址和插件注册时的不一样，不能继续" };
  }
  if (p.response_type !== "code") {
    return { client, redirectError: "unsupported_response_type" };
  }
  if (!p.code_challenge || p.code_challenge_method !== "S256") {
    return { client, redirectError: "invalid_request" };
  }
  if (
    p.resource &&
    p.resource !== `${origin}/api/mcp` &&
    p.resource !== origin
  ) {
    return { client, redirectError: "invalid_target" };
  }
  return { client };
};

const backTo = (
  redirectUri: string,
  params: Record<string, string | undefined>,
) => {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) {
      u.searchParams.set(k, v);
    }
  }
  return new Response(null, {
    status: 302,
    headers: { ...NO_STORE, Location: u.toString() },
  });
};

const loginForm = (
  clientName: string,
  p: AuthParams,
  error?: string,
  name = "",
) =>
  page(
    "登录白板",
    `<h1>登录白板</h1><p><span class="who">${esc(
      clientName,
    )}</span> 想用你的账号读写白板、在云端 VS Code 里写代码和运行。登录后会自动回到插件。</p>${
      error ? `<div class="err">${esc(error)}</div>` : ""
    }<form method="post" autocomplete="on">${AUTH_PARAMS.map((k) =>
      p[k] !== undefined
        ? `<input type="hidden" name="${k}" value="${esc(p[k]!)}">`
        : "",
    ).join(
      "",
    )}<label for="n">账号</label><input id="n" name="name" value="${esc(
      name,
    )}" autocomplete="username" autocapitalize="off" required autofocus><label for="pw">密码</label><input id="pw" name="password" type="password" autocomplete="current-password" required><button type="submit">登录并授权</button></form>`,
  );

const authorize = async (kv: Kv, request: Request) => {
  const origin = originOf(request);
  const isPost = request.method === "POST";
  const form = isPost
    ? new URLSearchParams(await request.text())
    : new URL(request.url).searchParams;
  const p = readParams(form);
  const check = await checkAuthRequest(kv, p, origin);
  if ("fatal" in check) {
    return page(
      "没法登录",
      `<h1>没法登录</h1><p>${esc(check.fatal!)}</p>`,
      400,
    );
  }
  if (check.redirectError) {
    return backTo(p.redirect_uri!, {
      error: check.redirectError,
      state: p.state,
      iss: origin,
    });
  }
  if (!isPost) {
    return loginForm(check.client!.client_name, p);
  }
  const name = (form.get("name") ?? "").trim().toLowerCase().slice(0, 40);
  const password = (form.get("password") ?? "").slice(0, 200);
  let account: string;
  try {
    account = await checkLogin(kv, name, password);
  } catch (error) {
    if (error instanceof LoginError) {
      return loginForm(check.client!.client_name, p, error.message, name);
    }
    throw error;
  }
  const code = await issueCode(kv, {
    clientId: check.client!.client_id,
    redirectUri: p.redirect_uri!,
    challenge: p.code_challenge!,
    account,
    scope: SCOPE,
  });
  console.info(
    `[auth] authorized ${account} for ${clientLabel(
      check.client!.client_name,
    )}`,
  );
  return backTo(p.redirect_uri!, { code, state: p.state, iss: origin });
};

// ---------------------------------------------------------------- 发令牌

const token = async (kv: Kv, request: Request) => {
  const form = new URLSearchParams(await request.text());
  const grant = form.get("grant_type");
  const clientId = form.get("client_id") ?? "";
  const client = await getClient(kv, clientId);
  if (!client) {
    return oauthError("invalid_client", "不认识这个 client_id", 401);
  }
  if (grant === "authorization_code") {
    const data = await takeCode(kv, form.get("code") ?? "");
    if (
      !data ||
      data.clientId !== clientId ||
      data.redirectUri !== form.get("redirect_uri")
    ) {
      return oauthError("invalid_grant", "授权码不对、已用过或已过期");
    }
    if (!pkceMatches(form.get("code_verifier") ?? "", data.challenge)) {
      return oauthError("invalid_grant", "code_verifier 对不上");
    }
    return json(
      await issueTokens(kv, {
        account: data.account,
        client: clientLabel(client.client_name),
        clientId,
        scope: data.scope,
      }),
    );
  }
  if (grant === "refresh_token") {
    const tokens = await refreshTokens(
      kv,
      form.get("refresh_token") ?? "",
      clientId,
    );
    return tokens
      ? json(tokens)
      : oauthError("invalid_grant", "刷新令牌不对、已用过或已过期");
  }
  return oauthError(
    "unsupported_grant_type",
    "只支持 authorization_code 和 refresh_token",
  );
};

// ---------------------------------------------------------------- 分发

export const handleAuth = async (kv: Kv, request: Request) => {
  const route = new URL(request.url).searchParams.get("route") ?? "";
  const method = request.method;
  const origin = originOf(request);
  if (route === "resource" && method === "GET") {
    return json(resourceMetadata(origin), 200, {
      "Cache-Control": "max-age=300",
    });
  }
  if (route === "metadata" && method === "GET") {
    return json(serverMetadata(origin), 200, {
      "Cache-Control": "max-age=300",
    });
  }
  if (route === "login" && method === "POST") {
    return login(kv, request);
  }
  if (route === "logout" && method === "POST") {
    return logout(kv, request);
  }
  if (route === "me" && method === "GET") {
    return me(kv, request);
  }
  if (route === "register" && method === "POST") {
    return register(kv, request);
  }
  if (route === "authorize" && (method === "GET" || method === "POST")) {
    return authorize(kv, request);
  }
  if (route === "token" && method === "POST") {
    return token(kv, request);
  }
  return json({ error: "not_found", message: "没有这个地址" }, 404);
};
