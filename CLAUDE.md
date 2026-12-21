# CLAUDE.md

## Project Structure

Excalidraw is a **monorepo** with a clear separation between the core library and the application:

- **`packages/excalidraw/`** - Main React component library published to npm as `@excalidraw/excalidraw`
- **`excalidraw-app/`** - Full-featured web application (excalidraw.com) that uses the library
- **`packages/`** - Core packages: `@excalidraw/common`, `@excalidraw/element`, `@excalidraw/math`, `@excalidraw/utils`
- **`examples/`** - Integration examples (NextJS, browser script)

## Development Workflow

1. **Package Development**: Work in `packages/*` for editor features
2. **App Development**: Work in `excalidraw-app/` for app-specific features
3. **Testing**: Always run `yarn test:update` before committing
4. **Type Safety**: Use `yarn test:typecheck` to verify TypeScript

## Development Commands

```bash
yarn test:typecheck  # TypeScript type checking
yarn test:update     # Run all tests (with snapshot updates)
yarn fix             # Auto-fix formatting and linting issues
```

## Architecture Notes

### Package System

- Uses Yarn workspaces for monorepo management
- Internal packages use path aliases (see `vitest.config.mts`)
- Build system uses esbuild for packages, Vite for the app
- TypeScript throughout with strict configuration

## 本 fork 的规则（AI Builder 第 1 课：白板里的云端 VS Code）

功能代码：`api/vscode.ts`（后端）、`excalidraw-app/vscode/`（按钮逻辑和元素显示）、`packages/excalidraw` 里的 `onInsertVSCode` 属性。

**密钥和链接**

- `OPENLABS_TOKEN` 只在 `api/` 的后端函数里用：不进前端代码、不进 Git、不加 `VITE_` / `NEXT_PUBLIC_` 前缀，也不打印进日志。
- 预览链接带临时口令（在子域名里），1 小时过期：不存进白板数据，不写日志，不打印到终端。VS Code 元素只存 `customData.type = "vscode"`，`link` 固定为占位地址 `https://vscode.sandbox.invalid/`；每次打开时向后端要新链接。
- 后端给页面的 401 只表示「没登录 / 登录过期」（`login_required`，页面据此当成已退出、请人登录；12-21 起访问口令换成账号登录，见第 2 课「账号」）。OpenLabs 自己返回的 401/403 要转成 502，不能原样透传。

**踩过的坑**

