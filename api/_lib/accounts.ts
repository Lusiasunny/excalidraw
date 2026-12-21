/**
 * 第 7、8 条：账号、网页登录、MCP 插件的浏览器登录（OAuth 2.1）。
 *
 * - 账号只能由白板主人用脚本建（scripts/accounts.mjs），不开放注册。
 *   account:{名字} = { name, hash, created, disabled? }；密码用 scrypt 加盐哈希，不存明文。
 * - 网页登录：POST /api/auth?route=login 成功后发 HttpOnly 的 cookie（board_session），30 天。
 *   session:{令牌的 sha256} = { name }。服务器只存令牌的哈希，Redis 泄露也拿不到能用的令牌。
 *   对话框、VS Code、看白板都认这个 cookie（以前的访问口令不再管用）。
 * - 插件登录（OAuth 2.1 + PKCE，客户端自己注册）：
 *   oauth:client:{client_id}  客户端（名字、回调地址），自动注册，一年
 *   oauth:code:{code}         授权码，10 分钟、用一次
 *   oauth:at:{sha256}         访问令牌 → 账号、客户端，30 天
 *   oauth:rt:{sha256}         刷新令牌，180 天；刷新时换新的，旧的作废
 * - 连续输错密码：loginfail:{名字} 15 分钟内 10 次就先拒绝，防止猜密码。
 *
 * 白板主人：环境变量 BOARD_OWNER（账号名）。以前的白板、以前的 MCP 钥匙都算主人的（见 board-scope.ts）。
 */
import {
  createHash,
  randomBytes,
  scrypt as scryptCb,
  timingSafeEqual,
} from "node:crypto";

import type { Kv } from "./store.js";

export const ACCOUNT_NAME = /^[a-z][a-z0-9_-]{1,31}$/;
export const SESSION_COOKIE = "board_session";
export const SESSION_TTL_SEC = 30 * 86_400;
export const ACCESS_TTL_SEC = 30 * 86_400;
export const REFRESH_TTL_SEC = 180 * 86_400;
const CODE_TTL_SEC = 600;
const CLIENT_TTL_SEC = 365 * 86_400;
const FAIL_WINDOW_SEC = 900;
export const MAX_LOGIN_FAILS = 10;

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };

const scrypt = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) =>
    scryptCb(
      password,
      salt,
      SCRYPT.keylen,
      { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p },
      (err, key) => (err ? reject(err) : resolve(key)),
    ),
  );

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const b64url = (b: Buffer) => b.toString("base64url");
export const newToken = (bytes = 32) => b64url(randomBytes(bytes));

