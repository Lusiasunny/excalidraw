/**
 * OpenLabs 云端机器的客户端：第 1 课的 /api/vscode 和第 2 课的 code_* 工具共用。
 *
 * 安全：OPENLABS_TOKEN 只在这里使用；预览链接带临时口令，不写进日志。
 */
import { createHash, timingSafeEqual } from "node:crypto";

import { markMachineUse } from "./store.js";

const OPENLABS_API = "https://openlabs.live/api/builder-sandbox/v1";
export const CS_VERSION = "4.146.0";
export const CS_PORT = 8080;

export class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 先各自做哈希再比较：长度一致，且比较耗时与内容无关 */
export const sameSecret = (given: string, expected: string) => {
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
};

export const openlabs = async (
  method: "GET" | "POST",
  path: string,
  body?: Record<string, unknown>,
  timeoutMs = 20_000,
) => {
  const token = process.env.OPENLABS_TOKEN;
  if (!token) {
    throw new HttpError(500, "no_token", "服务器没有配置 OPENLABS_TOKEN");
  }
  const res = await fetch(OPENLABS_API + path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new HttpError(
      res.status,
      `openlabs_${data.error || res.status}`,
      data.message || `OpenLabs 返回 ${res.status}`,
    );
  }
  return data;
};

export interface ExecResult {
  exitCode?: number;
  result?: string;
}

/**
 * 跑一条命令。
 * - 机器停着：OpenLabs 立即返回 409 not_running。传了 startIfStopped 就开机再跑（乐观执行：
 *   热路径上不先查状态，省一次往返）。
 * - 机器刚开好：可能返回别的 409，等一下重试。
 */
export const exec = async (
  command: string,
  opts: {
    timeout?: number;
    background?: boolean;
    startIfStopped?: { deadline: number };
  } = {},
): Promise<ExecResult> => {
  const { startIfStopped, ...body } = opts;
  // 在机器上跑命令就算「机器在用」：页面上 VS Code 3 分钟没用要关机时，后端据此判断别处是否在用
  await markMachineUse();
  for (let attempt = 0; ; attempt++) {
    try {
      return await openlabs(
        "POST",
        "/sandbox/exec",
        { command, ...body },
        ((body.timeout ?? 60) + 15) * 1000,
      );
    } catch (error) {
      if (
        !(error instanceof HttpError) ||
        error.status !== 409 ||
        attempt >= 5
      ) {
        throw error;
      }
      if (error.code === "openlabs_not_running") {
        if (!startIfStopped) {
          throw error;
        }
        await ensureStarted(startIfStopped.deadline);
        continue;
      }
      await sleep(1500);
    }
  }
};

/** 没有机器就建、停着就开，等到 started */
export const ensureStarted = async (deadline: number) => {
  for (;;) {
    const { sandbox } = await openlabs("GET", "/sandbox");
    const state: string | undefined = sandbox?.state;
    if (state === "started") {
      return;
    }
    if (state === "error" || state === "build_failed") {
      throw new HttpError(502, "sandbox_error", `云端机器状态异常（${state}）`);
    }
    if (!sandbox || state === "stopped" || state === "archived") {
      try {
        await openlabs("POST", "/sandbox");
      } catch (error) {
        // 409：正在创建 / 状态切换中，继续等
        if (!(error instanceof HttpError && error.status === 409)) {
          throw error;
        }
      }
    }
    if (Date.now() > deadline) {
      throw new HttpError(504, "start_timeout", "云端机器开机超时，请稍后重试");
    }
    await sleep(1000);
  }
};

/** 查机器状态和今天的用量，不开机 */
export const sandboxStatus = async () => {
  const data = await openlabs("GET", "/sandbox");
  return {
    state: (data?.sandbox?.state as string | undefined) ?? "none",
    usage: data?.usage as Record<string, unknown> | undefined,
  };
};

/** 把 OpenLabs 的错误换成给客户端看的状态码：401/403 不能透传，否则页面会误以为是访问口令错了 */
export const toClientError = (error: unknown) => {
  if (!(error instanceof HttpError)) {
    const timeout = error instanceof Error && error.name === "TimeoutError";
    return new HttpError(
      timeout ? 504 : 500,
      timeout ? "timeout" : "internal",
      timeout ? "请求云端机器超时，请稍后重试" : "服务器内部错误",
    );
  }
  if (error.code.startsWith("openlabs_")) {
    if (error.status === 429) {
      return new HttpError(
        429,
        error.code,
        `今天 3 小时的机器时长用完了：${error.message}`,
      );
    }
    if (error.status === 503) {
      return new HttpError(503, error.code, "平台上的机器太多，过几分钟再试");
    }
    if (error.status === 401 || error.status === 403) {
      return new HttpError(502, error.code, "服务器的 OpenLabs token 无效");
    }
    return new HttpError(502, error.code, error.message);
  }
  return error;
};

