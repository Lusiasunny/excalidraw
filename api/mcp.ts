/**
 * /api/mcp — 白板 MCP 服务器（Streamable HTTP，无状态）。
 *
 * 认证：Authorization: Bearer <令牌>，两种都认，不带或不对一律 401，不会执行任何工具：
 * - 插件在浏览器里登录拿到的访问令牌（第 7 条，OAuth，见 _lib/auth-routes.ts）：算登录的那个账号；
 * - 以前发的 MCP 钥匙（MCP_KEYS，每个客户端一把）：照常能用，算白板主人（BOARD_OWNER）的。
 * 401 带 WWW-Authenticate: Bearer resource_metadata=…，插件据此找到登录页。
 * 工具本身在 _lib/server.ts（对话框也用同一份）；白板按账号分开（_lib/board-scope.ts）。
 */
import { createMcpHandler, withMcpAuth } from "mcp-handler";

import { tokenInfo } from "./_lib/accounts.js";
import { SCOPE } from "./_lib/auth-routes.js";
import { clientForKey } from "./_lib/auth.js";
import { ownerAccount } from "./_lib/board-scope.js";
import {
  SERVER_INFO,
  SERVER_INSTRUCTIONS,
  registerBoardTools,
} from "./_lib/server.js";
import { redisKv } from "./_lib/store.js";

const handler = createMcpHandler((server) => registerBoardTools(server), {
  serverInfo: SERVER_INFO,
  instructions: SERVER_INSTRUCTIONS,
});

const authed = withMcpAuth(
  handler,
  async (_req, token) => {
    if (!token) {
      return undefined;
    }
    const legacy = clientForKey(token);
    if (legacy) {
      return {
        token,
        clientId: legacy,
        scopes: [SCOPE],
        extra: { account: ownerAccount() },
      };
    }
    const info = await tokenInfo(redisKv, token);
    return info
      ? {
          token,
          clientId: info.client,
          scopes: [info.scope],
          expiresAt: info.exp,
          extra: { account: info.account },
        }
      : undefined;
  },
  {
    required: true,
    resourceMetadataPath: "/.well-known/oauth-protected-resource/api/mcp",
  },
);

export { authed as GET, authed as POST, authed as DELETE };