/** "scrypt$N$r$p$盐$哈希"（盐和哈希都是 base64url） */
export const hashPassword = async (password: string) => {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${b64url(salt)}$${b64url(
    key,
  )}`;
};

export const verifyPassword = async (password: string, stored: string) => {
  const [kind, n, r, p, salt, hash] = stored.split("$");
  if (kind !== "scrypt" || !salt || !hash) {
    return false;
  }
  const expected = Buffer.from(hash, "base64url");
  const key = await new Promise<Buffer>((resolve, reject) =>
    scryptCb(
      password,
      Buffer.from(salt, "base64url"),
      expected.length,
      { N: Number(n), r: Number(r), p: Number(p) },
      (err, k) => (err ? reject(err) : resolve(k)),
    ),
  );
  return key.length === expected.length && timingSafeEqual(key, expected);
};

/** 给人用的随机密码：4 组 4 个字符，去掉 0 o 1 l i 这类容易看错的 */
export const newPassword = () => {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = randomBytes(16);
  const chars = [...bytes].map((b) => alphabet[b % alphabet.length]);
  return [0, 4, 8, 12].map((i) => chars.slice(i, i + 4).join("")).join("-");
};

// ---------------------------------------------------------------- 账号

export interface Account {
  name: string;
  hash: string;
  created: string;
  disabled?: boolean;
}

const accountKey = (name: string) => `account:${name}`;

export const getAccount = async (
  kv: Kv,
  name: string,
): Promise<Account | null> => {
  if (!ACCOUNT_NAME.test(name)) {
    return null;
  }
  const raw = await kv.get(accountKey(name));
  try {
    return raw ? (JSON.parse(raw) as Account) : null;
  } catch {
    return null;
  }
};

export const putAccount = (kv: Kv, account: Account) =>
  kv.set(accountKey(account.name), JSON.stringify(account));

// 不用构造函数参数属性（readonly status）：本机 Node 直接跑 .ts 只去掉类型，不认这种写法
export class LoginError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** 核对账号和密码；错了抛 LoginError（不区分「没有这个账号」和「密码不对」） */
export const checkLogin = async (kv: Kv, name: string, password: string) => {
  const failKey = `loginfail:${name}`;
  const fails = Number((await kv.get(failKey)) ?? 0);
  if (fails >= MAX_LOGIN_FAILS) {
    throw new LoginError(429, "密码输错太多次，15 分钟后再试");
  }
  const account = await getAccount(kv, name);
  const ok =
    !!account &&
    !account.disabled &&
    !!password &&
    (await verifyPassword(password, account.hash));
  if (!ok) {
    await kv.set(failKey, String(fails + 1), FAIL_WINDOW_SEC);
    throw new LoginError(401, "账号或密码不对");
  }
  if (fails) {
    await kv.del(failKey);
  }
  return account!.name;
};

/** 账号还在、没停用 */
const activeAccount = async (kv: Kv, name: string | undefined) => {
  if (!name) {
    return null;
  }
  const account = await getAccount(kv, name);
  return account && !account.disabled ? account.name : null;
};

// ---------------------------------------------------------------- 网页登录（cookie）

const sessionKey = (token: string) => `session:${sha256(token)}`;

export const createSession = async (kv: Kv, name: string) => {
  const token = newToken();
  await kv.set(
    sessionKey(token),
    JSON.stringify({ name, created: new Date().toISOString() }),
    SESSION_TTL_SEC,
  );
  return token;
};

export const deleteSession = (kv: Kv, token: string) =>
  kv.del(sessionKey(token));

export const sessionCookie = (token: string, maxAge = SESSION_TTL_SEC) =>
  `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

export const readCookie = (request: Request, name: string) => {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) {
      return part.slice(i + 1).trim();
    }
  }
  return undefined;
};

/** 请求带的登录 cookie → 账号名；没登录、过期、账号停用都返回 null */
export const accountFromRequest = async (kv: Kv, request: Request) => {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token || token.length > 100) {
    return null;
  }
  try {
    const raw = await kv.get(sessionKey(token));
    const name = raw ? (JSON.parse(raw) as { name?: string }).name : undefined;
    return await activeAccount(kv, name);
  } catch {
    return null;
  }
};

// ---------------------------------------------------------------- OAuth

export interface OAuthClient {
  client_id: string;
  client_name: string;
  redirect_uris: string[];
  created: string;
}

export const getClient = async (
  kv: Kv,
  clientId: string,
): Promise<OAuthClient | null> => {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(clientId)) {
    return null;
  }
  const raw = await kv.get(`oauth:client:${clientId}`);
  try {
    return raw ? (JSON.parse(raw) as OAuthClient) : null;
  } catch {
    return null;
  }
};

export const saveClient = async (
  kv: Kv,
  input: { client_name: string; redirect_uris: string[] },
) => {
  const client: OAuthClient = {
    client_id: `c_${newToken(12)}`,
    client_name: input.client_name,
    redirect_uris: input.redirect_uris,
    created: new Date().toISOString(),
  };
  await kv.set(
    `oauth:client:${client.client_id}`,
    JSON.stringify(client),
    CLIENT_TTL_SEC,
  );
  return client;
};

/** 回调地址能不能用：https，或者本机的 http（插件在本机开端口收回调） */
export const redirectAllowed = (uri: string) => {
  try {
    const u = new URL(uri);
    if (u.hash) {
      return false;
    }
    if (u.protocol === "https:") {
      return true;
    }
    return (
      u.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)
    );
  } catch {
    return false;
  }
};