// ---------------------------------------------------------------- code-server（第 1 课）

export const CS_DIR = `$HOME/.local/lib/code-server-${CS_VERSION}-linux-amd64`;
const HEALTH = `curl -fs -o /dev/null --max-time 2 http://127.0.0.1:${CS_PORT}/healthz`;

/**
 * VS Code 默认设置，写在机器上的用户设置里。
 * VS Code 的界面布局存在浏览器里、按网址分开保存，而预览链接每次都是新网址，
 * 所以面板、终端每次都会回到初始状态；默认值只能写在机器上才每次都生效。
 */
const VSCODE_DEFAULT_SETTINGS = {
  "workbench.startupEditor": "none", // 不显示 Welcome 页
  "workbench.secondarySideBar.defaultVisibility": "hidden",
  "chat.disableAIFeatures": true, // 不显示 Copilot 聊天栏
  "workbench.colorTheme": "Default Dark Modern",
  "task.allowAutomaticTasks": "on", // 允许下面的「打开就开终端」任务
  "files.exclude": { "**/.*": true }, // 资源管理器里隐藏 .cache、.config 等
  // 编辑器右上角的 ▷ 运行按钮（Code Runner 扩展）
  "code-runner.runInTerminal": true, // 在终端里运行，input() 也能输入
  "code-runner.saveFileBeforeRun": true, // 点运行前自动保存
  "code-runner.ignoreSelection": true, // 选中了几行也运行整个文件
  "code-runner.fileDirectoryAsCwd": false, // 切换目录写在下面的命令里，终端里只出现一行
  "code-runner.executorMap": { python: "cd $dir && python3 -u $fileName" },
  "code-runner.enableAppInsights": false, // 不发使用统计
};

/** Code Runner：Open VSX 上的扩展，固定版本，装一次约 1 秒、2 MB */
const CODE_RUNNER = "formulahendry.code-runner@0.12.2";
/** 装好后留的标记。不能用「扩展目录在不在」判断：VS Code 卸载扩展后目录还在，只记进 .obsolete */
const CODE_RUNNER_MARK =
  "$HOME/.local/share/code-server/.excalidraw-code-runner-installed";

/**
 * 「先白再黑」：VS Code 网页版启动时，浏览器里没记住主题（每次都是新网址）就先用浅色画界面，
 * 约 3 秒后读到机器上的深色主题设置才换过来。往 code-server 的启动页里加一小段脚本，
 * 把启动参数 initialColorTheme 设成深色。只改一次（有标记就跳过），原文件留 .orig 备份；
 * 升级后页面结构变了、找不到插入位置就不改，最多回到原来的白屏，不会打不开。
 */
const DARK_START_SCRIPT = `try{var m=document.getElementById("vscode-workbench-web-configuration"),c=JSON.parse(m.getAttribute("data-settings"));if(!c.initialColorTheme){c.initialColorTheme={themeType:"dark"};m.setAttribute("data-settings",JSON.stringify(c))}}catch(e){}`;
const PATCH_DARK_START = `
python3 - "${CS_DIR}/lib/vscode/out/vs/code/browser/workbench/workbench.html" <<'PY' || true
import os, shutil, sys
p = sys.argv[1]
marker = "<!-- excalidraw-vscode: dark start -->"
anchor = '<meta id="vscode-workbench-web-configuration" data-settings="{{WORKBENCH_WEB_CONFIGURATION}}">'
s = open(p).read()
if marker not in s and anchor in s:
    if not os.path.exists(p + ".orig"):
        shutil.copy(p, p + ".orig")
    script = '<script nonce="{{WORKBENCH_SCRIPT_NONCE}}">' + r'''${DARK_START_SCRIPT}''' + '</script>'
    with open(p, "w") as f:
        f.write(s.replace(anchor, anchor + "\\n\\t\\t" + marker + "\\n\\t\\t" + script, 1))
PY
`;

/**
 * 「3 分钟没用就断开」：VS Code 在 iframe 里（跨域），白板页面看不到里面的按键和鼠标。
 * 往启动页里再加一小段脚本：有按键、点击、滚轮、鼠标移动时，最多每 5 秒告诉父页面一次
 * （postMessage，只有事件名，不带内容）。做法和 PATCH_DARK_START 一样：有标记就跳过、
 * 留 .orig 备份、找不到插入位置就不改（页面那边退回「焦点在 VS Code 里就算在用」）。
 */