- 工具改了配置文件，先看 `git diff` 再提交。例：`vercel link` 往 `.gitignore` 加了 `.env*`，会把仓库本来就跟踪的 `.env.development` 等文件一起忽略掉，应收窄为 `.env.local`。
- 在沙箱里用 `pkill -f` / `pgrep -f` 时，命令文本本身不能含有要匹配的字符串，否则会把执行这条命令的 shell 也匹配上。写成 `pkill -f "[c]ode-server-4[.]146"`，路径用变量拼出来。
- 仓库的 Prettier 是 2.6，不认识 TypeScript 的 `satisfies`，不要用。
- `api/` 下的函数是 ES 模块，靠 `api/package.json` 里的 `"type": "module"` 让 Vercel 按 ESM 加载；删了它函数会直接崩（FUNCTION_INVOCATION_FAILED）。本机用 Node 直接跑 `.ts` 测不出这类问题，改了 `api/` 之后，推送后要用 `vercel curl` 在预览部署上再测一次。
- 本机终端设了代理，`curl localhost` 要加 `--noproxy '*'`。
- Excalidraw 的嵌入元素没激活时，内部不接收鼠标事件：要先点元素中央激活。写自动化测试时，「点空白处取消激活」的坐标要落在画布上，不能落在左侧属性面板上。
- VS Code 元素的标题栏设了 `pointer-events: none`，没激活时按住它就是在拖元素；标题栏上的按钮、口令框单独设了 `pointer-events: auto`，不激活也能点。激活后外层容器会接收鼠标事件，标题栏就拖不动了（要先点白板空白处退出）。
- VS Code 的界面布局（面板、终端、打开的标签）存在浏览器里、按网址分开保存，而预览链接每次子域名都不同，所以每次都会回到初始状态。想改「打开时的样子」，只能写在机器上：用户设置 `~/.local/share/code-server/User/settings.json`（只补缺少的项，不覆盖用户改过的），以及 `~/.vscode/tasks.json` 里 `runOn: folderOpen` 的自动任务（打开就开终端）。见 `api/vscode.ts` 的 `APPLY_DEFAULTS`。
- 同一个原因，VS Code 每次都记不住上次的主题，会先用浅色画约 3 秒再换深色（「先白再黑」）。办法是改 code-server 安装目录里的启动页 `lib/vscode/out/vs/code/browser/workbench/workbench.html`，把启动参数 `initialColorTheme` 设成深色（`PATCH_DARK_START`）。这是改第三方安装文件：必须有标记防止重复改、留 `.orig` 备份、找不到插入位置就跳过；升级 code-server 版本后要重测有没有白屏（`scripts/exp_flash.mjs`）。给 iframe 设 `color-scheme: dark` 没用，反而白得更久。
- 运行按钮是 Code Runner 扩展（固定版本，从 Open VSX 装）。装不上不能挡住打开 VS Code。自动化测试不要写 `hello.py`（那是用户自己的文件），用 `e2e_*.py` 并测完删掉。
- 字太小：Excalidraw 按白板缩放比例 `scale(zoom)` 缩放嵌入元素，VS Code 在 Mac 浏览器里默认又偏小（编辑器、终端 12px，界面 13px）。所以元素里的内容整体放大 `VSCODE_UI_SCALE`（1.25）倍：先按 1/倍数 排版再 `scale` 回来，元素占地不变。量终端字号要看 `.xterm-rows`，`.xterm` 上的是继承来的界面字号。
- 请求没到后端（断网、代理没就绪、65 秒超时，`VSCodeApiError.status === 0`）时，VS Code 元素自动重连：3、6、12、24 秒后各一次，之后每 30 秒；`online` 事件、切回标签页时马上试；标签页看不见时不试（12-13 用户在正式站卡在「连不上后端」上，服务器记录里那次请求根本没到）。后端回了错误（额度、OpenLabs 出错）不自动重试，免得反复开机。自动重连不带 force，靠「点重试时清掉链接缓存」避免几个元素各开一次。测试用页面级拦截 `/api/vscode` 模拟断网（`route.fallback()` 交回转发），见 `scripts/step5_local_e2e.mjs` v5。
- VS Code 3 分钟没用就断开（去掉 iframe）并请求关机，点「重试」再连（12-18 用户：iframe 一直连着，平台「空闲 30 分钟自动停机」不生效，一天 3 小时额度一下午用光）。规则在 `excalidraw-app/vscode/machineIdle.ts` 文件头。iframe 跨域，VS Code 里的按键、鼠标靠启动页里加的 `ACTIVITY_SCRIPT`（`PATCH_ACTIVITY`，做法同 `PATCH_DARK_START`）用 postMessage 报给页面；关机前后端看 Redis `machine:lastUse`（`exec` 和页面 ping 会更新），别处 3 分钟内用过就不关。几个 VS Code 互相通知时要防循环：只有用户点重试才通知别的元素跟着连，状态要同步写进 ref（链接有缓存时整个链条都是微任务，React 来不及重新渲染，页面会卡死）。测试：`../scripts/step6_vscode_idle_e2e.mjs`（假的 `/api/vscode` + Playwright `page.clock` 快进，不碰真机器）。焦点在 iframe 里时，页面上第一下点击可能只是把焦点拿回来，菜单项要点不中就再点。
- 改新元素的默认尺寸或位置时，要确认选中元素时左侧属性面板（`.App-menu__left`，右边缘约 211px）不挡住元素；自动化测试里「点空白处」的坐标也要跟着核对，不能落在元素或它的缩放手柄上。

## 第 2 课的规则（白板 MCP、对话框、手机排版、hooks、routine、字体）

功能代码：`api/mcp.ts`、`api/chat.ts`、`api/board.ts`、`api/font.ts`、`api/_lib/`（工具、hooks、存储、对话 agent）；`board-core/`（条目模型、排版、手机排版内核和五种方案）；`excalidraw-app/board/`（同步、对话框、字体、手机重排）；`scripts/nightly-report.mjs`（夜间日报）；`phone-lab/`、`fontlab/`（第 5、7 项的记录和报告）。

**密钥**

