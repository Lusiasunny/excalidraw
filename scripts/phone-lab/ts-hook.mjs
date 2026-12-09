/**
 * 本机直接用 Node 跑 .ts（只在实验台用）：
 *
 *   node --import ./scripts/phone-lab/ts-hook.mjs scripts/phone-lab/run.ts …
 *
 * Node 能直接跑 .ts（去掉类型），但不会像 Vercel 的构建和 Vite 那样把 "./x.js" 对应到 "./x.ts"。
 * 这个钩子只对相对路径做这一件事：.js 不存在而同名 .ts 存在时，改去加载 .ts。
 */
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      /^\.\.?\//.test(specifier) &&
      specifier.endsWith(".js") &&
      context.parentURL
    ) {
      const js = new URL(specifier, context.parentURL);
      const ts = new URL(specifier.replace(/\.js$/, ".ts"), context.parentURL);
      if (!existsSync(fileURLToPath(js)) && existsSync(fileURLToPath(ts))) {
        return nextResolve(ts.href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});
