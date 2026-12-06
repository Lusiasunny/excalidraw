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
- 后端给页面的 401 只表示「访问口令不对」（页面会据此清掉记住的口令）。OpenLabs 自己返回的 401/403 要转成 502，不能原样透传。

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
- 改新元素的默认尺寸或位置时，要确认选中元素时左侧属性面板（`.App-menu__left`，右边缘约 211px）不挡住元素；自动化测试里「点空白处」的坐标也要跟着核对，不能落在元素或它的缩放手柄上。