- MCP 每个客户端一把钥匙（Vercel 的 `MCP_KEYS`，本机 `~/.config/openlabs/mcp_keys.env`，权限 600）；模型钥匙 `MODEL_API_KEY`、`JEV_API_KEY` 只放服务端和本机 env 文件。都不打印、不进 Git、不写进命令行参数（用 `--env-file`、管道或 600 的临时文件）。
- 一家的钥匙绝不发给另一家：设了 `MODEL_BASE_URL` 却没有 `MODEL_API_KEY` 就不调模型（`modelConfig` 返回 null），不能退回去用 AI Gateway 的凭据。
- 不要用 `ZAI_API_KEY`（用户说过可能失效，没同意用）。只用免费模型；要用收费模型先问用户。例外：12-10 用户同意对话框用智谱收费小模型，`CHAT_MODEL=glm-4.5-air,glm-4.7-flash,glm-4.5-flash`（收费的在前，429 或余额不足就换免费的；约 0.009 元 / 次）。`glm-4.7-flashx` 早高峰第一轮要 35–76 秒，不要用；`glm-4-flashx-250414` 不调工具，不能用。

**账号（第 7、8 条，12-21 起）**

- 不开放注册：账号只用 `scripts/accounts.ts` 建（`add` / `passwd` / `disable` / `list`，`--env-file` 给 Upstash 的 `KV_REST_API_URL/TOKEN`），随机密码只写进权限 600 的文件（主人的在 `~/.config/openlabs/board_account.txt`，测试账号 `tester` 在 `board_account_tester.txt`），不打印、不进聊天和 Git。
- 网页登录发 HttpOnly cookie `board_session`（Redis `session:{sha256}`，30 天）；`/api/board`、`/api/chat`、`/api/vscode` 都要登录，401 = 没登录。以前的访问口令（`#key=`、浏览器记住的）打开页面时清掉，不再用。
- 插件（Claude Code、Codex…）走 OAuth 2.1：401 带 `WWW-Authenticate` 指向 `/.well-known/oauth-protected-resource/api/mcp`，动态注册 + PKCE S256，登录页只认账号密码、不认 cookie、不许被嵌（`api/_lib/auth-routes.ts`，好看的地址在 `vercel.json` 里改写）。以前发的 `MCP_KEYS` 钥匙照常能用，算主人的。
- 白板按账号分开（`api/_lib/board-scope.ts`）：主人（Vercel 的 `BOARD_OWNER`）用原来的键，以前的白板都归主人；别人的存成 `board:{账号}.{id}`，`runs_recent` 只看自己的。**没设 `BOARD_OWNER` 时所有账号都当主人**（本地测试方便），正式站必须设。云端 VS Code 和代码工具所有账号都能用（同一台机器）。

**踩过的坑**

