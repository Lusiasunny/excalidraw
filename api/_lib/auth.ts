/**
 * MCP 密钥：每个客户端一把，环境变量 MCP_KEYS = "claude:密钥,codex:密钥,kimi:密钥,actions:密钥,..."
 *
 * - 认出是哪个客户端，调用记录和日报按客户端统计；
 * - 同学那把可以单独删掉（吊销），不影响别人。
 *
 * 比较用恒定时间（先哈希再比），并且每把都比一遍，耗时和命中第几把无关。
 * 少于 16 个字符的密钥当作没配（防止误配成很短的口令）。
 */
import { sameSecret } from "./sandbox.js";

export const MIN_KEY_LENGTH = 16;
const CLIENT_NAME = /^[a-z][a-z0-9_-]{0,31}$/;

export const parseKeys = (raw: string | undefined) =>
  (raw ?? "")
    .split(",")
    .map((pair) => pair.trim())
    .map((pair) => {
      const i = pair.indexOf(":");
      return i > 0
        ? { client: pair.slice(0, i).trim(), key: pair.slice(i + 1).trim() }
        : null;
    })
    .filter(
      (k): k is { client: string; key: string } =>
        !!k && CLIENT_NAME.test(k.client) && k.key.length >= MIN_KEY_LENGTH,
    );

/** 密钥对应的客户端名；不认识返回 undefined */
export const clientForKey = (
  token: string | undefined,
  raw = process.env.MCP_KEYS,
) => {
  if (!token) {
    return undefined;
  }
  let found: string | undefined;
  for (const { client, key } of parseKeys(raw)) {
    if (sameSecret(token, key) && !found) {
      found = client;
    }
  }
  return found;
};
