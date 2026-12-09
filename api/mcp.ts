/**
 * /api/mcp — 白板 MCP 服务器（Streamable HTTP，无状态）。
 *
 * 认证：Authorization: Bearer <MCP 密钥>。每个客户端一把（MCP_KEYS），不带或不对一律 401，
 * 不会执行任何工具。工具本身在 _lib/server.ts（对话框也用同一份）。
 */
import { createMcpHandler, withMcpAuth } from "mcp-handler";

import { clientForKey } from "./_lib/auth.js";
import {
  SERVER_INFO,
  SERVER_INSTRUCTIONS,
  registerBoardTools,
} from "./_lib/server.js";

const handler = createMcpHandler((server) => registerBoardTools(server), {
  serverInfo: SERVER_INFO,
  instructions: SERVER_INSTRUCTIONS,
});

const authed = withMcpAuth(
  handler,
  (_req, token) => {
    const clientId = clientForKey(token);
    return clientId ? { token: token!, clientId, scopes: [] } : undefined;
  },
  { required: true },
);

export { authed as GET, authed as POST, authed as DELETE };