export const ACTIVITY_SCRIPT = `(function(){var p=window.parent;if(!p||p===window)return;var last=0;function send(e){try{p.postMessage({type:"excalidraw-vscode",event:e},"*")}catch(x){}}function act(){var n=Date.now();if(n-last<5000)return;last=n;send("activity")}["keydown","pointerdown","pointermove","wheel"].forEach(function(t){window.addEventListener(t,act,{capture:true,passive:true})});send("ready")})()`;
export const PATCH_ACTIVITY = `
python3 - "${CS_DIR}/lib/vscode/out/vs/code/browser/workbench/workbench.html" <<'PY' || true
import os, shutil, sys
p = sys.argv[1]
marker = "<!-- excalidraw-vscode: activity -->"
anchor = '<meta id="vscode-workbench-web-configuration" data-settings="{{WORKBENCH_WEB_CONFIGURATION}}">'
s = open(p).read()
if marker not in s and anchor in s:
    if not os.path.exists(p + ".orig"):
        shutil.copy(p, p + ".orig")
    script = '<script nonce="{{WORKBENCH_SCRIPT_NONCE}}">' + r'''${ACTIVITY_SCRIPT}''' + '</script>'
    with open(p, "w") as f:
        f.write(s.replace(anchor, anchor + "\\n\\t\\t" + marker + "\\n\\t\\t" + script, 1))
PY
`;

// 只装一次：装好留标记，之后用户自己卸载了也不装回来（和设置一样，不覆盖用户的选择）。
// 装不上（比如扩展市场连不上）不影响打开 VS Code，只是没有运行按钮，下次再试
const INSTALL_EXTENSIONS = `
if [ ! -f "${CODE_RUNNER_MARK}" ]; then
  "${CS_DIR}/bin/code-server" --install-extension ${CODE_RUNNER} >/dev/null 2>&1 &&
  touch "${CODE_RUNNER_MARK}" || echo EXTENSION_INSTALL_FAILED
fi
`;

/**
 * 第 2 课：VS Code 的终端接到 tmux 会话 main 上，code_run 往这个会话里敲命令，人在终端里看得到。
 * - 起始目录和第 1 课一样是主目录（code_run 自己会 cd 到 ~/project）；
 * - 机器上还没有 tmux（第一次）时退回普通 bash，第 1 课「打开就有终端」不受影响；
 * - 同一台机器上开着几个 VS Code，看到的是同一个终端会话。
 */
export const TMUX_SESSION = "main";
const TERMINAL_COMMAND = `command -v tmux >/dev/null 2>&1 && exec tmux new-session -A -s ${TMUX_SESSION} -c "$HOME" || exec bash -l`;

/** 打开文件夹（主目录）时自动开一个终端，新手不用找「新建终端」 */
const autoTerminalTasks = (args: string[]) => ({
  version: "2.0.0",
  tasks: [
    {
      label: "Terminal",
      type: "process",
      command: "bash",
      args,
      problemMatcher: [],
      presentation: {
        reveal: "always",
        focus: true,
        panel: "dedicated",
        showReuseMessage: false,
        echo: false,
        close: true,
      },
      runOptions: { runOn: "folderOpen" },
    },
  ],
});

/** tmux 的样子尽量像普通终端：不显示状态栏，滚轮能翻历史 */
const TMUX_CONF = `# excalidraw-board: written once, edit freely
set -g status off
set -g mouse on
set -g history-limit 20000
set -g default-terminal "xterm-256color"
`;

/**
 * 只补缺少的设置项，不覆盖用户改过的值；文件有注释等解析不了就不动。失败不影响打开 VS Code。
 * tasks.json：没有就写新版；有的话只迁移「功能和第 1 课生成的一模一样」的旧版：只有一个任务、
 * 打开文件夹时运行 bash -l（标签不论：机器上见过平台预置的「终端」版）。迁移时保留原来的标签。
 * 用户改过的（多了任务、换了命令）一律不动。
 */
export const APPLY_DEFAULTS = `
mkdir -p "$HOME/project" "$HOME/.mcp-runs"
python3 - <<'PY' || true
import json, os
p = os.path.expanduser("~/.local/share/code-server/User/settings.json")
defaults = json.loads(r'''${JSON.stringify(VSCODE_DEFAULT_SETTINGS)}''')
try:
    cur = json.load(open(p)) if os.path.exists(p) and os.path.getsize(p) else {}
except Exception:
    cur = None
if isinstance(cur, dict) and any(k not in cur for k in defaults):
    for k, v in defaults.items():
        cur.setdefault(k, v)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w") as f:
        json.dump(cur, f, indent=2, ensure_ascii=False)
t = os.path.expanduser("~/.vscode/tasks.json")
new = json.loads(r'''${JSON.stringify(
  autoTerminalTasks(["-lc", TERMINAL_COMMAND]),
)}''')
try:
    cur_t = json.load(open(t)) if os.path.exists(t) else None
except Exception:
    cur_t = "unparsable"
def plain_bash_terminal(d):
    tasks = d.get("tasks") if isinstance(d, dict) else None
    if not isinstance(tasks, list) or len(tasks) != 1 or not isinstance(tasks[0], dict):
        return False
    x = tasks[0]
    return (x.get("type") == "process" and x.get("command") == "bash" and x.get("args") == ["-l"]
            and (x.get("runOptions") or {}).get("runOn") == "folderOpen")
if cur_t is None or plain_bash_terminal(cur_t):
    if cur_t is not None and isinstance(cur_t["tasks"][0].get("label"), str):
        new["tasks"][0]["label"] = cur_t["tasks"][0]["label"]
    os.makedirs(os.path.dirname(t), exist_ok=True)
    with open(t, "w") as f:
        json.dump(new, f, indent=2, ensure_ascii=False)
c = os.path.expanduser("~/.tmux.conf")
if not os.path.exists(c):
    with open(c, "w") as f:
        f.write(r'''${TMUX_CONF}''')
PY
`;