- 本机 Node 直接跑 `.ts` 只去掉类型（strip-only），不认构造函数参数属性（`constructor(readonly x: T)`）、`enum`、`namespace`：`api/`、`board-core/` 里别用，否则 `scripts/*.ts` 和实验台跑不起来（Vercel 构建能过，测不出来）。
- Vercel 的忽略构建在 `scripts/vercel-ignore.sh`（有单测）：要和「上一次成功部署」比（`VERCEL_GIT_PREVIOUS_SHA`），不能只比 `HEAD^`，否则一次空提交就让正式部署变成 Canceled（12-09 出过）；但重新部署同一个提交时两者相同、比出来必然没差别，要照常构建，否则改了环境变量永远用不上（12-10 出过）。
- GitHub 定时任务不要排在整点：文档写明整点负载最高，定时会推迟、太忙时直接丢掉（12-09 排在 UTC 15:00 的日报一次都没跑，工作流本身是 active、手动触发成功）。新加定时任务后要等第一次定时运行真的出现再算完成，手动触发只能证明流程能跑。GitHub 的定时实际常晚好几个小时（12-11–12-21 晚 4.5–21 小时），不能靠它准时：日报按固定的北京自然日统计、文件名用统计的那天、缺了自动补（`scripts/nightly-report.mjs` 开头），排在北京 00:20；22:50 那次只为讲题学习报告保留。
- 改了 Vercel 环境变量要重新部署才生效：`vercel redeploy <当前正式部署的地址>`（同一个提交会照常构建）。不要用空提交，空提交会被忽略构建跳过。`vercel ls` 接管道时表格在 stderr，要 `2>&1` 再 grep。
- 免费模型高峰期常回 429（智谱 1305 = 平台太忙，不是我们的并发）。对话框已有：按 Retry-After 重试两次、`CHAT_MODEL` 可写模型列表（前一个 429 就换下一个）、工具跑完后 429 就停下说明。换模型前先用同一句话实测几次（速度和画出来的条目都要看），不要凭感觉换。
- 便签没写 `near` 时，`board_write` 写入前问 Jev 一次它解释的是谁，有把握就补上 `near`（`api/_lib/attach-notes.ts`，第 5 项 12-21 加难重测的结论；要 Vercel 的 `JEV_API_KEY` + `JEV_BASE_URL`，缺一个就不问）。单测里 `registerBoardTools` 要传 `jev`（假的或 `null`），不要让测试去连真 Jev。
- `code_run` 带 `boardId`（对话框自动带）时，结果自动上白板（`api/_lib/run-board.ts`，第 9 条）：结果卡片 id 固定 `vscode-run`、每次覆盖；程序画的图（`~/project` 里比这次 `.cmd` 新的 png/jpg/gif，单张 ≤ 700 KB、一次 ≤ 4 张）存 Redis `boardimg:{板}:{条目}`，浏览器从 `/api/board?image=` 按 sha 下载。这些条目带 `dock: "vscode"`：服务器排在最后，浏览器挂到 VS Code 右边、画箭头连上（`boardFlow.ts` 的 `dockToVSCode`），板上没有 VS Code 或在手机上就照服务器的位置。模型在 `board_write` 里写不了 `image` 类型。
- 在 JS 模板字符串里写 shell：`\(`、`\n` 要写成 `\\(`、`\\n`，否则 shell 收到的是裸括号、真换行（12-21 `find \( … \)` 就是这样写坏的，靠 eslint 的 no-useless-escape 警告才发现）。改了这类脚本，把生成的命令打印出来看一眼。
- 手机竖屏（≤600 px）上白板会按方案 R 重排（`excalidraw-app/board/phoneView.ts`）。**截手机排版的图要加 `?layout=original`**，否则各方案的结果又被 R 重排一遍，所有截图都长得像 R（12-09 出过，看基线那列才发现）。
- 部署后的页面没有 `window.h`（只有开发模式有）。在预览 / 正式站上写自动化检查，用截图、请求记录或 DOM，不要等 `window.h`。
- 第 5 项的公平性：五种方案只在「理解 + 规划」上不同，共用内核（`board-core/phone/kernel.ts`、`check.ts`）只由主会话改，改完所有方案统一重跑；`phone-lab/notes.txt` 只追加、不整理。
- 自动化测试只用测试白板（`l2-*`、`phone-lab` 这类 id，不碰 `main`）；在云端机器上建的测试文件测完删掉（不碰 `hello.py`），测完停机并查一次状态确认是 stopped。
- `phone-lab/*`、`fontlab/*`（README 除外）和 `reports/*` 是 agent / 机器人写的原文，Prettier 不格式化（见 `.eslintignore`）。
- 白板上 agent 的条目和手放的东西（手画的、VS Code）怎么一起排、视口什么时候移，规则在 `excalidraw-app/board/boardFlow.ts` 和 `boardSync.ts` 文件头：手放的不自动挪，agent 的条目从 (0,0) 起一行一行往下、压到就往下挪；新 VS Code 接在所有内容下方；打开页面对准全部内容。服务器不知道浏览器里手画了什么，所以都在浏览器里做，不改服务器坐标（12-18 用户在正式站上：画了看不见、被 VS Code 和手画的线盖住）。
- Playwright（无头 Chromium）画不出 Excalidraw 的直线和画笔（矩形、菱形可以；正式站旧代码也一样，不是 bug）。测试要「板上已有手画的线」时，打开页面前用 `addInitScript` 把元素写进 localStorage 的 `excalidraw`（用 sessionStorage 标记，刷新时不重复写）。另外页面刚打开时第一个快捷键收不到，先点一下画布空白处。
- 每块白板（`?board=xxx`）各存一份本机画布（手画的、VS Code、视口）：键是 `excalidraw:board:<id>`、`excalidraw-state:board:<id>`，main（不带 `?board`）还用原来的 `excalidraw`（`excalidraw-app/board/boardId.ts`，12-18 起）。自动化测试读本机存档时要按白板取键。图片在 IndexedDB 里各板共用，清旧图片时要算上所有板用到的（`fileIdsInAllBoards`）。
- 本机测白板：`yarn start:board`（端口 3001），`/api` 经开发服务器转到正式站（`VITE_APP_DEV_API_PROXY`，不设就不转，讲题的本机测试不受影响）。用的是正式站的数据和模型额度，测试用新的白板名；登录 cookie 按网址记，`localhost` 要再登录一次（用测试账号）。
- Codex 的 `exec` 模式会自动取消 MCP 调用，要加 `-c 'mcp_servers.board.default_tools_approval_mode="approve"'`；`kimi -p` 不能和 `--auto` 一起用。