/**
 * 回调地址和注册时的一样（本机回调按 RFC 8252 不比端口：插件每次开的端口可能不同）
 */
export const redirectMatches = (client: OAuthClient, uri: string) =>
  client.redirect_uris.some((r) => {
    if (r === uri) {
      return true;
    }
    try {
      const a = new URL(r);
      const b = new URL(uri);
      const loopback = ["localhost", "127.0.0.1", "[::1]"];
      return (
        a.protocol === "http:" &&
        b.protocol === "http:" &&
        loopback.includes(a.hostname) &&
        a.hostname === b.hostname &&
        a.pathname === b.pathname &&
        a.search === b.search
      );
    } catch {
      return false;
    }
  });

interface CodeData {
  clientId: string;
  redirectUri: string;
  challenge: string;
  account: string;
  scope: string;
}

export const issueCode = async (kv: Kv, data: CodeData) => {
  const code = newToken();
  await kv.set(
    `oauth:code:${sha256(code)}`,
    JSON.stringify(data),
    CODE_TTL_SEC,
  );
  return code;
};

/** 取出授权码（用一次就删） */
export const takeCode = async (
  kv: Kv,
  code: string,
): Promise<CodeData | null> => {
  const key = `oauth:code:${sha256(code)}`;
  const raw = await kv.get(key);
  if (!raw) {
    return null;
  }
  await kv.del(key);
  try {
    return JSON.parse(raw) as CodeData;
  } catch {
    return null;
  }
};

/** PKCE：S256(verifier) == challenge */
export const pkceMatches = (verifier: string, challenge: string) =>
  /^[A-Za-z0-9._~-]{43,128}$/.test(verifier) &&
  b64url(createHash("sha256").update(verifier).digest()) === challenge;

interface TokenData {
  account: string;
  client: string;
  clientId: string;
  scope: string;
  /** 访问令牌过期时间（秒） */
  exp?: number;
}

export const issueTokens = async (kv: Kv, data: TokenData) => {
  const access = newToken();
  const refresh = newToken();
  const exp = Math.floor(Date.now() / 1000) + ACCESS_TTL_SEC;
  await kv.set(
    `oauth:at:${sha256(access)}`,
    JSON.stringify({ ...data, exp }),
    ACCESS_TTL_SEC,
  );
  await kv.set(
    `oauth:rt:${sha256(refresh)}`,
    JSON.stringify(data),
    REFRESH_TTL_SEC,
  );
  return {
    access_token: access,
    token_type: "Bearer",
    expires_in: ACCESS_TTL_SEC,
    refresh_token: refresh,
    scope: data.scope,
  };
};

/** 访问令牌 → 账号、客户端；不认识、过期、账号停用返回 null */
export const tokenInfo = async (
  kv: Kv,
  token: string,
): Promise<TokenData | null> => {
  if (!token || token.length > 100) {
    return null;
  }
  const raw = await kv.get(`oauth:at:${sha256(token)}`);
  try {
    const data = raw ? (JSON.parse(raw) as TokenData) : null;
    return data && (await activeAccount(kv, data.account)) ? data : null;
  } catch {
    return null;
  }
};

/** 用刷新令牌换一对新令牌；旧的刷新令牌作废 */
export const refreshTokens = async (
  kv: Kv,
  refresh: string,
  clientId: string,
) => {
  const key = `oauth:rt:${sha256(refresh)}`;
  const raw = await kv.get(key);
  const data = raw ? (JSON.parse(raw) as TokenData) : null;
  if (
    !data ||
    data.clientId !== clientId ||
    !(await activeAccount(kv, data.account))
  ) {
    return null;
  }
  await kv.del(key);
  return issueTokens(kv, data);
};

/** 客户端注册时的名字 → 调用记录里的客户端名（和以前钥匙的名字对上） */
export const clientLabel = (clientName: string) => {
  const n = clientName.toLowerCase();
  for (const known of ["claude", "codex", "kimi", "cursor", "gemini"]) {
    if (n.includes(known)) {
      return known;
    }
  }
  return "oauth";
};