/** tmux 不在就装（要 apt-get update，第一次约 10–30 秒）。加锁，同一时间只装一次 */
export const ENSURE_TMUX = `
if ! command -v tmux >/dev/null 2>&1; then
  ( flock -w 120 8 || exit 1
    command -v tmux >/dev/null 2>&1 || { sudo -n apt-get update -qq >/dev/null 2>&1; sudo -n DEBIAN_FRONTEND=noninteractive apt-get install -y -qq tmux >/dev/null 2>&1; }
  ) 8>/tmp/tmux-install.lock
fi
command -v tmux >/dev/null 2>&1 || { echo TMUX_INSTALL_FAILED; exit 4; }
`;

// 安装（已装跳过）+ 深色启动 + 运行按钮扩展 + 默认设置 + 检查是否在运行。加文件锁：连点几次也只装一次。
// tmux 在后台装（不让第一次打开 VS Code 多等），装好后下次打开的终端就是 tmux。
const ENSURE_INSTALLED = `
exec 9>/tmp/vscode-install.lock
flock -w 100 9 || { echo LOCK_TIMEOUT; exit 3; }
if [ ! -x "${CS_DIR}/bin/code-server" ]; then
  T=$(mktemp -d) &&
  curl -fsSL -o "$T/cs.tgz" "https://github.com/coder/code-server/releases/download/v${CS_VERSION}/code-server-${CS_VERSION}-linux-amd64.tar.gz" &&
  tar -xzf "$T/cs.tgz" -C "$T" &&
  mkdir -p "$HOME/.local/lib" && rm -rf "${CS_DIR}" &&
  mv "$T/code-server-${CS_VERSION}-linux-amd64" "$HOME/.local/lib/" &&
  rm -rf "$T" || { echo INSTALL_FAILED; exit 2; }
fi
${PATCH_DARK_START}
${PATCH_ACTIVITY}
${INSTALL_EXTENSIONS}
${APPLY_DEFAULTS}
command -v tmux >/dev/null 2>&1 || (nohup bash -c '${ENSURE_TMUX.replace(
  /'/g,
  "'\\''",
)}' >/dev/null 2>&1 9>&- &)
if ${HEALTH}; then echo RUNNING; else echo NOT_RUNNING; fi
`;

// flock -n：锁被占用（已有 code-server 在跑或正在启动）就直接退出，
// 锁随进程一直持有，所以同一时间只会有一个 code-server。
// --disable-update-check：code-server 出了新版本时，右下角会弹「vX 已发布」的通知，正好盖住终端
const START_CODE_SERVER = `flock -n /tmp/code-server.lock ${CS_DIR}/bin/code-server --bind-addr 0.0.0.0:${CS_PORT} --auth none --disable-workspace-trust --disable-update-check "$HOME"`;

const WAIT_READY = `for i in $(seq 1 50); do if ${HEALTH}; then echo READY; exit 0; fi; sleep 0.5; done; echo NOT_READY`;

export const ensureCodeServer = async () => {
  const check = await exec(ENSURE_INSTALLED, { timeout: 110 });
  const out = check.result || "";
  if (check.exitCode !== 0) {
    throw new HttpError(
      502,
      "install_failed",
      out.includes("LOCK_TIMEOUT")
        ? "另一个请求正在安装 VS Code，请稍后重试"
        : "在云端机器上安装 VS Code 失败",
    );
  }
  if (out.includes("RUNNING") && !out.includes("NOT_RUNNING")) {
    return;
  }
  await exec(START_CODE_SERVER, { background: true });
  const ready = await exec(WAIT_READY, { timeout: 40 });
  if (!(ready.result || "").includes("READY")) {
    throw new HttpError(502, "start_failed", "VS Code 启动失败，请稍后重试");
  }
};
