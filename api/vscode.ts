/**
 * POST /api/vscode — 给白板上的 VS Code 元素要一个新的预览链接。
 *
 * 请求体：{ "accessKey": "<访问口令>" }
 * 成功：200 { url, expiresAt }
 * 失败：{ error, message }，401 = 访问口令不对（此时不会调用 OpenLabs）
 *
 * 流程：校验口令 → 机器没开就开，等到 started → code-server 没装就装 →
 * 没在跑就启动（文件锁保证只有一个）→ 申请 8080 端口的预览链接。
 *
 * 安全：OPENLABS_TOKEN 只在这里使用；预览链接带临时口令，不写进日志。
 */
import { createHash, timingSafeEqual } from "node:crypto";

const OPENLABS_API = "https://openlabs.live/api/builder-sandbox/v1";
const CS_VERSION = "4.146.0";
const CS_PORT = 8080;
/** 留几秒给返回响应，函数上限见 vercel.json 的 maxDuration（60 秒） */
const BUDGET_MS = 55_000;

class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const sameSecret = (given: string, expected: string) => {
  // 先各自做哈希再比较：长度一致，且比较耗时与内容无关
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
};

const openlabs = async (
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

/** 跑一条命令；机器刚开好时可能返回 409，等一下重试 */
const exec = async (
  command: string,
  opts: { timeout?: number; background?: boolean } = {},
): Promise<{ exitCode?: number; result?: string }> => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await openlabs(
        "POST",
        "/sandbox/exec",
        { command, ...opts },
        ((opts.timeout ?? 60) + 15) * 1000,
      );
    } catch (error) {
      if (error instanceof HttpError && error.status === 409 && attempt < 5) {
        await sleep(1500);
        continue;
      }
      throw error;
    }
  }
};

/** 没有机器就建、停着就开，等到 started */
const ensureStarted = async (deadline: number) => {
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
    await sleep(1500);
  }
};

const CS_DIR = `$HOME/.local/lib/code-server-${CS_VERSION}-linux-amd64`;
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

// 只装一次：装好留标记，之后用户自己卸载了也不装回来（和设置一样，不覆盖用户的选择）。
// 装不上（比如扩展市场连不上）不影响打开 VS Code，只是没有运行按钮，下次再试
const INSTALL_EXTENSIONS = `
if [ ! -f "${CODE_RUNNER_MARK}" ]; then
  "${CS_DIR}/bin/code-server" --install-extension ${CODE_RUNNER} >/dev/null 2>&1 &&
  touch "${CODE_RUNNER_MARK}" || echo EXTENSION_INSTALL_FAILED
fi
`;

/** 打开文件夹（主目录）时自动开一个终端，新手不用找「新建终端」 */
const AUTO_TERMINAL_TASKS = {
  version: "2.0.0",
  tasks: [
    {
      label: "Terminal",
      type: "process",
      command: "bash",
      args: ["-l"],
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
};

// 只补缺少的设置项，不覆盖用户改过的值；文件有注释等解析不了就不动。失败不影响打开 VS Code。
const APPLY_DEFAULTS = `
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
if not os.path.exists(t):
    os.makedirs(os.path.dirname(t), exist_ok=True)
    with open(t, "w") as f:
        f.write(r'''${JSON.stringify(AUTO_TERMINAL_TASKS, null, 2)}''')
PY
`;

// 安装（已装跳过）+ 深色启动 + 运行按钮扩展 + 默认设置 + 检查是否在运行。加文件锁：连点几次也只装一次。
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
${INSTALL_EXTENSIONS}
${APPLY_DEFAULTS}
if ${HEALTH}; then echo RUNNING; else echo NOT_RUNNING; fi
`;

// flock -n：锁被占用（已有 code-server 在跑或正在启动）就直接退出，
// 锁随进程一直持有，所以同一时间只会有一个 code-server。
const START_CODE_SERVER = `flock -n /tmp/code-server.lock ${CS_DIR}/bin/code-server --bind-addr 0.0.0.0:${CS_PORT} --auth none --disable-workspace-trust "$HOME"`;

const WAIT_READY = `for i in $(seq 1 50); do if ${HEALTH}; then echo READY; exit 0; fi; sleep 0.5; done; echo NOT_READY`;

const ensureCodeServer = async () => {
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

const handle = async (request: Request) => {
  const deadline = Date.now() + BUDGET_MS;

  // 1. 访问口令：不对就直接拒绝，不碰 OpenLabs
  const expected = process.env.VSCODE_ACCESS_KEY;
  if (!expected) {
    throw new HttpError(500, "no_access_key", "服务器没有配置访问口令");
  }
  const body = await request.json().catch(() => ({}));
  const given = typeof body?.accessKey === "string" ? body.accessKey : "";
  if (!given || !sameSecret(given, expected)) {
    throw new HttpError(401, "bad_access_key", "访问口令不对");
  }

  // 2. 开机 → 3. code-server → 4. 预览链接
  await ensureStarted(deadline - 20_000);
  await ensureCodeServer();
  const { url, expiresAt } = await openlabs("POST", "/sandbox/preview", {
    port: CS_PORT,
  });
  return { url, expiresAt };
};

/** 把 OpenLabs 的错误换成给页面看的状态码：401/403 不能透传，否则页面会误以为是访问口令错了 */
const toClientError = (error: unknown) => {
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

export async function POST(request: Request) {
  const startedAt = Date.now();
  try {
    const result = await handle(request);
    console.info(`[vscode] ok in ${Date.now() - startedAt}ms`);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const e = toClientError(error);
    // 只记状态码和错误类型，不记 token、口令和链接
    console.error(
      `[vscode] ${e.status} ${e.code} in ${Date.now() - startedAt}ms`,
    );
    return Response.json(
      { error: e.code, message: e.message },
      { status: e.status, headers: { "Cache-Control": "no-store" } },
    );
  }
}
